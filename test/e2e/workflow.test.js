/**
 * 真实浏览器 E2E：
 * 1. 保存后刷新，锁定 subject 与 framing 持久化；
 * 2. 双标签旧 revision 保存被拒绝，服务端保留新值；
 * 3. 页面已加载后 API 离线，保存明确失败；恢复后重试成功；
 * 4. 简化演示：一个镜头、一段可解码 WebM、一题、一键判定、来源揭晓与刷新恢复；
 * 5. 简化演示：无片禁用、本地视频临时播放、注入保存失败不前进、重试成功；
 * 6. 旧多 check 项目仍可用高级盲评原有逐项提交。
 *
 * 使用系统 Chrome + CDP，不依赖 Playwright/Puppeteer；CHROME_PATH 可覆盖。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { launchChrome } from './helpers/chrome.mjs';
import { openApp } from './helpers/app.mjs';
import {
  createSplitProject,
  startStack,
  waitForServerShot,
  waitUntil
} from './helpers/stack.mjs';
import { normalizeProject } from '../../shared/model.js';
import { registerAttempt } from '../../shared/review.js';
import { nowIso } from '../../shared/ids.js';
import { SEGMENT4_CHECK } from '../../scripts/seed-real-case.mjs';

async function generatePlayableWebm(page, filePath) {
  const generated = await page.evaluate(`(async () => {
    const canvas = document.createElement('canvas');
    canvas.width = 320;
    canvas.height = 180;
    const context = canvas.getContext('2d');
    if (!context || typeof canvas.captureStream !== 'function') {
      throw new Error('当前 Chrome 不支持 canvas.captureStream');
    }
    const draw = (time) => {
      const hue = (time / 24) % 360;
      context.fillStyle = 'hsl(' + hue + ' 70% 24%)';
      context.fillRect(0, 0, canvas.width, canvas.height);
      context.fillStyle = '#f2c66d';
      context.beginPath();
      context.arc(80 + Math.sin(time / 300) * 24, 90, 34, 0, Math.PI * 2);
      context.fill();
      context.fillStyle = '#f8f4e8';
      context.font = '20px sans-serif';
      context.fillText('FrameForge E2E', 120, 98);
    };
    draw(0);
    const stream = canvas.captureStream(15);
    const candidates = [
      'video/webm;codecs=vp8',
      'video/webm;codecs=vp9',
      'video/webm'
    ];
    const mimeType = candidates.find((type) => MediaRecorder.isTypeSupported(type));
    if (!mimeType) {
      throw new Error('当前 Chrome 没有可用的 WebM MediaRecorder');
    }
    const recorder = new MediaRecorder(stream, { mimeType });
    const chunks = [];
    recorder.ondataavailable = (event) => {
      if (event.data && event.data.size > 0) {
        chunks.push(event.data);
      }
    };
    const stopped = new Promise((resolve, reject) => {
      recorder.onstop = resolve;
      recorder.onerror = () => reject(new Error('MediaRecorder 失败'));
    });
    recorder.start(100);
    const timer = setInterval(() => draw(performance.now()), 33);
    await new Promise((resolve) => setTimeout(resolve, 1200));
    clearInterval(timer);
    recorder.stop();
    await stopped;
    stream.getTracks().forEach((track) => track.stop());
    const blob = new Blob(chunks, { type: mimeType.split(';')[0] });
    const bytes = new Uint8Array(await blob.arrayBuffer());
    let binary = '';
    for (let index = 0; index < bytes.length; index += 0x8000) {
      binary += String.fromCharCode(...bytes.subarray(index, index + 0x8000));
    }
    return { size: bytes.length, mimeType, base64: btoa(binary) };
  })()`);
  assert.ok(generated?.size > 1000, `MediaRecorder 生成的视频过小：${generated?.size}`);
  await writeFile(filePath, Buffer.from(generated.base64, 'base64'));
  return generated;
}

async function importProject(stack, project) {
  const response = await fetch(`${stack.apiBase}/projects/import`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ project })
  });
  assert.equal(response.status, 201, `导入项目失败：HTTP ${response.status}`);
  return response.json();
}

async function buildDemoProject({
  projectId,
  name,
  sampleKind = 'file',
  sampleValue = 'e2e-demo.webm'
}) {
  const fixture = JSON.parse(
    await readFile(new URL('../fixtures/review-flow.json', import.meta.url), 'utf8')
  );
  let project = structuredClone(fixture.project);
  project.id = projectId;
  project.name = name;
  project.attempts = [];
  project.reviews = [];
  project.notes = 'E2E 单问题历史候选；测试运行时生成可解码 WebM。';
  project.updatedAt = nowIso();
  const shotId = project.shots[0].id;
  project.shots[0].checks = [{ ...SEGMENT4_CHECK }];
  project.rules.targetShotIds = [shotId];
  for (const [index, label] of ['历史候选 1/2', '历史候选 2/2'].entries()) {
    const result = registerAttempt(project, {
      id: `attempt-e2e-demo-${index + 1}-7f3a`,
      shotId,
      attemptMode: 'historical',
      candidateLabel: label,
      source: `e2e:demo:${index + 1}`,
      sample:
        sampleKind === 'none'
          ? { kind: 'none' }
          : { kind: 'file', value: sampleValue },
      provenance: {
        kind: 'historical',
        hasGenerationRecord: false,
        note: 'E2E 临时素材；无生成记录。'
      },
      now: nowIso()
    });
    assert.equal(result.ok, true, `历史候选登记失败：${result.message}`);
    project = result.project;
  }
  return normalizeProject(project, { now: nowIso() });
}

async function runScenario(name, body, { mediaRoot = null } = {}) {
  const stack = await startStack({ mediaRoot });
  let chrome = null;
  const pages = [];
  try {
    chrome = await launchChrome();
    const openPage = async (label, { query = '' } = {}) => {
      const page = await openApp({
        chrome,
        frontendUrl: `${stack.frontendUrl}${query}`,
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

test(
  'E2E：简化演示一镜一题、可解码播放、一键判定、来源揭晓与刷新恢复',
  { timeout: 180000 },
  async () => {
    const mediaRoot = await mkdtemp(join(tmpdir(), 'frameforge-e2e-media-'));
    try {
      await runScenario(
        'simplified-review',
        async ({ stack, openPage }) => {
          const page = await openPage('simplified');
          await generatePlayableWebm(page, join(mediaRoot, 'e2e-demo.webm'));
          const projectId = 'project-e2e-simplified';
          const project = await buildDemoProject({
            projectId,
            name: 'E2E 简化历史候选'
          });
          await importProject(stack, project);
          await page.client.send('Page.navigate', {
            url: `${stack.frontendUrl}?project=${encodeURIComponent(projectId)}`
          });
          await page.waitForAppLoaded();
          await page.click('[data-action="tab"][data-tab="review"]');
          await page.waitFor(
            `Boolean(document.querySelector('#demo-card .demo-video') && document.querySelector('#demo-section'))`,
            { description: '简化演示卡片' }
          );

          const demoTextBefore = await page.text('#demo-section');
          for (const hidden of [
            '历史候选 1/2',
            '历史候选 2/2',
            '历史素材',
            '无生成记录',
            'e2e-demo.webm',
            'A/B',
            'take',
            '0%',
            '提交并查看下一条',
            '稍后继续'
          ]) {
            assert.equal(demoTextBefore.includes(hidden), false, `判定前泄露：${hidden}`);
          }
          assert.doesNotMatch(demoTextBefore, /\b(?:A 组|B 组)\b/);
          assert.equal(
            await page.evaluate(
              `document.querySelectorAll('#demo-card .demo-question').length`
            ),
            1,
            '默认演示只能显示一个问题'
          );
          assert.equal(
            (await page.text('#demo-card .demo-question')).trim(),
            SEGMENT4_CHECK.label
          );
          assert.equal(
            await page.evaluate(
              `document.querySelectorAll('#demo-card input[type="radio"], #demo-card .blind-note, #demo-card .progress-track').length`
            ),
            0,
            '简化演示不应有 radio、备注或进度条'
          );
          assert.equal(
            await page.evaluate(`document.querySelector('#advanced-review')?.open === false`),
            true,
            '高级登记默认折叠'
          );
          assert.equal(
            await page.evaluate(`Boolean(document.querySelector('#advanced-review-root #attempt-section'))`),
            false,
            '未展开高级区前不加载登记表'
          );
          assert.equal(
            await page.evaluate(`Boolean(document.querySelector('[data-action="start-blind"]'))`),
            false,
            '默认演示不应显示旧盲评入口'
          );

          const video = await page.evaluate(`(() => {
            const element = document.querySelector('#demo-card .demo-video');
            return {
              src: element?.getAttribute('src') || '',
              filenameInSrc: (element?.getAttribute('src') || '').includes('.webm'),
              hasControls: Boolean(element?.controls)
            };
          })()`);
          assert.match(video.src, /\/api\/media\/attempt-/);
          assert.equal(video.filenameInSrc, false, '媒体地址不得泄露文件名');
          assert.equal(video.hasControls, true);

          await page.waitFor(
            `document.querySelectorAll('#demo-card .demo-verdict-btn:not(:disabled)').length === 2`,
            { timeoutMs: 20000, description: '真实 WebM 加载完成后启用判定' }
          );
          const decoded = await page.evaluate(`(async () => {
            const element = document.querySelector('#demo-card .demo-video');
            const before = element.currentTime;
            await element.play();
            await new Promise((resolve) => setTimeout(resolve, 420));
            const advanced = element.currentTime;
            element.pause();
            const paused = element.paused;
            await element.play();
            await new Promise((resolve) => setTimeout(resolve, 160));
            element.pause();
            return {
              readyState: element.readyState,
              width: element.videoWidth,
              height: element.videoHeight,
              before,
              advanced,
              paused
            };
          })()`);
          assert.ok(decoded.readyState >= 2, 'WebM 应达到可播放数据状态');
          assert.ok(decoded.width > 0 && decoded.height > 0, 'WebM 应有非零画面尺寸');
          assert.ok(decoded.advanced > decoded.before + 0.05, '播放时间应推进');
          assert.equal(decoded.paused, true, '暂停后应保持暂停');

          await page.click('[data-action="demo-verdict"][data-verdict="pass"]');
          await page.waitFor(
            `(() => document.querySelector('#demo-card')?.textContent.includes('已记录：符合'))()`,
            { timeoutMs: 25000, description: '服务端保存后显示判定结果' }
          );
          const recordedText = await page.text('#demo-card');
          assert.match(recordedText, /已记录：符合/);
          assert.match(recordedText, /历史候选 [12]\/2/);
          assert.match(recordedText, /历史素材/);
          assert.match(recordedText, /无生成记录/);
          assert.match(recordedText, /e2e-demo\.webm/);
          assert.equal(
            await page.evaluate(`document.querySelectorAll('#demo-card .demo-result[hidden]').length`),
            0,
            '保存成功后来源必须显示'
          );

          const afterFirst = await stack.getProject(projectId);
          assert.equal(afterFirst.project.reviews.length, 1, '首条判定应写入服务端');
          assert.equal(afterFirst.project.reviews[0].overall, 'hit');
          assert.equal(afterFirst.project.reviews[0].items[0].pass, true);

          await page.click('[data-action="demo-next"]');
          await page.waitFor(
            `document.querySelectorAll('#demo-card .demo-verdict-btn:not(:disabled)').length === 2`,
            { timeoutMs: 20000, description: '第二条候选视频加载' }
          );
          const secondText = await page.text('#demo-card');
          assert.equal(secondText.includes('已记录'), false, '第二条未判定前不得显示已记录');
          assert.equal(secondText.includes('历史候选 2/2'), false, '第二条判定前不得显示标签');
          assert.equal(secondText.includes('e2e-demo.webm'), false, '第二条判定前不得显示文件名');

          await page.click('[data-action="demo-verdict"][data-verdict="fail"]');
          await page.waitFor(
            `(() => document.querySelector('#demo-card')?.textContent.includes('已记录：不符合'))()`,
            { timeoutMs: 25000, description: '第二条保存后显示不符合' }
          );
          assert.equal(
            await page.evaluate(`Boolean(document.querySelector('[data-action="demo-next"]'))`),
            false,
            '两条都判定后不应再显示看另一条'
          );
          const afterSecond = await stack.getProject(projectId);
          assert.equal(afterSecond.project.reviews.length, 2);
          assert.equal(afterSecond.project.reviews[1].overall, 'miss');
          assert.equal(afterSecond.project.reviews[1].items[0].pass, false);

          await page.click('[data-action="demo-goto-reveal"]');
          await page.waitFor(
            `(() => {
              const details = document.querySelector('#advanced-review');
              return Boolean(details?.open) && document.querySelector('#reveal-section')?.textContent.includes('历史候选');
            })()`,
            { timeoutMs: 15000, description: '简化结果后查看揭晓' }
          );
          const revealText = await page.text('#reveal-section');
          assert.match(revealText, /历史候选 [12]\/2/);
          assert.match(revealText, /历史素材/);
          assert.match(revealText, /无生成记录/);
          assert.match(revealText, /e2e-demo\.webm/);

          const score = await fetch(`${stack.apiBase}/projects/${projectId}/score`).then(
            (response) => response.json()
          );
          assert.deepEqual(score.metrics.historical, {
            candidates: 2,
            reviewed: 2,
            hits: 1,
            misses: 1,
            unreviewed: 0
          });
          await page.screenshot('simplified-review-reveal');

          await page.reload();
          await page.click('[data-action="tab"][data-tab="review"]');
          await page.waitFor(
            `Boolean(document.querySelector('#demo-card.is-recorded'))`,
            { description: '刷新后简化判定恢复' }
          );
          assert.match(await page.text('#project-meta'), /已评 2 \/ 2/);
          assert.match(await page.text('#demo-card'), /已记录/);
          assert.match(await page.text('#demo-card'), /历史候选 [12]\/2/);
          const afterReload = await stack.getProject(projectId);
          assert.equal(afterReload.project.reviews.length, 2);
          assert.equal(afterReload.project.reviews[0].items[0].checkId, SEGMENT4_CHECK.id);
          assert.deepEqual(
            page.logs.filter((line) => line.includes('[pageerror]')),
            []
          );
        },
        { mediaRoot }
      );
    } finally {
      await rm(mediaRoot, { recursive: true, force: true }).catch(() => {});
    }
  }
);

test(
  'E2E：无片禁用、本地视频临时播放、保存失败不前进与重试',
  { timeout: 180000 },
  async () => {
    const localDir = await mkdtemp(join(tmpdir(), 'frameforge-e2e-local-'));
    const localVideoPath = join(localDir, 'e2e-local-only.webm');
    try {
      await runScenario('simplified-fallback', async ({ stack, openPage }) => {
        const page = await openPage('fallback');
        await generatePlayableWebm(page, localVideoPath);
        const projectId = 'project-e2e-fallback';
        const project = await buildDemoProject({
          projectId,
          name: 'E2E 无片历史候选',
          sampleKind: 'none'
        });
        await importProject(stack, project);
        await page.client.send('Page.navigate', {
          url: `${stack.frontendUrl}?project=${encodeURIComponent(projectId)}`
        });
        await page.waitForAppLoaded();
        await page.click('[data-action="tab"][data-tab="review"]');
        await page.waitFor(`Boolean(document.querySelector('#demo-card'))`, {
          description: '无片简化卡片'
        });

        assert.match(await page.text('#demo-card'), /无片/);
        assert.equal(
          await page.evaluate(
            `document.querySelectorAll('#demo-card .demo-verdict-btn:disabled').length`
          ),
          2,
          '无片时两个判定按钮必须禁用'
        );
        assert.equal(
          await page.evaluate(`Boolean(document.querySelector('#demo-local-video'))`),
          true,
          '必须提供本地视频选择入口'
        );

        await page.setFileInput('#demo-local-video', localVideoPath);
        await page.waitFor(
          `document.querySelectorAll('#demo-card .demo-verdict-btn:not(:disabled)').length === 2`,
          { timeoutMs: 20000, description: '本地视频加载后启用判定' }
        );
        const visibleText = await page.text('#view-review');
        assert.equal(
          visibleText.includes('e2e-local-only.webm'),
          false,
          '不得显示本地视频文件名'
        );

        const injectedFailure = page.failNextProjectPut();
        await new Promise((resolve) => setTimeout(resolve, 250));
        await page.click('[data-action="demo-verdict"][data-verdict="pass"]');
        await injectedFailure;
        await page.waitFor(
          `(() => document.querySelector('#demo-card [data-role="demo-save-status"]')?.textContent.includes('保存失败'))()`,
          { timeoutMs: 15000, description: '注入保存失败的页面提示' }
        );
        const failedText = await page.text('#demo-card');
        assert.equal(failedText.includes('已记录'), false, '保存失败不得显示已记录');
        assert.equal(failedText.includes('历史候选 1/2'), false, '保存失败不得显示来源');
        assert.equal(
          await page.evaluate(`document.querySelector('#demo-card .demo-result')?.hidden`),
          true,
          '保存失败时来源区必须保持隐藏'
        );
        assert.equal(
          await page.evaluate(
            `document.querySelector('[data-action="demo-verdict"][data-verdict="pass"]')?.getAttribute('aria-pressed')`
          ),
          'true',
          '保存失败应保留本次判定选择'
        );
        assert.equal(
          await page.evaluate(
            `document.querySelectorAll('#demo-card .demo-verdict-btn:disabled').length`
          ),
          0,
          '保存失败后应允许重试'
        );
        assert.equal(
          await page.evaluate(`Boolean(document.querySelector('#demo-card .demo-video'))`),
          true,
          '保存失败应保留当前视频'
        );
        const afterFailure = await stack.getProject(projectId);
        assert.equal(afterFailure.project.reviews.length, 0, '失败保存不得写入服务端');

        await page.click('[data-action="demo-verdict"][data-verdict="pass"]');
        await page.waitFor(
          `(() => document.querySelector('#demo-card')?.textContent.includes('已记录：符合'))()`,
          { timeoutMs: 25000, description: '重试后保存成功' }
        );
        const recordedText = await page.text('#demo-card');
        assert.match(recordedText, /历史候选 1\/2/);
        assert.match(recordedText, /无样片（仅输入对照）/);
        assert.match(recordedText, /本次使用本地临时视频预览/);
        assert.equal(
          recordedText.includes('e2e-local-only.webm'),
          false,
          '成功提示也不得显示本地文件名'
        );
        const afterRetry = await stack.getProject(projectId);
        assert.equal(afterRetry.project.reviews.length, 1);
        assert.equal(afterRetry.project.reviews[0].items[0].pass, true);
        assert.deepEqual(
          page.logs.filter((line) => line.includes('[pageerror]')),
          []
        );
      });
    } finally {
      await rm(localDir, { recursive: true, force: true }).catch(() => {});
    }
  }
);

test(
  'E2E：旧多 check 项目仍可进入高级盲评并逐项提交',
  { timeout: 180000 },
  async () => {
    await runScenario('advanced-multicheck', async ({ stack, openPage }) => {
      const fixture = JSON.parse(
        await readFile(new URL('../fixtures/review-flow.json', import.meta.url), 'utf8')
      );
      const projectId = 'project-e2e-multicheck';
      const shotId = fixture.project.shots[0].id;
      let project = structuredClone(fixture.project);
      project.id = projectId;
      project.name = 'E2E 旧多 check 项目';
      project.attempts = [];
      project.reviews = [];
      project.updatedAt = nowIso();
      project.rules.targetShotIds = [shotId];
      for (const [arm, index] of [
        ['A', 1],
        ['B', 2]
      ]) {
        const result = registerAttempt(project, {
          id: `attempt-e2e-multicheck-${index}`,
          shotId,
          arm,
          take: 1,
          sample: { kind: 'none' },
          now: nowIso()
        });
        assert.equal(result.ok, true, `A/B 登记失败：${result.message}`);
        project = result.project;
      }
      project = normalizeProject(project, { now: nowIso() });
      await importProject(stack, project);

      const page = await openPage('multicheck', {
        query: `?project=${encodeURIComponent(projectId)}`
      });
      await page.click('[data-action="tab"][data-tab="review"]');
      await page.waitFor(
        `Boolean(document.querySelector('#attempt-section') && document.querySelector('[data-action="start-blind"]'))`,
        { description: '旧多 check 完整评审入口' }
      );
      assert.equal(
        await page.evaluate(`Boolean(document.querySelector('#demo-section'))`),
        false,
        '旧多 check 项目不应被简化演示接管'
      );

      await page.click('[data-action="start-blind"]');
      await page.waitFor(
        `Boolean(document.querySelector('.blind-check') && document.querySelector('[data-action="submit-blind"]'))`,
        { description: '逐项盲评卡片' }
      );
      const structure = await page.evaluate(`(() => ({
        checks: document.querySelectorAll('.blind-check').length,
        radios: document.querySelectorAll('.blind-check input[type="radio"]').length,
        notes: document.querySelectorAll('.blind-check .blind-note').length,
        submit: document.querySelector('[data-action="submit-blind"]')?.textContent || '',
        hasSimplified: Boolean(document.querySelector('#demo-card'))
      }))()`);
      assert.equal(structure.checks, fixture.project.shots[0].checks.length);
      assert.equal(structure.radios, structure.checks * 2);
      assert.equal(structure.notes, structure.checks);
      assert.match(structure.submit, /提交并查看下一条/);
      assert.equal(structure.hasSimplified, false);

      await page.evaluate(`(() => {
        document.querySelectorAll('.blind-check input[value="pass"]').forEach((input) => input.click());
      })()`);
      await page.click('[data-action="submit-blind"]');
      await page.waitFor(
        `(() => {
          const text = document.querySelector('#view-review')?.textContent || '';
          return text.includes('2 / 2') && text.includes('稍后继续');
        })()`,
        { timeoutMs: 25000, description: '旧多 check 提交后推进' }
      );
      const afterSubmit = await stack.getProject(projectId);
      assert.equal(afterSubmit.project.reviews.length, 1);
      assert.equal(afterSubmit.project.reviews[0].overall, 'hit');
      assert.equal(afterSubmit.project.reviews[0].items.length, structure.checks);
      assert.deepEqual(
        page.logs.filter((line) => line.includes('[pageerror]')),
        []
      );
    });
  }
);
