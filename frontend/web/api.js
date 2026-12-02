/**
 * 浏览器到本地 API 的唯一入口。
 * 默认 http://127.0.0.1:8787/api，可由 globalThis.FRAMEFORGE_API_BASE 覆盖。
 */
const DEFAULT_API_BASE = 'http://127.0.0.1:8787/api';

function resolveBase(value) {
  const text = typeof value === 'string' && value.trim() ? value.trim() : DEFAULT_API_BASE;
  return text.replace(/\/+$/, '');
}

export const API_BASE = resolveBase(globalThis.FRAMEFORGE_API_BASE);

export class ApiError extends Error {
  constructor({ status = 0, code = 'network_error', message, details, currentRevision } = {}) {
    super(message || 'API 请求失败。');
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
    this.details = details;
    this.currentRevision = currentRevision;
  }
}

async function request(path, { method = 'GET', body, timeoutMs = 15000 } = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  let response;
  try {
    response = await fetch(`${API_BASE}${path}`, {
      method,
      headers: {
        Accept: 'application/json',
        ...(body === undefined ? {} : { 'Content-Type': 'application/json' })
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: controller.signal
    });
  } catch (error) {
    const timeout = error?.name === 'AbortError';
    throw new ApiError({
      status: 0,
      code: timeout ? 'timeout' : 'network_error',
      message: timeout
        ? `API 请求超时：${API_BASE}`
        : `无法连接 API：${API_BASE}。请确认 npm run api 已启动。`
    });
  } finally {
    clearTimeout(timer);
  }

  const text = await response.text();
  let payload = null;
  if (text) {
    try {
      payload = JSON.parse(text);
    } catch {
      throw new ApiError({
        status: response.status,
        code: 'invalid_response',
        message: `API 返回了非 JSON 响应（HTTP ${response.status}）。`
      });
    }
  }

  if (!response.ok) {
    const error = payload?.error || {};
    throw new ApiError({
      status: response.status,
      code: error.code || 'http_error',
      message: error.message || `API 请求失败（HTTP ${response.status}）。`,
      details: error.details,
      currentRevision: error.currentRevision
    });
  }
  return payload;
}

function projectPath(id, suffix = '') {
  return `/projects/${encodeURIComponent(id)}${suffix}`;
}

export function health() {
  return request('/health', { timeoutMs: 3000 });
}

export function listProjects() {
  return request('/projects');
}

export function createProject(payload = {}) {
  return request('/projects', { method: 'POST', body: payload });
}

export function getProject(id) {
  return request(projectPath(id));
}

export function patchProject(id, payload) {
  return request(projectPath(id), { method: 'PATCH', body: payload });
}

export function splitProject(id, payload) {
  return request(projectPath(id, '/split'), {
    method: 'POST',
    body: payload,
    timeoutMs: 30000
  });
}

export function updateShot(id, shotId, payload) {
  return request(projectPath(id, `/shots/${encodeURIComponent(shotId)}`), {
    method: 'PATCH',
    body: payload
  });
}

export function rerollShot(id, shotId, payload) {
  return request(projectPath(id, `/shots/${encodeURIComponent(shotId)}/reroll`), {
    method: 'POST',
    body: payload
  });
}

export function putProject(id, payload) {
  return request(projectPath(id), { method: 'PUT', body: payload });
}

export function importProject(payload) {
  return request('/projects/import', { method: 'POST', body: payload });
}

export function getScore(id) {
  return request(projectPath(id, '/score'));
}

export function mediaUrl(attemptId) {
  return `${API_BASE}/media/${encodeURIComponent(attemptId)}`;
}
