import { resolveRig, type ResolvedRig } from '../src/core/resolve';
import type { RigSpec } from '../src/core/schema';
import { createAnimBar } from './anim-bar';
import { createPanels, type RefEntry, type ReferenceViewState } from './panels';
import { CAMERA_PRESETS, createViewport, type CameraPreset } from './viewport';

interface ProjectSummary {
  name: string;
  meta: RigSpec['meta'];
  partCount: number;
  resolvedPartCount: number;
  updatedAt: string;
}

interface ProjectPayload {
  name: string;
  spec: RigSpec;
  resolved: ResolvedRig | null;
  refs: RefEntry[];
}

export interface WsUpdateMessage {
  type?: string;
  project?: string;
  timestamp?: string;
}

export type WsAction = 'reload_project' | 'select_and_load' | 'refresh_list' | 'ignore';

/** Parses `?project=<name>` from a URL search string. */
export function parseProjectFromSearch(search: string): string | null {
  const params = new URLSearchParams(search);
  const val = params.get('project');
  return val && val.trim().length > 0 ? val.trim() : null;
}

/** Converts an HTTP(S) location into the matching WebSocket URL. */
export function buildWsUrl(loc: { protocol: string; host: string }): string {
  const wsProto = loc.protocol === 'https:' ? 'wss:' : 'ws:';
  return `${wsProto}//${loc.host}`;
}

/** Determines how the client should react to an incoming WebSocket broadcast message. */
export function decideWsAction(msg: WsUpdateMessage, activeProject: string | null): WsAction {
  if (msg.type !== 'project_updated' || !msg.project) {
    return 'ignore';
  }
  if (activeProject === null) {
    return 'select_and_load';
  }
  if (msg.project === activeProject) {
    return 'reload_project';
  }
  return 'refresh_list';
}

function updateUrlQuery(project: string | null): void {
  const url = new URL(window.location.href);
  if (project) {
    url.searchParams.set('project', project);
  } else {
    url.searchParams.delete('project');
  }
  window.history.replaceState(null, '', url.toString());
}

