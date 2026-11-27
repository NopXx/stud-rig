import type { ResolvedBone, ResolvedEffect, ResolvedPart, ResolvedRig, RigBounds } from './resolve';
import type { CustomEffectParams, EffectStyle } from './schema';

export interface EffectStyleContext {
  bones: ResolvedBone[];
  parts: ResolvedPart[];
  bounds: RigBounds;
  palette: Record<string, string>;
  custom?: CustomEffectParams;
}

export type EffectStyleHandler = (ctx: EffectStyleContext) => ResolvedEffect[];

const HEX_COLOR_RE = /^#[0-9a-fA-F]{6}$/;

function resolvePaletteOrHex(color: string, palette: Record<string, string>): string {
  const mapped = palette[color];
  if (mapped !== undefined) return mapped;
  if (HEX_COLOR_RE.test(color)) return color;
  return '#ffffff';
}

function getAnchorParts(ctx: EffectStyleContext): {
  rootPart: string;
  headPart: string;
  tailPart: string;
  auraR: number;
  orbitR: number;
} {
  const rootPart =
    ctx.bones.find((b) => b.parent === null)?.primaryPart ?? ctx.parts[0]?.name ?? 'Body';
  const headPart = ctx.bones.find((b) => b.name === 'Head')?.primaryPart ?? rootPart;
  const tailPart =
    ctx.parts.find((p) => p.name.toLowerCase().includes('tailtip'))?.name ??
    ctx.bones.find((b) => b.name === 'Tail')?.primaryPart ??
    rootPart;
  const span = Math.max(ctx.bounds.size[0], ctx.bounds.size[2], 2.4);
  return {
    rootPart,
    headPart,
    tailPart,
    auraR: Math.max(2.2, span * 0.68),
    orbitR: Math.max(1.8, span * 0.56),
  };
}

function formatStylePrefix(style?: string): string {
  if (!style || style === 'default' || style === 'custom') return 'Custom';
  const parts = style
    .split(/[^a-zA-Z0-9]+/)
    .filter(Boolean)
    .map((s) => s[0].toUpperCase() + s.slice(1));
  return parts.length > 0 ? parts.join('') : 'Custom';
}

/** Builds a complete set of `ResolvedEffect` entries from inline parametric `styles.effect`. */
export function buildParametricEffects(
  cfg: CustomEffectParams,
  ctx: EffectStyleContext,
  styleName?: string,
): ResolvedEffect[] {
  const { rootPart, tailPart, auraR, orbitR } = getAnchorParts(ctx);
  const prefix = formatStylePrefix(styleName);
  const colors = (cfg.colors ?? ['#ff66cc', '#ffdd55', '#66ffcc', '#66aaff']).map((c) =>
    resolvePaletteOrHex(c, ctx.palette),
  );
  const primary = colors[0] ?? '#ffffff';
  const secondary = colors[1] ?? primary;
  const rainbow = cfg.rainbow ?? false;
  const effects: ResolvedEffect[] = [];

  if (cfg.groundAura !== false) {
    effects.push({
      type: 'GroundAura',
      name: `${prefix}GroundAura`,
      colorHexes: colors,
      radius: cfg.groundRadius ?? auraR,
      speed: cfg.groundSpeed ?? 1.0,
      rainbow,
    });
  }

  if (cfg.orbitRing) {
    effects.push({
      type: 'OrbitRing',
      name: `${prefix}OrbitRing`,
      part: rootPart,
      colorHexes: colors,
      radius: orbitR,
      count: cfg.orbitCount ?? 6,
      speed: cfg.orbitSpeed ?? 1.4,
      tilt: cfg.orbitTilt ?? 18,
      shape: cfg.orbitShape ?? 'shard',
      rainbow,
    });
  }

  const rate = cfg.particleRate ?? 24;
  if (rate > 0) {
    effects.push({
      type: 'ParticleEmitter',
      name: `${prefix}Particles`,
      part: rootPart,
      colorHexes: colors,
      rate,
      size: cfg.particleSize ?? 0.3,
      speed: cfg.particleSpeed ?? 1.4,
      lifetime: 1.25,
      spread: 60,
      shape: cfg.particleShape ?? 'sparkle',
      offset: [0, 0.45, 0],
      gravity: cfg.particleShape === 'flame' ? 1.2 : 0.25,
    });
  }

  const brightness = cfg.lightBrightness ?? 1.8;
  if (brightness > 0) {
    effects.push({
      type: 'PointLight',
      name: `${prefix}Glow`,
      part: rootPart,
      colorHex: primary,
      brightness,
      range: cfg.lightRange ?? 8.5,
      offset: [0, 0.6, 0],
    });
  }

  if (cfg.trail) {
    effects.push({
      type: 'Trail',
      name: `${prefix}Trail`,
      part: tailPart,
      colorHexes: colors,
      width: 0.34,
      lifetime: 0.55,
      offsetA: [0, 0.18, 0],
      offsetB: [0, -0.18, 0],
    });
  }

  if (cfg.highlight !== false) {
    effects.push({
      type: 'Highlight',
      name: `${prefix}Highlight`,
      outlineColorHex: primary,
      fillColorHex: secondary,
      fillTransparency: 0.88,
      outlineTransparency: 0.14,
      rainbow,
    });
  }

  return effects;
}

