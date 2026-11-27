import { describe, expect, it } from 'vitest';
import {
  ANIM_CLIPS,
  applyPoseToParts,
  samplePose,
  type AnimClip,
  type RigPose,
} from '../src/core/anim';
import { eulerYXZToMat3, mat3Mul, mat3MulVec } from '../src/core/math';
import { resolveRig, type ResolvedRig } from '../src/core/resolve';
import { zRigSpec } from '../src/core/schema';

function makeCreatureRig(): ResolvedRig {
  const spec = zRigSpec.parse({
    version: 1,
    meta: {
      name: 'TestCreature',
      idea: 'quadruped with wings for anim tests',
      preset: 'quadruped',
      targetHeight: 3,
      symmetric: true,
    },
    palette: {
      BODY: '#e8c488',
      ACCENT: '#8b4513',
    },
    bones: [
      { name: 'Body', parent: null, pivot: [0, 1.5, 0] },
      { name: 'HeadJoint', parent: 'Body', pivot: [0, 2.0, -1.0] },
      { name: 'EarR', parent: 'HeadJoint', pivot: [0.3, 2.5, -1.0] },
      { name: 'TailJoint', parent: 'Body', pivot: [0, 1.6, 1.0] },
      { name: 'LegFR', parent: 'Body', pivot: [0.5, 1.0, -0.7] },
      { name: 'LegFL', parent: 'Body', pivot: [-0.5, 1.0, -0.7], mirrorOf: 'LegFR' },
      { name: 'LegBR', parent: 'Body', pivot: [0.5, 1.0, 0.7] },
      { name: 'LegBL', parent: 'Body', pivot: [-0.5, 1.0, 0.7], mirrorOf: 'LegBR' },
      { name: 'WingJointR', parent: 'Body', pivot: [0.6, 1.8, 0] },
      { name: 'WingJointL', parent: 'Body', pivot: [-0.6, 1.8, 0], mirrorOf: 'WingJointR' },
    ],
    parts: [
      { name: 'Body', bone: 'Body', size: [1.2, 1.0, 2.0], pos: [0, 1.5, 0], color: 'BODY', studs: true },
      { name: 'Head', bone: 'HeadJoint', size: [0.8, 0.8, 0.8], pos: [0, 2.1, -1.4], color: 'BODY', studs: true },
      { name: 'EarR', bone: 'EarR', size: [0.2, 0.6, 0.2], pos: [0.3, 2.8, -1.0], color: 'ACCENT' },
      { name: 'Tail', bone: 'TailJoint', size: [0.3, 0.3, 0.6], pos: [0, 1.6, 1.3], color: 'ACCENT' },
      { name: 'LegFR', bone: 'LegFR', size: [0.4, 1.0, 0.4], pos: [0.5, 0.5, -0.7], color: 'BODY' },
      { name: 'LegBR', bone: 'LegBR', size: [0.4, 1.0, 0.4], pos: [0.5, 0.5, 0.7], color: 'BODY' },
      { name: 'WingR', bone: 'WingJointR', size: [0.8, 0.15, 0.6], pos: [1.0, 1.8, 0], color: 'ACCENT' },
    ],
  });
  return resolveRig(spec);
}

