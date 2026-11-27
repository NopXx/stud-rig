import type { Vec3 } from '../math';
import type { ResolvedPart } from '../resolve';
import type { PartMaterial, RigSpec } from '../schema';
import {
  buildExportPlan,
  cframeInverse,
  cframeToObjectSpace,
  fmtNum,
  IDENTITY_MAT3,
  parseHexRgb,
  type CFrameValue,
  type ExportMotor,
  type ExportWeld,
} from './common';

const MATERIAL_TOKENS: Record<PartMaterial, number> = {
  Plastic: 256,
  SmoothPlastic: 272,
  Neon: 288,
};

const IDENTITY_CFRAME: CFrameValue = {
  pos: [0, 0, 0],
  rot: IDENTITY_MAT3,
};

function escapeXml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&apos;');
}

function color3uint8(hex: string): number {
  const [r, g, b] = parseHexRgb(hex);
  return (0xff000000 | (r << 16) | (g << 8) | b) >>> 0;
}

function partCFrame(part: ResolvedPart): CFrameValue {
  return { pos: part.pos, rot: part.rotMat };
}

function emitCoordFrame(lines: string[], propName: string, cf: CFrameValue, indent: string): void {
  const inner = `${indent}  `;
  const m = cf.rot;
  lines.push(`${indent}<CoordinateFrame name="${propName}">`);
  lines.push(`${inner}<X>${fmtNum(cf.pos[0])}</X>`);
  lines.push(`${inner}<Y>${fmtNum(cf.pos[1])}</Y>`);
  lines.push(`${inner}<Z>${fmtNum(cf.pos[2])}</Z>`);
  lines.push(`${inner}<R00>${fmtNum(m[0])}</R00>`);
  lines.push(`${inner}<R01>${fmtNum(m[1])}</R01>`);
  lines.push(`${inner}<R02>${fmtNum(m[2])}</R02>`);
  lines.push(`${inner}<R10>${fmtNum(m[3])}</R10>`);
  lines.push(`${inner}<R11>${fmtNum(m[4])}</R11>`);
  lines.push(`${inner}<R12>${fmtNum(m[5])}</R12>`);
  lines.push(`${inner}<R20>${fmtNum(m[6])}</R20>`);
  lines.push(`${inner}<R21>${fmtNum(m[7])}</R21>`);
  lines.push(`${inner}<R22>${fmtNum(m[8])}</R22>`);
  lines.push(`${indent}</CoordinateFrame>`);
}

function emitVector3(lines: string[], propName: string, v: Vec3, indent: string): void {
  const inner = `${indent}  `;
  lines.push(`${indent}<Vector3 name="${propName}">`);
  lines.push(`${inner}<X>${fmtNum(v[0])}</X>`);
  lines.push(`${inner}<Y>${fmtNum(v[1])}</Y>`);
  lines.push(`${inner}<Z>${fmtNum(v[2])}</Z>`);
  lines.push(`${indent}</Vector3>`);
}

function emitJointItem(
  lines: string[],
  className: 'Weld' | 'Motor6D',
  referent: string,
  name: string,
  c0: CFrameValue,
  c1: CFrameValue,
  p0Ref: string,
  p1Ref: string,
  indent: string,
): void {
  const propIndent = `${indent}  `;
  const valIndent = `${propIndent}  `;
  lines.push(`${indent}<Item class="${className}" referent="${referent}">`);
  lines.push(`${propIndent}<Properties>`);
  lines.push(`${valIndent}<string name="Name">${escapeXml(name)}</string>`);
  emitCoordFrame(lines, 'C0', c0, valIndent);
  emitCoordFrame(lines, 'C1', c1, valIndent);
  lines.push(`${valIndent}<Ref name="Part0">${p0Ref}</Ref>`);
  lines.push(`${valIndent}<Ref name="Part1">${p1Ref}</Ref>`);
  lines.push(`${propIndent}</Properties>`);
  lines.push(`${indent}</Item>`);
}

