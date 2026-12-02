#!/usr/bin/env node
/**
 * 帧序工坊 · 独立评分脚本（零依赖）。
 *
 * 支持的输入：
 * - 页面导出的「评分数据 JSON」（kind=frameforge-score-bundle）
 * - 项目 JSON 导出文件
 * - 盲评记录 JSONL：
 *   - 新格式：首行 frameforge-score-meta（完整目标 / shots / attempts），随后 frameforge-review
 *   - 旧格式：只有评审行，目标与 attempts 按出现记录推断，CLI 会标注口径局限
 *
 * 用法：
 *   node scripts/score.mjs <文件> [--json]
 *
 * 该脚本刻意不 import 页面评分模块，用独立实现复算公式，便于交叉校验。
 */
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ProjectValidationError, normalizeProject, SMALL_SAMPLE_NOTE } from '../shared/model.js';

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

function isHistoricalAttempt(attempt) {
  return attempt?.attemptMode === 'historical';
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
    const armAttempts = attempts.filter(
      (attempt) => !isHistoricalAttempt(attempt) && attempt.arm === arm
    );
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
      total: 0,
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
      firstTake.total += 1;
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
    firstTake.rate = firstTake.total > 0 ? firstTake.hits / firstTake.total : null;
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
  let combinedTotal = 0;
  const combinedHitShots = new Set();
  const historical = {
    candidates: 0,
    reviewed: 0,
    hits: 0,
    misses: 0,
    unreviewed: 0
  };
  for (const attempt of attempts) {
    const review = reviewByAttempt.get(attempt.id);
    if (isHistoricalAttempt(attempt)) {
      historical.candidates += 1;
      if (review) {
        historical.reviewed += 1;
        if (isHit(review)) {
          historical.hits += 1;
        }
      }
      continue;
    }
    combinedTotal += 1;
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
  historical.misses = historical.reviewed - historical.hits;
  historical.unreviewed = historical.candidates - historical.reviewed;

  return {
    targetShotIds,
    targets: { total: targetShotIds.length, ids: targetShotIds },
    byArm,
    combined: {
      attempts: {
        total: combinedTotal,
        reviewed: combinedReviewed,
        hits: combinedHits,
        misses: combinedReviewed - combinedHits,
        unreviewed: combinedTotal - combinedReviewed
      },
      shotsWithAnyHit: combinedHitShots.size
    },
    historical,
    note: SMALL_SAMPLE_NOTE,
    historicalNote: '历史候选只做盲评记录与揭晓，不计首抽，也不进入 A/B 合并指标。'
  };
}

function parseJsonl(text) {
  const lines = text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  if (lines.length === 0) {
    throw new ProjectValidationError([{ path: 'JSONL', message: '文件没有有效记录' }]);
  }
  const entries = [];
  lines.forEach((line, index) => {
    const lineNo = index + 1;
    let record;
    try {
      record = JSON.parse(line);
    } catch (error) {
      throw new ProjectValidationError([
        { path: `JSONL 第 ${lineNo} 行`, message: `行解析失败：${error.message}` }
      ]);
    }
    if (!record || typeof record !== 'object' || Array.isArray(record)) {
      throw new ProjectValidationError([
        { path: `JSONL 第 ${lineNo} 行`, message: '记录必须是 JSON 对象' }
      ]);
    }
    if (record.kind !== 'frameforge-score-meta' && record.kind !== 'frameforge-review') {
      throw new ProjectValidationError([
        { path: `JSONL 第 ${lineNo} 行`, message: `未知记录 kind：${String(record.kind)}` }
      ]);
    }
    entries.push({ record, lineNo });
  });

  const metaEntries = entries.filter(({ record }) => record.kind === 'frameforge-score-meta');
  const reviewEntries = entries.filter(({ record }) => record.kind === 'frameforge-review');
  if (metaEntries.length > 1) {
    throw new ProjectValidationError([{ path: 'JSONL', message: '只能包含一条 frameforge-score-meta' }]);
  }

  if (metaEntries.length === 0) {
    if (reviewEntries.length === 0) {
      throw new ProjectValidationError([{ path: 'JSONL', message: '文件没有有效记录' }]);
    }
    const attempts = [];
    const reviews = [];
    const seenAttemptIds = new Set();
    for (const { record, lineNo } of reviewEntries) {
      const path = `JSONL 第 ${lineNo} 行`;
      if (
        typeof record.attemptId !== 'string' ||
        !record.attemptId.trim() ||
        typeof record.shotId !== 'string' ||
        !record.shotId.trim() ||
        !ARMS.includes(record.arm) ||
        !Number.isInteger(record.take)
      ) {
        throw new ProjectValidationError([
          { path, message: '记录缺少 attemptId / shotId / arm / take' }
        ]);
      }
      if (seenAttemptIds.has(record.attemptId)) {
        throw new ProjectValidationError([{ path, message: `重复的 attemptId：${record.attemptId}` }]);
      }
      seenAttemptIds.add(record.attemptId);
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
    return {
      targetShotIds,
      attempts,
      reviews,
      sourceKind: 'JSONL（旧格式：目标与 attempts 按评审记录推断，不等同页面完整分母）'
    };
  }

  const { record: meta, lineNo: metaLine } = metaEntries[0];
  const metaPath = `JSONL 第 ${metaLine} 行`;
  if (meta.schemaVersion !== 1) {
    throw new ProjectValidationError([
      { path: `${metaPath}.schemaVersion`, message: '仅支持 1' }
    ]);
  }
  if (!Array.isArray(meta.targetShotIds)) {
    throw new ProjectValidationError([
      { path: `${metaPath}.targetShotIds`, message: '必须是数组' }
    ]);
  }
  const targetShotIds = [];
  const targetIds = new Set();
  meta.targetShotIds.forEach((id, index) => {
    if (typeof id !== 'string' || !id.trim()) {
      throw new ProjectValidationError([
        { path: `${metaPath}.targetShotIds[${index}]`, message: '必须是非空字符串' }
      ]);
    }
    if (targetIds.has(id)) {
      throw new ProjectValidationError([
        { path: `${metaPath}.targetShotIds[${index}]`, message: `重复的目标镜头：${id}` }
      ]);
    }
    targetIds.add(id);
    targetShotIds.push(id);
  });
  if (!Array.isArray(meta.attempts)) {
    throw new ProjectValidationError([{ path: `${metaPath}.attempts`, message: '必须是数组' }]);
  }
  const attempts = [];
  const attemptById = new Map();
  const attemptKeys = new Set();
  meta.attempts.forEach((attempt, index) => {
    const path = `${metaPath}.attempts[${index}]`;
    if (
      !attempt ||
      typeof attempt !== 'object' ||
      Array.isArray(attempt) ||
      typeof attempt.id !== 'string' ||
      !attempt.id.trim() ||
      typeof attempt.shotId !== 'string' ||
      !attempt.shotId.trim()
    ) {
      throw new ProjectValidationError([
        { path, message: 'attempt 必须包含非空 id / shotId' }
      ]);
    }
    const attemptMode =
      attempt.attemptMode == null ? 'ab' : attempt.attemptMode;
    if (attemptMode !== 'ab' && attemptMode !== 'historical') {
      throw new ProjectValidationError([
        { path: `${path}.attemptMode`, message: '必须是 ab 或 historical' }
      ]);
    }
    const candidateLabel =
      typeof attempt.candidateLabel === 'string' ? attempt.candidateLabel.trim() : '';
    if (attemptMode === 'historical') {
      if (attempt.arm != null || attempt.take != null) {
        throw new ProjectValidationError([
          { path, message: '历史候选不得包含 arm / take' }
        ]);
      }
      if (!candidateLabel) {
        throw new ProjectValidationError([
          { path: `${path}.candidateLabel`, message: '历史候选必须提供非空标签' }
        ]);
      }
    } else if (!ARMS.includes(attempt.arm) || !Number.isInteger(attempt.take) || attempt.take < 1) {
      throw new ProjectValidationError([
        { path, message: 'A/B attempt 必须包含合法 arm 与正整数 take' }
      ]);
    }
    if (attemptById.has(attempt.id)) {
      throw new ProjectValidationError([{ path: `${path}.id`, message: `重复的 attempt id：${attempt.id}` }]);
    }
    if (attemptMode === 'ab') {
      const key = `${attempt.shotId}::${attempt.arm}::${attempt.take}`;
      if (attemptKeys.has(key)) {
        throw new ProjectValidationError([
          { path, message: `同一镜头、组别与 take 重复：${key}` }
        ]);
      }
      attemptKeys.add(key);
    }
    const provenance =
      attempt.provenance &&
      typeof attempt.provenance === 'object' &&
      !Array.isArray(attempt.provenance)
        ? { ...attempt.provenance }
        : { kind: 'unknown', hasGenerationRecord: false };
    if (typeof provenance.hasGenerationRecord !== 'boolean') {
      provenance.hasGenerationRecord = false;
    }
    if (typeof provenance.kind !== 'string') {
      provenance.kind = 'unknown';
    }
    const normalized = {
      id: attempt.id,
      shotId: attempt.shotId,
      attemptMode,
      arm: attemptMode === 'historical' ? null : attempt.arm,
      take: attemptMode === 'historical' ? null : attempt.take,
      ...(candidateLabel ? { candidateLabel } : {}),
      provenance
    };
    attemptById.set(normalized.id, normalized);
    attempts.push(normalized);
  });

  let shotIds = null;
  if (meta.shots != null) {
    if (!Array.isArray(meta.shots)) {
      throw new ProjectValidationError([{ path: `${metaPath}.shots`, message: '必须是数组' }]);
    }
    shotIds = new Set();
    meta.shots.forEach((shot, index) => {
      if (!shot || typeof shot !== 'object' || typeof shot.id !== 'string' || !shot.id.trim()) {
        throw new ProjectValidationError([
          { path: `${metaPath}.shots[${index}].id`, message: '必须是非空字符串' }
        ]);
      }
      if (shotIds.has(shot.id)) {
        throw new ProjectValidationError([
          { path: `${metaPath}.shots[${index}].id`, message: `重复的镜头 id：${shot.id}` }
        ]);
      }
      shotIds.add(shot.id);
    });
    for (const id of targetShotIds) {
      if (!shotIds.has(id)) {
        throw new ProjectValidationError([
          { path: `${metaPath}.targetShotIds`, message: `引用了不存在的镜头：${id}` }
        ]);
      }
    }
    for (const attempt of attempts) {
      if (!shotIds.has(attempt.shotId)) {
        throw new ProjectValidationError([
          { path: `${metaPath}.attempts`, message: `attempt ${attempt.id} 引用了不存在的镜头：${attempt.shotId}` }
        ]);
      }
    }
  }

  const reviews = [];
  const reviewed = new Set();
  for (const { record, lineNo } of reviewEntries) {
    const path = `JSONL 第 ${lineNo} 行`;
    if (typeof record.attemptId !== 'string' || !attemptById.has(record.attemptId)) {
      throw new ProjectValidationError([
        { path: `${path}.attemptId`, message: '引用了 meta.attempts 中不存在的样例' }
      ]);
    }
    if (reviewed.has(record.attemptId)) {
      throw new ProjectValidationError([{ path, message: `同一样例存在重复盲评：${record.attemptId}` }]);
    }
    reviewed.add(record.attemptId);
    const attempt = attemptById.get(record.attemptId);
    if (
      (record.shotId != null && record.shotId !== attempt.shotId) ||
      (record.arm != null && record.arm !== attempt.arm) ||
      (record.take != null && record.take !== attempt.take)
    ) {
      throw new ProjectValidationError([
        { path, message: 'review 的 shotId / arm / take 与 meta.attempts 不一致' }
      ]);
    }
    if (!Array.isArray(record.items) || record.items.length === 0) {
      throw new ProjectValidationError([{ path: `${path}.items`, message: '必须是非空数组' }]);
    }
    if (record.overall !== 'hit' && record.overall !== 'miss') {
      throw new ProjectValidationError([{ path: `${path}.overall`, message: '必须是 hit 或 miss' }]);
    }
    reviews.push({
      attemptId: record.attemptId,
      blindId: record.blindId,
      items: record.items,
      overall: record.overall,
      reviewedAt: record.reviewedAt
    });
  }

  return {
    targetShotIds,
    attempts,
    reviews,
    projectName: typeof meta.projectName === 'string' ? meta.projectName : '',
    rulesRevision: Number.isInteger(meta.rulesRevision) ? meta.rulesRevision : null,
    sourceKind: 'JSONL（含 frameforge-score-meta，目标与 attempts 完整）'
  };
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
        `（目标 ${metrics.targets.total}，未登记 take 1 ${first.noAttempt}，未盲评 ${first.unreviewed}）`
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
    `合并（仅 A/B）：全部尝试命中 ${metrics.combined.attempts.hits}/${metrics.combined.attempts.total}，` +
      `至少一次命中的镜头数 ${metrics.combined.shotsWithAnyHit}/${metrics.targetShotIds.length}`
  );
  if (metrics.historical.candidates > 0) {
    console.log(
      `历史候选（不计首抽）：${metrics.historical.candidates} 条，` +
        `已评 ${metrics.historical.reviewed}，命中 ${metrics.historical.hits}，` +
        `未命中 ${metrics.historical.misses}，未评 ${metrics.historical.unreviewed}`
    );
  }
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
