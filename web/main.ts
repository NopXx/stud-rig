import { listEffectStyles } from '../src/core/effects';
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
  action?: 'rig_open' | 'rig_set' | 'rig_patch' | 'rig_ref' | 'file_watch';
  revision?: string;
  note?: string;
  changedParts?: string[];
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
export function decideWsAction(
  msg: WsUpdateMessage,
  activeProject: string | null,
  followAgent = false,
): WsAction {
  if (msg.type !== 'project_updated' || !msg.project) {
    return 'ignore';
  }
  if (activeProject === null) {
    return 'select_and_load';
  }
  if (msg.project === activeProject) {
    return 'reload_project';
  }
  return followAgent ? 'select_and_load' : 'refresh_list';
}

/** Finds part names that were newly added or changed between two resolved rigs. */
export function diffChangedParts(
  prev: ResolvedRig | null,
  next: ResolvedRig | null,
  explicit?: string[],
): string[] {
  if (!next) return [];
  const changed = new Set<string>(explicit ?? []);
  if (!prev) return Array.from(changed);

  const prevMap = new Map(prev.parts.map((p) => [p.name, p]));
  for (const part of next.parts) {
    const old = prevMap.get(part.name);
    if (
      !old ||
      old.bone !== part.bone ||
      old.shape !== part.shape ||
      old.colorHex !== part.colorHex ||
      old.studs !== part.studs ||
      old.pos[0] !== part.pos[0] ||
      old.pos[1] !== part.pos[1] ||
      old.pos[2] !== part.pos[2] ||
      old.size[0] !== part.size[0] ||
      old.size[1] !== part.size[1] ||
      old.size[2] !== part.size[2] ||
      old.rot[0] !== part.rot[0] ||
      old.rot[1] !== part.rot[1] ||
      old.rot[2] !== part.rot[2]
    ) {
      changed.add(part.name);
    }
  }
  return Array.from(changed);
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
  const followAgentBtn = document.getElementById('follow-agent-btn') as HTMLButtonElement | null;
  const refreshBtn = document.getElementById('refresh-projects-btn') as HTMLButtonElement;
  const rigSubtitle = document.getElementById('rig-subtitle') as HTMLElement;
  const wsStatusEl = document.getElementById('ws-status') as HTMLElement;
  const liveAnnouncer = document.getElementById('live-announcer') as HTMLElement;
  const liveToast = document.getElementById('live-toast') as HTMLElement | null;
  const liveToastRev = document.getElementById('live-toast-rev') as HTMLElement | null;
  const liveToastText = document.getElementById('live-toast-text') as HTMLElement | null;

  const viewportArea = document.getElementById('viewport-area') as HTMLElement;
  const viewportHost = document.getElementById('viewport-host') as HTMLElement;
  const viewportEmpty = document.getElementById('viewport-empty') as HTMLElement;

  const refOverlay = document.getElementById('ref-overlay') as HTMLElement;
  const refOverlayImg = document.getElementById('ref-overlay-img') as HTMLImageElement;
  const refSidePane = document.getElementById('ref-side-pane') as HTMLElement;
  const refSideImg = document.getElementById('ref-side-img') as HTMLImageElement;
  const refSideCaption = document.getElementById('ref-side-caption') as HTMLElement;

  const bonesToggleBtn = document.getElementById('bones-toggle-btn') as HTMLButtonElement;
  const scaleRefBtn = document.getElementById('scale-ref-btn') as HTMLButtonElement | null;
  const fxToggleBtn = document.getElementById('fx-toggle-btn') as HTMLButtonElement | null;
  const fxPresetSelect = document.getElementById('fx-preset-select') as HTMLSelectElement | null;
  const animBarHost = document.getElementById('anim-bar-host') as HTMLElement;
  const panelsHost = document.getElementById('panels-host') as HTMLElement;

  let activeProject: string | null = parseProjectFromSearch(window.location.search);
  let lastResolved: ResolvedRig | null = null;
  let followAgent = true;
  let showBones = false;
  let showScaleRef = false;
  let showEffects = true;
  let loadSeq = 0;
  let toastTimer: number | null = null;

  const showLiveToast = (msg: WsUpdateMessage, partDelta: number): void => {
    if (!liveToast || !liveToastRev || !liveToastText) return;
    liveToastRev.textContent = msg.revision ?? msg.action ?? 'live';
    const deltaStr = partDelta > 0 ? ` (+${partDelta} parts)` : partDelta < 0 ? ` (${partDelta} parts)` : '';
    liveToastText.textContent = `${msg.note ?? `Updated ${msg.project ?? 'rig'}`}${deltaStr}`;
    liveToast.hidden = false;
    if (toastTimer !== null) window.clearTimeout(toastTimer);
    toastTimer = window.setTimeout(() => {
      liveToast.hidden = true;
      toastTimer = null;
    }, 4000);
  };

  if (followAgentBtn) {
    followAgentBtn.addEventListener('click', () => {
      followAgent = !followAgent;
      followAgentBtn.setAttribute('aria-pressed', String(followAgent));
    });
  }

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

  if (scaleRefBtn) {
    scaleRefBtn.addEventListener('click', () => {
      showScaleRef = !showScaleRef;
      scaleRefBtn.setAttribute('aria-pressed', String(showScaleRef));
      viewport.setShowScaleRef(showScaleRef);
    });
  }

  if (fxToggleBtn) {
    fxToggleBtn.addEventListener('click', () => {
      showEffects = !showEffects;
      fxToggleBtn.setAttribute('aria-pressed', String(showEffects));
      viewport.setShowEffects(showEffects);
    });
  }

  const populateEffectStyles = (rig: ResolvedRig | null): void => {
    if (!fxPresetSelect) return;
    fxPresetSelect.innerHTML = '';
    const autoLabel = rig
      ? `FX: Auto (${rig.meta.effectStyle ?? (rig.effects.length > 0 ? 'custom' : 'none')})`
      : 'FX: Auto';
    const defOpt = document.createElement('option');
    defOpt.value = '';
    defOpt.textContent = autoLabel;
    fxPresetSelect.appendChild(defOpt);
    for (const style of listEffectStyles()) {
      const opt = document.createElement('option');
      opt.value = style;
      opt.textContent = `FX: ${style}`;
      fxPresetSelect.appendChild(opt);
    }
    fxPresetSelect.disabled = !rig;
    fxPresetSelect.value = '';
    viewport.setEffectStyle(undefined);
  };

  if (fxPresetSelect) {
    fxPresetSelect.addEventListener('change', () => {
      const style = fxPresetSelect.value || undefined;
      viewport.setEffectStyle(style);
      if (!showEffects) {
        showEffects = true;
        fxToggleBtn?.setAttribute('aria-pressed', 'true');
        viewport.setShowEffects(true);
      }
    });
  }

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

  const loadProject = async (
    name: string,
    preserveCamera = false,
    liveMsg?: WsUpdateMessage,
  ): Promise<void> => {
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
      const prevResolved = isSameProject ? lastResolved : null;
      const partDelta =
        isSameProject && prevResolved && resolved
          ? resolved.parts.length - prevResolved.parts.length
          : 0;
      const changedParts = liveMsg
        ? diffChangedParts(prevResolved, resolved, liveMsg.changedParts)
        : [];

      activeProject = data.name;
      lastResolved = resolved;
      projectSelect.value = data.name;
      updateUrlQuery(data.name);

      rigSubtitle.textContent = data.spec.meta.idea || data.spec.meta.name;
      document.title = `${data.spec.meta.name} | stud-rig`;
      viewportEmpty.hidden = resolved !== null;
      if (!resolved) {
        viewportEmpty.textContent = 'Rig has resolution errors. Inspect the Checks panel.';
      }

      viewport.setRig(resolved, { preserveCamera: preserveCamera && isSameProject });
      populateEffectStyles(resolved);
      if (changedParts.length > 0) {
        viewport.flashParts(changedParts, 1500);
      }
      if (liveMsg) {
        showLiveToast(liveMsg, partDelta);
      }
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

      const action = decideWsAction(parsed, activeProject, followAgent);
      if (action === 'ignore') return;

      void refreshProjects(false);
      if (action === 'reload_project' && parsed.project) {
        void loadProject(parsed.project, true, parsed);
        announce(parsed.note ?? `Updated ${parsed.project}`);
      } else if (action === 'select_and_load' && parsed.project) {
        void loadProject(parsed.project, false, parsed);
        announce(parsed.note ?? `Loaded ${parsed.project}`);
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
