import { z } from 'zod';
import type { Vec3 } from './math';

export const zVec3 = z.tuple([
  z.number().finite(),
  z.number().finite(),
  z.number().finite(),
]);

export const zRigPreset = z.enum(['quadruped', 'biped', 'avian', 'weapon', 'prop', 'custom']);
export type RigPreset = z.infer<typeof zRigPreset>;

/** Open-ended style identifier (supports built-in and unlimited custom styles). */
export const zStyleId = z.string().min(1);
export type AttackStyle = string;
export type MoveStyle = string;
export type EffectStyle = string;

/** Optional inline custom style overrides defined directly inside a rig spec. */
export const zCustomMoveParams = z.object({
  mode: z.enum(['hop', 'walk', 'glide']).optional(),
  hopHeight: z.number().min(0).max(4).optional(),
  hopPeriod: z.number().positive().max(4).optional(),
  gallopFreq: z.number().positive().max(60).optional(),
  gallopAmp: z.number().min(0).max(2).optional(),
  waddleDeg: z.number().min(0).max(30).optional(),
  pitchDeg: z.number().min(-30).max(30).optional(),
  headBob: z.number().min(0).max(1.5).optional(),
  wingFlap: z.number().min(0).max(2).optional(),
});
export type CustomMoveParams = z.infer<typeof zCustomMoveParams>;

export const zCustomAttackParams = z.object({
  lungeDist: z.number().min(0).max(6).optional(),
  lungeLift: z.number().min(0).max(3).optional(),
  headWindupPitch: z.number().min(-2).max(2).optional(),
  headImpactPitch: z.number().min(-2).max(2).optional(),
  bodyWindupDeg: z.number().min(-45).max(45).optional(),
  bodyImpactDeg: z.number().min(-45).max(45).optional(),
  doubleStrike: z.boolean().optional(),
});
export type CustomAttackParams = z.infer<typeof zCustomAttackParams>;

export const zCustomEffectParams = z.object({
  colors: z.array(z.string().min(1)).min(1).optional(),
  rainbow: z.boolean().optional(),
  particleShape: z.enum([
    'sparkle',
    'star',
    'orb',
    'shard',
    'flame',
    'smoke',
    'ring',
    'lightning',
  ]).optional(),
  particleRate: z.number().min(0).max(200).optional(),
  particleSize: z.number().positive().max(4).optional(),
  particleSpeed: z.number().min(0).max(20).optional(),
  groundAura: z.boolean().optional(),
  groundRadius: z.number().positive().max(20).optional(),
  groundSpeed: z.number().min(-10).max(10).optional(),
  orbitRing: z.boolean().optional(),
  orbitShape: z.enum(['shard', 'orb', 'ring']).optional(),
  orbitCount: z.number().int().min(2).max(16).optional(),
  orbitSpeed: z.number().min(-10).max(10).optional(),
  orbitTilt: z.number().min(-90).max(90).optional(),
  trail: z.boolean().optional(),
  highlight: z.boolean().optional(),
  lightBrightness: z.number().min(0).max(20).optional(),
  lightRange: z.number().positive().max(60).optional(),
});
export type CustomEffectParams = z.infer<typeof zCustomEffectParams>;

export const zRigStyles = z.object({
  move: zCustomMoveParams.optional(),
  attack: zCustomAttackParams.optional(),
  effect: zCustomEffectParams.optional(),
});
export type RigStyles = z.infer<typeof zRigStyles>;

/** Agent-authorable keyframe animation clip (unlimited custom motion per rig). */
export const zKeyframeEase = z.enum(['linear', 'smooth', 'easeIn', 'easeOut']);
export type KeyframeEase = z.infer<typeof zKeyframeEase>;

export const zAnimKeyframe = z.object({
  t: z.number().min(0).max(1),
  rootOffset: zVec3.optional(),
  bones: z.record(z.string().min(1), zVec3).optional(),
  ease: zKeyframeEase.optional(),
});
export type AnimKeyframe = z.infer<typeof zAnimKeyframe>;

export const zKeyframeClip = z.object({
  duration: z.number().positive().finite().default(1),
  loop: z.boolean().default(true),
  keyframes: z.array(zAnimKeyframe).min(2),
});
export type KeyframeClip = z.infer<typeof zKeyframeClip>;

export const zPartShape = z.enum(['Block', 'Wedge']);
export type PartShape = z.infer<typeof zPartShape>;

export const zPartMaterial = z.enum(['Plastic', 'SmoothPlastic', 'Neon']);
export type PartMaterial = z.infer<typeof zPartMaterial>;

