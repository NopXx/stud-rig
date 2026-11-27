import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import sharp from 'sharp';
import { afterEach, describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import { zRigSpec, type RigSpec } from '../src/core/schema';
import { DEFAULT_PREVIEW_PORT, startPreviewServer } from '../src/server/http';
import { ProjectStore } from '../src/server/store';

const execFileAsync = promisify(execFile);

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const BUTTER_BUNNY_PATH = path.join(REPO_ROOT, 'examples', 'butter_bunny', 'rig.json');
const MCP_BIN = path.join(REPO_ROOT, 'bin', 'mcp.mjs');
const CLI_BIN = path.join(REPO_ROOT, 'bin', 'cli.mjs');

const tempDirs: string[] = [];

async function makeTempDir(prefix = 'stud-rig-test-'): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

async function loadButterBunny(): Promise<RigSpec> {
  const raw = await fs.readFile(BUTTER_BUNNY_PATH, 'utf8');
  return zRigSpec.parse(JSON.parse(raw));
}

async function createSamplePng(filePath: string): Promise<void> {
  await sharp({
    create: {
      width: 24,
      height: 24,
      channels: 4,
      background: { r: 245, g: 224, b: 181, alpha: 1 },
    },
  })
    .png()
    .toFile(filePath);
}

function parseToolJson(result: Awaited<ReturnType<Client['callTool']>>): Record<string, unknown> {
  const content = result.content as Array<{ type: string; text?: string }>;
  const textItem = content.find((c) => c.type === 'text' && typeof c.text === 'string');
  if (!textItem?.text) {
    throw new Error(`Expected text content in tool result, got: ${JSON.stringify(result)}`);
  }
  return JSON.parse(textItem.text) as Record<string, unknown>;
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    await fs.rm(dir, { recursive: true, force: true });
  }
});

