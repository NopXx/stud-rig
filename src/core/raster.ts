import sharp from 'sharp';
import { applyPoseToParts, samplePose, type AnimClip, type PosedPart } from './anim';
import { mat3MulVec, type Vec3 } from './math';
import { resolveRig } from './resolve';
import type { RigSpec } from './schema';

/** Supported camera views for offscreen CPU rig snapshots. */
export type RenderView =
  | 'sheet'
  | 'front'
  | 'side'
  | 'back'
  | 'top'
  | 'threequarter_front'
  | 'threequarter_back';

type SingleView = Exclude<RenderView, 'sheet'>;

/** Options controlling `renderRig` camera, resolution, and animation pose. */
export interface RenderRigOptions {
  view?: RenderView;
  size?: number;
  clip?: AnimClip;
  t?: number;
}

interface Triangle {
  v0: Vec3;
  v1: Vec3;
  v2: Vec3;
  normal: Vec3;
  partIdx: number;
  faceId: number;
  r: number;
  g: number;
  b: number;
  unlit: boolean;
  transparency: number;
  studs: boolean;
  isTopFace: boolean;
  uv0: [number, number];
  uv1: [number, number];
  uv2: [number, number];
}

interface Camera {
  pos: Vec3;
  right: Vec3;
  up: Vec3;
  forward: Vec3;
}

const FOV_DEG = 38;
const TAN_HALF_FOV = Math.tan((FOV_DEG * 0.5 * Math.PI) / 180);
const FILL_MARGIN = 0.8;

const VIEW_OFFSETS: Record<SingleView, Vec3> = {
  front: [0, 0, -1],
  side: [1, 0, 0],
  back: [0, 0, 1],
  top: [0, 1, 0],
  threequarter_front: [0.7, 0.45, -0.75],
  threequarter_back: [-0.7, 0.45, 0.75],
};

const SHEET_LAYOUT: ReadonlyArray<{ view: SingleView; label: string; col: number; row: number }> = [
  { view: 'threequarter_front', label: '3/4 FRONT', col: 0, row: 0 },
  { view: 'front', label: 'FRONT', col: 1, row: 0 },
  { view: 'side', label: 'SIDE', col: 0, row: 1 },
  { view: 'back', label: 'BACK', col: 1, row: 1 },
];

// 3x5 bitmap glyphs for crisp contact sheet labels without external fonts
const GLYPHS_3X5: Record<string, readonly number[]> = {
  '3': [0b111, 0b001, 0b111, 0b001, 0b111],
  '4': [0b101, 0b101, 0b111, 0b001, 0b001],
  '/': [0b001, 0b001, 0b010, 0b100, 0b100],
  A: [0b010, 0b101, 0b111, 0b101, 0b101],
  B: [0b110, 0b101, 0b110, 0b101, 0b110],
  C: [0b111, 0b100, 0b100, 0b100, 0b111],
  D: [0b110, 0b101, 0b101, 0b101, 0b110],
  E: [0b111, 0b100, 0b110, 0b100, 0b111],
  F: [0b111, 0b100, 0b110, 0b100, 0b100],
  I: [0b111, 0b010, 0b010, 0b010, 0b111],
  K: [0b101, 0b101, 0b110, 0b101, 0b101],
  N: [0b101, 0b111, 0b111, 0b111, 0b101],
  O: [0b111, 0b101, 0b101, 0b101, 0b111],
  R: [0b110, 0b101, 0b110, 0b101, 0b101],
  S: [0b111, 0b100, 0b111, 0b001, 0b111],
  T: [0b111, 0b010, 0b010, 0b010, 0b010],
  ' ': [0b000, 0b000, 0b000, 0b000, 0b000],
};

