#!/usr/bin/env node
/**
 * 帧序工坊 API 服务（零依赖）。
 * 进程边界：浏览器只通过本服务读写；项目文件是唯一持久化权威。
 */
import { createReadStream } from 'node:fs';
import { stat, realpath } from 'node:fs/promises';
import { createServer } from 'node:http';
import { dirname, extname, isAbsolute, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  ProjectValidationError,
  createProject,
  getShot,
  normalizeProject
} from '../shared/model.js';
import { createId, nowIso } from '../shared/ids.js';
import { splitScript } from '../shared/split.js';
import { rerollShot, updateShot } from '../shared/editing.js';
import { computeMetrics } from '../shared/review.js';
import { ProjectStore, StoreConflictError, StoreNotFoundError } from './store.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const DEFAULT_PORT = 8787;
const BODY_LIMIT = 20 * 1024 * 1024;
const DEFAULT_CORS_ORIGINS = ['http://127.0.0.1:4173', 'http://localhost:4173'];
const MEDIA_TYPES = {
  '.mp4': 'video/mp4',
  '.m4v': 'video/x-m4v',
  '.mov': 'video/quicktime',
  '.webm': 'video/webm',
  '.ogv': 'video/ogg',
  '.ogg': 'video/ogg',
  '.mkv': 'video/x-matroska',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif'
};

class HttpError extends Error {
  constructor(status, code, message, details, currentRevision) {
    super(message);
    this.name = 'HttpError';
    this.status = status;
    this.code = code;
    this.details = details;
    this.currentRevision = currentRevision;
    this.headers = {};
  }
}

function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function requirePositiveInteger(value, field) {
  if (!Number.isInteger(value) || value < 1) {
    throw new HttpError(400, 'bad_request', `${field} 必须是大于等于 1 的整数。`);
  }
  return value;
}

function normalizeOrThrow(input) {
  try {
    return normalizeProject(input);
  } catch (error) {
    if (error instanceof ProjectValidationError) {
      throw new HttpError(400, 'validation_error', error.message, {
        errors: error.errors
      });
    }
    throw error;
  }
}

function resultError(result, currentRevision) {
  if (result.code === 'revision-conflict') {
    return new HttpError(
      409,
      'revision_conflict',
      result.message,
      {
        ...result.conflict,
        expectedShotRevision: result.conflict.expectedRevision,
        actualShotRevision: result.conflict.actualRevision
      },
      currentRevision
    );
  }
  if (result.code === 'shot-not-found') {
    return new HttpError(404, 'not_found', result.message);
  }
  return new HttpError(400, 'validation_error', result.message, {
    reason: result.code,
    ...(result.errors ? { errors: result.errors } : {})
  });
}

function readJson(req) {
  return new Promise((resolvePromise, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > BODY_LIMIT) {
        reject(new HttpError(400, 'bad_request', '请求体超过 20 MB 限制。'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      const text = Buffer.concat(chunks).toString('utf8').trim();
      if (!text) {
        resolvePromise({});
        return;
      }
      try {
        const parsed = JSON.parse(text);
        if (!isPlainObject(parsed)) {
          reject(new HttpError(400, 'invalid_json', '请求体必须是 JSON 对象。'));
          return;
        }
        resolvePromise(parsed);
      } catch (error) {
        reject(new HttpError(400, 'invalid_json', `JSON 解析失败：${error.message}`));
      }
    });
    req.on('error', reject);
  });
}

function sendJson(res, status, payload, headers = {}) {
  const body = `${JSON.stringify(payload)}\n`;
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    ...headers
  });
  res.end(body);
}

function sendNoContent(res, headers = {}) {
  res.writeHead(204, {
    'Cache-Control': 'no-store',
    ...headers
  });
  res.end();
}

function corsHeaders(origin, corsOrigins) {
  if (!origin || !corsOrigins.includes(origin)) {
    return {};
  }
  return {
    'Access-Control-Allow-Origin': origin,
    Vary: 'Origin'
  };
}