describe('ProjectStore', () => {
  it('creates project layout, honors STUD_RIG_PROJECTS_DIR, snapshots history, and performs atomic patch/undo', async () => {
    const projectsDir = await makeTempDir('stud-rig-store-');
    const prevEnv = process.env.STUD_RIG_PROJECTS_DIR;
    process.env.STUD_RIG_PROJECTS_DIR = projectsDir;

    try {
      const store = new ProjectStore();
      expect(store.getProjectsDir()).toBe(projectsDir);

      const opened = await store.open('bunny', {
        idea: 'Butter bunny',
        preset: 'quadruped',
        targetHeight: 3.9,
      });
      expect(opened.created).toBe(true);
      expect(opened.project).toBe('bunny');

      // Re-opening existing project preserves existing data without overwriting
      const reopened = await store.open('bunny', { idea: 'Different idea' });
      expect(reopened.created).toBe(false);
      expect(reopened.spec.meta.idea).toBe('Butter bunny');

      const r1Stat = await fs.stat(path.join(projectsDir, 'bunny', 'history', 'r00001.json'));
      expect(r1Stat.isFile()).toBe(true);

      // setSpec writes r00002.json
      const bunny = await loadButterBunny();
      const setRes = await store.setSpec('bunny', bunny);
      expect(setRes.revision).toBe('r00002');
      expect((await store.getSpec('bunny')).parts.length).toBe(bunny.parts.length);

      // patchSpec applies setPalette, setBone, addPart, updatePart, deletePart
      const patched = await store.patchSpec('bunny', [
        { op: 'setPalette', entries: { GOLD: '#ffd700' } },
        { op: 'setBone', bone: { name: 'EarTip', parent: 'Head', pivot: [0, 3.8, -0.15] } },
        {
          op: 'addPart',
          part: {
            name: 'CrownGem',
            bone: 'EarTip',
            size: [0.2, 0.2, 0.2],
            pos: [0, 3.85, -0.15],
            rot: [0, 45, 0],
            color: 'GOLD',
            studs: true,
          },
        },
        { op: 'updatePart', name: 'CrownGem', patch: { transparency: 0.2 } },
      ]);
      expect(patched.revision).toBe('r00003');
      expect(patched.spec.palette.GOLD).toBe('#ffd700');
      expect(patched.spec.bones.some((b) => b.name === 'EarTip')).toBe(true);
      const updatedGem = patched.spec.parts.find((p) => p.name === 'CrownGem');
      expect(updatedGem?.studs).toBe(true);
      expect(updatedGem?.rot).toEqual([0, 45, 0]);
      expect(updatedGem?.transparency).toBe(0.2);

      // Atomic rollback: failing second op must not persist first op
      await expect(
        store.patchSpec('bunny', [
          { op: 'updatePart', name: 'CrownGem', patch: { pos: [0, 4.0, 0] } },
          { op: 'deletePart', name: 'NonExistentPart' },
        ]),
      ).rejects.toThrow();

      const afterFailedPatch = await store.getSpec('bunny');
      expect(afterFailedPatch.parts.find((p) => p.name === 'CrownGem')?.pos).toEqual([
        0, 3.85, -0.15,
      ]);

      // deletePart works
      const deleted = await store.patchSpec('bunny', [{ op: 'deletePart', name: 'CrownGem' }]);
      expect(deleted.spec.parts.some((p) => p.name === 'CrownGem')).toBe(false);

      // undo restores r00003 (with CrownGem) then r00002 (original ButterBunny)
      await store.undo('bunny');
      expect((await store.getSpec('bunny')).parts.some((p) => p.name === 'CrownGem')).toBe(true);

      await store.undo('bunny');
      const restored = await store.getSpec('bunny');
      expect(restored.parts.some((p) => p.name === 'CrownGem')).toBe(false);
      expect(restored.parts.length).toBe(bunny.parts.length);

      // Undo back to r00001 then verify boundary error
      await store.undo('bunny');
      await expect(store.undo('bunny')).rejects.toThrow();

      // Restore bunny for refs & exports checks
      await store.setSpec('bunny', bunny);

      const tmpRef = path.join(projectsDir, 'concept.png');
      await createSamplePng(tmpRef);
      const addedRef = await store.addRef('bunny', tmpRef, 'Front concept');
      expect(addedRef.file).toBe('concept.png');
      expect(addedRef.label).toBe('Front concept');

      const refs = await store.listRefs('bunny');
      expect(refs).toHaveLength(1);
      expect(refs[0].url).toBe('/api/project/bunny/ref/concept.png');

      await store.removeRef('bunny', 'concept.png');
      expect(await store.listRefs('bunny')).toHaveLength(0);

      const exp = await store.writeExports('bunny');
      const rbxmxOnDisk = await fs.readFile(exp.rbxmxPath, 'utf8');
      const luauOnDisk = await fs.readFile(exp.luauPath, 'utf8');
      expect(rbxmxOnDisk).toContain('<roblox version="4">');
      expect(luauOnDisk).toContain('RigBuilder.new');
      expect(exp.standaloneLuau).toContain('ChangeHistoryService:TryBeginRecording');

      // Rejects path traversal project names
      await expect(store.open('../escape')).rejects.toThrow();
    } finally {
      if (prevEnv === undefined) {
        delete process.env.STUD_RIG_PROJECTS_DIR;
      } else {
        process.env.STUD_RIG_PROJECTS_DIR = prevEnv;
      }
    }
  });
});

