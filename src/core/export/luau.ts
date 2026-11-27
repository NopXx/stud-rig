import type { Vec3 } from '../math';
import type { ResolvedPart } from '../resolve';
import type { RigSpec } from '../schema';
import {
  buildExportPlan,
  cleanFloat,
  fmtNum,
  parseHexRgb,
  type ExportMotor,
} from './common';

const RESERVED_IDENTIFIERS = new Set([
  'and',
  'break',
  'do',
  'else',
  'elseif',
  'end',
  'false',
  'for',
  'function',
  'if',
  'in',
  'local',
  'nil',
  'not',
  'or',
  'repeat',
  'return',
  'then',
  'true',
  'until',
  'while',
  'B',
  'V',
  'C',
  'RigBuilder',
  'ChangeHistoryService',
  'rgb',
  'build',
  'recording',
  'ok',
  'result',
  'workspace',
  'game',
  'Enum',
  'Vector3',
  'CFrame',
  'Color3',
  'Instance',
]);

const INLINE_RIG_BUILDER = [
  'local RigBuilder = {}',
  'function RigBuilder.new(name: string, parentFolder: Instance?)',
  '\tlocal rig = Instance.new("Model")',
  '\trig.Name = name',
  '\tlocal B = {}',
  '\tlocal function makePart(className: string, partName: string, size: Vector3, cf: CFrame, color: Color3, studs: boolean?, mat: Enum.Material?, transparency: number?)',
  '\t\tlocal p = Instance.new(className) :: BasePart',
  '\t\tp.Name = partName',
  '\t\tp.Size = size',
  '\t\tp.CFrame = cf',
  '\t\tp.Color = color',
  '\t\tp.Material = mat or (if studs then Enum.Material.Plastic else Enum.Material.SmoothPlastic)',
  '\t\tp.TopSurface = if studs then Enum.SurfaceType.Studs else Enum.SurfaceType.Smooth',
  '\t\tp.BottomSurface = Enum.SurfaceType.Smooth',
  '\t\tp.FrontSurface = Enum.SurfaceType.Smooth',
  '\t\tp.BackSurface = Enum.SurfaceType.Smooth',
  '\t\tp.LeftSurface = Enum.SurfaceType.Smooth',
  '\t\tp.RightSurface = Enum.SurfaceType.Smooth',
  '\t\tif transparency ~= nil and transparency > 0 then p.Transparency = transparency end',
  '\t\tp.Anchored = true',
  '\t\tp.CanCollide = false',
  '\t\tp.CanQuery = false',
  '\t\tp.CanTouch = false',
  '\t\tp.CastShadow = partName == "Body"',
  '\t\tp.Parent = rig',
  '\t\treturn p',
  '\tend',
  '\tfunction B.blk(partName: string, size: Vector3, cf: CFrame, color: Color3, studs: boolean?, mat: Enum.Material?, transparency: number?)',
  '\t\treturn makePart("Part", partName, size, cf, color, studs, mat, transparency)',
  '\tend',
  '\tfunction B.wedge(partName: string, size: Vector3, cf: CFrame, color: Color3, studs: boolean?, mat: Enum.Material?, transparency: number?)',
  '\t\treturn makePart("WedgePart", partName, size, cf, color, studs, mat, transparency)',
  '\tend',
  '\tfunction B.weld(parent: BasePart, child: BasePart)',
  '\t\tlocal w = Instance.new("Weld")',
  '\t\tw.Name = "RigWeld"',
  '\t\tw.Part0 = parent',
  '\t\tw.Part1 = child',
  '\t\tw.C0 = parent.CFrame:ToObjectSpace(child.CFrame)',
  '\t\tw.Parent = parent',
  '\tend',
  '\tfunction B.motor(jointName: string, p0: BasePart, p1: BasePart, pivot: Vector3)',
  '\t\tlocal m = Instance.new("Motor6D")',
  '\t\tm.Name = jointName',
  '\t\tm.Part0 = p0',
  '\t\tm.Part1 = p1',
  '\t\tm.C0 = p0.CFrame:ToObjectSpace(CFrame.new(pivot))',
  '\t\tm.C1 = p1.CFrame:ToObjectSpace(CFrame.new(pivot))',
  '\t\tm.Parent = p0',
  '\tend',
  '\tfunction B.finish(body: BasePart): Model',
  '\t\trig.PrimaryPart = body',
  '\t\tbody.PivotOffset = body.CFrame:Inverse()',
  '\t\tif parentFolder then',
  '\t\t\tlocal old = parentFolder:FindFirstChild(name)',
  '\t\t\tif old then old:Destroy() end',
  '\t\t\trig.Parent = parentFolder',
  '\t\tend',
  '\t\treturn rig',
  '\tend',
  '\treturn B',
  'end',
].join('\n');

