#!/usr/bin/env node
/**
 * 兼容入口：静态前端实现已迁移到 frontend/serve.mjs。
 * `node scripts/serve.mjs` 与 `npm start` / `npm run web` 保持可用。
 */
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { startServer } from '../frontend/serve.mjs';

export * from '../frontend/serve.mjs';

const isMain = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  startServer().catch((error) => {
    console.error('启动失败：', error.message);
    process.exitCode = 1;
  });
}
