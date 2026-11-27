import { resolveEffectStyle } from './effects';
import { eulerYXZToMat3, partAABB, type Mat3, type Vec3 } from './math';
import type {
  AttackStyle,
  EffectStyle,
  KeyframeClip,
  MoveStyle,
  PartMaterial,
  PartShape,
  ParticleShape,
  RigBone,
  RigEffect,
  RigPart,
  RigPreset,
  RigSpec,
  RigStyles,
} from './schema';

/** A concrete part after palette lookup, mirror expansion, and bounds computation. */
export interface ResolvedPart {
  name: string;
  bone: string;
  size: Vec3;
  pos: Vec3;
  rot: Vec3;
  rotMat: Mat3;
  color: string;
  colorHex: string;
  shape: PartShape;
  material: PartMaterial;
  studs: boolean;
  transparency: number;
  aabb: { min: Vec3; max: Vec3 };
  mirroredFrom?: string;
}

/** A resolved bone with attached part list and designated primary part. */
export interface ResolvedBone {
  name: string;
  parent: string | null;
  pivot: Vec3;
  mirrorOf?: string;
  primaryPart: string | null;
  parts: string[];
}

/** Axis-aligned bounds and derived dimensions for the entire resolved rig. */
export interface RigBounds {
  min: Vec3;
  max: Vec3;
  size: Vec3;
  center: Vec3;
}

/** Resolved native Roblox effect with hex colors resolved from palette. */
export type ResolvedEffect =
  | {
      type: 'PointLight';
      name: string;
      part: string;
      colorHex: string;
      brightness: number;
      range: number;
      offset: Vec3;
    }
  | {
      type: 'ParticleEmitter';
      name: string;
      part: string;
      colorHexes: string[];
      rate: number;
      size: number;
      speed: number;
      lifetime: number;
      spread: number;
      shape: ParticleShape;
      offset: Vec3;
      gravity: number;
    }
  | {
      type: 'Trail';
      name: string;
      part: string;
      colorHexes: string[];
      width: number;
      lifetime: number;
      offsetA: Vec3;
      offsetB: Vec3;
    }
  | {
      type: 'Highlight';
      name: string;
      outlineColorHex: string;
      fillColorHex: string;
      fillTransparency: number;
      outlineTransparency: number;
      rainbow: boolean;
    }
  | {
      type: 'GroundAura';
      name: string;
      colorHexes: string[];
      radius: number;
      speed: number;
      rainbow: boolean;
    }
  | {
      type: 'OrbitRing';
      name: string;
      part: string;
      colorHexes: string[];
      radius: number;
      count: number;
      speed: number;
      tilt: number;
      shape: 'shard' | 'orb' | 'ring';
      rainbow: boolean;
    };

/** Complete resolved rig ready for viewport rendering, QA validation, and Luau export. */
export interface ResolvedRig {
  version: 1;
  meta: {
    name: string;
    idea: string;
    preset: RigPreset;
    targetHeight: number;
    symmetric: boolean;
    moveStyle?: MoveStyle;
    attackStyle?: AttackStyle;
    effectStyle?: EffectStyle;
  };
  styles?: RigStyles;
  clips?: Record<string, KeyframeClip>;
  palette: Record<string, string>;
  bones: ResolvedBone[];
  parts: ResolvedPart[];
  effects: ResolvedEffect[];
  bounds: RigBounds;
}

const HEX_COLOR_RE = /^#[0-9a-fA-F]{6}$/;

function cleanZero(n: number): number {
  return n === 0 ? 0 : n;
}

function flipSideChar(ch: string): string {
  if (ch === 'R') return 'L';
  if (ch === 'L') return 'R';
  if (ch === 'r') return 'l';
  if (ch === 'l') return 'r';
  return ch;
}

/**
 * Generates the mirrored twin name across X=0 by swapping R/L or Right/Left tokens.
 */
