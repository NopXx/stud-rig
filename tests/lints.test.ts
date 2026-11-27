import { describe, expect, it } from 'vitest';
import { lintRig } from '../src/core/lints';
import { resolveRig } from '../src/core/resolve';
import { zRigPart, zRigSpec, type RigSpec } from '../src/core/schema';

function makeCleanQuadruped(): RigSpec {
  return zRigSpec.parse({
    version: 1,
    meta: {
      name: 'CleanPup',
      idea: 'Clean test quadruped',
      preset: 'quadruped',
      targetHeight: 4,
      symmetric: true,
    },
    palette: {
      CREAM: '#f5e0b5',
      DARK: '#382216',
      NOSE: '#222222',
    },
    bones: [
      { name: 'Body', parent: null, pivot: [0, 1.8, 0] },
      { name: 'Head', parent: 'Body', pivot: [0, 2.4, -1.2] },
      { name: 'Tail', parent: 'Body', pivot: [0, 2.0, 1.3] },
      { name: 'LegFR', parent: 'Body', pivot: [0.62, 1.3, -0.9] },
      { name: 'LegFL', parent: 'Body', pivot: [-0.62, 1.3, -0.9], mirrorOf: 'LegFR' },
      { name: 'LegBR', parent: 'Body', pivot: [0.62, 1.3, 0.9] },
      { name: 'LegBL', parent: 'Body', pivot: [-0.62, 1.3, 0.9], mirrorOf: 'LegBR' },
    ],
    parts: [
      {
        name: 'Torso',
        bone: 'Body',
        size: [1.8, 1.2, 2.6],
        pos: [0, 1.8, 0],
        color: 'CREAM',
        studs: true,
        primary: true,
      },
      {
        name: 'Cranium',
        bone: 'Head',
        size: [1.3, 1.1, 1.2],
        pos: [0, 2.65, -1.6],
        color: 'CREAM',
        studs: true,
        primary: true,
      },
      {
        name: 'EyeR',
        bone: 'Head',
        size: [0.2, 0.2, 0.12],
        pos: [0.35, 2.8, -2.22],
        color: 'DARK',
        mirror: true,
      },
      {
        name: 'Nose',
        bone: 'Head',
        size: [0.3, 0.22, 0.2],
        pos: [0, 2.55, -2.22],
        color: 'NOSE',
      },
      {
        name: 'TailBase',
        bone: 'Tail',
        size: [0.35, 0.35, 0.9],
        pos: [0, 2.05, 1.65],
        rot: [20, 0, 0],
        color: 'CREAM',
        studs: true,
      },
      {
        name: 'LegFR_Upper',
        bone: 'LegFR',
        size: [0.42, 0.85, 0.42],
        pos: [0.62, 0.95, -0.9],
        color: 'CREAM',
        studs: true,
      },
      {
        name: 'LegFR_Foot',
        bone: 'LegFR',
        size: [0.48, 0.6, 0.55],
        pos: [0.62, 0.3, -0.92],
        color: 'DARK',
      },
      {
        name: 'LegBR_Upper',
        bone: 'LegBR',
        size: [0.42, 0.85, 0.42],
        pos: [0.62, 0.95, 0.9],
        color: 'CREAM',
        studs: true,
      },
      {
        name: 'LegBR_Foot',
        bone: 'LegBR',
        size: [0.48, 0.6, 0.55],
        pos: [0.62, 0.3, 0.92],
        color: 'DARK',
      },
    ],
  });
}