describe('startPreviewServer', () => {
  it('auto-increments busy ports, serves REST API + refs + exports, and broadcasts WS updates', async () => {
    const projectsDir = await makeTempDir('stud-rig-http-');
    const store = new ProjectStore(projectsDir);
    await store.open('bunny', { preset: 'quadruped' });
    const bunny = await loadButterBunny();
    await store.setSpec('bunny', bunny);

    const refSrc = path.join(projectsDir, 'sheet.png');
    await createSamplePng(refSrc);
    await store.addRef('bunny', refSrc, 'Ref Sheet');

    // Occupy an ephemeral port to verify auto-increment behavior
    const blocker = http.createServer();
    await new Promise<void>((resolve) => blocker.listen(0, '127.0.0.1', () => resolve()));
    const busyPort = (blocker.address() as { port: number }).port;

    const preview = await startPreviewServer(store, busyPort);
    try {
      const boundPort = Number(new URL(preview.url).port);
      expect(boundPort).toBeGreaterThan(busyPort);

      const listResp = await fetch(`${preview.url}/api/projects`);
      expect(listResp.status).toBe(200);
      const listJson = (await listResp.json()) as { projects: Array<{ name: string }> };
      expect(listJson.projects.some((p) => p.name === 'bunny')).toBe(true);

      const projResp = await fetch(`${preview.url}/api/project/bunny`);
      expect(projResp.status).toBe(200);
      const projJson = (await projResp.json()) as {
        name: string;
        spec: RigSpec;
        resolved: { parts: unknown[] };
        lint: { ok: boolean; errors: number };
        refs: Array<{ file: string }>;
      };
      expect(projJson.name).toBe('bunny');
      expect(projJson.resolved.parts).toHaveLength(104);
      expect(projJson.lint.ok).toBe(true);
      expect(projJson.refs[0].file).toBe('sheet.png');

      const refResp = await fetch(`${preview.url}/api/project/bunny/ref/sheet.png`);
      expect(refResp.status).toBe(200);
      expect(refResp.headers.get('content-type')).toContain('image/png');
      const refBuf = Buffer.from(await refResp.arrayBuffer());
      expect(refBuf.subarray(0, 4).toString('hex')).toBe('89504e47');

      const rbxmxResp = await fetch(`${preview.url}/api/project/bunny/export/rbxmx`);
      expect(rbxmxResp.status).toBe(200);
      expect(await rbxmxResp.text()).toContain('<roblox version="4">');

      const luauResp = await fetch(`${preview.url}/api/project/bunny/export/luau?standalone=1`);
      expect(luauResp.status).toBe(200);
      expect(await luauResp.text()).toContain('ChangeHistoryService:TryBeginRecording');

      // WebSocket live update broadcast
      const wsUrl = preview.url.replace(/^http/, 'ws');
      const received = await new Promise<Record<string, unknown>>((resolve, reject) => {
        const ws = new WebSocket(wsUrl);
        const timer = setTimeout(() => {
          ws.close();
          reject(new Error('Timed out waiting for WebSocket broadcast'));
        }, 4000);
        ws.on('open', () => {
          preview.broadcast('bunny');
        });
        ws.on('message', (data) => {
          const parsed = JSON.parse(data.toString()) as Record<string, unknown>;
          if (parsed.type === 'project_updated') {
            clearTimeout(timer);
            ws.close();
            resolve(parsed);
          }
        });
        ws.on('error', (err) => {
          clearTimeout(timer);
          reject(err);
        });
      });

      expect(received.project).toBe('bunny');
    } finally {
      await preview.close();
      await new Promise<void>((resolve) => blocker.close(() => resolve()));
    }
  });
});

