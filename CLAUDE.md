# CLAUDE.md — `stud-rig`

## Project Overview

`stud-rig` is a standalone TypeScript/Three.js toolkit and MCP server for building **Roblox Style L** (tiered voxel-plush + top-stud + `Motor6D` rigged) 3D models and exporting them to `.rbxmx` and `RigBuilder.luau`.

## Key Commands

```bash
npm test                                                # Run all Vitest unit + MCP + web helper suites
npm run typecheck                                       # TypeScript check across src/, web/, tests/, configs
npm run build:web                                       # Build Three.js preview UI into dist/web/
npm run dev:web                                         # Run Vite dev server (proxies /api to :5180)
node bin/cli.mjs validate examples/butter_bunny/rig.json
node bin/cli.mjs render examples/butter_bunny/rig.json --view sheet -o .runtime/sheet.png
node bin/cli.mjs export examples/butter_bunny/rig.json --out-dir .runtime/smoke_export
node bin/cli.mjs preview examples/butter_bunny/rig.json
```

## Architecture & Module Boundaries

- **Pure core (`src/core/`):** Must remain free of Node built-ins (except `src/core/raster.ts` which uses `sharp` server-side) so `schema.ts`, `math.ts`, `resolve.ts`, `lints.ts`, and `anim.ts` import directly into the browser bundle (`web/*.ts`).
- **Coordinate System (Roblox-native):** `+Y` up, `-Z` forward, `+X` right, `1 unit = 1 stud`, feet grounded at `Y = 0` (`±0.05` tolerance), symmetric models centered on `X = 0`.
- **YXZ Rotation Order:** `math.ts` `eulerYXZToMat3([rx, ry, rz])` computes `Ry(ry) * Rx(rx) * Rz(rz)` in degrees, matching Roblox `CFrame.fromOrientation` and Three.js `'YXZ'` order. `Mat3` is stored row-major `[m00..m22]`.
- **Mirroring:** `resolve.ts` mirrors parts automatically across `X = 0` either via `bone.mirrorOf` (negating `pos[0]`, `rot[1]`, `rot[2]` and swapping `R/L` tokens) or `part.mirror: true`. Never author parts inside a mirrored bone.
- **Joint Contract:** `export/common.ts` builds `Weld` edges within each bone (to `bone.primaryPart`) and `Motor6D` edges between parent/child bones (mapping preset `Head` -> `HeadJoint`, `Tail` -> `TailJoint`, `WingL/R` -> `WingJointL/R`). Never emit `WeldConstraint`.
- **Server & Storage (`src/server/`):**
  - `store.ts` manages `projects/<name>/` (`rig.json`, numbered `history/rNNNNN.json`, `refs/`, `exports/`).
  - `http.ts` serves `dist/web/` + REST `/api/projects`, `/api/project/:name`, `/api/project/:name/ref/:file`, `/api/project/:name/export/:fmt` + WebSocket `{ type: 'project_updated', project, action?, revision?, note?, changedParts?, timestamp }` + debounced `fs.watch` on `projects/` (with duplicate suppression after explicit MCP broadcasts).
  - `mcp.ts` exposes `rig_open` (returns `previewUrl` with `?project=<name>`), `rig_set`, `rig_patch`, `rig_ref`, `rig_render`, `rig_validate`, `rig_export`. Never log to `stdout` in MCP mode (`stderr` only).
- **Web UI (`web/`):** Built by `vite.config.ts` (`root: 'web'`, `outDir: '../dist/web'`).
  - `viewport.ts` creates procedural `CanvasTexture` studs (`size.x × size.z`), `BoxGeometry`, custom `Wedge` `BufferGeometry`, `OrbitControls`, camera presets (`3/4`, `front`, `side`, `back`, `top`), `Y = 0` grid, `-Z` front arrow, toggleable bone pivot spheres, and `flashParts()` golden highlight outlines on live edits.
  - `anim-bar.ts` drives `samplePose` + `applyPoseToParts` at 60fps across all 6 `ANIM_CLIPS` plus per-bone manual `RX/RY/RZ` sliders.
  - `panels.ts` provides `Checks` (`lintRig` + stats), `Outliner`, `Reference` (side-by-side & opacity overlay), and `Export` (`.rbxmx` download / `.luau` copy).
  - `main.ts` handles WebSocket live reload, `Follow Agent` auto-switching (`decideWsAction`), `diffChangedParts`, and the floating `live-toast` activity banner.

## MCP Registration & AI Skill

- Register stdio MCP command: `node /Users/nopxx/Desktop/vibe-code/stud-rig/bin/mcp.mjs` (optional env `STUD_RIG_PORT`, `STUD_RIG_PROJECTS_DIR`).
- Modeling skill: `skills/stud-rig/SKILL.md` (symlinked at `.claude/skills/stud-rig`).

## ButterBunnyRig Quickstart

```bash
node bin/cli.mjs validate examples/butter_bunny/rig.json
node bin/cli.mjs preview examples/butter_bunny/rig.json
```
