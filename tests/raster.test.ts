import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import sharp from 'sharp';
import { describe, expect, it } from 'vitest';
import { renderRig, type RenderView } from '../src/core/raster';
import { zRigSpec, type RigSpec } from '../src/core/schema';

const BUTTER_BUNNY_PATH = resolve(process.cwd(), 'examples/butter_bunny/rig.json');

function loadButterBunny(): RigSpec {
  const raw = readFileSync(BUTTER_BUNNY_PATH, 'utf-8');
  return zRigSpec.parse(JSON.parse(raw));
}

function countDistinctColorsAndSpread(
  data: Buffer,
  width: number,
  height: number,
  x0 = 0,
  y0 = 0,
  x1 = width,
  y1 = height,
): { distinct: number; minLuma: number; maxLuma: number } {
  const seen = new Set<number>();
  let minLuma = 255;
  let maxLuma = 0;

  for (let y = y0; y < y1; y++) {
    for (let x = x0; x < x1; x++) {
      const idx = (y * width + x) * 4;
      const r = data[idx];
      const g = data[idx + 1];
      const b = data[idx + 2];
      seen.add((r << 16) | (g << 8) | b);
      const luma = 0.299 * r + 0.587 * g + 0.114 * b;
      if (luma < minLuma) minLuma = luma;
      if (luma > maxLuma) maxLuma = luma;
    }
  }

  return { distinct: seen.size, minLuma, maxLuma };
}

function findColorCentroid(
  data: Buffer,
  width: number,
  height: number,
  predicate: (r: number, g: number, b: number) => boolean,
): { count: number; meanX: number; meanY: number } {
  let count = 0;
  let sumX = 0;
  let sumY = 0;

  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const idx = (y * width + x) * 4;
      const r = data[idx];
      const g = data[idx + 1];
      const b = data[idx + 2];
      if (predicate(r, g, b)) {
        count++;
        sumX += x;
        sumY += y;
      }
    }
  }

  return {
    count,
    meanX: count > 0 ? sumX / count : -1,
    meanY: count > 0 ? sumY / count : -1,
  };
}