describe('MCP stdio server (bin/mcp.mjs)', () => {
  it('executes full end-to-end rig workflow over stdio across all 7 tools', async () => {
    const projectsDir = await makeTempDir('stud-rig-mcp-');
    const refSrc = path.join(projectsDir, 'bunny-ref.png');
    await createSamplePng(refSrc);

    expect(DEFAULT_PREVIEW_PORT).toBe(5180);

    const transport = new StdioClientTransport({
      command: process.execPath,
      args: [MCP_BIN],
      cwd: os.tmpdir(),
      env: {
        ...process.env,
        STUD_RIG_PROJECTS_DIR: projectsDir,
        STUD_RIG_PORT: '0',
      },
      stderr: 'pipe',
    });

    const stderrChunks: string[] = [];
    transport.stderr?.on('data', (chunk: Buffer) => {
      stderrChunks.push(chunk.toString('utf8'));
    });

    const transportErrors: Error[] = [];
    transport.onerror = (err) => {
      transportErrors.push(err);
    };

    const client = new Client({ name: 'stud-rig-test-client', version: '0.1.0' });

    try {
      await client.connect(transport);

      const toolsList = await client.listTools();
      const toolNames = toolsList.tools.map((t) => t.name).sort();
      expect(toolNames).toEqual([
        'rig_export',
        'rig_open',
        'rig_patch',
        'rig_ref',
        'rig_render',
        'rig_set',
        'rig_validate',
      ]);

      // Calling rig_validate before rig_open yields structured tool error
      const preOpenVal = await client.callTool({ name: 'rig_validate', arguments: {} });
      expect(preOpenVal.isError).toBe(true);

      // 1. rig_open
      const openRes = await client.callTool({
        name: 'rig_open',
        arguments: {
          name: 'butter_bunny',
          idea: 'Toasted cream bunny loaf',
          preset: 'quadruped',
          targetHeight: 3.9,
          symmetric: true,
        },
      });
      expect(openRes.isError).not.toBe(true);
      const openJson = parseToolJson(openRes);
      expect(openJson.project).toBe('butter_bunny');
      expect(openJson.created).toBe(true);
      expect(typeof openJson.previewUrl).toBe('string');
      expect(openJson.previewUrl as string).toContain('?project=butter_bunny');

      // 2. rig_set with ButterBunnyRig
      const bunny = await loadButterBunny();
      const setRes = await client.callTool({
        name: 'rig_set',
        arguments: { spec: bunny },
      });
      expect(setRes.isError).not.toBe(true);
      const setJson = parseToolJson(setRes);
      expect(setJson.partCount).toBe(104);
      expect((setJson.lint as { errors: number }).errors).toBe(0);

      // Verify live preview HTTP server spawned by MCP server reflects the project
      const liveHttp = await fetch(
        new URL('/api/project/butter_bunny', openJson.previewUrl as string).toString(),
      );
      expect(liveHttp.status).toBe(200);
      const liveJson = (await liveHttp.json()) as { resolved: { parts: unknown[] } };
      expect(liveJson.resolved.parts).toHaveLength(104);

      // Verify live WebSocket receives rich broadcast metadata on rig_patch
      const wsUrl = new URL(openJson.previewUrl as string);
      wsUrl.protocol = 'ws:';
      wsUrl.pathname = '/';
      wsUrl.search = '';
      const liveWs = new WebSocket(wsUrl.toString());
      await new Promise<void>((resolve, reject) => {
        liveWs.once('open', () => resolve());
        liveWs.once('error', reject);
      });
      const patchMsgPromise = new Promise<Record<string, unknown>>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('WS rich broadcast timeout')), 3000);
        liveWs.once('message', (raw) => {
          clearTimeout(timer);
          resolve(JSON.parse(String(raw)) as Record<string, unknown>);
        });
      });

      // 3. rig_patch: addPart + updatePart, failed batch rollback, then undo
      const addRes = await client.callTool({
        name: 'rig_patch',
        arguments: {
          ops: [
            {
              op: 'addPart',
              part: {
                name: 'ButterSparkle',
                bone: 'Head',
                size: [0.1, 0.1, 0.1],
                pos: [0, 2.86, -0.57],
                color: 'BUTTER_L',
              },
            },
            {
              op: 'updatePart',
              name: 'ButterSparkle',
              patch: { material: 'Neon' },
            },
          ],
          note: 'Add glowing butter sparkle',
        },
      });
      expect(addRes.isError).not.toBe(true);
      expect(parseToolJson(addRes).partCount).toBe(105);

      const patchMsg = await patchMsgPromise;
      expect(patchMsg.type).toBe('project_updated');
      expect(patchMsg.project).toBe('butter_bunny');
      expect(patchMsg.action).toBe('rig_patch');
      expect(patchMsg.note).toBe('Add glowing butter sparkle');
      expect(patchMsg.changedParts).toEqual(['ButterSparkle']);
      liveWs.close();

      const badPatch = await client.callTool({
        name: 'rig_patch',
        arguments: {
          ops: [{ op: 'deletePart', name: 'DoesNotExist' }],
        },
      });
      expect(badPatch.isError).toBe(true);

      const undoRes = await client.callTool({
        name: 'rig_patch',
        arguments: {
          ops: [{ op: 'undo' }],
        },
      });
      expect(undoRes.isError).not.toBe(true);
      expect(parseToolJson(undoRes).partCount).toBe(104);

      // 4. rig_ref: add, list, remove
      const refAdd = await client.callTool({
        name: 'rig_ref',
        arguments: { action: 'add', file: refSrc, label: 'Concept' },
      });
      expect(refAdd.isError).not.toBe(true);

      const refList = await client.callTool({
        name: 'rig_ref',
        arguments: { action: 'list' },
      });
      expect((parseToolJson(refList).refs as unknown[]).length).toBe(1);

      const refRemove = await client.callTool({
        name: 'rig_ref',
        arguments: { action: 'remove', file: 'bunny-ref.png' },
      });
      expect((parseToolJson(refRemove).refs as unknown[]).length).toBe(0);

      // 5. rig_validate
      const valRes = await client.callTool({
        name: 'rig_validate',
        arguments: {},
      });
      expect(valRes.isError).not.toBe(true);
      const valJson = parseToolJson(valRes);
      expect(valJson.ok).toBe(true);
      expect(valJson.errors).toBe(0);
      expect(valJson.resolvedParts).toBe(104);
      expect((valJson.joints as unknown[]).length).toBe(6);

      // 6. rig_render (sheet + posed gallop frame)
      const renderRes = await client.callTool({
        name: 'rig_render',
        arguments: { view: 'sheet', size: 256 },
      });
      expect(renderRes.isError).not.toBe(true);
      const renderContent = renderRes.content as Array<{
        type: string;
        data?: string;
        mimeType?: string;
      }>;
      const imgPart = renderContent.find((c) => c.type === 'image');
      expect(imgPart).toBeDefined();
      expect(imgPart!.mimeType).toBe('image/png');
      const imgMeta = await sharp(Buffer.from(imgPart!.data!, 'base64')).metadata();
      expect(imgMeta.width).toBe(256);
      expect(imgMeta.height).toBe(256);

      const gallopRes = await client.callTool({
        name: 'rig_render',
        arguments: { view: 'side', clip: 'gallop', t: 0.25, size: 128 },
      });
      expect(gallopRes.isError).not.toBe(true);
      const gallopImg = (gallopRes.content as Array<{ type: string; data?: string }>).find(
        (c) => c.type === 'image',
      );
      expect(gallopImg).toBeDefined();

      // 7. rig_export
      const expRes = await client.callTool({
        name: 'rig_export',
        arguments: { include_luau: true },
      });
      expect(expRes.isError).not.toBe(true);
      const expJson = parseToolJson(expRes);
      expect(typeof expJson.luau).toBe('string');
      expect(expJson.luau as string).toContain('ChangeHistoryService:TryBeginRecording');
      expect(expJson.luau as string).toContain('RigBuilder.new');

      const rbxmxDisk = await fs.readFile(expJson.rbxmxPath as string, 'utf8');
      const luauDisk = await fs.readFile(expJson.luauPath as string, 'utf8');
      expect(rbxmxDisk).toContain('<roblox version="4">');
      expect(luauDisk).toContain('RigBuilder.new');

      expect(transportErrors).toEqual([]);
      expect(stderrChunks.join('')).toContain('http://');
    } finally {
      await client.close().catch(() => {});
      await transport.close().catch(() => {});
    }
  }, 25000);
});

