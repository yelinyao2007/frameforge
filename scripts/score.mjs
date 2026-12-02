#!/usr/bin/env node
/**
 * 帧序工坊 · 独立评分脚本（零依赖）。
 *
 * 支持的输入：
 * - 页面导出的「评分数据 JSON」（kind=frameforge-score-bundle）
 * - 项目 JSON 导出文件
 * - 盲评记录 JSONL（每条记录包含 arm/take/items/overall，目标镜头按出现过的 shotId 推断）
 *
 * 用法：
 *   node scripts/score.mjs <文件> [--json]
 *
 * 该脚本刻意不 import 页面评分模块，用独立实现复算公式，便于交叉校验。
 */
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ProjectValidationError, normalizeProject, SMALL_SAMPLE_NOTE } from '../src/lib/model.js';

const ARMS = ['A', 'B'];
const ARM_LABELS = {
  A: 'A 组 · 原剧本直投',
  B: 'B 组 · 拆镜输入'
};

function isHit(review) {
  return Boolean(
    review &&
      review.overall === 'hit' &&
      Array.isArray(review.items) &&
      review.items.length > 0 &&
      review.items.every((item) => item.pass === true)
  );
}

/**
 * 独立评分实现（页面评分逻辑的交叉校验版本）。
 * @param {{targetShotIds: string[], attempts: Array, reviews: Array}} input
 */
export function scoreData(input) {
  const allAttempts = input.attempts || [];
  const inferredTargets =
    input.targetShotIds ||
    input.rules?.targetShotIds ||
    allAttempts.map((attempt) => attempt.shotId).filter(Boolean);
  const targetShotIds = [...new Set(inferredTargets)];
  const targetSet = new Set(targetShotIds);
  const attempts = allAttempts;
  const reviews = input.reviews || [];
  const reviewByAttempt = new Map(reviews.map((review) => [review.attemptId, review]));

  const byArm = {};
  for (const arm of ARMS) {
    const armAttempts = attempts.filter((attempt) => attempt.arm === arm);
    const withAttempts = new Set();
    const withAnyHit = new Set();
    let reviewedCount = 0;
    let hitCount = 0;

    for (const attempt of armAttempts) {
      if (targetSet.has(attempt.shotId)) {
        withAttempts.add(attempt.shotId);
      }
      const review = reviewByAttempt.get(attempt.id);
      if (review) {
        reviewedCount += 1;
        if (isHit(review)) {
          hitCount += 1;
          if (targetSet.has(attempt.shotId)) {
            withAnyHit.add(attempt.shotId);
          }
        }
      }
    }

    const firstTake = {
      total: targetShotIds.length,
      attempted: 0,
      reviewed: 0,
      hits: 0,
      misses: 0,
      unreviewed: 0,
      noAttempt: 0,
      rate: null,
      ratePct: null,
      results: []
    };
    for (const shotId of targetShotIds) {
      const candidate = armAttempts.find((attempt) => attempt.shotId === shotId && attempt.take === 1);
      if (!candidate) {
        firstTake.noAttempt += 1;
        firstTake.results.push({ shotId, hit: false, reviewed: false, attemptId: null });
        continue;
      }
      firstTake.attempted += 1;
      const review = reviewByAttempt.get(candidate.id);
      const hit = isHit(review);
      if (review) {
        firstTake.reviewed += 1;
        if (hit) {
          firstTake.hits += 1;
        }
      }
      firstTake.results.push({
        shotId,
        hit,
        reviewed: Boolean(review),
        attemptId: candidate.id
      });
    }
    firstTake.misses = firstTake.reviewed - firstTake.hits;
    firstTake.unreviewed = firstTake.attempted - firstTake.reviewed;
    firstTake.rate = targetShotIds.length > 0 ? firstTake.hits / targetShotIds.length : null;
    firstTake.ratePct =
      firstTake.rate == null ? null : Math.round(firstTake.rate * 1000) / 10;

    byArm[arm] = {
      label: ARM_LABELS[arm],
      firstTake,
      attempts: {
        total: armAttempts.length,
        reviewed: reviewedCount,
        hits: hitCount,
        misses: reviewedCount - hitCount,
        unreviewed: armAttempts.length - reviewedCount
      },
      shots: {
        withAttempts: withAttempts.size,
        withAnyHit: withAnyHit.size
      }
    };
  }

  let combinedReviewed = 0;
  let combinedHits = 0;
  const combinedHitShots = new Set();
  for (const attempt of attempts) {
    const review = reviewByAttempt.get(attempt.id);
    if (!review) {
      continue;
    }
    combinedReviewed += 1;
    if (isHit(review)) {
      combinedHits += 1;
      if (targetSet.has(attempt.shotId)) {
        combinedHitShots.add(attempt.shotId);
      }
    }
  }

  return {
    targetShotIds,
    byArm,
    combined: {
      attempts: {
        total: attempts.length,
        reviewed: combinedReviewed,
        hits: combinedHits,
        misses: combinedReviewed - combinedHits,
        unreviewed: attempts.length - combinedReviewed
      },
      shotsWithAnyHit: combinedHitShots.size
    },
    note: SMALL_SAMPLE_NOTE
  };
}

