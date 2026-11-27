#!/usr/bin/env node
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { register } from 'tsx/esm/api';

const tsconfigPath = fileURLToPath(new URL('../tsconfig.json', import.meta.url));
register({ tsconfig: tsconfigPath });

const { ANIM_CLIPS } = await import('../src/core/anim.ts');
const { exportLuau } = await import('../src/core/export/luau.ts');
const { exportRbxmx } = await import('../src/core/export/rbxmx.ts');
const { lintRig } = await import('../src/core/lints.ts');
const { renderRig } = await import('../src/core/raster.ts');
const { resolveRig } = await import('../src/core/resolve.ts');
const { zRigSpec } = await import('../src/core/schema.ts');
const { DEFAULT_PREVIEW_PORT, startPreviewServer } = await import('../src/server/http.ts');
const { ProjectStore } = await import('../src/server/store.ts');

const VALID_VIEWS = new Set([
  'sheet',
  'front',
  'side',
  'back',
  'top',
  'threequarter_front',
  'threequarter_back',
]);
const VALID_CLIPS = new Set(ANIM_CLIPS);

function printHelp() {
  process.stdout.write(
    [
      'stud-rig CLI',
      '',
      'Usage:',
      '  stud-rig validate <file.json>',
      '  stud-rig render <file.json> [--view sheet] [--clip rest] [--t 0] [--size 512] -o <out.png>',
      '  stud-rig export <file.json> [--out-dir exports/] [--standalone]',
      '  stud-rig preview [project] [--port 5180]',
      '',
    ].join('\n'),
  );
}

function parseArgs(argv) {
  const positional = [];
  const flags = new Map();

  for (let i = 0; i < argv.length; i++) {
    const token = argv[i];
    if (token === '-h' || token === '--help') {
      flags.set('help', 'true');
      continue;
    }
    if (token === '-o' || token === '--out') {
      const val = argv[++i];
      if (!val) throw new Error(`Missing value after ${token}`);
      flags.set('out', val);
      continue;
    }
    if (token.startsWith('--')) {
      const eqIdx = token.indexOf('=');
      if (eqIdx !== -1) {
        flags.set(token.slice(2, eqIdx), token.slice(eqIdx + 1));
      } else {
        const key = token.slice(2);
        const next = argv[i + 1];
        if (next !== undefined && !/^-[A-Za-z-]/.test(next)) {
          flags.set(key, next);
          i++;
        } else {
          flags.set(key, 'true');
        }
      }
      continue;
    }
    positional.push(token);
  }

  return { positional, flags };
}

async function loadSpecFile(fileArg) {
  if (!fileArg) {
    throw new Error('Missing <file.json> argument');
  }
  const absPath = path.resolve(process.cwd(), fileArg);
  const raw = await fs.readFile(absPath, 'utf8');
  return zRigSpec.parse(JSON.parse(raw));
}

async function cmdValidate(positional) {
  const spec = await loadSpecFile(positional[0]);
  const report = lintRig(spec);

  let resolvedCount = spec.parts.length;
  try {
    resolvedCount = resolveRig(spec).parts.length;
  } catch {
    // Reported inside lint issues
  }

  process.stdout.write(
    `${spec.meta.name}: authored=${spec.parts.length} resolved=${resolvedCount} errors: ${report.errors}, warnings: ${report.warnings}, infos: ${report.infos}\n`,
  );
  for (const issue of report.issues) {
    process.stdout.write(`  [${issue.severity}] ${issue.code}: ${issue.message}\n`);
  }

  if (!report.ok) {
    process.exitCode = 1;
  }
}