describe('CLI (bin/cli.mjs)', () => {
  it('supports validate, render, and export commands', async () => {
    const tmp = await makeTempDir('stud-rig-cli-');

    const valOk = await execFileAsync(process.execPath, [CLI_BIN, 'validate', BUTTER_BUNNY_PATH]);
    expect(valOk.stdout).toContain('errors: 0');

    // Invalid spec must exit non-zero
    const badFile = path.join(tmp, 'bad.json');
    await fs.writeFile(
      badFile,
      JSON.stringify({
        version: 1,
        meta: { name: 'Bad', idea: '', preset: 'custom', targetHeight: 2, symmetric: false },
        palette: {},
        bones: [{ name: 'Body', parent: null, pivot: [0, 2, 0] }],
        parts: [{ name: 'Body', bone: 'Body', size: [1, 1, 1], pos: [0, 5, 0], color: '#ff0000' }],
      }),
    );
    await expect(execFileAsync(process.execPath, [CLI_BIN, 'validate', badFile])).rejects.toThrow();

    const pngOut = path.join(tmp, 'render.png');
    await execFileAsync(process.execPath, [
      CLI_BIN,
      'render',
      BUTTER_BUNNY_PATH,
      '--view',
      'side',
      '--clip',
      'gallop',
      '--t',
      '0.25',
      '--size',
      '128',
      '-o',
      pngOut,
    ]);
    const meta = await sharp(pngOut).metadata();
    expect(meta.width).toBe(128);
    expect(meta.height).toBe(128);

    const exportDir = path.join(tmp, 'exports');
    await execFileAsync(process.execPath, [
      CLI_BIN,
      'export',
      BUTTER_BUNNY_PATH,
      '--out-dir',
      exportDir,
    ]);
    const rbxmx = await fs.readFile(path.join(exportDir, 'ButterBunnyRig.rbxmx'), 'utf8');
    const luau = await fs.readFile(path.join(exportDir, 'ButterBunnyRig.luau'), 'utf8');
    expect(rbxmx).toContain('<roblox version="4">');
    expect(luau).toContain('RigBuilder.new');
  }, 20000);
});
