import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import type { PosedPart, RigPose } from '../src/core/anim';
import { eulerYXZToMat3, mat3Mul, mat3MulVec, type Mat3, type Vec3 } from '../src/core/math';
import type { ResolvedBone, ResolvedPart, ResolvedRig, RigBounds } from '../src/core/resolve';
import { createEffectsController } from './effects';

export const CAMERA_PRESETS = ['3/4', 'front', 'side', 'back', 'top'] as const;
export type CameraPreset = (typeof CAMERA_PRESETS)[number];

const FOV_DEG = 42;
const IDENTITY_MAT3: Mat3 = [1, 0, 0, 0, 1, 0, 0, 0, 1];
const PRESET_DIRS: Record<CameraPreset, Vec3> = {
  '3/4': [0.7, 0.45, -0.75],
  front: [0, 0, -1],
  side: [1, 0, 0],
  back: [0, 0, 1],
  top: [0, 1, 0.002],
};

const _rotMat4 = new THREE.Matrix4();

function add3(a: Vec3, b: Vec3): Vec3 {
  return [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
}

function sub3(a: Vec3, b: Vec3): Vec3 {
  return [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
}

/**
 * Builds a flat-shaded Roblox `WedgePart` prism geometry centered at the origin:
 * vertical back face at `+Z`, horizontal bottom at `-Y`, sloped front-to-top ramp,
 * and triangular `-X` / `+X` side faces.
 */
export function buildWedgeGeometry(sx: number, sy: number, sz: number): THREE.BufferGeometry {
  const hx = sx * 0.5;
  const hy = sy * 0.5;
  const hz = sz * 0.5;

  const v0: Vec3 = [-hx, -hy, -hz];
  const v1: Vec3 = [hx, -hy, -hz];
  const v4: Vec3 = [-hx, -hy, hz];
  const v5: Vec3 = [hx, -hy, hz];
  const v6: Vec3 = [hx, hy, hz];
  const v7: Vec3 = [-hx, hy, hz];

  const slopeLen = Math.hypot(sz, sy) || 1;
  const nSlope: Vec3 = [0, sz / slopeLen, -sy / slopeLen];

  const positions: number[] = [];
  const normals: number[] = [];
  const uvs: number[] = [];

  const pushTri = (
    a: Vec3,
    b: Vec3,
    c: Vec3,
    n: Vec3,
    ua: [number, number],
    ub: [number, number],
    uc: [number, number],
  ): void => {
    positions.push(a[0], a[1], a[2], b[0], b[1], b[2], c[0], c[1], c[2]);
    normals.push(n[0], n[1], n[2], n[0], n[1], n[2], n[0], n[1], n[2]);
    uvs.push(ua[0], ua[1], ub[0], ub[1], uc[0], uc[1]);
  };

  // Bottom (-Y)
  pushTri(v4, v0, v1, [0, -1, 0], [0, 0], [0, 1], [1, 1]);
  pushTri(v4, v1, v5, [0, -1, 0], [0, 0], [1, 1], [1, 0]);
  // Back (+Z)
  pushTri(v4, v5, v6, [0, 0, 1], [0, 0], [1, 0], [1, 1]);
  pushTri(v4, v6, v7, [0, 0, 1], [0, 0], [1, 1], [0, 1]);
  // Slope (+Y, -Z)
  pushTri(v0, v7, v6, nSlope, [0, 0], [0, 1], [1, 1]);
  pushTri(v0, v6, v1, nSlope, [0, 0], [1, 1], [1, 0]);
  // Right (+X)
  pushTri(v1, v6, v5, [1, 0, 0], [0, 0], [1, 1], [1, 0]);
  // Left (-X)
  pushTri(v0, v4, v7, [-1, 0, 0], [1, 0], [0, 0], [0, 1]);

  const geom = new THREE.BufferGeometry();
  geom.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geom.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
  geom.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geom.computeBoundingBox();
  geom.computeBoundingSphere();
  return geom;
}

/**
 * Applies a Roblox world position + row-major 3x3 rotation matrix to a Three.js `Object3D`.
 */
export function robloxTransformToObject3D(
  pos: Vec3,
  rotMat: Mat3,
  target: THREE.Object3D,
): void {
  _rotMat4.set(
    rotMat[0],
    rotMat[1],
    rotMat[2],
    0,
    rotMat[3],
    rotMat[4],
    rotMat[5],
    0,
    rotMat[6],
    rotMat[7],
    rotMat[8],
    0,
    0,
    0,
    0,
    1,
  );
  target.position.set(pos[0], pos[1], pos[2]);
  target.quaternion.setFromRotationMatrix(_rotMat4);
}

/** Returns `[repeatX, repeatZ]` for repeating a 1x1 stud tile across a Block part's top face. */
export function computeStudRepeat(size: Vec3): [number, number] {
  return [size[0], size[2]];
}

/** Computes camera position and OrbitControls target for one of the 5 Roblox-oriented presets. */
export function computeCameraPose(
  preset: CameraPreset,
  bounds?: RigBounds,
): { position: Vec3; target: Vec3 } {
  const hasExtent =
    bounds !== undefined &&
    (bounds.size[0] > 0 || bounds.size[1] > 0 || bounds.size[2] > 0);
  const target: Vec3 = hasExtent
    ? [bounds.center[0], bounds.center[1], bounds.center[2]]
    : [0, 1.5, 0];

  const radius = hasExtent
    ? Math.max(1.1, Math.hypot(bounds.size[0], bounds.size[1], bounds.size[2]) * 0.5)
    : 2.5;
  const halfFovRad = (FOV_DEG * 0.5 * Math.PI) / 180;
  const dist = (radius / Math.tan(halfFovRad)) * 1.28;

  const rawDir = PRESET_DIRS[preset];
  const len = Math.hypot(rawDir[0], rawDir[1], rawDir[2]) || 1;
  const dir: Vec3 = [rawDir[0] / len, rawDir[1] / len, rawDir[2] / len];

  return {
    position: [
      target[0] + dir[0] * dist,
      target[1] + dir[1] * dist,
      target[2] + dir[2] * dist,
    ],
    target,
  };
}

/**
 * Computes posed world-space pivot coordinates for every bone using hierarchical FK
 * matching `applyPoseToParts` so bone pivot spheres stay locked to joints during playback.
 */
export function computePosedBonePivots(rig: ResolvedRig, pose: RigPose): Map<string, Vec3> {
  const boneMap = new Map<string, ResolvedBone>();
  for (const bone of rig.bones) {
    boneMap.set(bone.name, bone);
  }

  const tfCache = new Map<string, { rot: Mat3; trans: Vec3; pivot: Vec3 }>();

  const solveBone = (boneName: string, visiting = new Set<string>()): { rot: Mat3; trans: Vec3; pivot: Vec3 } => {
    const cached = tfCache.get(boneName);
    if (cached) return cached;

    const bone = boneMap.get(boneName);
    if (!bone || visiting.has(boneName)) {
      return { rot: IDENTITY_MAT3, trans: [0, 0, 0], pivot: [0, 0, 0] };
    }

    visiting.add(boneName);
    const localRot = eulerYXZToMat3(pose.bones[boneName] ?? [0, 0, 0]);
    let rot: Mat3;
    let posedPivot: Vec3;

    if (bone.parent === null) {
      rot = localRot;
      posedPivot = add3(bone.pivot, pose.rootOffset);
    } else {
      const parentTf = solveBone(bone.parent, visiting);
      rot = mat3Mul(parentTf.rot, localRot);
      posedPivot = add3(mat3MulVec(parentTf.rot, bone.pivot), parentTf.trans);
    }

    const trans = sub3(posedPivot, mat3MulVec(rot, bone.pivot));
    const entry = { rot, trans, pivot: posedPivot };
    tfCache.set(boneName, entry);
    return entry;
  };

  const out = new Map<string, Vec3>();
  for (const bone of rig.bones) {
    out.set(bone.name, solveBone(bone.name).pivot);
  }
  return out;
}

function createStudTileCanvas(tilePx = 128): HTMLCanvasElement {
  const canvas = document.createElement('canvas');
  canvas.width = tilePx;
  canvas.height = tilePx;
  const ctx = canvas.getContext('2d');
  if (!ctx) return canvas;

  // Base white surface so material.color tints cleanly without darkening faces
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, tilePx, tilePx);

  // Faint 1x1 stud cell border seam
  ctx.strokeStyle = 'rgba(0, 0, 0, 0.06)';
  ctx.lineWidth = 2;
  ctx.strokeRect(1, 1, tilePx - 2, tilePx - 2);

  const cx = tilePx * 0.5;
  const cy = tilePx * 0.5;
  const outerR = tilePx * 0.305;
  const innerR = tilePx * 0.24;

  // Outer bevel ring shadow (lower-right) and highlight (upper-left)
  const bevelGrad = ctx.createLinearGradient(
    cx - outerR,
    cy - outerR,
    cx + outerR,
    cy + outerR,
  );
  bevelGrad.addColorStop(0, '#f3f4f6');
  bevelGrad.addColorStop(0.5, '#d7dbe2');
  bevelGrad.addColorStop(1, '#bcc3ce');
  ctx.beginPath();
  ctx.arc(cx, cy, outerR, 0, Math.PI * 2);
  ctx.fillStyle = bevelGrad;
  ctx.fill();

  // Raised stud cap top
  const capGrad = ctx.createRadialGradient(
    cx - innerR * 0.28,
    cy - innerR * 0.28,
    innerR * 0.1,
    cx,
    cy,
    innerR,
  );
  capGrad.addColorStop(0, '#ffffff');
  capGrad.addColorStop(0.75, '#f8fafc');
  capGrad.addColorStop(1, '#e6ebf2');
  ctx.beginPath();
  ctx.arc(cx, cy, innerR, 0, Math.PI * 2);
  ctx.fillStyle = capGrad;
  ctx.fill();

  ctx.beginPath();
  ctx.arc(cx, cy, innerR, 0, Math.PI * 2);
  ctx.strokeStyle = 'rgba(0, 0, 0, 0.10)';
  ctx.lineWidth = 1.5;
  ctx.stroke();

  return canvas;
}

function createFrontIndicatorGroup(): {
  group: THREE.Group;
  dispose: () => void;
} {
  const group = new THREE.Group();
  const disposables: Array<{ dispose: () => void }> = [];

  // Crisp chevron arrow pointing toward -Z
  const arrowShape = new THREE.Shape();
  arrowShape.moveTo(0, -0.45);
  arrowShape.lineTo(0.28, 0.12);
  arrowShape.lineTo(0.1, 0.12);
  arrowShape.lineTo(0.1, 0.42);
  arrowShape.lineTo(-0.1, 0.42);
  arrowShape.lineTo(-0.1, 0.12);
  arrowShape.lineTo(-0.28, 0.12);
  arrowShape.closePath();

  const arrowGeom = new THREE.ShapeGeometry(arrowShape);
  arrowGeom.rotateX(-Math.PI / 2);
  const arrowMat = new THREE.MeshBasicMaterial({
    color: 0x0ea5e9,
    transparent: true,
    opacity: 0.9,
    side: THREE.DoubleSide,
  });
  const arrowMesh = new THREE.Mesh(arrowGeom, arrowMat);
  arrowMesh.position.set(0, 0.012, 0);
  group.add(arrowMesh);
  disposables.push(arrowGeom, arrowMat);

  // Crisp floor text badge "FRONT (-Z)"
  const labelCanvas = document.createElement('canvas');
  labelCanvas.width = 256;
  labelCanvas.height = 64;
  const ctx = labelCanvas.getContext('2d');
  if (ctx) {
    ctx.clearRect(0, 0, 256, 64);
    ctx.fillStyle = 'rgba(14, 165, 233, 0.16)';
    ctx.beginPath();
    ctx.roundRect(12, 10, 232, 44, 12);
    ctx.fill();
    ctx.strokeStyle = 'rgba(14, 165, 233, 0.65)';
    ctx.lineWidth = 2;
    ctx.stroke();
    ctx.fillStyle = '#0284c7';
    ctx.font = '700 24px ui-monospace, SFMono-Regular, Menlo, monospace';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('FRONT (-Z)', 128, 33);
  }
  const labelTex = new THREE.CanvasTexture(labelCanvas);
  labelTex.colorSpace = THREE.SRGBColorSpace;
  const labelGeom = new THREE.PlaneGeometry(1.35, 0.34);
  labelGeom.rotateX(-Math.PI / 2);
  const labelMat = new THREE.MeshBasicMaterial({
    map: labelTex,
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
  });
  const labelMesh = new THREE.Mesh(labelGeom, labelMat);
  labelMesh.position.set(0, 0.014, 0.66);
  group.add(labelMesh);
  disposables.push(labelTex, labelGeom, labelMat);

  return {
    group,
    dispose: () => {
      for (const d of disposables) d.dispose();
    },
  };
}

function createScaleRefGroup(): { group: THREE.Group; dispose: () => void } {
  const group = new THREE.Group();
  const disposables: Array<{ dispose: () => void }> = [];
  const mat = new THREE.MeshStandardMaterial({
    color: 0x64748b,
    roughness: 0.7,
    transparent: true,
    opacity: 0.34,
    depthWrite: false,
  });
  const edgeMat = new THREE.LineBasicMaterial({
    color: 0x94a3b8,
    transparent: true,
    opacity: 0.6,
  });
  disposables.push(mat, edgeMat);

  // Classic 5-stud R6 Roblox avatar silhouette (feet at Y=0, head top at Y=5.0)
  const blocks: Array<{ size: [number, number, number]; pos: [number, number, number] }> = [
    { size: [0.95, 2.0, 0.95], pos: [-0.5, 1.0, 0] }, // Left leg
    { size: [0.95, 2.0, 0.95], pos: [0.5, 1.0, 0] }, // Right leg
    { size: [2.0, 2.0, 1.0], pos: [0, 3.0, 0] }, // Torso
    { size: [0.95, 2.0, 0.95], pos: [-1.5, 3.0, 0] }, // Left arm
    { size: [0.95, 2.0, 0.95], pos: [1.5, 3.0, 0] }, // Right arm
    { size: [1.1, 1.0, 1.1], pos: [0, 4.5, 0] }, // Head (top = 5.0 studs)
  ];

  for (const b of blocks) {
    const geom = new THREE.BoxGeometry(b.size[0], b.size[1], b.size[2]);
    const mesh = new THREE.Mesh(geom, mat);
    mesh.position.set(b.pos[0], b.pos[1], b.pos[2]);
    const edges = new THREE.EdgesGeometry(geom);
    mesh.add(new THREE.LineSegments(edges, edgeMat));
    group.add(mesh);
    disposables.push(geom, edges);
  }

  group.visible = false;
  return {
    group,
    dispose: () => {
      for (const d of disposables) d.dispose();
    },
  };
}

function createGripMarkerGroup(): { group: THREE.Group; dispose: () => void } {
  const group = new THREE.Group();
  const ringGeom = new THREE.TorusGeometry(0.32, 0.03, 12, 28);
  ringGeom.rotateX(Math.PI / 2);
  const ringMat = new THREE.MeshBasicMaterial({
    color: 0xf59e0b,
    depthTest: false,
    transparent: true,
    opacity: 0.9,
  });
  const ring = new THREE.Mesh(ringGeom, ringMat);
  ring.renderOrder = 11;
  group.add(ring);

  const dotGeom = new THREE.SphereGeometry(0.06, 12, 10);
  const dotMat = new THREE.MeshBasicMaterial({ color: 0xfef08a, depthTest: false });
  const dot = new THREE.Mesh(dotGeom, dotMat);
  dot.renderOrder = 12;
  group.add(dot);

  group.visible = false;
  return {
    group,
    dispose: () => {
      ringGeom.dispose();
      ringMat.dispose();
      dotGeom.dispose();
      dotMat.dispose();
    },
  };
}

export interface ViewportCallbacks {
  onSelectPart?: (partName: string | null, boneName: string | null) => void;
}

export interface ViewportController {
  setRig: (rig: ResolvedRig | null, opts?: { preserveCamera?: boolean }) => void;
  applyPose: (posedParts: PosedPart[], pose: RigPose) => void;
  flashParts: (partNames: string[], durationMs?: number) => void;
  setCameraPreset: (preset: CameraPreset) => void;
  setShowBones: (show: boolean) => void;
  setShowScaleRef: (show: boolean) => void;
  setShowEffects: (show: boolean) => void;
  setEffectStyle: (style: string | undefined) => void;
  setSelectedPart: (partName: string | null) => void;
  setSelectedBone: (boneName: string | null) => void;
  resize: () => void;
  dispose: () => void;
}

/**
 * Mounts the interactive Three.js 3D viewport inside `hostEl`, rendering Roblox Block/Wedge
 * parts with procedural stud textures, Y=0 ground grid, -Z front indicator, OrbitControls,
 * camera presets, and toggleable bone pivot spheres.
 */
export function createViewport(
  hostEl: HTMLElement,
  callbacks: ViewportCallbacks = {},
): ViewportController {
  const renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.04;
  renderer.domElement.className = 'viewport-canvas';
  renderer.domElement.setAttribute('aria-label', '3D Rig Viewport');
  hostEl.appendChild(renderer.domElement);

  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(FOV_DEG, 1, 0.05, 500);
  const controls = new OrbitControls(camera, renderer.domElement);
  controls.enableDamping = true;
  controls.dampingFactor = 0.08;
  controls.minDistance = 0.6;
  controls.maxDistance = 120;

  // Lighting: hemisphere + key daylight + cool fill/rim
  const hemiLight = new THREE.HemisphereLight(0xffffff, 0x8b9db5, 1.05);
  scene.add(hemiLight);

  const keyLight = new THREE.DirectionalLight(0xfff9ee, 1.45);
  keyLight.position.set(5, 9, -6);
  scene.add(keyLight);

  const fillLight = new THREE.DirectionalLight(0xd8e8ff, 0.55);
  fillLight.position.set(-5, 4, 7);
  scene.add(fillLight);

  // Y = 0 grid, -Z front indicator, optional 5-stud Roblox scale ref, and weapon grip marker
  let gridHelper: THREE.GridHelper | null = null;
  const frontIndicator = createFrontIndicatorGroup();
  frontIndicator.group.position.set(0, 0, -2.4);
  scene.add(frontIndicator.group);

  const scaleRef = createScaleRefGroup();
  scaleRef.group.position.set(-3.2, 0, 0);
  scene.add(scaleRef.group);

  const gripMarker = createGripMarkerGroup();
  scene.add(gripMarker.group);

  const effectsCtrl = createEffectsController(scene);

  const colorSchemeMql = window.matchMedia('(prefers-color-scheme: dark)');
  const applyThemeColors = (isDark: boolean): void => {
    scene.background = new THREE.Color(isDark ? 0x1b222d : 0xe8eef6);
    if (gridHelper) {
      scene.remove(gridHelper);
      gridHelper.dispose();
    }
    gridHelper = new THREE.GridHelper(
      24,
      24,
      isDark ? 0x475569 : 0x64748b,
      isDark ? 0x2d3748 : 0xcbd5e1,
    );
    gridHelper.position.y = 0;
    scene.add(gridHelper);
  };
  applyThemeColors(colorSchemeMql.matches);
  const onColorSchemeChange = (e: MediaQueryListEvent): void => {
    applyThemeColors(e.matches);
  };
  colorSchemeMql.addEventListener('change', onColorSchemeChange);

  const studCanvas = createStudTileCanvas(128);
  const studTextureCache = new Map<string, THREE.CanvasTexture>();
  const getStudTexture = (size: Vec3): THREE.CanvasTexture => {
    const [rx, rz] = computeStudRepeat(size);
    const key = `${rx.toFixed(4)}x${rz.toFixed(4)}`;
    const existing = studTextureCache.get(key);
    if (existing) return existing;

    const tex = new THREE.CanvasTexture(studCanvas);
    tex.wrapS = THREE.RepeatWrapping;
    tex.wrapT = THREE.RepeatWrapping;
    tex.repeat.set(rx, rz);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.anisotropy = Math.min(4, renderer.capabilities.getMaxAnisotropy());
    studTextureCache.set(key, tex);
    return tex;
  };

  const rigGroup = new THREE.Group();
  scene.add(rigGroup);

  const bonesGroup = new THREE.Group();
  bonesGroup.visible = false;
  scene.add(bonesGroup);

  const partEntries = new Map<
    string,
    {
      part: ResolvedPart;
      mesh: THREE.Mesh;
      outline: THREE.LineSegments;
    }
  >();
  const meshToPart = new Map<THREE.Object3D, ResolvedPart>();
  const partDisposables: Array<{ dispose: () => void }> = [];

  const boneSpheres = new Map<
    string,
    {
      bone: ResolvedBone;
      mesh: THREE.Mesh;
      material: THREE.MeshBasicMaterial;
    }
  >();
  let boneLineSegs: THREE.LineSegments | null = null;
  const boneDisposables: Array<{ dispose: () => void }> = [];

  let activeRig: ResolvedRig | null = null;
  let selectedPartName: string | null = null;
  let selectedBoneName: string | null = null;

  const outlineMat = new THREE.LineBasicMaterial({ color: 0x0ea5e9 });
  const flashOutlineMat = new THREE.LineBasicMaterial({ color: 0xf59e0b });
  const sphereGeom = new THREE.SphereGeometry(0.085, 16, 12);
  const flashExpiries = new Map<string, number>();

  const buildMaterialForPart = (part: ResolvedPart): THREE.Material | THREE.Material[] => {
    const baseColor = new THREE.Color(part.colorHex);
    const isTransparent = part.transparency > 0;
    const opacity = Math.max(0, Math.min(1, 1 - part.transparency));
    const isNeon = part.material === 'Neon';

    const makeMat = (withStuds: boolean): THREE.MeshStandardMaterial => {
      const mat = new THREE.MeshStandardMaterial({
        color: baseColor,
        roughness: part.material === 'Plastic' ? 0.52 : isNeon ? 0.25 : 0.36,
        metalness: 0.02,
        transparent: isTransparent,
        opacity,
        depthWrite: !isTransparent,
        ...(isNeon
          ? {
              emissive: baseColor.clone(),
              emissiveIntensity: 0.72,
            }
          : {}),
        ...(withStuds ? { map: getStudTexture(part.size) } : {}),
      });
      partDisposables.push(mat);
      return mat;
    };

    if (part.shape === 'Block' && part.studs) {
      const sideMat = makeMat(false);
      const topMat = makeMat(true);
      // BoxGeometry material groups: [+X, -X, +Y (Top), -Y, +Z, -Z]
      return [sideMat, sideMat, topMat, sideMat, sideMat, sideMat];
    }

    return makeMat(false);
  };

  const clearRigMeshes = (): void => {
    rigGroup.clear();
    partEntries.clear();
    meshToPart.clear();
    while (partDisposables.length > 0) {
      partDisposables.pop()!.dispose();
    }

    bonesGroup.clear();
    boneSpheres.clear();
    boneLineSegs = null;
    while (boneDisposables.length > 0) {
      boneDisposables.pop()!.dispose();
    }
  };

  const refreshSelectionHighlight = (): void => {
    const now = performance.now();
    for (const [name, entry] of partEntries) {
      const isSelected = name === selectedPartName;
      const flashEnd = flashExpiries.get(name);
      const isFlashing = flashEnd !== undefined && flashEnd > now;
      entry.outline.material = isSelected ? outlineMat : flashOutlineMat;
      entry.outline.visible = isSelected || isFlashing;
    }
    for (const [name, entry] of boneSpheres) {
      const isSelected = name === selectedBoneName;
      entry.mesh.scale.setScalar(isSelected ? 1.45 : 1);
      entry.material.color.setHex(
        isSelected ? 0xec4899 : entry.bone.parent === null ? 0xf59e0b : 0x06b6d4,
      );
    }
  };

  const flashParts = (partNames: string[], durationMs = 1500): void => {
    if (partNames.length === 0) return;
    const until = performance.now() + durationMs;
    for (const name of partNames) {
      if (partEntries.has(name)) {
        flashExpiries.set(name, until);
      }
    }
    refreshSelectionHighlight();
  };

  const updateBoneConnectors = (pivots: Map<string, Vec3>): void => {
    if (!activeRig || !boneLineSegs) return;
    const posAttr = boneLineSegs.geometry.getAttribute('position') as THREE.BufferAttribute;
    let idx = 0;
    for (const bone of activeRig.bones) {
      if (bone.parent === null) continue;
      const pChild = pivots.get(bone.name) ?? bone.pivot;
      const pParent = pivots.get(bone.parent) ?? [0, 0, 0];
      posAttr.setXYZ(idx++, pParent[0], pParent[1], pParent[2]);
      posAttr.setXYZ(idx++, pChild[0], pChild[1], pChild[2]);
    }
    posAttr.needsUpdate = true;
    boneLineSegs.geometry.computeBoundingSphere();
  };

  const setCameraPreset = (preset: CameraPreset): void => {
    const pose = computeCameraPose(preset, activeRig?.bounds);
    camera.position.set(pose.position[0], pose.position[1], pose.position[2]);
    controls.target.set(pose.target[0], pose.target[1], pose.target[2]);
    controls.update();
  };

  const setRig = (rig: ResolvedRig | null, opts: { preserveCamera?: boolean } = {}): void => {
    clearRigMeshes();
    activeRig = rig;

    if (!rig) {
      frontIndicator.group.position.set(0, 0, -2.4);
      if (!opts.preserveCamera) {
        setCameraPreset('3/4');
      }
      return;
    }

    for (const part of rig.parts) {
      const geom =
        part.shape === 'Wedge'
          ? buildWedgeGeometry(part.size[0], part.size[1], part.size[2])
          : new THREE.BoxGeometry(part.size[0], part.size[1], part.size[2]);
      partDisposables.push(geom);

      const mat = buildMaterialForPart(part);
      const mesh = new THREE.Mesh(geom, mat);
      mesh.name = part.name;
      robloxTransformToObject3D(part.pos, part.rotMat, mesh);

      const edgeGeom = new THREE.EdgesGeometry(geom);
      partDisposables.push(edgeGeom);
      const outline = new THREE.LineSegments(edgeGeom, outlineMat);
      outline.scale.setScalar(1.015);
      outline.visible = false;
      mesh.add(outline);

      rigGroup.add(mesh);
      partEntries.set(part.name, { part, mesh, outline });
      meshToPart.set(mesh, part);
    }

    // Build bone pivot spheres and parent->child line connectors
    const linePositions: number[] = [];
    for (const bone of rig.bones) {
      const mat = new THREE.MeshBasicMaterial({
        color: bone.parent === null ? 0xf59e0b : 0x06b6d4,
        depthTest: false,
      });
      const sphere = new THREE.Mesh(sphereGeom, mat);
      sphere.position.set(bone.pivot[0], bone.pivot[1], bone.pivot[2]);
      sphere.renderOrder = 10;
      bonesGroup.add(sphere);
      boneSpheres.set(bone.name, { bone, mesh: sphere, material: mat });
      boneDisposables.push(mat);

      if (bone.parent !== null) {
        const parent = rig.bones.find((b) => b.name === bone.parent);
        const pp = parent?.pivot ?? [0, 0, 0];
        linePositions.push(pp[0], pp[1], pp[2], bone.pivot[0], bone.pivot[1], bone.pivot[2]);
      }
    }

    if (linePositions.length > 0) {
      const lineGeom = new THREE.BufferGeometry();
      lineGeom.setAttribute('position', new THREE.Float32BufferAttribute(linePositions, 3));
      const lineMat = new THREE.LineBasicMaterial({
        color: 0x38bdf8,
        depthTest: false,
        transparent: true,
        opacity: 0.75,
      });
      boneLineSegs = new THREE.LineSegments(lineGeom, lineMat);
      boneLineSegs.renderOrder = 9;
      bonesGroup.add(boneLineSegs);
      boneDisposables.push(lineGeom, lineMat);
    }

    const frontZ = Math.min(-1.8, rig.bounds.min[2] - 0.75);
    frontIndicator.group.position.set(0, 0, frontZ);
    const scaleX = Math.min(-2.8, rig.bounds.min[0] - 2.2);
    scaleRef.group.position.set(scaleX, 0, 0);
    gripMarker.group.visible = rig.meta.preset === 'weapon';

    const meshesByPart = new Map<string, THREE.Mesh>();
    for (const [name, entry] of partEntries) {
      meshesByPart.set(name, entry.mesh);
    }
    effectsCtrl.setRig(rig, meshesByPart);

    refreshSelectionHighlight();
    if (!opts.preserveCamera) {
      setCameraPreset('3/4');
    }
  };

  const applyPose = (posedParts: PosedPart[], pose: RigPose): void => {
    for (const posed of posedParts) {
      const entry = partEntries.get(posed.part.name);
      if (entry) {
        robloxTransformToObject3D(posed.pos, posed.rotMat, entry.mesh);
      }
    }

    if (activeRig) {
      const pivots = computePosedBonePivots(activeRig, pose);
      for (const [name, pivot] of pivots) {
        const sphere = boneSpheres.get(name);
        if (sphere) {
          sphere.mesh.position.set(pivot[0], pivot[1], pivot[2]);
        }
      }
      updateBoneConnectors(pivots);
    }
  };

  // Pointer click picking (ignores orbit drags)
  const raycaster = new THREE.Raycaster();
  const ndcPointer = new THREE.Vector2();
  let downX = 0;
  let downY = 0;

  const onPointerDown = (ev: PointerEvent): void => {
    downX = ev.clientX;
    downY = ev.clientY;
  };

  const onPointerUp = (ev: PointerEvent): void => {
    if (ev.button !== 0) return;
    if (Math.hypot(ev.clientX - downX, ev.clientY - downY) > 5) return;

    const rect = renderer.domElement.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;

    ndcPointer.x = ((ev.clientX - rect.left) / rect.width) * 2 - 1;
    ndcPointer.y = -((ev.clientY - rect.top) / rect.height) * 2 + 1;
    raycaster.setFromCamera(ndcPointer, camera);

    const meshes = Array.from(meshToPart.keys());
    const hits = raycaster.intersectObjects(meshes, false);
    const hitPart = hits.length > 0 ? meshToPart.get(hits[0].object) : undefined;
    if (hitPart) {
      selectedPartName = hitPart.name;
      selectedBoneName = hitPart.bone;
      refreshSelectionHighlight();
      callbacks.onSelectPart?.(hitPart.name, hitPart.bone);
    } else {
      selectedPartName = null;
      refreshSelectionHighlight();
      callbacks.onSelectPart?.(null, null);
    }
  };

  renderer.domElement.addEventListener('pointerdown', onPointerDown);
  renderer.domElement.addEventListener('pointerup', onPointerUp);

  const resize = (): void => {
    const w = Math.max(1, hostEl.clientWidth);
    const h = Math.max(1, hostEl.clientHeight);
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
    renderer.setSize(w, h, false);
  };

  const resizeObserver = new ResizeObserver(() => resize());
  resizeObserver.observe(hostEl);
  resize();
  setCameraPreset('3/4');

  let rafId = 0;
  let disposed = false;
  let lastFrameTime = performance.now();
  const startTime = lastFrameTime;
  const renderLoop = (): void => {
    if (disposed) return;
    const now = performance.now();
    const dt = (now - lastFrameTime) / 1000;
    lastFrameTime = now;
    if (flashExpiries.size > 0) {
      let expired = false;
      for (const [name, until] of flashExpiries) {
        if (until <= now) {
          flashExpiries.delete(name);
          expired = true;
        }
      }
      if (expired) {
        refreshSelectionHighlight();
      }
    }
    effectsCtrl.update(dt, (now - startTime) / 1000);
    controls.update();
    renderer.render(scene, camera);
    rafId = window.requestAnimationFrame(renderLoop);
  };
  rafId = window.requestAnimationFrame(renderLoop);

  return {
    setRig,
    applyPose,
    flashParts,
    setCameraPreset,
    setShowBones: (show: boolean) => {
      bonesGroup.visible = show;
    },
    setShowScaleRef: (show: boolean) => {
      scaleRef.group.visible = show;
    },
    setShowEffects: (show: boolean) => {
      effectsCtrl.setVisible(show);
    },
    setEffectStyle: (style: string | undefined) => {
      effectsCtrl.setEffectStyle(style);
    },
    setSelectedPart: (partName: string | null) => {
      selectedPartName = partName;
      if (partName) {
        const entry = partEntries.get(partName);
        if (entry) {
          selectedBoneName = entry.part.bone;
        }
      }
      refreshSelectionHighlight();
    },
    setSelectedBone: (boneName: string | null) => {
      selectedBoneName = boneName;
      refreshSelectionHighlight();
    },
    resize,
    dispose: () => {
      disposed = true;
      window.cancelAnimationFrame(rafId);
      resizeObserver.disconnect();
      colorSchemeMql.removeEventListener('change', onColorSchemeChange);
      renderer.domElement.removeEventListener('pointerdown', onPointerDown);
      renderer.domElement.removeEventListener('pointerup', onPointerUp);
      clearRigMeshes();
      for (const tex of studTextureCache.values()) {
        tex.dispose();
      }
      studTextureCache.clear();
      frontIndicator.dispose();
      scaleRef.dispose();
      gripMarker.dispose();
      effectsCtrl.dispose();
      if (gridHelper) gridHelper.dispose();
      outlineMat.dispose();
      flashOutlineMat.dispose();
      sphereGeom.dispose();
      controls.dispose();
      renderer.dispose();
      renderer.domElement.remove();
    },
  };
}
