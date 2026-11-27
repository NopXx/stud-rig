import { eulerYXZToMat3, mat3Mul, mat3MulVec, type Mat3, type Vec3 } from './math';
import type { ResolvedBone, ResolvedPart, ResolvedRig } from './resolve';
import type {
  AttackStyle,
  CustomAttackParams,
  CustomMoveParams,
  KeyframeClip,
  KeyframeEase,
  MoveStyle,
} from './schema';

/** Supported built-in procedural `NodeAnim` animation clips. */
export const ANIM_CLIPS = ['rest', 'idle', 'hop', 'gallop', 'attack', 'stun'] as const;

/** Built-in clip name or any custom clip name authored in `rig.clips`. */
export type BuiltinAnimClip = (typeof ANIM_CLIPS)[number];
export type AnimClip = BuiltinAnimClip | (string & {});

/** Sampled rig pose containing root world translation and per-bone local YXZ Euler angles (degrees). */
export interface RigPose {
  rootOffset: Vec3;
  bones: Record<string, Vec3>;
}

/** Posed world transform for a single `ResolvedPart`. */
export interface PosedPart {
  part: ResolvedPart;
  pos: Vec3;
  rotMat: Mat3;
}

export interface StyleOverride {
  moveStyle?: MoveStyle;
  attackStyle?: AttackStyle;
}

const RAD_TO_DEG = 180 / Math.PI;
const IDENTITY_MAT3: Mat3 = [1, 0, 0, 0, 1, 0, 0, 0, 1];

// NodeAnim default timing & curve constants (matching Gourmet Odyssey NodeAnim.client.luau)
const HOP_CROUCH_SEC = 0.09;
const HOP_AIR_SEC = 0.24;
const HOP_PERIOD_SEC = 0.5;
const HOP_HEIGHT = 0.8;

const GALLOP_FREQ = 26;
const GALLOP_AMP = 0.5;

const ATTACK_WINDUP_SEC = 0.6;
const ATTACK_LUNGE_SEC = 0.4;
const ATTACK_PERIOD_SEC = ATTACK_WINDUP_SEC + ATTACK_LUNGE_SEC;

export interface MotionParams {
  rootOffset: Vec3;
  bodyRot: Vec3;
  reach: number;
  trot: number;
  paw: number;
  headP: number;
  headY: number;
  tailP: number;
  tailY: number;
  flap: number;
}

export type MoveStyleHandler = (
  clip: 'idle' | 'hop' | 'gallop',
  t: number,
  base: MotionParams,
) => MotionParams;

export type AttackStyleHandler = (t: number, base: MotionParams) => MotionParams;

function cleanZero(n: number): number {
  return n === 0 ? 0 : n;
}

function radToDeg(rad: number): number {
  return cleanZero(rad * RAD_TO_DEG);
}

function positiveMod(value: number, period: number): number {
  const m = value % period;
  return m < 0 ? m + period : m;
}

function add3(a: Vec3, b: Vec3): Vec3 {
  return [cleanZero(a[0] + b[0]), cleanZero(a[1] + b[1]), cleanZero(a[2] + b[2])];
}

function sub3(a: Vec3, b: Vec3): Vec3 {
  return [cleanZero(a[0] - b[0]), cleanZero(a[1] - b[1]), cleanZero(a[2] - b[2])];
}

