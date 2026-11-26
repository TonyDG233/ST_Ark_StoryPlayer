#!/usr/bin/env node
/**
 * 兼容入口（`pnpm calibrator`）：委托拉起纯 Python 标准库版全资产审查台 `server.py`。
 */

import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const dir = path.dirname(fileURLToPath(import.meta.url));
const script = path.join(dir, 'server.py');
const args = [script, ...process.argv.slice(2)];

const candidates = process.platform === 'win32' ? ['python', 'py', 'python3'] : ['python3', 'python'];

function trySpawn(index) {
  if (index >= candidates.length) {
    console.error('[calibrator] 未找到可用的 Python 3 解释器，请直接运行: python3 scripts/calibrator/server.py');
    process.exit(1);
  }
  const cmd = candidates[index];
  const child = spawn(cmd, args, { stdio: 'inherit' });
  child.on('error', () => trySpawn(index + 1));
  child.on('exit', (code) => process.exit(code ?? 0));
}

trySpawn(0);