async function cmdRender(positional, flags) {
  const spec = await loadSpecFile(positional[0]);
  const view = flags.get('view') ?? 'sheet';
  if (!VALID_VIEWS.has(view)) {
    throw new Error(`Invalid --view "${view}"`);
  }

  const clip = flags.get('clip') ?? 'rest';
  if (!VALID_CLIPS.has(clip)) {
    throw new Error(`Invalid --clip "${clip}"`);
  }

  const tRaw = flags.get('t');
  const t = tRaw !== undefined ? Number(tRaw) : 0;
  if (!Number.isFinite(t)) {
    throw new Error(`Invalid --t value "${tRaw}"`);
  }

  const sizeRaw = flags.get('size');
  const size = sizeRaw !== undefined ? Number(sizeRaw) : 512;
  if (!Number.isFinite(size) || size < 16) {
    throw new Error(`Invalid --size value "${sizeRaw}"`);
  }

  const outArg = flags.get('out');
  if (!outArg) {
    throw new Error('Missing required -o <out.png> output path');
  }
  const outPath = path.resolve(process.cwd(), outArg);
  await fs.mkdir(path.dirname(outPath), { recursive: true });

  const png = await renderRig(spec, { view, clip, t, size });
  await fs.writeFile(outPath, png);
  process.stdout.write(`Rendered ${outPath} (${png.byteLength} bytes)\n`);
}

async function cmdExport(positional, flags) {
  const spec = await loadSpecFile(positional[0]);
  const outDir = path.resolve(process.cwd(), flags.get('out-dir') ?? 'exports');
  const standalone = flags.get('standalone') === 'true' || flags.get('standalone') === '1';

  await fs.mkdir(outDir, { recursive: true });
  const safeBase = spec.meta.name.replace(/[^A-Za-z0-9._-]+/g, '_') || 'rig';
  const rbxmxPath = path.join(outDir, `${safeBase}.rbxmx`);
  const luauPath = path.join(outDir, `${safeBase}.luau`);

  const rbxmx = exportRbxmx(spec);
  const luau = exportLuau(spec, { standalone });

  await Promise.all([
    fs.writeFile(rbxmxPath, rbxmx, 'utf8'),
    fs.writeFile(luauPath, luau, 'utf8'),
  ]);

  process.stdout.write(`Exported ${rbxmxPath}\nExported ${luauPath}\n`);
}

async function cmdPreview(positional, flags) {
  const store = new ProjectStore();
  const portRaw = flags.get('port');
  const port = portRaw !== undefined ? Number(portRaw) : DEFAULT_PREVIEW_PORT;
  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    throw new Error(`Invalid --port "${portRaw}"`);
  }

  const target = positional[0];
  let queryProject = target;
  if (target && target.endsWith('.json')) {
    const spec = await loadSpecFile(target);
    const projectName = spec.meta.name.replace(/[^A-Za-z0-9._-]+/g, '_') || 'preview';
    await store.open(projectName, {
      idea: spec.meta.idea,
      preset: spec.meta.preset,
      targetHeight: spec.meta.targetHeight,
      symmetric: spec.meta.symmetric,
    });
    await store.setSpec(projectName, spec);
    queryProject = projectName;
  }

  const server = await startPreviewServer(store, port);
  const suffix = queryProject ? `/?project=${encodeURIComponent(queryProject)}` : '';
  process.stdout.write(`Preview server listening at ${server.url}${suffix}\n`);

  const shutdown = () => {
    void server.close().finally(() => process.exit(0));
  };
  process.once('SIGINT', shutdown);
  process.once('SIGTERM', shutdown);
}

async function main() {
  const { positional, flags } = parseArgs(process.argv.slice(2));
  const command = positional[0];

  if (!command || flags.has('help') || command === 'help') {
    printHelp();
    return;
  }

  const rest = positional.slice(1);
  switch (command) {
    case 'validate':
      await cmdValidate(rest);
      break;
    case 'render':
      await cmdRender(rest, flags);
      break;
    case 'export':
      await cmdExport(rest, flags);
      break;
    case 'preview':
      await cmdPreview(rest, flags);
      break;
    default:
      throw new Error(`Unknown command "${command}". Run with --help for usage.`);
  }
}

main().catch((err) => {
  const message = err instanceof Error ? err.message : String(err);
  process.stderr.write(`Error: ${message}\n`);
  process.exit(1);
});
