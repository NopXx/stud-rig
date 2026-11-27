import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { exportLuau } from '../src/core/export/luau';
import { exportRbxmx } from '../src/core/export/rbxmx';
import { lintRig } from '../src/core/lints';
import { resolveRig } from '../src/core/resolve';
import { zRigSpec, type RigSpec } from '../src/core/schema';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const BUTTER_BUNNY_PATH = path.join(REPO_ROOT, 'examples', 'butter_bunny', 'rig.json');
const RIG_BUILDER_PATH = path.join(REPO_ROOT, 'luau', 'RigBuilder.luau');

function loadButterBunnySpec(): RigSpec {
  const raw = fs.readFileSync(BUTTER_BUNNY_PATH, 'utf8');
  return zRigSpec.parse(JSON.parse(raw));
}

function makeRotatedSpec(): RigSpec {
  return zRigSpec.parse({
    version: 1,
    meta: {
      name: 'RotatedTestRig',
      idea: 'export math test',
      preset: 'avian',
      targetHeight: 3,
      symmetric: true,
    },
    palette: {
      PRIMARY: '#ff8040',
      GLOW: '#00ffcc',
      'bad-key': '#123456',
    },
    bones: [
      { name: 'Body', parent: null, pivot: [0, 1.5, 0] },
      { name: 'WingR', parent: 'Body', pivot: [0.5, 1.8, 0] },
      { name: 'WingL', parent: 'Body', pivot: [-0.5, 1.8, 0], mirrorOf: 'WingR' },
    ],
    parts: [
      {
        name: 'Body',
        bone: 'Body',
        size: [1, 1, 2],
        pos: [0, 1.5, 0],
        rot: [0, 90, 0],
        color: 'PRIMARY',
        studs: true,
      },
      {
        name: 'Fin',
        bone: 'Body',
        size: [0.2, 0.5, 0.8],
        pos: [0, 2.25, 0],
        rot: [15, 0, 0],
        color: 'GLOW',
        shape: 'Wedge',
        material: 'Neon',
        transparency: 0.25,
      },
      {
        name: 'WingR',
        bone: 'WingR',
        size: [1.0, 0.2, 0.6],
        pos: [1.0, 1.8, 0],
        rot: [0, 0, 0],
        color: 'bad-key',
      },
    ],
  });
}

describe('examples/butter_bunny/rig.json', () => {
  it('parses cleanly, uses mirror/mirrorOf, resolves to >= 90 parts and 6 Motor6D joints, and passes lintRig with 0 errors', () => {
    const spec = loadButterBunnySpec();

    expect(spec.parts.some((p) => p.mirror)).toBe(true);
    expect(spec.bones.some((b) => b.mirrorOf !== undefined)).toBe(true);

    const resolved = resolveRig(spec);
    expect(resolved.parts.length).toBeGreaterThanOrEqual(90);
    expect(resolved.parts).toHaveLength(104);

    const motorBones = resolved.bones.filter((b) => b.parent !== null && b.primaryPart !== null);
    expect(motorBones).toHaveLength(6);

    const report = lintRig(spec, resolved);
    expect(report.ok).toBe(true);
    expect(report.errors).toBe(0);
    expect(report.warnings).toBe(0);
  });
});

