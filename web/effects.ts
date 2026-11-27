import * as THREE from 'three';
import { sampleRigEffects } from '../src/core/effects';
import type { ResolvedEffect, ResolvedRig } from '../src/core/resolve';
import type { ParticleShape } from '../src/core/schema';

interface LiveParticle {
  sprite: THREE.Sprite;
  mat: THREE.SpriteMaterial;
  vel: THREE.Vector3;
  age: number;
  maxAge: number;
  baseSize: number;
  colors: THREE.Color[];
  gravity: number;
  shape: ParticleShape;
}

interface EmitterRuntime {
  fx: Extract<ResolvedEffect, { type: 'ParticleEmitter' }>;
  targetMesh: THREE.Object3D | null;
  accum: number;
  particles: LiveParticle[];
  colors: THREE.Color[];
  tex: THREE.CanvasTexture;
}

interface TrailSample {
  a: THREE.Vector3;
  b: THREE.Vector3;
  age: number;
}

interface TrailRuntime {
  fx: Extract<ResolvedEffect, { type: 'Trail' }>;
  targetMesh: THREE.Object3D | null;
  samples: TrailSample[];
  geom: THREE.BufferGeometry;
  mat: THREE.MeshBasicMaterial;
  mesh: THREE.Mesh;
  colors: THREE.Color[];
  maxSegments: number;
}

interface HighlightRuntime {
  fx: Extract<ResolvedEffect, { type: 'Highlight' }>;
  shellMats: THREE.MeshBasicMaterial[];
  edgeMats: THREE.LineBasicMaterial[];
}

interface GroundAuraRuntime {
  fx: Extract<ResolvedEffect, { type: 'GroundAura' }>;
  group: THREE.Group;
  outerMat: THREE.MeshBasicMaterial;
  innerMat: THREE.MeshBasicMaterial;
  colors: THREE.Color[];
}

interface OrbitRingRuntime {
  fx: Extract<ResolvedEffect, { type: 'OrbitRing' }>;
  targetMesh: THREE.Object3D | null;
  group: THREE.Group;
  ringMat: THREE.MeshBasicMaterial;
  nodeMats: THREE.MeshBasicMaterial[];
  nodes: THREE.Mesh[];
  colors: THREE.Color[];
}

