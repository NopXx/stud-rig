import fsSync from 'node:fs';
import fs from 'node:fs/promises';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import WebSocket, { WebSocketServer } from 'ws';
import { exportLuau } from '../core/export/luau';
import { exportRbxmx } from '../core/export/rbxmx';
import { lintRig } from '../core/lints';
import { resolveRig, type ResolvedRig } from '../core/resolve';
import type { ProjectStore } from './store';

export const DEFAULT_PREVIEW_PORT = 5180;

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const DEFAULT_WEB_DIST = path.join(REPO_ROOT, 'dist', 'web');
const MAX_PORT_ATTEMPTS = 50;
const WATCH_DEBOUNCE_MS = 80;
const EXPLICIT_SUPPRESS_MS = 250;

const MIME_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.wasm': 'application/wasm',
};

export type LiveBroadcastAction = 'rig_open' | 'rig_set' | 'rig_patch' | 'rig_ref' | 'file_watch';

export interface BroadcastMeta {
  action?: LiveBroadcastAction;
  revision?: string;
  note?: string;
  changedParts?: string[];
}

export interface PreviewServerHandle {
  url: string;
  broadcast: (project: string, meta?: BroadcastMeta) => void;
  close: () => Promise<void>;
}

function contentTypeFor(filePath: string): string {
  const ext = path.extname(filePath).toLowerCase();
  return MIME_TYPES[ext] ?? 'application/octet-stream';
}

function sendJson(res: http.ServerResponse, status: number, payload: unknown): void {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

function sendText(
  res: http.ServerResponse,
  status: number,
  body: string,
  contentType: string,
  extraHeaders?: Record<string, string>,
): void {
  res.writeHead(status, {
    'Content-Type': contentType,
    'Cache-Control': 'no-store',
    ...extraHeaders,
  });
  res.end(body);
}

function decodePathPart(segment: string): string | null {
  try {
    return decodeURIComponent(segment);
  } catch {
    return null;
  }
}

async function listenWithPortFallback(
  server: http.Server,
  requestedPort: number,
): Promise<number> {
  const maxTries = requestedPort === 0 ? 1 : MAX_PORT_ATTEMPTS;

  for (let offset = 0; offset < maxTries; offset++) {
    const candidate = requestedPort === 0 ? 0 : requestedPort + offset;
    try {
      await new Promise<void>((resolve, reject) => {
        const onError = (err: Error) => {
          server.off('listening', onListening);
          reject(err);
        };
        const onListening = () => {
          server.off('error', onError);
          resolve();
        };
        server.once('error', onError);
        server.once('listening', onListening);
        server.listen(candidate, '127.0.0.1');
      });

      const addr = server.address();
      if (!addr || typeof addr === 'string') {
        throw new Error('Unexpected HTTP server address');
      }
      return addr.port;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'EADDRINUSE' && offset + 1 < maxTries) {
        continue;
      }
      throw err;
    }
  }

  throw new Error(`Unable to bind preview server starting from port ${requestedPort}`);
}

