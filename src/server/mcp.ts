import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { z } from 'zod';
import { ANIM_CLIPS } from '../core/anim';
import { listEffectStyles } from '../core/effects';
import { buildExportPlan } from '../core/export/common';
import { lintRig } from '../core/lints';
import { renderRig } from '../core/raster';
import { resolveRig } from '../core/resolve';
import { zRigPreset, zRigSpec, type RigSpec } from '../core/schema';
import { DEFAULT_PREVIEW_PORT, startPreviewServer, type PreviewServerHandle } from './http';
import { ProjectStore, zPatchOp } from './store';

const zRenderView = z.enum([
  'sheet',
  'front',
  'side',
  'back',
  'top',
  'threequarter_front',
  'threequarter_back',
]);

const zAnimClip = z.enum(ANIM_CLIPS);

function logStderr(message: string): void {
  process.stderr.write(`[stud-rig] ${message}\n`);
}

function jsonTextResult(payload: unknown): CallToolResult {
  return {
    content: [{ type: 'text', text: JSON.stringify(payload, null, 2) }],
  };
}

function buildMutationSummary(
  project: string,
  revision: string,
  previewUrl: string,
  spec: RigSpec,
  note?: string,
): Record<string, unknown> {
  const lint = lintRig(spec);
  let partCount = spec.parts.length;
  let effects: Array<{ type: string; name: string }> = [];
  try {
    const resolved = resolveRig(spec);
    partCount = resolved.parts.length;
    effects = resolved.effects.map((fx) => ({ type: fx.type, name: fx.name }));
  } catch {
    // Resolution errors are captured inside lint.issues
  }
  return {
    project,
    revision,
    ...(note !== undefined ? { note } : {}),
    previewUrl,
    authoredParts: spec.parts.length,
    partCount,
    effectStyle: spec.meta.effectStyle ?? null,
    effectCount: effects.length,
    effects,
    lint,
  };
}

function toolErrorResult(err: unknown): CallToolResult {
  const message = err instanceof Error ? err.message : String(err);
  logStderr(`tool error: ${message}`);
  return {
    isError: true,
    content: [{ type: 'text', text: message }],
  };
}

function resolvePreviewPort(): number {
  const raw = process.env.STUD_RIG_PORT;
  if (raw === undefined || raw.trim() === '') {
    return DEFAULT_PREVIEW_PORT;
  }
  const parsed = Number(raw);
  if (!Number.isInteger(parsed) || parsed < 0 || parsed > 65535) {
    logStderr(`Invalid STUD_RIG_PORT "${raw}", falling back to ${DEFAULT_PREVIEW_PORT}`);
    return DEFAULT_PREVIEW_PORT;
  }
  return parsed;
}

/**
 * Starts the `stud-rig` MCP stdio server along with the live HTTP/WebSocket preview server.
 * Logs strictly to `stderr` so `stdout` remains pure MCP JSON-RPC.
 */