export function mirrorName(name: string): string {
  if (/(Right|Left)/.test(name)) {
    return name.replace(/(Right|Left)/, (m) => (m === 'Right' ? 'Left' : 'Right'));
  }
  if (/(right|left)/.test(name)) {
    return name.replace(/(right|left)/, (m) => (m === 'right' ? 'left' : 'right'));
  }
  if (name === 'R' || name === 'L') {
    return flipSideChar(name);
  }
  if (/([_-])([RLrl])(?=$|[_-])/.test(name)) {
    return name.replace(/([_-])([RLrl])(?=$|[_-])/, (_m, sep: string, ch: string) => {
      return `${sep}${flipSideChar(ch)}`;
    });
  }
  if (/^([RL])(?=[A-Z][a-z]|[_-])/.test(name)) {
    return name.replace(/^([RL])(?=[A-Z][a-z]|[_-])/, (_m, ch: string) => flipSideChar(ch));
  }
  // Match camelCase/PascalCase right/left codes such as EyeR, LegFR, LegFR_Upper, ToeR2
  if (/([a-z][A-Z]*)([RL])(?=$|[_0-9-]|[A-Z][a-z])/.test(name)) {
    return name.replace(
      /([a-z][A-Z]*)([RL])(?=$|[_0-9-]|[A-Z][a-z])/,
      (_m, prefix: string, ch: string) => `${prefix}${flipSideChar(ch)}`,
    );
  }
  return `${name}_L`;
}

function mirrorVec3Pos(pos: Vec3): Vec3 {
  return [cleanZero(-pos[0]), cleanZero(pos[1]), cleanZero(pos[2])];
}

// Reflection across X=0 transforms Ry(y)*Rx(x)*Rz(z) into Ry(-y)*Rx(x)*Rz(-z)
function mirrorVec3Rot(rot: Vec3): Vec3 {
  return [cleanZero(rot[0]), cleanZero(-rot[1]), cleanZero(-rot[2])];
}

function resolveColorHex(color: string, palette: Record<string, string>): string {
  const mapped = palette[color];
  if (mapped !== undefined) {
    return mapped;
  }
  if (HEX_COLOR_RE.test(color)) {
    return color;
  }
  throw new Error(`Unknown palette color "${color}"`);
}

function validateBones(bones: RigBone[]): Map<string, RigBone> {
  const boneMap = new Map<string, RigBone>();
  for (const bone of bones) {
    if (boneMap.has(bone.name)) {
      throw new Error(`Duplicate bone name "${bone.name}"`);
    }
    boneMap.set(bone.name, bone);
  }

  for (const bone of bones) {
    if (bone.parent !== null && !boneMap.has(bone.parent)) {
      throw new Error(`Bone "${bone.name}" references unknown parent "${bone.parent}"`);
    }
    if (bone.mirrorOf !== undefined) {
      if (bone.mirrorOf === bone.name) {
        throw new Error(`Bone "${bone.name}" cannot mirror itself`);
      }
      if (!boneMap.has(bone.mirrorOf)) {
        throw new Error(`Bone "${bone.name}" references unknown mirrorOf "${bone.mirrorOf}"`);
      }
    }
  }

  // Detect cycles in parent hierarchy
  for (const bone of bones) {
    const visited = new Set<string>();
    let current: RigBone | undefined = bone;
    while (current && current.parent !== null) {
      if (visited.has(current.name)) {
        throw new Error(`Cycle detected in bone hierarchy involving "${current.name}"`);
      }
      visited.add(current.name);
      current = boneMap.get(current.parent);
    }
  }

  return boneMap;
}

function buildResolvedPart(
  name: string,
  bone: string,
  source: RigPart,
  pos: Vec3,
  rot: Vec3,
  colorHex: string,
  mirroredFrom?: string,
): ResolvedPart {
  const rotMat = eulerYXZToMat3(rot);
  const aabb = partAABB(pos, source.size, rotMat);
  const resolved: ResolvedPart = {
    name,
    bone,
    size: [source.size[0], source.size[1], source.size[2]],
    pos,
    rot,
    rotMat,
    color: source.color,
    colorHex,
    shape: source.shape,
    material: source.material ?? (source.studs ? 'Plastic' : 'SmoothPlastic'),
    studs: source.studs,
    transparency: source.transparency,
    aabb,
  };
  if (mirroredFrom !== undefined) {
    resolved.mirroredFrom = mirroredFrom;
  }
  return resolved;
}