async function handleApiRequest(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  url: URL,
  store: ProjectStore,
): Promise<boolean> {
  const pathname = url.pathname;
  if (!pathname.startsWith('/api/')) {
    return false;
  }

  if (req.method !== 'GET') {
    sendJson(res, 405, { error: 'Method not allowed' });
    return true;
  }

  if (pathname === '/api/projects') {
    const projects = await store.listProjects();
    sendJson(res, 200, { projects });
    return true;
  }

  const refMatch = /^\/api\/project\/([^/]+)\/ref\/([^/]+)$/.exec(pathname);
  if (refMatch) {
    const name = decodePathPart(refMatch[1]);
    const file = decodePathPart(refMatch[2]);
    if (!name || !file) {
      sendJson(res, 400, { error: 'Invalid path encoding' });
      return true;
    }
    try {
      const refPath = await store.getRefPath(name, file);
      const data = await fs.readFile(refPath);
      res.writeHead(200, {
        'Content-Type': contentTypeFor(refPath),
        'Cache-Control': 'no-store',
      });
      res.end(data);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      sendJson(res, msg.includes('Invalid') ? 400 : 404, { error: msg });
    }
    return true;
  }

  const exportMatch = /^\/api\/project\/([^/]+)\/export\/([^/]+)$/.exec(pathname);
  if (exportMatch) {
    const name = decodePathPart(exportMatch[1]);
    const fmt = decodePathPart(exportMatch[2]);
    if (!name || !fmt) {
      sendJson(res, 400, { error: 'Invalid path encoding' });
      return true;
    }
    if (fmt !== 'rbxmx' && fmt !== 'luau') {
      sendJson(res, 400, { error: `Unsupported export format "${fmt}"` });
      return true;
    }

    try {
      const spec = await store.getSpec(name);
      if (fmt === 'rbxmx') {
        const xml = exportRbxmx(spec);
        sendText(res, 200, xml, 'application/xml; charset=utf-8', {
          'Content-Disposition': `attachment; filename="${name}.rbxmx"`,
        });
      } else {
        const standalone =
          url.searchParams.get('standalone') === '1' ||
          url.searchParams.get('standalone') === 'true';
        const luau = exportLuau(spec, { standalone });
        sendText(res, 200, luau, 'text/plain; charset=utf-8', {
          'Content-Disposition': `attachment; filename="${name}.luau"`,
        });
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      sendJson(res, msg.includes('not found') ? 404 : 400, { error: msg });
    }
    return true;
  }

  const projectMatch = /^\/api\/project\/([^/]+)$/.exec(pathname);
  if (projectMatch) {
    const name = decodePathPart(projectMatch[1]);
    if (!name) {
      sendJson(res, 400, { error: 'Invalid project name encoding' });
      return true;
    }
    try {
      const spec = await store.getSpec(name);
      let resolved: ResolvedRig | null = null;
      try {
        resolved = resolveRig(spec);
      } catch {
        resolved = null;
      }
      const lint = lintRig(spec, resolved ?? undefined);
      const refs = await store.listRefs(name);
      sendJson(res, 200, {
        name,
        spec,
        resolved,
        lint,
        refs,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      sendJson(res, msg.includes('Invalid') ? 400 : 404, { error: msg });
    }
    return true;
  }

  sendJson(res, 404, { error: `Unknown API route: ${pathname}` });
  return true;
}

async function handleStaticRequest(
  res: http.ServerResponse,
  url: URL,
  webRoot: string,
): Promise<void> {
  const relRaw = url.pathname === '/' ? 'index.html' : url.pathname.replace(/^\/+/, '');
  let decoded: string;
  try {
    decoded = decodeURIComponent(relRaw);
  } catch {
    sendText(res, 400, 'Bad Request', 'text/plain; charset=utf-8');
    return;
  }

  const resolved = path.resolve(webRoot, decoded);
  if (resolved !== webRoot && !resolved.startsWith(webRoot + path.sep)) {
    sendText(res, 403, 'Forbidden', 'text/plain; charset=utf-8');
    return;
  }

  try {
    const stat = await fs.stat(resolved);
    if (stat.isFile()) {
      const data = await fs.readFile(resolved);
      res.writeHead(200, { 'Content-Type': contentTypeFor(resolved) });
      res.end(data);
      return;
    }
  } catch {
    // Fall through to missing asset handling
  }

  if (url.pathname === '/') {
    sendText(
      res,
      200,
      '<!doctype html><html><body><h1>stud-rig preview server</h1><p>Web UI bundle not built yet. Run <code>npm run build:web</code>.</p></body></html>',
      'text/html; charset=utf-8',
    );
    return;
  }

  sendText(res, 404, 'Not Found', 'text/plain; charset=utf-8');
}

/**
 * Starts the HTTP + WebSocket live preview server serving `dist/web/`, REST project
 * endpoints, and WebSocket update broadcasts. Auto-increments `port` if busy.
 */
export async function startPreviewServer(
  store: ProjectStore,
  port = DEFAULT_PREVIEW_PORT,
  webDistDir = DEFAULT_WEB_DIST,
): Promise<PreviewServerHandle> {
  const webRoot = path.resolve(webDistDir);

  const server = http.createServer((req, res) => {
    void (async () => {
      try {
        const reqUrl = new URL(req.url ?? '/', 'http://127.0.0.1');
        const handled = await handleApiRequest(req, res, reqUrl, store);
        if (!handled) {
          await handleStaticRequest(res, reqUrl, webRoot);
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        if (!res.headersSent) {
          sendJson(res, 400, { error: msg });
        } else {
          res.end();
        }
      }
    })();
  });

  const wss = new WebSocketServer({ server });
  wss.on('error', () => {
    // Suppress unhandled ws server errors during bind fallback / teardown
  });

  const boundPort = await listenWithPortFallback(server, port);
  const url = `http://127.0.0.1:${boundPort}`;

  const lastExplicitBroadcast = new Map<string, number>();

  const broadcast = (project: string, meta?: BroadcastMeta): void => {
    if (meta?.action !== 'file_watch') {
      lastExplicitBroadcast.set(project, Date.now());
    }
    const payload = JSON.stringify({
      type: 'project_updated',
      project,
      ...(meta?.action ? { action: meta.action } : {}),
      ...(meta?.revision ? { revision: meta.revision } : {}),
      ...(meta?.note ? { note: meta.note } : {}),
      ...(meta?.changedParts && meta.changedParts.length > 0
        ? { changedParts: meta.changedParts }
        : {}),
      timestamp: new Date().toISOString(),
    });
    for (const client of wss.clients) {
      if (client.readyState === WebSocket.OPEN) {
        client.send(payload);
      }
    }
  };

  // Watch projects/ on disk so CLI edits, external scripts, or direct rig.json writes trigger live reload
  const watchTimers = new Map<string, ReturnType<typeof setTimeout>>();
  let watcher: fsSync.FSWatcher | null = null;
  try {
    const projectsDir = store.getProjectsDir();
    await fs.mkdir(projectsDir, { recursive: true });
    watcher = fsSync.watch(projectsDir, { recursive: true }, (_eventType, filename) => {
      if (!filename) return;
      const rel = String(filename).replace(/\\/g, '/');
      const parts = rel.split('/').filter(Boolean);
      if (parts.length < 2) return;
      const [projectName, second] = parts;
      if (!projectName || projectName.startsWith('.')) return;
      // Only react to rig.json or refs/* changes (ignore temp files / history / exports)
      if (second !== 'rig.json' && second !== 'refs') return;

      const existing = watchTimers.get(projectName);
      if (existing) clearTimeout(existing);
      watchTimers.set(
        projectName,
        setTimeout(() => {
          watchTimers.delete(projectName);
          const lastAt = lastExplicitBroadcast.get(projectName) ?? 0;
          if (Date.now() - lastAt < EXPLICIT_SUPPRESS_MS) {
            return;
          }
          broadcast(projectName, { action: 'file_watch' });
        }, WATCH_DEBOUNCE_MS),
      );
    });
    watcher.on('error', () => {
      // Ignore transient watcher errors
    });
  } catch {
    watcher = null;
  }

  const close = async (): Promise<void> => {
    for (const timer of watchTimers.values()) {
      clearTimeout(timer);
    }
    watchTimers.clear();
    watcher?.close();
    watcher = null;

    for (const client of wss.clients) {
      client.terminate();
    }
    await new Promise<void>((resolve) => {
      wss.close(() => resolve());
    });
    server.closeAllConnections?.();
    await new Promise<void>((resolve) => {
      server.close(() => resolve());
    });
  };

  return { url, broadcast, close };
}