describe('exportRbxmx', () => {
  it('emits valid Roblox XML for ButterBunny with 6 Motor6Ds, Welds (no WeldConstraint), TopSurface=3 on studs, and Body PivotOffset', () => {
    const spec = loadButterBunnySpec();
    const xml = exportRbxmx(spec);

    expect(xml).toContain('<roblox version="4">');
    expect(xml).toContain('</roblox>');
    expect(xml).toContain('<string name="Name">ButterBunnyRig</string>');

    // All 6 expected Motor6D joints
    for (const joint of ['LegFL', 'LegFR', 'LegBL', 'LegBR', 'HeadJoint', 'TailJoint']) {
      expect(xml).toMatch(
        new RegExp(`<Item class="Motor6D"[^>]*>[\\s\\S]*?<string name="Name">${joint}</string>`),
      );
    }

    // Welds only, never WeldConstraint (97 welds + 6 Motor6Ds for 104 parts)
    expect(xml).toContain('<Item class="Weld"');
    expect(xml.match(/<Item class="Weld" /g)).toHaveLength(97);
    expect(xml.match(/<Item class="Motor6D" /g)).toHaveLength(6);
    expect(xml).not.toContain('WeldConstraint');

    // Studded Body has TopSurface=3 and Material=256 (Plastic)
    const bodyMatch = xml.match(
      /<Item class="Part" referent="(RBX\d+)">\s*<Properties>\s*<string name="Name">Body<\/string>[\s\S]*?<\/Properties>/,
    );
    expect(bodyMatch).not.toBeNull();
    const bodyRef = bodyMatch![1];
    const bodyProps = bodyMatch![0];

    expect(xml).toContain(`<Ref name="PrimaryPart">${bodyRef}</Ref>`);
    expect(bodyProps).toContain('<token name="TopSurface">3</token>');
    expect(bodyProps).toContain('<token name="BottomSurface">0</token>');
    expect(bodyProps).toContain('<token name="Material">256</token>');
    expect(bodyProps).toContain('<CoordinateFrame name="PivotOffset">');
    // Body pos is [0, 1.35, 0.05] with identity rot -> PivotOffset has Y=-1.35, Z=-0.05
    expect(bodyProps).toMatch(
      /<CoordinateFrame name="PivotOffset">[\s\S]*?<X>0<\/X>[\s\S]*?<Y>-1\.35<\/Y>[\s\S]*?<Z>-0\.05<\/Z>/,
    );

    // Non-studded PawFR has TopSurface=0 and Material=272 (SmoothPlastic)
    const pawMatch = xml.match(
      /<Item class="Part" referent="RBX\d+">\s*<Properties>\s*<string name="Name">PawFR<\/string>[\s\S]*?<\/Properties>/,
    );
    expect(pawMatch).not.toBeNull();
    expect(pawMatch![0]).toContain('<token name="TopSurface">0</token>');
    expect(pawMatch![0]).toContain('<token name="Material">272</token>');

    // Verify all referent IDs are unique and all <Ref> targets exist
    const referents = [...xml.matchAll(/referent="(RBX\d+)"/g)].map((m) => m[1]);
    expect(new Set(referents).size).toBe(referents.length);
    const refSet = new Set(referents);
    for (const refMatch of xml.matchAll(/<Ref name="(?:PrimaryPart|Part0|Part1)">(RBX\d+)<\/Ref>/g)) {
      expect(refSet.has(refMatch[1])).toBe(true);
    }
  });

  it('handles Color3uint8, Neon material (288), WedgePart, rotated C0/C1, and Body.PivotOffset inverse', () => {
    const spec = makeRotatedSpec();
    const xml = exportRbxmx(spec);

    // PRIMARY #ff8040 -> 0xFFff8040 >>> 0 = 4294934592
    expect(xml).toContain('<Color3uint8 name="Color3uint8">4294934592</Color3uint8>');
    // GLOW #00ffcc -> 0xFF00ffcc >>> 0 = 4278255564
    expect(xml).toContain('<Color3uint8 name="Color3uint8">4278255564</Color3uint8>');
    expect(xml).toContain('<Item class="WedgePart"');
    expect(xml).toContain('<token name="Material">288</token>');
    expect(xml).toContain('<float name="Transparency">0.25</float>');
    expect(xml).toContain('<string name="Name">WingJointR</string>');
    expect(xml).toContain('<string name="Name">WingJointL</string>');

    // Body at pos=[0, 1.5, 0], rot=[0, 90, 0] -> Body^-1 has pos=[0, -1.5, 0] and R^T
    const bodyMatch = xml.match(
      /<Item class="Part" referent="RBX\d+">\s*<Properties>\s*<string name="Name">Body<\/string>[\s\S]*?<\/Properties>/,
    );
    expect(bodyMatch).not.toBeNull();
    expect(bodyMatch![0]).toMatch(
      /<CoordinateFrame name="PivotOffset">[\s\S]*?<X>0<\/X>[\s\S]*?<Y>-1\.5<\/Y>[\s\S]*?<Z>0<\/Z>[\s\S]*?<R00>0<\/R00>[\s\S]*?<R02>-1<\/R02>[\s\S]*?<R20>1<\/R20>/,
    );

    // WingJointR at pivot [0.5, 1.8, 0] relative to Body(pos=[0,1.5,0], rot=[0,90,0]):
    // delta = [0.5, 0.3, 0], R_body^T * delta = [0, 0.3, 0.5]
    const motorMatch = xml.match(
      /<Item class="Motor6D" referent="RBX\d+">\s*<Properties>\s*<string name="Name">WingJointR<\/string>[\s\S]*?<\/Properties>/,
    );
    expect(motorMatch).not.toBeNull();
    expect(motorMatch![0]).toMatch(
      /<CoordinateFrame name="C0">[\s\S]*?<X>0<\/X>[\s\S]*?<Y>0\.3<\/Y>[\s\S]*?<Z>0\.5<\/Z>/,
    );
    // WingR is at [1.0, 1.8, 0] identity rot -> C1 = pivot - wingPos = [-0.5, 0, 0]
    expect(motorMatch![0]).toMatch(
      /<CoordinateFrame name="C1">[\s\S]*?<X>-0\.5<\/X>[\s\S]*?<Y>0<\/Y>[\s\S]*?<Z>0<\/Z>/,
    );
  });

  it('orders out-of-order multi-level bones with empty intermediate bones, inline hex colors, and escapes XML', () => {
    const spec = zRigSpec.parse({
      version: 1,
      meta: {
        name: 'Fish & <Frog>',
        idea: 'hierarchy edge cases',
        preset: 'custom',
        targetHeight: 2,
        symmetric: false,
      },
      palette: {},
      bones: [
        { name: 'Tip', parent: 'Neck', pivot: [0, 1.8, -0.5] },
        { name: 'Neck', parent: 'Torso', pivot: [0, 1.4, -0.2] },
        { name: 'Torso', parent: null, pivot: [0, 0.8, 0] },
      ],
      parts: [
        { name: 'Torso', bone: 'Torso', size: [1, 1, 1], pos: [0, 0.8, 0], color: '#112233' },
        { name: 'Crest<1>', bone: 'Tip', size: [0.4, 0.4, 0.4], pos: [0, 1.9, -0.6], color: '#445566' },
      ],
    });

    const xml = exportRbxmx(spec);
    expect(xml).toContain('<string name="Name">Fish &amp; &lt;Frog&gt;</string>');
    expect(xml).toContain('<string name="Name">Crest&lt;1&gt;</string>');
    expect(xml).toContain('<string name="Name">Tip</string>');
    // Tip's Motor6D skips empty Neck and binds Part0=Torso (RBX1), Part1=Crest<1> (RBX2)
    const tipMotor = xml.match(
      /<Item class="Motor6D"[^>]*>\s*<Properties>\s*<string name="Name">Tip<\/string>[\s\S]*?<\/Properties>/,
    );
    expect(tipMotor).not.toBeNull();
    expect(tipMotor![0]).toContain('<Ref name="Part0">RBX1</Ref>');
    expect(tipMotor![0]).toContain('<Ref name="Part1">RBX2</Ref>');

    const luau = exportLuau(spec);
    expect(luau).toContain('rgb(17, 34, 51)');
    expect(luau).toContain('rgb(68, 85, 102)');
    expect(luau).toContain('B.motor("Tip", torso, crest_1_, V(0, 1.8, -0.5))');
    // Torso declared before Crest<1> despite child-first bone array
    expect(luau.indexOf('local torso =')).toBeLessThan(luau.indexOf('local crest_1_ ='));
  });
});

