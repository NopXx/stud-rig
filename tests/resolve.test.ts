import { describe, expect, it } from 'vitest';
import {
  eulerYXZToMat3,
  mat3Mul,
  mat3MulVec,
  mat3Transpose,
  partAABB,
  partCorners,
} from '../src/core/math';
import { mirrorName, resolveRig } from '../src/core/resolve';
import { createEmptySpec, zPartMaterial, zPartShape, zRigSpec } from '../src/core/schema';

describe('resolveRig', () => {
  it('expands mirrored parts and mirrored bones across X=0', () => {
    const spec = zRigSpec.parse({
      version: 1,
      meta: { name: 'TestBot', idea: 'test', preset: 'quadruped', targetHeight: 2, symmetric: true },
      palette: { CREAM: '#f5e0b5', EYE: '#382216' },
      bones: [
        { name: 'Body', parent: null, pivot: [0, 1, 0] },
        { name: 'LegFR', parent: 'Body', pivot: [0.6, 0.5, -0.6] },
        { name: 'LegFL', parent: 'Body', pivot: [-0.6, 0.5, -0.6], mirrorOf: 'LegFR' },
      ],
      parts: [
        { name: 'Body', bone: 'Body', size: [2, 1, 2], pos: [0, 1, 0], color: 'CREAM', studs: true },
        { name: 'EyeR', bone: 'Body', size: [0.2, 0.2, 0.1], pos: [0.5, 1.2, -1.05], rot: [0, 10, -15], color: 'EYE', mirror: true },
        { name: 'LegFR', bone: 'LegFR', size: [0.5, 0.5, 0.5], pos: [0.6, 0.25, -0.6], color: 'CREAM' },
      ],
    });

    const rig = resolveRig(spec);
    expect(rig.parts.map((p) => p.name)).toEqual(['Body', 'EyeR', 'EyeL', 'LegFR', 'LegFL']);
    const eyeL = rig.parts.find((p) => p.name === 'EyeL')!;
    expect(eyeL.pos).toEqual([-0.5, 1.2, -1.05]);
    expect(eyeL.rot).toEqual([0, -10, 15]);
    expect(eyeL.colorHex).toBe('#382216');
    const legFL = rig.parts.find((p) => p.name === 'LegFL')!;
    expect(legFL.bone).toBe('LegFL');
    expect(legFL.pos[0]).toBeCloseTo(-0.6);
    expect(rig.bounds.min[1]).toBeCloseTo(0);
  });

  it('assigns primaryPart per bone using explicit primary, name match, or largest volume', () => {
    const spec = zRigSpec.parse({
      version: 1,
      meta: { name: 'PrimaryTest', idea: 'test', preset: 'custom', targetHeight: 3, symmetric: true },
      palette: { A: '#112233', B: '#445566' },
      bones: [
        { name: 'Body', parent: null, pivot: [0, 1.5, 0] },
        { name: 'Head', parent: 'Body', pivot: [0, 2.5, 0] },
        { name: 'EmptyBone', parent: 'Body', pivot: [0, 1, 0] },
      ],
      parts: [
        { name: 'Badge', bone: 'Body', size: [0.2, 0.2, 0.1], pos: [0, 1.5, -0.6], color: 'A' },
        { name: 'TorsoCore', bone: 'Body', size: [1.5, 1.5, 1.0], pos: [0, 1.5, 0], color: 'B' },
        { name: 'Snout', bone: 'Head', size: [0.4, 0.3, 0.5], pos: [0, 2.4, -0.6], color: 'A', primary: true },
        { name: 'Cranium', bone: 'Head', size: [1.0, 1.0, 1.0], pos: [0, 2.5, 0], color: 'B' },
      ],
    });

    const rig = resolveRig(spec);
    expect(rig.bones.find((b) => b.name === 'Body')!.primaryPart).toBe('TorsoCore');
    expect(rig.bones.find((b) => b.name === 'Head')!.primaryPart).toBe('Snout');
    expect(rig.bones.find((b) => b.name === 'EmptyBone')!.primaryPart).toBeNull();
  });

  it('respects explicit mirrored part overrides without duplicating', () => {
    const spec = zRigSpec.parse({
      version: 1,
      meta: { name: 'OverrideTest', idea: 'test', preset: 'custom', targetHeight: 2, symmetric: true },
      palette: { A: '#ffffff', B: '#000000' },
      bones: [
        { name: 'Body', parent: null, pivot: [0, 1, 0] },
      ],
      parts: [
        { name: 'EyeR', bone: 'Body', size: [0.2, 0.2, 0.1], pos: [0.4, 1.2, -0.5], color: 'A', mirror: true },
        { name: 'EyeL', bone: 'Body', size: [0.3, 0.3, 0.1], pos: [-0.4, 1.2, -0.5], color: 'B' },
      ],
    });

    const rig = resolveRig(spec);
    expect(rig.parts.map((p) => p.name)).toEqual(['EyeR', 'EyeL']);
    expect(rig.parts.find((p) => p.name === 'EyeL')!.colorHex).toBe('#000000');
  });

  it('computes accurate rotated AABB and overall bounds', () => {
    const spec = zRigSpec.parse({
      version: 1,
      meta: { name: 'RotatedBox', idea: 'test', preset: 'custom', targetHeight: 2, symmetric: false },
      palette: { A: '#abcdef' },
      bones: [{ name: 'Root', parent: null, pivot: [0, 1, 0] }],
      parts: [
        { name: 'Diamond', bone: 'Root', size: [2, 2, 1], pos: [0, Math.SQRT2, 0], rot: [0, 0, 45], color: 'A' },
      ],
    });

    const rig = resolveRig(spec);
    const p = rig.parts[0];
    expect(p.aabb.min[0]).toBeCloseTo(-Math.SQRT2);
    expect(p.aabb.max[0]).toBeCloseTo(Math.SQRT2);
    expect(p.aabb.min[1]).toBeCloseTo(0);
    expect(p.aabb.max[1]).toBeCloseTo(2 * Math.SQRT2);
    expect(rig.bounds.min[1]).toBeCloseTo(0);
    expect(rig.bounds.max[1]).toBeCloseTo(2 * Math.SQRT2);
  });

  it('throws on unknown palette key or unknown bone', () => {
    const badColor = zRigSpec.parse({
      version: 1,
      meta: { name: 'BadColor', idea: '', preset: 'custom', targetHeight: 2, symmetric: true },
      palette: {},
      bones: [{ name: 'Root', parent: null, pivot: [0, 1, 0] }],
      parts: [{ name: 'Box', bone: 'Root', size: [1, 1, 1], pos: [0, 0.5, 0], color: 'MISSING' }],
    });
    expect(() => resolveRig(badColor)).toThrow(/MISSING/);

    const badBone = zRigSpec.parse({
      version: 1,
      meta: { name: 'BadBone', idea: '', preset: 'custom', targetHeight: 2, symmetric: true },
      palette: { A: '#111111' },
      bones: [{ name: 'Root', parent: null, pivot: [0, 1, 0] }],
      parts: [{ name: 'Box', bone: 'Ghost', size: [1, 1, 1], pos: [0, 0.5, 0], color: 'A' }],
    });
    expect(() => resolveRig(badBone)).toThrow(/Ghost/);
  });
});