const BUILTIN_EFFECT_STYLES: Record<string, EffectStyleHandler> = {
  none: () => [],

  prismatic: (ctx) => {
    const { rootPart, tailPart, auraR, orbitR } = getAnchorParts(ctx);
    return [
      {
        type: 'GroundAura',
        name: 'PrismaticFloorRune',
        colorHexes: ['#ff66cc', '#ffdd55', '#66ffcc', '#66aaff', '#cc77ff'],
        radius: auraR,
        speed: 0.9,
        rainbow: true,
      },
      {
        type: 'OrbitRing',
        name: 'PrismaticShardsOrbit',
        part: rootPart,
        colorHexes: ['#ff66cc', '#ffdd55', '#66ffcc', '#66aaff', '#cc77ff'],
        radius: orbitR,
        count: 8,
        speed: 1.35,
        tilt: 20,
        shape: 'shard',
        rainbow: true,
      },
      {
        type: 'Highlight',
        name: 'PrismaticAura',
        outlineColorHex: '#ff77ff',
        fillColorHex: '#66f0ff',
        fillTransparency: 0.88,
        outlineTransparency: 0.12,
        rainbow: true,
      },
      {
        type: 'PointLight',
        name: 'PrismaticGlow',
        part: rootPart,
        colorHex: '#d977ff',
        brightness: 1.9,
        range: 9,
        offset: [0, 0.7, 0],
      },
      {
        type: 'ParticleEmitter',
        name: 'PrismaticStars',
        part: rootPart,
        colorHexes: ['#ff66cc', '#ffdd55', '#66ffcc', '#66aaff', '#cc77ff'],
        rate: 30,
        size: 0.3,
        speed: 1.4,
        lifetime: 1.4,
        spread: 65,
        shape: 'star',
        offset: [0, 0.5, 0],
        gravity: 0.3,
      },
      {
        type: 'Trail',
        name: 'PrismaticTailTrail',
        part: tailPart,
        colorHexes: ['#ff66cc', '#ffdd55', '#66ffcc', '#66aaff', '#cc77ff'],
        width: 0.38,
        lifetime: 0.65,
        offsetA: [0, 0.22, 0],
        offsetB: [0, -0.22, 0],
      },
    ];
  },

  sparkling: (ctx) => {
    const { rootPart, auraR, orbitR } = getAnchorParts(ctx);
    return [
      {
        type: 'GroundAura',
        name: 'GoldenFloorRing',
        colorHexes: ['#ffe066', '#ffb703', '#fff4b8'],
        radius: auraR * 0.92,
        speed: 0.7,
        rainbow: false,
      },
      {
        type: 'OrbitRing',
        name: 'GoldOrbsOrbit',
        part: rootPart,
        colorHexes: ['#fff4b8', '#ffd166', '#f59e0b'],
        radius: orbitR * 0.95,
        count: 6,
        speed: 1.1,
        tilt: 14,
        shape: 'orb',
        rainbow: false,
      },
      {
        type: 'PointLight',
        name: 'GoldGlow',
        part: rootPart,
        colorHex: '#ffd166',
        brightness: 2.0,
        range: 8,
        offset: [0, 0.6, 0],
      },
      {
        type: 'ParticleEmitter',
        name: 'GoldSparkles',
        part: rootPart,
        colorHexes: ['#ffffff', '#ffe066', '#ffb703'],
        rate: 34,
        size: 0.32,
        speed: 1.2,
        lifetime: 1.3,
        spread: 75,
        shape: 'sparkle',
        offset: [0, 0.4, 0],
        gravity: 0.2,
      },
      {
        type: 'Highlight',
        name: 'GoldRim',
        outlineColorHex: '#ffd166',
        fillColorHex: '#fff3b0',
        fillTransparency: 0.9,
        outlineTransparency: 0.18,
        rainbow: false,
      },
    ];
  },

  precooked: (ctx) => {
    const { rootPart, tailPart, auraR } = getAnchorParts(ctx);
    return [
      {
        type: 'GroundAura',
        name: 'SizzleHeatRing',
        colorHexes: ['#ff5a1f', '#ff9f1c', '#ffd166'],
        radius: auraR * 0.9,
        speed: 1.1,
        rainbow: false,
      },
      {
        type: 'PointLight',
        name: 'GrillGlow',
        part: rootPart,
        colorHex: '#ff7b29',
        brightness: 2.2,
        range: 8,
        offset: [0, 0.5, 0],
      },
      {
        type: 'ParticleEmitter',
        name: 'SizzleFlames',
        part: rootPart,
        colorHexes: ['#fff1a6', '#ff9f1c', '#e63946'],
        rate: 34,
        size: 0.42,
        speed: 1.6,
        lifetime: 0.95,
        spread: 42,
        shape: 'flame',
        offset: [0, 0.3, 0],
        gravity: 1.4,
      },
      {
        type: 'ParticleEmitter',
        name: 'AromaSmoke',
        part: rootPart,
        colorHexes: ['#d6ccc2', '#9c8f84', '#5c5552'],
        rate: 14,
        size: 0.55,
        speed: 1.1,
        lifetime: 1.8,
        spread: 28,
        shape: 'smoke',
        offset: [0, 0.9, 0],
        gravity: 0.6,
      },
      {
        type: 'Trail',
        name: 'EmberTrail',
        part: tailPart,
        colorHexes: ['#ffdd55', '#ff6b1a', '#d62828'],
        width: 0.34,
        lifetime: 0.5,
        offsetA: [0, 0.18, 0],
        offsetB: [0, -0.18, 0],
      },
    ];
  },

  electric: (ctx) => {
    const { rootPart, headPart, auraR, orbitR } = getAnchorParts(ctx);
    return [
      {
        type: 'GroundAura',
        name: 'VoltFloorRing',
        colorHexes: ['#00f5ff', '#38bdf8', '#818cf8'],
        radius: auraR,
        speed: 2.2,
        rainbow: false,
      },
      {
        type: 'OrbitRing',
        name: 'VoltArcRing',
        part: rootPart,
        colorHexes: ['#00f5ff', '#a855f7', '#ffffff'],
        radius: orbitR,
        count: 6,
        speed: 2.8,
        tilt: -24,
        shape: 'shard',
        rainbow: false,
      },
      {
        type: 'PointLight',
        name: 'ElectricGlow',
        part: headPart,
        colorHex: '#38bdf8',
        brightness: 2.2,
        range: 9,
        offset: [0, 0.3, 0],
      },
      {
        type: 'ParticleEmitter',
        name: 'LightningBolts',
        part: rootPart,
        colorHexes: ['#ffffff', '#00f5ff', '#a855f7'],
        rate: 26,
        size: 0.45,
        speed: 1.9,
        lifetime: 0.55,
        spread: 85,
        shape: 'lightning',
        offset: [0, 0.4, 0],
        gravity: 0,
      },
      {
        type: 'Highlight',
        name: 'ElectricRim',
        outlineColorHex: '#00f5ff',
        fillColorHex: '#6366f1',
        fillTransparency: 0.88,
        outlineTransparency: 0.1,
        rainbow: false,
      },
    ];
  },

  colossal: (ctx) => {
    const { rootPart, auraR, orbitR } = getAnchorParts(ctx);
    return [
      {
        type: 'GroundAura',
        name: 'ColossalShockRing',
        colorHexes: ['#a855f7', '#f59e0b', '#ec4899'],
        radius: auraR * 1.2,
        speed: 0.55,
        rainbow: false,
      },
      {
        type: 'OrbitRing',
        name: 'ColossalCrownRing',
        part: rootPart,
        colorHexes: ['#f59e0b', '#a855f7', '#fde047'],
        radius: orbitR * 1.15,
        count: 10,
        speed: 0.8,
        tilt: 10,
        shape: 'ring',
        rainbow: false,
      },
      {
        type: 'ParticleEmitter',
        name: 'ShockwaveRings',
        part: rootPart,
        colorHexes: ['#f59e0b', '#c084fc', '#f472b6'],
        rate: 10,
        size: 0.72,
        speed: 1.5,
        lifetime: 1.25,
        spread: 60,
        shape: 'ring',
        offset: [0, 0.2, 0],
        gravity: 0.1,
      },
      {
        type: 'PointLight',
        name: 'ColossalGlow',
        part: rootPart,
        colorHex: '#c084fc',
        brightness: 2.3,
        range: 11,
        offset: [0, 0.9, 0],
      },
      {
        type: 'Highlight',
        name: 'ColossalRim',
        outlineColorHex: '#f59e0b',
        fillColorHex: '#a855f7',
        fillTransparency: 0.86,
        outlineTransparency: 0.12,
        rainbow: false,
      },
    ];
  },
};