function createParametricMoveHandler(cfg: CustomMoveParams): MoveStyleHandler {
  const mode = cfg.mode ?? 'hop';
  const hopHeight = cfg.hopHeight ?? HOP_HEIGHT;
  const hopPeriod = cfg.hopPeriod ?? HOP_PERIOD_SEC;
  const gallopFreq = cfg.gallopFreq ?? GALLOP_FREQ;
  const gallopAmp = cfg.gallopAmp ?? GALLOP_AMP;
  const waddleDeg = cfg.waddleDeg ?? 0;
  const pitchDeg = cfg.pitchDeg ?? -8;
  const headBob = cfg.headBob ?? 0.05;
  const wingFlap = cfg.wingFlap ?? 0.8;

  return (clip, t, m) => {
    if (clip === 'idle') {
      m.rootOffset = [0, 0.025 * Math.sin(t * 4.5), 0];
      m.bodyRot = [1.5 * Math.sin(t * 2.2), 0, waddleDeg * 0.15 * Math.sin(t * 2.2)];
      m.headP = headBob * Math.sin(t * 4.5);
      return m;
    }

    if (clip === 'hop') {
      if (mode === 'glide') {
        m.rootOffset = [0.06 * Math.sin(t * 5), 0.015 * Math.sin(t * 10), 0];
        m.bodyRot = [1.5 * Math.sin(t * 5), 4 * Math.sin(t * 5), waddleDeg * Math.sin(t * 5)];
        m.trot = gallopAmp * 0.4 * Math.sin(t * 10);
        m.headP = headBob * Math.sin(t * 5);
        return m;
      }

      if (mode === 'walk') {
        const w = t * (gallopFreq * 0.55);
        m.trot = gallopAmp * 0.85 * Math.sin(w);
        m.rootOffset = [0, Math.max(0, hopHeight * 0.25 * Math.abs(Math.sin(w))), 0];
        m.bodyRot = [pitchDeg * 0.35 + 2.5 * Math.sin(w * 2), 0, waddleDeg * Math.sin(w)];
        m.headP = headBob * Math.sin(w * 2);
        m.flap = wingFlap * 0.35 * Math.sin(w * 2);
        return m;
      }

      const ht = positiveMod(t, hopPeriod);
      const crouchSec = HOP_CROUCH_SEC * (hopPeriod / HOP_PERIOD_SEC);
      const airSec = HOP_AIR_SEC * (hopPeriod / HOP_PERIOD_SEC);
      if (ht < crouchSec) {
        const s = Math.sin((ht / crouchSec) * Math.PI);
        m.reach = -0.3 * s;
        m.rootOffset = [0, -0.06 * s, 0];
        m.bodyRot = [-5 * s, 0, 0];
        m.headP = -headBob * 1.4 * s;
      } else if (ht < crouchSec + airSec) {
        const p = (ht - crouchSec) / airSec;
        const lift = 4 * hopHeight * p * (1 - p);
        m.reach = 0.6 * Math.sin(p * Math.PI);
        m.flap = wingFlap * Math.sin(ht * 40);
        m.rootOffset = [0, lift, 0];
        m.bodyRot = [8 * Math.cos(p * Math.PI), 0, waddleDeg * 0.4 * Math.sin(p * Math.PI * 2)];
        m.headP = headBob * 1.5 * Math.sin(p * Math.PI);
      }
      return m;
    }

    // gallop / fast movement
    m.trot = gallopAmp * Math.sin(t * gallopFreq);
    m.flap = wingFlap * Math.sin(t * 40);
    m.headP = -0.18 + headBob * Math.sin(t * gallopFreq * 0.5);
    m.tailP = 0.4;
    m.tailY = 0.15 * Math.sin(t * 20);
    const bounce = mode === 'glide' ? 0.02 : Math.min(0.28, 0.14 * (hopHeight / HOP_HEIGHT));
    m.rootOffset = [0, bounce * Math.abs(Math.sin(t * gallopFreq * 0.5)), 0];
    m.bodyRot = [
      pitchDeg + 3 * Math.sin(t * gallopFreq),
      0,
      waddleDeg * Math.sin(t * gallopFreq * 0.5),
    ];
    return m;
  };
}

function createParametricAttackHandler(cfg: CustomAttackParams): AttackStyleHandler {
  const lungeDist = cfg.lungeDist ?? 2.2;
  const lungeLift = cfg.lungeLift ?? 0.35;
  const headWindup = cfg.headWindupPitch ?? -0.25;
  const headImpact = cfg.headImpactPitch ?? -0.15;
  const bodyWindup = cfg.bodyWindupDeg ?? -12;
  const bodyImpact = cfg.bodyImpactDeg ?? -12;
  const doubleStrike = cfg.doubleStrike ?? false;

  return (t, m) => {
    const at = positiveMod(t, ATTACK_PERIOD_SEC);
    m.tailP = 0.45;
    m.tailY = 0.18 * Math.sin(t * 20);

    if (at < ATTACK_WINDUP_SEC) {
      const x = at / ATTACK_WINDUP_SEC;
      const k = Math.sin(Math.min(x / 0.65, 1) * Math.PI * 0.5);
      m.headP = headWindup * k;
      m.paw = x < 0.65 ? 0.5 * Math.max(0, Math.sin(at * 18)) : 0;
      m.rootOffset = [0, -0.09 * k, 0.6 * k];
      m.bodyRot = [bodyWindup * k, 0, x >= 0.65 ? 4 * Math.sin(t * 50) : 0];
      return m;
    }

    const lx = (at - ATTACK_WINDUP_SEC) / ATTACK_LUNGE_SEC;
    const pulse = doubleStrike
      ? Math.max(0, Math.sin(lx * Math.PI * 2))
      : Math.sin(lx * Math.PI);
    m.rootOffset = [0, lungeLift * pulse, -lungeDist * pulse];
    m.bodyRot = [bodyImpact * pulse, 0, 0];
    m.headP = headImpact * pulse;
    m.trot = GALLOP_AMP * Math.sin(t * GALLOP_FREQ);
    m.flap = 0.85 * Math.sin(t * 42);
    return m;
  };
}

