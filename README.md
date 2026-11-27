<div align="center">

# stud-rig

**Build, animate, and export blocky stud + `Motor6D` Roblox 3D rigs from a prompt — live in your browser.**

<p align="center">
  <a href="https://nodejs.org/"><img src="https://img.shields.io/badge/Node.js-%3E%3D20-339933.svg?logo=node.js&logoColor=white" height="20" alt="Node.js >= 20" /></a>
  <a href="https://www.typescriptlang.org/"><img src="https://img.shields.io/badge/TypeScript-5-3178C6.svg?logo=typescript&logoColor=white" height="20" alt="TypeScript 5" /></a>
  <a href="https://modelcontextprotocol.io/"><img src="https://img.shields.io/badge/MCP-Server-0ea5e9.svg" height="20" alt="MCP Server" /></a>
  <a href="https://threejs.org/"><img src="https://img.shields.io/badge/Three.js-Preview-000000.svg?logo=threedotjs&logoColor=white" height="20" alt="Three.js Preview" /></a>
  <a href="https://opensource.org/licenses/MIT"><img src="https://img.shields.io/badge/License-MIT-f59e0b.svg" height="20" alt="License: MIT" /></a>
</p>

<br />

![stud-rig Interactive 3D Web Preview](docs/images/preview_bunny.png)

*Interactive Three.js Web Preview with live WebSocket reload, Roblox top studs, `NodeAnim` playback, and real-time lint checks.*

</div>

---

## Showcase

Everything below is built from native Roblox `Part` (`Block`) and `WedgePart` (`Wedge`) primitives — no meshes, no local GPU, no external image-generation pipeline required.

<table>
  <tr>
    <td align="center" width="33%">
      <img src="docs/images/sheet_bunny.png" alt="Butter Bunny 4-view sheet" /><br />
      <strong>Butter Bunny</strong><br />
      <sub><code>quadruped</code> · 104 parts · 6 Motor6Ds</sub>
    </td>
    <td align="center" width="33%">
      <img src="docs/images/sheet_tortoise.png" alt="Pancake Tortoise 4-view sheet" /><br />
      <strong>Pancake Tortoise</strong><br />
      <sub><code>quadruped</code> · 84 parts · 6 Motor6Ds</sub>
    </td>
    <td align="center" width="33%">
      <img src="docs/images/sheet_cleaver.png" alt="Harvest Cleaver 4-view sheet" /><br />
      <strong>Harvest Cleaver</strong><br />
      <sub><code>weapon</code> · 43 parts · Grip at (0,0,0)</sub>
    </td>
  </tr>
</table>

---

## Features

- **Idea-First AI Authoring (MCP + Skill):** Describe a creature, weapon, or prop and let an AI agent (Antigravity or Claude Code) build it via structured MCP tools using `RigSpec` v1 with automatic `X = 0` bone/part mirroring (`mirror: true` and `bone.mirrorOf`).
- **Watch the Agent Build Live:** Open the Web Preview once and enable **Follow Agent** — every `rig_open`, `rig_set`, `rig_patch`, or direct `rig.json` edit triggers a live WebSocket reload, a floating **Live Toast** showing revision + part delta, and a **golden highlight flash** on newly added or edited parts.
- **Built-In `NodeAnim` Motion Tester:** Scrub and play `Rest`, `Idle`, `Hop`, `Gallop`, `Attack`, and `Stun` clips at 60fps — plus `moveStyle` / `attackStyle` overrides, custom `clips`, and manual `RX / RY / RZ` joint sliders — to verify limb clearance before opening Roblox Studio.
- **Live VFX & Agent-Configurable `effectStyle`:** Supports 6 VFX types (`GroundAura`, `OrbitRing`, `ParticleEmitter` with 8 sprite shapes, `Trail`, `PointLight`, `Highlight`), built-in presets (`prismatic`, `sparkling`, `precooked`, `electric`, `colossal`, `none`), and inline parametric `styles.effect` — previewed live at 60fps in Three.js and exported directly to `.rbxmx` & `.luau`.
- **Weapons, Props & 5-Stud Scale Ref:** Dedicated `weapon` preset (root `Handle` at `(0, 0, 0)` with golden grip ring gizmo) and `prop` preset (grounded at `Y = 0`), plus a one-click **`5u Ref`** toggle that places a translucent 5-stud Roblox avatar beside your model.
- **Deterministic Geometry & Rig Lints:** Automatically catches `z_fighting`, `feet_grounding`, `weapon_grip`, `floating_part`, `leg_clearance` (`< 1.2` studs along Z), and `rig_hierarchy` errors.
- **Offscreen CPU Snapshots:** Renders 2×2 turnaround sheets and posed animation frames to PNG via `sharp` with zero headless browser dependencies.
- **Dual Roblox Studio Exports:** Outputs ready-to-insert `.rbxmx` XML files (`Motor6D` + `Weld`, `TopSurface = Studs`, origin `PivotOffset`, and native VFX instances) and readable `RigBuilder.luau` scripts (module-backed or standalone with `ChangeHistoryService` undo).