function parseJsonl(text) {
  const lines = text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  const records = [];
  for (const line of lines) {
    let record;
    try {
      record = JSON.parse(line);
    } catch (error) {
      throw new ProjectValidationError([{ path: 'JSONL', message: `行解析失败：${error.message}` }]);
    }
    if (record.kind !== 'frameforge-review') {
      throw new ProjectValidationError([
        { path: 'JSONL', message: `未知记录 kind：${String(record.kind)}` }
      ]);
    }
    records.push(record);
  }
  if (records.length === 0) {
    throw new ProjectValidationError([{ path: 'JSONL', message: '文件没有有效记录' }]);
  }
  const attempts = [];
  const reviews = [];
  for (const record of records) {
    if (
      typeof record.attemptId !== 'string' ||
      typeof record.shotId !== 'string' ||
      !ARMS.includes(record.arm) ||
      !Number.isInteger(record.take)
    ) {
      throw new ProjectValidationError([
        { path: 'JSONL', message: '记录缺少 attemptId / shotId / arm / take' }
      ]);
    }
    attempts.push({
      id: record.attemptId,
      shotId: record.shotId,
      arm: record.arm,
      take: record.take
    });
    reviews.push({
      attemptId: record.attemptId,
      blindId: record.blindId,
      items: record.items,
      overall: record.overall,
      reviewedAt: record.reviewedAt
    });
  }
  const targetShotIds = [...new Set(attempts.map((attempt) => attempt.shotId))];
  return { targetShotIds, attempts, reviews, sourceKind: 'JSONL（目标镜头按出现记录推断）' };
}

export function interpretInput(text, fileName = '') {
  const trimmed = text.trim();
  if (!trimmed) {
    throw new ProjectValidationError([{ path: '文件', message: '内容为空' }]);
  }
  if (fileName.toLowerCase().endsWith('.jsonl')) {
    return parseJsonl(trimmed);
  }
  let data;
  try {
    data = JSON.parse(trimmed);
  } catch (error) {
    if (trimmed.includes('\n{') || trimmed.split('\n').length > 1) {
      try {
        return parseJsonl(trimmed);
      } catch {
        // 落到下面的 JSON 错误
      }
    }
    throw new ProjectValidationError([{ path: '文件', message: `JSON 解析失败：${error.message}` }]);
  }

  if (data && data.kind === 'frameforge-score-bundle' && data.project) {
    const project = data.project;
    if (!Array.isArray(project.shots) || !Array.isArray(project.attempts) || !Array.isArray(project.reviews)) {
      throw new ProjectValidationError([{ path: '评分数据', message: '缺少 shots / attempts / reviews' }]);
    }
    return {
      targetShotIds: project.targetShotIds || project.shots.map((shot) => shot.id),
      attempts: project.attempts,
      reviews: project.reviews,
      projectName: project.name,
      rulesRevision: project.rulesRevision,
      sourceKind: '评分数据包'
    };
  }

  const rawProject = data && data.project ? data.project : data;
  const project = normalizeProject(rawProject);
  const explicit = project.rules.targetShotIds.filter((id) =>
    project.shots.some((shot) => shot.id === id)
  );
  return {
    targetShotIds: explicit.length > 0 ? explicit : project.shots.map((shot) => shot.id),
    attempts: project.attempts,
    reviews: project.reviews,
    projectName: project.name,
    rulesRevision: project.rules.revision,
    sourceKind: '项目 JSON'
  };
}