export async function startMcpServer(): Promise<void> {
  const store = new ProjectStore();
  const port = resolvePreviewPort();
  const preview: PreviewServerHandle = await startPreviewServer(store, port);
  logStderr(`Preview server ready at ${preview.url} (projects: ${store.getProjectsDir()})`);

  const mcp = new McpServer({
    name: 'stud-rig',
    version: '0.1.0',
  });

  let activeProject: string | null = null;

  const projectPreviewUrl = (project: string): string =>
    `${preview.url}/?project=${encodeURIComponent(project)}`;

  const requireProject = (explicit?: string): string => {
    const target = explicit ?? activeProject;
    if (!target) {
      throw new Error('No active project. Call rig_open first or provide "project".');
    }
    return target;
  };

  mcp.registerTool(
    'rig_open',
    {
      description: 'Create or open a stud-rig project in projects/<name>/ and make it active.',
      inputSchema: {
        name: z.string().min(1).describe('Project directory/identifier (e.g. "butter_bunny")'),
        idea: z.string().optional().describe('Short creature/model description'),
        preset: zRigPreset.optional().describe('Skeleton preset: quadruped | biped | avian | weapon | prop | custom'),
        targetHeight: z.number().positive().finite().optional().describe('Target height in studs'),
        symmetric: z.boolean().optional().describe('Whether to create mirrored L/R bones'),
      },
    },
    async (args) => {
      try {
        const opened = await store.open(args.name, {
          idea: args.idea,
          preset: args.preset,
          targetHeight: args.targetHeight,
          symmetric: args.symmetric,
        });
        activeProject = opened.project;
        const pUrl = projectPreviewUrl(opened.project);
        preview.broadcast(opened.project, {
          action: 'rig_open',
          note: opened.created ? `Created "${opened.project}"` : `Opened "${opened.project}"`,
        });
        return jsonTextResult({
          project: opened.project,
          created: opened.created,
          dir: opened.dir,
          previewUrl: pUrl,
          spec: opened.spec,
        });
      } catch (err) {
        return toolErrorResult(err);
      }
    },
  );

  mcp.registerTool(
    'rig_set',
    {
      description: 'Replace the full RigSpec for the active (or specified) project, snapshot history, broadcast live reload, and return lints.',
      inputSchema: {
        project: z.string().min(1).optional().describe('Project name (defaults to active project)'),
        spec: zRigSpec.describe('Complete RigSpec JSON object'),
      },
    },
    async (args) => {
      try {
        const project = requireProject(args.project);
        const saved = await store.setSpec(project, args.spec);
        const pUrl = projectPreviewUrl(project);
        preview.broadcast(project, {
          action: 'rig_set',
          revision: saved.revision,
          note: `Updated rig (${saved.spec.parts.length} authored parts)`,
        });
        return jsonTextResult(buildMutationSummary(project, saved.revision, pUrl, saved.spec));
      } catch (err) {
        return toolErrorResult(err);
      }
    },
  );

  mcp.registerTool(
    'rig_patch',
    {
      description: `Apply atomic batch edits (addPart, updatePart, deletePart, setBone, setPalette, setMeta, setStyles, setEffects, undo) to the active rig. Built-in effectStyle presets: ${listEffectStyles().join(', ')} (or any custom name paired with styles.effect).`,
      inputSchema: {
        project: z.string().min(1).optional().describe('Project name (defaults to active project)'),
        ops: z.array(zPatchOp).min(1).describe('Ordered atomic patch operations'),
        note: z.string().optional().describe('Optional change note for caller context'),
      },
    },
    async (args) => {
      try {
        const project = requireProject(args.project);
        const patched = await store.patchSpec(project, args.ops);
        const pUrl = projectPreviewUrl(project);
        const changedParts = Array.from(
          new Set(
            args.ops.flatMap((op) => {
              if (op.op === 'addPart') return [op.part.name];
              if (op.op === 'updatePart') return [op.name];
              return [];
            }),
          ),
        );
        preview.broadcast(project, {
          action: 'rig_patch',
          revision: patched.revision,
          note: args.note ?? `Patched (${args.ops.length} ops)`,
          changedParts,
        });
        return jsonTextResult(
          buildMutationSummary(project, patched.revision, pUrl, patched.spec, args.note),
        );
      } catch (err) {
        return toolErrorResult(err);
      }
    },
  );

  mcp.registerTool(
    'rig_ref',
    {
      description: 'Attach, remove, or list optional reference images for Web Preview comparison.',
      inputSchema: {
        project: z.string().min(1).optional().describe('Project name (defaults to active project)'),
        action: z.enum(['add', 'remove', 'list']).describe('Reference action'),
        file: z.string().min(1).optional().describe('Image path (for add) or filename/label (for remove)'),
        label: z.string().optional().describe('Optional display label when adding a reference'),
      },
    },
    async (args) => {
      try {
        const project = requireProject(args.project);
        if (args.action === 'add') {
          if (!args.file) {
            throw new Error('"file" path is required when action is "add"');
          }
          const ref = await store.addRef(project, args.file, args.label);
          preview.broadcast(project, { action: 'rig_ref', note: `Added ref "${ref.label}"` });
          const refs = await store.listRefs(project);
          return jsonTextResult({ action: 'add', project, ref, refs });
        }
        if (args.action === 'remove') {
          if (!args.file) {
            throw new Error('"file" filename or label is required when action is "remove"');
          }
          await store.removeRef(project, args.file);
          preview.broadcast(project, { action: 'rig_ref', note: `Removed ref "${args.file}"` });
          const refs = await store.listRefs(project);
          return jsonTextResult({ action: 'remove', project, removed: args.file, refs });
        }
        const refs = await store.listRefs(project);
        return jsonTextResult({ action: 'list', project, refs });
      } catch (err) {
        return toolErrorResult(err);
      }
    },
  );

  mcp.registerTool(
    'rig_render',
    {
      description: 'Render single views or a 2x2 turnaround contact sheet PNG (optionally posed at clip & t).',
      inputSchema: {
        project: z.string().min(1).optional().describe('Project name (defaults to active project)'),
        view: zRenderView.optional().describe('Camera view (default: "sheet")'),
        clip: zAnimClip.optional().describe('Animation clip (default: "rest")'),
        t: z.number().finite().optional().describe('Sample time in seconds (default: 0)'),
        size: z.number().int().min(16).max(2048).optional().describe('Output image dimension in px (default: 512)'),
      },
    },
    async (args) => {
      try {
        const project = requireProject(args.project);
        const spec = await store.getSpec(project);
        const view = args.view ?? 'sheet';
        const clip = args.clip ?? 'rest';
        const t = args.t ?? 0;
        const size = args.size ?? 512;

        const pngBuf = await renderRig(spec, { view, clip, t, size });
        return {
          content: [
            {
              type: 'image',
              data: pngBuf.toString('base64'),
              mimeType: 'image/png',
            },
            {
              type: 'text',
              text: JSON.stringify({ project, view, clip, t, size, bytes: pngBuf.length }),
            },
          ],
        };
      } catch (err) {
        return toolErrorResult(err);
      }
    },
  );

  mcp.registerTool(
    'rig_validate',
    {
      description: 'Validate the active rig and return part counts, bounding extents, Motor6D joint list, and lint issues.',
      inputSchema: {
        project: z.string().min(1).optional().describe('Project name (defaults to active project)'),
      },
    },
    async (args) => {
      try {
        const project = requireProject(args.project);
        const spec = await store.getSpec(project);
        const lint = lintRig(spec);

        let resolvedParts = 0;
        let bounds = null;
        let joints: Array<{
          name: string;
          bone: string;
          parentPart: string;
          childPart: string;
          pivot: number[];
        }> = [];
        let weldCount = 0;
        let effects: Array<{ type: string; name: string }> = [];

        try {
          const plan = buildExportPlan(spec);
          resolvedParts = plan.rig.parts.length;
          bounds = plan.rig.bounds;
          weldCount = plan.welds.length;
          effects = plan.rig.effects.map((fx) => ({ type: fx.type, name: fx.name }));
          joints = plan.motors.map((m) => ({
            name: m.jointName,
            bone: m.bone.name,
            parentPart: m.p0.name,
            childPart: m.p1.name,
            pivot: m.pivot,
          }));
        } catch {
          // Resolution errors are captured in lint.issues
        }

        return jsonTextResult({
          project,
          ok: lint.ok,
          errors: lint.errors,
          warnings: lint.warnings,
          infos: lint.infos,
          authoredParts: spec.parts.length,
          resolvedParts,
          weldCount,
          effectStyle: spec.meta.effectStyle ?? null,
          effectCount: effects.length,
          effects,
          bounds,
          joints,
          issues: lint.issues,
        });
      } catch (err) {
        return toolErrorResult(err);
      }
    },
  );

  mcp.registerTool(
    'rig_export',
    {
      description: 'Write exports/<name>.rbxmx and exports/<name>.luau; optionally return standalone executable Luau inline.',
      inputSchema: {
        project: z.string().min(1).optional().describe('Project name (defaults to active project)'),
        include_luau: z.boolean().optional().describe('Include inline standalone Luau script in response'),
      },
    },
    async (args) => {
      try {
        const project = requireProject(args.project);
        const spec = await store.getSpec(project);
        const lint = lintRig(spec);
        const exported = await store.writeExports(project);
        let effects: Array<{ type: string; name: string }> = [];
        try {
          effects = resolveRig(spec).effects.map((fx) => ({ type: fx.type, name: fx.name }));
        } catch {
          // Captured in lint
        }

        const payload: Record<string, unknown> = {
          project,
          rbxmxPath: exported.rbxmxPath,
          luauPath: exported.luauPath,
          effectStyle: spec.meta.effectStyle ?? null,
          effectCount: effects.length,
          effects,
          lint,
        };
        if (args.include_luau) {
          payload.luau = exported.standaloneLuau;
        }
        return jsonTextResult(payload);
      } catch (err) {
        return toolErrorResult(err);
      }
    },
  );

  const transport = new StdioServerTransport();

  let closing = false;
  const shutdown = async (): Promise<void> => {
    if (closing) return;
    closing = true;
    await mcp.close().catch(() => {});
    await preview.close().catch(() => {});
  };

  transport.onclose = () => {
    void shutdown();
  };
  process.stdin.once('end', () => {
    void shutdown();
  });
  process.stdin.once('close', () => {
    void shutdown();
  });

  process.once('SIGINT', () => {
    void shutdown().finally(() => process.exit(0));
  });
  process.once('SIGTERM', () => {
    void shutdown().finally(() => process.exit(0));
  });

  await mcp.connect(transport);
}