// ============================================================================
// Open Style Registries (supports unlimited custom move & attack styles!)
// ============================================================================

const MOVE_STYLE_REGISTRY = new Map<string, MoveStyleHandler>();
const ATTACK_STYLE_REGISTRY = new Map<string, AttackStyleHandler>();

/** Registers (or overrides) a named procedural move style for `idle` / `hop` / `gallop`. */
export function registerMoveStyle(name: MoveStyle, handler: MoveStyleHandler): void {
  MOVE_STYLE_REGISTRY.set(name, handler);
}

/** Registers (or overrides) a named procedural attack style for `attack`. */
export function registerAttackStyle(name: AttackStyle, handler: AttackStyleHandler): void {
  ATTACK_STYLE_REGISTRY.set(name, handler);
}

/** Lists all currently registered move style names. */
export function listMoveStyles(): string[] {
  return Array.from(MOVE_STYLE_REGISTRY.keys());
}

/** Lists all currently registered attack style names. */
export function listAttackStyles(): string[] {
  return Array.from(ATTACK_STYLE_REGISTRY.keys());
}

// --- Built-in Move Styles ---

registerMoveStyle('default', (clip, t, m) => {
  if (clip === 'idle') {
    m.rootOffset = [0, 0.025 * Math.sin(t * 4.5), 0];
    m.bodyRot = [1.5 * Math.sin(t * 2.2), 0, 0];
    return m;
  }
  if (clip === 'hop') {
    const ht = positiveMod(t, HOP_PERIOD_SEC);
    if (ht < HOP_CROUCH_SEC) {
      const s = Math.sin((ht / HOP_CROUCH_SEC) * Math.PI);
      m.reach = -0.3 * s;
      m.rootOffset = [0, -0.06 * s, 0];
      m.bodyRot = [-5 * s, 0, 0];
    } else if (ht < HOP_CROUCH_SEC + HOP_AIR_SEC) {
      const p = (ht - HOP_CROUCH_SEC) / HOP_AIR_SEC;
      const lift = 4 * HOP_HEIGHT * p * (1 - p);
      m.reach = 0.6 * Math.sin(p * Math.PI);
      m.flap = 0.8 * Math.sin(ht * 40);
      m.rootOffset = [0, lift, 0];
      m.bodyRot = [8 * Math.cos(p * Math.PI), 0, 0];
    }
    return m;
  }
  // gallop
  m.trot = GALLOP_AMP * Math.sin(t * GALLOP_FREQ);
  m.flap = 0.8 * Math.sin(t * 40);
  m.headP = -0.2 + 0.05 * Math.sin(t * 4.5);
  m.tailP = 0.4;
  m.tailY = 0.15 * Math.sin(t * 20);
  m.rootOffset = [0, 0.14 * Math.abs(Math.sin(t * GALLOP_FREQ * 0.5)), 0];
  m.bodyRot = [-8 + 3 * Math.sin(t * GALLOP_FREQ), 0, 0];
  return m;
});

registerMoveStyle(
  'bunny_bounce',
  createParametricMoveHandler({
    mode: 'hop',
    hopHeight: 1.25,
    hopPeriod: 0.46,
    gallopFreq: 28,
    gallopAmp: 0.62,
    waddleDeg: 2,
    pitchDeg: -6,
    headBob: 0.16,
    wingFlap: 0.4,
  }),
);