export const zRigBone = z.object({
  name: z.string().min(1),
  parent: z.string().min(1).nullable(),
  pivot: zVec3,
  mirrorOf: z.string().min(1).optional(),
});
export type RigBone = z.infer<typeof zRigBone>;

export const zRigPart = z.object({
  name: z.string().min(1),
  bone: z.string().min(1),
  size: z.tuple([
    z.number().positive().finite(),
    z.number().positive().finite(),
    z.number().positive().finite(),
  ]),
  pos: zVec3,
  rot: zVec3.default([0, 0, 0]),
  color: z.string().min(1),
  shape: zPartShape.default('Block'),
  material: zPartMaterial.optional(),
  studs: z.boolean().default(false),
  transparency: z.number().min(0).max(1).default(0),
  mirror: z.boolean().default(false),
  primary: z.boolean().optional(),
});
export type RigPart = z.infer<typeof zRigPart>;

export const zEffectPointLight = z.object({
  type: z.literal('PointLight'),
  name: z.string().min(1),
  part: z.string().min(1),
  color: z.string().min(1),
  brightness: z.number().min(0).max(20).default(1.5),
  range: z.number().positive().max(60).default(8),
  offset: zVec3.default([0, 0, 0]),
});

export const zParticleShape = z.enum([
  'sparkle',
  'star',
  'orb',
  'shard',
  'flame',
  'smoke',
  'ring',
  'lightning',
]);
export type ParticleShape = z.infer<typeof zParticleShape>;

export const zEffectParticleEmitter = z.object({
  type: z.literal('ParticleEmitter'),
  name: z.string().min(1),
  part: z.string().min(1),
  colors: z.array(z.string().min(1)).min(1),
  rate: z.number().positive().max(200).default(20),
  size: z.number().positive().max(4).default(0.2),
  speed: z.number().min(0).max(20).default(1.2),
  lifetime: z.number().positive().max(10).default(1.2),
  spread: z.number().min(0).max(180).default(45),
  shape: zParticleShape.default('sparkle'),
  offset: zVec3.default([0, 0, 0]),
  gravity: z.number().min(-20).max(20).default(0.5),
});

export const zEffectTrail = z.object({
  type: z.literal('Trail'),
  name: z.string().min(1),
  part: z.string().min(1),
  colors: z.array(z.string().min(1)).min(1),
  width: z.number().positive().max(4).default(0.35),
  lifetime: z.number().positive().max(5).default(0.45),
  offsetA: zVec3.default([0, 0.18, 0]),
  offsetB: zVec3.default([0, -0.18, 0]),
});

export const zEffectHighlight = z.object({
  type: z.literal('Highlight'),
  name: z.string().min(1),
  outlineColor: z.string().min(1),
  fillColor: z.string().min(1).optional(),
  fillTransparency: z.number().min(0).max(1).default(0.85),
  outlineTransparency: z.number().min(0).max(1).default(0.15),
  rainbow: z.boolean().default(false),
});

export const zEffectGroundAura = z.object({
  type: z.literal('GroundAura'),
  name: z.string().min(1),
  colors: z.array(z.string().min(1)).min(1),
  radius: z.number().positive().max(20).default(2.6),
  speed: z.number().min(-10).max(10).default(1.0),
  rainbow: z.boolean().default(false),
});

export const zEffectOrbitRing = z.object({
  type: z.literal('OrbitRing'),
  name: z.string().min(1),
  part: z.string().min(1),
  colors: z.array(z.string().min(1)).min(1),
  radius: z.number().positive().max(12).default(2.1),
  count: z.number().int().min(2).max(16).default(6),
  speed: z.number().min(-10).max(10).default(1.4),
  tilt: z.number().min(-90).max(90).default(18),
  shape: z.enum(['shard', 'orb', 'ring']).default('shard'),
  rainbow: z.boolean().default(false),
});

export const zRigEffect = z.discriminatedUnion('type', [
  zEffectPointLight,
  zEffectParticleEmitter,
  zEffectTrail,
  zEffectHighlight,
  zEffectGroundAura,
  zEffectOrbitRing,
]);
export type RigEffect = z.infer<typeof zRigEffect>;

