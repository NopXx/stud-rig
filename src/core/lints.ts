import type { Mat3, Vec3 } from './math';
import { resolveRig, type ResolvedBone, type ResolvedPart, type ResolvedRig } from './resolve';
import type { RigBone, RigSpec } from './schema';

/** Severity level for rig lint diagnostics. */
export type LintSeverity = 'error' | 'warning' | 'info';

/** Diagnostic rule identifier emitted by `lintRig`. */
export type LintCode =
  | 'rig_hierarchy'
  | 'feet_grounding'
  | 'weapon_grip'
  | 'z_fighting'
  | 'floating_part'
  | 'leg_clearance'
  | 'stud_coverage';

/** Single lint diagnostic returned in a `LintReport`. */
export interface LintIssue {
  code: LintCode;
  severity: LintSeverity;
  message: string;
  parts?: string[];
  bones?: string[];
}

/** Aggregated lint validation report for a `RigSpec`. */
export interface LintReport {
  ok: boolean;
  errors: number;
  warnings: number;
  infos: number;
  issues: LintIssue[];
}

const FEET_GROUNDING_TOLERANCE = 0.05;
const Z_FIGHT_NORMAL_DOT = 0.999;
const Z_FIGHT_PLANE_DIST = 0.005;
const Z_FIGHT_OVERLAP_AREA = 0.002;
const FLOATING_PART_MARGIN = 0.02;
const LEG_CLEARANCE_MIN_Z = 1.2;

type Vec2 = [number, number];

interface ObbFace {
  center: Vec3;
  normal: Vec3;
  u: Vec3;
  v: Vec3;
  hu: number;
  hv: number;
  corners: [Vec3, Vec3, Vec3, Vec3];
}