<div align="center">
  <table>
    <tr>
      <td align="center" width="50%">
        <img src="docs/images/preview_vfx.png" alt="Prismatic Boar with live GroundAura, OrbitRing, ParticleEmitter, Highlight, and FX preset selector" /><br />
        <sub><strong>Live VFX Engine:</strong> <code>GroundAura</code>, <code>OrbitRing</code>, <code>ParticleEmitter</code>, <code>Trail</code>, <code>PointLight</code>, <code>Highlight</code> + live <code>FX: Auto</code> preset switcher.</sub>
      </td>
      <td align="center" width="50%">
        <img src="docs/images/preview_weapon.png" alt="Harvest Cleaver weapon preset with golden grip ring and 5u Ref avatar" /><br />
        <sub><strong>Weapon Preset &amp; Scale Ref:</strong> golden grip ring at <code>(0, 0, 0)</code> and 5-stud Roblox avatar silhouette (<code>5u Ref</code>).</sub>
      </td>
    </tr>
  </table>
</div>

---

## Quickstart (60 Seconds)

Requires **Node.js >= 20**.

```bash
git clone https://github.com/NopXx/stud-rig.git stud-rig
cd stud-rig
npm install
npm run build:web
```

Try the bundled 104-part reference rig ([`examples/butter_bunny/rig.json`](examples/butter_bunny/rig.json)):

```bash
# Validate geometry, grounding, z-fighting, and leg clearance
node bin/cli.mjs validate examples/butter_bunny/rig.json

# Render a 2x2 turnaround contact sheet and a posed Gallop frame
node bin/cli.mjs render examples/butter_bunny/rig.json --view sheet -o .runtime/bunny_sheet.png
node bin/cli.mjs render examples/butter_bunny/rig.json --view side --clip gallop --t 0.25 -o .runtime/bunny_gallop.png

# Export .rbxmx and RigBuilder .luau (add --standalone for Studio Command Bar / MCP)
node bin/cli.mjs export examples/butter_bunny/rig.json --out-dir .runtime/export

# Open the interactive Three.js Web Preview (http://127.0.0.1:5180)
node bin/cli.mjs preview examples/butter_bunny/rig.json
```

---

## MCP Setup (Antigravity & Claude Code)

`bin/mcp.mjs` starts an MCP stdio server alongside the live HTTP/WebSocket preview server (default port `5180`, auto-incrementing if busy). All logs write strictly to `stderr`.

### Claude Code (`~/.claude.json` or `.mcp.json`)

```json
{
  "mcpServers": {
    "stud-rig": {
      "command": "node",
      "args": ["/abs/path/to/stud-rig/bin/mcp.mjs"],
      "env": {
        "STUD_RIG_PORT": "5180"
      }
    }
  }
}
```

### Antigravity / Any MCP Client

Register `command: "node"` with `args: ["/abs/path/to/stud-rig/bin/mcp.mjs"]`.

Optional environment variables:
- `STUD_RIG_PORT` — preferred preview server port (default `5180`, set `0` for ephemeral).
- `STUD_RIG_PROJECTS_DIR` — override the project workspace directory (default `<repo>/projects`).

### AI Skill Discovery

- Canonical modeling skill: [`skills/stud-rig/SKILL.md`](skills/stud-rig/SKILL.md)
- Claude Code symlink: `.claude/skills/stud-rig` → `../../skills/stud-rig`

Once connected, prompt your agent:

> *"Build a blocky stud Pancake Tortoise about 2.8 studs tall using stud-rig."*

The agent opens a project, shares the live `previewUrl`, builds incrementally with live notes, renders 4-view + `Gallop` checks, and exports `.rbxmx` + `.luau`.

### MCP Tools