registerMoveStyle('chicken_strut', (clip, t, m) => {
  if (clip === 'idle') {
    m.rootOffset = [0, 0.03 * Math.sin(t * 5.2), 0];
    m.bodyRot = [2.2 * Math.sin(t * 2.6), 0, 1.5 * Math.sin(t * 2.6)];
    m.headP = 0.14 * Math.sin(t * 5.2);
    m.flap = 0.14 * Math.sin(t * 4);
    return m;
  }
  if (clip === 'hop') {
    // Jaunty bipedal chicken strut: alternating steps, classic head-bob, wing balance flutter
    const w = t * 11;
    m.trot = 0.55 * Math.sin(w);
    m.rootOffset = [0, 0.12 * Math.abs(Math.sin(w)), 0];
    m.bodyRot = [-4 + 3.5 * Math.sin(w * 2), 0, 6.5 * Math.sin(w)];
    m.headP = -0.06 + 0.28 * Math.sin(w * 2 + 0.6);
    m.tailP = 0.18 + 0.14 * Math.sin(w * 2);
    m.flap = 0.28 * Math.sin(w * 2);
    return m;
  }
  // gallop: frantic fluttering chicken dash!
  const w = t * 24;
  m.trot = 0.68 * Math.sin(w);
  m.flap = 1.05 * Math.sin(t * 44);
  m.headP = -0.22 + 0.2 * Math.sin(w);
  m.tailP = 0.45;
  m.rootOffset = [0, 0.24 * Math.abs(Math.sin(w * 0.5)), 0];
  m.bodyRot = [-11 + 4 * Math.sin(w), 0, 5 * Math.sin(w * 0.5)];
  return m;
});

registerMoveStyle('fawn_prance', (clip, t, m) => {
  if (clip === 'idle') {
    m.rootOffset = [0, 0.025 * Math.sin(t * 4), 0];
    m.bodyRot = [1.2 * Math.sin(t * 2), 0, 0];
    m.headP = 0.08 + 0.06 * Math.sin(t * 3.5);
    m.tailY = 0.35 * Math.sin(t * 8);
    return m;
  }
  if (clip === 'hop') {
    // Graceful high-stepping deer prance/bound with proud lifted head
    const ht = positiveMod(t, 0.56);
    if (ht < 0.1) {
      const s = Math.sin((ht / 0.1) * Math.PI);
      m.reach = -0.35 * s;
      m.rootOffset = [0, -0.07 * s, 0];
      m.bodyRot = [-4 * s, 0, 0];
      m.headP = 0.12;
    } else if (ht < 0.4) {
      const p = (ht - 0.1) / 0.3;
      const lift = 4 * 1.15 * p * (1 - p);
      m.reach = 0.72 * Math.sin(p * Math.PI);
      m.rootOffset = [0, lift, 0];
      m.bodyRot = [11 * Math.cos(p * Math.PI), 0, 0];
      m.headP = 0.18 * Math.sin(p * Math.PI);
      m.tailP = 0.45 * Math.sin(p * Math.PI);
    }
    return m;
  }
  // gallop: airy bounding fawn gallop
  const w = t * 22;
  m.trot = 0.62 * Math.sin(w);
  m.reach = 0.22 * Math.cos(w);
  m.headP = 0.05 + 0.08 * Math.sin(w);
  m.tailP = 0.5;
  m.tailY = 0.25 * Math.sin(t * 18);
  m.rootOffset = [0, 0.26 * Math.abs(Math.sin(w * 0.5)), 0];
  m.bodyRot = [-5 + 7 * Math.sin(w), 0, 0];
  return m;
});

registerMoveStyle(
  'heavy_lumber',
  createParametricMoveHandler({
    mode: 'walk',
    hopHeight: 0.22,
    hopPeriod: 0.72,
    gallopFreq: 14,
    gallopAmp: 0.36,
    waddleDeg: 7.5,
    pitchDeg: -4,
    headBob: 0.07,
    wingFlap: 0.2,
  }),
);

registerMoveStyle(
  'boar_trot',
  createParametricMoveHandler({
    mode: 'walk',
    hopHeight: 0.45,
    hopPeriod: 0.44,
    gallopFreq: 26,
    gallopAmp: 0.56,
    waddleDeg: 3.5,
    pitchDeg: -10,
    headBob: 0.12,
    wingFlap: 0.3,
  }),
);

registerMoveStyle(
  'glide',
  createParametricMoveHandler({
    mode: 'glide',
    hopHeight: 0.05,
    hopPeriod: 0.6,
    gallopFreq: 12,
    gallopAmp: 0.25,
    waddleDeg: 4,
    pitchDeg: -2,
    headBob: 0.08,
    wingFlap: 0.1,
  }),
);

// --- Built-in Attack Styles ---

