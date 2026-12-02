/**
 * E2E 独立前后端：前端静态服务与 API 都监听系统分配的端口，
 * API 数据目录使用系统临时目录，互不污染 .data/。
 */
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startApiServer } from '../../../backend/main.mjs';
import { startServer as startStaticServer } from '../../../frontend/serve.mjs';

function delay(ms) {
  return new Promise((resolvePromise) => setTimeout(resolvePromise, ms));
}

export async function waitUntil(check, { timeoutMs = 15000, intervalMs = 100, description = '条件' } = {}) {
  const deadline = Date.now() + timeoutMs;
  let lastError = null;
  while (Date.now() < deadline) {
    try {
      const value = await check();
      if (value) {
        return value;
      }
    } catch (error) {
      lastError = error;
    }
    await delay(intervalMs);
  }
  throw new Error(
    `等待${description}超时（${timeoutMs}ms）${lastError ? `；最后错误：${lastError.message}` : ''}`
  );
}

export class E2EStack {
  constructor({ frontendServer, frontendUrl, origin, dataDir, api, apiPort, mediaRoot }) {
    this.frontendServer = frontendServer;
    this.frontendUrl = frontendUrl;
    this.origin = origin;
    this.dataDir = dataDir;
    this.api = api;
    this.apiPort = apiPort;
    this.mediaRoot = mediaRoot;
    this.closed = false;
    this.frontendClosed = false;
  }

  get apiBase() {
    if (!this.api) {
      throw new Error('API 当前已关闭');
    }
    return `${this.api.url}/api`;
  }

  async closeApi() {
    if (!this.api) {
      return;
    }
    const instance = this.api;
    this.api = null;
    await instance.close();
  }

  async restartApi() {
    await this.closeApi();
    this.api = await startApiServer({
      dataDir: this.dataDir,
      port: this.apiPort,
      corsOrigins: [this.origin],
      mediaRoot: this.mediaRoot
    });
    await this.waitForApi();
    return this.api;
  }

  async waitForApi({ timeoutMs = 15000 } = {}) {
    await waitUntil(
      async () => {
        const response = await fetch(`${this.api?.url || ''}/api/health`);
        return response.ok;
      },
      { timeoutMs, description: 'API health' }
    );
  }

  async getProject(id) {
    const response = await fetch(`${this.apiBase}/projects/${encodeURIComponent(id)}`);
    if (!response.ok) {
      throw new Error(`读取项目失败：HTTP ${response.status}`);
    }
    return response.json();
  }

  async listProjects() {
    const response = await fetch(`${this.apiBase}/projects`);
    if (!response.ok) {
      throw new Error(`读取项目列表失败：HTTP ${response.status}`);
    }
    return response.json();
  }

  async close() {
    if (this.closed) {
      return;
    }
    this.closed = true;
    await this.closeApi().catch(() => {});
    if (!this.frontendClosed) {
      this.frontendClosed = true;
      await new Promise((resolvePromise) => this.frontendServer.close(resolvePromise));
    }
    await rm(this.dataDir, { recursive: true, force: true }).catch(() => {});
  }
}

export async function startStack({ mediaRoot = null } = {}) {
  const dataDir = await mkdtemp(join(tmpdir(), 'frameforge-e2e-data-'));
  const frontendServer = await startStaticServer(0);
  const frontendPort = frontendServer.address().port;
  const origin = `http://127.0.0.1:${frontendPort}`;
  const frontendUrl = `${origin}/src/web/`;
  let api;
  try {
    api = await startApiServer({
      dataDir,
      port: 0,
      corsOrigins: [origin],
      mediaRoot
    });
  } catch (error) {
    await new Promise((resolvePromise) => frontendServer.close(resolvePromise));
    await rm(dataDir, { recursive: true, force: true }).catch(() => {});
    throw error;
  }
  const stack = new E2EStack({
    frontendServer,
    frontendUrl,
    origin,
    dataDir,
    api,
    apiPort: api.port,
    mediaRoot
  });
  await stack.waitForApi();
  return stack;
}

/**
 * 新建空白项目 → 载入内置样例 → 整本拆镜，并等待第一镜可编辑。
 */
export async function createSplitProject(page) {
  await page.click('[data-action="load-sample"]');
  await page.waitFor(
    `(() => document.querySelector('#script-input')?.value.includes('第一场'))()`,
    { description: '样例剧本载入' }
  );
  await page.waitForSaved();
  await page.click('#btn-split');
  await page.waitFor(
    `(() => {
      const count = document.querySelector('#shot-count-chip')?.textContent || '';
      const items = document.querySelectorAll('#shot-list [data-action="select-shot"]').length;
      return /[1-9]\\d* 镜/.test(count) && items > 0;
    })()`,
    { timeoutMs: 25000, description: '拆镜结果与镜头列表' }
  );
  await page.waitForSaved();
  const projectId = await page.projectId();
  if (!projectId) {
    throw new Error('页面未写入 frameforge.lastProjectId');
  }
  return projectId;
}

export async function waitForServerShot(stack, projectId, predicate, description) {
  return waitUntil(
    async () => {
      const payload = await stack.getProject(projectId);
      return predicate(payload) ? payload : false;
    },
    { timeoutMs: 15000, description }
  );
}
