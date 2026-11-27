import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';
import { exportLuau } from '../core/export/luau';
import { exportRbxmx } from '../core/export/rbxmx';
import { resolveRig } from '../core/resolve';
import {
  createEmptySpec,
  zCustomAttackParams,
  zCustomEffectParams,
  zCustomMoveParams,
  zPartMaterial,
  zPartShape,
  zRigBone,
  zRigEffect,
  zRigPart,
  zRigSpec,
  zStyleId,
  zVec3,
  type RigPreset,
  type RigSpec,
} from '../core/schema';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const DEFAULT_PROJECTS_DIR = path.join(REPO_ROOT, 'projects');
const SAFE_NAME_RE = /^[A-Za-z0-9._-]+$/;
const REVISION_FILE_RE = /^r(\d+)\.json$/;

// Explicit optional patch schema without defaults so omitted fields preserve existing part values.
export const zRigPartPatch = z.object({
  name: z.string().min(1).optional(),
  bone: z.string().min(1).optional(),
  size: z
    .tuple([
      z.number().positive().finite(),
      z.number().positive().finite(),
      z.number().positive().finite(),
    ])
    .optional(),
  pos: zVec3.optional(),
  rot: zVec3.optional(),
  color: z.string().min(1).optional(),
  shape: zPartShape.optional(),
  material: zPartMaterial.optional(),
  studs: z.boolean().optional(),
  transparency: z.number().min(0).max(1).optional(),
  mirror: z.boolean().optional(),
  primary: z.boolean().optional(),
});