registerAttackStyle('charge', (t, m) => {
  const at = positiveMod(t, ATTACK_PERIOD_SEC);
  m.headP = -0.2 + 0.05 * Math.sin(t * 4.5);
  m.tailP = 0.4;
  m.tailY = 0.15 * Math.sin(t * 20);

  if (at < ATTACK_WINDUP_SEC) {
    const x = at / ATTACK_WINDUP_SEC;
    const k = Math.sin(Math.min(x / 0.6, 1) * Math.PI);
    let back = 0.7 * k;
    let side = 0;
    let roll = 0;

    if (x < 0.65) {
      back += 0.1 * Math.sin(at * 18) * k;
      m.paw = 0.55 * Math.max(0, Math.sin(at * 18));
    } else {
      const tense = (x - 0.65) / 0.35;
      roll = 4 * tense * Math.sin(t * 50);
      side = 0.05 * tense * Math.sin(t * 43);
    }

    m.rootOffset = [side, -0.08 * k, back];
    m.bodyRot = [-7 - 12 * k, 0, roll];
  } else {
    const lx = (at - ATTACK_WINDUP_SEC) / ATTACK_LUNGE_SEC;
    const out =
      lx < 0.3
        ? 1 - Math.pow(1 - lx / 0.3, 3)
        : 1 - Math.sin(((lx - 0.3) / 0.7) * Math.PI);
    const lift = 0.35 * Math.sin(Math.PI * Math.min(lx / 0.45, 1));
    m.rootOffset = [0, lift, -2.2 * out];
    m.bodyRot = [-7 - 12 * out, 0, 0];
    m.trot = GALLOP_AMP * Math.sin(t * GALLOP_FREQ);
    m.flap = 0.8 * Math.sin(t * 40);
  }
  return m;
});

registerAttackStyle('headbutt_toss', (t, m) => {
  const at = positiveMod(t, ATTACK_PERIOD_SEC);
  m.tailP = 0.55;
  m.tailY = 0.18 * Math.sin(t * 22);
  const windupEnd = 0.5;
  const chargeEnd = 0.72;
  const tossEnd = 0.88;

  if (at < windupEnd) {
    const x = at / windupEnd;
    const k = Math.sin(Math.min(x / 0.7, 1) * Math.PI * 0.5);
    let back = 0.55 * k;
    let side = 0;
    let roll = 0;
    if (x < 0.6) {
      back += 0.08 * Math.sin(at * 20) * k;
      m.paw = 0.5 * Math.max(0, Math.sin(at * 20));
    } else {
      const tense = (x - 0.6) / 0.4;
      roll = 3.5 * tense * Math.sin(t * 52);
      side = 0.04 * tense * Math.sin(t * 45);
    }
    m.headP = -0.62 * k;
    m.rootOffset = [side, -0.14 * k, back];
    m.bodyRot = [-10 * k, 0, roll];
  } else if (at < chargeEnd) {
    const lx = (at - windupEnd) / (chargeEnd - windupEnd);
    const ease = 1 - Math.pow(1 - lx, 2);
    const z = 0.55 * (1 - ease) - 2.35 * ease;
    const lift = 0.22 * Math.sin(lx * Math.PI);
    m.headP = -0.68;
    m.rootOffset = [0, lift - 0.06, z];
    m.bodyRot = [-12, 0, 0];
    m.trot = 0.58 * Math.sin(t * 28);
    m.flap = 0.7 * Math.sin(t * 36);
  } else if (at < tossEnd) {
    const tx = (at - chargeEnd) / (tossEnd - chargeEnd);
    const whip = Math.sin(tx * Math.PI);
    const z = -2.35 + 0.35 * tx;
    m.headP = -0.68 + 1.42 * whip;
    m.headY = 0.16 * whip;
    m.reach = 0.45 * whip;
    m.rootOffset = [0, 0.32 * whip, z];
    m.bodyRot = [-12 + 30 * whip, 0, 0];
    m.flap = 0.9 * whip;
  } else {
    const rx = (at - tossEnd) / (ATTACK_PERIOD_SEC - tossEnd);
    const settle = 1 - rx;
    const hop = 0.24 * Math.sin(rx * Math.PI);
    m.headP = 0.12 * settle;
    m.rootOffset = [0, hop, -2.0 * settle];
    m.bodyRot = [4 * settle, 0, 0];
    m.trot = 0.4 * settle * Math.sin(t * 26);
  }
  return m;
});

