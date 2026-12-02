/**
 * 真实浏览器 E2E：
 * 1. 保存后刷新，锁定 subject 与 framing 持久化；
 * 2. 双标签旧 revision 保存被拒绝，服务端保留新值；
 * 3. 页面已加载后 API 离线，保存明确失败；恢复后重试成功。
 *
 * 使用系统 Chrome + CDP，不依赖 Playwright/Puppeteer；CHROME_PATH 可覆盖。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { launchChrome } from './helpers/chrome.mjs';
import { openApp } from './helpers/app.mjs';
import {
  createSplitProject,
  startStack,
  waitForServerShot,
  waitUntil
} from './helpers/stack.mjs';

async function runScenario(name, body) {
  const stack = await startStack();
  let chrome = null;
  const pages = [];
  try {
    chrome = await launchChrome();
    const openPage = async (label) => {
      const page = await openApp({
        chrome,
        frontendUrl: stack.frontendUrl,
        apiBase: stack.apiBase,
        label
      });
      pages.push(page);
      return page;
    };
    await body({ stack, chrome, openPage });
  } catch (error) {
    for (const page of pages) {
      try {
        const files = await page.saveFailureEvidence(`${name}-${page.label}`, error);
        if (files.length > 0) {
          console.error(`E2E 失败留证（${page.label}）：${files.join('、')}`);
        }
      } catch (evidenceError) {
        console.error(`E2E 失败留证写入失败（${page.label}）：`, evidenceError);
      }
    }
    throw error;
  } finally {
    for (const page of pages) {
      await page.close().catch(() => {});
    }
    if (chrome) {
      await chrome.close().catch((error) => console.error('关闭 Chrome 失败：', error));
    }
    await stack.close().catch((error) => console.error('关闭 E2E 服务失败：', error));
  }
}

async function enterFirstShot(page) {
  await page.click('[data-action="tab"][data-tab="shots"]');
  await page.waitForEditor();
  await page.click('#shot-list [data-action="select-shot"]');
  await page.waitForEditor();
}

test(
  'E2E：真实浏览器保存后刷新，subject 锁与 framing 持久化',
  { timeout: 120000 },
  async () => {
    await runScenario('save-persist', async ({ stack, openPage }) => {
      const page = await openPage('A');
      const projectId = await createSplitProject(page);
      await enterFirstShot(page);

      const baseline = await stack.getProject(projectId);
      const shotId = baseline.project.shots[0].id;
      const baselineRevision = baseline.revision;

      await page.click('[data-lock="subject"]');
      assert.equal(
        await page.attribute('[data-lock="subject"]', 'aria-pressed'),
        'true',
        '点击锁定后 subject 应为锁定态'
      );
      await page.setValue('[data-field="framing"]', '近景');
      assert.equal(await page.value('[data-field="framing"]'), '近景');

      await page.requestSubmit('#shot-form');
      await page.waitForSaved({ timeoutMs: 25000 });

      const savedPayload = await waitForServerShot(
        stack,
        projectId,
        (payload) => {
          if (payload.revision <= baselineRevision) {
            return false;
          }
          const shot = payload.project.shots.find((item) => item.id === shotId);
          return (
            shot?.lockedFields.includes('subject') &&
            shot?.fields.framing === '近景'
          );
        },
        '服务端写入 subject 锁与 framing 景别'
      );
      const savedShot = savedPayload.project.shots.find((item) => item.id === shotId);
      assert.ok(savedShot.lockedFields.includes('subject'));
      const savedShotRevision = savedShot.revision;

      await page.reload();
      await page.waitForEditor();
      assert.equal(
        await page.attribute('[data-lock="subject"]', 'aria-pressed'),
        'true',
        '刷新后 subject 仍应为锁定态'
      );
      assert.equal(
        await page.value('[data-field="framing"]'),
        '近景',
        '刷新后 framing 应保持近景'
      );
      assert.match(
        await page.text('#shot-form .editor-head'),
        new RegExp(`revision r${savedShotRevision}`)
      );

      const afterReload = await stack.getProject(projectId);
      const reloadedShot = afterReload.project.shots.find((item) => item.id === shotId);
      assert.equal(afterReload.revision, savedPayload.revision);
      assert.ok(reloadedShot.lockedFields.includes('subject'));
      assert.equal(reloadedShot.fields.framing, '近景');

      await page.click('[data-action="tab"][data-tab="shots"]');
      await page.waitForEditor();
      assert.equal(await page.attribute('[data-lock="subject"]', 'aria-pressed'), 'true');
      assert.equal(await page.value('[data-field="framing"]'), '近景');
      await page.screenshot('save-persist-after-reload');
    });
  }
);

test(
  'E2E：双标签旧 revision 保存触发冲突，服务端保留新值',
  { timeout: 120000 },
  async () => {
    await runScenario('stale-revision', async ({ stack, openPage }) => {
      const pageA = await openPage('A');
      const projectId = await createSplitProject(pageA);

      const pageB = await openPage('B');
      await pageB.waitForEditor();

      await enterFirstShot(pageA);
      await pageA.setValue('[data-field="subject"]', 'A 标签的新值');
      await pageA.requestSubmit('#shot-form');
      await pageA.waitForSaved({ timeoutMs: 25000 });
      const afterA = await waitForServerShot(
        stack,
        projectId,
        (payload) => payload.project.shots[0].fields.subject === 'A 标签的新值',
        'A 标签的新值写入服务端'
      );
      const revisionAfterA = afterA.revision;

      assert.ok(await pageB.projectId());
      await pageB.setValue('[data-field="subject"]', 'B 旧版本不应写入');
      await pageB.requestSubmit('#shot-form');
      await pageB.waitFor(
        `(() => {
          const status = document.querySelector('#save-status')?.textContent || '';
          const conflictBox = document.querySelector('.conflict-box');
          const dialog = document.querySelector('#confirm-dialog');
          return status.includes('保存冲突') || Boolean(conflictBox) || Boolean(dialog?.open);
        })()`,
        { timeoutMs: 20000, description: 'B 标签的冲突提示' }
      );

      const status = await pageB.text('#save-status');
      assert.match(status, /保存冲突/, 'B 标签必须显示明确的保存冲突状态');
      assert.doesNotMatch(status, /已保存到本地 API/, '冲突时不得显示已保存');
      assert.equal(
        await pageB.evaluate(`!document.querySelector('#save-retry').hidden`),
        true,
        '冲突时应提供重新加载入口'
      );
      assert.match(await pageB.text('#save-retry'), /重新加载/);

      const afterB = await stack.getProject(projectId);
      const shot = afterB.project.shots[0];
      assert.equal(shot.fields.subject, 'A 标签的新值', '服务端必须保留 A 的新值');
      assert.equal(afterB.revision, revisionAfterA, 'B 的旧 revision 保存不得推进服务端版本');

      await pageB.screenshot('stale-revision-conflict-tab-b');
    });
  }
);

test(
  'E2E：API 离线保存明确失败，恢复后重试成功',
  { timeout: 120000 },
  async () => {
    await runScenario('api-offline', async ({ stack, openPage }) => {
      const page = await openPage('A');
      const projectId = await createSplitProject(page);
      await enterFirstShot(page);

      await stack.closeApi();
      await waitUntil(
        async () => {
          try {
            await fetch(`${stack.api?.url || 'http://127.0.0.1:1'}/api/health`, {
              signal: AbortSignal.timeout(500)
            });
            return false;
          } catch {
            return true;
          }
        },
        { timeoutMs: 5000, description: 'API 端口停止响应' }
      );

      await page.setValue('[data-field="subject"]', '离线修改待重试');
      await page.requestSubmit('#shot-form');
      await page.waitFor(
        `(() => {
          const status = document.querySelector('#save-status')?.textContent || '';
          const retry = document.querySelector('#save-retry');
          return status.includes('API 未连接') && retry && !retry.hidden;
        })()`,
        { timeoutMs: 30000, description: '离线保存失败提示与重试入口' }
      );

      const offlineStatus = await page.text('#save-status');
      assert.match(offlineStatus, /API 未连接/);
      assert.doesNotMatch(offlineStatus, /已保存到本地 API/);
      assert.match(await page.text('#save-retry'), /重试/);
      await page.screenshot('api-offline-save-failure');

      await stack.restartApi();
      await page.click('#save-retry');
      await page.waitForSaved({ timeoutMs: 30000 });

      const recovered = await waitForServerShot(
        stack,
        projectId,
        (payload) => payload.project.shots[0].fields.subject === '离线修改待重试',
        '恢复 API 后重试写入'
      );
      assert.equal(recovered.project.shots[0].fields.subject, '离线修改待重试');
      assert.match(await page.text('#save-status'), /已保存到本地 API/);
      await page.screenshot('api-offline-retry-success');
    });
  }
);
