/** 3D vector `[x, y, z]` in stud units (+Y up, -Z forward, +X right). */
export type Vec3 = [number, number, number];

/** 3x3 rotation matrix stored in row-major order `[m00, m01, m02, m10, m11, m12, m20, m21, m22]`. */
export type Mat3 = [
  number,
  number,
  number,
  number,
  number,
  number,
  number,
  number,
  number,
];

const DEG_TO_RAD = Math.PI / 180;

/**
 * Converts YXZ Euler angles in degrees `[rx, ry, rz]` to a 3x3 rotation matrix
 * matching `Ry(ry) * Rx(rx) * Rz(rz)` (Roblox `CFrame.fromOrientation` / YXZ order).
 */
export function eulerYXZToMat3(deg: Vec3): Mat3 {
  const rx = deg[0] * DEG_TO_RAD;
  const ry = deg[1] * DEG_TO_RAD;
  const rz = deg[2] * DEG_TO_RAD;

  const cx = Math.cos(rx);
  const sx = Math.sin(rx);
  const cy = Math.cos(ry);
  const sy = Math.sin(ry);
  const cz = Math.cos(rz);
  const sz = Math.sin(rz);

  return [
    cy * cz + sy * sx * sz,
    -cy * sz + sy * sx * cz,
    sy * cx,
    cx * sz,
    cx * cz,
    -sx,
    -sy * cz + cy * sx * sz,
    sy * sz + cy * sx * cz,
    cy * cx,
  ];
}

/** Multiplies a row-major 3x3 matrix by a column vector `v`. */
export function mat3MulVec(m: Mat3, v: Vec3): Vec3 {
  return [
    m[0] * v[0] + m[1] * v[1] + m[2] * v[2],
    m[3] * v[0] + m[4] * v[1] + m[5] * v[2],
    m[6] * v[0] + m[7] * v[1] + m[8] * v[2],
  ];
}

/** Multiplies two row-major 3x3 matrices `a * b`. */
export function mat3Mul(a: Mat3, b: Mat3): Mat3 {
  return [
    a[0] * b[0] + a[1] * b[3] + a[2] * b[6],
    a[0] * b[1] + a[1] * b[4] + a[2] * b[7],
    a[0] * b[2] + a[1] * b[5] + a[2] * b[8],
    a[3] * b[0] + a[4] * b[3] + a[5] * b[6],
    a[3] * b[1] + a[4] * b[4] + a[5] * b[7],
    a[3] * b[2] + a[4] * b[5] + a[5] * b[8],
    a[6] * b[0] + a[7] * b[3] + a[8] * b[6],
    a[6] * b[1] + a[7] * b[4] + a[8] * b[7],
    a[6] * b[2] + a[7] * b[5] + a[8] * b[8],
  ];
}

/** Returns the transpose of a 3x3 matrix. */
export function mat3Transpose(m: Mat3): Mat3 {
  return [m[0], m[3], m[6], m[1], m[4], m[7], m[2], m[5], m[8]];
}

/** Computes the 8 world-space corners of an oriented box centered at `pos`. */
export function partCorners(pos: Vec3, size: Vec3, rot: Mat3): Vec3[] {
  const hx = size[0] * 0.5;
  const hy = size[1] * 0.5;
  const hz = size[2] * 0.5;
  const corners: Vec3[] = [];

  for (const sx of [-1, 1]) {
    for (const sy of [-1, 1]) {
      for (const sz of [-1, 1]) {
        const offset = mat3MulVec(rot, [sx * hx, sy * hy, sz * hz]);
        corners.push([
          pos[0] + offset[0],
          pos[1] + offset[1],
          pos[2] + offset[2],
        ]);
      }
    }
  }

  return corners;
}

/** Computes the world-space axis-aligned bounding box of an oriented box. */
export function partAABB(
  pos: Vec3,
  size: Vec3,
  rot: Mat3,
): { min: Vec3; max: Vec3 } {
  const hx = size[0] * 0.5;
  const hy = size[1] * 0.5;
  const hz = size[2] * 0.5;

  const ex = Math.abs(rot[0]) * hx + Math.abs(rot[1]) * hy + Math.abs(rot[2]) * hz;
  const ey = Math.abs(rot[3]) * hx + Math.abs(rot[4]) * hy + Math.abs(rot[5]) * hz;
  const ez = Math.abs(rot[6]) * hx + Math.abs(rot[7]) * hy + Math.abs(rot[8]) * hz;

  return {
    min: [pos[0] - ex, pos[1] - ey, pos[2] - ez],
    max: [pos[0] + ex, pos[1] + ey, pos[2] + ez],
  };
}
