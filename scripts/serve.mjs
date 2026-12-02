#!/usr/bin/env node
/**
 * 帧序工坊本地静态服务器（零依赖）。
 * 只读取仓库内文件，不代理、不上传、不发起任何外部请求。
 */
import { createServer } from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import { dirname, extname, join, normalize, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const DEFAULT_PORT = Number(process.env.PORT || 4173);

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

function resolveInsideRoot(urlPath) {
  const decoded = decodeURIComponent(urlPath.split('?')[0]);
  const normalized = normalize(decoded).replace(/^([/\\])+/, '');
  const full = join(ROOT, normalized);
  if (full !== ROOT && !full.startsWith(ROOT + sep)) {
    return null;
  }
  return full;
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

  let filePath = resolveInsideRoot(requestUrl.pathname);
  if (!filePath) {
    send(res, 403, '路径不合法');
    return;
  }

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
      console.log(`帧序工坊已启动：http://127.0.0.1:${address.port}/`);
      console.log(`页面入口：http://127.0.0.1:${address.port}/src/web/`);
      console.log('按 Ctrl+C 停止。所有文件均来自本地仓库，无需联网。');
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