function decodeSegments(pathname) {
  const raw = pathname.split('/').filter(Boolean);
  try {
    return raw.map((segment) => decodeURIComponent(segment));
  } catch {
    throw new HttpError(400, 'bad_request', 'URL 编码不合法。');
  }
}

function pathStaysInside(root, target) {
  const rel = relative(root, target);
  return rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel);
}

function validateMediaReference(value) {
  if (typeof value !== 'string' || !value.trim()) {
    return null;
  }
  const ref = value.trim();
  if (ref.includes('\0')) {
    return null;
  }
  const segments = ref.split(/[\\/]+/);
  if (
    segments.some((segment) => !segment || segment === '.' || segment === '..') ||
    isAbsolute(ref) ||
    /^[a-zA-Z]:/.test(ref) ||
    /^[\\/]/.test(ref)
  ) {
    return null;
  }
  return ref;
}

async function resolveMediaFile(mediaRoot, reference) {
  const ref = validateMediaReference(reference);
  if (!ref) {
    return { status: 404 };
  }
  let root;
  try {
    root = await realpath(resolve(mediaRoot));
    const rootStat = await stat(root);
    if (!rootStat.isDirectory()) {
      return { status: 503 };
    }
  } catch {
    return { status: 503 };
  }
  const candidate = resolve(root, ref);
  if (!pathStaysInside(root, candidate)) {
    return { status: 404 };
  }
  let actual;
  let info;
  try {
    actual = await realpath(candidate);
    info = await stat(actual);
  } catch {
    return { status: 404 };
  }
  if (!info.isFile() || !pathStaysInside(root, actual)) {
    return { status: 404 };
  }
  const type = MEDIA_TYPES[extname(actual).toLowerCase()];
  if (!type) {
    // 媒体路由只服务已知的音频 / 视频 / 图片扩展名，避免把素材根目录中的文本正文
    // 通过 application/octet-stream 暴露出去。
    return { status: 404 };
  }
  return {
    status: 200,
    path: actual,
    size: info.size,
    type
  };
}

function parseByteRange(header, size) {
  if (typeof header !== 'string') {
    return null;
  }
  const match = header.match(/^bytes=([^,]+)$/i);
  if (!match) {
    return null;
  }
  const spec = match[1].trim();
  if (spec.startsWith('-')) {
    const suffix = Number(spec.slice(1));
    if (!Number.isInteger(suffix) || suffix <= 0 || size <= 0) {
      return null;
    }
    return { start: Math.max(0, size - suffix), end: size - 1 };
  }
  const parts = spec.split('-');
  if (parts.length !== 2 || !/^\d+$/.test(parts[0])) {
    return null;
  }
  const start = Number(parts[0]);
  if (!Number.isSafeInteger(start) || start < 0 || start >= size) {
    return null;
  }
  let end = size - 1;
  if (parts[1]) {
    if (!/^\d+$/.test(parts[1])) {
      return null;
    }
    end = Number(parts[1]);
    if (!Number.isSafeInteger(end) || end < start) {
      return null;
    }
    end = Math.min(end, size - 1);
  }
  return { start, end };
}

