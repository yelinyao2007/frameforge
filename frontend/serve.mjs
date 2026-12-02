#!/usr/bin/env node
/**
 * 帧序工坊本地静态服务器（零依赖）。
 *
 * 浏览器仍从 /src/web/ 进入；该前缀映射到 frontend/web/。
 * 浏览器 import 的共享领域层从 /shared/ 读取；/src/lib/ 保留为旧路径兼容映射。
 * 不代理 /api，不读取 backend、test、harness、.data 或工作区其他文件。
 */
import { createServer } from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import { dirname, extname, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const FRONTEND_ROOT = join(ROOT, 'frontend');
const SHARED_ROOT = join(ROOT, 'shared');
const DEFAULT_PORT = Number(process.env.PORT || 4173);

const MOUNTS = [
  { prefix: '/src/web', root: join(FRONTEND_ROOT, 'web') },
  { prefix: '/shared', root: SHARED_ROOT },
  { prefix: '/src/lib', root: SHARED_ROOT }
];

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.jsonl': 'application/x-ndjson; charset=utf-8',
  '.md': 'text/markdown; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon'
};

function resolveStaticFile(urlPath) {
  let decoded;
  try {
    decoded = decodeURIComponent(urlPath);
  } catch {
    return { error: 400 };
  }
  if (decoded.includes('\0') || decoded.includes('\\')) {
    return { error: 403 };
  }

  const mount = MOUNTS.find(
    (candidate) => decoded === candidate.prefix || decoded.startsWith(`${candidate.prefix}/`)
  );
  if (!mount) {
    return { error: 403 };
  }

  const relativePath = decoded.slice(mount.prefix.length).replace(/^\/+/, '');
  if (!relativePath) {
    return { filePath: mount.root };
  }

  const segments = relativePath.split('/');
  if (
    segments.some(
      (segment) => !segment || segment === '.' || segment === '..' || segment.startsWith('.')
    )
  ) {
    return { error: 403 };
  }

  const full = join(mount.root, ...segments);
  if (full !== mount.root && !full.startsWith(mount.root + sep)) {
    return { error: 403 };
  }
  return { filePath: full };
}

function send(res, status, body, headers = {}) {
  res.writeHead(status, {
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    ...headers
  });
  res.end(body);
}

async function handle(req, res) {
  if (!['GET', 'HEAD'].includes(req.method)) {
    send(res, 405, '仅支持 GET / HEAD');
    return;
  }

  const requestUrl = new URL(req.url || '/', 'http://localhost');
  if (requestUrl.pathname === '/') {
    send(res, 302, '', { Location: '/src/web/' });
    return;
  }

  const resolved = resolveStaticFile(requestUrl.pathname);
  if (resolved.error) {
    send(res, resolved.error, resolved.error === 400 ? '路径编码不合法' : '路径不允许访问');
    return;
  }
  let filePath = resolved.filePath;

  try {
    const info = await stat(filePath);
    if (info.isDirectory()) {
      if (!requestUrl.pathname.endsWith('/')) {
        send(res, 302, '', { Location: requestUrl.pathname + '/' });
        return;
      }
      filePath = join(filePath, 'index.html');
    }
    const content = await readFile(filePath);
    send(res, 200, content, {
      'Content-Type': MIME[extname(filePath).toLowerCase()] || 'application/octet-stream',
      'Content-Length': content.length
    });
  } catch (error) {
    if (error && error.code === 'ENOENT') {
      send(res, 404, '未找到该文件');
    } else {
      console.error(error);
      send(res, 500, '服务器内部错误');
    }
  }
}

export function startServer(port = DEFAULT_PORT) {
  const server = createServer((req, res) => {
    handle(req, res).catch((error) => {
      console.error(error);
      send(res, 500, '服务器内部错误');
    });
  });
  return new Promise((resolvePromise, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', () => {
      const address = server.address();
      console.log(`帧序工坊静态前端：http://127.0.0.1:${address.port}/`);
      console.log(`页面入口：http://127.0.0.1:${address.port}/src/web/`);
      console.log('API 需由 backend/main.mjs 独立启动；静态服务器不代理 /api。');
      console.log('按 Ctrl+C 停止。');
      resolvePromise(server);
    });
  });
}

const isMain = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  startServer().catch((error) => {
    console.error('启动失败：', error.message);
    process.exitCode = 1;
  });
}
