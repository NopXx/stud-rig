import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { ANIM_CLIPS, applyPoseToParts, samplePose } from '../src/core/anim';
import { lintRig } from '../src/core/lints';
import { eulerYXZToMat3, mat3MulVec, type Vec3 } from '../src/core/math';
import { resolveRig } from '../src/core/resolve';
import { zRigSpec, type RigSpec } from '../src/core/schema';
import { startPreviewServer } from '../src/server/http';
import { ProjectStore } from '../src/server/store';
import {
  advanceAnimTime,
  CLIP_BUTTONS,
  createAnimState,
  resetBoneManualRotation,
  sampleAnimState,
  setBoneManualRotation,
} from '../web/anim-bar';
import {
  buildWsUrl,
  decideWsAction,
  diffChangedParts,
  parseProjectFromSearch,
} from '../web/main';
import { buildBoneTree, buildExportUrls, computeRigStats } from '../web/panels';
import {
  buildWedgeGeometry,
  CAMERA_PRESETS,
  computeCameraPose,
  computePosedBonePivots,
  computeStudRepeat,
  robloxTransformToObject3D,
} from '../web/viewport';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const BUTTER_BUNNY_PATH = path.join(REPO_ROOT, 'examples', 'butter_bunny', 'rig.json');

function loadButterBunny(): RigSpec {
  const raw = readFileSync(BUTTER_BUNNY_PATH, 'utf8');
  return zRigSpec.parse(JSON.parse(raw));
}

describe('web/viewport helpers', () => {
  it('buildWedgeGeometry constructs a 5-face, 8-triangle Roblox WedgePart prism with exact bounds and normals', () => {
    const sx = 2;
    const sy = 4;
    const sz = 6;
    const geom = buildWedgeGeometry(sx, sy, sz);

    const pos = geom.getAttribute('position');
    const norm = geom.getAttribute('normal');
    const uv = geom.getAttribute('uv');

    expect(pos.count).toBe(24);
    expect(norm.count).toBe(24);
    expect(uv.count).toBe(24);

    geom.computeBoundingBox();
    const bb = geom.boundingBox!;
    expect(bb.min.x).toBeCloseTo(-1, 5);
    expect(bb.min.y).toBeCloseTo(-2, 5);
    expect(bb.min.z).toBeCloseTo(-3, 5);
    expect(bb.max.x).toBeCloseTo(1, 5);
    expect(bb.max.y).toBeCloseTo(2, 5);
    expect(bb.max.z).toBeCloseTo(3, 5);

    // Check triangle face normals match outward directions:
    // Triangles 0-1: bottom (0, -1, 0), 2-3: back (0, 0, 1), 4-5: slope (0, sz, -sy) norm, 6: right (1,0,0), 7: left (-1,0,0)
    const triNormal = (triIdx: number): [number, number, number] => [
      norm.getX(triIdx * 3),
      norm.getY(triIdx * 3),
      norm.getZ(triIdx * 3),
    ];

    expect(triNormal(0)).toEqual([0, -1, 0]);
    expect(triNormal(2)).toEqual([0, 0, 1]);

    const slopeLen = Math.hypot(sz, sy);
    expect(triNormal(4)[0]).toBeCloseTo(0, 5);
    expect(triNormal(4)[1]).toBeCloseTo(sz / slopeLen, 5);
    expect(triNormal(4)[2]).toBeCloseTo(-sy / slopeLen, 5);

    expect(triNormal(6)).toEqual([1, 0, 0]);
    expect(triNormal(7)).toEqual([-1, 0, 0]);
  });

  it('robloxTransformToObject3D matches math.ts row-major Mat3 + Vec3 transforms', () => {
    const pos: Vec3 = [1.5, 2.25, -0.75];
    const rotMat = eulerYXZToMat3([28, -42, 17]);
    const obj = new THREE.Object3D();

    robloxTransformToObject3D(pos, rotMat, obj);
    obj.updateMatrix();

    const localPt: Vec3 = [0.4, -0.6, 0.9];
    const expectedOffset = mat3MulVec(rotMat, localPt);
    const expectedWorld: Vec3 = [
      pos[0] + expectedOffset[0],
      pos[1] + expectedOffset[1],
      pos[2] + expectedOffset[2],
    ];

    const v = new THREE.Vector3(localPt[0], localPt[1], localPt[2]).applyMatrix4(obj.matrix);
    expect(v.x).toBeCloseTo(expectedWorld[0], 5);
    expect(v.y).toBeCloseTo(expectedWorld[1], 5);
    expect(v.z).toBeCloseTo(expectedWorld[2], 5);
  });

  it('computeCameraPose supports all 5 camera presets oriented in Roblox coordinates (+Y up, -Z front, +X right)', () => {
    expect(CAMERA_PRESETS).toEqual(['3/4', 'front', 'side', 'back', 'top']);
    const rig = resolveRig(loadButterBunny());

    const front = computeCameraPose('front', rig.bounds);
    expect(front.position[2]).toBeLessThan(front.target[2]);
    expect(front.position[0]).toBeCloseTo(front.target[0], 4);

    const side = computeCameraPose('side', rig.bounds);
    expect(side.position[0]).toBeGreaterThan(side.target[0]);

    const back = computeCameraPose('back', rig.bounds);
    expect(back.position[2]).toBeGreaterThan(back.target[2]);

    const top = computeCameraPose('top', rig.bounds);
    expect(top.position[1]).toBeGreaterThan(top.target[1]);

    const tq = computeCameraPose('3/4', rig.bounds);
    expect(tq.position[0]).toBeGreaterThan(tq.target[0]);
    expect(tq.position[1]).toBeGreaterThan(tq.target[1]);
    expect(tq.position[2]).toBeLessThan(tq.target[2]);
  });

  it('computePosedBonePivots tracks FK root offset and parent bone rotation', () => {
    const rig = resolveRig(loadButterBunny());
    const restPose = samplePose(rig, 'rest', 0);
    const restPivots = computePosedBonePivots(rig, restPose);

    const headBone = rig.bones.find((b) => b.name === 'Head')!;
    expect(restPivots.get('Head')).toEqual(headBone.pivot);

    const customPose = samplePose(rig, 'rest', 0, { Body: [0, 90, 0] });
    customPose.rootOffset = [0, 1.0, 0];
    const posedPivots = computePosedBonePivots(rig, customPose);

    const bodyBone = rig.bones.find((b) => b.name === 'Body')!;
    expect(posedPivots.get('Body')).toEqual([
      bodyBone.pivot[0],
      bodyBone.pivot[1] + 1.0,
      bodyBone.pivot[2],
    ]);
    // Head pivot rotated 90 deg around Y relative to Body.pivot
    const dx = headBone.pivot[0] - bodyBone.pivot[0];
    const dz = headBone.pivot[2] - bodyBone.pivot[2];
    const posedHead = posedPivots.get('Head')!;
    expect(posedHead[0]).toBeCloseTo(bodyBone.pivot[0] + dz, 4);
    expect(posedHead[1]).toBeCloseTo(headBone.pivot[1] + 1.0, 4);
    expect(posedHead[2]).toBeCloseTo(bodyBone.pivot[2] - dx, 4);
  });

  it('computeStudRepeat repeats 1x1 stud tile by size.x x size.z', () => {
    expect(computeStudRepeat([2.15, 1.4, 3.5])).toEqual([2.15, 3.5]);
  });
});