describe('lintRig', () => {
  it('passes a clean quadruped rig with 0 errors and 0 warnings', () => {
    const spec = makeCleanQuadruped();
    const resolved = resolveRig(spec);
    const report = lintRig(spec, resolved);

    expect(report.ok).toBe(true);
    expect(report.errors).toBe(0);
    expect(report.warnings).toBe(0);
    const studIssue = report.issues.find((i) => i.code === 'stud_coverage');
    expect(studIssue).toBeDefined();
    expect(studIssue?.severity).toBe('info');
    expect(studIssue?.message).toContain('7/14');
  });

  it('triggers feet_grounding error when minY = 0.25 and allows minY within +-0.05', () => {
    const floatingSpec = makeCleanQuadruped();
    for (const part of floatingSpec.parts) {
      part.pos = [part.pos[0], part.pos[1] + 0.25, part.pos[2]];
    }

    const report = lintRig(floatingSpec);
    expect(report.ok).toBe(false);
    const grounding = report.issues.filter((i) => i.code === 'feet_grounding');
    expect(grounding.length).toBeGreaterThanOrEqual(1);
    expect(grounding[0].severity).toBe('error');

    const withinTol = makeCleanQuadruped();
    for (const part of withinTol.parts) {
      part.pos = [part.pos[0], part.pos[1] + 0.04, part.pos[2]];
    }
    const tolReport = lintRig(withinTol);
    expect(tolReport.issues.some((i) => i.code === 'feet_grounding')).toBe(false);
  });

  it('triggers z_fighting error naming both coplanar overlapping parts', () => {
    const spec = makeCleanQuadruped();
    spec.parts.push(
      zRigPart.parse({
        name: 'ForeheadPlate',
        bone: 'Head',
        size: [0.4, 0.4, 0.1],
        pos: [0, 2.9, -2.15], // front face at z = -2.20, coplanar with Cranium
        color: 'DARK',
      }),
    );

    const report = lintRig(spec);
    expect(report.ok).toBe(false);
    const zf = report.issues.filter((i) => i.code === 'z_fighting');
    expect(zf.length).toBe(1);
    expect(zf[0].severity).toBe('error');
    expect(zf[0].message).toContain('Cranium');
    expect(zf[0].message).toContain('ForeheadPlate');
  });

  it('detects rotated OBB z_fighting and ignores non-overlapping or offset planes', () => {
    const rotated = zRigSpec.parse({
      version: 1,
      meta: { name: 'TiltedBox', idea: 'test', preset: 'custom', targetHeight: 2, symmetric: false },
      palette: { A: '#ffffff', B: '#000000' },
      bones: [{ name: 'Root', parent: null, pivot: [0, 1, 0] }],
      parts: [
        { name: 'PanelA', bone: 'Root', size: [2, 2, 1], pos: [0, 1, 0], rot: [0, 30, 0], color: 'A' },
        { name: 'PanelB', bone: 'Root', size: [1, 1, 1], pos: [0, 1, 0], rot: [0, 30, 0], color: 'B' },
      ],
    });

    const rotReport = lintRig(rotated);
    const zf = rotReport.issues.filter((i) => i.code === 'z_fighting');
    expect(zf.length).toBe(1);
    expect(zf[0].message).toContain('PanelA');
    expect(zf[0].message).toContain('PanelB');

    // Same plane but separated horizontally -> no overlap -> no z_fighting
    const separated = zRigSpec.parse({
      version: 1,
      meta: { name: 'SeparatedBox', idea: 'test', preset: 'custom', targetHeight: 2, symmetric: false },
      palette: { A: '#ffffff', B: '#000000' },
      bones: [{ name: 'Root', parent: null, pivot: [0, 1, 0] }],
      parts: [
        { name: 'Base', bone: 'Root', size: [2, 1, 2], pos: [0, 0.5, 0], color: 'A' },
        { name: 'LeftTile', bone: 'Root', size: [1, 1, 1], pos: [-2, 0.5, 0], color: 'B' },
        { name: 'OffsetPlate', bone: 'Root', size: [1, 0.2, 1], pos: [0, 1.11, 0], color: 'B' },
      ],
    });
    const sepReport = lintRig(separated);
    expect(sepReport.issues.some((i) => i.code === 'z_fighting')).toBe(false);
  });

  it('triggers leg_clearance warning when front/back legs are 0.8 studs apart along Z', () => {
    const spec = makeCleanQuadruped();
    const legFR = spec.bones.find((b) => b.name === 'LegFR')!;
    const legFL = spec.bones.find((b) => b.name === 'LegFL')!;
    const legBR = spec.bones.find((b) => b.name === 'LegBR')!;
    const legBL = spec.bones.find((b) => b.name === 'LegBL')!;
    legFR.pivot = [0.62, 1.3, -0.4];
    legFL.pivot = [-0.62, 1.3, -0.4];
    legBR.pivot = [0.62, 1.3, 0.4];
    legBL.pivot = [-0.62, 1.3, 0.4];

    const report = lintRig(spec);
    const clearance = report.issues.filter((i) => i.code === 'leg_clearance');
    expect(clearance.length).toBe(1);
    expect(clearance[0].severity).toBe('warning');
  });

  it('triggers floating_part warning for disconnected floating part and allows 0.02 margin chains', () => {
    const spec = makeCleanQuadruped();
    spec.parts.push(
      zRigPart.parse({
        name: 'FloatingOrb',
        bone: 'Body',
        size: [0.4, 0.4, 0.4],
        pos: [0, 3.8, 0],
        color: 'DARK',
      }),
    );

    const report = lintRig(spec);
    const floating = report.issues.filter((i) => i.code === 'floating_part');
    expect(floating.length).toBe(1);
    expect(floating[0].severity).toBe('warning');
    expect(floating[0].message).toContain('FloatingOrb');

    // Part within 0.015 margin of Cranium (maxY = 3.2) in Head bone -> connected
    const connectedSpec = makeCleanQuadruped();
    connectedSpec.parts.push(
      zRigPart.parse({
        name: 'Crest',
        bone: 'Head',
        size: [0.3, 0.3, 0.3],
        pos: [0, 3.365, -1.6], // minY = 3.215, gap = 0.015 <= 0.02
        color: 'DARK',
      }),
    );
    const connectedReport = lintRig(connectedSpec);
    expect(connectedReport.issues.some((i) => i.code === 'floating_part')).toBe(false);
  });

  it('triggers rig_hierarchy error for authored part inside a mirrored bone', () => {
    const spec = makeCleanQuadruped();
    spec.parts.push(
      zRigPart.parse({
        name: 'ExtraLegFLPart',
        bone: 'LegFL',
        size: [0.2, 0.2, 0.2],
        pos: [-0.62, 0.5, -0.9],
        color: 'DARK',
      }),
    );

    const report = lintRig(spec);
    expect(report.ok).toBe(false);
    const hierarchy = report.issues.filter((i) => i.code === 'rig_hierarchy');
    expect(hierarchy.length).toBeGreaterThanOrEqual(1);
    expect(hierarchy[0].severity).toBe('error');
    expect(hierarchy[0].message).toContain('LegFL');
  });

  it('catches rig_hierarchy errors cleanly for missing root, cycles, and invalid part.bone without throwing', () => {
    // Missing root Body (dangling parent + no root)
    const missingRoot = makeCleanQuadruped();
    missingRoot.bones = missingRoot.bones.filter((b) => b.name !== 'Body');
    const missingReport = lintRig(missingRoot);
    expect(missingReport.ok).toBe(false);
    expect(missingReport.issues.some((i) => i.code === 'rig_hierarchy' && i.severity === 'error')).toBe(true);

    // Cycle in bone hierarchy
    const cyclic = zRigSpec.parse({
      version: 1,
      meta: { name: 'Cyclic', idea: 'test', preset: 'custom', targetHeight: 2, symmetric: false },
      palette: { A: '#ffffff' },
      bones: [
        { name: 'A', parent: 'B', pivot: [0, 1, 0] },
        { name: 'B', parent: 'A', pivot: [0, 1, 0] },
      ],
      parts: [{ name: 'P', bone: 'A', size: [1, 1, 1], pos: [0, 0.5, 0], color: 'A' }],
    });
    const cycleReport = lintRig(cyclic);
    expect(cycleReport.ok).toBe(false);
    expect(cycleReport.issues.some((i) => i.code === 'rig_hierarchy' && i.severity === 'error')).toBe(true);

    // Invalid part.bone
    const badBone = makeCleanQuadruped();
    badBone.parts[0].bone = 'NonExistentBone';
    const badBoneReport = lintRig(badBone);
    expect(badBoneReport.ok).toBe(false);
    expect(badBoneReport.issues.some((i) => i.code === 'rig_hierarchy' && i.severity === 'error')).toBe(true);
  });

  it('supports weapon preset (skips feet_grounding, checks weapon_grip) and prop preset (enforces grounding)', () => {
    const weapon = zRigSpec.parse({
      version: 1,
      meta: { name: 'Cleaver', idea: 'Chef cleaver', preset: 'weapon', targetHeight: 3, symmetric: true },
      palette: { WOOD: '#7a4b2a', STEEL: '#cfd8e3' },
      bones: [{ name: 'Handle', parent: null, pivot: [0, 0, 0] }],
      parts: [
        { name: 'Handle', bone: 'Handle', size: [0.24, 1.0, 0.24], pos: [0, 0, 0], color: 'WOOD' },
        { name: 'Blade', bone: 'Handle', size: [0.1, 1.8, 0.7], pos: [0, 1.38, -0.15], color: 'STEEL', studs: true },
      ],
    });
    const weaponReport = lintRig(weapon);
    expect(weaponReport.ok).toBe(true);
    expect(weaponReport.errors).toBe(0);
    expect(weaponReport.issues.some((i) => i.code === 'feet_grounding')).toBe(false);
    expect(weaponReport.issues.some((i) => i.code === 'weapon_grip' && i.severity === 'info')).toBe(true);

    // Off-origin weapon pivot emits warning
    const offOriginWeapon = { ...weapon, bones: [{ name: 'Handle', parent: null, pivot: [0, 0.8, 0] as [number, number, number] }] };
    const offReport = lintRig(offOriginWeapon);
    expect(offReport.issues.some((i) => i.code === 'weapon_grip' && i.severity === 'warning')).toBe(true);

    // Prop preset enforces feet_grounding
    const prop = zRigSpec.parse({
      version: 1,
      meta: { name: 'CookingPot', idea: 'Camp pot', preset: 'prop', targetHeight: 2, symmetric: true },
      palette: { IRON: '#3b3f46' },
      bones: [{ name: 'Body', parent: null, pivot: [0, 1, 0] }],
      parts: [{ name: 'Pot', bone: 'Body', size: [2, 1.6, 2], pos: [0, 1.2, 0], color: 'IRON', studs: true }],
    });
    const propReport = lintRig(prop);
    expect(propReport.ok).toBe(false);
    expect(propReport.issues.some((i) => i.code === 'feet_grounding' && i.severity === 'error')).toBe(true);
  });
});
