#!/usr/bin/env node
/**
 * 写入公开合成夹具项目，作为无本地素材时的盲评演示兜底。
 *
 * 只复用已提交的 test/fixtures/review-flow.json：无真实媒体、无本地路径、无生成记录。
 * 项目写入 FRAMEFORGE_DATA_DIR（默认 .data/projects），不进入公开仓库。
 */
import { readFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { ProjectStore, StoreConflictError } from '../backend/store.mjs';
import { normalizeProject } from '../shared/model.js';
import { registerAttempt } from '../shared/review.js';
import { nowIso } from '../shared/ids.js';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const PROJECT_ID = 'project-demo-public-fixture';
const DEFAULT_FIXTURE = resolve(ROOT, 'test', 'fixtures', 'review-flow.json');
const DEFAULT_DATA_DIR = resolve(ROOT, '.data', 'projects');

function usage() {
  console.log(`用法：node scripts/seed-demo.mjs [选项]

选项：
  --fixture <path>   覆盖公开夹具路径（默认 test/fixtures/review-flow.json）
  --data-dir <path>  覆盖 FRAMEFORGE_DATA_DIR
  --replace          重建已存在的同 id 项目
  --help             显示本说明
`);
}

function parseArgs(argv) {
  const options = { replace: false, fixture: null, dataDir: null };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === '--help' || arg === '-h') {
      options.help = true;
    } else if (arg === '--replace') {
      options.replace = true;
    } else if (arg === '--fixture' || arg === '--data-dir') {
      const value = argv[index + 1];
      if (!value) {
        throw new Error(`${arg} 需要提供路径。`);
      }
      index += 1;
      if (arg === '--fixture') options.fixture = value;
      if (arg === '--data-dir') options.dataDir = value;
    } else {
      throw new Error(`未知参数：${arg}`);
    }
  }
  return options;
}

async function readFixture(fixturePath) {
  let fixture;
  try {
    fixture = JSON.parse(await readFile(fixturePath, 'utf8'));
  } catch (error) {
    throw new Error(`无法读取公开夹具：${error.message}`);
  }
  if (!fixture || !fixture.project || !Array.isArray(fixture.project.shots)) {
    throw new Error('公开夹具缺少 project/shots。');
  }
  if (!Array.isArray(fixture.registrations)) {
    throw new Error('公开夹具缺少 registrations。');
  }
  return fixture;
}

function publicFixtureProject(fixture, now) {
  const base = structuredClone(fixture.project);
  base.id = PROJECT_ID;
  base.name = '公开合成夹具 · 非真实生成（盲评演示）';
  base.attempts = [];
  base.reviews = [];
  base.updatedAt = now;
  base.notes = '公开合成夹具；不是真实生成记录，不声称任何提升。';

  let project = base;
  for (const registration of fixture.registrations) {
    let sample = registration.sample;
    if (sample?.kind === 'file') {
      sample = { kind: 'none' };
    }
    const result = registerAttempt(project, {
      id: registration.id,
      shotId: registration.shotId,
      arm: registration.arm,
      take: registration.take ?? registration.expectedTake,
      sample,
      capturePacket: false,
      now
    });
    if (!result.ok) {
      throw new Error(`登记合成样例 ${registration.id} 失败：${result.message}`);
    }
    project = result.project;
  }
  project.updatedAt = now;
  return normalizeProject(project, { now });
}

async function main() {
  let options;
  try {
    options = parseArgs(process.argv.slice(2));
  } catch (error) {
    console.error(error.message);
    usage();
    process.exitCode = 1;
    return;
  }
  if (options.help) {
    usage();
    return;
  }

  const fixturePath = resolve(options.fixture || DEFAULT_FIXTURE);
  const dataDir = resolve(options.dataDir || process.env.FRAMEFORGE_DATA_DIR || DEFAULT_DATA_DIR);

  let store;
  try {
    store = await new ProjectStore({ dataDir }).init();
  } catch (error) {
    console.error(`无法初始化项目存储：${error.message}`);
    process.exitCode = 1;
    return;
  }
  if (store.has(PROJECT_ID) && !options.replace) {
    console.error(`项目 ${PROJECT_ID} 已存在。如需重建，请附加 --replace。`);
    process.exitCode = 1;
    return;
  }

  try {
    const fixture = await readFixture(fixturePath);
    const project = publicFixtureProject(fixture, nowIso());
    const saved = options.replace
      ? await store.replace(project.id, project)
      : await store.create(project);
    const url = `http://127.0.0.1:4173/src/web/?project=${encodeURIComponent(saved.project.id)}`;
    console.log(`已${options.replace ? '重建' : '创建'}公开合成夹具项目：${saved.project.id}`);
    console.log('项目名称：公开合成夹具 · 非真实生成（盲评演示）');
    console.log('模式：A/B 合成夹具，无真实媒体与生成记录');
    console.log(`入口：${url}`);
    console.log('警告：这是公开合成夹具，不是真实生成；不声称任何效果提升。');
    console.log('样片仅使用 none 或 example.invalid URL，不读取任何本地媒体。');
  } catch (error) {
    if (error instanceof StoreConflictError) {
      console.error(`项目 ${PROJECT_ID} 已存在。如需重建，请附加 --replace。`);
    } else {
      console.error(`生成公开夹具失败：${error.message}`);
    }
    process.exitCode = 1;
  }
}

await main();