describe('exportLuau', () => {
  it('emits named rgb(...) palette locals and B.blk/B.weld/B.motor/B.finish calls', () => {
    const spec = loadButterBunnySpec();
    const luau = exportLuau(spec);

    expect(luau).toContain('rgb(');
    expect(luau).toContain('local CREAM = rgb(245, 224, 181)');
    expect(luau).toContain('B.blk(');
    expect(luau).toContain('B.weld(');
    expect(luau).toContain('B.motor(');
    expect(luau).toContain('B.finish(');
    expect(luau).toContain('"HeadJoint"');
    expect(luau).toContain('"TailJoint"');
    expect(luau).toContain('"LegFL"');
    expect(luau).not.toContain('ChangeHistoryService:TryBeginRecording');
    expect(luau).not.toContain('WeldConstraint');
  });

  it('wraps execution in ChangeHistoryService:TryBeginRecording when standalone: true and supports Wedge/parentExpr', () => {
    const spec = makeRotatedSpec();
    const luau = exportLuau(spec, {
      standalone: true,
      parentExpr: 'game:GetService("ServerStorage").DecorLibrary',
    });

    expect(luau).toContain('ChangeHistoryService:TryBeginRecording');
    expect(luau).toContain('ChangeHistoryService:FinishRecording');
    expect(luau).toContain('game:GetService("ServerStorage").DecorLibrary');
    expect(luau).toContain('B.wedge(');
    expect(luau).toContain('Enum.Material.Neon');
    expect(luau).toContain('CFrame.fromOrientation(');
    // Should sanitize 'bad-key' to a valid identifier
    expect(luau).toMatch(/local _?bad_key = rgb\(18, 52, 86\)/);
    // Standalone script should be self-contained (no external require)
    expect(luau).not.toMatch(/\brequire\s*\(/);
  });
});

describe('luau/RigBuilder.luau', () => {
  it('defines RigBuilder.new, blk, wedge, weld, motor, finish, and validate', () => {
    const src = fs.readFileSync(RIG_BUILDER_PATH, 'utf8');
    expect(src).toContain('RigBuilder.new');
    expect(src).toContain('B.blk');
    expect(src).toContain('B.wedge');
    expect(src).toContain('B.weld');
    expect(src).toContain('B.motor');
    expect(src).toContain('B.finish');
    expect(src).toContain('RigBuilder.validate');
    expect(src).toContain('PivotOffset');
  });
});
