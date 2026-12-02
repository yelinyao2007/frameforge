/**
 * 页面操作层：在真实 Chrome 中通过 CDP 驱动 /src/web/ 页面。
 */
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { CdpClient } from './chrome.mjs';

const EVIDENCE_DIR = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', 'test-results');

function delay(ms) {
  return new Promise((resolvePromise) => setTimeout(resolvePromise, ms));
}

function describeRemoteValue(arg) {
  if (!arg) {
    return '';
  }
  if ('value' in arg) {
    return typeof arg.value === 'string' ? arg.value : JSON.stringify(arg.value);
  }
  return arg.description || arg.unserializableValue || '';
}

export class AppPage {
  constructor({ chrome, client, label, origin = '' }) {
    this.chrome = chrome;
    this.client = client;
    this.label = label;
    this.origin = origin;
    this.logs = [];
    this.closed = false;
    this.bindDiagnostics();
  }

  bindDiagnostics() {
    this.client.on('Runtime.consoleAPICalled', (params) => {
      const args = (params.args || []).map(describeRemoteValue).join(' ');
      this.logs.push(`[console.${params.type}] ${args}`);
    });
    this.client.on('Runtime.exceptionThrown', (params) => {
      const details = params.exceptionDetails || {};
      const text =
        details.exception?.description || details.text || details.exception?.value || '未知异常';
      this.logs.push(`[pageerror] ${text}`);
    });
    this.client.on('Log.entryAdded', (params) => {
      const entry = params.entry || {};
      this.logs.push(`[log.${entry.level}] ${entry.text || ''} ${entry.url || ''}`.trim());
    });
  }

  async evaluate(expression) {
    const result = await this.client.send('Runtime.evaluate', {
      expression,
      awaitPromise: true,
      returnByValue: true,
      userGesture: true
    });
    if (result.exceptionDetails) {
      const details = result.exceptionDetails;
      const message =
        details.exception?.description || details.text || '页面脚本执行异常';
      throw new Error(message);
    }
    return result.result?.value;
  }

  async waitFor(expression, { timeoutMs = 15000, description = '页面条件' } = {}) {
    const deadline = Date.now() + timeoutMs;
    let lastError = null;
    while (Date.now() < deadline) {
      try {
        const value = await this.evaluate(expression);
        if (value) {
          return value;
        }
      } catch (error) {
        lastError = error;
      }
      await delay(100);
    }
    throw new Error(
      `等待${description}超时（${timeoutMs}ms）${lastError ? `；最后错误：${lastError.message}` : ''}`
    );
  }

  waitForAppLoaded({ timeoutMs = 25000 } = {}) {
    return this.waitFor(
      `(() => {
        const chip = document.querySelector('#api-chip')?.textContent || '';
        const status = document.querySelector('#save-status')?.textContent || '';
        return chip.includes('本地 API') && status.includes('已保存到本地 API');
      })()`,
      { timeoutMs, description: '应用从本地 API 载入项目' }
    );
  }

  waitForEditor({ timeoutMs = 15000 } = {}) {
    return this.waitFor(
      `Boolean(document.querySelector('#shot-form'))`,
      { timeoutMs, description: '镜头编辑表单' }
    );
  }

  async waitForSaved({ timeoutMs = 20000 } = {}) {
    await this.waitFor(
      `(() => document.querySelector('#save-status')?.textContent.includes('已保存到本地 API'))()`,
      { timeoutMs, description: '保存完成状态' }
    );
  }

  async click(selector) {
    return this.evaluate(`(() => {
      const element = document.querySelector(${JSON.stringify(selector)});
      if (!element) {
        throw new Error('找不到元素：' + ${JSON.stringify(selector)});
      }
      element.click();
      return true;
    })()`);
  }

  async requestSubmit(selector) {
    return this.evaluate(`(() => {
      const form = document.querySelector(${JSON.stringify(selector)});
      if (!form) {
        throw new Error('找不到表单：' + ${JSON.stringify(selector)});
      }
      form.requestSubmit();
      return true;
    })()`);
  }

  async setValue(selector, value) {
    return this.evaluate(`(() => {
      const element = document.querySelector(${JSON.stringify(selector)});
      if (!element) {
        throw new Error('找不到输入元素：' + ${JSON.stringify(selector)});
      }
      element.focus();
      element.value = ${JSON.stringify(value)};
      element.dispatchEvent(new Event('input', { bubbles: true }));
      element.dispatchEvent(new Event('change', { bubbles: true }));
      return element.value;
    })()`);
  }

  async setFileInput(selector, filePath) {
    const documentNode = await this.client.send('DOM.getDocument', { depth: -1 });
    const node = await this.client.send('DOM.querySelector', {
      nodeId: documentNode.root.nodeId,
      selector
    });
    if (!node.nodeId) {
      throw new Error(`找不到文件输入：${selector}`);
    }
    await this.client.send('DOM.setFileInputFiles', {
      nodeId: node.nodeId,
      files: [filePath]
    });
    return true;
  }