async function serveMedia(req, res, { store, mediaRoot }, attemptId) {
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    throw methodNotAllowed(['GET', 'HEAD']);
  }
  if (!mediaRoot) {
    throw new HttpError(
      503,
      'media_root_unconfigured',
      '未配置 FRAMEFORGE_MEDIA_ROOT，无法读取本地授权素材。'
    );
  }
  const found = store.findAttempt(attemptId);
  if (!found || found.attempt.sample?.kind !== 'file') {
    throw new HttpError(404, 'not_found', '未找到可播放的本地样片。');
  }
  const media = await resolveMediaFile(mediaRoot, found.attempt.sample.value);
  if (media.status === 503) {
    throw new HttpError(
      503,
      'media_root_unavailable',
      'FRAMEFORGE_MEDIA_ROOT 不可读或不是目录。'
    );
  }
  if (media.status === 404) {
    throw new HttpError(404, 'not_found', '未找到可播放的本地样片。');
  }

  const rangeHeader = req.headers.range;
  let range = null;
  if (rangeHeader != null) {
    range = parseByteRange(rangeHeader, media.size);
    if (!range) {
      res.writeHead(416, {
        'Content-Type': 'text/plain; charset=utf-8',
        'Content-Length': '0',
        'Accept-Ranges': 'bytes',
        'Content-Range': `bytes */${media.size}`,
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff'
      });
      res.end();
      return;
    }
  }

  const headers = {
    'Content-Type': media.type,
    'Accept-Ranges': 'bytes',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff'
  };
  if (range) {
    headers['Content-Range'] = `bytes ${range.start}-${range.end}/${media.size}`;
    headers['Content-Length'] = String(range.end - range.start + 1);
  } else {
    headers['Content-Length'] = String(media.size);
  }
  res.writeHead(range ? 206 : 200, headers);
  if (req.method === 'HEAD') {
    res.end();
    return;
  }
  const stream = range
    ? createReadStream(media.path, { start: range.start, end: range.end })
    : createReadStream(media.path);
  stream.on('error', () => {
    res.destroy();
  });
  stream.pipe(res);
}

function methodNotAllowed(methods) {
  const error = new HttpError(
    405,
    'method_not_allowed',
    `该资源仅支持 ${methods.join(' / ')}。`
  );
  error.headers.Allow = methods.join(', ');
  return error;
}

