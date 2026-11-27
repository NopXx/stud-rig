import { mat3Mul, mat3MulVec, mat3Transpose, type Mat3, type Vec3 } from '../math';
import { resolveRig, type ResolvedBone, type ResolvedPart, type ResolvedRig } from '../resolve';
import type { RigSpec } from '../schema';

/** Rigid transform in 3D space matching Roblox `CFrame`. */
export interface CFrameValue {
  pos: Vec3;
  rot: Mat3;
}

/** Identity 3x3 rotation matrix. */
export const IDENTITY_MAT3: Mat3 = [1, 0, 0, 0, 1, 0, 0, 0, 1];

/** Rigid `Weld` edge attaching a bone's secondary part `p1` to its primary part `p0`. */
export interface ExportWeld {
  p0: ResolvedPart;
  p1: ResolvedPart;
}

/** Articulated `Motor6D` edge connecting child bone primary part `p1` to parent bone primary part `p0`. */
export interface ExportMotor {
  jointName: string;
  bone: ResolvedBone;
  p0: ResolvedPart;
  p1: ResolvedPart;
  pivot: Vec3;
}

/** Resolved rig plus topological hierarchy and joint edges shared across exporters. */
export interface ExportPlan {
  rig: ResolvedRig;
  modelPrimaryPart: ResolvedPart | null;
  partByName: Map<string, ResolvedPart>;
  orderedBones: ResolvedBone[];
  welds: ExportWeld[];
  motors: ExportMotor[];
}

const MOTOR_JOINT_NAMES: Record<string, string> = {
  Head: 'HeadJoint',
  Tail: 'TailJoint',
  WingL: 'WingJointL',
  WingR: 'WingJointR',
};

/** Maps preset bone names (`Head`, `Tail`, `WingL`, `WingR`) to `NodeAnim` `Motor6D` joint names. */
export function motorJointName(boneName: string): string {
  return MOTOR_JOINT_NAMES[boneName] ?? boneName;
}

/** Rounds floating-point noise near zero and trims IEEE-754 representation artifacts. */
export function cleanFloat(n: number): number {
  if (Math.abs(n) < 1e-9) return 0;
  return Number(n.toFixed(7));
}

/** Formats a numeric value cleanly for XML/Luau serialization without `-0` or float noise. */
export function fmtNum(n: number): string {
  return String(cleanFloat(n));
}

/** Computes the inverse rigid transform `cf:Inverse()`. */
export function cframeInverse(cf: CFrameValue): CFrameValue {
  const rt = mat3Transpose(cf.rot);
  const invPos = mat3MulVec(rt, [-cf.pos[0], -cf.pos[1], -cf.pos[2]]);
  return {
    pos: [cleanFloat(invPos[0]), cleanFloat(invPos[1]), cleanFloat(invPos[2])],
    rot: rt.map(cleanFloat) as Mat3,
  };
}

/** Computes `parent:ToObjectSpace(target)` (`parent^-1 * target`). */
export function cframeToObjectSpace(parent: CFrameValue, target: CFrameValue): CFrameValue {
  const rt = mat3Transpose(parent.rot);
  const delta: Vec3 = [
    target.pos[0] - parent.pos[0],
    target.pos[1] - parent.pos[1],
    target.pos[2] - parent.pos[2],
  ];
  const relPos = mat3MulVec(rt, delta);
  const relRot = mat3Mul(rt, target.rot);
  return {
    pos: [cleanFloat(relPos[0]), cleanFloat(relPos[1]), cleanFloat(relPos[2])],
    rot: relRot.map(cleanFloat) as Mat3,
  };
}

/** Parses `#RRGGBB` hex string into `[r, g, b]` 0-255 integer channels. */
export function parseHexRgb(hex: string): [number, number, number] {
  const r = Number.parseInt(hex.slice(1, 3), 16);
  const g = Number.parseInt(hex.slice(3, 5), 16);
  const b = Number.parseInt(hex.slice(5, 7), 16);
  return [r, g, b];
}

function orderBonesTopologically(
  bones: ResolvedBone[],
  boneByName: Map<string, ResolvedBone>,
): ResolvedBone[] {
  const ordered: ResolvedBone[] = [];
  const visited = new Set<string>();

  const visit = (bone: ResolvedBone): void => {
    if (visited.has(bone.name)) return;
    visited.add(bone.name);
    if (bone.parent !== null) {
      const parent = boneByName.get(bone.parent);
      if (parent) visit(parent);
    }
    ordered.push(bone);
  };

  for (const bone of bones) {
    visit(bone);
  }
  return ordered;
}

/** Resolves `RigSpec` and builds parent-first bone order, `Motor6D` edges, and `Weld` edges. */
export function buildExportPlan(spec: RigSpec): ExportPlan {
  const rig = resolveRig(spec);
  const partByName = new Map<string, ResolvedPart>();
  for (const part of rig.parts) {
    partByName.set(part.name, part);
  }

  const boneByName = new Map<string, ResolvedBone>();
  for (const bone of rig.bones) {
    boneByName.set(bone.name, bone);
  }

  const orderedBones = orderBonesTopologically(rig.bones, boneByName);

  const rootBone = orderedBones.find((b) => b.parent === null);
  const rootBonePrimary =
    rootBone?.primaryPart ? (partByName.get(rootBone.primaryPart) ?? null) : null;
  const firstBonePrimary = (() => {
    for (const b of orderedBones) {
      if (b.primaryPart) {
        const p = partByName.get(b.primaryPart);
        if (p) return p;
      }
    }
    return null;
  })();

  const modelPrimaryPart =
    partByName.get('Body') ?? rootBonePrimary ?? firstBonePrimary ?? rig.parts[0] ?? null;

  const welds: ExportWeld[] = [];
  const motors: ExportMotor[] = [];

  for (const bone of orderedBones) {
    if (bone.primaryPart === null) continue;
    const primary = partByName.get(bone.primaryPart);
    if (!primary) continue;

    let parentName = bone.parent;
    let parentPrimary: ResolvedPart | null = null;
    while (parentName !== null) {
      const parentBone = boneByName.get(parentName);
      if (!parentBone) break;
      if (parentBone.primaryPart !== null) {
        parentPrimary = partByName.get(parentBone.primaryPart) ?? null;
        break;
      }
      parentName = parentBone.parent;
    }

    if (parentPrimary !== null) {
      motors.push({
        jointName: motorJointName(bone.name),
        bone,
        p0: parentPrimary,
        p1: primary,
        pivot: bone.pivot,
      });
    } else if (bone.parent !== null && modelPrimaryPart !== null && primary !== modelPrimaryPart) {
      motors.push({
        jointName: motorJointName(bone.name),
        bone,
        p0: modelPrimaryPart,
        p1: primary,
        pivot: bone.pivot,
      });
    }

    for (const partName of bone.parts) {
      if (partName === bone.primaryPart) continue;
      const childPart = partByName.get(partName);
      if (childPart) {
        welds.push({ p0: primary, p1: childPart });
      }
    }
  }

  return {
    rig,
    modelPrimaryPart,
    partByName,
    orderedBones,
    welds,
    motors,
  };
}