function formatRate(value) {
  return value == null ? '—' : `${Math.round(value * 1000) / 10}%`;
}

function printReport(metrics, meta) {
  console.log('帧序工坊 · 独立评分');
  console.log(`输入类型：${meta.sourceKind}`);
  if (meta.projectName) {
    console.log(`项目：${meta.projectName}`);
  }
  if (meta.rulesRevision != null) {
    console.log(`rulesRevision：${meta.rulesRevision}`);
  }
  console.log(`目标镜头：${metrics.targetShotIds.length} 个`);
  console.log('');
  for (const arm of ARMS) {
    const report = metrics.byArm[arm];
    const first = report.firstTake;
    console.log(report.label);
    console.log(
      `  首抽命中率：${first.hits}/${first.total} = ${formatRate(first.rate)}` +
        `（未登记首抽 ${first.noAttempt}，未盲评 ${first.unreviewed}）`
    );
    console.log(
      `  全部尝试命中数：${report.attempts.hits}/${report.attempts.total}（已评 ${report.attempts.reviewed}，未评 ${report.attempts.unreviewed}）`
    );
    console.log(
      `  至少一次命中的镜头数：${report.shots.withAnyHit}/${first.total}（有尝试的镜头 ${report.shots.withAttempts}）`
    );
    console.log('');
  }
  console.log(
    `合并：全部尝试命中 ${metrics.combined.attempts.hits}/${metrics.combined.attempts.total}，` +
      `至少一次命中的镜头数 ${metrics.combined.shotsWithAnyHit}/${metrics.targetShotIds.length}`
  );
  console.log('');
  console.log(metrics.note);
}

async function main() {
  const args = process.argv.slice(2);
  if (args.includes('--help') || args.includes('-h') || args.length === 0) {
    console.log('用法：node scripts/score.mjs <评分数据.json|项目.json|盲评.jsonl> [--json]');
    process.exitCode = args.length === 0 ? 1 : 0;
    return;
  }
  const jsonMode = args.includes('--json');
  const file = args.find((arg) => !arg.startsWith('--'));
  if (!file) {
    console.error('缺少输入文件。');
    process.exitCode = 1;
    return;
  }
  let text;
  try {
    text = await readFile(resolve(file), 'utf8');
  } catch (error) {
    console.error(`读取失败：${error.message}`);
    process.exitCode = 1;
    return;
  }
  try {
    const input = interpretInput(text, file);
    const metrics = scoreData(input);
    if (jsonMode) {
      console.log(
        JSON.stringify(
          {
            input: file,
            sourceKind: input.sourceKind,
            projectName: input.projectName || null,
            rulesRevision: input.rulesRevision ?? null,
            metrics
          },
          null,
          2
        )
      );
    } else {
      printReport(metrics, input);
    }
  } catch (error) {
    if (error instanceof ProjectValidationError) {
      console.error(`数据不合法：${error.message}`);
      for (const item of error.errors) {
        console.error(`- ${item.path}: ${item.message}`);
      }
    } else {
      console.error(`评分失败：${error.message}`);
    }
    process.exitCode = 2;
  }
}

const isMain = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  main();
}