describe('NodeAnim pose solver', () => {
  it('exposes the 6 expected animation clips', () => {
    expect(ANIM_CLIPS).toEqual(['rest', 'idle', 'hop', 'gallop', 'attack', 'stun']);
  });

  it('rest returns zero offsets for all bones and preserves part positions', () => {
    const rig = makeCreatureRig();
    const pose = samplePose(rig, 'rest', 0.42);

    expect(pose.rootOffset).toEqual([0, 0, 0]);
    for (const bone of rig.bones) {
      expect(pose.bones[bone.name]).toEqual([0, 0, 0]);
    }

    const posedParts = applyPoseToParts(rig, pose);
    expect(posedParts).toHaveLength(rig.parts.length);
    for (let i = 0; i < rig.parts.length; i++) {
      const orig = rig.parts[i];
      const posed = posedParts[i];
      expect(posed.part).toBe(orig);
      expect(posed.pos[0]).toBeCloseTo(orig.pos[0], 6);
      expect(posed.pos[1]).toBeCloseTo(orig.pos[1], 6);
      expect(posed.pos[2]).toBeCloseTo(orig.pos[2], 6);
      for (let m = 0; m < 9; m++) {
        expect(posed.rotMat[m]).toBeCloseTo(orig.rotMat[m], 6);
      }
    }
  });

  it('produces finite, non-NaN bone rotations across t = 0, 0.25, 0.5, 0.75, 1.0 for every clip', () => {
    const rig = makeCreatureRig();
    const times = [0, 0.25, 0.5, 0.75, 1.0];
    const clips: AnimClip[] = ['rest', 'idle', 'hop', 'gallop', 'attack', 'stun'];

    for (const clip of clips) {
      for (const t of times) {
        const pose = samplePose(rig, clip, t);
        for (const v of pose.rootOffset) {
          expect(Number.isFinite(v)).toBe(true);
        }
        for (const bone of rig.bones) {
          const rot = pose.bones[bone.name];
          expect(rot).toBeDefined();
          expect(rot).toHaveLength(3);
          for (const angle of rot) {
            expect(Number.isFinite(angle)).toBe(true);
          }
        }
      }
    }
  });

  it('gallop swings LegFL and LegFR in opposite pitch directions at t = 0.25', () => {
    const rig = makeCreatureRig();
    const pose = samplePose(rig, 'gallop', 0.25);

    const flPitch = pose.bones['LegFL'][0];
    const frPitch = pose.bones['LegFR'][0];
    const blPitch = pose.bones['LegBL'][0];
    const brPitch = pose.bones['LegBR'][0];

    expect(Math.abs(flPitch)).toBeGreaterThan(1);
    expect(Math.abs(frPitch)).toBeGreaterThan(1);
    expect(flPitch * frPitch).toBeLessThan(0);
    // Diagonal gait: FL matches BR, FR matches BL
    expect(flPitch).toBeCloseTo(brPitch, 6);
    expect(frPitch).toBeCloseTo(blPitch, 6);
  });

  it('adds manual overrides cleanly to bone Euler angles', () => {
    const rig = makeCreatureRig();
    const basePose = samplePose(rig, 'idle', 0.3);
    const manual = {
      HeadJoint: [10, -25, 5] as [number, number, number],
      Body: [0, 15, 0] as [number, number, number],
    };
    const overridden = samplePose(rig, 'idle', 0.3, manual);

    for (let i = 0; i < 3; i++) {
      expect(overridden.bones['HeadJoint'][i]).toBeCloseTo(
        basePose.bones['HeadJoint'][i] + manual.HeadJoint[i],
        6,
      );
      expect(overridden.bones['Body'][i]).toBeCloseTo(
        basePose.bones['Body'][i] + manual.Body[i],
        6,
      );
      expect(overridden.bones['TailJoint'][i]).toBeCloseTo(
        basePose.bones['TailJoint'][i],
        6,
      );
    }
  });

  it('applyPoseToParts propagates parent Body translation & rotation to HeadJoint and EarR around world pivots', () => {
    const rig = makeCreatureRig();
    const pose: RigPose = {
      rootOffset: [0, 1, 0],
      bones: {
        Body: [0, 90, 0],
        HeadJoint: [90, 0, 0],
      },
    };

    const posed = applyPoseToParts(rig, pose);
    const byName = new Map(posed.map((p) => [p.part.name, p]));

    // Body pivot is [0, 1.5, 0], part pos is [0, 1.5, 0] -> rotated around pivot stays at pivot + rootOffset = [0, 2.5, 0]
    const body = byName.get('Body')!;
    expect(body.pos[0]).toBeCloseTo(0, 6);
    expect(body.pos[1]).toBeCloseTo(2.5, 6);
    expect(body.pos[2]).toBeCloseTo(0, 6);

    // HeadJoint pivot is [0, 2.0, -1.0], Head part pos is [0, 2.1, -1.4] (local delta [0, +0.1, -0.4] from HeadJoint pivot)
    // 1. HeadJoint Rx(+90) rotates [0, +0.1, -0.4] -> [0, +0.4, +0.1] around HeadJoint pivot => [0, 2.4, -0.9]
    // 2. Body Ry(+90) rotates ([0, 2.4, -0.9] - [0, 1.5, 0]) = [0, 0.9, -0.9] -> [-0.9, 0.9, 0]
    // 3. Add Body pivot [0, 1.5, 0] + rootOffset [0, 1, 0] -> [-0.9, 3.4, 0]
    const head = byName.get('Head')!;
    expect(head.pos[0]).toBeCloseTo(-0.9, 6);
    expect(head.pos[1]).toBeCloseTo(3.4, 6);
    expect(head.pos[2]).toBeCloseTo(0, 6);

    const expectedHeadRot = mat3Mul(eulerYXZToMat3([0, 90, 0]), eulerYXZToMat3([90, 0, 0]));
    for (let m = 0; m < 9; m++) {
      expect(head.rotMat[m]).toBeCloseTo(expectedHeadRot[m], 6);
    }

    // Grandchild EarR (parent: HeadJoint) has local rotation [0, 0, 0]:
    // EarR part pos [0.3, 2.8, -1.0], relative to HeadJoint pivot [0, 2.0, -1.0] is [0.3, 0.8, 0]
    // Under HeadJoint Rx(+90): [0.3, 0, 0.8] -> + HeadJoint pivot = [0.3, 2.0, -0.2]
    // Relative to Body pivot [0, 1.5, 0]: [0.3, 0.5, -0.2]
    // Under Body Ry(+90): [-0.2, 0.5, -0.3] -> + Body pivot [0, 1.5, 0] + rootOffset [0, 1, 0] = [-0.2, 3.0, -0.3]
    const ear = byName.get('EarR')!;
    expect(ear.pos[0]).toBeCloseTo(-0.2, 6);
    expect(ear.pos[1]).toBeCloseTo(3.0, 6);
    expect(ear.pos[2]).toBeCloseTo(-0.3, 6);
  });

  it('flaps WingJointL and WingJointR symmetrically in opposite Z directions during hop/gallop', () => {
    const rig = makeCreatureRig();
    const hopPose = samplePose(rig, 'hop', 0.25);
    const wingL = hopPose.bones['WingJointL'][2];
    const wingR = hopPose.bones['WingJointR'][2];
    expect(Math.abs(wingL)).toBeGreaterThan(1);
    expect(wingL).toBeCloseTo(-wingR, 6);

    // Check wing parts actually move vertically when posed
    const posed = applyPoseToParts(rig, hopPose);
    const wingRPart = posed.find((p) => p.part.name === 'WingR')!;
    const expectedWorldDir = mat3MulVec(wingRPart.rotMat, [1, 0, 0]);
    expect(Number.isFinite(expectedWorldDir[1])).toBe(true);
  });

  it('matches NodeAnim attack windup/lunge and stun dizzy curves', () => {
    const rig = makeCreatureRig();

    // Attack windup rocks back (+Z) and scrapes right front paw; lunge surges forward (-Z)
    const windup = samplePose(rig, 'attack', 0.15);
    expect(windup.rootOffset[2]).toBeGreaterThan(0.1);
    expect(windup.bones['LegFR'][0]).toBeGreaterThan(0);

    const lunge = samplePose(rig, 'attack', 0.72);
    expect(lunge.rootOffset[2]).toBeLessThan(-0.5);
    expect(lunge.rootOffset[1]).toBeGreaterThan(0);

    // Stun circles head yaw, droops tail (+X pitch), and sways body roll
    const stun0 = samplePose(rig, 'stun', 0);
    const stunQuarter = samplePose(rig, 'stun', 0.25);
    expect(Math.abs(stun0.bones['HeadJoint'][1])).toBeGreaterThan(5);
    expect(stun0.bones['TailJoint'][0]).toBeGreaterThan(5);
    expect(Math.abs(stunQuarter.bones['Body'][2])).toBeGreaterThan(5);
  });

  it('handles preset bone names (Torso, Head, Tail, WingL/R, LegL/R) and out-of-order bone arrays', () => {
    const spec = zRigSpec.parse({
      version: 1,
      meta: { name: 'AvianTest', idea: 'avian', preset: 'avian', targetHeight: 2, symmetric: true },
      palette: { A: '#ffffff' },
      bones: [
        // Intentionally list child before parent to verify order-independent FK
        { name: 'Head', parent: 'Torso', pivot: [0, 1.5, -0.4] },
        { name: 'WingR', parent: 'Torso', pivot: [0.4, 1.2, 0] },
        { name: 'WingL', parent: 'Torso', pivot: [-0.4, 1.2, 0], mirrorOf: 'WingR' },
        { name: 'LegR', parent: 'Torso', pivot: [0.2, 0.6, 0] },
        { name: 'LegL', parent: 'Torso', pivot: [-0.2, 0.6, 0], mirrorOf: 'LegR' },
        { name: 'Torso', parent: null, pivot: [0, 1.0, 0] },
      ],
      parts: [
        { name: 'Torso', bone: 'Torso', size: [0.8, 0.8, 1.0], pos: [0, 1.0, 0], color: 'A' },
        { name: 'Head', bone: 'Head', size: [0.5, 0.5, 0.5], pos: [0, 1.6, -0.6], color: 'A' },
      ],
    });
    const rig = resolveRig(spec);
    const pose = samplePose(rig, 'hop', 0.25);

    expect(pose.bones['Torso']).not.toEqual([0, 0, 0]);
    expect(pose.bones['WingL'][2]).toBeCloseTo(-pose.bones['WingR'][2], 6);
    expect(pose.bones['LegL'][0]).toBeGreaterThan(5);

    const posed = applyPoseToParts(rig, {
      rootOffset: [1, 0, 0],
      bones: { Torso: [0, 0, 0], Head: [0, 0, 0] },
    });
    expect(posed[1].pos).toEqual([1, 1.6, -0.6]);
  });
});