/**
 * Exports a `RigSpec` to a Roblox XML model (`.rbxmx`) string with `Part`/`WedgePart`
 * instances, `Motor6D` joints, `Weld` attachments (never `WeldConstraint`), and `PivotOffset`.
 */
export function exportRbxmx(spec: RigSpec): string {
  const plan = buildExportPlan(spec);

  let nextRefNum = 0;
  const allocRef = (): string => `RBX${nextRefNum++}`;

  const modelRef = allocRef();
  const partRefByName = new Map<string, string>();
  for (const part of plan.rig.parts) {
    partRefByName.set(part.name, allocRef());
  }

  const weldsByP0 = new Map<string, ExportWeld[]>();
  for (const w of plan.welds) {
    const list = weldsByP0.get(w.p0.name) ?? [];
    list.push(w);
    weldsByP0.set(w.p0.name, list);
  }

  const motorsByP0 = new Map<string, ExportMotor[]>();
  for (const m of plan.motors) {
    const list = motorsByP0.get(m.p0.name) ?? [];
    list.push(m);
    motorsByP0.set(m.p0.name, list);
  }

  const lines: string[] = ['<roblox version="4">'];
  lines.push(`  <Item class="Model" referent="${modelRef}">`);
  lines.push('    <Properties>');
  lines.push(`      <string name="Name">${escapeXml(plan.rig.meta.name)}</string>`);
  lines.push('      <bool name="NeedsPivotMigration">false</bool>');
  if (plan.modelPrimaryPart) {
    const primaryRef = partRefByName.get(plan.modelPrimaryPart.name);
    if (primaryRef) {
      lines.push(`      <Ref name="PrimaryPart">${primaryRef}</Ref>`);
    }
  }
  lines.push('    </Properties>');

  for (const part of plan.rig.parts) {
    const ref = partRefByName.get(part.name)!;
    const className = part.shape === 'Wedge' ? 'WedgePart' : 'Part';
    const isPrimary = plan.modelPrimaryPart?.name === part.name;
    const cf = partCFrame(part);

    lines.push(`    <Item class="${className}" referent="${ref}">`);
    lines.push('      <Properties>');
    lines.push(`        <string name="Name">${escapeXml(part.name)}</string>`);
    lines.push('        <bool name="Anchored">true</bool>');
    lines.push('        <token name="BackSurface">0</token>');
    lines.push('        <token name="BottomSurface">0</token>');
    emitCoordFrame(lines, 'CFrame', cf, '        ');
    lines.push('        <bool name="CanCollide">false</bool>');
    lines.push('        <bool name="CanQuery">false</bool>');
    lines.push('        <bool name="CanTouch">false</bool>');
    lines.push(`        <bool name="CastShadow">${isPrimary ? 'true' : 'false'}</bool>`);
    lines.push(`        <Color3uint8 name="Color3uint8">${color3uint8(part.colorHex)}</Color3uint8>`);
    lines.push('        <token name="FrontSurface">0</token>');
    lines.push('        <token name="LeftSurface">0</token>');
    lines.push(`        <token name="Material">${MATERIAL_TOKENS[part.material]}</token>`);
    if (isPrimary) {
      emitCoordFrame(lines, 'PivotOffset', cframeInverse(cf), '        ');
    }
    lines.push('        <token name="RightSurface">0</token>');
    emitVector3(lines, 'size', part.size, '        ');
    lines.push(`        <token name="TopSurface">${part.studs ? 3 : 0}</token>`);
    lines.push(`        <float name="Transparency">${fmtNum(part.transparency)}</float>`);
    if (className === 'Part') {
      lines.push('        <token name="shape">1</token>');
    }
    lines.push('      </Properties>');

    for (const w of weldsByP0.get(part.name) ?? []) {
      const p1Ref = partRefByName.get(w.p1.name)!;
      const c0 = cframeToObjectSpace(partCFrame(w.p0), partCFrame(w.p1));
      emitJointItem(lines, 'Weld', allocRef(), 'RigWeld', c0, IDENTITY_CFRAME, ref, p1Ref, '      ');
    }

    for (const m of motorsByP0.get(part.name) ?? []) {
      const p1Ref = partRefByName.get(m.p1.name)!;
      const pivotCF: CFrameValue = { pos: m.pivot, rot: IDENTITY_MAT3 };
      const c0 = cframeToObjectSpace(partCFrame(m.p0), pivotCF);
      const c1 = cframeToObjectSpace(partCFrame(m.p1), pivotCF);
      emitJointItem(lines, 'Motor6D', allocRef(), m.jointName, c0, c1, ref, p1Ref, '      ');
    }

    for (const fx of plan.rig.effects) {
      if (fx.type === 'PointLight' && fx.part === part.name) {
        const [r, g, b] = parseHexRgb(fx.colorHex);
        lines.push(`      <Item class="PointLight" referent="${allocRef()}">`);
        lines.push('        <Properties>');
        lines.push(`          <string name="Name">${escapeXml(fx.name)}</string>`);
        lines.push(`          <Color3 name="Color"><R>${fmtNum(r / 255)}</R><G>${fmtNum(g / 255)}</G><B>${fmtNum(b / 255)}</B></Color3>`);
        lines.push(`          <float name="Brightness">${fmtNum(fx.brightness)}</float>`);
        lines.push(`          <float name="Range">${fmtNum(fx.range)}</float>`);
        lines.push('        </Properties>');
        lines.push('      </Item>');
      } else if (fx.type === 'ParticleEmitter' && fx.part === part.name) {
        const stops = fx.colorHexes.map((hex, idx) => {
          const [r, g, b] = parseHexRgb(hex);
          const t = fx.colorHexes.length === 1 ? 0 : idx / (fx.colorHexes.length - 1);
          return `${fmtNum(t)} ${fmtNum(r / 255)} ${fmtNum(g / 255)} ${fmtNum(b / 255)} 0`;
        });
        if (stops.length === 1) stops.push(stops[0].replace(/^0 /, '1 '));
        lines.push(`      <Item class="ParticleEmitter" referent="${allocRef()}">`);
        lines.push('        <Properties>');
        lines.push(`          <string name="Name">${escapeXml(fx.name)}</string>`);
        lines.push(`          <ColorSequence name="Color">${stops.join(' ')} </ColorSequence>`);
        lines.push(`          <float name="Rate">${fmtNum(fx.rate)}</float>`);
        lines.push(`          <NumberSequence name="Size">0 ${fmtNum(fx.size)} 0 1 0 0 </NumberSequence>`);
        lines.push(`          <NumberRange name="Speed">${fmtNum(fx.speed * 0.7)} ${fmtNum(fx.speed * 1.3)} </NumberRange>`);
        lines.push(`          <NumberRange name="Lifetime">${fmtNum(fx.lifetime * 0.75)} ${fmtNum(fx.lifetime * 1.25)} </NumberRange>`);
        lines.push('          <float name="LightEmission">0.8</float>');
        lines.push('        </Properties>');
        lines.push('      </Item>');
      } else if (fx.type === 'Trail' && fx.part === part.name) {
        const attARef = allocRef();
        const attBRef = allocRef();
        lines.push(`      <Item class="Attachment" referent="${attARef}">`);
        lines.push('        <Properties>');
        lines.push(`          <string name="Name">${escapeXml(`${fx.name}_A`)}</string>`);
        emitCoordFrame(lines, 'CFrame', { pos: fx.offsetA, rot: IDENTITY_MAT3 }, '          ');
        lines.push('        </Properties>');
        lines.push('      </Item>');
        lines.push(`      <Item class="Attachment" referent="${attBRef}">`);
        lines.push('        <Properties>');
        lines.push(`          <string name="Name">${escapeXml(`${fx.name}_B`)}</string>`);
        emitCoordFrame(lines, 'CFrame', { pos: fx.offsetB, rot: IDENTITY_MAT3 }, '          ');
        lines.push('        </Properties>');
        lines.push('      </Item>');
        const stops = fx.colorHexes.map((hex, idx) => {
          const [r, g, b] = parseHexRgb(hex);
          const t = fx.colorHexes.length === 1 ? 0 : idx / (fx.colorHexes.length - 1);
          return `${fmtNum(t)} ${fmtNum(r / 255)} ${fmtNum(g / 255)} ${fmtNum(b / 255)} 0`;
        });
        if (stops.length === 1) stops.push(stops[0].replace(/^0 /, '1 '));
        lines.push(`      <Item class="Trail" referent="${allocRef()}">`);
        lines.push('        <Properties>');
        lines.push(`          <string name="Name">${escapeXml(fx.name)}</string>`);
        lines.push(`          <Ref name="Attachment0">${attARef}</Ref>`);
        lines.push(`          <Ref name="Attachment1">${attBRef}</Ref>`);
        lines.push(`          <ColorSequence name="Color">${stops.join(' ')} </ColorSequence>`);
        lines.push(`          <float name="Lifetime">${fmtNum(fx.lifetime)}</float>`);
        lines.push('          <float name="LightEmission">0.75</float>');
        lines.push('        </Properties>');
        lines.push('      </Item>');
      }
    }

    lines.push('    </Item>');
  }

  const primaryPartRef = plan.modelPrimaryPart ? partRefByName.get(plan.modelPrimaryPart.name) : undefined;
  const primaryPartCF = plan.modelPrimaryPart ? partCFrame(plan.modelPrimaryPart) : IDENTITY_CFRAME;

  for (const fx of plan.rig.effects) {
    if (fx.type === 'Highlight') {
      const [or, og, ob] = parseHexRgb(fx.outlineColorHex);
      const [fr, fg, fb] = parseHexRgb(fx.fillColorHex);
      lines.push(`    <Item class="Highlight" referent="${allocRef()}">`);
      lines.push('      <Properties>');
      lines.push(`        <string name="Name">${escapeXml(fx.name)}</string>`);
      lines.push(`        <Color3 name="OutlineColor"><R>${fmtNum(or / 255)}</R><G>${fmtNum(og / 255)}</G><B>${fmtNum(ob / 255)}</B></Color3>`);
      lines.push(`        <Color3 name="FillColor"><R>${fmtNum(fr / 255)}</R><G>${fmtNum(fg / 255)}</G><B>${fmtNum(fb / 255)}</B></Color3>`);
      lines.push(`        <float name="FillTransparency">${fmtNum(fx.fillTransparency)}</float>`);
      lines.push(`        <float name="OutlineTransparency">${fmtNum(fx.outlineTransparency)}</float>`);
      lines.push('      </Properties>');
      lines.push('    </Item>');
    } else if (fx.type === 'GroundAura') {
      const auraHex = fx.colorHexes[0] ?? '#ffffff';
      const auraRef = allocRef();
      const auraCF: CFrameValue = {
        pos: [0, 0.04, 0],
        // Rotate 90deg around Z so Cylinder's X axis becomes vertical (flat disc on Y=0)
        rot: [0, -1, 0, 1, 0, 0, 0, 0, 1],
      };
      const diam = fx.radius * 2;
      lines.push(`    <Item class="Part" referent="${auraRef}">`);
      lines.push('      <Properties>');
      lines.push(`        <string name="Name">${escapeXml(fx.name)}</string>`);
      lines.push('        <token name="shape">2</token>');
      emitCoordFrame(lines, 'CFrame', auraCF, '        ');
      lines.push(`        <Vector3 name="size"><X>0.06</X><Y>${fmtNum(diam)}</Y><Z>${fmtNum(diam)}</Z></Vector3>`);
      lines.push(`        <Color3uint8 name="Color3uint8">${color3uint8(auraHex)}</Color3uint8>`);
      lines.push('        <token name="Material">288</token>');
      lines.push('        <float name="Transparency">0.55</float>');
      lines.push('        <bool name="Anchored">false</bool>');
      lines.push('        <bool name="CanCollide">false</bool>');
      lines.push('        <bool name="CanTouch">false</bool>');
      lines.push('        <bool name="CanQuery">false</bool>');
      lines.push('        <bool name="CastShadow">false</bool>');
      lines.push('        <bool name="Massless">true</bool>');
      lines.push('      </Properties>');
      if (primaryPartRef) {
        const c0 = cframeToObjectSpace(primaryPartCF, auraCF);
        emitJointItem(lines, 'Weld', allocRef(), 'RigWeld', c0, IDENTITY_CFRAME, primaryPartRef, auraRef, '      ');
      }
      lines.push('    </Item>');
    } else if (fx.type === 'OrbitRing') {
      const targetPart = plan.partByName.get(fx.part) ?? plan.modelPrimaryPart;
      const targetRef = targetPart ? partRefByName.get(targetPart.name) : primaryPartRef;
      const targetCF = targetPart ? partCFrame(targetPart) : primaryPartCF;
      const tiltRad = (fx.tilt * Math.PI) / 180;
      const cosT = Math.cos(tiltRad);
      const sinT = Math.sin(tiltRad);
      const shapeToken = fx.shape === 'orb' ? 0 : 1; // 0=Ball, 1=Block
      const itemSize = fx.shape === 'ring' ? 0.34 : 0.24;

      lines.push(`    <Item class="Folder" referent="${allocRef()}">`);
      lines.push('      <Properties>');
      lines.push(`        <string name="Name">${escapeXml(fx.name)}</string>`);
      lines.push('      </Properties>');
      for (let i = 0; i < fx.count; i++) {
        const angle = (i / fx.count) * Math.PI * 2;
        const lx = Math.cos(angle) * fx.radius;
        const lz = Math.sin(angle) * fx.radius;
        const rx = lx * cosT;
        const ry = lx * sinT;
        const orbPos: [number, number, number] = [
          targetCF.pos[0] + rx,
          targetCF.pos[1] + ry,
          targetCF.pos[2] + lz,
        ];
        const orbCF: CFrameValue = { pos: orbPos, rot: IDENTITY_MAT3 };
        const orbRef = allocRef();
        const hex = fx.colorHexes[i % fx.colorHexes.length] ?? '#ffffff';
        lines.push(`      <Item class="Part" referent="${orbRef}">`);
        lines.push('        <Properties>');
        lines.push(`          <string name="Name">${escapeXml(`${fx.name}_${i + 1}`)}</string>`);
        lines.push(`          <token name="shape">${shapeToken}</token>`);
        emitCoordFrame(lines, 'CFrame', orbCF, '          ');
        lines.push(`          <Vector3 name="size"><X>${fmtNum(itemSize)}</X><Y>${fmtNum(itemSize)}</Y><Z>${fmtNum(itemSize)}</Z></Vector3>`);
        lines.push(`          <Color3uint8 name="Color3uint8">${color3uint8(hex)}</Color3uint8>`);
        lines.push('          <token name="Material">288</token>');
        lines.push('          <float name="Transparency">0.2</float>');
        lines.push('          <bool name="Anchored">false</bool>');
        lines.push('          <bool name="CanCollide">false</bool>');
        lines.push('          <bool name="CanTouch">false</bool>');
        lines.push('          <bool name="CanQuery">false</bool>');
        lines.push('          <bool name="CastShadow">false</bool>');
        lines.push('          <bool name="Massless">true</bool>');
        lines.push('        </Properties>');
        if (targetRef) {
          const c0 = cframeToObjectSpace(targetCF, orbCF);
          emitJointItem(lines, 'Weld', allocRef(), 'RigWeld', c0, IDENTITY_CFRAME, targetRef, orbRef, '        ');
        }
        lines.push('      </Item>');
      }
      lines.push('    </Item>');
    }
  }

  lines.push('  </Item>');
  lines.push('</roblox>');
  lines.push('');

  return lines.join('\n');
}
