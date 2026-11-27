# stud-rig

Lightweight toolkit for authoring, previewing, animating, and exporting **Roblox Style L** (tiered voxel-plush + stud + `Motor6D` rigged) 3D models from a text description and optional reference images.

- **Idea-first authoring:** Build symmetric or asymmetric rigs via MCP tools or JSON (`RigSpec` v1) with automatic `X = 0` bone/part mirroring.
- **Roblox-native geometry & joints:** `+Y` up, `-Z` forward, `+X` right, feet grounded at `Y = 0`, `Motor6D` articulation + `Weld` sub-parts (never `WeldConstraint`), and origin `PivotOffset`.
- **Interactive Three.js Web Preview:** Live WebSocket reload, procedural tiled stud textures, custom `Wedge` geometry, 5 camera presets (`3/4`, `Front`, `Side`, `Back`, `Top`), toggleable bone pivots, `NodeAnim` playback (`Rest`, `Idle`, `Hop`, `Gallop`, `Attack`, `Stun`), and manual `RX/RY/RZ` joint posing.
- **Deterministic QA & CPU Snapshots:** Geometric lints (`feet_grounding`, `rig_hierarchy`, `z_fighting`, `floating_part`, `leg_clearance`, `stud_coverage`) and offscreen PNG turnaround/posed renders via `sharp`.
- **Dual Roblox Exports:** Emits `.rbxmx` XML models and readable `RigBuilder.luau` scripts (standalone Studio-ready or module-backed).

---

## Setup

Requires Node.js >= 20.

```bash
cd /path/to/stud-rig
npm install
npm run build:web
npm test
npm run typecheck
```

`npm run build:web` compiles `web/` into `dist/web/`, which the preview HTTP/WebSocket server serves automatically.

---

## ButterBunnyRig Quickstart

Validate, render, export, and inspect the bundled 104-part reference rig ([`examples/butter_bunny/rig.json`](examples/butter_bunny/rig.json)):

```bash
# 1. Validate hierarchy, grounding, z-fighting, and leg clearance
node bin/cli.mjs validate examples/butter_bunny/rig.json

# 2. Render a 2x2 turnaround contact sheet and a posed Gallop frame
node bin/cli.mjs render examples/butter_bunny/rig.json --view sheet -o .runtime/bunny_sheet.png
node bin/cli.mjs render examples/butter_bunny/rig.json --view side --clip gallop --t 0.25 -o .runtime/bunny_gallop.png

# 3. Export .rbxmx and RigBuilder .luau (add --standalone for inline Studio execution)
node bin/cli.mjs export examples/butter_bunny/rig.json --out-dir .runtime/smoke_export

# 4. Launch the interactive Three.js Web Preview (opens at http://127.0.0.1:5180/?project=ButterBunnyRig)
node bin/cli.mjs preview examples/butter_bunny/rig.json
```

---

## CLI Usage

```text
node bin/cli.mjs validate <file.json>
node bin/cli.mjs render <file.json> [--view sheet] [--clip rest] [--t 0] [--size 512] -o <out.png>
node bin/cli.mjs export <file.json> [--out-dir exports/] [--standalone]
node bin/cli.mjs preview [project|file.json] [--port 5180]
```

- `--view`: `sheet | front | side | back | top | threequarter_front | threequarter_back`
- `--clip`: `rest | idle | hop | gallop | attack | stun`

---

## MCP Registration (Antigravity & Claude Code)

`bin/mcp.mjs` runs an MCP stdio server alongside the live HTTP/WebSocket preview server (default port `5180`, auto-incrementing if busy). All logs go to `stderr` so `stdout` stays clean JSON-RPC.

### Claude Code (`~/.claude.json` or project `.mcp.json`)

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

### Antigravity / Generic MCP Client

Register `command: "node"` with `args: ["/abs/path/to/stud-rig/bin/mcp.mjs"]` and optional environment variables:

- `STUD_RIG_PROJECTS_DIR`: override project workspace root (defaults to `<repo>/projects`).
- `STUD_RIG_PORT`: preferred preview port (defaults to `5180`; set `0` for ephemeral).

### Skill Discovery