  async failNextProjectPut({ status = 500 } = {}) {
    const payload = JSON.stringify({
      error: {
        code: 'e2e_injected_failure',
        message: 'E2E 注入的一次性保存失败'
      }
    });
    const origin = this.origin || '*';
    let settle;
    let reject;
    const done = new Promise((resolvePromise, rejectPromise) => {
      settle = resolvePromise;
      reject = rejectPromise;
    });
    const timeout = setTimeout(() => reject(new Error('等待注入 PUT 失败超时')), 20000);
    let fired = false;
    let off = null;
    const handler = (params) => {
      const request = params.request || {};
      if (request.method !== 'PUT' || !String(request.url || '').includes('/api/projects/')) {
        this.client
          .send('Fetch.continueRequest', { requestId: params.requestId })
          .catch(() => {});
        return;
      }
      if (fired) {
        this.client
          .send('Fetch.continueRequest', { requestId: params.requestId })
          .catch(() => {});
        return;
      }
      fired = true;
      this.client
        .send('Fetch.fulfillRequest', {
          requestId: params.requestId,
          responseCode: status,
          responseHeaders: [
            { name: 'content-type', value: 'application/json; charset=utf-8' },
            { name: 'access-control-allow-origin', value: origin },
            { name: 'content-length', value: String(Buffer.byteLength(payload)) }
          ],
          body: Buffer.from(payload, 'utf8').toString('base64')
        })
        .then(() => {
          clearTimeout(timeout);
          settle();
        })
        .catch((error) => {
          clearTimeout(timeout);
          reject(error);
        });
    };
    await this.client.send('Fetch.enable', {
      patterns: [{ urlPattern: '*', requestStage: 'Request' }]
    });
    off = this.client.on('Fetch.requestPaused', handler);
    try {
      await done;
    } finally {
      clearTimeout(timeout);
      off?.();
      await this.client.send('Fetch.disable').catch(() => {});
    }
    return true;
  }

  async text(selector) {
    return this.evaluate(`document.querySelector(${JSON.stringify(selector)})?.textContent || ''`);
  }

  async attribute(selector, name) {
    return this.evaluate(
      `document.querySelector(${JSON.stringify(selector)})?.getAttribute(${JSON.stringify(name)}) ?? null`
    );
  }

  async value(selector) {
    return this.evaluate(
      `document.querySelector(${JSON.stringify(selector)})?.value ?? null`
    );
  }

  async reload() {
    await this.client.send('Page.reload', { ignoreCache: true });
    await this.waitForAppLoaded({ timeoutMs: 25000 });
  }

  async projectId() {
    return this.evaluate(`localStorage.getItem('frameforge.lastProjectId')`);
  }

  async screenshot(name) {
    await mkdir(EVIDENCE_DIR, { recursive: true });
    const result = await this.client.send('Page.captureScreenshot', {
      format: 'png',
      fromSurface: true
    });
    const filePath = resolve(EVIDENCE_DIR, `${name}.png`);
    await writeFile(filePath, Buffer.from(result.data, 'base64'));
    console.log(`E2E 截图：${filePath}`);
    return filePath;
  }

  async saveFailureEvidence(name, error) {
    await mkdir(EVIDENCE_DIR, { recursive: true });
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const base = `${name}-failure-${stamp}`;
    const saved = [];
    try {
      saved.push(await this.screenshot(base));
    } catch (screenshotError) {
      this.logs.push(`[evidence] 截图失败：${screenshotError.message}`);
    }
    try {
      const html = await this.evaluate('document.documentElement.outerHTML');
      const filePath = resolve(EVIDENCE_DIR, `${base}.html`);
      await writeFile(filePath, html, 'utf8');
      saved.push(filePath);
    } catch (htmlError) {
      this.logs.push(`[evidence] DOM 保存失败：${htmlError.message}`);
    }
    try {
      const filePath = resolve(EVIDENCE_DIR, `${base}.log.txt`);
      const body = [
        `场景：${name}`,
        `页面：${this.label}`,
        `时间：${new Date().toISOString()}`,
        '',
        '错误：',
        error?.stack || String(error),
        '',
        '页面日志：',
        ...(this.logs.length ? this.logs : ['（无）'])
      ].join('\n');
      await writeFile(filePath, body, 'utf8');
      saved.push(filePath);
    } catch (logError) {
      this.logs.push(`[evidence] 日志保存失败：${logError.message}`);
    }
    return saved;
  }

  async close() {
    if (this.closed) {
      return;
    }
    this.closed = true;
    await this.chrome.closeClient(this.client);
  }
}

export async function openApp({ chrome, frontendUrl, apiBase, label }) {
  const target = await chrome.newPage();
  if (!target.webSocketDebuggerUrl) {
    throw new Error('Chrome 页面缺少 webSocketDebuggerUrl');
  }
  const client = await CdpClient.connect(target.webSocketDebuggerUrl);
  chrome.pageClients.add(client);
  const page = new AppPage({
    chrome,
    client,
    label,
    origin: new URL(frontendUrl).origin
  });
  try {
    await client.send('Page.enable');
    await client.send('Runtime.enable');
    await client.send('DOM.enable');
    await client.send('Log.enable');
    await client.send('Emulation.setDeviceMetricsOverride', {
      width: 1440,
      height: 1200,
      deviceScaleFactor: 1,
      mobile: false
    });
    await client.send('Page.addScriptToEvaluateOnNewDocument', {
      source: `globalThis.FRAMEFORGE_API_BASE = ${JSON.stringify(apiBase)};`
    });
    await client.send('Page.navigate', { url: frontendUrl });
    await page.waitForAppLoaded();
    return page;
  } catch (error) {
    await page.close().catch(() => {});
    throw error;
  }
}