function boot(): void {
  const projectSelect = document.getElementById('project-select') as HTMLSelectElement;
  const refreshBtn = document.getElementById('refresh-projects-btn') as HTMLButtonElement;
  const rigSubtitle = document.getElementById('rig-subtitle') as HTMLElement;
  const wsStatusEl = document.getElementById('ws-status') as HTMLElement;
  const liveAnnouncer = document.getElementById('live-announcer') as HTMLElement;

  const viewportArea = document.getElementById('viewport-area') as HTMLElement;
  const viewportHost = document.getElementById('viewport-host') as HTMLElement;
  const viewportEmpty = document.getElementById('viewport-empty') as HTMLElement;

  const refOverlay = document.getElementById('ref-overlay') as HTMLElement;
  const refOverlayImg = document.getElementById('ref-overlay-img') as HTMLImageElement;
  const refSidePane = document.getElementById('ref-side-pane') as HTMLElement;
  const refSideImg = document.getElementById('ref-side-img') as HTMLImageElement;
  const refSideCaption = document.getElementById('ref-side-caption') as HTMLElement;

  const bonesToggleBtn = document.getElementById('bones-toggle-btn') as HTMLButtonElement;
  const animBarHost = document.getElementById('anim-bar-host') as HTMLElement;
  const panelsHost = document.getElementById('panels-host') as HTMLElement;

  let activeProject: string | null = parseProjectFromSearch(window.location.search);
  let showBones = false;
  let loadSeq = 0;

  const announce = (msg: string): void => {
    liveAnnouncer.textContent = '';
    window.setTimeout(() => {
      liveAnnouncer.textContent = msg;
    }, 20);
  };

  const applyReferenceView = (state: ReferenceViewState): void => {
    const active = state.ref && state.mode !== 'off';
    refOverlay.hidden = !(active && state.mode === 'overlay');
    refSidePane.hidden = !(active && state.mode === 'side');
    viewportArea.classList.toggle('has-side-ref', Boolean(active && state.mode === 'side'));

    if (state.ref && state.mode === 'overlay') {
      refOverlayImg.src = state.ref.url;
      refOverlayImg.alt = state.ref.label;
      refOverlayImg.style.opacity = String(state.opacity);
    } else if (state.ref && state.mode === 'side') {
      refSideImg.src = state.ref.url;
      refSideImg.alt = state.ref.label;
      refSideCaption.textContent = state.ref.label;
    }

    viewport.resize();
  };

  const viewport = createViewport(viewportHost, {
    onSelectPart: (partName, boneName) => {
      panels.setSelectedPart(partName);
      if (boneName) {
        animBar.selectBone(boneName);
      }
    },
  });

  const animBar = createAnimBar(animBarHost, (posedParts, pose) => {
    viewport.applyPose(posedParts, pose);
  });

  const panels = createPanels(panelsHost, {
    onSelectPart: (partName, boneName) => {
      viewport.setSelectedPart(partName);
      if (boneName) {
        animBar.selectBone(boneName);
      }
    },
    onSelectBone: (boneName) => {
      viewport.setSelectedBone(boneName);
      animBar.selectBone(boneName);
    },
    onReferenceChange: applyReferenceView,
    onAnnounce: announce,
  });

  // Camera presets & Bones toggle
  const presetButtons = Array.from(
    document.querySelectorAll<HTMLButtonElement>('[data-cam-preset]'),
  );
  for (const btn of presetButtons) {
    btn.addEventListener('click', () => {
      const preset = btn.dataset.camPreset as CameraPreset;
      if ((CAMERA_PRESETS as readonly string[]).includes(preset)) {
        viewport.setCameraPreset(preset);
      }
    });
  }

  bonesToggleBtn.addEventListener('click', () => {
    showBones = !showBones;
    bonesToggleBtn.setAttribute('aria-pressed', String(showBones));
    viewport.setShowBones(showBones);
  });

  const populateProjectSelect = (projects: ProjectSummary[]): void => {
    projectSelect.innerHTML = '';
    if (projects.length === 0) {
      const opt = document.createElement('option');
      opt.value = '';
      opt.textContent = 'No projects';
      projectSelect.appendChild(opt);
      projectSelect.disabled = true;
      return;
    }

    projectSelect.disabled = false;
    for (const p of projects) {
      const opt = document.createElement('option');
      opt.value = p.name;
      opt.textContent = `${p.name} (${p.resolvedPartCount}p)`;
      projectSelect.appendChild(opt);
    }

    if (activeProject && projects.some((p) => p.name === activeProject)) {
      projectSelect.value = activeProject;
    }
  };

  const loadProject = async (name: string, preserveCamera = false): Promise<void> => {
    const seq = ++loadSeq;
    try {
      const resp = await fetch(`/api/project/${encodeURIComponent(name)}`);
      if (!resp.ok) {
        throw new Error(`HTTP ${resp.status}`);
      }
      const data = (await resp.json()) as ProjectPayload;
      if (seq !== loadSeq) return;

      let resolved = data.resolved;
      if (!resolved) {
        try {
          resolved = resolveRig(data.spec);
        } catch {
          resolved = null;
        }
      }

      const isSameProject = activeProject === data.name;
      activeProject = data.name;
      projectSelect.value = data.name;
      updateUrlQuery(data.name);

      rigSubtitle.textContent = data.spec.meta.idea || data.spec.meta.name;
      document.title = `${data.spec.meta.name} | stud-rig`;
      viewportEmpty.hidden = resolved !== null;
      if (!resolved) {
        viewportEmpty.textContent = 'Rig has resolution errors. Inspect the Checks panel.';
      }

      viewport.setRig(resolved, { preserveCamera: preserveCamera && isSameProject });
      animBar.setRig(resolved);
      panels.setProjectData({
        project: data.name,
        spec: data.spec,
        resolved,
        refs: data.refs ?? [],
      });
    } catch (err) {
      rigSubtitle.textContent = `Failed to load "${name}": ${err instanceof Error ? err.message : String(err)}`;
    }
  };

  const refreshProjects = async (autoSelectFirst = false): Promise<ProjectSummary[]> => {
    try {
      const resp = await fetch('/api/projects');
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      const json = (await resp.json()) as { projects: ProjectSummary[] };
      const projects = json.projects ?? [];
      populateProjectSelect(projects);

      if (projects.length === 0) {
        if (!activeProject) {
          viewportEmpty.hidden = false;
          rigSubtitle.textContent = 'Waiting for rig project...';
          viewport.setRig(null);
          animBar.setRig(null);
          panels.setProjectData(null);
        }
        return projects;
      }

      if (autoSelectFirst && (!activeProject || !projects.some((p) => p.name === activeProject))) {
        await loadProject(projects[0].name, false);
      }
      return projects;
    } catch {
      return [];
    }
  };

  projectSelect.addEventListener('change', () => {
    const chosen = projectSelect.value;
    if (chosen) {
      void loadProject(chosen, false);
    }
  });

  refreshBtn.addEventListener('click', () => {
    void (async () => {
      const projects = await refreshProjects(false);
      if (activeProject && projects.some((p) => p.name === activeProject)) {
        await loadProject(activeProject, true);
      } else if (projects.length > 0) {
        await loadProject(projects[0].name, false);
      }
    })();
  });

  // WebSocket live reload with exponential backoff reconnect
  let wsDelayMs = 800;
  let wsTimer: number | null = null;

  const setWsState = (state: 'live' | 'connecting' | 'offline', label: string): void => {
    wsStatusEl.dataset.state = state;
    wsStatusEl.textContent = label;
  };

  const connectWs = (): void => {
    setWsState('connecting', 'Connecting');
    const ws = new WebSocket(buildWsUrl(window.location));

    ws.addEventListener('open', () => {
      wsDelayMs = 800;
      setWsState('live', 'Live');
    });

    ws.addEventListener('message', (ev) => {
      let parsed: WsUpdateMessage;
      try {
        parsed = JSON.parse(String(ev.data)) as WsUpdateMessage;
      } catch {
        return;
      }

      const action = decideWsAction(parsed, activeProject);
      if (action === 'ignore') return;

      void refreshProjects(false);
      if (action === 'reload_project' && parsed.project) {
        void loadProject(parsed.project, true);
        announce(`Updated ${parsed.project}`);
      } else if (action === 'select_and_load' && parsed.project) {
        void loadProject(parsed.project, false);
        announce(`Loaded ${parsed.project}`);
      }
    });

    const scheduleReconnect = (): void => {
      if (wsTimer !== null) return;
      setWsState('offline', 'Reconnecting');
      wsTimer = window.setTimeout(() => {
        wsTimer = null;
        wsDelayMs = Math.min(10000, Math.round(wsDelayMs * 1.6));
        connectWs();
      }, wsDelayMs);
    };

    ws.addEventListener('close', scheduleReconnect);
    ws.addEventListener('error', () => {
      ws.close();
    });
  };

  void (async () => {
    const initialFromQuery = activeProject;
    const projects = await refreshProjects(false);
    if (initialFromQuery) {
      await loadProject(initialFromQuery, false);
    } else if (projects.length > 0) {
      await loadProject(projects[0].name, false);
    } else {
      viewportEmpty.hidden = false;
    }
    connectWs();
  })();
}

if (typeof document !== 'undefined') {
  boot();
}
