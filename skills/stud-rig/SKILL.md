---
name: stud-rig
description: Build Roblox Style L (tiered voxel-plush + stud + Motor6D rigged) 3D models from a text idea or optional reference image, test NodeAnim animations, and export .rbxmx + RigBuilder Luau.
---

# `stud-rig` — Style L Creature & Prop Modeling Guide

Use `stud-rig` MCP tools (or CLI) to build clean, Roblox-native Style L rigs (`+Y` up, `-Z` forward, `+X` right, feet grounded at `Y = 0`, `1 unit = 1 stud`) ready for `NodeAnim` and Roblox Studio.

## Coordinate & Hierarchy Rules
- **Orientation:** Model faces `-Z`; model's right side is `+X`; symmetric rigs sit centered at `X = 0`; lowest geometry rests at `Y = 0` (tolerance `±0.05`).
- **Bones & Mirroring:**
  - Author right-side (`+X`) limbs in right bones (`LegFR`, `LegBR`, `WingR`, `ArmR`) and let `mirrorOf` (`LegFL` -> `LegFR`, `LegBL` -> `LegBR`) auto-generate left parts. Never author parts directly inside a `mirrorOf` bone.
  - For paired parts inside a shared bone (`Body`, `Head`), author the `+X` side with `"mirror": true` (e.g., `EyeR` -> `EyeL`, `CheekR` -> `CheekL`, `FlankR` -> `FlankL`).
  - Keep front/back leg pivots separated along `Z` by at least `1.2` studs (`leg_clearance`) so `Gallop` strides clear cleanly.
- **Joints (`RigBuilder` contract):** Child bones attach via `Motor6D` (preset `Head` -> `HeadJoint`, `Tail` -> `TailJoint`, `WingL/R` -> `WingJointL/R`, `Leg*` -> `Leg*`); secondary parts inside a bone attach to its primary part via `Weld` (never `WeldConstraint`).

---

## Step-by-Step Modeling Workflow

### 1. Open Project (+ Share Live Preview URL)
- Call `rig_open(name, idea, preset="quadruped"|"biped"|"avian"|"custom", targetHeight, symmetric=true)`.
- **Share `previewUrl` with the user immediately** (e.g. `http://127.0.0.1:5180/?project=<name>`) so they can open it in their browser and watch the rig assemble live with golden part-highlight flashes and live build notes.
- If the user provided concept art, attach it with `rig_ref(action="add", file="/abs/path/ref.png", label="Concept")` so it appears in the live Web Preview (`previewUrl`).
- Build in **visible incremental stages** (`rig_set` blockout → `rig_patch` body rounding → `rig_patch` face → `rig_patch` theme props) and always pass a short descriptive `note` on every `rig_patch` call so the live toast narrates each step.

### 2. Blockout (`rig_set`)
Define a cohesive `palette` (`BASE`, `BASE_L`, `BASE_D`, `ACCENT`, `EYE`, `EYE_RIM`, `WHITE`, etc.), tune bone `pivot` positions, and block out the major silhouettes:
- `Body` (root bone, `primary: true`, `studs: true`) + `Head` + `Tail` + `LegFR` / `LegBR` (`primary: true`).
- Make sure lowest paw/toe bottom equals `Y = 0` (`pos.y - size.y * 0.5 == 0`) and adjacent bone parts connect within `0.02` studs (avoid `floating_part`).
- Check the returned `lint` summary immediately and eliminate any `error` (`feet_grounding`, `rig_hierarchy`, `z_fighting`).

### 3. 4-View Turnaround Check (`rig_render`)
- Call `rig_render(view="sheet", size=512)` to inspect `3/4 FRONT`, `FRONT`, `SIDE`, and `BACK`.
- Verify silhouette proportions, head-to-body ratio, leg stance width, and front-to-back spacing before adding micro-details.

### 4. Style L Tiered Voxel-Plush Detail Pass (`rig_patch`)
Transform the blocky blockout into a charming Style L voxel-plush model using atomic `rig_patch` batches (`setPalette`, `setBone`, `addPart`, `updatePart`, `deletePart`, `undo`):
- **Tiered rounding (no raw single-box silhouettes):** Step inward by `0.15–0.35` studs on top, bottom, flanks, rump, chest, and face (`BackMid`, `BackCrown`, `Belly`, `BellyLow`, `FlankR`, `FlankOuterR`, `Rump`, `RumpCap`, `FaceFront`, `Forehead`, `Chin`, `CheekPuffR`).
- **Stud discipline:** Set `studs: true` on broad structural top volumes (`Body`, `BackMid`, `BackCrown`, `Head`, `Forehead`, `TailTop`) and `studs: false` (`SmoothPlastic`) on eyes, noses, cheeks, paws, toes, collars, and delicate props.
- **Depth-staggered face (zero Z-fighting):** Offset overlapping facial layers forward in `-Z` by `0.02–0.05` studs so coplanar faces never overlap:
  - `FaceFront` -> `EyeRimR` -> `EyeR` -> `ShineAR` (upper-outer) & `ShineBR` (lower-inner)
  - `MuzzleR` + `Nose` + `MouthDot` + `CheekR` + `CheekGlowR`
- **Limbs & silhouette accents:** Add `LegCuff*`, `Paw*`, and `Toe*_In/Out` (keep bottoms at `Y = 0`). Use `"shape": "Wedge"` for sloped wings, ears, crests, horns, or tails, and `"material": "Neon"` sparingly for emissive accents.
- **Signature theme props:** Add 1–2 unmistakable silhouette details tied to the idea (e.g., toasted bread-slice ears, tilted melting butter pat, and 3-leaf herb sprig on `examples/butter_bunny/rig.json`).

### 5. `Gallop` Clearance & Motion Check
- Call `rig_render(view="side", clip="gallop", t=0.25, size=512)` (and `hop` / `attack` when relevant).
- Confirm front and back legs clear cleanly without clipping through each other or the belly, and check `previewUrl` in the browser to scrub all 6 clips (`Rest`, `Idle`, `Hop`, `Gallop`, `Attack`, `Stun`) and manual `RX/RY/RZ` joint sliders.

### 6. Validate, Export & Roblox Studio Verification (`rig_export`)
1. Run `rig_validate` and confirm `ok: true`, `errors: 0`, and expected `Motor6D` joints.
2. Call `rig_export(include_luau=true)` to write `exports/<name>.rbxmx` and `exports/<name>.luau`, plus get inline standalone Luau.
3. Import into Roblox Studio:
   - **Option A (`.rbxmx`):** *Insert from File...* `exports/<name>.rbxmx` into `Workspace`.
   - **Option B (Luau / Studio MCP):** Run the standalone Luau script via Roblox Studio `execute_luau` (or Command Bar; includes inline `RigBuilder` and `ChangeHistoryService` undo recording).
4. In Studio, verify with `RigBuilder.validate(model)` and capture a Studio viewport screenshot (`screen_capture`) to confirm `TopSurface = Studs`, `PrimaryPart` pivot at `(0, 0, 0)`, and clean `Motor6D` hierarchy.
