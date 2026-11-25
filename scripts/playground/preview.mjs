#!/usr/bin/env node
/**
 * 统一本地预览入口：先构建一次 dist/，随后并行启动 `build.mjs --watch` 与本地资产代理服务。
 */

import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const BUILD_SCRIPT = path.join(ROOT_DIR, 'scripts', 'build.mjs');
const SERVER_SCRIPT = path.join(ROOT_DIR, 'scripts', 'playground', 'server.mjs');

function runOnce(script, args = []) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [script, ...args], {
      cwd: ROOT_DIR,
      stdio: 'inherit',
    });
    child.on('exit', (code) => {
      if (code === 0) {
        resolve();
      } else {
        reject(new Error(`${path.basename(script)} exited with code ${code ?? 'null'}`));
      }
    });
    child.on('error', reject);
  });
}

async function main() {
  const extraArgs = process.argv.slice(2);
  await runOnce(BUILD_SCRIPT);

  const watcher = spawn(process.execPath, [BUILD_SCRIPT, '--watch'], {
    cwd: ROOT_DIR,
    stdio: 'inherit',
  });
  const server = spawn(process.execPath, [SERVER_SCRIPT, ...extraArgs], {
    cwd: ROOT_DIR,
    stdio: 'inherit',
  });

  const shutdown = () => {
    watcher.kill('SIGTERM');
    server.kill('SIGTERM');
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);

  server.on('exit', (code) => {
    watcher.kill('SIGTERM');
    process.exit(code ?? 0);
  });
}

main().catch((error) => {
  console.error(`[preview] ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
});