describe('web/anim-bar helpers', () => {
  it('exposes clip buttons matching ANIM_CLIPS and drives samplePose + applyPoseToParts with manual overrides', () => {
    expect(CLIP_BUTTONS.map((b) => b.id)).toEqual([...ANIM_CLIPS]);

    const rig = resolveRig(loadButterBunny());
    const state = createAnimState();
    expect(state.clip).toBe('rest');
    expect(state.playing).toBe(false);
    expect(state.speed).toBe(1);

    // Rest does not advance time even if playing flag is toggled
    state.playing = true;
    advanceAnimTime(state, 0.25);
    expect(state.timeSec).toBe(0);

    // Motion clip advances by deltaSec * speed
    state.clip = 'gallop';
    state.speed = 1.5;
    advanceAnimTime(state, 0.2);
    expect(state.timeSec).toBeCloseTo(0.3, 6);

    // Manual per-bone RX/RY/RZ overrides apply cleanly
    setBoneManualRotation(state, 'Head', 0, 25);
    setBoneManualRotation(state, 'Head', 1, -15);
    setBoneManualRotation(state, 'Head', 2, 10);
    const { pose, posedParts } = sampleAnimState(rig, state);
    const basePose = samplePose(rig, 'gallop', 0.3);
    expect(pose.bones.Head[0]).toBeCloseTo(basePose.bones.Head[0] + 25, 5);
    expect(pose.bones.Head[1]).toBeCloseTo(basePose.bones.Head[1] - 15, 5);
    expect(pose.bones.Head[2]).toBeCloseTo(basePose.bones.Head[2] + 10, 5);

    const directPosed = applyPoseToParts(rig, pose);
    expect(posedParts).toHaveLength(directPosed.length);

    resetBoneManualRotation(state, 'Head');
    expect(state.manualOverrides.Head).toBeUndefined();
  });
});

