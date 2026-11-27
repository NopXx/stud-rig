import { z } from 'zod';
import type { Vec3 } from './math';

export const zVec3 = z.tuple([
  z.number().finite(),
  z.number().finite(),
  z.number().finite(),
]);

export const zRigPreset = z.enum(['quadruped', 'biped', 'avian', 'custom']);
export type RigPreset = z.infer<typeof zRigPreset>;

export const zPartShape = z.enum([
  'block',
  'wedge',
  'cylinder',
  'ball',
  'cornerWedge',
]);
export type PartShape = z.infer<typeof zPartShape>;

export const zPartMaterial = z.enum([
  'plastic',
  'smoothPlastic',
  'neon',
  'metal',
  'wood',
  'glass',
  'fabric',
]);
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
  shape: zPartShape.default('block'),
  material: zPartMaterial.default('plastic'),
  studs: z.boolean().default(false),
  transparency: z.number().min(0).max(1).default(0),
  mirror: z.boolean().default(false),
  primary: z.boolean().optional(),
});
export type RigPart = z.infer<typeof zRigPart>;

export const zRigSpec = z.object({
  version: z.literal(1).default(1),
  meta: z.object({
    name: z.string().min(1),
    idea: z.string().default(''),
    preset: zRigPreset.default('custom'),
    targetHeight: z.number().positive().finite().default(4),
    symmetric: z.boolean().default(true),
  }),
  palette: z.record(z.string().min(1), z.string().regex(/^#[0-9a-fA-F]{6}$/)).default({}),
  bones: z.array(zRigBone).min(1),
  parts: z.array(zRigPart).default([]),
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
