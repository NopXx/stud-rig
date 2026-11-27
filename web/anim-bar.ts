import {
  ANIM_CLIPS,
  applyPoseToParts,
  listAttackStyles,
  listMoveStyles,
  samplePose,
  type AnimClip,
  type PosedPart,
  type RigPose,
} from '../src/core/anim';
import type { Vec3 } from '../src/core/math';
import type { ResolvedRig } from '../src/core/resolve';

export interface ClipButtonDef {
  id: AnimClip;
  label: string;
}

export const CLIP_BUTTONS: readonly ClipButtonDef[] = ANIM_CLIPS.map((id) => ({
  id,
  label: id[0].toUpperCase() + id.slice(1),
}));

export interface AnimState {
  clip: AnimClip;
  playing: boolean;
  speed: number;
  timeSec: number;
  selectedBone: string | null;
  manualOverrides: Record<string, Vec3>;
  moveStyleOverride?: string;
  attackStyleOverride?: string;
}

/** Creates initial animation state positioned at `rest` with neutral manual overrides. */
export function createAnimState(): AnimState {
  return {
    clip: 'rest',
    playing: false,
    speed: 1,
    timeSec: 0,
    selectedBone: null,
    manualOverrides: {},
  };
}

/** Advances `state.timeSec` by `deltaSec * state.speed` when actively playing a non-rest clip. */
export function advanceAnimTime(state: AnimState, deltaSec: number): void {
  if (!state.playing || state.clip === 'rest' || deltaSec <= 0) return;
  state.timeSec += deltaSec * state.speed;
}

/** Sets a single manual rotation axis (`0=RX, 1=RY, 2=RZ`) in degrees for `boneName`. */
export function setBoneManualRotation(
  state: AnimState,
  boneName: string,
  axis: 0 | 1 | 2,
  deg: number,
): void {
  const prev = state.manualOverrides[boneName] ?? [0, 0, 0];
  const next: Vec3 = [prev[0], prev[1], prev[2]];
  next[axis] = deg;
  if (next[0] === 0 && next[1] === 0 && next[2] === 0) {
    delete state.manualOverrides[boneName];
  } else {
    state.manualOverrides[boneName] = next;
  }
}

/** Clears manual Euler overrides for `boneName` (or all bones if omitted). */
export function resetBoneManualRotation(state: AnimState, boneName?: string): void {
  if (boneName === undefined) {
    state.manualOverrides = {};
  } else {
    delete state.manualOverrides[boneName];
  }
}

/** Samples `RigPose` and solves posed world transforms for all parts in `rig`. */
export function sampleAnimState(
  rig: ResolvedRig,
  state: AnimState,
): { pose: RigPose; posedParts: PosedPart[] } {
  const pose = samplePose(rig, state.clip, state.timeSec, state.manualOverrides, {
    moveStyle: state.moveStyleOverride,
    attackStyle: state.attackStyleOverride,
  });
  const posedParts = applyPoseToParts(rig, pose);
  return { pose, posedParts };
}

/** Syncs CSS custom properties and `aria-valuetext` on a styled native range slider. */
export function syncRangeCssVars(input: HTMLInputElement, formattedValue?: string): void {
  input.style.setProperty('--attr-min', input.min || '0');
  input.style.setProperty('--attr-max', input.max || '100');
  input.style.setProperty('--control-value', input.value);
  if (formattedValue !== undefined) {
    input.setAttribute('aria-valuetext', formattedValue);
  }
}

export interface AnimBarController {
  setRig: (rig: ResolvedRig | null) => void;
  selectBone: (boneName: string | null) => void;
  dispose: () => void;
}

/**
 * Mounts the animation clip bar, Play/Pause & speed controls, and per-bone manual
 * RX/RY/RZ sliders, running a 60fps RAF loop calling `onPose` when active.
 */