function createParticleTexture(shape: ParticleShape): THREE.CanvasTexture {
  const size = 64;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (ctx) {
    const cx = size / 2;
    const cy = size / 2;
    ctx.clearRect(0, 0, size, size);

    if (shape === 'orb') {
      const grad = ctx.createRadialGradient(cx, cy, 2, cx, cy, cx - 2);
      grad.addColorStop(0, 'rgba(255,255,255,1)');
      grad.addColorStop(0.45, 'rgba(255,255,255,0.75)');
      grad.addColorStop(1, 'rgba(255,255,255,0)');
      ctx.fillStyle = grad;
      ctx.beginPath();
      ctx.arc(cx, cy, cx - 2, 0, Math.PI * 2);
      ctx.fill();
    } else if (shape === 'star' || shape === 'sparkle') {
      const outer = cx - 3;
      const inner = shape === 'star' ? cx * 0.22 : cx * 0.34;
      const grad = ctx.createRadialGradient(cx, cy, 1, cx, cy, outer);
      grad.addColorStop(0, 'rgba(255,255,255,1)');
      grad.addColorStop(0.65, 'rgba(255,255,255,0.85)');
      grad.addColorStop(1, 'rgba(255,255,255,0)');
      ctx.fillStyle = grad;
      ctx.beginPath();
      for (let i = 0; i < 8; i++) {
        const r = i % 2 === 0 ? outer : inner;
        const ang = (i * Math.PI) / 4 - Math.PI / 2;
        const x = cx + Math.cos(ang) * r;
        const y = cy + Math.sin(ang) * r;
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      ctx.closePath();
      ctx.fill();
    } else if (shape === 'flame') {
      const grad = ctx.createRadialGradient(cx, cy + 8, 3, cx, cy, cx - 4);
      grad.addColorStop(0, 'rgba(255,255,255,1)');
      grad.addColorStop(0.55, 'rgba(255,255,255,0.85)');
      grad.addColorStop(1, 'rgba(255,255,255,0)');
      ctx.fillStyle = grad;
      ctx.beginPath();
      ctx.moveTo(cx, 5);
      ctx.bezierCurveTo(cx + 22, cy - 2, cx + 20, size - 8, cx, size - 6);
      ctx.bezierCurveTo(cx - 20, size - 8, cx - 22, cy - 2, cx, 5);
      ctx.closePath();
      ctx.fill();
    } else if (shape === 'smoke') {
      const grad = ctx.createRadialGradient(cx, cy, 4, cx, cy, cx - 4);
      grad.addColorStop(0, 'rgba(255,255,255,0.55)');
      grad.addColorStop(0.55, 'rgba(255,255,255,0.28)');
      grad.addColorStop(1, 'rgba(255,255,255,0)');
      ctx.fillStyle = grad;
      ctx.beginPath();
      ctx.arc(cx, cy, cx - 4, 0, Math.PI * 2);
      ctx.fill();
    } else if (shape === 'ring') {
      ctx.strokeStyle = 'rgba(255,255,255,0.95)';
      ctx.lineWidth = 6;
      ctx.beginPath();
      ctx.arc(cx, cy, cx - 8, 0, Math.PI * 2);
      ctx.stroke();
    } else if (shape === 'lightning') {
      ctx.strokeStyle = 'rgba(255,255,255,1)';
      ctx.lineWidth = 5;
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      ctx.beginPath();
      ctx.moveTo(cx + 6, 4);
      ctx.lineTo(cx - 10, cy - 4);
      ctx.lineTo(cx + 8, cy + 2);
      ctx.lineTo(cx - 8, size - 4);
      ctx.stroke();
    } else {
      // Prism shard diamond
      ctx.fillStyle = 'rgba(255,255,255,0.95)';
      ctx.beginPath();
      ctx.moveTo(cx, 4);
      ctx.lineTo(cx + 14, cy);
      ctx.lineTo(cx, size - 4);
      ctx.lineTo(cx - 14, cy);
      ctx.closePath();
      ctx.fill();
    }
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function createGroundRuneTexture(): THREE.CanvasTexture {
  const size = 256;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (ctx) {
    const cx = size / 2;
    const cy = size / 2;
    ctx.clearRect(0, 0, size, size);

    // Outer dashed rune ring
    ctx.strokeStyle = 'rgba(255,255,255,0.9)';
    ctx.lineWidth = 5;
    ctx.setLineDash([18, 10]);
    ctx.beginPath();
    ctx.arc(cx, cy, 114, 0, Math.PI * 2);
    ctx.stroke();

    // Inner solid crisp ring
    ctx.setLineDash([]);
    ctx.lineWidth = 3;
    ctx.strokeStyle = 'rgba(255,255,255,0.75)';
    ctx.beginPath();
    ctx.arc(cx, cy, 94, 0, Math.PI * 2);
    ctx.stroke();

    // 8 radial star ticks
    ctx.lineWidth = 4;
    for (let i = 0; i < 8; i++) {
      const ang = (i * Math.PI) / 4;
      ctx.beginPath();
      ctx.moveTo(cx + Math.cos(ang) * 94, cy + Math.sin(ang) * 94);
      ctx.lineTo(cx + Math.cos(ang) * 114, cy + Math.sin(ang) * 114);
      ctx.stroke();
    }
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function sampleColorGradient(colors: THREE.Color[], t: number, out: THREE.Color): THREE.Color {
  if (colors.length === 0) return out.setHex(0xffffff);
  if (colors.length === 1) return out.copy(colors[0]);
  const clamped = Math.max(0, Math.min(1, t));
  const scaled = clamped * (colors.length - 1);
  const i0 = Math.floor(scaled);
  const i1 = Math.min(colors.length - 1, i0 + 1);
  const f = scaled - i0;
  return out.copy(colors[i0]).lerp(colors[i1], f);
}

export interface EffectsController {
  setRig: (rig: ResolvedRig | null, meshesByPart: Map<string, THREE.Mesh>) => void;
  setEffectStyle: (style: string | undefined) => void;
  setVisible: (visible: boolean) => void;
  update: (dt: number, elapsedSec: number) => void;
  dispose: () => void;
}

export function createEffectsController(scene: THREE.Scene): EffectsController {
  const rootGroup = new THREE.Group();
  rootGroup.name = 'StudRigEffects';
  scene.add(rootGroup);

  const emitters: EmitterRuntime[] = [];
  const trails: TrailRuntime[] = [];
  const highlights: HighlightRuntime[] = [];
  const groundAuras: GroundAuraRuntime[] = [];
  const orbitRings: OrbitRingRuntime[] = [];
  const lights: Array<{
    light: THREE.PointLight;
    target: THREE.Object3D | null;
    offset: THREE.Vector3;
    baseIntensity: number;
  }> = [];
  const attachedHighlightNodes: Array<{ parent: THREE.Object3D; child: THREE.Object3D }> = [];
  const disposables: Array<{ dispose: () => void }> = [];

  let currentRig: ResolvedRig | null = null;
  let currentMeshes = new Map<string, THREE.Mesh>();
  let currentEffectStyle: string | undefined = undefined;

  const tmpVecA = new THREE.Vector3();
  const tmpVecB = new THREE.Vector3();
  const tmpColor = new THREE.Color();

  const clear = (): void => {
    for (const item of attachedHighlightNodes) {
      item.parent.remove(item.child);
    }
    attachedHighlightNodes.length = 0;

    rootGroup.clear();
    emitters.length = 0;
    trails.length = 0;
    highlights.length = 0;
    groundAuras.length = 0;
    orbitRings.length = 0;
    lights.length = 0;

    while (disposables.length > 0) {
      disposables.pop()!.dispose();
    }
  };

  const rebuild = (): void => {
    clear();
    if (!currentRig) return;
    const activeEffects = sampleRigEffects(currentRig, currentEffectStyle);
    if (activeEffects.length === 0) return;

    const texByShape = new Map<ParticleShape, THREE.CanvasTexture>();
    const getTex = (shape: ParticleShape): THREE.CanvasTexture => {
      let t = texByShape.get(shape);
      if (!t) {
        t = createParticleTexture(shape);
        texByShape.set(shape, t);
        disposables.push(t);
      }
      return t;
    };
    let runeTex: THREE.CanvasTexture | null = null;
    const getRuneTex = (): THREE.CanvasTexture => {
      if (!runeTex) {
        runeTex = createGroundRuneTexture();
        disposables.push(runeTex);
      }
      return runeTex;
    };

    for (const fx of activeEffects) {
      if (fx.type === 'PointLight') {
        const light = new THREE.PointLight(
          new THREE.Color(fx.colorHex),
          fx.brightness * 2.2,
          fx.range * 1.6,
          1.4,
        );
        rootGroup.add(light);
        lights.push({
          light,
          target: currentMeshes.get(fx.part) ?? null,
          offset: new THREE.Vector3(fx.offset[0], fx.offset[1], fx.offset[2]),
          baseIntensity: fx.brightness * 2.2,
        });
      } else if (fx.type === 'ParticleEmitter') {
        const colors = fx.colorHexes.map((hex) => new THREE.Color(hex));
        emitters.push({
          fx,
          targetMesh: currentMeshes.get(fx.part) ?? null,
          accum: 0,
          particles: [],
          colors,
          tex: getTex(fx.shape),
        });
      } else if (fx.type === 'Trail') {
        const maxSegments = 28;
        const positions = new Float32Array((maxSegments + 1) * 2 * 3);
        const colorsArr = new Float32Array((maxSegments + 1) * 2 * 3);
        const indices: number[] = [];
        for (let i = 0; i < maxSegments; i++) {
          const v = i * 2;
          indices.push(v, v + 1, v + 2, v + 1, v + 3, v + 2);
        }
        const geom = new THREE.BufferGeometry();
        geom.setAttribute('position', new THREE.BufferAttribute(positions, 3));
        geom.setAttribute('color', new THREE.BufferAttribute(colorsArr, 3));
        geom.setIndex(indices);
        geom.setDrawRange(0, 0);

        const mat = new THREE.MeshBasicMaterial({
          vertexColors: true,
          transparent: true,
          opacity: 0.78,
          side: THREE.DoubleSide,
          blending: THREE.AdditiveBlending,
          depthWrite: false,
        });
        const mesh = new THREE.Mesh(geom, mat);
        mesh.frustumCulled = false;
        rootGroup.add(mesh);
        disposables.push(geom, mat);

        trails.push({
          fx,
          targetMesh: currentMeshes.get(fx.part) ?? null,
          samples: [],
          geom,
          mat,
          mesh,
          colors: fx.colorHexes.map((hex) => new THREE.Color(hex)),
          maxSegments,
        });
      } else if (fx.type === 'Highlight') {
        const shellMats: THREE.MeshBasicMaterial[] = [];
        const edgeMats: THREE.LineBasicMaterial[] = [];

        const shellMat = new THREE.MeshBasicMaterial({
          color: new THREE.Color(fx.fillColorHex),
          transparent: true,
          opacity: Math.max(0.06, (1 - fx.fillTransparency) * 0.6),
          side: THREE.BackSide,
          blending: THREE.AdditiveBlending,
          depthWrite: false,
        });
        const edgeMat = new THREE.LineBasicMaterial({
          color: new THREE.Color(fx.outlineColorHex),
          transparent: true,
          opacity: Math.max(0.15, (1 - fx.outlineTransparency) * 0.65),
          blending: THREE.AdditiveBlending,
        });
        shellMats.push(shellMat);
        edgeMats.push(edgeMat);
        disposables.push(shellMat, edgeMat);

        for (const [, partMesh] of currentMeshes) {
          const halo = new THREE.Mesh(partMesh.geometry, shellMat);
          halo.scale.setScalar(1.06);
          halo.visible = rootGroup.visible;
          partMesh.add(halo);
          attachedHighlightNodes.push({ parent: partMesh, child: halo });

          const edgeGeom = new THREE.EdgesGeometry(partMesh.geometry);
          disposables.push(edgeGeom);
          const rim = new THREE.LineSegments(edgeGeom, edgeMat);
          rim.scale.setScalar(1.03);
          rim.visible = rootGroup.visible;
          partMesh.add(rim);
          attachedHighlightNodes.push({ parent: partMesh, child: rim });
        }

        highlights.push({ fx, shellMats, edgeMats });
      } else if (fx.type === 'GroundAura') {
        const group = new THREE.Group();
        group.position.set(0, 0.025, 0);

        const colors = fx.colorHexes.map((hex) => new THREE.Color(hex));
        const planeGeom = new THREE.PlaneGeometry(fx.radius * 2, fx.radius * 2);
        planeGeom.rotateX(-Math.PI / 2);
        const outerMat = new THREE.MeshBasicMaterial({
          map: getRuneTex(),
          color: colors[0].clone(),
          transparent: true,
          opacity: 0.78,
          blending: THREE.AdditiveBlending,
          depthWrite: false,
          side: THREE.DoubleSide,
        });
        const outerMesh = new THREE.Mesh(planeGeom, outerMat);
        group.add(outerMesh);

        const innerGeom = new THREE.CircleGeometry(fx.radius * 0.85, 36);
        innerGeom.rotateX(-Math.PI / 2);
        const innerMat = new THREE.MeshBasicMaterial({
          color: (colors[1] ?? colors[0]).clone(),
          transparent: true,
          opacity: 0.16,
          blending: THREE.AdditiveBlending,
          depthWrite: false,
          side: THREE.DoubleSide,
        });
        const innerMesh = new THREE.Mesh(innerGeom, innerMat);
        innerMesh.position.y = -0.005;
        group.add(innerMesh);

        rootGroup.add(group);
        disposables.push(planeGeom, outerMat, innerGeom, innerMat);
        groundAuras.push({ fx, group, outerMat, innerMat, colors });
      } else if (fx.type === 'OrbitRing') {
        const group = new THREE.Group();
        group.rotation.z = (fx.tilt * Math.PI) / 180;
        const colors = fx.colorHexes.map((hex) => new THREE.Color(hex));

        const torusGeom = new THREE.TorusGeometry(fx.radius, 0.032, 10, 48);
        torusGeom.rotateX(Math.PI / 2);
        const ringMat = new THREE.MeshBasicMaterial({
          color: colors[0].clone(),
          transparent: true,
          opacity: 0.62,
          blending: THREE.AdditiveBlending,
          depthWrite: false,
        });
        const ringMesh = new THREE.Mesh(torusGeom, ringMat);
        group.add(ringMesh);
        disposables.push(torusGeom, ringMat);

        const nodeGeom =
          fx.shape === 'orb'
            ? new THREE.SphereGeometry(0.14, 12, 10)
            : fx.shape === 'ring'
              ? new THREE.TorusGeometry(0.18, 0.04, 8, 16)
              : new THREE.OctahedronGeometry(0.17, 0);
        disposables.push(nodeGeom);

        const nodes: THREE.Mesh[] = [];
        const nodeMats: THREE.MeshBasicMaterial[] = [];
        for (let i = 0; i < fx.count; i++) {
          const frac = fx.count <= 1 ? 0 : i / fx.count;
          const col = sampleColorGradient(colors, frac, new THREE.Color());
          const mat = new THREE.MeshBasicMaterial({
            color: col,
            transparent: true,
            opacity: 0.92,
            blending: THREE.AdditiveBlending,
            depthWrite: false,
          });
          const node = new THREE.Mesh(nodeGeom, mat);
          const ang = (i * Math.PI * 2) / fx.count;
          node.position.set(Math.cos(ang) * fx.radius, 0, Math.sin(ang) * fx.radius);
          group.add(node);
          nodes.push(node);
          nodeMats.push(mat);
          disposables.push(mat);
        }

        rootGroup.add(group);
        orbitRings.push({
          fx,
          targetMesh: currentMeshes.get(fx.part) ?? null,
          group,
          ringMat,
          nodeMats,
          nodes,
          colors,
        });
      }
    }
  };

  const setRig = (rig: ResolvedRig | null, meshesByPart: Map<string, THREE.Mesh>): void => {
    currentRig = rig;
    currentMeshes = meshesByPart;
    rebuild();
  };

  const setEffectStyle = (style: string | undefined): void => {
    currentEffectStyle = style || undefined;
    rebuild();
  };

  const setVisible = (visible: boolean): void => {
    rootGroup.visible = visible;
    for (const item of attachedHighlightNodes) {
      item.child.visible = visible;
    }
  };

  const update = (dt: number, elapsedSec: number): void => {
    if (!rootGroup.visible) return;
    const clampedDt = Math.min(0.05, Math.max(0.001, dt));

    // 1. PointLights
    for (const item of lights) {
      if (item.target) {
        tmpVecA.copy(item.offset);
        item.target.localToWorld(tmpVecA);
        item.light.position.copy(tmpVecA);
      }
      item.light.intensity = item.baseIntensity * (0.9 + 0.15 * Math.sin(elapsedSec * 3.6));
    }

    // 2. Highlight rainbow cycle
    for (const hl of highlights) {
      if (hl.fx.rainbow) {
        const hue = (elapsedSec * 0.28) % 1;
        for (const m of hl.edgeMats) m.color.setHSL(hue, 0.95, 0.65);
        for (const m of hl.shellMats) m.color.setHSL((hue + 0.18) % 1, 0.9, 0.6);
      }
    }

    // 3. GroundAuras
    for (const aura of groundAuras) {
      aura.group.rotation.y = elapsedSec * aura.fx.speed;
      const pulse = 0.96 + 0.06 * Math.sin(elapsedSec * 3.2);
      aura.group.scale.set(pulse, 1, pulse);
      if (aura.fx.rainbow) {
        const hue = (elapsedSec * 0.25) % 1;
        aura.outerMat.color.setHSL(hue, 0.95, 0.65);
        aura.innerMat.color.setHSL((hue + 0.2) % 1, 0.9, 0.58);
      }
    }

    // 4. OrbitRings
    for (const orb of orbitRings) {
      if (orb.targetMesh) {
        tmpVecA.set(0, 0.25, 0);
        orb.targetMesh.localToWorld(tmpVecA);
        orb.group.position.copy(tmpVecA);
      }
      const baseAngle = elapsedSec * orb.fx.speed;
      for (let i = 0; i < orb.nodes.length; i++) {
        const ang = baseAngle + (i * Math.PI * 2) / orb.nodes.length;
        const bob = Math.sin(elapsedSec * 3 + i) * 0.16;
        orb.nodes[i].position.set(
          Math.cos(ang) * orb.fx.radius,
          bob,
          Math.sin(ang) * orb.fx.radius,
        );
        orb.nodes[i].rotation.y = ang * 1.5;
        orb.nodes[i].rotation.x = elapsedSec * 1.4;
        if (orb.fx.rainbow) {
          orb.nodeMats[i].color.setHSL(((elapsedSec * 0.25 + i / orb.nodes.length) % 1), 0.95, 0.65);
        }
      }
      if (orb.fx.rainbow) {
        orb.ringMat.color.setHSL((elapsedSec * 0.25) % 1, 0.9, 0.62);
      }
    }

    // 5. ParticleEmitters
    for (const em of emitters) {
      em.accum += clampedDt * em.fx.rate;
      const toSpawn = Math.min(4, Math.floor(em.accum));
      em.accum -= toSpawn;

      for (let s = 0; s < toSpawn; s++) {
        if (em.particles.length >= 90) break;
        const origin = tmpVecA.set(em.fx.offset[0], em.fx.offset[1], em.fx.offset[2]);
        if (em.targetMesh) {
          em.targetMesh.localToWorld(origin);
        }
        origin.x += (Math.random() - 0.5) * 1.1;
        origin.y += (Math.random() - 0.5) * 0.8;
        origin.z += (Math.random() - 0.5) * 1.3;

        const isSmoke = em.fx.shape === 'smoke';
        const mat = new THREE.SpriteMaterial({
          map: em.tex,
          color: em.colors[Math.floor(Math.random() * em.colors.length)].clone(),
          transparent: true,
          opacity: isSmoke ? 0.45 : 0.95,
          blending: isSmoke ? THREE.NormalBlending : THREE.AdditiveBlending,
          depthWrite: false,
        });
        const sprite = new THREE.Sprite(mat);
        sprite.position.copy(origin);
        const baseSize = em.fx.size * (0.75 + Math.random() * 0.55);
        sprite.scale.setScalar(baseSize);
        rootGroup.add(sprite);

        const spreadRad = (em.fx.spread * Math.PI) / 180;
        const theta = Math.random() * Math.PI * 2;
        const phi = Math.random() * spreadRad;
        const spd = em.fx.speed * (0.7 + Math.random() * 0.6);
        const vel = new THREE.Vector3(
          Math.sin(phi) * Math.cos(theta) * spd,
          Math.cos(phi) * spd,
          Math.sin(phi) * Math.sin(theta) * spd,
        );

        em.particles.push({
          sprite,
          mat,
          vel,
          age: 0,
          maxAge: em.fx.lifetime * (0.75 + Math.random() * 0.5),
          baseSize,
          colors: em.colors,
          gravity: em.fx.gravity,
          shape: em.fx.shape,
        });
      }

      for (let i = em.particles.length - 1; i >= 0; i--) {
        const p = em.particles[i];
        p.age += clampedDt;
        if (p.age >= p.maxAge) {
          rootGroup.remove(p.sprite);
          p.mat.dispose();
          em.particles.splice(i, 1);
          continue;
        }
        const frac = p.age / p.maxAge;
        p.vel.y += p.gravity * clampedDt;
        p.sprite.position.addScaledVector(p.vel, clampedDt);
        const scale =
          p.shape === 'ring' || p.shape === 'smoke'
            ? p.baseSize * (0.5 + frac * 1.4)
            : p.baseSize * Math.sin(Math.min(1, frac * 1.15) * Math.PI);
        p.sprite.scale.setScalar(Math.max(0.01, scale));
        p.mat.opacity = (1 - frac) * (p.shape === 'smoke' ? 0.45 : 0.95);
        sampleColorGradient(p.colors, frac, p.mat.color);
      }
    }

    // 6. Trails
    for (const tr of trails) {
      if (tr.targetMesh) {
        tmpVecA.set(tr.fx.offsetA[0], tr.fx.offsetA[1], tr.fx.offsetA[2]);
        tmpVecB.set(tr.fx.offsetB[0], tr.fx.offsetB[1], tr.fx.offsetB[2]);
        tr.targetMesh.localToWorld(tmpVecA);
        tr.targetMesh.localToWorld(tmpVecB);

        for (const sample of tr.samples) {
          sample.age += clampedDt;
          sample.a.z += clampedDt * 1.6;
          sample.b.z += clampedDt * 1.6;
        }

        tr.samples.unshift({ a: tmpVecA.clone(), b: tmpVecB.clone(), age: 0 });
        while (
          tr.samples.length > tr.maxSegments + 1 ||
          (tr.samples.length > 0 && tr.samples[tr.samples.length - 1].age > tr.fx.lifetime)
        ) {
          tr.samples.pop();
        }

        const count = tr.samples.length;
        if (count >= 2) {
          const posAttr = tr.geom.getAttribute('position') as THREE.BufferAttribute;
          const colAttr = tr.geom.getAttribute('color') as THREE.BufferAttribute;
          for (let i = 0; i < count; i++) {
            const s = tr.samples[i];
            const frac = i / (count - 1);
            const fade = Math.max(0, 1 - frac);
            sampleColorGradient(tr.colors, (frac + elapsedSec * 0.4) % 1, tmpColor);
            const r = tmpColor.r * fade;
            const g = tmpColor.g * fade;
            const b = tmpColor.b * fade;
            posAttr.setXYZ(i * 2, s.a.x, s.a.y, s.a.z);
            posAttr.setXYZ(i * 2 + 1, s.b.x, s.b.y, s.b.z);
            colAttr.setXYZ(i * 2, r, g, b);
            colAttr.setXYZ(i * 2 + 1, r, g, b);
          }
          posAttr.needsUpdate = true;
          colAttr.needsUpdate = true;
          tr.geom.setDrawRange(0, (count - 1) * 6);
        } else {
          tr.geom.setDrawRange(0, 0);
        }
      }
    }
  };

  return {
    setRig,
    setEffectStyle,
    setVisible,
    update,
    dispose: () => {
      clear();
      scene.remove(rootGroup);
    },
  };
}