describe('offscreen CPU snapshot renderer', () => {
  it('renders ButterBunny contact sheet (2x2) as a valid non-uniform PNG', async () => {
    const spec = loadButterBunny();
    const buf = await renderRig(spec, { view: 'sheet' });

    expect(Buffer.isBuffer(buf)).toBe(true);
    // PNG magic header
    expect(buf.subarray(0, 8)).toEqual(
      Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    );

    const { data, info } = await sharp(buf).raw().toBuffer({ resolveWithObject: true });
    const meta = await sharp(buf).metadata();
    expect(meta.format).toBe('png');
    expect(meta.width).toBe(512);
    expect(meta.height).toBe(512);
    expect(info.channels).toBe(4);

    // Every quadrant of the 2x2 sheet should have rendered non-uniform content
    const halfW = 256;
    const halfH = 256;
    for (const [qx, qy] of [
      [0, 0],
      [halfW, 0],
      [0, halfH],
      [halfW, halfH],
    ] as const) {
      const stats = countDistinctColorsAndSpread(
        data,
        info.width,
        info.height,
        qx + 8,
        qy + 20,
        qx + halfW - 8,
        qy + halfH - 8,
      );
      expect(stats.distinct).toBeGreaterThan(30);
      expect(stats.maxLuma - stats.minLuma).toBeGreaterThan(40);
    }
  });

  it('renders ButterBunny side gallop pose at t=0.25 and differs from rest', async () => {
    const spec = loadButterBunny();
    const gallopBuf = await renderRig(spec, {
      view: 'side',
      clip: 'gallop',
      t: 0.25,
      size: 320,
    });
    const restBuf = await renderRig(spec, {
      view: 'side',
      clip: 'rest',
      t: 0,
      size: 320,
    });

    const meta = await sharp(gallopBuf).metadata();
    expect(meta.format).toBe('png');
    expect(meta.width).toBe(320);
    expect(meta.height).toBe(320);

    const rawGallop = await sharp(gallopBuf).raw().toBuffer();
    const rawRest = await sharp(restBuf).raw().toBuffer();

    const stats = countDistinctColorsAndSpread(rawGallop, 320, 320);
    expect(stats.distinct).toBeGreaterThan(40);
    expect(stats.maxLuma - stats.minLuma).toBeGreaterThan(50);

    // Posed gallop frame should differ visually from rest pose
    let diffPixels = 0;
    for (let i = 0; i < rawGallop.length; i += 4) {
      const dr = Math.abs(rawGallop[i] - rawRest[i]);
      const dg = Math.abs(rawGallop[i + 1] - rawRest[i + 1]);
      const db = Math.abs(rawGallop[i + 2] - rawRest[i + 2]);
      if (dr + dg + db > 24) {
        diffPixels++;
      }
    }
    expect(diffPixels).toBeGreaterThan(200);
  });

  it('renders all 7 RenderView options cleanly', async () => {
    const spec = loadButterBunny();
    const views: RenderView[] = [
      'sheet',
      'front',
      'side',
      'back',
      'top',
      'threequarter_front',
      'threequarter_back',
    ];

    for (const view of views) {
      const buf = await renderRig(spec, { view, size: 160 });
      const meta = await sharp(buf).metadata();
      expect(meta.format).toBe('png');
      expect(meta.width).toBe(160);
      expect(meta.height).toBe(160);
    }
  });

  it('matches Roblox coordinate camera conventions (+X right on front image-left, -Z front on side image-right)', async () => {
    const spec = zRigSpec.parse({
      version: 1,
      meta: { name: 'AxisMarker', idea: 'axis check', preset: 'custom', targetHeight: 4, symmetric: false },
      palette: {
        RED: '#e53935',
        BLUE: '#1e88e5',
        GREY: '#9e9e9e',
      },
      bones: [{ name: 'Root', parent: null, pivot: [0, 1, 0] }],
      parts: [
        { name: 'Center', bone: 'Root', size: [1, 1, 1], pos: [0, 1, 0], color: 'GREY' },
        { name: 'RightMarker', bone: 'Root', size: [0.8, 0.8, 0.8], pos: [2.0, 1, 0], color: 'RED' },
        { name: 'FrontMarker', bone: 'Root', size: [0.8, 0.8, 0.8], pos: [0, 1, -2.0], color: 'BLUE' },
      ],
    });

    const isRed = (r: number, g: number, b: number) => r > 140 && g < 90 && b < 90;
    const isBlue = (r: number, _g: number, b: number) => b > 140 && r < 90;

    // Front view: camera at (0, cy, -dist) -> model's +X (red) appears on image-left (< width/2)
    const frontRaw = await sharp(await renderRig(spec, { view: 'front', size: 200 })).raw().toBuffer();
    const frontRed = findColorCentroid(frontRaw, 200, 200, isRed);
    expect(frontRed.count).toBeGreaterThan(20);
    expect(frontRed.meanX).toBeLessThan(95);

    // Back view: camera at (0, cy, +dist) -> model's +X (red) appears on image-right (> width/2)
    const backRaw = await sharp(await renderRig(spec, { view: 'back', size: 200 })).raw().toBuffer();
    const backRed = findColorCentroid(backRaw, 200, 200, isRed);
    expect(backRed.count).toBeGreaterThan(20);
    expect(backRed.meanX).toBeGreaterThan(105);

    // Side view: camera at (+dist, cy, 0) -> model's -Z front (blue) appears on image-right (> width/2)
    const sideRaw = await sharp(await renderRig(spec, { view: 'side', size: 200 })).raw().toBuffer();
    const sideBlue = findColorCentroid(sideRaw, 200, 200, isBlue);
    expect(sideBlue.count).toBeGreaterThan(20);
    expect(sideBlue.meanX).toBeGreaterThan(105);
  });

  it('renders Wedge parts, studs, Neon material, and translucent parts without error', async () => {
    const spec = zRigSpec.parse({
      version: 1,
      meta: { name: 'ShapeShowcase', idea: 'wedge and studs', preset: 'custom', targetHeight: 3, symmetric: false },
      palette: {
        GOLD: '#f5b041',
        CYAN: '#00e5ff',
        GLASS: '#80cbc4',
      },
      bones: [{ name: 'Root', parent: null, pivot: [0, 1, 0] }],
      parts: [
        { name: 'StudBlock', bone: 'Root', size: [2, 1, 2], pos: [0, 0.5, 0], color: 'GOLD', studs: true },
        { name: 'RampWedge', bone: 'Root', size: [1.5, 1, 1.5], pos: [0, 1.5, 0], shape: 'Wedge', color: 'CYAN', material: 'Neon' },
        { name: 'Canopy', bone: 'Root', size: [2.2, 0.4, 2.2], pos: [0, 2.3, 0], color: 'GLASS', transparency: 0.45 },
      ],
    });

    const buf = await renderRig(spec, { view: 'threequarter_front', size: 240 });
    const { data, info } = await sharp(buf).raw().toBuffer({ resolveWithObject: true });
    expect(info.width).toBe(240);
    expect(info.height).toBe(240);
    const stats = countDistinctColorsAndSpread(data, 240, 240);
    expect(stats.distinct).toBeGreaterThan(30);
  });
});
