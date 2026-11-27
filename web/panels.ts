import { lintRig, type LintReport } from '../src/core/lints';
import type { ResolvedBone, ResolvedPart, ResolvedRig } from '../src/core/resolve';
import type { RigSpec } from '../src/core/schema';
import { syncRangeCssVars } from './anim-bar';

export interface RefEntry {
  file: string;
  label: string;
  url: string;
  bytes: number;
  addedAt: string;
}

export interface BoneTreeNode {
  bone: ResolvedBone;
  parts: ResolvedPart[];
  children: BoneTreeNode[];
}

export interface RigStats {
  authoredParts: number;
  resolvedParts: number;
  boneCount: number;
  studCount: number;
  studPercent: number;
  ok: boolean;
  errors: number;
  warnings: number;
  infos: number;
  boundsSize: [number, number, number];
  minY: number;
}

export type PanelTabId = 'checks' | 'outliner' | 'reference' | 'export';
export type RefDisplayMode = 'off' | 'side' | 'overlay';

export interface ReferenceViewState {
  ref: RefEntry | null;
  mode: RefDisplayMode;
  opacity: number;
}

/**
 * Builds a parent-to-child tree of `ResolvedBone`s with each bone's resolved parts attached.
 */
export function buildBoneTree(rig: ResolvedRig): BoneTreeNode[] {
  const partsByBone = new Map<string, ResolvedPart[]>();
  for (const part of rig.parts) {
    const list = partsByBone.get(part.bone) ?? [];
    list.push(part);
    partsByBone.set(part.bone, list);
  }

  const nodeMap = new Map<string, BoneTreeNode>();
  for (const bone of rig.bones) {
    nodeMap.set(bone.name, {
      bone,
      parts: partsByBone.get(bone.name) ?? [],
      children: [],
    });
  }

  const roots: BoneTreeNode[] = [];
  for (const bone of rig.bones) {
    const node = nodeMap.get(bone.name)!;
    if (bone.parent !== null) {
      const parent = nodeMap.get(bone.parent);
      if (parent) {
        parent.children.push(node);
        continue;
      }
    }
    roots.push(node);
  }

  return roots;
}

/** Computes display summary stats from a `RigSpec`, optional `ResolvedRig`, and `LintReport`. */
export function computeRigStats(
  spec: RigSpec,
  resolved: ResolvedRig | null,
  lint: LintReport,
): RigStats {
  const parts = resolved?.parts ?? [];
  const studCount = parts.filter((p) => p.studs).length;
  const studPercent = parts.length > 0 ? Math.round((studCount / parts.length) * 100) : 0;

  return {
    authoredParts: spec.parts.length,
    resolvedParts: parts.length,
    boneCount: resolved?.bones.length ?? spec.bones.length,
    studCount,
    studPercent,
    ok: lint.ok,
    errors: lint.errors,
    warnings: lint.warnings,
    infos: lint.infos,
    boundsSize: resolved ? resolved.bounds.size : [0, 0, 0],
    minY: resolved ? resolved.bounds.min[1] : 0,
  };
}

/** Returns exact REST export URLs matching `src/server/http.ts`. */
export function buildExportUrls(
  projectName: string,
  standalone: boolean,
): { rbxmx: string; luau: string } {
  const encoded = encodeURIComponent(projectName);
  return {
    rbxmx: `/api/project/${encoded}/export/rbxmx`,
    luau: `/api/project/${encoded}/export/luau${standalone ? '?standalone=1' : ''}`,
  };
}

async function copyTextToClipboard(text: string): Promise<void> {
  if (navigator.clipboard?.writeText) {
    await navigator.clipboard.writeText(text);
    return;
  }
  const ta = document.createElement('textarea');
  ta.value = text;
  ta.setAttribute('readonly', '');
  ta.style.position = 'fixed';
  ta.style.opacity = '0';
  document.body.appendChild(ta);
  ta.select();
  const ok = document.execCommand('copy');
  ta.remove();
  if (!ok) {
    throw new Error('Clipboard write unavailable');
  }
}