export const zPatchOp = z.discriminatedUnion('op', [
  z.object({
    op: z.literal('addPart'),
    part: zRigPart,
  }),
  z.object({
    op: z.literal('updatePart'),
    name: z.string().min(1),
    patch: zRigPartPatch,
  }),
  z.object({
    op: z.literal('deletePart'),
    name: z.string().min(1),
  }),
  z.object({
    op: z.literal('setBone'),
    bone: zRigBone,
  }),
  z.object({
    op: z.literal('setPalette'),
    entries: z.record(
      z.string().min(1),
      z.string().regex(/^#[0-9a-fA-F]{6}$/).nullable(),
    ),
  }),
  z.object({
    op: z.literal('setMeta'),
    meta: z.object({
      idea: z.string().optional(),
      targetHeight: z.number().positive().finite().optional(),
      moveStyle: zStyleId.nullable().optional(),
      attackStyle: zStyleId.nullable().optional(),
      effectStyle: zStyleId.nullable().optional(),
    }),
  }),
  z.object({
    op: z.literal('setStyles'),
    styles: z.object({
      move: zCustomMoveParams.nullable().optional(),
      attack: zCustomAttackParams.nullable().optional(),
      effect: zCustomEffectParams.nullable().optional(),
    }),
  }),
  z.object({
    op: z.literal('setEffects'),
    effects: z.array(zRigEffect),
  }),
  z.object({
    op: z.literal('undo'),
    steps: z.number().int().min(1).default(1),
  }),
]);
export type PatchOp = z.infer<typeof zPatchOp>;
export type PatchOpInput = z.input<typeof zPatchOp>;

export interface OpenProjectOptions {
  idea?: string;
  preset?: RigPreset;
  targetHeight?: number;
  symmetric?: boolean;
}

export interface ProjectSummary {
  name: string;
  meta: RigSpec['meta'];
  partCount: number;
  resolvedPartCount: number;
  updatedAt: string;
}

export interface RefEntry {
  file: string;
  label: string;
  url: string;
  bytes: number;
  addedAt: string;
}

export interface ExportWriteResult {
  rbxmxPath: string;
  luauPath: string;
  rbxmx: string;
  luau: string;
  standaloneLuau: string;
}

interface RefMetadataRecord {
  file: string;
  label: string;
  addedAt: string;
}

interface RevisionFile {
  id: string;
  num: number;
  filePath: string;
}

function assertSafeName(name: string, label: string): string {
  if (!name || name === '.' || name === '..' || !SAFE_NAME_RE.test(name)) {
    throw new Error(
      `Invalid ${label} "${name}": must match ${SAFE_NAME_RE.source} and not be "." or ".."`,
    );
  }
  return name;
}

function stripUndefined<T extends Record<string, unknown>>(obj: T): Partial<T> {
  const out: Partial<T> = {};
  for (const [key, val] of Object.entries(obj)) {
    if (val !== undefined) {
      (out as Record<string, unknown>)[key] = val;
    }
  }
  return out;
}

function assertTargetBone(bones: RigSpec['bones'], boneName: string, partName: string): void {
  const targetBone = bones.find((b) => b.name === boneName);
  if (!targetBone) {
    throw new Error(`Part "${partName}" references unknown bone "${boneName}"`);
  }
  if (targetBone.mirrorOf !== undefined) {
    throw new Error(
      `Part "${partName}" cannot target mirrored bone "${targetBone.name}" (author on "${targetBone.mirrorOf}")`,
    );
  }
}

async function atomicWriteFile(filePath: string, data: string | Buffer): Promise<void> {
  const dir = path.dirname(filePath);
  const base = path.basename(filePath);
  const tmpPath = path.join(
    dir,
    `.${base}.tmp-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
  );
  try {
    await fs.writeFile(tmpPath, data);
    await fs.rename(tmpPath, filePath);
  } catch (err) {
    await fs.unlink(tmpPath).catch(() => {});
    throw err;
  }
}

async function fileExists(filePath: string): Promise<boolean> {
  try {
    await fs.access(filePath);
    return true;
  } catch {
    return false;
  }
}

/**
 * Manages persisted rig projects under `projects/<name>/` with `rig.json`,
 * numbered `history/rNNNNN.json` snapshots, `refs/`, and `exports/`.
 */
export class ProjectStore {
  private readonly projectsDir: string;

  constructor(projectsDir?: string) {
    const resolved = projectsDir ?? process.env.STUD_RIG_PROJECTS_DIR ?? DEFAULT_PROJECTS_DIR;
    this.projectsDir = path.resolve(resolved);
  }

  getProjectsDir(): string {
    return this.projectsDir;
  }

  projectDir(project: string): string {
    const safe = assertSafeName(project, 'project name');
    return path.join(this.projectsDir, safe);
  }

  private rigPath(project: string): string {
    return path.join(this.projectDir(project), 'rig.json');
  }

  private historyDir(project: string): string {
    return path.join(this.projectDir(project), 'history');
  }

  private refsDir(project: string): string {
    return path.join(this.projectDir(project), 'refs');
  }

  private refsMetaPath(project: string): string {
    return path.join(this.refsDir(project), 'refs.json');
  }

  private exportsDir(project: string): string {
    return path.join(this.projectDir(project), 'exports');
  }

  async ensureLayout(project: string): Promise<string> {
    const dir = this.projectDir(project);
    await Promise.all([
      fs.mkdir(dir, { recursive: true }),
      fs.mkdir(this.historyDir(project), { recursive: true }),
      fs.mkdir(this.refsDir(project), { recursive: true }),
      fs.mkdir(this.exportsDir(project), { recursive: true }),
    ]);
    return dir;
  }

  private async listRevisions(project: string): Promise<RevisionFile[]> {
    const histDir = this.historyDir(project);
    let entries: string[];
    try {
      entries = await fs.readdir(histDir);
    } catch {
      return [];
    }

    const revisions: RevisionFile[] = [];
    for (const entry of entries) {
      const match = REVISION_FILE_RE.exec(entry);
      if (!match) continue;
      const num = Number.parseInt(match[1], 10);
      revisions.push({
        id: `r${match[1]}`,
        num,
        filePath: path.join(histDir, entry),
      });
    }
    revisions.sort((a, b) => a.num - b.num);
    return revisions;
  }

  private async writeNextRevision(project: string, spec: RigSpec): Promise<string> {
    const revisions = await this.listRevisions(project);
    const nextNum = revisions.length === 0 ? 1 : revisions[revisions.length - 1].num + 1;
    const revId = `r${String(nextNum).padStart(5, '0')}`;
    const revPath = path.join(this.historyDir(project), `${revId}.json`);
    await atomicWriteFile(revPath, `${JSON.stringify(spec, null, 2)}\n`);
    return revId;
  }

  async listProjects(): Promise<ProjectSummary[]> {
    let entries: string[];
    try {
      entries = await fs.readdir(this.projectsDir);
    } catch {
      return [];
    }

    const projects: ProjectSummary[] = [];
    for (const entry of entries) {
      if (!SAFE_NAME_RE.test(entry) || entry.startsWith('.')) continue;
      const rigFile = path.join(this.projectsDir, entry, 'rig.json');
      try {
        const [raw, stat] = await Promise.all([fs.readFile(rigFile, 'utf8'), fs.stat(rigFile)]);
        const spec = zRigSpec.parse(JSON.parse(raw));
        let resolvedPartCount = spec.parts.length;
        try {
          resolvedPartCount = resolveRig(spec).parts.length;
        } catch {
          // Keep authored count if spec currently has resolution errors
        }
        projects.push({
          name: entry,
          meta: spec.meta,
          partCount: spec.parts.length,
          resolvedPartCount,
          updatedAt: stat.mtime.toISOString(),
        });
      } catch {
        // Ignore directories without a valid rig.json
      }
    }

    projects.sort((a, b) => a.name.localeCompare(b.name));
    return projects;
  }

  async open(
    project: string,
    opts?: OpenProjectOptions,
  ): Promise<{ project: string; created: boolean; spec: RigSpec; dir: string }> {
    const safe = assertSafeName(project, 'project name');
    const dir = await this.ensureLayout(safe);
    const rigFile = this.rigPath(safe);

    if (await fileExists(rigFile)) {
      const spec = await this.getSpec(safe);
      const revisions = await this.listRevisions(safe);
      if (revisions.length === 0) {
        await this.writeNextRevision(safe, spec);
      }
      return { project: safe, created: false, spec, dir };
    }

    const spec = createEmptySpec(
      safe,
      opts?.idea ?? '',
      opts?.preset ?? 'custom',
      opts?.targetHeight ?? 4,
      opts?.symmetric ?? true,
    );
    await atomicWriteFile(rigFile, `${JSON.stringify(spec, null, 2)}\n`);
    await this.writeNextRevision(safe, spec);
    return { project: safe, created: true, spec, dir };
  }

  async getSpec(project: string): Promise<RigSpec> {
    const safe = assertSafeName(project, 'project name');
    const rigFile = this.rigPath(safe);
    let raw: string;
    try {
      raw = await fs.readFile(rigFile, 'utf8');
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
        throw new Error(`Project "${safe}" not found`);
      }
      throw err;
    }
    return zRigSpec.parse(JSON.parse(raw));
  }

  async setSpec(
    project: string,
    specInput: unknown,
  ): Promise<{ spec: RigSpec; revision: string }> {
    const safe = assertSafeName(project, 'project name');
    if (!(await fileExists(this.rigPath(safe)))) {
      throw new Error(`Project "${safe}" not found`);
    }
    const spec = zRigSpec.parse(specInput);
    await this.ensureLayout(safe);
    await atomicWriteFile(this.rigPath(safe), `${JSON.stringify(spec, null, 2)}\n`);
    const revision = await this.writeNextRevision(safe, spec);
    return { spec, revision };
  }

  async patchSpec(
    project: string,
    opsInput: PatchOpInput[],
  ): Promise<{ spec: RigSpec; revision: string }> {
    const safe = assertSafeName(project, 'project name');
    const ops = z.array(zPatchOp).min(1).parse(opsInput);

    // Pure undo sequence delegates directly to undo()
    if (ops.every((o) => o.op === 'undo')) {
      const totalSteps = ops.reduce((sum, o) => sum + (o.op === 'undo' ? o.steps : 0), 0);
      const undone = await this.undo(safe, totalSteps);
      return { spec: undone.spec, revision: undone.revision };
    }

    const current = await this.getSpec(safe);
    const revisions = await this.listRevisions(safe);
    let cursorIdx = revisions.length - 1;
    let draft: RigSpec = structuredClone(current);
    const batchHistory: RigSpec[] = [];
    let removeAfterCommit: RevisionFile[] = [];

    for (const op of ops) {
      switch (op.op) {
        case 'undo': {
          if (batchHistory.length >= op.steps) {
            for (let s = 0; s < op.steps; s++) {
              draft = batchHistory.pop()!;
            }
          } else {
            const diskSteps = op.steps - batchHistory.length;
            batchHistory.length = 0;
            cursorIdx -= diskSteps;
            if (cursorIdx < 0) {
              throw new Error('Nothing to undo: already at earliest revision');
            }
            const targetRev = revisions[cursorIdx];
            const raw = await fs.readFile(targetRev.filePath, 'utf8');
            draft = zRigSpec.parse(JSON.parse(raw));
            removeAfterCommit = revisions.slice(cursorIdx + 1);
          }
          break;
        }

        case 'addPart': {
          batchHistory.push(structuredClone(draft));
          if (draft.parts.some((p) => p.name === op.part.name)) {
            throw new Error(`Part "${op.part.name}" already exists`);
          }
          assertTargetBone(draft.bones, op.part.bone, op.part.name);
          draft.parts.push(zRigPart.parse(op.part));
          break;
        }

        case 'updatePart': {
          batchHistory.push(structuredClone(draft));
          const idx = draft.parts.findIndex((p) => p.name === op.name);
          if (idx === -1) {
            throw new Error(`Part "${op.name}" not found`);
          }
          const cleanPatch = stripUndefined(op.patch);
          const merged = zRigPart.parse({ ...draft.parts[idx], ...cleanPatch });
          if (merged.name !== op.name && draft.parts.some((p) => p.name === merged.name)) {
            throw new Error(`Cannot rename part "${op.name}" to existing name "${merged.name}"`);
          }
          assertTargetBone(draft.bones, merged.bone, merged.name);
          draft.parts[idx] = merged;
          break;
        }

        case 'deletePart': {
          batchHistory.push(structuredClone(draft));
          const idx = draft.parts.findIndex((p) => p.name === op.name);
          if (idx === -1) {
            throw new Error(`Part "${op.name}" not found`);
          }
          draft.parts.splice(idx, 1);
          break;
        }

        case 'setBone': {
          batchHistory.push(structuredClone(draft));
          const idx = draft.bones.findIndex((b) => b.name === op.bone.name);
          if (idx === -1) {
            draft.bones.push(op.bone);
          } else {
            draft.bones[idx] = op.bone;
          }
          break;
        }

        case 'setPalette': {
          batchHistory.push(structuredClone(draft));
          for (const [key, value] of Object.entries(op.entries)) {
            if (value === null) {
              delete draft.palette[key];
            } else {
              draft.palette[key] = value;
            }
          }
          break;
        }

        case 'setMeta': {
          batchHistory.push(structuredClone(draft));
          if (op.meta.idea !== undefined) draft.meta.idea = op.meta.idea;
          if (op.meta.targetHeight !== undefined) draft.meta.targetHeight = op.meta.targetHeight;
          if (op.meta.moveStyle !== undefined) {
            if (op.meta.moveStyle === null) delete draft.meta.moveStyle;
            else draft.meta.moveStyle = op.meta.moveStyle;
          }
          if (op.meta.attackStyle !== undefined) {
            if (op.meta.attackStyle === null) delete draft.meta.attackStyle;
            else draft.meta.attackStyle = op.meta.attackStyle;
          }
          if (op.meta.effectStyle !== undefined) {
            if (op.meta.effectStyle === null) delete draft.meta.effectStyle;
            else draft.meta.effectStyle = op.meta.effectStyle;
          }
          break;
        }

        case 'setStyles': {
          batchHistory.push(structuredClone(draft));
          const nextStyles = { ...(draft.styles ?? {}) };
          if (op.styles.move !== undefined) {
            if (op.styles.move === null) delete nextStyles.move;
            else nextStyles.move = op.styles.move;
          }
          if (op.styles.attack !== undefined) {
            if (op.styles.attack === null) delete nextStyles.attack;
            else nextStyles.attack = op.styles.attack;
          }
          if (op.styles.effect !== undefined) {
            if (op.styles.effect === null) delete nextStyles.effect;
            else nextStyles.effect = op.styles.effect;
          }
          if (Object.keys(nextStyles).length === 0) {
            delete draft.styles;
          } else {
            draft.styles = nextStyles;
          }
          break;
        }

        case 'setEffects': {
          batchHistory.push(structuredClone(draft));
          draft.effects = op.effects.map((fx) => zRigEffect.parse(fx));
          break;
        }
      }
    }

    const validated = zRigSpec.parse(draft);

    for (const rev of removeAfterCommit) {
      await fs.unlink(rev.filePath).catch(() => {});
    }
    await atomicWriteFile(this.rigPath(safe), `${JSON.stringify(validated, null, 2)}\n`);
    const revision = await this.writeNextRevision(safe, validated);
    return { spec: validated, revision };
  }

  async undo(
    project: string,
    steps = 1,
  ): Promise<{ spec: RigSpec; revision: string; undone: string[] }> {
    const safe = assertSafeName(project, 'project name');
    if (!Number.isInteger(steps) || steps < 1) {
      throw new Error(`Undo steps must be a positive integer, got ${steps}`);
    }
    if (!(await fileExists(this.rigPath(safe)))) {
      throw new Error(`Project "${safe}" not found`);
    }

    const revisions = await this.listRevisions(safe);
    if (revisions.length <= steps) {
      throw new Error(
        `Nothing to undo (have ${revisions.length} revision(s), cannot step back ${steps})`,
      );
    }

    const targetIdx = revisions.length - 1 - steps;
    const targetRev = revisions[targetIdx];
    const undoneRevs = revisions.slice(targetIdx + 1);
    const raw = await fs.readFile(targetRev.filePath, 'utf8');
    const spec = zRigSpec.parse(JSON.parse(raw));

    await atomicWriteFile(this.rigPath(safe), `${JSON.stringify(spec, null, 2)}\n`);
    for (const rev of undoneRevs) {
      await fs.unlink(rev.filePath).catch(() => {});
    }

    return {
      spec,
      revision: targetRev.id,
      undone: undoneRevs.map((r) => r.id),
    };
  }

  private async readRefsMeta(project: string): Promise<Record<string, RefMetadataRecord>> {
    try {
      const raw = await fs.readFile(this.refsMetaPath(project), 'utf8');
      return JSON.parse(raw) as Record<string, RefMetadataRecord>;
    } catch {
      return {};
    }
  }

  private async writeRefsMeta(
    project: string,
    meta: Record<string, RefMetadataRecord>,
  ): Promise<void> {
    await atomicWriteFile(this.refsMetaPath(project), `${JSON.stringify(meta, null, 2)}\n`);
  }

  async addRef(project: string, filePath: string, label?: string): Promise<RefEntry> {
    const safe = assertSafeName(project, 'project name');
    if (!(await fileExists(this.rigPath(safe)))) {
      throw new Error(`Project "${safe}" not found`);
    }
    await this.ensureLayout(safe);

    const resolvedSrc = path.resolve(filePath);
    const bytes = await fs.readFile(resolvedSrc);
    const fileName = assertSafeName(path.basename(resolvedSrc), 'reference filename');
    if (fileName === 'refs.json') {
      throw new Error('Reference filename "refs.json" is reserved');
    }

    const destPath = path.join(this.refsDir(safe), fileName);
    await atomicWriteFile(destPath, bytes);

    const addedAt = new Date().toISOString();
    const entryLabel = label?.trim() || fileName;
    const meta = await this.readRefsMeta(safe);
    meta[fileName] = { file: fileName, label: entryLabel, addedAt };
    await this.writeRefsMeta(safe, meta);

    return {
      file: fileName,
      label: entryLabel,
      url: `/api/project/${encodeURIComponent(safe)}/ref/${encodeURIComponent(fileName)}`,
      bytes: bytes.byteLength,
      addedAt,
    };
  }

  async listRefs(project: string): Promise<RefEntry[]> {
    const safe = assertSafeName(project, 'project name');
    if (!(await fileExists(this.rigPath(safe)))) {
      throw new Error(`Project "${safe}" not found`);
    }

    const rDir = this.refsDir(safe);
    let entries: string[];
    try {
      entries = await fs.readdir(rDir);
    } catch {
      return [];
    }

    const meta = await this.readRefsMeta(safe);
    const refs: RefEntry[] = [];
    for (const fileName of entries) {
      if (fileName === 'refs.json' || fileName.startsWith('.')) continue;
      const fullPath = path.join(rDir, fileName);
      const stat = await fs.stat(fullPath);
      if (!stat.isFile()) continue;
      const rec = meta[fileName];
      refs.push({
        file: fileName,
        label: rec?.label ?? fileName,
        url: `/api/project/${encodeURIComponent(safe)}/ref/${encodeURIComponent(fileName)}`,
        bytes: stat.size,
        addedAt: rec?.addedAt ?? stat.mtime.toISOString(),
      });
    }

    refs.sort((a, b) => a.file.localeCompare(b.file));
    return refs;
  }

  async removeRef(project: string, fileOrLabel: string): Promise<void> {
    const safe = assertSafeName(project, 'project name');
    if (!(await fileExists(this.rigPath(safe)))) {
      throw new Error(`Project "${safe}" not found`);
    }

    const refs = await this.listRefs(safe);
    const match = refs.find((r) => r.file === fileOrLabel || r.label === fileOrLabel);
    if (!match) {
      throw new Error(`Reference "${fileOrLabel}" not found in project "${safe}"`);
    }

    const targetPath = path.join(this.refsDir(safe), assertSafeName(match.file, 'reference filename'));
    await fs.unlink(targetPath);

    const meta = await this.readRefsMeta(safe);
    delete meta[match.file];
    await this.writeRefsMeta(safe, meta);
  }

  async getRefPath(project: string, file: string): Promise<string> {
    const safeProject = assertSafeName(project, 'project name');
    const safeFile = assertSafeName(file, 'reference filename');
    if (safeFile === 'refs.json') {
      throw new Error('Reference not found');
    }
    const targetPath = path.join(this.refsDir(safeProject), safeFile);
    if (!(await fileExists(targetPath))) {
      throw new Error(`Reference "${safeFile}" not found`);
    }
    return targetPath;
  }

  async writeExports(project: string): Promise<ExportWriteResult> {
    const safe = assertSafeName(project, 'project name');
    const spec = await this.getSpec(safe);
    await this.ensureLayout(safe);

    const rbxmx = exportRbxmx(spec);
    const luau = exportLuau(spec, { standalone: false });
    const standaloneLuau = exportLuau(spec, { standalone: true });

    const outDir = this.exportsDir(safe);
    const rbxmxPath = path.join(outDir, `${safe}.rbxmx`);
    const luauPath = path.join(outDir, `${safe}.luau`);

    await Promise.all([
      atomicWriteFile(rbxmxPath, rbxmx),
      atomicWriteFile(luauPath, luau),
    ]);

    return {
      rbxmxPath,
      luauPath,
      rbxmx,
      luau,
      standaloneLuau,
    };
  }
}