const effectStyleRegistry = new Map<string, EffectStyleHandler>(
  Object.entries(BUILTIN_EFFECT_STYLES),
);

/** Registers a custom reusable effect style handler at runtime. */
export function registerEffectStyle(name: EffectStyle, handler: EffectStyleHandler): void {
  effectStyleRegistry.set(name, handler);
}

/** Lists all registered effect style identifiers (built-in + custom). */
export function listEffectStyles(): string[] {
  return Array.from(effectStyleRegistry.keys());
}

/**
 * Resolves the active `ResolvedEffect[]` for a rig given its `meta.effectStyle`,
 * explicit `effects` array, and optional inline `styles.effect`.
 */
export function resolveEffectStyle(
  style: EffectStyle | undefined,
  explicitEffects: ResolvedEffect[],
  ctx: EffectStyleContext,
): ResolvedEffect[] {
  if (style && style !== 'default') {
    const handler = effectStyleRegistry.get(style);
    if (handler) {
      return handler(ctx);
    }
    if (ctx.custom) {
      return buildParametricEffects(ctx.custom, ctx, style);
    }
    return explicitEffects;
  }

  if (explicitEffects.length > 0) {
    return explicitEffects;
  }
  if (ctx.custom) {
    return buildParametricEffects(ctx.custom, ctx, style);
  }
  return [];
}

/**
 * Samples the active effects for a resolved rig, applying an optional UI/caller
 * `effectStyleOverride` (matching `samplePose`'s `moveStyle`/`attackStyle` pattern).
 */
export function sampleRigEffects(
  rig: ResolvedRig,
  effectStyleOverride?: EffectStyle,
): ResolvedEffect[] {
  if (!effectStyleOverride) {
    return rig.effects ?? [];
  }
  return resolveEffectStyle(effectStyleOverride, rig.effects ?? [], {
    bones: rig.bones,
    parts: rig.parts,
    bounds: rig.bounds,
    palette: rig.palette,
    custom: rig.styles?.effect,
  });
}