function dot3(a: Vec3, b: Vec3): number {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

function sub3(a: Vec3, b: Vec3): Vec3 {
  return [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
}

function add3(a: Vec3, b: Vec3): Vec3 {
  return [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
}

function scale3(v: Vec3, s: number): Vec3 {
  return [v[0] * s, v[1] * s, v[2] * s];
}

function mat3Col(m: Mat3, col: 0 | 1 | 2): Vec3 {
  return [m[col], m[col + 3], m[col + 6]];
}

function extractObbFaces(part: ResolvedPart): ObbFace[] {
  const faces: ObbFace[] = [];
  const axes: Array<0 | 1 | 2> = [0, 1, 2];

  for (const axisIdx of axes) {
    const uIdx = ((axisIdx + 1) % 3) as 0 | 1 | 2;
    const vIdx = ((axisIdx + 2) % 3) as 0 | 1 | 2;

    const nUnit = mat3Col(part.rotMat, axisIdx);
    const u = mat3Col(part.rotMat, uIdx);
    const v = mat3Col(part.rotMat, vIdx);

    const hn = part.size[axisIdx] * 0.5;
    const hu = part.size[uIdx] * 0.5;
    const hv = part.size[vIdx] * 0.5;

    const uScaled = scale3(u, hu);
    const vScaled = scale3(v, hv);

    for (const sign of [-1, 1] as const) {
      const normal = scale3(nUnit, sign);
      const center = add3(part.pos, scale3(normal, hn));
      const c0 = add3(center, add3(uScaled, vScaled));
      const c1 = add3(center, sub3(vScaled, uScaled));
      const c2 = sub3(center, add3(uScaled, vScaled));
      const c3 = add3(center, sub3(uScaled, vScaled));

      faces.push({
        center,
        normal,
        u,
        v,
        hu,
        hv,
        corners: [c0, c1, c2, c3],
      });
    }
  }

  return faces;
}

function clipPolygonHalfPlane(
  poly: Vec2[],
  isInside: (p: Vec2) => boolean,
  intersect: (a: Vec2, b: Vec2) => Vec2,
): Vec2[] {
  if (poly.length === 0) return [];
  const out: Vec2[] = [];
  let prev = poly[poly.length - 1];
  let prevIn = isInside(prev);

  for (const curr of poly) {
    const currIn = isInside(curr);
    if (currIn) {
      if (!prevIn) {
        out.push(intersect(prev, curr));
      }
      out.push(curr);
    } else if (prevIn) {
      out.push(intersect(prev, curr));
    }
    prev = curr;
    prevIn = currIn;
  }

  return out;
}

function clipLineX(a: Vec2, b: Vec2, xBound: number): Vec2 {
  const dx = b[0] - a[0];
  if (Math.abs(dx) < 1e-12) return [xBound, a[1]];
  const t = (xBound - a[0]) / dx;
  return [xBound, a[1] + t * (b[1] - a[1])];
}

function clipLineY(a: Vec2, b: Vec2, yBound: number): Vec2 {
  const dy = b[1] - a[1];
  if (Math.abs(dy) < 1e-12) return [a[0], yBound];
  const t = (yBound - a[1]) / dy;
  return [a[0] + t * (b[0] - a[0]), yBound];
}

function polygonArea2D(poly: Vec2[]): number {
  if (poly.length < 3) return 0;
  let sum = 0;
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i];
    const b = poly[(i + 1) % poly.length];
    sum += a[0] * b[1] - b[0] * a[1];
  }
  return Math.abs(sum) * 0.5;
}

function projectedFaceOverlapArea(faceA: ObbFace, faceB: ObbFace): number {
  let poly: Vec2[] = faceB.corners.map((corner) => {
    const rel = sub3(corner, faceA.center);
    return [dot3(rel, faceA.u), dot3(rel, faceA.v)];
  });

  poly = clipPolygonHalfPlane(poly, (p) => p[0] >= -faceA.hu, (a, b) => clipLineX(a, b, -faceA.hu));
  poly = clipPolygonHalfPlane(poly, (p) => p[0] <= faceA.hu, (a, b) => clipLineX(a, b, faceA.hu));
  poly = clipPolygonHalfPlane(poly, (p) => p[1] >= -faceA.hv, (a, b) => clipLineY(a, b, -faceA.hv));
  poly = clipPolygonHalfPlane(poly, (p) => p[1] <= faceA.hv, (a, b) => clipLineY(a, b, faceA.hv));

  return polygonArea2D(poly);
}

function aabbsConnect(
  a: { min: Vec3; max: Vec3 },
  b: { min: Vec3; max: Vec3 },
  margin: number,
): boolean {
  for (let axis = 0; axis < 3; axis++) {
    if (a.max[axis] + margin < b.min[axis] || b.max[axis] + margin < a.min[axis]) {
      return false;
    }
  }
  return true;
}

function validateHierarchy(spec: RigSpec, issues: LintIssue[]): void {
  const boneMap = new Map<string, RigBone>();
  const duplicateBoneNames = new Set<string>();

  for (const bone of spec.bones) {
    if (boneMap.has(bone.name)) {
      if (!duplicateBoneNames.has(bone.name)) {
        duplicateBoneNames.add(bone.name);
        issues.push({
          code: 'rig_hierarchy',
          severity: 'error',
          message: `Duplicate bone name "${bone.name}".`,
          bones: [bone.name],
        });
      }
      continue;
    }
    boneMap.set(bone.name, bone);
  }

  const roots = spec.bones.filter((b) => b.parent === null);
  if (roots.length === 0) {
    issues.push({
      code: 'rig_hierarchy',
      severity: 'error',
      message: 'Rig hierarchy has no root bone (missing a bone with parent: null).',
    });
  } else if (roots.length > 1) {
    issues.push({
      code: 'rig_hierarchy',
      severity: 'error',
      message: `Rig hierarchy has multiple root bones: ${roots.map((r) => r.name).join(', ')}.`,
      bones: roots.map((r) => r.name),
    });
  }

  for (const bone of spec.bones) {
    if (bone.parent !== null && !boneMap.has(bone.parent)) {
      issues.push({
        code: 'rig_hierarchy',
        severity: 'error',
        message: `Bone "${bone.name}" references unknown parent "${bone.parent}".`,
        bones: [bone.name],
      });
    }
    if (bone.mirrorOf !== undefined) {
      if (bone.mirrorOf === bone.name) {
        issues.push({
          code: 'rig_hierarchy',
          severity: 'error',
          message: `Bone "${bone.name}" cannot mirror itself.`,
          bones: [bone.name],
        });
      } else if (!boneMap.has(bone.mirrorOf)) {
        issues.push({
          code: 'rig_hierarchy',
          severity: 'error',
          message: `Bone "${bone.name}" references unknown mirrorOf "${bone.mirrorOf}".`,
          bones: [bone.name],
        });
      } else if (boneMap.get(bone.mirrorOf)?.mirrorOf !== undefined) {
        issues.push({
          code: 'rig_hierarchy',
          severity: 'error',
          message: `Bone "${bone.name}" mirrors "${bone.mirrorOf}", which is itself a mirrored bone.`,
          bones: [bone.name, bone.mirrorOf],
        });
      }
    }
  }

  // Detect parent-pointer cycles once per cycle component
  const globallyChecked = new Set<string>();
  for (const bone of spec.bones) {
    if (globallyChecked.has(bone.name)) continue;
    const pathVisited = new Set<string>();
    let current: RigBone | undefined = bone;
    while (current && current.parent !== null) {
      if (pathVisited.has(current.name)) {
        issues.push({
          code: 'rig_hierarchy',
          severity: 'error',
          message: `Cycle detected in bone hierarchy involving "${current.name}".`,
          bones: [current.name],
        });
        break;
      }
      if (globallyChecked.has(current.name)) break;
      pathVisited.add(current.name);
      globallyChecked.add(current.name);
      current = boneMap.get(current.parent);
    }
    globallyChecked.add(bone.name);
  }

  const seenParts = new Set<string>();
  for (const part of spec.parts) {
    if (seenParts.has(part.name)) {
      issues.push({
        code: 'rig_hierarchy',
        severity: 'error',
        message: `Duplicate part name "${part.name}".`,
        parts: [part.name],
      });
    }
    seenParts.add(part.name);

    const targetBone = boneMap.get(part.bone);
    if (!targetBone) {
      issues.push({
        code: 'rig_hierarchy',
        severity: 'error',
        message: `Part "${part.name}" references unknown bone "${part.bone}".`,
        parts: [part.name],
        bones: [part.bone],
      });
      continue;
    }

    if (targetBone.mirrorOf !== undefined) {
      issues.push({
        code: 'rig_hierarchy',
        severity: 'error',
        message: `Part "${part.name}" is authored inside mirrored bone "${targetBone.name}" (mirrors "${targetBone.mirrorOf}"). Author parts on "${targetBone.mirrorOf}" instead.`,
        parts: [part.name],
        bones: [targetBone.name, targetBone.mirrorOf],
      });
    }
  }
}

function checkWeaponGrip(rig: ResolvedRig, issues: LintIssue[]): void {
  const root = rig.bones.find((b) => b.parent === null);
  if (!root) return;
  const dist = Math.hypot(root.pivot[0], root.pivot[1], root.pivot[2]);
  if (dist <= FEET_GROUNDING_TOLERANCE) {
    issues.push({
      code: 'weapon_grip',
      severity: 'info',
      message: `Weapon grip pivot "${root.name}" is centered at origin (0, 0, 0) for hand attachment.`,
      bones: [root.name],
    });
  } else {
    issues.push({
      code: 'weapon_grip',
      severity: 'warning',
      message: `Weapon root bone "${root.name}" pivot is at (${root.pivot.map((v) => v.toFixed(2)).join(', ')}); place it at (0, 0, 0) so the hand grip aligns cleanly.`,
      bones: [root.name],
    });
  }
}

function checkFeetGrounding(rig: ResolvedRig, issues: LintIssue[]): void {
  if (rig.parts.length === 0) return;
  const minY = rig.bounds.min[1];
  if (Math.abs(minY) <= FEET_GROUNDING_TOLERANCE) return;

  const lowestParts = rig.parts
    .filter((p) => Math.abs(p.aabb.min[1] - minY) < 1e-4)
    .map((p) => p.name);

  issues.push({
    code: 'feet_grounding',
    severity: 'error',
    message: `Rig lowest Y (${minY.toFixed(3)}) is not grounded at Y = 0 (tolerance ±${FEET_GROUNDING_TOLERANCE}).`,
    parts: lowestParts,
  });
}

function checkZFighting(rig: ResolvedRig, issues: LintIssue[]): void {
  const facesByPart = rig.parts.map((part) => extractObbFaces(part));

  for (let i = 0; i < rig.parts.length; i++) {
    const partA = rig.parts[i];
    const facesA = facesByPart[i];

    for (let j = i + 1; j < rig.parts.length; j++) {
      const partB = rig.parts[j];
      if (!aabbsConnect(partA.aabb, partB.aabb, Z_FIGHT_PLANE_DIST)) {
        continue;
      }

      const facesB = facesByPart[j];
      let foundCoplanar = false;

      for (const fA of facesA) {
        for (const fB of facesB) {
          const normalDot = Math.abs(dot3(fA.normal, fB.normal));
          if (normalDot <= Z_FIGHT_NORMAL_DOT) continue;

          const delta = sub3(fB.center, fA.center);
          const planeDist =
            0.5 * (Math.abs(dot3(delta, fA.normal)) + Math.abs(dot3(delta, fB.normal)));
          if (planeDist >= Z_FIGHT_PLANE_DIST) continue;

          const overlapArea = projectedFaceOverlapArea(fA, fB);
          if (overlapArea > Z_FIGHT_OVERLAP_AREA) {
            issues.push({
              code: 'z_fighting',
              severity: 'error',
              message: `Parts "${partA.name}" and "${partB.name}" have coplanar overlapping faces (plane distance ${planeDist.toFixed(4)}, overlap area ${overlapArea.toFixed(4)}).`,
              parts: [partA.name, partB.name],
            });
            foundCoplanar = true;
            break;
          }
        }
        if (foundCoplanar) break;
      }
    }
  }
}

function checkFloatingParts(rig: ResolvedRig, issues: LintIssue[]): void {
  const boneMap = new Map<string, ResolvedBone>();
  const partsByBone = new Map<string, ResolvedPart[]>();

  for (const bone of rig.bones) {
    boneMap.set(bone.name, bone);
    partsByBone.set(bone.name, []);
  }
  for (const part of rig.parts) {
    partsByBone.get(part.bone)?.push(part);
  }

  for (const bone of rig.bones) {
    const boneParts = partsByBone.get(bone.name) ?? [];
    if (boneParts.length === 0) continue;

    // Anchor to nearest ancestor bone that owns parts; root bones anchor to their primaryPart.
    let anchorParts: ResolvedPart[] = [];
    let parentName = bone.parent;
    while (parentName !== null) {
      const candidate = partsByBone.get(parentName) ?? [];
      if (candidate.length > 0) {
        anchorParts = candidate;
        break;
      }
      parentName = boneMap.get(parentName)?.parent ?? null;
    }

    const connected = new Set<string>();
    const queue: ResolvedPart[] = [];

    if (anchorParts.length > 0) {
      for (const anchor of anchorParts) {
        for (const part of boneParts) {
          if (!connected.has(part.name) && aabbsConnect(anchor.aabb, part.aabb, FLOATING_PART_MARGIN)) {
            connected.add(part.name);
            queue.push(part);
          }
        }
      }
    } else {
      const rootPart =
        boneParts.find((p) => p.name === bone.primaryPart) ?? boneParts[0];
      connected.add(rootPart.name);
      queue.push(rootPart);
    }

    while (queue.length > 0) {
      const current = queue.shift()!;
      for (const candidate of boneParts) {
        if (connected.has(candidate.name)) continue;
        if (aabbsConnect(current.aabb, candidate.aabb, FLOATING_PART_MARGIN)) {
          connected.add(candidate.name);
          queue.push(candidate);
        }
      }
    }

    for (const part of boneParts) {
      if (!connected.has(part.name)) {
        issues.push({
          code: 'floating_part',
          severity: 'warning',
          message: `Part "${part.name}" in bone "${bone.name}" is disconnected from the rig (gap > ${FLOATING_PART_MARGIN} studs).`,
          parts: [part.name],
          bones: [bone.name],
        });
      }
    }
  }
}

function checkLegClearance(rig: ResolvedRig, issues: LintIssue[]): void {
  const boneMap = new Map<string, ResolvedBone>();
  for (const bone of rig.bones) {
    boneMap.set(bone.name, bone);
  }

  const legFR = boneMap.get('LegFR');
  const legBR = boneMap.get('LegBR');
  let dzRight: number | null = null;

  if (legFR && legBR) {
    dzRight = Math.abs(legFR.pivot[2] - legBR.pivot[2]);
    if (dzRight < LEG_CLEARANCE_MIN_Z) {
      issues.push({
        code: 'leg_clearance',
        severity: 'warning',
        message: `Front/back leg clearance along Z between "${legFR.name}" and "${legBR.name}" is ${dzRight.toFixed(2)} studs (minimum recommended ${LEG_CLEARANCE_MIN_Z}).`,
        bones: [legFR.name, legBR.name],
      });
    }
  }

  const legFL = boneMap.get('LegFL');
  const legBL = boneMap.get('LegBL');
  if (legFL && legBL) {
    const dzLeft = Math.abs(legFL.pivot[2] - legBL.pivot[2]);
    const sameAsRight = dzRight !== null && Math.abs(dzLeft - dzRight) < 1e-6;
    if (dzLeft < LEG_CLEARANCE_MIN_Z && !sameAsRight) {
      issues.push({
        code: 'leg_clearance',
        severity: 'warning',
        message: `Front/back leg clearance along Z between "${legFL.name}" and "${legBL.name}" is ${dzLeft.toFixed(2)} studs (minimum recommended ${LEG_CLEARANCE_MIN_Z}).`,
        bones: [legFL.name, legBL.name],
      });
    }
  }
}

function checkStudCoverage(rig: ResolvedRig, issues: LintIssue[]): void {
  const total = rig.parts.length;
  const studded = rig.parts.filter((p) => p.studs).length;
  const pct = total > 0 ? Math.round((studded / total) * 100) : 0;

  issues.push({
    code: 'stud_coverage',
    severity: 'info',
    message: `Stud coverage: ${studded}/${total} parts (${pct}%) have studs enabled.`,
  });
}

function buildReport(issues: LintIssue[]): LintReport {
  let errors = 0;
  let warnings = 0;
  let infos = 0;

  for (const issue of issues) {
    if (issue.severity === 'error') errors++;
    else if (issue.severity === 'warning') warnings++;
    else infos++;
  }

  return {
    ok: errors === 0,
    errors,
    warnings,
    infos,
    issues,
  };
}

/**
 * Validates rig bone/part hierarchy and geometric invariants (`feet_grounding`,
 * `z_fighting`, `floating_part`, `leg_clearance`, and `stud_coverage` summary).
 */
export function lintRig(spec: RigSpec, resolved?: ResolvedRig): LintReport {
  const issues: LintIssue[] = [];
  validateHierarchy(spec, issues);

  if (issues.some((i) => i.severity === 'error')) {
    return buildReport(issues);
  }

  let rig: ResolvedRig;
  try {
    rig = resolved ?? resolveRig(spec);
  } catch (err) {
    issues.push({
      code: 'rig_hierarchy',
      severity: 'error',
      message: err instanceof Error ? err.message : String(err),
    });
    return buildReport(issues);
  }

  if (spec.meta.preset === 'weapon') {
    checkWeaponGrip(rig, issues);
  } else {
    checkFeetGrounding(rig, issues);
  }
  checkZFighting(rig, issues);
  checkFloatingParts(rig, issues);
  checkLegClearance(rig, issues);
  checkStudCoverage(rig, issues);

  return buildReport(issues);
}