export interface PanelsCallbacks {
  onSelectPart?: (partName: string | null, boneName: string | null) => void;
  onSelectBone?: (boneName: string | null) => void;
  onReferenceChange?: (state: ReferenceViewState) => void;
  onAnnounce?: (message: string) => void;
}

export interface PanelsController {
  setProjectData: (data: {
    project: string;
    spec: RigSpec;
    resolved: ResolvedRig | null;
    refs: RefEntry[];
  } | null) => void;
  setSelectedPart: (partName: string | null) => void;
  setSelectedBone: (boneName: string | null) => void;
}

const TAB_DEFS: ReadonlyArray<{ id: PanelTabId; label: string }> = [
  { id: 'checks', label: 'Checks' },
  { id: 'outliner', label: 'Outliner' },
  { id: 'reference', label: 'Reference' },
  { id: 'export', label: 'Export' },
];

/**
 * Mounts the right inspector sidebar containing Checks (`lintRig` + stats), Outliner
 * (bone -> part tree + inspector), Reference (side-by-side or opacity overlay), and Export.
 */
export function createPanels(
  hostEl: HTMLElement,
  callbacks: PanelsCallbacks = {},
): PanelsController {
  hostEl.innerHTML = '';

  let currentProject: string | null = null;
  let currentSpec: RigSpec | null = null;
  let currentResolved: ResolvedRig | null = null;
  let currentRefs: RefEntry[] = [];
  let selectedPartName: string | null = null;
  let selectedBoneName: string | null = null;
  let activeTab: PanelTabId = 'checks';

  let refMode: RefDisplayMode = 'off';
  let refOpacity = 0.45;
  let selectedRefFile: string | null = null;

  // Tab bar
  const tablist = document.createElement('div');
  tablist.className = 'sidebar-tablist';
  tablist.setAttribute('role', 'tablist');
  tablist.setAttribute('aria-label', 'Rig inspector tabs');

  const tabButtons = new Map<PanelTabId, HTMLButtonElement>();
  const tabPanels = new Map<PanelTabId, HTMLDivElement>();
  const panelBodies = new Map<PanelTabId, HTMLDivElement>();

  const selectTab = (id: PanelTabId, focusTab = false): void => {
    activeTab = id;
    for (const def of TAB_DEFS) {
      const btn = tabButtons.get(def.id)!;
      const panel = tabPanels.get(def.id)!;
      const isSelected = def.id === id;
      btn.setAttribute('aria-selected', String(isSelected));
      btn.tabIndex = isSelected ? 0 : -1;
      panel.hidden = !isSelected;
      if (isSelected && focusTab) {
        btn.focus();
      }
    }
  };

  for (const def of TAB_DEFS) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.role = 'tab';
    btn.id = `tab-${def.id}`;
    btn.className = 'sidebar-tab';
    btn.textContent = def.label;
    btn.setAttribute('aria-selected', String(def.id === activeTab));
    btn.tabIndex = def.id === activeTab ? 0 : -1;

    btn.addEventListener('click', () => selectTab(def.id));
    btn.addEventListener('keydown', (ev) => {
      const idx = TAB_DEFS.findIndex((t) => t.id === def.id);
      let nextIdx = -1;
      if (ev.key === 'ArrowRight') nextIdx = (idx + 1) % TAB_DEFS.length;
      else if (ev.key === 'ArrowLeft') nextIdx = (idx - 1 + TAB_DEFS.length) % TAB_DEFS.length;
      else if (ev.key === 'Home') nextIdx = 0;
      else if (ev.key === 'End') nextIdx = TAB_DEFS.length - 1;
      if (nextIdx !== -1) {
        ev.preventDefault();
        selectTab(TAB_DEFS[nextIdx].id, true);
      }
    });

    tablist.appendChild(btn);
    tabButtons.set(def.id, btn);

    const panel = document.createElement('div');
    panel.role = 'tabpanel';
    panel.className = 'sidebar-tabpanel';
    panel.setAttribute('aria-labelledby', btn.id);
    panel.hidden = def.id !== activeTab;

    const body = document.createElement('div');
    body.className = 'panel-body';
    panel.appendChild(body);
    tabPanels.set(def.id, panel);
    panelBodies.set(def.id, body);
  }

  hostEl.append(tablist, ...TAB_DEFS.map((d) => tabPanels.get(d.id)!));

  const emitRefState = (): void => {
    const selected = currentRefs.find((r) => r.file === selectedRefFile) ?? currentRefs[0] ?? null;
    selectedRefFile = selected?.file ?? null;
    callbacks.onReferenceChange?.({
      ref: selected,
      mode: selected ? refMode : 'off',
      opacity: refOpacity,
    });
  };

  const renderChecksPanel = (): void => {
    const body = panelBodies.get('checks')!;
    body.innerHTML = '';
    if (!currentSpec) {
      const empty = document.createElement('p');
      empty.className = 'empty-note';
      empty.textContent = 'Select or create a rig project to inspect live lint checks.';
      body.appendChild(empty);
      return;
    }

    const lint = lintRig(currentSpec, currentResolved ?? undefined);
    const stats = computeRigStats(currentSpec, currentResolved, lint);

    const banner = document.createElement('div');
    banner.className = `lint-banner ${stats.ok ? 'lint-pass' : 'lint-fail'}`;
    const badge = document.createElement('strong');
    badge.textContent = stats.ok ? 'PASS' : `FAIL (${stats.errors} error${stats.errors === 1 ? '' : 's'})`;
    const counts = document.createElement('span');
    counts.className = 'lint-counts';
    counts.textContent = `${stats.errors} err · ${stats.warnings} warn · ${stats.infos} info`;
    banner.append(badge, counts);
    body.appendChild(banner);

    const statsCard = document.createElement('dl');
    statsCard.className = 'stats-grid';
    const addStat = (dtText: string, ddText: string): void => {
      const wrap = document.createElement('div');
      wrap.className = 'stat-cell';
      const dt = document.createElement('dt');
      dt.textContent = dtText;
      const dd = document.createElement('dd');
      dd.textContent = ddText;
      wrap.append(dt, dd);
      statsCard.appendChild(wrap);
    };
    addStat('Parts', `${stats.resolvedParts} (${stats.authoredParts} authored)`);
    addStat('Bones', String(stats.boneCount));
    addStat('Studs', `${stats.studCount}/${stats.resolvedParts} (${stats.studPercent}%)`);
    addStat(
      'Bounds (studs)',
      `${stats.boundsSize[0].toFixed(2)} × ${stats.boundsSize[1].toFixed(2)} × ${stats.boundsSize[2].toFixed(2)}`,
    );
    addStat('Grounding minY', `${stats.minY.toFixed(3)}`);
    addStat('Preset', `${currentSpec.meta.preset} (target ${currentSpec.meta.targetHeight})`);
    body.appendChild(statsCard);

    if (currentSpec.meta.idea) {
      const idea = document.createElement('p');
      idea.className = 'idea-note';
      idea.textContent = currentSpec.meta.idea;
      body.appendChild(idea);
    }

    const listHeading = document.createElement('h2');
    listHeading.className = 'panel-subheading';
    listHeading.textContent = 'Diagnostics';
    body.appendChild(listHeading);

    const list = document.createElement('ul');
    list.className = 'issue-list';
    const rank: Record<string, number> = { error: 0, warning: 1, info: 2 };
    const sorted = [...lint.issues].sort((a, b) => rank[a.severity] - rank[b.severity]);

    for (const issue of sorted) {
      const li = document.createElement('li');
      li.className = `issue-item issue-${issue.severity}`;

      const head = document.createElement('div');
      head.className = 'issue-head';
      const sev = document.createElement('span');
      sev.className = `severity-pill sev-${issue.severity}`;
      sev.textContent = issue.severity.toUpperCase();
      const code = document.createElement('code');
      code.textContent = issue.code;
      head.append(sev, code);

      const msg = document.createElement('p');
      msg.className = 'issue-msg';
      msg.textContent = issue.message;

      li.append(head, msg);

      if ((issue.parts && issue.parts.length > 0) || (issue.bones && issue.bones.length > 0)) {
        const targets = document.createElement('div');
        targets.className = 'issue-targets';
        for (const partName of issue.parts ?? []) {
          const btn = document.createElement('button');
          btn.type = 'button';
          btn.className = 'chip-btn';
          btn.textContent = partName;
          btn.addEventListener('click', () => {
            const p = currentResolved?.parts.find((rp) => rp.name === partName);
            selectedPartName = partName;
            selectedBoneName = p?.bone ?? selectedBoneName;
            renderOutlinerPanel();
            callbacks.onSelectPart?.(partName, p?.bone ?? null);
          });
          targets.appendChild(btn);
        }
        for (const boneName of issue.bones ?? []) {
          const btn = document.createElement('button');
          btn.type = 'button';
          btn.className = 'chip-btn chip-bone';
          btn.textContent = `@${boneName}`;
          btn.addEventListener('click', () => {
            selectedBoneName = boneName;
            renderOutlinerPanel();
            callbacks.onSelectBone?.(boneName);
          });
          targets.appendChild(btn);
        }
        li.appendChild(targets);
      }
      list.appendChild(li);
    }
    body.appendChild(list);
  };

  const renderOutlinerPanel = (): void => {
    const body = panelBodies.get('outliner')!;
    body.innerHTML = '';

    if (!currentResolved) {
      const empty = document.createElement('p');
      empty.className = 'empty-note';
      empty.textContent = currentSpec
        ? 'Rig has resolution errors. Check the Checks tab.'
        : 'No rig loaded.';
      body.appendChild(empty);
      return;
    }

    const treeWrap = document.createElement('div');
    treeWrap.className = 'outliner-tree';
    treeWrap.setAttribute('role', 'tree');
    treeWrap.setAttribute('aria-label', 'Rig bone and part hierarchy');

    let selectedPartEl: HTMLElement | null = null;

    const renderNode = (node: BoneTreeNode, depth: number): void => {
      const boneRow = document.createElement('button');
      boneRow.type = 'button';
      boneRow.className = 'tree-row tree-bone';
      boneRow.style.setProperty('--depth', String(depth));
      if (node.bone.name === selectedBoneName) {
        boneRow.classList.add('is-selected');
      }
      const boneTitle = document.createElement('span');
      boneTitle.className = 'tree-label';
      boneTitle.textContent = node.bone.name;
      const boneCount = document.createElement('span');
      boneCount.className = 'tree-meta';
      boneCount.textContent = `${node.parts.length}p`;
      boneRow.append(boneTitle, boneCount);
      boneRow.addEventListener('click', () => {
        selectedBoneName = node.bone.name;
        selectedPartName = node.bone.primaryPart;
        renderOutlinerPanel();
        callbacks.onSelectBone?.(node.bone.name);
        if (node.bone.primaryPart) {
          callbacks.onSelectPart?.(node.bone.primaryPart, node.bone.name);
        }
      });
      treeWrap.appendChild(boneRow);

      for (const part of node.parts) {
        const partRow = document.createElement('button');
        partRow.type = 'button';
        partRow.className = 'tree-row tree-part';
        partRow.style.setProperty('--depth', String(depth + 1));
        if (part.name === selectedPartName) {
          partRow.classList.add('is-selected');
          selectedPartEl = partRow;
        }

        const swatch = document.createElement('span');
        swatch.className = 'color-swatch';
        swatch.style.backgroundColor = part.colorHex;
        swatch.setAttribute('aria-hidden', 'true');

        const label = document.createElement('span');
        label.className = 'tree-label';
        label.textContent = part.name;

        const badges = document.createElement('span');
        badges.className = 'tree-meta';
        const tags: string[] = [];
        if (node.bone.primaryPart === part.name) tags.push('Primary');
        if (part.shape === 'Wedge') tags.push('Wedge');
        if (part.studs) tags.push('Stud');
        badges.textContent = tags.join(' · ');

        partRow.append(swatch, label, badges);
        partRow.addEventListener('click', () => {
          selectedPartName = part.name;
          selectedBoneName = part.bone;
          renderOutlinerPanel();
          callbacks.onSelectPart?.(part.name, part.bone);
        });
        treeWrap.appendChild(partRow);
      }

      for (const child of node.children) {
        renderNode(child, depth + 1);
      }
    };

    for (const root of buildBoneTree(currentResolved)) {
      renderNode(root, 0);
    }
    body.appendChild(treeWrap);

    if (selectedPartEl) {
      (selectedPartEl as HTMLElement).scrollIntoView({ block: 'nearest' });
    }

    const selectedPart = currentResolved.parts.find((p) => p.name === selectedPartName);
    if (selectedPart) {
      const card = document.createElement('div');
      card.className = 'inspector-card';
      const title = document.createElement('h3');
      title.textContent = selectedPart.name;
      const details = document.createElement('dl');
      details.className = 'inspector-dl';
      const addRow = (k: string, v: string): void => {
        const dt = document.createElement('dt');
        dt.textContent = k;
        const dd = document.createElement('dd');
        dd.textContent = v;
        details.append(dt, dd);
      };
      addRow('Bone', selectedPart.bone);
      addRow('Size', selectedPart.size.map((n) => n.toFixed(3)).join(', '));
      addRow('Pos', selectedPart.pos.map((n) => n.toFixed(3)).join(', '));
      addRow('Rot', selectedPart.rot.map((n) => n.toFixed(1)).join(', '));
      addRow('Shape / Mat', `${selectedPart.shape} · ${selectedPart.material}`);
      addRow('Color', `${selectedPart.color} (${selectedPart.colorHex})`);
      if (selectedPart.mirroredFrom) {
        addRow('Mirrored From', selectedPart.mirroredFrom);
      }
      card.append(title, details);
      body.appendChild(card);
    }
  };

  const renderReferencePanel = (): void => {
    const body = panelBodies.get('reference')!;
    body.innerHTML = '';

    if (currentRefs.length === 0) {
      const note = document.createElement('div');
      note.className = 'empty-note';
      note.innerHTML =
        '<p>No reference images attached to this project.</p><p>Attach one via MCP tool <code>rig_ref(action="add", file="...", label="...")</code>.</p>';
      body.appendChild(note);
      return;
    }

    const modeGroup = document.createElement('div');
    modeGroup.className = 'btn-group ref-mode-group';
    modeGroup.setAttribute('role', 'group');
    modeGroup.setAttribute('aria-label', 'Reference display mode');

    const modes: ReadonlyArray<{ id: RefDisplayMode; label: string }> = [
      { id: 'off', label: 'Off' },
      { id: 'side', label: 'Side-by-Side' },
      { id: 'overlay', label: 'Overlay' },
    ];
    for (const m of modes) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'btn btn-chip';
      btn.textContent = m.label;
      btn.setAttribute('aria-pressed', String(refMode === m.id));
      btn.addEventListener('click', () => {
        refMode = m.id;
        renderReferencePanel();
        emitRefState();
      });
      modeGroup.appendChild(btn);
    }
    body.appendChild(modeGroup);

    const opacityField = document.createElement('div');
    opacityField.className = 'slider-field ref-opacity-field';
    const opLabel = document.createElement('label');
    opLabel.htmlFor = 'ref-opacity-slider';
    opLabel.textContent = 'Overlay Opacity';
    const opInput = document.createElement('input');
    opInput.type = 'range';
    opInput.id = 'ref-opacity-slider';
    opInput.min = '0.1';
    opInput.max = '1';
    opInput.step = '0.05';
    opInput.value = String(refOpacity);
    opInput.disabled = refMode !== 'overlay';
    const opValue = document.createElement('span');
    opValue.className = 'mono-readout';
    opValue.textContent = `${Math.round(refOpacity * 100)}%`;
    syncRangeCssVars(opInput, `${Math.round(refOpacity * 100)}%`);
    opInput.addEventListener('input', () => {
      refOpacity = Number(opInput.value) || 0.45;
      const pct = `${Math.round(refOpacity * 100)}%`;
      opValue.textContent = pct;
      syncRangeCssVars(opInput, pct);
      emitRefState();
    });
    opacityField.append(opLabel, opInput, opValue);
    body.appendChild(opacityField);

    const list = document.createElement('ul');
    list.className = 'ref-list';
    for (const ref of currentRefs) {
      const li = document.createElement('li');
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'ref-card';
      if (ref.file === (selectedRefFile ?? currentRefs[0].file)) {
        btn.classList.add('is-selected');
      }
      const thumb = document.createElement('img');
      thumb.src = ref.url;
      thumb.alt = ref.label;
      thumb.className = 'ref-thumb';

      const info = document.createElement('span');
      info.className = 'ref-info';
      const title = document.createElement('strong');
      title.textContent = ref.label;
      const sub = document.createElement('small');
      sub.textContent = `${ref.file} · ${(ref.bytes / 1024).toFixed(1)} KB`;
      info.append(title, sub);

      btn.append(thumb, info);
      btn.addEventListener('click', () => {
        selectedRefFile = ref.file;
        if (refMode === 'off') {
          refMode = 'side';
        }
        renderReferencePanel();
        emitRefState();
      });
      li.appendChild(btn);
      list.appendChild(li);
    }
    body.appendChild(list);
  };

  let standaloneLuau = true;
  const renderExportPanel = (): void => {
    const body = panelBodies.get('export')!;
    body.innerHTML = '';

    if (!currentProject || !currentSpec) {
      const empty = document.createElement('p');
      empty.className = 'empty-note';
      empty.textContent = 'Select a project to export .rbxmx or .luau.';
      body.appendChild(empty);
      return;
    }

    const project = currentProject;
    const urls = buildExportUrls(project, standaloneLuau);

    const checkWrap = document.createElement('label');
    checkWrap.className = 'checkbox-row';
    checkWrap.htmlFor = 'export-standalone-check';
    const checkInput = document.createElement('input');
    checkInput.type = 'checkbox';
    checkInput.id = 'export-standalone-check';
    checkInput.checked = standaloneLuau;
    const checkText = document.createElement('span');
    checkText.textContent = 'Standalone Luau (inline RigBuilder + undo)';
    checkInput.addEventListener('change', () => {
      standaloneLuau = checkInput.checked;
      renderExportPanel();
    });
    checkWrap.append(checkInput, checkText);
    body.appendChild(checkWrap);

    const actions = document.createElement('div');
    actions.className = 'export-actions';

    const dlRbxmx = document.createElement('a');
    dlRbxmx.className = 'btn btn-primary';
    dlRbxmx.href = urls.rbxmx;
    dlRbxmx.download = `${project}.rbxmx`;
    dlRbxmx.textContent = 'Download .rbxmx';

    const copyLuauBtn = document.createElement('button');
    copyLuauBtn.type = 'button';
    copyLuauBtn.className = 'btn btn-secondary';
    copyLuauBtn.textContent = 'Copy .luau';

    const dlLuau = document.createElement('a');
    dlLuau.className = 'btn btn-ghost';
    dlLuau.href = urls.luau;
    dlLuau.download = `${project}.luau`;
    dlLuau.textContent = 'Download .luau';

    const previewBtn = document.createElement('button');
    previewBtn.type = 'button';
    previewBtn.className = 'btn btn-ghost';
    previewBtn.textContent = 'Preview .luau';

    const statusMsg = document.createElement('p');
    statusMsg.className = 'export-status';
    statusMsg.textContent = '';

    const codePre = document.createElement('pre');
    codePre.className = 'luau-preview';
    codePre.hidden = true;
    const codeEl = document.createElement('code');
    codePre.appendChild(codeEl);

    const fetchLuauText = async (): Promise<string> => {
      const resp = await fetch(buildExportUrls(project, standaloneLuau).luau);
      if (!resp.ok) {
        throw new Error(`HTTP ${resp.status}`);
      }
      return resp.text();
    };

    copyLuauBtn.addEventListener('click', () => {
      void (async () => {
        try {
          copyLuauBtn.disabled = true;
          const luau = await fetchLuauText();
          await copyTextToClipboard(luau);
          statusMsg.textContent = `Copied ${standaloneLuau ? 'standalone ' : ''}.luau (${luau.length} chars).`;
          callbacks.onAnnounce?.('Copied Luau script to clipboard.');
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          statusMsg.textContent = `Copy failed: ${msg}`;
        } finally {
          copyLuauBtn.disabled = false;
        }
      })();
    });

    previewBtn.addEventListener('click', () => {
      if (!codePre.hidden) {
        codePre.hidden = true;
        previewBtn.textContent = 'Preview .luau';
        return;
      }
      void (async () => {
        try {
          previewBtn.disabled = true;
          codeEl.textContent = await fetchLuauText();
          codePre.hidden = false;
          previewBtn.textContent = 'Hide .luau';
        } catch (err) {
          statusMsg.textContent = `Preview failed: ${err instanceof Error ? err.message : String(err)}`;
        } finally {
          previewBtn.disabled = false;
        }
      })();
    });

    actions.append(dlRbxmx, copyLuauBtn, dlLuau, previewBtn);
    body.append(actions, statusMsg, codePre);
  };

  const renderAll = (): void => {
    renderChecksPanel();
    renderOutlinerPanel();
    renderReferencePanel();
    renderExportPanel();
  };

  renderAll();

  return {
    setProjectData: (data) => {
      if (!data) {
        currentProject = null;
        currentSpec = null;
        currentResolved = null;
        currentRefs = [];
        selectedPartName = null;
        selectedBoneName = null;
        selectedRefFile = null;
      } else {
        const isSameProject = currentProject === data.project;
        currentProject = data.project;
        currentSpec = data.spec;
        currentResolved = data.resolved;
        currentRefs = data.refs;
        if (!isSameProject) {
          selectedPartName = null;
          selectedBoneName = data.resolved?.bones[0]?.name ?? null;
          selectedRefFile = data.refs[0]?.file ?? null;
        } else {
          if (selectedPartName && !data.resolved?.parts.some((p) => p.name === selectedPartName)) {
            selectedPartName = null;
          }
          if (selectedBoneName && !data.resolved?.bones.some((b) => b.name === selectedBoneName)) {
            selectedBoneName = data.resolved?.bones[0]?.name ?? null;
          }
          if (selectedRefFile && !data.refs.some((r) => r.file === selectedRefFile)) {
            selectedRefFile = data.refs[0]?.file ?? null;
          }
        }
      }
      renderAll();
      emitRefState();
    },
    setSelectedPart: (partName: string | null) => {
      selectedPartName = partName;
      if (partName && currentResolved) {
        const p = currentResolved.parts.find((item) => item.name === partName);
        if (p) selectedBoneName = p.bone;
      }
      renderOutlinerPanel();
    },
    setSelectedBone: (boneName: string | null) => {
      selectedBoneName = boneName;
      renderOutlinerPanel();
    },
  };
}