function quoteLuau(value: string): string {
  const escaped = value
    .replaceAll('\\', '\\\\')
    .replaceAll('"', '\\"')
    .replaceAll('\n', '\\n')
    .replaceAll('\r', '\\r')
    .replaceAll('\t', '\\t');
  return `"${escaped}"`;
}

function makeUniqueIdent(raw: string, used: Set<string>, lowerFirst = false): string {
  let ident = raw.replace(/[^A-Za-z0-9_]/g, '_');
  if (!ident || /^[0-9]/.test(ident)) {
    ident = `_${ident}`;
  }
  if (lowerFirst && /^[A-Z]/.test(ident)) {
    ident = ident[0].toLowerCase() + ident.slice(1);
  }
  if (RESERVED_IDENTIFIERS.has(ident)) {
    ident = `_${ident}`;
  }
  let candidate = ident;
  let suffix = 2;
  while (used.has(candidate)) {
    candidate = `${ident}_${suffix++}`;
  }
  used.add(candidate);
  return candidate;
}

function vec3Expr(v: Vec3): string {
  return `V(${fmtNum(v[0])}, ${fmtNum(v[1])}, ${fmtNum(v[2])})`;
}

function cfExpr(pos: Vec3, rot: Vec3): string {
  const posPart = `C(${fmtNum(pos[0])}, ${fmtNum(pos[1])}, ${fmtNum(pos[2])})`;
  const rx = cleanFloat(rot[0]);
  const ry = cleanFloat(rot[1]);
  const rz = cleanFloat(rot[2]);
  if (rx === 0 && ry === 0 && rz === 0) {
    return posPart;
  }
  return `${posPart} * CFrame.fromOrientation(math.rad(${fmtNum(rx)}), math.rad(${fmtNum(ry)}), math.rad(${fmtNum(rz)}))`;
}

function partCallExpr(part: ResolvedPart, colorExpr: string): string {
  const fn = part.shape === 'Wedge' ? 'B.wedge' : 'B.blk';
  const args = [quoteLuau(part.name), vec3Expr(part.size), cfExpr(part.pos, part.rot), colorExpr];
  const defaultMat = part.studs ? 'Plastic' : 'SmoothPlastic';
  const tr = cleanFloat(part.transparency);

  if (tr !== 0) {
    args.push(part.studs ? 'true' : 'false', `Enum.Material.${part.material}`, fmtNum(tr));
  } else if (part.material !== defaultMat) {
    args.push(part.studs ? 'true' : 'false', `Enum.Material.${part.material}`);
  } else if (part.studs) {
    args.push('true');
  }

  return `${fn}(${args.join(', ')})`;
}

/** Options controlling `exportLuau` output structure. */
export interface ExportLuauOptions {
  standalone?: boolean;
  parentExpr?: string;
}

/**
 * Exports a `RigSpec` to readable Luau code using `RigBuilder` (`B.blk`, `B.wedge`,
 * `B.weld`, `B.motor`, `B.finish`). When `standalone` is `true`, embeds `RigBuilder`
 * inline and wraps execution in `ChangeHistoryService:TryBeginRecording`.
 */