describe('web/panels and web/main helpers', () => {
  it('buildBoneTree groups all 104 resolved parts hierarchically under bones', () => {
    const spec = loadButterBunny();
    const resolved = resolveRig(spec);
    const lint = lintRig(spec, resolved);

    const tree = buildBoneTree(resolved);
    expect(tree).toHaveLength(1);
    expect(tree[0].bone.name).toBe('Body');
    expect(tree[0].children.map((c) => c.bone.name)).toEqual([
      'Head',
      'Tail',
      'LegFR',
      'LegFL',
      'LegBR',
      'LegBL',
    ]);

    const countParts = (node: (typeof tree)[number]): number =>
      node.parts.length + node.children.reduce((acc, child) => acc + countParts(child), 0);
    expect(countParts(tree[0])).toBe(104);

    const stats = computeRigStats(spec, resolved, lint);
    expect(stats.authoredParts).toBe(66);
    expect(stats.resolvedParts).toBe(104);
    expect(stats.boneCount).toBe(7);
    expect(stats.ok).toBe(true);
    expect(stats.studPercent).toBeGreaterThan(0);

    expect(buildExportUrls('butter bunny', true)).toEqual({
      rbxmx: '/api/project/butter%20bunny/export/rbxmx',
      luau: '/api/project/butter%20bunny/export/luau?standalone=1',
    });
    expect(buildExportUrls('butter_bunny', false)).toEqual({
      rbxmx: '/api/project/butter_bunny/export/rbxmx',
      luau: '/api/project/butter_bunny/export/luau',
    });
  });

  it('resolves WebSocket URL, query param project, and WS reload actions', () => {
    expect(parseProjectFromSearch('?project=butter_bunny&foo=1')).toBe('butter_bunny');
    expect(parseProjectFromSearch('')).toBeNull();

    expect(buildWsUrl({ protocol: 'http:', host: '127.0.0.1:5180' })).toBe('ws://127.0.0.1:5180');
    expect(buildWsUrl({ protocol: 'https:', host: 'example.com' })).toBe('wss://example.com');

    expect(decideWsAction({ type: 'project_updated', project: 'bunny' }, 'bunny')).toBe(
      'reload_project',
    );
    expect(decideWsAction({ type: 'project_updated', project: 'bunny' }, null)).toBe(
      'select_and_load',
    );
    expect(decideWsAction({ type: 'project_updated', project: 'other' }, 'bunny')).toBe(
      'refresh_list',
    );
    expect(decideWsAction({ type: 'project_updated', project: 'other' }, 'bunny', true)).toBe(
      'select_and_load',
    );

    const base = resolveRig(loadButterBunny());
    const modifiedSpec = loadButterBunny();
    modifiedSpec.parts.push({
      name: 'LiveGem',
      bone: 'Head',
      shape: 'Block',
      size: [0.1, 0.1, 0.1],
      pos: [0, 2.9, -0.5],
      rot: [0, 0, 0],
      color: 'BUTTER_L',
      studs: false,
      transparency: 0,
      mirror: false,
    });
    const next = resolveRig(modifiedSpec);
    expect(diffChangedParts(base, next)).toContain('LiveGem');
    expect(diffChangedParts(base, next, ['Head'])).toEqual(expect.arrayContaining(['LiveGem', 'Head']));
  });

  it('web/index.html contains all viewport HUD controls and http.ts serves static web assets', async () => {
    const html = readFileSync(path.join(REPO_ROOT, 'web', 'index.html'), 'utf8');
    expect(html).toContain('<meta name="color-scheme" content="light dark"');
    for (const preset of CAMERA_PRESETS) {
      expect(html).toContain(`data-cam-preset="${preset}"`);
    }
    expect(html).toContain('id="bones-toggle-btn"');
    expect(html).toContain('id="scale-ref-btn"');
    expect(html).toContain('id="follow-agent-btn"');
    expect(html).toContain('id="live-toast"');
    expect(html).toContain('id="anim-bar-host"');
    expect(html).toContain('id="panels-host"');

    const tmpRoot = mkdtempSync(path.join(os.tmpdir(), 'stud-rig-webdist-'));
    try {
      const store = new ProjectStore(path.join(tmpRoot, 'projects'));
      const webDist = path.join(tmpRoot, 'web');
      const { mkdirSync } = await import('node:fs');
      mkdirSync(path.join(webDist, 'assets'), { recursive: true });
      writeFileSync(path.join(webDist, 'index.html'), html, 'utf8');
      writeFileSync(path.join(webDist, 'assets', 'app.js'), 'console.log("ok");', 'utf8');
      writeFileSync(path.join(webDist, 'assets', 'app.css'), 'body{}', 'utf8');

      const srv = await startPreviewServer(store, 0, webDist);
      try {
        const indexRes = await fetch(`${srv.url}/`);
        expect(indexRes.status).toBe(200);
        expect(indexRes.headers.get('content-type')).toContain('text/html');
        expect(await indexRes.text()).toContain('id="viewport-host"');

        const jsRes = await fetch(`${srv.url}/assets/app.js`);
        expect(jsRes.status).toBe(200);
        expect(jsRes.headers.get('content-type')).toContain('javascript');

        const cssRes = await fetch(`${srv.url}/assets/app.css`);
        expect(cssRes.status).toBe(200);
        expect(cssRes.headers.get('content-type')).toContain('text/css');
      } finally {
        await srv.close();
      }
    } finally {
      rmSync(tmpRoot, { recursive: true, force: true });
    }
  });
});