export const zRigSpec = z.object({
  version: z.literal(1).default(1),
  meta: z.object({
    name: z.string().min(1),
    idea: z.string().default(''),
    preset: zRigPreset.default('custom'),
    targetHeight: z.number().positive().finite().default(4),
    symmetric: z.boolean().default(true),
    moveStyle: zStyleId.optional(),
    attackStyle: zStyleId.optional(),
    effectStyle: zStyleId.optional(),
  }),
  styles: zRigStyles.optional(),
  clips: z.record(z.string().min(1), zKeyframeClip).optional(),
  palette: z.record(z.string().min(1), z.string().regex(/^#[0-9a-fA-F]{6}$/)).default({}),
  bones: z.array(zRigBone).min(1),
  parts: z.array(zRigPart).default([]),
  effects: z.array(zRigEffect).default([]),
});
export type RigSpec = z.infer<typeof zRigSpec>;

interface PresetBoneDef {
  name: string;
  parent: string | null;
  pivotRatio: Vec3;
  mirrorOf?: string;
}

const PRESET_TEMPLATES: Record<RigPreset, PresetBoneDef[]> = {
  quadruped: [
    { name: 'Body', parent: null, pivotRatio: [0, 0.5, 0] },
    { name: 'Head', parent: 'Body', pivotRatio: [0, 0.65, -0.35] },
    { name: 'Tail', parent: 'Body', pivotRatio: [0, 0.55, 0.4] },
    { name: 'LegFR', parent: 'Body', pivotRatio: [0.25, 0.35, -0.28] },
    { name: 'LegFL', parent: 'Body', pivotRatio: [-0.25, 0.35, -0.28], mirrorOf: 'LegFR' },
    { name: 'LegBR', parent: 'Body', pivotRatio: [0.25, 0.35, 0.28] },
    { name: 'LegBL', parent: 'Body', pivotRatio: [-0.25, 0.35, 0.28], mirrorOf: 'LegBR' },
  ],
  biped: [
    { name: 'Torso', parent: null, pivotRatio: [0, 0.5, 0] },
    { name: 'Head', parent: 'Torso', pivotRatio: [0, 0.78, 0] },
    { name: 'ArmR', parent: 'Torso', pivotRatio: [0.24, 0.7, 0] },
    { name: 'ArmL', parent: 'Torso', pivotRatio: [-0.24, 0.7, 0], mirrorOf: 'ArmR' },
    { name: 'LegR', parent: 'Torso', pivotRatio: [0.12, 0.38, 0] },
    { name: 'LegL', parent: 'Torso', pivotRatio: [-0.12, 0.38, 0], mirrorOf: 'LegR' },
  ],
  avian: [
    { name: 'Body', parent: null, pivotRatio: [0, 0.5, 0] },
    { name: 'Head', parent: 'Body', pivotRatio: [0, 0.75, -0.2] },
    { name: 'Tail', parent: 'Body', pivotRatio: [0, 0.48, 0.32] },
    { name: 'WingR', parent: 'Body', pivotRatio: [0.22, 0.58, 0] },
    { name: 'WingL', parent: 'Body', pivotRatio: [-0.22, 0.58, 0], mirrorOf: 'WingR' },
    { name: 'LegR', parent: 'Body', pivotRatio: [0.12, 0.25, 0] },
    { name: 'LegL', parent: 'Body', pivotRatio: [-0.12, 0.25, 0], mirrorOf: 'LegR' },
  ],
  weapon: [
    { name: 'Handle', parent: null, pivotRatio: [0, 0, 0] },
  ],
  prop: [
    { name: 'Body', parent: null, pivotRatio: [0, 0.5, 0] },
  ],
  custom: [
    { name: 'Root', parent: null, pivotRatio: [0, 0.5, 0] },
  ],
};

function buildPresetBones(
  preset: RigPreset,
  targetHeight: number,
  symmetric: boolean,
): RigBone[] {
  return PRESET_TEMPLATES[preset].map((def) => {
    const bone: RigBone = {
      name: def.name,
      parent: def.parent,
      pivot: [
        def.pivotRatio[0] * targetHeight,
        def.pivotRatio[1] * targetHeight,
        def.pivotRatio[2] * targetHeight,
      ],
    };
    if (symmetric && def.mirrorOf) {
      bone.mirrorOf = def.mirrorOf;
    }
    return bone;
  });
}

/**
 * Creates a validated empty `RigSpec` seeded with preset skeleton bones scaled to `targetHeight`.
 */
export function createEmptySpec(
  name: string,
  idea = '',
  preset: RigPreset = 'custom',
  targetHeight = 4,
  symmetric = true,
): RigSpec {
  return zRigSpec.parse({
    version: 1,
    meta: {
      name,
      idea,
      preset,
      targetHeight,
      symmetric,
    },
    palette: {},
    bones: buildPresetBones(preset, targetHeight, symmetric),
    parts: [],
  });
}
