import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  listEffectStyles,
  registerEffectStyle,
  sampleRigEffects,
} from '../src/core/effects';
import { exportLuau } from '../src/core/export/luau';
import { exportRbxmx } from '../src/core/export/rbxmx';
import { resolveRig } from '../src/core/resolve';
import { createEmptySpec, zRigSpec } from '../src/core/schema';
import { ProjectStore } from '../src/server/store';

function makeBaseSpec() {
  const spec = createEmptySpec('fx_test_boar', 'Test boar', 'quadruped', 3, true);
  spec.palette = { body: '#d8b4fe', glow: '#38bdf8' };
  spec.parts.push({
    name: 'BodyCore',
    bone: 'Body',
    size: [2, 1.5, 2.5],
    pos: [0, 1.5, 0],
    rot: [0, 0, 0],
    color: 'body',
    shape: 'Block',
    studs: true,
    transparency: 0,
    mirror: false,
  });
  return zRigSpec.parse(spec);
}

describe('effectStyle & agent-configurable VFX', () => {
  it('resolves built-in meta.effectStyle presets automatically', () => {
    expect(listEffectStyles()).toEqual(
      expect.arrayContaining(['none', 'prismatic', 'sparkling', 'precooked', 'electric', 'colossal']),
    );

    const spec = makeBaseSpec();
    spec.meta.effectStyle = 'electric';
    const resolved = resolveRig(spec);

    expect(resolved.meta.effectStyle).toBe('electric');
    expect(resolved.effects.some((fx) => fx.type === 'GroundAura')).toBe(true);
    expect(resolved.effects.some((fx) => fx.type === 'OrbitRing')).toBe(true);
    expect(
      resolved.effects.some((fx) => fx.type === 'ParticleEmitter' && fx.shape === 'lightning'),
    ).toBe(true);
  });

  it('resolves inline parametric styles.effect for custom agent effects', () => {
    const spec = makeBaseSpec();
    spec.meta.effectStyle = 'toxic_slime';
    spec.styles = {
      effect: {
        colors: ['#84cc16', 'glow'],
        particleShape: 'orb',
        particleRate: 28,
        orbitRing: true,
        orbitShape: 'orb',
        trail: true,
      },
    };
    const resolved = resolveRig(spec);

    expect(resolved.effects.some((fx) => fx.type === 'GroundAura' && fx.name === 'ToxicSlimeGroundAura')).toBe(true);
    expect(resolved.effects.some((fx) => fx.type === 'OrbitRing' && fx.shape === 'orb' && fx.name === 'ToxicSlimeOrbitRing')).toBe(true);
    expect(resolved.effects.some((fx) => fx.type === 'Trail' && fx.name === 'ToxicSlimeTrail')).toBe(true);
    const emitter = resolved.effects.find((fx) => fx.type === 'ParticleEmitter');
    expect(emitter?.type === 'ParticleEmitter' && emitter.name).toBe('ToxicSlimeParticles');
    expect(emitter?.type === 'ParticleEmitter' && emitter.colorHexes).toEqual([
      '#84cc16',
      '#38bdf8',
    ]);

    const rbxmx = exportRbxmx(spec);
    const luau = exportLuau(spec);
    for (const expectedName of [
      'ToxicSlimeGroundAura',
      'ToxicSlimeOrbitRing',
      'ToxicSlimeParticles',
      'ToxicSlimeGlow',
      'ToxicSlimeTrail',
      'ToxicSlimeHighlight',
    ]) {
      expect(rbxmx).toContain(expectedName);
      expect(luau).toContain(expectedName);
    }
  });

  it('supports meta.effectStyle = "none" and UI sampleRigEffects overrides', () => {
    const spec = makeBaseSpec();
    spec.meta.effectStyle = 'none';
    const resolved = resolveRig(spec);
    expect(resolved.effects).toEqual([]);

    const overridden = sampleRigEffects(resolved, 'precooked');
    expect(overridden.some((fx) => fx.type === 'ParticleEmitter' && fx.shape === 'flame')).toBe(true);
  });

  it('supports registerEffectStyle for custom runtime effect styles', () => {
    registerEffectStyle('frost_test', () => [
      {
        type: 'GroundAura',
        name: 'FrostRing',
        colorHexes: ['#bae6fd'],
        radius: 2.5,
        speed: 0.6,
        rainbow: false,
      },
    ]);
    const spec = makeBaseSpec();
    spec.meta.effectStyle = 'frost_test';
    const resolved = resolveRig(spec);
    expect(resolved.effects).toHaveLength(1);
    expect(resolved.effects[0].name).toBe('FrostRing');
  });

  it('allows agents to switch effectStyle, styles.effect, and effects via rig_patch', async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'stud-rig-fx-'));
    try {
      const store = new ProjectStore(tmpDir);
      await store.open('boar_fx', { preset: 'quadruped', targetHeight: 3 });

      const p1 = await store.patchSpec('boar_fx', [
        { op: 'setMeta', meta: { moveStyle: 'boar_trot', attackStyle: 'charge', effectStyle: 'precooked' } },
      ]);
      expect(p1.spec.meta.moveStyle).toBe('boar_trot');
      expect(p1.spec.meta.attackStyle).toBe('charge');
      expect(p1.spec.meta.effectStyle).toBe('precooked');

      const p2 = await store.patchSpec('boar_fx', [
        { op: 'setMeta', meta: { effectStyle: 'custom' } },
        {
          op: 'setStyles',
          styles: {
            effect: { colors: ['#ff00aa', '#00ffee'], particleShape: 'star', orbitRing: true },
          },
        },
      ]);
      expect(p2.spec.meta.effectStyle).toBe('custom');
      expect(p2.spec.styles?.effect?.particleShape).toBe('star');

      const p3 = await store.patchSpec('boar_fx', [
        { op: 'setMeta', meta: { effectStyle: null } },
        {
          op: 'setEffects',
          effects: [
            {
              type: 'GroundAura',
              name: 'ManualAura',
              colors: ['#ffffff'],
              radius: 2.2,
              speed: 1,
              rainbow: false,
            },
          ],
        },
      ]);
      expect(p3.spec.meta.effectStyle).toBeUndefined();
      expect(p3.spec.effects).toHaveLength(1);
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true });
    }
  });
});