export function exportLuau(spec: RigSpec, opts: ExportLuauOptions = {}): string {
  const standalone = opts.standalone === true;
  const parentExpr = opts.parentExpr ?? 'workspace';
  const plan = buildExportPlan(spec);

  const usedIdents = new Set<string>(RESERVED_IDENTIFIERS);
  const paletteVarByKey = new Map<string, string>();
  const paletteLines: string[] = [];

  for (const [key, hex] of Object.entries(plan.rig.palette)) {
    const varName = makeUniqueIdent(key, usedIdents, false);
    paletteVarByKey.set(key, varName);
    const [r, g, b] = parseHexRgb(hex);
    paletteLines.push(`\tlocal ${varName} = rgb(${r}, ${g}, ${b})`);
  }

  const colorExprFor = (part: ResolvedPart): string => {
    const mapped = paletteVarByKey.get(part.color);
    if (mapped && plan.rig.palette[part.color] === part.colorHex) {
      return mapped;
    }
    const [r, g, b] = parseHexRgb(part.colorHex);
    return `rgb(${r}, ${g}, ${b})`;
  };

  const motorByChildPart = new Map<string, ExportMotor>();
  for (const m of plan.motors) {
    motorByChildPart.set(m.p1.name, m);
  }

  const partVarByName = new Map<string, string>();
  const bodyLines: string[] = [];
  bodyLines.push(`\tlocal B = RigBuilder.new(${quoteLuau(plan.rig.meta.name)}, ${parentExpr})`);
  bodyLines.push(...paletteLines);

  for (const bone of plan.orderedBones) {
    if (bone.primaryPart === null) continue;
    const primary = plan.partByName.get(bone.primaryPart);
    if (!primary) continue;

    const primaryVar = makeUniqueIdent(primary.name, usedIdents, true);
    partVarByName.set(primary.name, primaryVar);

    bodyLines.push('');
    bodyLines.push(`\t-- Bone: ${bone.name}`);
    bodyLines.push(`\tlocal ${primaryVar} = ${partCallExpr(primary, colorExprFor(primary))}`);

    const motor = motorByChildPart.get(primary.name);
    if (motor) {
      const parentVar = partVarByName.get(motor.p0.name);
      if (parentVar) {
        bodyLines.push(
          `\tB.motor(${quoteLuau(motor.jointName)}, ${parentVar}, ${primaryVar}, ${vec3Expr(motor.pivot)})`,
        );
      }
    }

    for (const partName of bone.parts) {
      if (partName === bone.primaryPart) continue;
      const childPart = plan.partByName.get(partName);
      if (!childPart) continue;
      bodyLines.push(`\tB.weld(${primaryVar}, ${partCallExpr(childPart, colorExprFor(childPart))})`);
    }
  }

  const finishVar = plan.modelPrimaryPart
    ? partVarByName.get(plan.modelPrimaryPart.name)
    : undefined;
  bodyLines.push('');
  if (finishVar) {
    bodyLines.push(`\treturn B.finish(${finishVar})`);
  } else {
    bodyLines.push('\treturn nil :: any');
  }

  const safeCommentName = plan.rig.meta.name.replace(/[\r\n]+/g, ' ');
  const lines: string[] = [
    '--!nocheck',
    `-- Generated by stud-rig for ${safeCommentName}`,
  ];

  if (standalone) {
    lines.push('local ChangeHistoryService = game:GetService("ChangeHistoryService")');
    lines.push('');
    lines.push(INLINE_RIG_BUILDER);
  } else {
    lines.push('local RigBuilder = require(game:GetService("ServerStorage"):WaitForChild("RigBuilder"))');
  }

  lines.push('');
  lines.push('local function rgb(r: number, g: number, b: number): Color3');
  lines.push('\treturn Color3.fromRGB(r, g, b)');
  lines.push('end');
  lines.push('');
  lines.push('local V, C = Vector3.new, CFrame.new');
  lines.push('');
  lines.push('local function build(): Model');
  lines.push(...bodyLines);
  lines.push('end');
  lines.push('');

  if (standalone) {
    lines.push(`local recording = ChangeHistoryService:TryBeginRecording(${quoteLuau(`Build ${plan.rig.meta.name}`)})`);
    lines.push('local ok, result = pcall(build)');
    lines.push('if recording then');
    lines.push('\tChangeHistoryService:FinishRecording(');
    lines.push('\t\trecording,');
    lines.push('\t\tif ok then Enum.FinishRecordingOperation.Commit else Enum.FinishRecordingOperation.Cancel');
    lines.push('\t)');
    lines.push('end');
    lines.push('if not ok then');
    lines.push('\terror(result)');
    lines.push('end');
    lines.push('return result');
  } else {
    lines.push('return build()');
  }

  lines.push('');
  return lines.join('\n');
}
