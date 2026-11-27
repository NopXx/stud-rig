#!/usr/bin/env node
import { fileURLToPath } from 'node:url';
import { register } from 'tsx/esm/api';

const tsconfigPath = fileURLToPath(new URL('../tsconfig.json', import.meta.url));
register({ tsconfig: tsconfigPath });

try {
  const { startMcpServer } = await import('../src/server/mcp.ts');
  await startMcpServer();
} catch (err) {
  const message = err instanceof Error ? (err.stack ?? err.message) : String(err);
  process.stderr.write(`[stud-rig] Fatal MCP server error: ${message}\n`);
  process.exit(1);
}