export function createAnimBar(
  hostEl: HTMLElement,
  onPose: (posedParts: PosedPart[], pose: RigPose) => void,
): AnimBarController {
  const state = createAnimState();
  let activeRig: ResolvedRig | null = null;
  let rafId = 0;
  let lastFrameMs = 0;
  let disposed = false;

  hostEl.innerHTML = '';

  const topRow = document.createElement('div');
  topRow.className = 'anim-row anim-row-transport';

  const clipGroup = document.createElement('div');
  clipGroup.className = 'btn-group';
  clipGroup.setAttribute('role', 'group');
  clipGroup.setAttribute('aria-label', 'Animation clips');

  const clipButtons = new Map<AnimClip, HTMLButtonElement>();
  for (const def of CLIP_BUTTONS) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'btn btn-chip';
    btn.textContent = def.label;
    btn.setAttribute('aria-pressed', String(def.id === state.clip));
    btn.addEventListener('click', () => {
      state.clip = def.id;
      if (def.id === 'rest') {
        state.playing = false;
        state.timeSec = 0;
      } else {
        state.playing = true;
      }
      refreshControls();
      emitCurrentPose();
    });
    clipGroup.appendChild(btn);
    clipButtons.set(def.id, btn);
  }

  const transportGroup = document.createElement('div');
  transportGroup.className = 'transport-group';

  const playBtn = document.createElement('button');
  playBtn.type = 'button';
  playBtn.className = 'btn btn-primary';
  playBtn.textContent = 'Play';
  playBtn.setAttribute('aria-pressed', 'false');
  playBtn.addEventListener('click', () => {
    if (state.clip === 'rest' && !state.playing) {
      state.clip = 'idle';
    }
    state.playing = !state.playing;
    refreshControls();
    emitCurrentPose();
  });

  const resetTimeBtn = document.createElement('button');
  resetTimeBtn.type = 'button';
  resetTimeBtn.className = 'btn btn-ghost';
  resetTimeBtn.textContent = 't=0';
  resetTimeBtn.setAttribute('aria-label', 'Reset animation time to zero');
  resetTimeBtn.addEventListener('click', () => {
    state.timeSec = 0;
    refreshControls();
    emitCurrentPose();
  });

  const timeReadout = document.createElement('span');
  timeReadout.className = 'mono-readout';
  timeReadout.textContent = '0.00s';

  const speedField = document.createElement('div');
  speedField.className = 'slider-field slider-speed';
  const speedLabel = document.createElement('label');
  speedLabel.htmlFor = 'anim-speed-slider';
  speedLabel.textContent = 'Speed';
  const speedSlider = document.createElement('input');
  speedSlider.type = 'range';
  speedSlider.id = 'anim-speed-slider';
  speedSlider.min = '0.1';
  speedSlider.max = '2.5';
  speedSlider.step = '0.05';
  speedSlider.value = String(state.speed);
  const speedValue = document.createElement('span');
  speedValue.className = 'mono-readout';
  speedValue.textContent = `${state.speed.toFixed(2)}×`;
  syncRangeCssVars(speedSlider, `${state.speed.toFixed(2)}x`);
  speedSlider.addEventListener('input', () => {
    state.speed = Number(speedSlider.value) || 1;
    const text = `${state.speed.toFixed(2)}×`;
    speedValue.textContent = text;
    syncRangeCssVars(speedSlider, `${state.speed.toFixed(2)}x`);
  });
  speedField.append(speedLabel, speedSlider, speedValue);

  const styleGroup = document.createElement('div');
  styleGroup.className = 'bone-select-field';

  const moveLabel = document.createElement('label');
  moveLabel.htmlFor = 'anim-move-style-select';
  moveLabel.textContent = 'Move';
  const moveSelect = document.createElement('select');
  moveSelect.id = 'anim-move-style-select';
  moveSelect.addEventListener('change', () => {
    state.moveStyleOverride = moveSelect.value || undefined;
    emitCurrentPose();
  });

  const attackLabel = document.createElement('label');
  attackLabel.htmlFor = 'anim-attack-style-select';
  attackLabel.textContent = 'Attack';
  const attackSelect = document.createElement('select');
  attackSelect.id = 'anim-attack-style-select';
  attackSelect.addEventListener('change', () => {
    state.attackStyleOverride = attackSelect.value || undefined;
    emitCurrentPose();
  });

  styleGroup.append(moveLabel, moveSelect, attackLabel, attackSelect);

  transportGroup.append(playBtn, resetTimeBtn, timeReadout, speedField, styleGroup);
  topRow.append(clipGroup, transportGroup);

  // Bottom row: manual per-bone RX/RY/RZ sliders
  const manualRow = document.createElement('div');
  manualRow.className = 'anim-row anim-row-manual';

  const boneField = document.createElement('div');
  boneField.className = 'bone-select-field';
  const boneLabel = document.createElement('label');
  boneLabel.htmlFor = 'manual-bone-select';
  boneLabel.textContent = 'Bone';
  const boneSelect = document.createElement('select');
  boneSelect.id = 'manual-bone-select';
  boneSelect.addEventListener('change', () => {
    state.selectedBone = boneSelect.value || null;
    refreshAxisSliders();
  });
  boneField.append(boneLabel, boneSelect);

  const axisDefs: ReadonlyArray<{ axis: 0 | 1 | 2; id: string; label: string }> = [
    { axis: 0, id: 'bone-rx-slider', label: 'RX' },
    { axis: 1, id: 'bone-ry-slider', label: 'RY' },
    { axis: 2, id: 'bone-rz-slider', label: 'RZ' },
  ];
  const axisSliders: Array<{
    axis: 0 | 1 | 2;
    input: HTMLInputElement;
    readout: HTMLSpanElement;
  }> = [];

  const slidersWrap = document.createElement('div');
  slidersWrap.className = 'axis-sliders-wrap';

  for (const def of axisDefs) {
    const field = document.createElement('div');
    field.className = 'slider-field slider-axis';
    const label = document.createElement('label');
    label.htmlFor = def.id;
    label.textContent = def.label;
    const input = document.createElement('input');
    input.type = 'range';
    input.id = def.id;
    input.min = '-180';
    input.max = '180';
    input.step = '1';
    input.value = '0';
    const readout = document.createElement('span');
    readout.className = 'mono-readout axis-deg';
    readout.textContent = '0°';
    syncRangeCssVars(input, '0 degrees');

    input.addEventListener('input', () => {
      if (!state.selectedBone) return;
      const deg = Number(input.value) || 0;
      setBoneManualRotation(state, state.selectedBone, def.axis, deg);
      readout.textContent = `${deg}°`;
      syncRangeCssVars(input, `${deg} degrees`);
      emitCurrentPose();
    });

    field.append(label, input, readout);
    slidersWrap.appendChild(field);
    axisSliders.push({ axis: def.axis, input, readout });
  }

  const resetBoneBtn = document.createElement('button');
  resetBoneBtn.type = 'button';
  resetBoneBtn.className = 'btn btn-ghost';
  resetBoneBtn.textContent = 'Reset Bone';
  resetBoneBtn.addEventListener('click', () => {
    if (!state.selectedBone) return;
    resetBoneManualRotation(state, state.selectedBone);
    refreshAxisSliders();
    emitCurrentPose();
  });

  const resetAllBtn = document.createElement('button');
  resetAllBtn.type = 'button';
  resetAllBtn.className = 'btn btn-ghost';
  resetAllBtn.textContent = 'Reset All';
  resetAllBtn.addEventListener('click', () => {
    resetBoneManualRotation(state);
    refreshAxisSliders();
    emitCurrentPose();
  });

  manualRow.append(boneField, slidersWrap, resetBoneBtn, resetAllBtn);
  hostEl.append(topRow, manualRow);

  const emitCurrentPose = (): void => {
    if (!activeRig) return;
    const { pose, posedParts } = sampleAnimState(activeRig, state);
    onPose(posedParts, pose);
  };

  const refreshAxisSliders = (): void => {
    const enabled = Boolean(activeRig && state.selectedBone);
    const vec: Vec3 = state.selectedBone
      ? (state.manualOverrides[state.selectedBone] ?? [0, 0, 0])
      : [0, 0, 0];

    for (const item of axisSliders) {
      item.input.disabled = !enabled;
      const deg = vec[item.axis];
      item.input.value = String(deg);
      item.readout.textContent = `${deg}°`;
      syncRangeCssVars(item.input, `${deg} degrees`);
    }
    resetBoneBtn.disabled = !enabled;
    resetAllBtn.disabled = !activeRig || Object.keys(state.manualOverrides).length === 0;
  };

  const refreshControls = (): void => {
    for (const [id, btn] of clipButtons) {
      btn.setAttribute('aria-pressed', String(id === state.clip));
      btn.disabled = !activeRig;
    }
    playBtn.disabled = !activeRig;
    playBtn.textContent = state.playing ? 'Pause' : 'Play';
    playBtn.setAttribute('aria-pressed', String(state.playing));
    resetTimeBtn.disabled = !activeRig;
    timeReadout.textContent = `${state.timeSec.toFixed(2)}s`;
    refreshAxisSliders();
  };

  const populateStyles = (rig: ResolvedRig | null): void => {
    const fill = (
      sel: HTMLSelectElement,
      styles: string[],
      rigStyle: string | undefined,
      fallback: string,
    ): void => {
      sel.innerHTML = '';
      const defOpt = document.createElement('option');
      defOpt.value = '';
      defOpt.textContent = `Auto (${rigStyle ?? fallback})`;
      sel.appendChild(defOpt);
      for (const s of styles) {
        const opt = document.createElement('option');
        opt.value = s;
        opt.textContent = s;
        sel.appendChild(opt);
      }
      sel.disabled = !rig;
      sel.value = '';
    };
    state.moveStyleOverride = undefined;
    state.attackStyleOverride = undefined;
    fill(moveSelect, listMoveStyles(), rig?.meta.moveStyle, 'default');
    fill(attackSelect, listAttackStyles(), rig?.meta.attackStyle, 'charge');
  };

  const populateBones = (rig: ResolvedRig | null): void => {
    boneSelect.innerHTML = '';
    if (!rig || rig.bones.length === 0) {
      state.selectedBone = null;
      boneSelect.disabled = true;
      return;
    }

    boneSelect.disabled = false;
    const validBones = new Set<string>();
    for (const bone of rig.bones) {
      validBones.add(bone.name);
      const opt = document.createElement('option');
      opt.value = bone.name;
      opt.textContent = bone.parent ? `${bone.name} (${bone.parent})` : `${bone.name} (root)`;
      boneSelect.appendChild(opt);
    }

    // Prune stale manual overrides when switching rigs
    for (const key of Object.keys(state.manualOverrides)) {
      if (!validBones.has(key)) {
        delete state.manualOverrides[key];
      }
    }

    if (!state.selectedBone || !validBones.has(state.selectedBone)) {
      state.selectedBone = rig.bones[0].name;
    }
    boneSelect.value = state.selectedBone;
  };

  const loop = (nowMs: number): void => {
    if (disposed) return;
    if (lastFrameMs === 0) {
      lastFrameMs = nowMs;
    }
    const deltaSec = Math.min(0.1, (nowMs - lastFrameMs) / 1000);
    lastFrameMs = nowMs;

    if (activeRig && state.playing && state.clip !== 'rest') {
      advanceAnimTime(state, deltaSec);
      timeReadout.textContent = `${state.timeSec.toFixed(2)}s`;
      emitCurrentPose();
    }

    rafId = window.requestAnimationFrame(loop);
  };
  rafId = window.requestAnimationFrame(loop);
  refreshControls();

  return {
    setRig: (rig: ResolvedRig | null) => {
      activeRig = rig;
      populateStyles(rig);
      populateBones(rig);
      refreshControls();
      emitCurrentPose();
    },
    selectBone: (boneName: string | null) => {
      if (!activeRig || !boneName) return;
      if (activeRig.bones.some((b) => b.name === boneName)) {
        state.selectedBone = boneName;
        boneSelect.value = boneName;
        refreshAxisSliders();
      }
    },
    dispose: () => {
      disposed = true;
      window.cancelAnimationFrame(rafId);
    },
  };
}