describe('mirrorName', () => {
  it('mirrors common right/left naming conventions', () => {
    expect(mirrorName('EyeR')).toBe('EyeL');
    expect(mirrorName('EyeL')).toBe('EyeR');
    expect(mirrorName('LegFR')).toBe('LegFL');
    expect(mirrorName('LegFL')).toBe('LegFR');
    expect(mirrorName('Ear_R')).toBe('Ear_L');
    expect(mirrorName('WingRight')).toBe('WingLeft');
    expect(mirrorName('LeftArm')).toBe('RightArm');
    expect(mirrorName('LegFR_Upper')).toBe('LegFL_Upper');
    expect(mirrorName('Ear')).toBe('Ear_L');
  });
});

describe('math', () => {
  it('computes exact YXZ Euler matrix matching Ry * Rx * Rz', () => {
    const rx = 25;
    const ry = 40;
    const rz = -15;
    const m = eulerYXZToMat3([rx, ry, rz]);
    const my = eulerYXZToMat3([0, ry, 0]);
    const mx = eulerYXZToMat3([rx, 0, 0]);
    const mz = eulerYXZToMat3([0, 0, rz]);
    const expected = mat3Mul(my, mat3Mul(mx, mz));
    for (let i = 0; i < 9; i++) {
      expect(m[i]).toBeCloseTo(expected[i], 10);
    }

    // Orthonormality: M^T * M = I
    const mtm = mat3Mul(mat3Transpose(m), m);
    expect(mtm[0]).toBeCloseTo(1, 10);
    expect(mtm[4]).toBeCloseTo(1, 10);
    expect(mtm[8]).toBeCloseTo(1, 10);
    expect(mtm[1]).toBeCloseTo(0, 10);
    expect(mtm[2]).toBeCloseTo(0, 10);
    expect(mtm[5]).toBeCloseTo(0, 10);
  });

  it('rotates vectors with right-handed YXZ convention', () => {
    // +90 deg around Y maps +Z [0,0,1] to +X [1,0,0]
    const ry90 = eulerYXZToMat3([0, 90, 0]);
    const v = mat3MulVec(ry90, [0, 0, 1]);
    expect(v[0]).toBeCloseTo(1, 10);
    expect(v[1]).toBeCloseTo(0, 10);
    expect(v[2]).toBeCloseTo(0, 10);

    // +90 deg around X maps +Y [0,1,0] to +Z [0,0,1]
    const rx90 = eulerYXZToMat3([90, 0, 0]);
    const v2 = mat3MulVec(rx90, [0, 1, 0]);
    expect(v2[0]).toBeCloseTo(0, 10);
    expect(v2[1]).toBeCloseTo(0, 10);
    expect(v2[2]).toBeCloseTo(1, 10);
  });

  it('computes 8 OBB corners and AABB', () => {
    const rot = eulerYXZToMat3([0, 90, 0]);
    const corners = partCorners([1, 2, 3], [4, 2, 1], rot);
    expect(corners).toHaveLength(8);
    // Rotating [4,2,1] by 90 deg around Y swaps X and Z extents -> [1, 2, 4]
    const aabb = partAABB([1, 2, 3], [4, 2, 1], rot);
    expect(aabb.min[0]).toBeCloseTo(0.5, 10);
    expect(aabb.max[0]).toBeCloseTo(1.5, 10);
    expect(aabb.min[1]).toBeCloseTo(1, 10);
    expect(aabb.max[1]).toBeCloseTo(3, 10);
    expect(aabb.min[2]).toBeCloseTo(1, 10);
    expect(aabb.max[2]).toBeCloseTo(5, 10);
  });
});