async function dispatch(req, res, { store, mediaRoot }) {
  const requestUrl = new URL(req.url || '/', 'http://127.0.0.1');
  if (!requestUrl.pathname.startsWith('/api/')) {
    throw new HttpError(404, 'not_found', '未找到 API 路径。');
  }
  const segments = decodeSegments(requestUrl.pathname);

  if (segments.length === 2 && segments[0] === 'api' && segments[1] === 'health') {
    if (req.method !== 'GET') {
      throw methodNotAllowed(['GET']);
    }
    return sendJson(res, 200, {
      ok: true,
      service: 'frameforge-api',
      schemaVersion: 1
    });
  }

  if (segments[0] === 'api' && segments[1] === 'media') {
    if (segments.length !== 3) {
      throw new HttpError(404, 'not_found', '未找到媒体路径。');
    }
    return serveMedia(req, res, { store, mediaRoot }, segments[2]);
  }

  if (segments[0] !== 'api' || segments[1] !== 'projects') {
    throw new HttpError(404, 'not_found', '未找到 API 路径。');
  }

  if (segments.length === 2) {
    if (req.method === 'GET') {
      return sendJson(res, 200, { projects: store.list() });
    }
    if (req.method === 'POST') {
      const body = await readJson(req);
      const name = body.name == null ? '未命名项目' : body.name;
      if (typeof name !== 'string' || !name.trim()) {
        throw new HttpError(400, 'bad_request', 'name 必须是非空字符串。');
      }
      if (body.scriptText != null && typeof body.scriptText !== 'string') {
        throw new HttpError(400, 'bad_request', 'scriptText 必须是字符串。');
      }
      const project = normalizeOrThrow(
        createProject({
          name: name.trim(),
          scriptText: body.scriptText || '',
          now: nowIso()
        })
      );
      const result = await store.create(project);
      return sendJson(res, 201, result);
    }
    throw methodNotAllowed(['GET', 'POST']);
  }

  if (segments.length === 3 && segments[2] === 'import') {
    if (req.method !== 'POST') {
      throw methodNotAllowed(['POST']);
    }
    const body = await readJson(req);
    if (!isPlainObject(body.project)) {
      throw new HttpError(400, 'bad_request', 'project 必须是 JSON 对象。');
    }
    const normalized = normalizeOrThrow(body.project);
    if (store.has(normalized.id)) {
      if (body.replace === true) {
        const result = await store.replace(normalized.id, normalized);
        return sendJson(res, 201, result);
      }
      let nextId = createId('project');
      while (store.has(nextId)) {
        nextId = createId('project');
      }
      normalized.id = nextId;
      const result = await store.create(normalized);
      return sendJson(res, 201, result);
    }
    const result = await store.create(normalized);
    return sendJson(res, 201, result);
  }

  const projectId = segments[2];
  if (!projectId) {
    throw new HttpError(404, 'not_found', '缺少项目 id。');
  }

  try {
    if (segments.length === 3) {
      if (req.method === 'GET') {
        return sendJson(res, 200, store.get(projectId));
      }
      if (req.method === 'PATCH') {
        const body = await readJson(req);
        const expectedRevision = requirePositiveInteger(
          body.expectedRevision,
          'expectedRevision'
        );
        if (body.name == null && body.scriptText == null) {
          throw new HttpError(400, 'bad_request', '至少提供 name 或 scriptText。');
        }
        if (body.name != null && (typeof body.name !== 'string' || !body.name.trim())) {
          throw new HttpError(400, 'bad_request', 'name 必须是非空字符串。');
        }
        if (body.scriptText != null && typeof body.scriptText !== 'string') {
          throw new HttpError(400, 'bad_request', 'scriptText 必须是字符串。');
        }
        const result = await store.transact(projectId, expectedRevision, (project) => {
          if (body.name != null) {
            project.name = body.name.trim();
          }
          if (body.scriptText != null) {
            if (project.shots.length > 0 && body.scriptText !== project.scriptText) {
              throw new HttpError(
                400,
                'validation_error',
                '已有镜头时不能直接改写剧本，否则 source 偏移与镜头原文会失效；请通过整本重拆流程写入。',
                { reason: 'script-change-requires-resplit' }
              );
            }
            project.scriptText = body.scriptText;
          }
          project.updatedAt = nowIso();
          return { project: normalizeOrThrow(project) };
        });
        return sendJson(res, 200, {
          project: result.project,
          revision: result.revision
        });
      }
      if (req.method === 'PUT') {
        const body = await readJson(req);
        const expectedRevision = requirePositiveInteger(
          body.expectedRevision,
          'expectedRevision'
        );
        if (!isPlainObject(body.project)) {
          throw new HttpError(400, 'bad_request', 'project 必须是 JSON 对象。');
        }
        if (body.project.id !== projectId) {
          throw new HttpError(400, 'bad_request', 'project.id 必须与 URL 中的项目 id 一致。');
        }
        const result = await store.transact(projectId, expectedRevision, () => ({
          project: normalizeOrThrow(body.project)
        }));
        return sendJson(res, 200, {
          project: result.project,
          revision: result.revision
        });
      }
      throw methodNotAllowed(['GET', 'PATCH', 'PUT']);
    }

    if (segments.length === 4 && segments[3] === 'score') {
      if (req.method !== 'GET') {
        throw methodNotAllowed(['GET']);
      }
      const current = store.get(projectId);
      return sendJson(res, 200, {
        metrics: computeMetrics(current.project),
        revision: current.revision
      });
    }

    if (segments.length === 4 && segments[3] === 'split') {
      if (req.method !== 'POST') {
        throw methodNotAllowed(['POST']);
      }
      const body = await readJson(req);
      const expectedRevision = requirePositiveInteger(
        body.expectedRevision,
        'expectedRevision'
      );
      if (typeof body.scriptText !== 'string') {
        throw new HttpError(400, 'bad_request', 'scriptText 必须是字符串。');
      }
      const result = await store.transact(projectId, expectedRevision, (project) => {
        if (project.shots.length > 0) {
          throw new HttpError(
            409,
            'resplit-not-supported',
            '项目已有镜头，初始拆镜接口不会静默覆盖；请使用整本重拆预览与应用流程。'
          );
        }
        project.scriptText = body.scriptText;
        const { shots, warnings } = splitScript(body.scriptText, { now: nowIso() });
        project.shots = shots;
        project.rules.targetShotIds = [];
        project.updatedAt = nowIso();
        return {
          project: normalizeOrThrow(project),
          value: { warnings }
        };
      });
      return sendJson(res, 200, {
        project: result.project,
        revision: result.revision,
        warnings: result.value.warnings
      });
    }

    if (segments.length === 5 && segments[3] === 'shots') {
      if (req.method !== 'PATCH') {
        throw methodNotAllowed(['PATCH']);
      }
      const shotId = segments[4];
      const body = await readJson(req);
      const expectedRevision = requirePositiveInteger(
        body.expectedRevision,
        'expectedRevision'
      );
      const expectedShotRevision = requirePositiveInteger(
        body.expectedShotRevision,
        'expectedShotRevision'
      );
      const patch = body.patch;
      if (!isPlainObject(patch)) {
        throw new HttpError(400, 'bad_request', 'patch 必须是 JSON 对象。');
      }
      const result = await store.transact(
        projectId,
        expectedRevision,
        (project, currentRevision) => {
          const updated = updateShot(project, shotId, patch, {
            expectedRevision: expectedShotRevision,
            now: nowIso()
          });
          if (!updated.ok) {
            throw resultError(updated, currentRevision);
          }
          const normalized = normalizeOrThrow(updated.project);
          const shot = getShot(normalized, shotId);
          return {
            project: normalized,
            value: { shot, warnings: updated.warnings || [] }
          };
        }
      );
      return sendJson(res, 200, {
        project: result.project,
        shot: result.value.shot,
        revision: result.revision,
        warnings: result.value.warnings
      });
    }

    if (segments.length === 6 && segments[3] === 'shots' && segments[5] === 'reroll') {
      if (req.method !== 'POST') {
        throw methodNotAllowed(['POST']);
      }
      const shotId = segments[4];
      const body = await readJson(req);
      const expectedRevision = requirePositiveInteger(
        body.expectedRevision,
        'expectedRevision'
      );
      const expectedShotRevision = requirePositiveInteger(
        body.expectedShotRevision,
        'expectedShotRevision'
      );
      if (body.patch != null && !isPlainObject(body.patch)) {
        throw new HttpError(400, 'bad_request', 'patch 必须是 JSON 对象。');
      }
      const result = await store.transact(
        projectId,
        expectedRevision,
        (project, currentRevision) => {
          let working = project;
          let shotRevision = expectedShotRevision;
          let patchWarnings = [];
          if (isPlainObject(body.patch) && Object.keys(body.patch).length > 0) {
            const updated = updateShot(working, shotId, body.patch, {
              expectedRevision: shotRevision,
              now: nowIso()
            });
            if (!updated.ok) {
              throw resultError(updated, currentRevision);
            }
            working = updated.project;
            shotRevision = updated.shot.revision;
            patchWarnings = updated.warnings || [];
          }
          const rerolled = rerollShot(working, shotId, {
            expectedRevision: shotRevision,
            now: nowIso()
          });
          if (!rerolled.ok) {
            throw resultError(rerolled, currentRevision);
          }
          const normalized = normalizeOrThrow(rerolled.project);
          const shot = getShot(normalized, shotId);
          return {
            project: normalized,
            value: {
              shot,
              changedFields: rerolled.changedFields,
              warnings: [...patchWarnings, ...(rerolled.warnings || [])]
            }
          };
        }
      );
      return sendJson(res, 200, {
        project: result.project,
        shot: result.value.shot,
        revision: result.revision,
        changedFields: result.value.changedFields,
        warnings: result.value.warnings
      });
    }

    throw new HttpError(404, 'not_found', '未找到 API 路径。');
  } catch (error) {
    if (error instanceof StoreNotFoundError) {
      throw new HttpError(404, 'not_found', `未找到项目：${projectId}`);
    }
    if (error instanceof StoreConflictError) {
      throw new HttpError(
        409,
        'revision_conflict',
        `项目已被更新：期望 revision ${error.expectedRevision}，当前 revision ${error.actualRevision}。请重新加载后再保存。`,
        {
          expectedRevision: error.expectedRevision,
          actualRevision: error.actualRevision
        },
        error.actualRevision
      );
    }
    throw error;
  }
}