function dot3(a: Vec3, b: Vec3): number {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

function cross3(a: Vec3, b: Vec3): Vec3 {
  return [
    a[1] * b[2] - a[2] * b[1],
    a[2] * b[0] - a[0] * b[2],
    a[0] * b[1] - a[1] * b[0],
  ];
}

function sub3(a: Vec3, b: Vec3): Vec3 {
  return [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
}

function add3(a: Vec3, b: Vec3): Vec3 {
  return [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
}

function len3(v: Vec3): number {
  return Math.hypot(v[0], v[1], v[2]);
}

function normalize3(v: Vec3): Vec3 {
  const l = len3(v);
  if (l < 1e-9) return [0, 0, 1];
  return [v[0] / l, v[1] / l, v[2] / l];
}

function clampByte(n: number): number {
  if (n <= 0) return 0;
  if (n >= 255) return 255;
  return n | 0;
}

function clamp01(n: number): number {
  if (n <= 0) return 0;
  if (n >= 1) return 1;
  return n;
}

function positiveMod1(n: number): number {
  const m = n % 1;
  return m < 0 ? m + 1 : m;
}

function parseHexRgb(hex: string): [number, number, number] {
  const clean = hex.startsWith('#') ? hex.slice(1) : hex;
  const val = parseInt(clean, 16);
  return [(val >> 16) & 0xff, (val >> 8) & 0xff, val & 0xff];
}

const KEY_LIGHT_DIR = normalize3([0.45, 0.72, -0.53]);
const FILL_LIGHT_DIR = normalize3([-0.4, 0.3, 0.7]);

function buildPartTriangles(
  posed: PosedPart,
  partIdx: number,
  opaqueOut: Triangle[],
  translucentOut: Triangle[],
): void {
  const { part, pos, rotMat } = posed;
  if (part.transparency >= 1) return;

  const [r, g, b] = parseHexRgb(part.colorHex);
  const hx = part.size[0] * 0.5;
  const hy = part.size[1] * 0.5;
  const hz = part.size[2] * 0.5;
  const unlit = part.material === 'Neon';
  const target = part.transparency > 0 ? translucentOut : opaqueOut;

  const toWorld = (local: Vec3): Vec3 => add3(pos, mat3MulVec(rotMat, local));
  const normToWorld = (nLocal: Vec3): Vec3 => normalize3(mat3MulVec(rotMat, nLocal));

  if (part.shape === 'Wedge') {
    const v0 = toWorld([-hx, -hy, -hz]);
    const v1 = toWorld([hx, -hy, -hz]);
    const v4 = toWorld([-hx, -hy, hz]);
    const v5 = toWorld([hx, -hy, hz]);
    const v6 = toWorld([hx, hy, hz]);
    const v7 = toWorld([-hx, hy, hz]);

    const nBottom = normToWorld([0, -1, 0]);
    const nBack = normToWorld([0, 0, 1]);
    const nSlope = normToWorld(normalize3([0, hz, -hy]));
    const nRight = normToWorld([1, 0, 0]);
    const nLeft = normToWorld([-1, 0, 0]);

    const pushWedgeTri = (
      a: Vec3,
      bV: Vec3,
      c: Vec3,
      normal: Vec3,
      faceId: number,
    ): void => {
      target.push({
        v0: a,
        v1: bV,
        v2: c,
        normal,
        partIdx,
        faceId,
        r,
        g,
        b,
        unlit,
        transparency: part.transparency,
        studs: false,
        isTopFace: false,
        uv0: [0, 0],
        uv1: [0, 0],
        uv2: [0, 0],
      });
    };

    // 8 triangles across 5 faces
    pushWedgeTri(v4, v0, v1, nBottom, 0);
    pushWedgeTri(v4, v1, v5, nBottom, 0);
    pushWedgeTri(v4, v5, v6, nBack, 1);
    pushWedgeTri(v4, v6, v7, nBack, 1);
    pushWedgeTri(v0, v7, v6, nSlope, 2);
    pushWedgeTri(v0, v6, v1, nSlope, 2);
    pushWedgeTri(v1, v6, v5, nRight, 3);
    pushWedgeTri(v0, v4, v7, nLeft, 4);
    return;
  }

  // Block: 8 corners, 12 triangles across 6 faces
  const corners: Vec3[] = [
    toWorld([-hx, -hy, -hz]), // 0: front-left-bottom
    toWorld([hx, -hy, -hz]), // 1: front-right-bottom
    toWorld([hx, hy, -hz]), // 2: front-right-top
    toWorld([-hx, hy, -hz]), // 3: front-left-top
    toWorld([-hx, -hy, hz]), // 4: back-left-bottom
    toWorld([hx, -hy, hz]), // 5: back-right-bottom
    toWorld([hx, hy, hz]), // 6: back-right-top
    toWorld([-hx, hy, hz]), // 7: back-left-top
  ];

  const faces: ReadonlyArray<{
    faceId: number;
    idx: readonly [number, number, number, number];
    normal: Vec3;
    isTop: boolean;
  }> = [
    { faceId: 0, idx: [0, 3, 2, 1], normal: [0, 0, -1], isTop: false }, // Front (-Z)
    { faceId: 1, idx: [4, 5, 6, 7], normal: [0, 0, 1], isTop: false }, // Back (+Z)
    { faceId: 2, idx: [1, 2, 6, 5], normal: [1, 0, 0], isTop: false }, // Right (+X)
    { faceId: 3, idx: [4, 7, 3, 0], normal: [-1, 0, 0], isTop: false }, // Left (-X)
    { faceId: 4, idx: [3, 7, 6, 2], normal: [0, 1, 0], isTop: true }, // Top (+Y)
    { faceId: 5, idx: [4, 0, 1, 5], normal: [0, -1, 0], isTop: false }, // Bottom (-Y)
  ];

  // Top face corners [3, 7, 6, 2] map to stud grid space [0..sizeX] x [0..sizeZ]
  const topUv: readonly [number, number][] = [
    [0, 0],
    [0, part.size[2]],
    [part.size[0], part.size[2]],
    [part.size[0], 0],
  ];

  for (const face of faces) {
    const [i0, i1, i2, i3] = face.idx;
    const worldN = normToWorld(face.normal);
    const uv0: [number, number] = face.isTop ? topUv[0] : [0, 0];
    const uv1: [number, number] = face.isTop ? topUv[1] : [0, 0];
    const uv2: [number, number] = face.isTop ? topUv[2] : [0, 0];
    const uv3: [number, number] = face.isTop ? topUv[3] : [0, 0];

    target.push({
      v0: corners[i0],
      v1: corners[i1],
      v2: corners[i2],
      normal: worldN,
      partIdx,
      faceId: face.faceId,
      r,
      g,
      b,
      unlit,
      transparency: part.transparency,
      studs: part.studs,
      isTopFace: face.isTop,
      uv0,
      uv1,
      uv2,
    });
    target.push({
      v0: corners[i0],
      v1: corners[i2],
      v2: corners[i3],
      normal: worldN,
      partIdx,
      faceId: face.faceId,
      r,
      g,
      b,
      unlit,
      transparency: part.transparency,
      studs: part.studs,
      isTopFace: face.isTop,
      uv0,
      uv1: uv2,
      uv2: uv3,
    });
  }
}

function collectPosedCorners(posedParts: PosedPart[]): { corners: Vec3[]; cy: number } {
  if (posedParts.length === 0) {
    return { corners: [], cy: 2 };
  }

  let minY = Infinity;
  let maxY = -Infinity;
  const corners: Vec3[] = [];

  for (const posed of posedParts) {
    const hx = posed.part.size[0] * 0.5;
    const hy = posed.part.size[1] * 0.5;
    const hz = posed.part.size[2] * 0.5;

    for (const sx of [-1, 1]) {
      for (const sy of [-1, 1]) {
        for (const sz of [-1, 1]) {
          const c = add3(posed.pos, mat3MulVec(posed.rotMat, [sx * hx, sy * hy, sz * hz]));
          corners.push(c);
          if (c[1] < minY) minY = c[1];
          if (c[1] > maxY) maxY = c[1];
        }
      }
    }
  }

  return { corners, cy: (minY + maxY) * 0.5 };
}

function buildCameraBasis(view: SingleView): {
  offset: Vec3;
  dir: Vec3;
  forward: Vec3;
  right: Vec3;
  up: Vec3;
} {
  const offset = VIEW_OFFSETS[view];
  const dir = normalize3(offset);
  const forward: Vec3 = [-dir[0], -dir[1], -dir[2]];
  if (view === 'top') {
    const up: Vec3 = [0, 0, -1];
    const right = normalize3(cross3(forward, up));
    return { offset, dir, forward, right, up };
  }
  const right = normalize3(cross3(forward, [0, 1, 0]));
  const up = normalize3(cross3(right, forward));
  return { offset, dir, forward, right, up };
}

function computeRequiredDist(
  view: SingleView,
  corners: Vec3[],
  cy: number,
  fallbackHeight: number,
): number {
  const { offset, dir, right, up } = buildCameraBasis(view);
  const offsetLen = len3(offset);
  if (corners.length === 0) {
    return Math.max(4, fallbackHeight * 1.8) / offsetLen;
  }

  const target: Vec3 = [0, cy, 0];
  let maxCamDist = 1.5;

  for (const c of corners) {
    const rel = sub3(c, target);
    const xc = Math.abs(dot3(rel, right));
    const yc = Math.abs(dot3(rel, up));
    const zd = dot3(rel, dir);
    const needed = Math.max(
      zd + 0.5,
      zd + Math.max(xc, yc) / (FILL_MARGIN * TAN_HALF_FOV),
    );
    if (needed > maxCamDist) {
      maxCamDist = needed;
    }
  }

  return maxCamDist / offsetLen;
}

function createCamera(view: SingleView, cy: number, dist: number): Camera {
  const { offset, forward, right, up } = buildCameraBasis(view);
  return {
    pos: [offset[0] * dist, cy + offset[1] * dist, offset[2] * dist],
    right,
    up,
    forward,
  };
}

function computeFaceLight(normal: Vec3, unlit: boolean): number {
  if (unlit) return 1.0;
  const hemi = 0.52 + 0.1 * normal[1];
  const key = 0.45 * Math.max(0, dot3(normal, KEY_LIGHT_DIR));
  const fill = 0.2 * Math.max(0, dot3(normal, FILL_LIGHT_DIR));
  return Math.min(1.04, hemi + key + fill);
}

function studHighlightFactor(u: number, v: number): number {
  const dx = positiveMod1(u) - 0.5;
  const dz = positiveMod1(v) - 0.5;
  const r = Math.hypot(dx, dz);
  if (r > 0.31) return 1.0;
  if (r >= 0.23) {
    // Subtle bevel ring around each stud: brighter on upper-left, darker on lower-right
    const bevel = (dx * 0.6 - dz * 0.8) / 0.31;
    return 0.92 + 0.08 * bevel;
  }
  return 1.05;
}

function paintSkyAndGround(
  colorBuf: Uint8Array,
  groundDepthBuf: Float32Array,
  width: number,
  height: number,
  cam: Camera,
  dist: number,
): void {
  const aspect = width / height;
  const maxGroundRadius = Math.max(6, dist * 1.4);

  for (let py = 0; py < height; py++) {
    const tSky = py / Math.max(1, height - 1);
    const skyR = 243 - tSky * 14;
    const skyG = 246 - tSky * 12;
    const skyB = 251 - tSky * 9;
    const ndcY = 1 - ((py + 0.5) / height) * 2;
    const upScale = ndcY * TAN_HALF_FOV;

    for (let px = 0; px < width; px++) {
      const idx = py * width + px;
      const cIdx = idx * 4;
      const ndcX = ((px + 0.5) / width) * 2 - 1;
      const rightScale = ndcX * TAN_HALF_FOV * aspect;

      const rx = cam.forward[0] + cam.right[0] * rightScale + cam.up[0] * upScale;
      const ry = cam.forward[1] + cam.right[1] * rightScale + cam.up[1] * upScale;
      const rz = cam.forward[2] + cam.right[2] * rightScale + cam.up[2] * upScale;
      const invLen = 1 / Math.hypot(rx, ry, rz);
      const dirX = rx * invLen;
      const dirY = ry * invLen;
      const dirZ = rz * invLen;

      let outR = skyR;
      let outG = skyG;
      let outB = skyB;

      if (dirY < -1e-4 && cam.pos[1] > 0) {
        const tGround = -cam.pos[1] / dirY;
        const gx = cam.pos[0] + tGround * dirX;
        const gz = cam.pos[2] + tGround * dirZ;
        const radius = Math.hypot(gx, gz);

        if (radius < maxGroundRadius) {
          groundDepthBuf[idx] = tGround;
          const radialFade = clamp01(1 - Math.pow(radius / maxGroundRadius, 2));
          const horizonFade = Math.min(1, Math.abs(dirY) * 18);
          const fade = radialFade * horizonFade;

          let gR = 221;
          let gG = 228;
          let gB = 238;

          const footprint =
            (2 * TAN_HALF_FOV * tGround) / (height * Math.max(0.15, Math.abs(dirY)));
          if (footprint < 0.45) {
            const lw = Math.max(0.025, footprint * 0.7);
            const dx = Math.abs(gx - Math.round(gx));
            const dz = Math.abs(gz - Math.round(gz));
            const gridHit = Math.max(clamp01(1 - dx / lw), clamp01(1 - dz / lw));
            const axisHit = Math.max(
              clamp01(1 - Math.abs(gx) / (lw * 1.25)),
              clamp01(1 - Math.abs(gz) / (lw * 1.25)),
            );
            const antiAlias = clamp01(1 - (footprint - 0.18) / 0.27);
            const gridMix = gridHit * 0.42 * antiAlias;
            const axisMix = axisHit * 0.65 * antiAlias;

            gR = gR * (1 - gridMix) + 178 * gridMix;
            gG = gG * (1 - gridMix) + 190 * gridMix;
            gB = gB * (1 - gridMix) + 206 * gridMix;

            gR = gR * (1 - axisMix) + 138 * axisMix;
            gG = gG * (1 - axisMix) + 153 * axisMix;
            gB = gB * (1 - axisMix) + 174 * axisMix;
          }

          outR = skyR * (1 - fade) + gR * fade;
          outG = skyG * (1 - fade) + gG * fade;
          outB = skyB * (1 - fade) + gB * fade;
        }
      }

      colorBuf[cIdx] = clampByte(outR);
      colorBuf[cIdx + 1] = clampByte(outG);
      colorBuf[cIdx + 2] = clampByte(outB);
      colorBuf[cIdx + 3] = 255;
    }
  }
}

interface ProjectedVertex {
  sx: number;
  sy: number;
  invZ: number;
}

function projectPoint(p: Vec3, cam: Camera, width: number, height: number): ProjectedVertex | null {
  const rel = sub3(p, cam.pos);
  const z = dot3(rel, cam.forward);
  if (z <= 0.05) return null;

  const x = dot3(rel, cam.right);
  const y = dot3(rel, cam.up);
  const aspect = width / height;
  const ndcX = x / (z * TAN_HALF_FOV * aspect);
  const ndcY = y / (z * TAN_HALF_FOV);

  return {
    sx: (ndcX + 1) * 0.5 * width,
    sy: (1 - ndcY) * 0.5 * height,
    invZ: 1 / z,
  };
}

function edgeFn(ax: number, ay: number, bx: number, by: number, px: number, py: number): number {
  return (bx - ax) * (py - ay) - (by - ay) * (px - ax);
}

function rasterizeTriangle(
  tri: Triangle,
  cam: Camera,
  width: number,
  height: number,
  colorBuf: Uint8Array,
  depthBuf: Float32Array,
  partFaceBuf: Int32Array,
  groundDepthBuf: Float32Array,
  isTranslucent: boolean,
): void {
  // World-space backface cull against camera position
  const viewVec = sub3(cam.pos, tri.v0);
  if (dot3(tri.normal, viewVec) <= 0) return;

  const p0 = projectPoint(tri.v0, cam, width, height);
  const p1 = projectPoint(tri.v1, cam, width, height);
  const p2 = projectPoint(tri.v2, cam, width, height);
  if (!p0 || !p1 || !p2) return;

  const area = edgeFn(p0.sx, p0.sy, p1.sx, p1.sy, p2.sx, p2.sy);
  if (Math.abs(area) < 1e-4) return;
  const invArea = 1 / area;

  const minX = Math.max(0, Math.floor(Math.min(p0.sx, p1.sx, p2.sx)));
  const maxX = Math.min(width - 1, Math.ceil(Math.max(p0.sx, p1.sx, p2.sx)));
  const minY = Math.max(0, Math.floor(Math.min(p0.sy, p1.sy, p2.sy)));
  const maxY = Math.min(height - 1, Math.ceil(Math.max(p0.sy, p1.sy, p2.sy)));
  if (minX > maxX || minY > maxY) return;

  const light = computeFaceLight(tri.normal, tri.unlit);
  const baseR = tri.r * light;
  const baseG = tri.g * light;
  const baseB = tri.b * light;
  const partFaceCode = (tri.partIdx << 3) | tri.faceId;
  const alpha = 1 - tri.transparency;
  const hasStuds = tri.studs && tri.isTopFace;

  for (let py = minY; py <= maxY; py++) {
    const cy = py + 0.5;
    for (let px = minX; px <= maxX; px++) {
      const cx = px + 0.5;
      const w0 = edgeFn(p1.sx, p1.sy, p2.sx, p2.sy, cx, cy) * invArea;
      const w1 = edgeFn(p2.sx, p2.sy, p0.sx, p0.sy, cx, cy) * invArea;
      const w2 = edgeFn(p0.sx, p0.sy, p1.sx, p1.sy, cx, cy) * invArea;
      if (w0 < -1e-5 || w1 < -1e-5 || w2 < -1e-5) continue;

      const invZ = w0 * p0.invZ + w1 * p1.invZ + w2 * p2.invZ;
      if (invZ <= 0) continue;
      const depth = 1 / invZ;

      const idx = py * width + px;
      const maxVisibleDepth = isTranslucent
        ? Math.min(depthBuf[idx], groundDepthBuf[idx])
        : depthBuf[idx];
      if (depth >= maxVisibleDepth) continue;

      let shadeR = baseR;
      let shadeG = baseG;
      let shadeB = baseB;

      if (hasStuds) {
        const u =
          (w0 * tri.uv0[0] * p0.invZ + w1 * tri.uv1[0] * p1.invZ + w2 * tri.uv2[0] * p2.invZ) *
          depth;
        const v =
          (w0 * tri.uv0[1] * p0.invZ + w1 * tri.uv1[1] * p1.invZ + w2 * tri.uv2[1] * p2.invZ) *
          depth;
        const studFactor = studHighlightFactor(u, v);
        shadeR *= studFactor;
        shadeG *= studFactor;
        shadeB *= studFactor;
      }

      const cIdx = idx * 4;
      if (isTranslucent) {
        colorBuf[cIdx] = clampByte(colorBuf[cIdx] * (1 - alpha) + shadeR * alpha);
        colorBuf[cIdx + 1] = clampByte(colorBuf[cIdx + 1] * (1 - alpha) + shadeG * alpha);
        colorBuf[cIdx + 2] = clampByte(colorBuf[cIdx + 2] * (1 - alpha) + shadeB * alpha);
      } else {
        depthBuf[idx] = depth;
        partFaceBuf[idx] = partFaceCode;
        colorBuf[cIdx] = clampByte(shadeR);
        colorBuf[cIdx + 1] = clampByte(shadeG);
        colorBuf[cIdx + 2] = clampByte(shadeB);
      }
    }
  }
}

function applyOutlinePass(
  colorBuf: Uint8Array,
  depthBuf: Float32Array,
  partFaceBuf: Int32Array,
  width: number,
  height: number,
): void {
  const inkR = 30;
  const inkG = 36;
  const inkB = 48;

  for (let py = 0; py < height; py++) {
    for (let px = 0; px < width; px++) {
      const idx = py * width + px;
      const code = partFaceBuf[idx];
      if (code === -1) continue;

      const partIdx = code >> 3;
      const depth = depthBuf[idx];
      let strength = 0;

      // 4-neighbor check for outer silhouette and foreground occlusion edges
      const neighbors: readonly [number, number, boolean][] = [
        [px - 1, py, false],
        [px + 1, py, true],
        [px, py - 1, false],
        [px, py + 1, true],
      ];

      for (const [nx, ny, isForwardNeighbor] of neighbors) {
        if (nx < 0 || nx >= width || ny < 0 || ny >= height) {
          strength = Math.max(strength, 0.36);
          continue;
        }
        const nIdx = ny * width + nx;
        const nCode = partFaceBuf[nIdx];
        if (nCode === -1) {
          strength = Math.max(strength, 0.36);
          continue;
        }

        const nPartIdx = nCode >> 3;
        const nDepth = depthBuf[nIdx];
        if (nPartIdx !== partIdx) {
          if (nDepth - depth > 0.08) {
            strength = Math.max(strength, 0.26);
          } else if (isForwardNeighbor && Math.abs(nDepth - depth) <= 0.08) {
            strength = Math.max(strength, 0.18);
          }
        } else if (isForwardNeighbor && nCode !== code) {
          strength = Math.max(strength, 0.15);
        }
      }

      if (strength > 0) {
        const cIdx = idx * 4;
        const inv = 1 - strength;
        colorBuf[cIdx] = clampByte(colorBuf[cIdx] * inv + inkR * strength);
        colorBuf[cIdx + 1] = clampByte(colorBuf[cIdx + 1] * inv + inkG * strength);
        colorBuf[cIdx + 2] = clampByte(colorBuf[cIdx + 2] * inv + inkB * strength);
      }
    }
  }
}

function drawBitmapLabel(
  colorBuf: Uint8Array,
  width: number,
  height: number,
  label: string,
  originX: number,
  originY: number,
): void {
  let cursorX = originX;
  for (const ch of label) {
    const glyph = GLYPHS_3X5[ch];
    if (!glyph) {
      cursorX += 4;
      continue;
    }
    for (let row = 0; row < 5; row++) {
      const py = originY + row;
      if (py < 0 || py >= height) continue;
      const bits = glyph[row];
      for (let col = 0; col < 3; col++) {
        const px = cursorX + col;
        if (px < 0 || px >= width) continue;
        if ((bits & (1 << (2 - col))) !== 0) {
          const cIdx = (py * width + px) * 4;
          colorBuf[cIdx] = 51;
          colorBuf[cIdx + 1] = 65;
          colorBuf[cIdx + 2] = 85;
          colorBuf[cIdx + 3] = 255;
        }
      }
    }
    cursorX += 4;
  }
}

function renderSingleBuffer(
  opaqueTris: Triangle[],
  translucentTris: Triangle[],
  view: SingleView,
  cy: number,
  dist: number,
  width: number,
  height: number,
  label?: string,
): Buffer {
  const pixelCount = width * height;
  const colorBuf = new Uint8Array(pixelCount * 4);
  const depthBuf = new Float32Array(pixelCount);
  const groundDepthBuf = new Float32Array(pixelCount);
  const partFaceBuf = new Int32Array(pixelCount);

  depthBuf.fill(Infinity);
  groundDepthBuf.fill(Infinity);
  partFaceBuf.fill(-1);

  const cam = createCamera(view, cy, dist);
  paintSkyAndGround(colorBuf, groundDepthBuf, width, height, cam, dist);

  for (const tri of opaqueTris) {
    rasterizeTriangle(
      tri,
      cam,
      width,
      height,
      colorBuf,
      depthBuf,
      partFaceBuf,
      groundDepthBuf,
      false,
    );
  }

  applyOutlinePass(colorBuf, depthBuf, partFaceBuf, width, height);

  if (translucentTris.length > 0) {
    const sorted = translucentTris
      .map((tri) => {
        const cx = (tri.v0[0] + tri.v1[0] + tri.v2[0]) / 3;
        const cyTri = (tri.v0[1] + tri.v1[1] + tri.v2[1]) / 3;
        const cz = (tri.v0[2] + tri.v1[2] + tri.v2[2]) / 3;
        const depth = dot3(sub3([cx, cyTri, cz], cam.pos), cam.forward);
        return { tri, depth };
      })
      .sort((a, b) => b.depth - a.depth);

    for (const item of sorted) {
      rasterizeTriangle(
        item.tri,
        cam,
        width,
        height,
        colorBuf,
        depthBuf,
        partFaceBuf,
        groundDepthBuf,
        true,
      );
    }
  }

  if (label) {
    drawBitmapLabel(colorBuf, width, height, label, 8, 8);
  }

  return Buffer.from(colorBuf.buffer, colorBuf.byteOffset, colorBuf.byteLength);
}

/**
 * Renders a `RigSpec` offscreen via a CPU z-buffered triangle rasterizer and encodes
 * the result as a PNG `Buffer` (single camera view or 2x2 turnaround contact sheet).
 */
export async function renderRig(spec: RigSpec, opts?: RenderRigOptions): Promise<Buffer> {
  const view: RenderView = opts?.view ?? 'sheet';
  const size = Math.max(16, Math.round(opts?.size ?? 512));
  const clip: AnimClip = opts?.clip ?? 'rest';
  const t = opts?.t ?? 0;

  const resolved = resolveRig(spec);
  const pose = samplePose(resolved, clip, t);
  const posedParts = applyPoseToParts(resolved, pose);

  const opaqueTris: Triangle[] = [];
  const translucentTris: Triangle[] = [];
  for (let i = 0; i < posedParts.length; i++) {
    buildPartTriangles(posedParts[i], i, opaqueTris, translucentTris);
  }

  const { corners, cy } = collectPosedCorners(posedParts);

  if (view !== 'sheet') {
    const dist = computeRequiredDist(view, corners, cy, resolved.meta.targetHeight);
    const rgba = renderSingleBuffer(opaqueTris, translucentTris, view, cy, dist, size, size);
    return sharp(rgba, { raw: { width: size, height: size, channels: 4 } })
      .png()
      .toBuffer();
  }

  const sharedDist = Math.max(
    ...SHEET_LAYOUT.map((panel) =>
      computeRequiredDist(panel.view, corners, cy, resolved.meta.targetHeight),
    ),
  );

  const leftW = Math.floor(size / 2);
  const rightW = size - leftW;
  const topH = Math.floor(size / 2);
  const bottomH = size - topH;

  const composites: sharp.OverlayOptions[] = SHEET_LAYOUT.map((panel) => {
    const tileW = panel.col === 0 ? leftW : rightW;
    const tileH = panel.row === 0 ? topH : bottomH;
    const rawTile = renderSingleBuffer(
      opaqueTris,
      translucentTris,
      panel.view,
      cy,
      sharedDist,
      tileW,
      tileH,
      panel.label,
    );

    // Subtle 1px panel border on inner divider edges
    const borderX = panel.col === 0 ? tileW - 1 : 0;
    const borderY = panel.row === 0 ? tileH - 1 : 0;
    for (let y = 0; y < tileH; y++) {
      const idx = (y * tileW + borderX) * 4;
      rawTile[idx] = 203;
      rawTile[idx + 1] = 213;
      rawTile[idx + 2] = 225;
      rawTile[idx + 3] = 255;
    }
    for (let x = 0; x < tileW; x++) {
      const idx = (borderY * tileW + x) * 4;
      rawTile[idx] = 203;
      rawTile[idx + 1] = 213;
      rawTile[idx + 2] = 225;
      rawTile[idx + 3] = 255;
    }

    return {
      input: rawTile,
      raw: { width: tileW, height: tileH, channels: 4 },
      left: panel.col === 0 ? 0 : leftW,
      top: panel.row === 0 ? 0 : topH,
    };
  });

  return sharp({
    create: {
      width: size,
      height: size,
      channels: 4,
      background: { r: 226, g: 232, b: 240, alpha: 1 },
    },
  })
    .composite(composites)
    .png()
    .toBuffer();
}