registerAttackStyle('peck_flurry', (t, m) => {
  const at = positiveMod(t, ATTACK_PERIOD_SEC);
  m.tailP = 0.55;
  if (at < 0.45) {
    const k = Math.sin((at / 0.45) * Math.PI * 0.5);
    m.rootOffset = [0, 0.08 * k, 0.45 * k];
    m.bodyRot = [10 * k, 0, 0];
    m.headP = 0.32 * k;
    m.flap = 0.95 * Math.sin(at * 34);
  } else {
    const lx = (at - 0.45) / 0.55;
    const peck = Math.abs(Math.sin(lx * Math.PI * 2));
    const z = -1.85 * Math.sin(lx * Math.PI);
    m.rootOffset = [0, 0.38 * Math.sin(lx * Math.PI), z];
    m.bodyRot = [-18 * peck, 0, 0];
    m.headP = -0.65 * peck;
    m.flap = 1.15 * Math.sin(t * 48);
    m.trot = 0.5 * Math.sin(t * 28);
  }
  return m;
});

registerAttackStyle('pounce_slam', (t, m) => {
  const at = positiveMod(t, ATTACK_PERIOD_SEC);
  m.tailP = 0.4;
  if (at < 0.45) {
    const k = Math.sin((at / 0.45) * Math.PI * 0.5);
    m.reach = -0.45 * k;
    m.rootOffset = [0, -0.18 * k, 0.5 * k];
    m.bodyRot = [-14 * k, 0, 0];
    m.headP = 0.15 * k;
  } else if (at < 0.8) {
    const p = (at - 0.45) / 0.35;
    const arc = Math.sin(p * Math.PI);
    m.reach = 0.8 * arc;
    m.rootOffset = [0, 1.45 * arc, -2.1 * p];
    m.bodyRot = [16 * Math.cos(p * Math.PI), 0, 0];
    m.headP = -0.25 * p;
  } else {
    const rx = (at - 0.8) / 0.2;
    const slam = Math.sin(rx * Math.PI);
    m.rootOffset = [0, -0.16 * slam, -2.1 * (1 - rx)];
    m.bodyRot = [-8 * slam, 0, 0];
    m.reach = -0.3 * slam;
  }
  return m;
});

registerAttackStyle(
  'shell_ram',
  createParametricAttackHandler({
    lungeDist: 2.0,
    lungeLift: 0.12,
    headWindupPitch: -0.35,
    headImpactPitch: -0.45,
    bodyWindupDeg: -6,
    bodyImpactDeg: -10,
    doubleStrike: false,
  }),
);

function computeMotionParams(
  clip: AnimClip,
  timeSec: number,
  moveStyle: MoveStyle = 'default',
  attackStyle: AttackStyle = 'charge',
  customMove?: CustomMoveParams,
  customAttack?: CustomAttackParams,
): MotionParams {
  if (clip === 'rest') {
    return {
      rootOffset: [0, 0, 0],
      bodyRot: [0, 0, 0],
      reach: 0,
      trot: 0,
      paw: 0,
      headP: 0,
      headY: 0,
      tailP: 0,
      tailY: 0,
      flap: 0,
    };
  }

  const t = timeSec;
  const base: MotionParams = {
    rootOffset: [0, 0, 0],
    bodyRot: [0, 0, 0],
    reach: 0,
    trot: 0,
    paw: 0,
    headP: 0.05 * Math.sin(t * 4.5),
    headY: 0,
    tailP: 0,
    tailY: 0.25 * Math.sin(t * 6),
    flap: 0.08 * Math.sin(t * 3),
  };

  let out = base;
  if (clip === 'idle' || clip === 'hop' || clip === 'gallop') {
    const handler =
      customMove !== undefined
        ? createParametricMoveHandler(customMove)
        : (MOVE_STYLE_REGISTRY.get(moveStyle) ?? MOVE_STYLE_REGISTRY.get('default')!);
    out = handler(clip as 'idle' | 'hop' | 'gallop', t, base);
  } else if (clip === 'attack') {
    const handler =
      customAttack !== undefined
        ? createParametricAttackHandler(customAttack)
        : (ATTACK_STYLE_REGISTRY.get(attackStyle) ?? ATTACK_STYLE_REGISTRY.get('charge')!);
    out = handler(t, base);
  } else if (clip === 'stun') {
    const w = t * 6;
    base.reach = 0.12 * Math.sin(w);
    base.headP = -0.2 + 0.05 * Math.sin(t * 4.5);
    base.headY = 0.3 * Math.cos(w);
    base.tailP = -0.2;
    base.tailY = 0;
    base.flap = 0.15 * Math.sin(w);
    base.rootOffset = [0, -0.06 - 0.03 * Math.sin(w * 2), 0];
    base.bodyRot = [1, 14 * Math.cos(w), 12 * Math.sin(w)];
    out = base;
  }

  return {
    ...out,
    rootOffset: [
      cleanZero(out.rootOffset[0]),
      cleanZero(out.rootOffset[1]),
      cleanZero(out.rootOffset[2]),
    ],
    bodyRot: [cleanZero(out.bodyRot[0]), cleanZero(out.bodyRot[1]), cleanZero(out.bodyRot[2])],
  };
}

