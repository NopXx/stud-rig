import { eulerYXZToMat3, mat3Mul, mat3MulVec, type Mat3, type Vec3 } from './math';
import type { ResolvedBone, ResolvedPart, ResolvedRig } from './resolve';

/** Supported procedural `NodeAnim` animation clips. */
export const ANIM_CLIPS = ['rest', 'idle', 'hop', 'gallop', 'attack', 'stun'] as const;

/** Union of supported procedural animation clip names. */
export type AnimClip = (typeof ANIM_CLIPS)[number];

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

const RAD_TO_DEG = 180 / Math.PI;
const IDENTITY_MAT3: Mat3 = [1, 0, 0, 0, 1, 0, 0, 0, 1];

// NodeAnim timing & curve constants (matching Gourmet Odyssey NodeAnim.client.luau)
const HOP_CROUCH_SEC = 0.09;
const HOP_AIR_SEC = 0.24;
const HOP_PERIOD_SEC = 0.5;
const HOP_HEIGHT = 0.8;

const GALLOP_FREQ = 26;
const GALLOP_AMP = 0.5;

const ATTACK_WINDUP_SEC = 0.6;
const ATTACK_LUNGE_SEC = 0.4;
const ATTACK_PERIOD_SEC = ATTACK_WINDUP_SEC + ATTACK_LUNGE_SEC;

interface MotionParams {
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

function computeMotionParams(clip: AnimClip, timeSec: number): MotionParams {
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
  let headP = 0.05 * Math.sin(t * 4.5);
  let headY = 0;
  let tailP = 0;
  let tailY = 0.25 * Math.sin(t * 6);
  let flap = 0.08 * Math.sin(t * 3);
  let reach = 0;
  let trot = 0;
  let paw = 0;
  let rootOffset: Vec3 = [0, 0, 0];
  let bodyRot: Vec3 = [0, 0, 0];

  switch (clip) {
    case 'idle': {
      rootOffset = [0, 0.025 * Math.sin(t * 4.5), 0];
      bodyRot = [1.5 * Math.sin(t * 2.2), 0, 0];
      break;
    }

    case 'hop': {
      const ht = positiveMod(t, HOP_PERIOD_SEC);
      if (ht < HOP_CROUCH_SEC) {
        const s = Math.sin((ht / HOP_CROUCH_SEC) * Math.PI);
        reach = -0.3 * s;
        rootOffset = [0, -0.06 * s, 0];
        bodyRot = [-5 * s, 0, 0];
      } else if (ht < HOP_CROUCH_SEC + HOP_AIR_SEC) {
        const p = (ht - HOP_CROUCH_SEC) / HOP_AIR_SEC;
        const lift = 4 * HOP_HEIGHT * p * (1 - p);
        reach = 0.6 * Math.sin(p * Math.PI);
        flap = 0.8 * Math.sin(ht * 40);
        rootOffset = [0, lift, 0];
        bodyRot = [8 * Math.cos(p * Math.PI), 0, 0];
      }
      break;
    }

    case 'gallop': {
      trot = GALLOP_AMP * Math.sin(t * GALLOP_FREQ);
      flap = 0.8 * Math.sin(t * 40);
      headP = -0.2 + 0.05 * Math.sin(t * 4.5);
      tailP = 0.4;
      tailY = 0.15 * Math.sin(t * 20);
      rootOffset = [0, 0.14 * Math.abs(Math.sin(t * GALLOP_FREQ * 0.5)), 0];
      bodyRot = [-8 + 3 * Math.sin(t * GALLOP_FREQ), 0, 0];
      break;
    }

    case 'attack': {
      const at = positiveMod(t, ATTACK_PERIOD_SEC);
      headP = -0.2 + 0.05 * Math.sin(t * 4.5);
      tailP = 0.4;
      tailY = 0.15 * Math.sin(t * 20);

      if (at < ATTACK_WINDUP_SEC) {
        const x = at / ATTACK_WINDUP_SEC;
        const k = Math.sin(Math.min(x / 0.6, 1) * Math.PI);
        let back = 0.7 * k;
        let side = 0;
        let roll = 0;

        if (x < 0.65) {
          back += 0.1 * Math.sin(at * 18) * k;
          paw = 0.55 * Math.max(0, Math.sin(at * 18));
        } else {
          const tense = (x - 0.65) / 0.35;
          roll = 4 * tense * Math.sin(t * 50);
          side = 0.05 * tense * Math.sin(t * 43);
        }

        rootOffset = [side, -0.08 * k, back];
        bodyRot = [-7 - 12 * k, 0, roll];
      } else {
        const lx = (at - ATTACK_WINDUP_SEC) / ATTACK_LUNGE_SEC;
        const out =
          lx < 0.3
            ? 1 - Math.pow(1 - lx / 0.3, 3)
            : 1 - Math.sin(((lx - 0.3) / 0.7) * Math.PI);
        const lift = 0.35 * Math.sin(Math.PI * Math.min(lx / 0.45, 1));
        rootOffset = [0, lift, -2.2 * out];
        bodyRot = [-7 - 12 * out, 0, 0];
        trot = GALLOP_AMP * Math.sin(t * GALLOP_FREQ);
        flap = 0.8 * Math.sin(t * 40);
      }
      break;
    }

    case 'stun': {
      const w = t * 6;
      reach = 0.12 * Math.sin(w);
      headP = -0.2 + 0.05 * Math.sin(t * 4.5);
      headY = 0.3 * Math.cos(w);
      tailP = -0.2;
      tailY = 0;
      flap = 0.15 * Math.sin(w);
      rootOffset = [0, -0.06 - 0.03 * Math.sin(w * 2), 0];
      bodyRot = [1, 14 * Math.cos(w), 12 * Math.sin(w)];
      break;
    }
  }

  return {
    rootOffset: [cleanZero(rootOffset[0]), cleanZero(rootOffset[1]), cleanZero(rootOffset[2])],
    bodyRot: [cleanZero(bodyRot[0]), cleanZero(bodyRot[1]), cleanZero(bodyRot[2])],
    reach,
    trot,
    paw,
    headP,
    headY,
    tailP,
    tailY,
    flap,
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

/**
 * Samples a procedural `NodeAnim` pose at `timeSec` for `clip`, adding optional per-bone
 * manual Euler angle overrides (in degrees).
 */
export function samplePose(
  rig: ResolvedRig,
  clip: AnimClip,
  timeSec: number,
  manual?: Record<string, Vec3>,
): RigPose {
  const motion = computeMotionParams(clip, timeSec);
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