describe('schema & createEmptySpec', () => {
  it('creates valid empty specs for all presets', () => {
    for (const preset of ['quadruped', 'biped', 'avian', 'custom'] as const) {
      const spec = createEmptySpec(`Test_${preset}`, 'an idea', preset, 4, true);
      expect(() => zRigSpec.parse(spec)).not.toThrow();
      expect(spec.meta.preset).toBe(preset);
      expect(spec.meta.targetHeight).toBe(4);
      expect(spec.bones.length).toBeGreaterThanOrEqual(1);
      expect(spec.bones.some((b) => b.parent === null)).toBe(true);
      const resolved = resolveRig(spec);
      expect(resolved.parts).toEqual([]);
      expect(resolved.bounds.min).toEqual([0, 0, 0]);
    }
  });

  it('validates PartShape, PartMaterial, and resolves default material from studs', () => {
    expect(zPartShape.options).toEqual(['Block', 'Wedge']);
    expect(zPartMaterial.options).toEqual(['Plastic', 'SmoothPlastic', 'Neon']);
    expect(() => zPartShape.parse('block')).toThrow();
    expect(() => zPartMaterial.parse('plastic')).toThrow();

    const spec = zRigSpec.parse({
      version: 1,
      meta: { name: 'MatTest', idea: 'test', preset: 'custom', targetHeight: 2, symmetric: false },
      palette: { A: '#ffffff' },
      bones: [{ name: 'Root', parent: null, pivot: [0, 1, 0] }],
      parts: [
        { name: 'Studded', bone: 'Root', size: [1, 1, 1], pos: [0, 0.5, 0], color: 'A', studs: true },
        { name: 'PlainDefault', bone: 'Root', size: [1, 1, 1], pos: [0, 1.5, 0], color: 'A' },
        { name: 'PlainFalse', bone: 'Root', size: [1, 1, 1], pos: [0, 2.5, 0], color: 'A', studs: false, shape: 'Wedge' },
        { name: 'Glow', bone: 'Root', size: [1, 1, 1], pos: [0, 3.5, 0], color: 'A', studs: true, material: 'Neon' },
      ],
    });

    const rig = resolveRig(spec);
    const byName = new Map(rig.parts.map((p) => [p.name, p]));
    expect(byName.get('Studded')!.shape).toBe('Block');
    expect(byName.get('Studded')!.material).toBe('Plastic');
    expect(byName.get('PlainDefault')!.material).toBe('SmoothPlastic');
    expect(byName.get('PlainFalse')!.shape).toBe('Wedge');
    expect(byName.get('PlainFalse')!.material).toBe('SmoothPlastic');
    expect(byName.get('Glow')!.material).toBe('Neon');
  });
});