function baseBoneAngles(
  boneName: string,
  rootBoneName: string | undefined,
  m: MotionParams,
): Vec3 {
  if (boneName === rootBoneName) {
    return m.bodyRot;
  }

  switch (boneName) {
    case 'LegFL':
    case 'LegL':
      return [radToDeg(m.reach + m.trot), 0, 0];
    case 'LegFR':
    case 'LegR':
      return [radToDeg(m.reach - m.trot + m.paw), 0, 0];
    case 'LegBL':
      return [radToDeg(-m.reach - m.trot), 0, 0];
    case 'LegBR':
      return [radToDeg(-m.reach + m.trot), 0, 0];
    case 'HeadJoint':
    case 'Head':
      return [radToDeg(m.headP), radToDeg(m.headY), 0];
    case 'TailJoint':
    case 'Tail':
      return [radToDeg(-m.tailP), radToDeg(m.tailY), 0];
    case 'WingJointL':
    case 'WingL':
      return [0, 0, radToDeg(-m.flap)];
    case 'WingJointR':
    case 'WingR':
      return [0, 0, radToDeg(m.flap)];
    default:
      return [0, 0, 0];
  }
}

function applyEase(u: number, ease: KeyframeEase | undefined): number {
  const c = Math.max(0, Math.min(1, u));
  switch (ease) {
    case 'smooth':
      return c * c * (3 - 2 * c);
    case 'easeIn':
      return c * c;
    case 'easeOut':
      return 1 - (1 - c) * (1 - c);
    default:
      return c;
  }
}

function lerp3(a: Vec3, b: Vec3, u: number): Vec3 {
  return [
    cleanZero(a[0] + (b[0] - a[0]) * u),
    cleanZero(a[1] + (b[1] - a[1]) * u),
    cleanZero(a[2] + (b[2] - a[2]) * u),
  ];
}

const ZERO3: Vec3 = [0, 0, 0];

/**
 * Samples an agent-authored keyframe clip (`rig.clips[name]`) at `timeSec`.
 * Supports arbitrary bone rotations and root translations with per-keyframe easing.
 */
export function sampleKeyframeClip(clip: KeyframeClip, timeSec: number): RigPose {
  const sorted = [...clip.keyframes].sort((a, b) => a.t - b.t);
  const rawU = timeSec / clip.duration;
  const u = clip.loop ? positiveMod(rawU, 1) : Math.max(0, Math.min(1, rawU));

  let k0 = sorted[0];
  let k1 = sorted[sorted.length - 1];
  for (let i = 0; i < sorted.length - 1; i++) {
    if (u >= sorted[i].t && u <= sorted[i + 1].t) {
      k0 = sorted[i];
      k1 = sorted[i + 1];
      break;
    }
  }
  if (u < sorted[0].t) {
    k0 = sorted[0];
    k1 = sorted[0];
  } else if (u > sorted[sorted.length - 1].t) {
    k0 = sorted[sorted.length - 1];
    k1 = sorted[sorted.length - 1];
  }

  const span = k1.t - k0.t;
  const alpha = span > 1e-6 ? applyEase((u - k0.t) / span, k1.ease ?? k0.ease) : 0;
  const rootOffset = lerp3(k0.rootOffset ?? ZERO3, k1.rootOffset ?? ZERO3, alpha);

  const boneNames = new Set<string>([
    ...Object.keys(k0.bones ?? {}),
    ...Object.keys(k1.bones ?? {}),
  ]);
  const bones: Record<string, Vec3> = {};
  for (const name of boneNames) {
    bones[name] = lerp3(k0.bones?.[name] ?? ZERO3, k1.bones?.[name] ?? ZERO3, alpha);
  }
  return { rootOffset, bones };
}