- Canonical AI skill: [`skills/stud-rig/SKILL.md`](skills/stud-rig/SKILL.md)
- Claude Code symlink: `.claude/skills/stud-rig` -> `../../skills/stud-rig`

### MCP Tools

| Tool | Purpose |
|---|---|
| `rig_open` | Create or open `projects/<name>/rig.json` with preset skeleton (`quadruped`, `biped`, `avian`, `custom`) |
| `rig_set` | Replace full `RigSpec`, snapshot `history/rNNNNN.json`, broadcast WS reload, return lints |
| `rig_patch` | Atomic batch edits (`addPart`, `updatePart`, `deletePart`, `setBone`, `setPalette`, `undo`) |
| `rig_ref` | Attach (`add`), `remove`, or `list` reference images in `projects/<name>/refs/` |
| `rig_render` | Return PNG turnaround sheet or single view (optionally posed at `clip` + `t`) |
| `rig_validate` | Return lint diagnostics, resolved bounds, weld count, and `Motor6D` joint table |
| `rig_export` | Write `exports/<name>.rbxmx` and `.luau`; optional `include_luau: true` for standalone Luau |

---

## Architecture Overview

```text
stud-rig/
├── bin/
│   ├── mcp.mjs              # MCP stdio entrypoint
│   └── cli.mjs              # CLI (validate | render | export | preview)
├── src/
│   ├── core/                # Pure TypeScript shared by Node & browser
│   │   ├── schema.ts        # Zod RigSpec v1 + preset bone templates
│   │   ├── math.ts          # Vec3, row-major Mat3, YXZ Euler, part AABB
│   │   ├── resolve.ts       # Mirror expansion across X=0, primary parts, bounds
│   │   ├── lints.ts         # Hierarchy, grounding, z-fighting, floating, leg clearance
│   │   ├── anim.ts          # NodeAnim clips (rest, idle, hop, gallop, attack, stun) + FK
│   │   ├── raster.ts        # CPU z-buffered PNG renderer via sharp
│   │   └── export/
│   │       ├── common.ts    # Topological bone plan, Weld/Motor6D edge extraction, CFrame math
│   │       ├── rbxmx.ts     # Roblox XML (.rbxmx) exporter
│   │       └── luau.ts      # Readable RigBuilder Luau exporter (module & standalone)
│   └── server/
│       ├── store.ts         # Atomic persistence, numbered history/undo, refs, exports
│       ├── http.ts          # REST API (/api/projects, /api/project/:name, /ref, /export) + WS + static dist/web/
│       └── mcp.ts           # MCP tool registrations
├── web/                     # Vite + Three.js 3D Preview UI
│   ├── index.html & style.css
│   ├── viewport.ts          # Three.js scene, procedural CanvasTexture studs, Block/Wedge, OrbitControls, bone gizmos
│   ├── anim-bar.ts          # Clip selector, Play/Pause, speed, per-bone RX/RY/RZ sliders
│   ├── panels.ts            # Checks (lintRig + stats), Outliner tree, Reference overlay/side-by-side, Export
│   └── main.ts              # Project fetching, query selection, WebSocket live reload
├── luau/
│   └── RigBuilder.luau      # Reusable Roblox Studio ModuleScript + RigBuilder.validate()
├── skills/stud-rig/SKILL.md # Style L modeling workflow for AI agents
├── examples/butter_bunny/   # Reference 104-part Style L creature rig
└── tests/                   # Vitest unit & integration suite
```

---

## Importing Exports into Roblox Studio

1. **`.rbxmx` file:** Drag-and-drop or *Model -> Insert from File...* `exports/<name>.rbxmx` into `Workspace`.
2. **Standalone `.luau`:** Click **Copy .luau** in the Web Preview's Export tab (or pass `include_luau: true` in `rig_export` / `--standalone` in CLI) and run in Studio Command Bar or via Roblox Studio MCP `execute_luau` (includes inline `RigBuilder` + `ChangeHistoryService` undo support).
3. **Module-backed `.luau`:** Place [`luau/RigBuilder.luau`](luau/RigBuilder.luau) in `ServerStorage.RigBuilder` and run non-standalone `.luau` exports cleanly across multiple rigs.