function selectPrimaryPart(
  boneName: string,
  boneParts: ResolvedPart[],
  explicitPrimaryNames: Set<string>,
): string | null {
  if (boneParts.length === 0) {
    return null;
  }
  const explicit = boneParts.find((p) => explicitPrimaryNames.has(p.name));
  if (explicit) {
    return explicit.name;
  }
  const nameMatch = boneParts.find((p) => p.name === boneName);
  if (nameMatch) {
    return nameMatch.name;
  }
  let largest = boneParts[0];
  let largestVol = largest.size[0] * largest.size[1] * largest.size[2];
  for (let i = 1; i < boneParts.length; i++) {
    const p = boneParts[i];
    const vol = p.size[0] * p.size[1] * p.size[2];
    if (vol > largestVol) {
      largest = p;
      largestVol = vol;
    }
  }
  return largest.name;
}

function computeRigBounds(parts: ResolvedPart[]): RigBounds {
  if (parts.length === 0) {
    return {
      min: [0, 0, 0],
      max: [0, 0, 0],
      size: [0, 0, 0],
      center: [0, 0, 0],
    };
  }

  const min: Vec3 = [Infinity, Infinity, Infinity];
  const max: Vec3 = [-Infinity, -Infinity, -Infinity];

  for (const part of parts) {
    for (let axis = 0; axis < 3; axis++) {
      if (part.aabb.min[axis] < min[axis]) min[axis] = part.aabb.min[axis];
      if (part.aabb.max[axis] > max[axis]) max[axis] = part.aabb.max[axis];
    }
  }

  const size: Vec3 = [max[0] - min[0], max[1] - min[1], max[2] - min[2]];
  const center: Vec3 = [
    (min[0] + max[0]) * 0.5,
    (min[1] + max[1]) * 0.5,
    (min[2] + max[2]) * 0.5,
  ];

  return { min, max, size, center };
}

/**
 * Resolves a `RigSpec` by validating references, mapping palette keys to `#RRGGBB`,
 * expanding mirrored parts and mirrored bones across `X = 0`, assigning each bone's
 * `primaryPart`, and computing per-part and overall AABBs.
 */