/**
 * Samples a procedural `NodeAnim` pose (or custom `rig.clips[clip]` keyframe clip) at `timeSec`,
 * adding optional per-bone manual Euler angle overrides (in degrees) and live style overrides.
 */
export function samplePose(
  rig: ResolvedRig,
  clip: AnimClip,
  timeSec: number,
  manual?: Record<string, Vec3>,
  styleOverride?: StyleOverride,
): RigPose {
  const hasStyleOverride =
    (clip === 'attack' && styleOverride?.attackStyle !== undefined) ||
    ((clip === 'idle' || clip === 'hop' || clip === 'gallop') &&
      styleOverride?.moveStyle !== undefined);

  const customClip = !hasStyleOverride ? rig.clips?.[clip] : undefined;
  if (customClip) {
    const sampled = sampleKeyframeClip(customClip, timeSec);
    const bones: Record<string, Vec3> = {};
    for (const bone of rig.bones) {
      const base = sampled.bones[bone.name] ?? ZERO3;
      const override = manual?.[bone.name];
      bones[bone.name] = override ? add3(base, override) : [base[0], base[1], base[2]];
    }
    return { rootOffset: sampled.rootOffset, bones };
  }

  const moveStyle = styleOverride?.moveStyle ?? rig.meta.moveStyle ?? 'default';
  const attackStyle = styleOverride?.attackStyle ?? rig.meta.attackStyle ?? 'charge';
  const useCustomMove = styleOverride?.moveStyle === undefined ? rig.styles?.move : undefined;
  const useCustomAttack = styleOverride?.attackStyle === undefined ? rig.styles?.attack : undefined;
  const motion = computeMotionParams(
    clip,
    timeSec,
    moveStyle,
    attackStyle,
    useCustomMove,
    useCustomAttack,
  );
  const rootBoneName =
    rig.bones.find((b) => b.name === 'Body')?.name ??
    rig.bones.find((b) => b.parent === null)?.name;

  const bones: Record<string, Vec3> = {};
  for (const bone of rig.bones) {
    const base = baseBoneAngles(bone.name, rootBoneName, motion);
    const override = manual?.[bone.name];
    bones[bone.name] = override ? add3(base, override) : [base[0], base[1], base[2]];
  }

  return {
    rootOffset: motion.rootOffset,
    bones,
  };
}

interface WorldBoneTransform {
  rot: Mat3;
  trans: Vec3;
}

/**
 * Applies a `RigPose` via hierarchical forward kinematics around each bone's world pivot,
 * propagating `rootOffset` and parent bone rotations down to all descendant parts.
 */
export function applyPoseToParts(rig: ResolvedRig, pose: RigPose): PosedPart[] {
  const boneMap = new Map<string, ResolvedBone>();
  for (const bone of rig.bones) {
    boneMap.set(bone.name, bone);
  }

  const cache = new Map<string, WorldBoneTransform>();

  const getBoneTransform = (boneName: string, visiting = new Set<string>()): WorldBoneTransform => {
    const cached = cache.get(boneName);
    if (cached) return cached;

    const bone = boneMap.get(boneName);
    if (!bone || visiting.has(boneName)) {
      return { rot: IDENTITY_MAT3, trans: [0, 0, 0] };
    }

    visiting.add(boneName);
    const localEuler = pose.bones[boneName] ?? [0, 0, 0];
    const localRot = eulerYXZToMat3(localEuler);

    let rot: Mat3;
    let posedPivot: Vec3;

    if (bone.parent === null) {
      rot = localRot;
      posedPivot = add3(bone.pivot, pose.rootOffset);
    } else {
      const parentTf = getBoneTransform(bone.parent, visiting);
      rot = mat3Mul(parentTf.rot, localRot);
      posedPivot = add3(mat3MulVec(parentTf.rot, bone.pivot), parentTf.trans);
    }

    const trans = sub3(posedPivot, mat3MulVec(rot, bone.pivot));
    const result: WorldBoneTransform = { rot, trans };
    cache.set(boneName, result);
    return result;
  };

  return rig.parts.map((part) => {
    const tf = getBoneTransform(part.bone);
    return {
      part,
      pos: add3(mat3MulVec(tf.rot, part.pos), tf.trans),
      rotMat: mat3Mul(tf.rot, part.rotMat),
    };
  });
}
