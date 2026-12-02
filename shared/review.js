/**
 * 样片登记、盲评队列、评分与导出。
 * 评分定义见 docs/harness.md；scripts/score.mjs 独立复算同一公式。
 */
import {
  ARM_LABELS,
  ARMS,
  ATTEMPT_MODES,
  SAMPLE_KINDS,
  SMALL_SAMPLE_NOTE,
  clone,
  getShot,
  getTargetShotIds,
  normalizeAttemptProvenance
} from './model.js';
import { createId, nowIso, shortId } from './ids.js';
import { compilePacket } from './packet.js';

function hashString(text) {
  let hash = 2166136261;
  for (let i = 0; i < text.length; i += 1) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}

function mulberry32(seed) {
  let value = seed >>> 0;
  return function next() {
    value = (value + 0x6d2b79f5) >>> 0;
    let t = value;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function seededShuffle(items, seed = 1) {
  const rand = mulberry32(seed >>> 0);
  const array = [...items];
  for (let i = array.length - 1; i > 0; i -= 1) {
    const j = Math.floor(rand() * (i + 1));
    [array[i], array[j]] = [array[j], array[i]];
  }
  return array;
}

export function nextTakeNumber(project, shotId, arm) {
  const takes = project.attempts
    .filter((attempt) => attempt.shotId === shotId && attempt.arm === arm)
    .map((attempt) => attempt.take);
  return takes.length === 0 ? 1 : Math.max(...takes) + 1;
}

function normalizeSample(sample) {
  if (sample == null) {
    return { kind: 'none' };
  }
  if (typeof sample !== 'object' || Array.isArray(sample)) {
    return { error: 'sample 必须是对象。' };
  }
  const kind = sample.kind || 'none';
  if (!SAMPLE_KINDS.includes(kind)) {
    return { error: `sample.kind 必须是 ${SAMPLE_KINDS.join(' / ')} 之一。` };
  }
  const value = typeof sample.value === 'string' ? sample.value.trim() : '';
  if (kind !== 'none' && !value) {
    return { error: '登记 URL 或本地文件名样片时必须填写引用值；没有样片请选择“无样片”。' };
  }
  return value ? { kind, value } : { kind };
}

export function registerAttempt(
  project,
  {
    shotId,
    attemptMode = 'ab',
    arm,
    take,
    candidateLabel,
    source,
    sample,
    provenance,
    capturePacket = true,
    now = nowIso(),
    id
  } = {}
) {
  const shot = getShot(project, shotId);
  if (!shot) {
    return { ok: false, code: 'shot-not-found', message: `未找到镜头：${shotId}` };
  }
  if (!ATTEMPT_MODES.includes(attemptMode)) {
    return {
      ok: false,
      code: 'invalid-attempt-mode',
      message: `样例模式必须是 ${ATTEMPT_MODES.join(' / ')}。`
    };
  }
  const normalizedSample = normalizeSample(sample);
  if (normalizedSample.error) {
    return { ok: false, code: 'invalid-sample', message: normalizedSample.error };
  }
  const normalizedProvenance = normalizeAttemptProvenance(provenance);
  if (!normalizedProvenance.ok) {
    return {
      ok: false,
      code: 'invalid-provenance',
      message: `生成记录信息不合法：${normalizedProvenance.message}`
    };
  }

  const label = typeof candidateLabel === 'string' ? candidateLabel.trim() : '';
  let finalArm = null;
  let nextTake = null;
  let packetSnapshot;

  if (attemptMode === 'historical') {
    if (arm != null || take != null) {
      return {
        ok: false,
        code: 'historical-arm-forbidden',
        message: '历史候选不使用 A/B 组别与 take，也不进入首抽统计。'
      };
    }
    if (!label) {
      return {
        ok: false,
        code: 'invalid-candidate-label',
        message: '历史候选必须提供非空中性标签。'
      };
    }
  } else {
    if (!ARMS.includes(arm)) {
      return { ok: false, code: 'invalid-arm', message: '组别必须是 A 或 B。' };
    }
    finalArm = arm;
    nextTake = take == null ? nextTakeNumber(project, shotId, arm) : take;
    if (!Number.isInteger(nextTake) || nextTake < 1) {
      return { ok: false, code: 'invalid-take', message: 'take 必须是大于等于 1 的整数。' };
    }
    if (
      project.attempts.some(
        (attempt) =>
          attempt.attemptMode !== 'historical' &&
          attempt.shotId === shotId &&
          attempt.arm === arm &&
          attempt.take === nextTake
      )
    ) {
      return {
        ok: false,
        code: 'duplicate-take',
        message: `镜头该组别的 take ${nextTake} 已登记，请使用下一个编号。`
      };
    }
  }

  let finalSource = typeof source === 'string' ? source : '';
  if (!finalSource.trim()) {
    if (attemptMode === 'historical') {
      finalSource = label;
    } else if (finalArm === 'A') {
      finalSource = project.scriptText.trim();
    } else {
      const packet = compilePacket(project, shot);
      finalSource = packet.prompt;
      if (capturePacket !== false) {
        packetSnapshot = packet;
      }
    }
  } else if (attemptMode === 'ab' && finalArm === 'B' && capturePacket !== false) {
    packetSnapshot = compilePacket(project, shot);
  }

  if (!finalSource.trim()) {
    return { ok: false, code: 'empty-source', message: '输入内容为空，无法登记样例。' };
  }

  const attempt = {
    id: id || createId('attempt'),
    shotId,
    attemptMode,
    arm: finalArm,
    take: nextTake,
    source: finalSource,
    sample: normalizedSample,
    provenance: normalizedProvenance.provenance,
    createdAt: now
  };
  if (label) {
    attempt.candidateLabel = label;
  }
  if (packetSnapshot) {
    attempt.packetSnapshot = packetSnapshot;
  }

  const next = clone(project);
  next.attempts.push(attempt);
  next.updatedAt = now;
  return { ok: true, project: next, attempt };
}

export function findReview(project, attemptId) {
  return project.reviews.find((review) => review.attemptId === attemptId) || null;
}

function expectedChecksForAttempt(project, attempt) {
  if (attempt.packetSnapshot?.checks?.length) {
    return attempt.packetSnapshot.checks;
  }
  const shot = getShot(project, attempt.shotId);
  return shot?.checks || [];
}

export function submitReview(
  project,
  { attemptId, blindId, items, now = nowIso() } = {}
) {
  const attempt = project.attempts.find((item) => item.id === attemptId);
  if (!attempt) {
    return { ok: false, code: 'attempt-not-found', message: `未找到样例：${attemptId}` };
  }
  if (findReview(project, attemptId)) {
    return { ok: false, code: 'already-reviewed', message: '该样例已完成盲评，不能重复提交。' };
  }
  if (!Array.isArray(items) || items.length === 0) {
    return { ok: false, code: 'invalid-items', message: '盲评必须包含逐项 check 结果。' };
  }

  const expected = expectedChecksForAttempt(project, attempt);
  if (expected.length === 0) {
    return {
      ok: false,
      code: 'no-checks',
      message: '该样例没有可用的 check，请先在镜头工作台补充。'
    };
  }
  const expectedIds = new Set(expected.map((check) => check.id));
  const seen = new Set();
  const normalizedItems = [];
  for (const item of items) {
    if (!item || typeof item.checkId !== 'string' || !expectedIds.has(item.checkId)) {
      return { ok: false, code: 'invalid-items', message: '存在未知 checkId。' };
    }
    if (seen.has(item.checkId)) {
      return { ok: false, code: 'invalid-items', message: `check 重复：${item.checkId}` };
    }
    if (typeof item.pass !== 'boolean') {
      return { ok: false, code: 'invalid-items', message: '每项 check 必须给出 pass 布尔值。' };
    }
    seen.add(item.checkId);
    const normalized = { checkId: item.checkId, pass: item.pass };
    if (typeof item.note === 'string' && item.note.trim()) {
      normalized.note = item.note.trim();
    }
    normalizedItems.push(normalized);
  }
  if (seen.size !== expectedIds.size) {
    return { ok: false, code: 'incomplete-items', message: '必须逐项完成所有 check。' };
  }

  const overall = normalizedItems.every((item) => item.pass) ? 'hit' : 'miss';
  const review = {
    attemptId,
    blindId:
      typeof blindId === 'string' && blindId.trim()
        ? blindId.trim()
        : `盲样-${shortId(attemptId, 6)}`,
    items: normalizedItems,
    overall,
    reviewedAt: now
  };
  const next = clone(project);
  next.reviews.push(review);
  next.updatedAt = now;
  return { ok: true, project: next, review };
}

export function buildBlindQueue(project, { seed, limit } = {}) {
  const reviewed = new Set(project.reviews.map((review) => review.attemptId));
  const pending = project.attempts.filter((attempt) => !reviewed.has(attempt.id));
  const actualSeed =
    Number.isInteger(seed)
      ? seed
      : hashString(`${project.id}:${pending.length}:${project.reviews.length}:${project.attempts.length}`);
  const shuffled = seededShuffle(pending, actualSeed);
  const limited = limit == null ? shuffled : shuffled.slice(0, limit);
  return limited.map((attempt, index) => {
    const shot = getShot(project, attempt.shotId);
    const checks = expectedChecksForAttempt(project, attempt);
    return {
      blindId: `盲样-${String(index + 1).padStart(2, '0')}-${shortId(attempt.id, 4)}`,
      attemptId: attempt.id,
      shotId: attempt.shotId,
      shotTitle: shot?.title || '未知镜头',
      sampleKind: attempt.sample?.kind || 'none',
      checks: checks.map((check) => ({ ...check }))
    };
  });
}

function isHitReview(review) {
  return Boolean(
    review &&
      review.overall === 'hit' &&
      Array.isArray(review.items) &&
      review.items.length > 0 &&
      review.items.every((item) => item.pass === true)
  );
}

function emptyArmReport(label) {
  return {
    label,
    firstTake: {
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
    },
    attempts: { total: 0, reviewed: 0, hits: 0, misses: 0, unreviewed: 0 },
    shots: { withAttempts: 0, withAnyHit: 0 }
  };
}

/**
 * 页面与 CLI 共用的评分定义：
 * - 首抽命中率：在目标镜头中，已登记 take=1 的子集里，盲评 overall=hit 的镜头数 /
 *   已登记 take=1 的目标镜头数。没有 take=1 的目标镜头计入 noAttempt，不进入分母。
 * - 全部尝试命中数：该组别所有 attempt 中盲评为 hit 的数量。
 * - 至少一次命中的镜头数：该组别中任一 attempt 盲评为 hit 的目标镜头数。
 */
export function computeMetrics(project, { now = nowIso() } = {}) {
  const targetIds = getTargetShotIds(project);
  const targetSet = new Set(targetIds);
  const reviewByAttempt = new Map(project.reviews.map((review) => [review.attemptId, review]));

  const byArm = {};
  for (const arm of ARMS) {
    const report = emptyArmReport(ARM_LABELS[arm]);
    const armAttempts = project.attempts.filter((attempt) => attempt.arm === arm);
    const armShots = new Set();
    const hitShots = new Set();

    for (const attempt of armAttempts) {
      const review = reviewByAttempt.get(attempt.id) || null;
      report.attempts.total += 1;
      if (review) {
        report.attempts.reviewed += 1;
        if (isHitReview(review)) {
          report.attempts.hits += 1;
          if (targetSet.has(attempt.shotId)) {
            hitShots.add(attempt.shotId);
          }
        }
      }
      if (targetSet.has(attempt.shotId)) {
        armShots.add(attempt.shotId);
      }
    }
    report.attempts.misses = report.attempts.reviewed - report.attempts.hits;
    report.attempts.unreviewed = report.attempts.total - report.attempts.reviewed;
    report.shots.withAttempts = armShots.size;
    report.shots.withAnyHit = hitShots.size;

    for (const shotId of targetIds) {
      const shot = getShot(project, shotId);
      const firstTake = armAttempts.find((attempt) => attempt.shotId === shotId && attempt.take === 1);
      if (!firstTake) {
        report.firstTake.noAttempt += 1;
        report.firstTake.results.push({
          shotId,
          shotTitle: shot?.title || '',
          attemptId: null,
          reviewed: false,
          hit: false
        });
        continue;
      }
      report.firstTake.total += 1;
      report.firstTake.attempted += 1;
      const review = reviewByAttempt.get(firstTake.id) || null;
      const hit = isHitReview(review);
      if (review) {
        report.firstTake.reviewed += 1;
        if (hit) {
          report.firstTake.hits += 1;
        }
      }
      report.firstTake.results.push({
        shotId,
        shotTitle: shot?.title || '',
        attemptId: firstTake.id,
        reviewed: Boolean(review),
        hit
      });
    }
    report.firstTake.misses = report.firstTake.reviewed - report.firstTake.hits;
    report.firstTake.unreviewed = report.firstTake.attempted - report.firstTake.reviewed;
    report.firstTake.rate = report.firstTake.total > 0 ? report.firstTake.hits / report.firstTake.total : null;
    report.firstTake.ratePct =
      report.firstTake.rate == null ? null : Math.round(report.firstTake.rate * 1000) / 10;
    byArm[arm] = report;
  }

  const combinedAttempts = { total: 0, reviewed: 0, hits: 0, misses: 0, unreviewed: 0 };
  const combinedHitShots = new Set();
  const historicalAttempts = project.attempts.filter(
    (attempt) => attempt.attemptMode === 'historical'
  );
  const historical = {
    candidates: historicalAttempts.length,
    reviewed: 0,
    hits: 0,
    misses: 0,
    unreviewed: 0
  };
  for (const attempt of project.attempts) {
    const review = reviewByAttempt.get(attempt.id) || null;
    if (attempt.attemptMode === 'historical') {
      if (review) {
        historical.reviewed += 1;
        if (isHitReview(review)) {
          historical.hits += 1;
        }
      }
      continue;
    }
    combinedAttempts.total += 1;
    if (review) {
      combinedAttempts.reviewed += 1;
      if (isHitReview(review)) {
        combinedAttempts.hits += 1;
        if (targetSet.has(attempt.shotId)) {
          combinedHitShots.add(attempt.shotId);
        }
      }
    }
  }
  combinedAttempts.misses = combinedAttempts.reviewed - combinedAttempts.hits;
  combinedAttempts.unreviewed = combinedAttempts.total - combinedAttempts.reviewed;
  historical.misses = historical.reviewed - historical.hits;
  historical.unreviewed = historical.candidates - historical.reviewed;

  return {
    generatedAt: now,
    note: SMALL_SAMPLE_NOTE,
    historicalNote: '历史候选只做盲评记录与揭晓，不计首抽，也不进入 A/B 合并指标。',
    targets: { total: targetIds.length, ids: targetIds },
    byArm,
    combined: {
      attempts: combinedAttempts,
      shotsWithAnyHit: combinedHitShots.size
    },
    historical
  };
}

export function buildScoreBundle(project, { now = nowIso() } = {}) {
  const targetShotIds = getTargetShotIds(project);
  return {
    schemaVersion: 1,
    kind: 'frameforge-score-bundle',
    exportedAt: now,
    note: SMALL_SAMPLE_NOTE,
    project: {
      id: project.id,
      name: project.name,
      rulesRevision: project.rules.revision,
      targetShotIds,
      shots: project.shots.map((shot) => ({
        id: shot.id,
        title: shot.title,
        checks: shot.checks.map((check) => ({ ...check }))
      })),
      attempts: project.attempts.map((attempt) => ({
        id: attempt.id,
        shotId: attempt.shotId,
        attemptMode: attempt.attemptMode || 'ab',
        arm: attempt.arm,
        take: attempt.take,
        ...(attempt.candidateLabel ? { candidateLabel: attempt.candidateLabel } : {}),
        provenance: clone(
          attempt.provenance || { kind: 'unknown', hasGenerationRecord: false }
        ),
        sample: { ...attempt.sample },
        createdAt: attempt.createdAt
      })),
      reviews: project.reviews.map((review) => clone(review))
    }
  };
}

export function reviewsToJsonl(project, { now = nowIso() } = {}) {
  const attemptById = new Map(project.attempts.map((attempt) => [attempt.id, attempt]));
  const shotById = new Map(project.shots.map((shot) => [shot.id, shot]));
  const meta = {
    kind: 'frameforge-score-meta',
    schemaVersion: 1,
    exportedAt: now,
    projectId: project.id,
    projectName: project.name,
    rulesRevision: project.rules.revision,
    targetShotIds: getTargetShotIds(project),
    shots: project.shots.map((shot) => ({ id: shot.id, title: shot.title })),
    attempts: project.attempts.map((attempt) => ({
      id: attempt.id,
      shotId: attempt.shotId,
      attemptMode: attempt.attemptMode || 'ab',
      arm: attempt.arm,
      take: attempt.take,
      ...(attempt.candidateLabel ? { candidateLabel: attempt.candidateLabel } : {}),
      provenance: clone(
        attempt.provenance || { kind: 'unknown', hasGenerationRecord: false }
      )
    })),
    note: SMALL_SAMPLE_NOTE
  };
  const reviewLines = project.reviews
    .map((review) => {
      const attempt = attemptById.get(review.attemptId);
      if (!attempt) {
        return null;
      }
      return JSON.stringify({
        kind: 'frameforge-review',
        schemaVersion: 1,
        exportedAt: now,
        projectId: project.id,
        blindId: review.blindId,
        attemptId: review.attemptId,
        shotId: attempt.shotId,
        shotTitle: shotById.get(attempt.shotId)?.title || '',
        attemptMode: attempt.attemptMode || 'ab',
        arm: attempt.arm,
        take: attempt.take,
        ...(attempt.candidateLabel ? { candidateLabel: attempt.candidateLabel } : {}),
        provenance: clone(
          attempt.provenance || { kind: 'unknown', hasGenerationRecord: false }
        ),
        sample: attempt.sample,
        items: review.items,
        overall: review.overall,
        reviewedAt: review.reviewedAt
      });
    })
    .filter(Boolean);
  return [JSON.stringify(meta), ...reviewLines].join('\n');
}

export function reviewedAttemptsForReveal(project) {
  const reviewByAttempt = new Map(project.reviews.map((review) => [review.attemptId, review]));
  return project.attempts
    .filter((attempt) => reviewByAttempt.has(attempt.id))
    .map((attempt) => ({
      attempt,
      review: reviewByAttempt.get(attempt.id),
      shot: getShot(project, attempt.shotId)
    }));
}