export async function startApiServer({
  dataDir = process.env.FRAMEFORGE_DATA_DIR || resolve(ROOT, '.data', 'projects'),
  port = Number(process.env.API_PORT || DEFAULT_PORT),
  host = '127.0.0.1',
  corsOrigins = process.env.FRAMEFORGE_CORS_ORIGINS
    ? process.env.FRAMEFORGE_CORS_ORIGINS.split(',')
        .map((item) => item.trim())
        .filter(Boolean)
    : DEFAULT_CORS_ORIGINS,
  mediaRoot = process.env.FRAMEFORGE_MEDIA_ROOT || null
} = {}) {
  const store = await new ProjectStore({ dataDir }).init();
  const server = createServer((req, res) => {
    const origin = req.headers.origin;
    const baseHeaders = corsHeaders(origin, corsOrigins);
    for (const [name, value] of Object.entries(baseHeaders)) {
      res.setHeader(name, value);
    }
    if (origin && !corsOrigins.includes(origin)) {
      sendJson(
        res,
        403,
        {
          error: {
            code: 'cors_not_allowed',
            message: `来源不在允许列表中：${origin}`
          }
        },
        { 'Content-Type': 'application/json; charset=utf-8' }
      );
      return;
    }

    if (req.method === 'OPTIONS') {
      sendNoContent(res, {
        ...baseHeaders,
        'Access-Control-Allow-Methods': 'GET, HEAD, POST, PATCH, PUT, OPTIONS',
        'Access-Control-Allow-Headers': 'Content-Type',
        'Access-Control-Max-Age': '600'
      });
      return;
    }

    dispatch(req, res, { store, mediaRoot })
      .catch((error) => {
        const httpError =
          error instanceof HttpError
            ? error
            : new HttpError(
                500,
                'internal_error',
                '服务端内部错误。'
              );
        if (!(error instanceof HttpError)) {
          console.error(error);
        }
        const payload = {
          error: {
            code: httpError.code,
            message: httpError.message
          }
        };
        if (httpError.details !== undefined) {
          payload.error.details = httpError.details;
        }
        if (httpError.currentRevision !== undefined) {
          payload.error.currentRevision = httpError.currentRevision;
        }
        sendJson(res, httpError.status, payload, {
          ...baseHeaders,
          ...(httpError.headers || {})
        });
      })
      .finally(() => {
        // 响应已由 dispatch 或错误分支写出。
      });
  });

  await new Promise((resolvePromise, reject) => {
    server.once('error', reject);
    server.listen(port, host, () => resolvePromise());
  });
  const address = server.address();
  const actualPort = typeof address === 'object' && address ? address.port : port;

  return {
    server,
    store,
    dataDir: store.dataDir,
    host,
    port: actualPort,
    url: `http://${host}:${actualPort}`,
    corsOrigins,
    mediaRoot,
    async close() {
      await new Promise((resolvePromise, reject) => {
        server.close((error) => (error ? reject(error) : resolvePromise()));
        if (typeof server.closeAllConnections === 'function') {
          server.closeAllConnections();
        }
      });
    }
  };
}

const isMain = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const instance = await startApiServer();
  console.log(`帧序工坊 API 已启动：${instance.url}`);
  console.log(`数据目录：${instance.dataDir}`);
  console.log(`允许来源：${instance.corsOrigins.join(', ') || '（无）'}`);
  console.log('仅绑定 127.0.0.1；按 Ctrl+C 停止。');
  const shutdown = async () => {
    await instance.close().catch(() => {});
    process.exit(0);
  };
  process.once('SIGINT', shutdown);
  process.once('SIGTERM', shutdown);
}
