/**
 * 零依赖 Chrome DevTools Protocol 驱动。
 *
 * 只使用 Node 内置模块与全局 WebSocket（Node 22+），不引入 Playwright/Puppeteer。
 * Chrome 路径可用 CHROME_PATH 覆盖；找不到时给出明确错误而不是静默跳过。
 */
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

function systemChromeCandidates(env) {
  return [
    'C:/Program Files/Google/Chrome/Application/chrome.exe',
    'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
    env.LOCALAPPDATA
      ? join(env.LOCALAPPDATA, 'Google/Chrome/Application/chrome.exe')
      : null,
    '/usr/bin/google-chrome',
    '/usr/bin/google-chrome-stable',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/Applications/Chromium.app/Contents/MacOS/Chromium'
  ].filter(Boolean);
}

/**
 * 查找 Chrome / Chromium 可执行文件。
 *
 * 默认顺序：CHROME_PATH → 常见系统安装位置。
 * 测试或准备脚本可用 candidates 注入搜索列表，避免依赖本机安装。
 */
export function findChromePath({ env = process.env, candidates } = {}) {
  const search = candidates ?? [env.CHROME_PATH, ...systemChromeCandidates(env)];
  for (const candidate of search) {
    if (candidate && existsSync(candidate)) {
      return candidate;
    }
  }
  throw new Error(
    '未找到 Chrome/Chromium。请安装系统浏览器，或运行 `npm run test:e2e:prepare` 准备 Chrome for Testing，再用 CHROME_PATH 指向可执行文件后重试。'
  );
}

function delay(ms) {
  return new Promise((resolvePromise) => setTimeout(resolvePromise, ms));
}

async function waitForFile(filePath, timeoutMs, processRef, stderrRef) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (processRef.exitCode !== null) {
      throw new Error(
        `Chrome 提前退出（code=${processRef.exitCode}）。stderr:\n${stderrRef() || '（空）'}`
      );
    }
    try {
      return await readFile(filePath, 'utf8');
    } catch {
      await delay(100);
    }
  }
  throw new Error(`等待 Chrome DevToolsActivePort 超时。stderr:\n${stderrRef() || '（空）'}`);
}

async function waitForJson(url, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  let lastError;
  while (Date.now() < deadline) {
    try {
      const response = await fetch(url);
      if (response.ok) {
        return await response.json();
      }
      lastError = new Error(`HTTP ${response.status}`);
    } catch (error) {
      lastError = error;
    }
    await delay(100);
  }
  throw new Error(`等待 ${url} 超时：${lastError?.message || '未知错误'}`);
}

export class CdpClient {
  constructor(ws) {
    this.ws = ws;
    this.nextId = 1;
    this.pending = new Map();
    this.listeners = new Map();
    this.closed = false;
    ws.addEventListener('message', (event) => {
      let text = event.data;
      if (typeof text !== 'string') {
        if (text instanceof ArrayBuffer) {
          text = Buffer.from(text).toString('utf8');
        } else {
          return;
        }
      }
      let message;
      try {
        message = JSON.parse(text);
      } catch {
        return;
      }
      if (message.id) {
        const pending = this.pending.get(message.id);
        if (!pending) {
          return;
        }
        this.pending.delete(message.id);
        if (message.error) {
          pending.reject(
            new Error(`${pending.method} 失败：${message.error.message || JSON.stringify(message.error)}`)
          );
        } else {
          pending.resolve(message.result || {});
        }
        return;
      }
      const handlers = this.listeners.get(message.method);
      if (handlers) {
        for (const handler of handlers) {
          try {
            handler(message.params || {});
          } catch (error) {
            console.error(`CDP 事件处理失败 ${message.method}:`, error);
          }
        }
      }
    });
    ws.addEventListener('close', () => {
      this.closed = true;
      for (const pending of this.pending.values()) {
        pending.reject(new Error(`CDP 连接已关闭：${pending.method}`));
      }
      this.pending.clear();
    });
  }

  static async connect(wsUrl, { timeoutMs = 15000 } = {}) {
    if (typeof WebSocket !== 'function') {
      throw new Error('当前 Node 缺少全局 WebSocket；请使用 Node 22+ 运行 E2E。');
    }
    const ws = new WebSocket(wsUrl);
    await new Promise((resolvePromise, reject) => {
      const timer = setTimeout(() => {
        ws.close();
        reject(new Error(`连接 Chrome WebSocket 超时：${wsUrl}`));
      }, timeoutMs);
      ws.addEventListener(
        'open',
        () => {
          clearTimeout(timer);
          resolvePromise();
        },
        { once: true }
      );
      ws.addEventListener(
        'error',
        () => {
          clearTimeout(timer);
          reject(new Error(`连接 Chrome WebSocket 失败：${wsUrl}`));
        },
        { once: true }
      );
    });
    return new CdpClient(ws);
  }