export function resolveRig(spec: RigSpec): ResolvedRig {
  const boneMap = validateBones(spec.bones);

  // Map source bone name -> mirror bones referencing it
  const mirrorBonesBySource = new Map<string, RigBone[]>();
  for (const bone of spec.bones) {
    if (bone.mirrorOf !== undefined) {
      const list = mirrorBonesBySource.get(bone.mirrorOf) ?? [];
      list.push(bone);
      mirrorBonesBySource.set(bone.mirrorOf, list);
    }
  }

  const explicitPartNames = new Set<string>();
  const explicitPrimaryNames = new Set<string>();
  for (const part of spec.parts) {
    if (explicitPartNames.has(part.name)) {
      throw new Error(`Duplicate part name "${part.name}"`);
    }
    if (!boneMap.has(part.bone)) {
      throw new Error(`Part "${part.name}" references unknown bone "${part.bone}"`);
    }
    explicitPartNames.add(part.name);
    if (part.primary) {
      explicitPrimaryNames.add(part.name);
    }
  }

  const resolvedParts: ResolvedPart[] = [];
  const emittedPartNames = new Set<string>();

  const pushPart = (part: ResolvedPart): void => {
    if (emittedPartNames.has(part.name)) {
      throw new Error(`Duplicate resolved part name "${part.name}"`);
    }
    emittedPartNames.add(part.name);
    resolvedParts.push(part);
  };

  for (const part of spec.parts) {
    const colorHex = resolveColorHex(part.color, spec.palette);
    const pos: Vec3 = [cleanZero(part.pos[0]), cleanZero(part.pos[1]), cleanZero(part.pos[2])];
    const rot: Vec3 = [cleanZero(part.rot[0]), cleanZero(part.rot[1]), cleanZero(part.rot[2])];

    pushPart(buildResolvedPart(part.name, part.bone, part, pos, rot, colorHex));

    const mirrorBones = mirrorBonesBySource.get(part.bone);
    if (mirrorBones && mirrorBones.length > 0) {
      for (const targetBone of mirrorBones) {
        const twinName = mirrorName(part.name);
        if (!explicitPartNames.has(twinName)) {
          if (part.primary) {
            explicitPrimaryNames.add(twinName);
          }
          pushPart(
            buildResolvedPart(
              twinName,
              targetBone.name,
              part,
              mirrorVec3Pos(pos),
              mirrorVec3Rot(rot),
              colorHex,
              part.name,
            ),
          );
        }
      }
    } else if (part.mirror) {
      const twinName = mirrorName(part.name);
      if (!explicitPartNames.has(twinName)) {
        pushPart(
          buildResolvedPart(
            twinName,
            part.bone,
            part,
            mirrorVec3Pos(pos),
            mirrorVec3Rot(rot),
            colorHex,
            part.name,
          ),
        );
      }
    }
  }

  const partsByBone = new Map<string, ResolvedPart[]>();
  for (const part of resolvedParts) {
    const list = partsByBone.get(part.bone) ?? [];
    list.push(part);
    partsByBone.set(part.bone, list);
  }

  const resolvedBones: ResolvedBone[] = spec.bones.map((bone) => {
    const boneParts = partsByBone.get(bone.name) ?? [];
    const resolved: ResolvedBone = {
      name: bone.name,
      parent: bone.parent,
      pivot: [bone.pivot[0], bone.pivot[1], bone.pivot[2]],
      primaryPart: selectPrimaryPart(bone.name, boneParts, explicitPrimaryNames),
      parts: boneParts.map((p) => p.name),
    };
    if (bone.mirrorOf !== undefined) {
      resolved.mirrorOf = bone.mirrorOf;
    }
    return resolved;
  });

  const bounds = computeRigBounds(resolvedParts);
  const explicitEffects: ResolvedEffect[] = (spec.effects ?? []).map((fx: RigEffect): ResolvedEffect => {
    if (fx.type === 'PointLight') {
      return {
        type: 'PointLight',
        name: fx.name,
        part: fx.part,
        colorHex: resolveColorHex(fx.color, spec.palette),
        brightness: fx.brightness,
        range: fx.range,
        offset: [fx.offset[0], fx.offset[1], fx.offset[2]],
      };
    }
    if (fx.type === 'ParticleEmitter') {
      return {
        type: 'ParticleEmitter',
        name: fx.name,
        part: fx.part,
        colorHexes: fx.colors.map((c) => resolveColorHex(c, spec.palette)),
        rate: fx.rate,
        size: fx.size,
        speed: fx.speed,
        lifetime: fx.lifetime,
        spread: fx.spread,
        shape: fx.shape,
        offset: [fx.offset[0], fx.offset[1], fx.offset[2]],
        gravity: fx.gravity,
      };
    }
    if (fx.type === 'Trail') {
      return {
        type: 'Trail',
        name: fx.name,
        part: fx.part,
        colorHexes: fx.colors.map((c) => resolveColorHex(c, spec.palette)),
        width: fx.width,
        lifetime: fx.lifetime,
        offsetA: [fx.offsetA[0], fx.offsetA[1], fx.offsetA[2]],
        offsetB: [fx.offsetB[0], fx.offsetB[1], fx.offsetB[2]],
      };
    }
    if (fx.type === 'GroundAura') {
      return {
        type: 'GroundAura',
        name: fx.name,
        colorHexes: fx.colors.map((c) => resolveColorHex(c, spec.palette)),
        radius: fx.radius,
        speed: fx.speed,
        rainbow: fx.rainbow,
      };
    }
    if (fx.type === 'OrbitRing') {
      return {
        type: 'OrbitRing',
        name: fx.name,
        part: fx.part,
        colorHexes: fx.colors.map((c) => resolveColorHex(c, spec.palette)),
        radius: fx.radius,
        count: fx.count,
        speed: fx.speed,
        tilt: fx.tilt,
        shape: fx.shape,
        rainbow: fx.rainbow,
      };
    }
    const outlineHex = resolveColorHex(fx.outlineColor, spec.palette);
    return {
      type: 'Highlight',
      name: fx.name,
      outlineColorHex: outlineHex,
      fillColorHex: fx.fillColor ? resolveColorHex(fx.fillColor, spec.palette) : outlineHex,
      fillTransparency: fx.fillTransparency,
      outlineTransparency: fx.outlineTransparency,
      rainbow: fx.rainbow,
    };
  });

  const resolvedEffects = resolveEffectStyle(spec.meta.effectStyle, explicitEffects, {
    bones: resolvedBones,
    parts: resolvedParts,
    bounds,
    palette: spec.palette,
    custom: spec.styles?.effect,
  });

  return {
    version: spec.version,
    meta: { ...spec.meta },
    ...(spec.styles ? { styles: spec.styles } : {}),
    ...(spec.clips ? { clips: spec.clips } : {}),
    palette: { ...spec.palette },
    bones: resolvedBones,
    parts: resolvedParts,
    effects: resolvedEffects,
    bounds,
  };
}
