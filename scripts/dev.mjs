#!/usr/bin/env node
/**
 * 零依赖双进程开发启动器：静态前端 + 本地 API。
 * 任一子进程退出时停止另一个，避免留下半套服务。
 */
import { spawn } from 'node:child_process';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const children = [];
let shuttingDown = false;
let exitCode = 0;

function shutdown(code = 0, reason = '') {
  if (shuttingDown) {
    return;
  }
  shuttingDown = true;
  exitCode = code;
  if (reason) {
    console.log(reason);
  }
  for (const child of children) {
    if (child.exitCode == null && child.signalCode == null) {
      child.kill();
    }
  }
  setTimeout(() => process.exit(exitCode), 1200);
}

function launch(label, script) {
  const child = spawn(process.execPath, [resolve(ROOT, script)], {
    cwd: ROOT,
    stdio: 'inherit',
    windowsHide: true
  });
  child.on('error', (error) => {
    console.error(`[dev] ${label} 启动失败：${error.message}`);
    shutdown(1);
  });
  child.on('exit', (code, signal) => {
    if (!shuttingDown) {
      shutdown(code ?? 1, `[dev] ${label} 已退出（${signal || code}），停止另一进程。`);
    }
  });
  children.push(child);
  return child;
}

process.on('SIGINT', () => shutdown(0, '\n[dev] 收到 Ctrl+C，正在停止两个进程。'));
process.on('SIGTERM', () => shutdown(0, '[dev] 收到终止信号，正在停止两个进程。'));

console.log('[dev] 启动本地 API 与静态前端；Ctrl+C 同时停止。');
launch('API', 'backend/main.mjs');
launch('静态前端', 'frontend/serve.mjs');