| Tool | Purpose |
|---|---|
| `rig_open` | Create or open `projects/<name>/rig.json` (`quadruped`, `biped`, `avian`, `weapon`, `prop`, `custom`) and return `previewUrl` |
| `rig_set` | Save full `RigSpec`, snapshot `history/rNNNNN.json`, broadcast live reload, return lints & resolved `effects` |
| `rig_patch` | Atomic batch edits (`addPart`, `updatePart`, `deletePart`, `setBone`, `setPalette`, `setMeta`, `setStyles`, `setEffects`, `undo`) with live toast `note` |
| `rig_ref` | Attach (`add`), `remove`, or `list` optional reference images for the Web Preview **Reference** tab |
| `rig_render` | Render PNG turnaround sheet or single view (optionally posed at `clip` + `t`) |
| `rig_validate` | Run all geometric & rig lints and return bounds, weld count, `Motor6D` joints, and resolved `effects` |
| `rig_export` | Write `exports/<name>.rbxmx` and `.luau` (pass `include_luau: true` for inline standalone Studio script) |

### Agent-Configurable Styles (`moveStyle`, `attackStyle`, `effectStyle`)

Agents can switch built-in presets or author custom parametric styles directly via `rig_patch` (`setMeta` + `setStyles`):

```json
[
  { "op": "setMeta", "meta": { "moveStyle": "boar_trot", "attackStyle": "charge", "effectStyle": "sakura_storm" } },
  {
    "op": "setStyles",
    "styles": {
      "effect": {
        "colors": ["#ff8fab", "#ffc2d1", "#fff0f3"],
        "particleShape": "sparkle",
        "particleRate": 36,
        "orbitRing": true,
        "orbitShape": "orb",
        "trail": true
      }
    }
  }
]
```

Built-in `effectStyle` presets: `none`, `prismatic`, `sparkling`, `precooked`, `electric`, `colossal`. Supported particle shapes: `sparkle`, `star`, `orb`, `shard`, `flame`, `smoke`, `ring`, `lightning`.

---

## CLI Reference

```text
node bin/cli.mjs validate <file.json>
node bin/cli.mjs render <file.json> [--view sheet] [--clip rest] [--t 0] [--size 512] -o <out.png>
node bin/cli.mjs export <file.json> [--out-dir exports/] [--standalone]
node bin/cli.mjs preview [project|file.json] [--port 5180]
```

- `--view`: `sheet | front | side | back | top | threequarter_front | threequarter_back`
- `--clip`: `rest | idle | hop | gallop | attack | stun`

---

## Importing into Roblox Studio

1. **`.rbxmx` file:** Drag-and-drop or use *Model → Insert from File...* on `exports/<name>.rbxmx` into `Workspace`.
2. **Standalone `.luau`:** Click **Copy .luau** in the Web Preview's **Export** tab (or use `rig_export { include_luau: true }` / `--standalone`) and run it in the Studio Command Bar or via Roblox Studio MCP `execute_luau` (includes inline `RigBuilder` + `ChangeHistoryService` undo).
3. **Reusable `RigBuilder.luau`:** Drop [`luau/RigBuilder.luau`](luau/RigBuilder.luau) into `ServerStorage.RigBuilder` to share one clean builder module across all non-standalone `.luau` exports.

---

## Architecture

```text
stud-rig/
├── bin/
│   ├── mcp.mjs              # MCP stdio entrypoint
│   └── cli.mjs              # CLI (validate | render | export | preview)
├── src/
│   ├── core/                # Pure TypeScript shared by Node & browser
│   │   ├── schema.ts        # Zod RigSpec v1 + preset bone templates
│   │   ├── math.ts          # Vec3, row-major Mat3, YXZ Euler, part AABB
│   │   ├── resolve.ts       # X=0 mirror expansion, primary parts, bounds
│   │   ├── lints.ts         # Hierarchy, grounding, weapon grip, z-fighting, clearance
│   │   ├── anim.ts          # NodeAnim pose solver (6 clips) + hierarchical FK
│   │   ├── effects.ts       # EffectStyle registry, built-in presets & parametric VFX
│   │   ├── raster.ts        # Offscreen CPU z-buffered PNG renderer via sharp
│   │   └── export/          # .rbxmx XML & RigBuilder Luau exporters (parts, joints, VFX)
│   └── server/              # Store (history/undo/refs), HTTP/WS + fs.watch, MCP server
├── web/                     # Vite + Three.js 3D Preview UI (Follow Agent, VFX, 5u Ref, Grip Ring)
├── luau/RigBuilder.luau     # Reusable Roblox Studio ModuleScript + validate()
├── skills/stud-rig/SKILL.md # AI agent modeling guide
├── examples/butter_bunny/   # Bundled 104-part blocky stud creature rig
└── tests/                   # Vitest unit & integration test suite
```

---

## Development

```bash
npm test          # Run all Vitest suites
npm run typecheck # Strict TypeScript check across src/, web/, and tests/
npm run build:web # Build Three.js preview UI into dist/web/
```

---

## License

[MIT](LICENSE). Not affiliated with Roblox Corporation.