  on(method, handler) {
    const current = this.listeners.get(method) || [];
    current.push(handler);
    this.listeners.set(method, current);
    return () => {
      const list = this.listeners.get(method) || [];
      this.listeners.set(
        method,
        list.filter((item) => item !== handler)
      );
    };
  }

  send(method, params = {}, { timeoutMs = 20000 } = {}) {
    if (this.closed) {
      return Promise.reject(new Error(`CDP 已关闭，无法发送 ${method}`));
    }
    const id = this.nextId++;
    return new Promise((resolvePromise, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`CDP 命令超时：${method}`));
      }, timeoutMs);
      this.pending.set(id, {
        method,
        resolve: (result) => {
          clearTimeout(timer);
          resolvePromise(result);
        },
        reject: (error) => {
          clearTimeout(timer);
          reject(error);
        }
      });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }

  close() {
    if (!this.closed) {
      try {
        this.ws.close();
      } catch {
        // 已关闭时忽略。
      }
    }
    this.closed = true;
  }
}

export class ChromeBrowser {
  constructor({ path, processRef, port, browserWsPath, profileDir, getStderr }) {
    this.path = path;
    this.process = processRef;
    this.port = port;
    this.browserWsPath = browserWsPath;
    this.profileDir = profileDir;
    this.getStderr = getStderr;
    this.closed = false;
    this.pageClients = new Set();
  }

  async listPages() {
    const targets = await waitForJson(`http://127.0.0.1:${this.port}/json/list`, 10000);
    return targets.filter((target) => target.type === 'page');
  }

  async newPage() {
    const response = await fetch(`http://127.0.0.1:${this.port}/json/new?about:blank`, {
      method: 'PUT'
    });
    if (!response.ok) {
      throw new Error(`创建 Chrome 页面失败：HTTP ${response.status}`);
    }
    return response.json();
  }

  async closeClient(client) {
    this.pageClients.delete(client);
    client.close();
  }

  async close() {
    if (this.closed) {
      return;
    }
    this.closed = true;
    for (const client of this.pageClients) {
      client.close();
    }
    this.pageClients.clear();

    try {
      const browserClient = await CdpClient.connect(
        `ws://127.0.0.1:${this.port}${this.browserWsPath}`,
        { timeoutMs: 3000 }
      );
      await browserClient.send('Browser.close', {}, { timeoutMs: 3000 }).catch(() => {});
      browserClient.close();
    } catch {
      // 退回到终止进程。
    }

    const deadline = Date.now() + 5000;
    while (this.process.exitCode === null && Date.now() < deadline) {
      await delay(100);
    }
    if (this.process.exitCode === null) {
      this.process.kill();
    }
    await new Promise((resolvePromise) => {
      if (this.process.exitCode !== null) {
        resolvePromise();
        return;
      }
      const timer = setTimeout(resolvePromise, 3000);
      this.process.once('exit', () => {
        clearTimeout(timer);
        resolvePromise();
      });
    });
    await rm(this.profileDir, { recursive: true, force: true }).catch(() => {});
  }
}

export async function launchChrome({ headless = true, startupTimeoutMs = 25000 } = {}) {
  const path = findChromePath();
  const profileDir = await mkdtemp(join(tmpdir(), 'frameforge-chrome-'));
  let stderr = '';
  const args = [
    ...(headless ? ['--headless=new'] : []),
    '--remote-debugging-port=0',
    `--user-data-dir=${profileDir}`,
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-background-networking',
    '--disable-component-update',
    '--disable-default-apps',
    '--disable-extensions',
    '--disable-sync',
    '--disable-translate',
    '--disable-dev-shm-usage',
    '--disable-features=Translate,MediaRouter,OptimizationHints',
    '--metrics-recording-only',
    '--mute-audio',
    '--hide-scrollbars',
    '--window-size=1440,1200',
    ...(process.env.CI ? ['--no-sandbox'] : []),
    'about:blank'
  ];
  const processRef = spawn(path, args, {
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true
  });
  processRef.stdout.on('data', () => {});
  processRef.stderr.on('data', (chunk) => {
    stderr = `${stderr}${chunk.toString()}`.slice(-12000);
  });

  const activePortFile = join(profileDir, 'DevToolsActivePort');
  const activePortText = await waitForFile(
    activePortFile,
    startupTimeoutMs,
    processRef,
    () => stderr
  );
  const [portText, browserWsPath] = activePortText.trim().split(/\r?\n/);
  const port = Number(portText);
  if (!Number.isInteger(port) || port <= 0 || !browserWsPath) {
    throw new Error(`DevToolsActivePort 内容无效：${activePortText}`);
  }

  const browser = new ChromeBrowser({
    path,
    processRef,
    port,
    browserWsPath,
    profileDir,
    getStderr: () => stderr
  });
  await waitForJson(`http://127.0.0.1:${port}/json/version`, startupTimeoutMs);
  console.log(`E2E Chrome：${path}（DevTools 端口 ${port}）`);
  return browser;
}
