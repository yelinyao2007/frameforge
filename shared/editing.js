/**
 * 镜头编辑、字段锁定、单镜重抽与整本重拆。
 * 所有写操作都是纯函数：返回新 project，不修改入参。
 */
import { clone, FIELD_KEYS, FIELD_DEFS, getShot, normalizeProject } from './model.js';
import { createId, nowIso } from './ids.js';
import { deriveShotFields, splitScript } from './split.js';

function fieldDefinition(key) {
  return FIELD_DEFS.find((definition) => definition.key === key);
}

export function diffFields(before, after) {
  const differences = [];
  for (const key of FIELD_KEYS) {
    const previous = before?.[key];
    const next = after?.[key];
    if (JSON.stringify(previous) !== JSON.stringify(next)) {
      differences.push({ key, before: previous, after: next });
    }
  }
  return differences;
}

function validateFieldsPatch(fields) {
  if (!fields || typeof fields !== 'object' || Array.isArray(fields)) {
    return { ok: false, message: 'fields 必须是对象。' };
  }
  const normalized = {};
  for (const [key, value] of Object.entries(fields)) {
    const definition = fieldDefinition(key);
    if (!definition) {
      return { ok: false, message: `未知镜头字段：${key}` };
    }
    if (definition.type === 'number') {
      if (typeof value !== 'number' || !Number.isFinite(value)) {
        return { ok: false, message: `字段「${definition.label}」必须是数字。` };
      }
      if (value < definition.min || value > definition.max) {
        return {
          ok: false,
          message: `字段「${definition.label}」必须在 ${definition.min}–${definition.max} 之间。`
        };
      }
      normalized[key] = value;
      continue;
    }
    if (typeof value !== 'string') {
      return { ok: false, message: `字段「${definition.label}」必须是字符串。` };
    }
    if (definition.type === 'select' && !definition.options.includes(value)) {
      return {
        ok: false,
        message: `字段「${definition.label}」必须是 ${definition.options.join(' / ')} 之一。`
      };
    }
    normalized[key] = value;
  }
  return { ok: true, fields: normalized };
}

function validateChecks(checks) {
  if (!Array.isArray(checks) || checks.length === 0) {
    return { ok: false, message: '至少保留一条验收 check。' };
  }
  const seen = new Set();
  const normalized = [];
  for (const check of checks) {
    if (!check || typeof check.id !== 'string' || !check.id.trim()) {
      return { ok: false, message: 'check 必须包含非空 id。' };
    }
    if (typeof check.label !== 'string' || !check.label.trim()) {
      return { ok: false, message: 'check 必须包含非空 label。' };
    }
    if (seen.has(check.id)) {
      return { ok: false, message: `check id 重复：${check.id}` };
    }
    seen.add(check.id);
    normalized.push({ id: check.id.trim(), label: check.label.trim() });
  }
  return { ok: true, checks: normalized };
}

function validateLockedFields(lockedFields) {
  if (!Array.isArray(lockedFields)) {
    return { ok: false, message: 'lockedFields 必须是数组。' };
  }
  const seen = new Set();
  const normalized = [];
  for (const key of lockedFields) {
    if (!FIELD_KEYS.includes(key)) {
      return { ok: false, message: `未知字段：${key}` };
    }
    if (!seen.has(key)) {
      seen.add(key);
      normalized.push(key);
    }
  }
  return { ok: true, lockedFields: normalized };
}

function revisionGuard(shot, expectedRevision) {
  if (!Number.isInteger(expectedRevision) || expectedRevision < 1) {
    return {
      ok: false,
      code: 'missing-expected-revision',
      message: '保存必须携带 expectedRevision（正整数）。'
    };
  }
  if (shot.revision !== expectedRevision) {
    return {
      ok: false,
      code: 'revision-conflict',
      message: `镜头已被更新：期望 revision ${expectedRevision}，当前 revision ${shot.revision}。请对比当前值后重新加载或确认覆盖。`,
      conflict: {
        shotId: shot.id,
        expectedRevision,
        actualRevision: shot.revision,
        currentShot: clone(shot)
      }
    };
  }
  return { ok: true };
}

function appendHistory(shot, now, reason) {
  shot.history.push({
    revision: shot.revision,
    fields: clone(shot.fields),
    changedAt: now,
    reason
  });
}

export function updateShot(
  project,
  shotId,
  patch = {},
  { expectedRevision, now = nowIso(), reason = '手动编辑' } = {}
) {
  const current = getShot(project, shotId);
  if (!current) {
    return { ok: false, code: 'shot-not-found', message: `未找到镜头：${shotId}` };
  }

  const fieldsResult = patch.fields == null
    ? { ok: true, fields: undefined }
    : validateFieldsPatch(patch.fields);
  if (!fieldsResult.ok) {
    return { ok: false, code: 'invalid-fields', message: fieldsResult.message };
  }

  let checksResult;
  if (patch.checks != null) {
    checksResult = validateChecks(patch.checks);
    if (!checksResult.ok) {
      return { ok: false, code: 'invalid-checks', message: checksResult.message };
    }
    if (JSON.stringify(checksResult.checks) !== JSON.stringify(current.checks)) {
      const reviewedAttemptIds = new Set(project.reviews.map((review) => review.attemptId));
      const hasReviewedAttempt = project.attempts.some(
        (attempt) => attempt.shotId === shotId && reviewedAttemptIds.has(attempt.id)
      );
      if (hasReviewedAttempt) {
        return {
          ok: false,
          code: 'checks-locked-by-review',
          message: '该镜头已有盲评记录，不能修改 checks；否则历史盲评将与镜头 checks 不一致，导致项目无法重新导入。'
        };
      }
    }
  }

  let lockedResult;
  if (patch.lockedFields != null) {
    lockedResult = validateLockedFields(patch.lockedFields);
    if (!lockedResult.ok) {
      return { ok: false, code: 'invalid-locks', message: lockedResult.message };
    }
  }

  const guard = revisionGuard(current, expectedRevision);
  if (!guard.ok) {
    if (guard.code === 'revision-conflict' && fieldsResult.fields) {
      guard.conflict.differences = diffFields(current.fields, {
        ...current.fields,
        ...fieldsResult.fields
      });
      guard.conflict.attemptedFields = clone(fieldsResult.fields);
    }
    return guard;
  }

  const next = clone(project);
  const shot = getShot(next, shotId);
  const warnings = [];

  if (fieldsResult.fields) {
    shot.fields = { ...shot.fields, ...fieldsResult.fields };
  }
  if (checksResult?.checks) {
    shot.checks = checksResult.checks;
  }
  if (lockedResult?.lockedFields) {
    shot.lockedFields = lockedResult.lockedFields;
  }
  if (patch.title != null) {
    if (typeof patch.title !== 'string' || !patch.title.trim()) {
      return { ok: false, code: 'invalid-title', message: '镜头标题不能为空。' };
    }
    shot.title = patch.title.trim();
  }
  if (patch.referenceIds != null) {
    if (!Array.isArray(patch.referenceIds)) {
      return { ok: false, code: 'invalid-references', message: 'referenceIds 必须是数组。' };
    }
    const assetIds = new Set(next.assets.map((asset) => asset.id));
    const kept = [];
    for (const id of patch.referenceIds) {
      if (typeof id !== 'string') {
        warnings.push('已忽略非字符串的参考资产 id。');
        continue;
      }
      if (!assetIds.has(id)) {
        warnings.push(`参考资产不存在，已忽略：${id}`);
        continue;
      }
      if (!kept.includes(id)) {
        kept.push(id);
      }
    }
    shot.referenceIds = kept;
  }

  shot.revision += 1;
  shot.status = 'edited';
  appendHistory(shot, now, reason);
  next.updatedAt = now;

  return { ok: true, project: next, shot, warnings };
}

export function rerollShot(
  project,
  shotId,
  { expectedRevision, now = nowIso(), seed } = {}
) {
  const current = getShot(project, shotId);
  if (!current) {
    return { ok: false, code: 'shot-not-found', message: `未找到镜头：${shotId}` };
  }
  const guard = revisionGuard(current, expectedRevision);
  if (!guard.ok) {
    return guard;
  }
  if (current.lockedFields.length >= FIELD_KEYS.length) {
    return {
      ok: false,
      code: 'all-fields-locked',
      message: '所有字段均已锁定，无法重抽。请先解锁至少一个字段。'
    };
  }

  const variant = Number.isInteger(seed) ? Math.abs(seed) : current.history.length;
  const derived = deriveShotFields({
    quote: current.source.quote,
    sceneLabel: current.sceneLabel || current.fields.scene,
    variant
  });

  const next = clone(project);
  const shot = getShot(next, shotId);
  const before = clone(shot.fields);
  const locked = new Set(shot.lockedFields);
  for (const key of FIELD_KEYS) {
    if (!locked.has(key)) {
      shot.fields[key] = derived[key];
    }
  }
  const differences = diffFields(before, shot.fields);
  if (differences.length === 0) {
    return {
      ok: false,
      code: 'no-change',
      message: '本次重抽没有产生字段变化，请调整锁定字段或稍后再试。'
    };
  }
  shot.revision += 1;
  shot.status = 'rerolled';
  appendHistory(shot, now, `单镜重抽：保留 ${shot.lockedFields.length} 个锁定字段`);
  next.updatedAt = now;

  return { ok: true, project: next, shot, changedFields: differences };
}

function hasUserChanges(shot) {
  const initialFields = shot.history[0]?.fields;
  return (
    shot.revision > 1 ||
    shot.lockedFields.length > 0 ||
    shot.referenceIds.length > 0 ||
    (initialFields && JSON.stringify(shot.fields) !== JSON.stringify(initialFields))
  );
}

const RESPLIT_SIMILARITY_MIN = 0.72;

function normalizeMatchQuote(text) {
  return String(text ?? '')
    .normalize('NFKC')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

function quoteBigrams(text) {
  const compact = text.replace(/\s+/g, '');
  if (!compact) {
    return [];
  }
  if (compact.length === 1) {
    return [compact];
  }
  const grams = [];
  for (let index = 0; index < compact.length - 1; index += 1) {
    grams.push(compact.slice(index, index + 2));
  }
  return grams;
}

function quoteSimilarity(first, second) {
  if (!first || !second) {
    return 0;
  }
  if (first === second) {
    return 1;
  }
  const firstGrams = quoteBigrams(first);
  const secondGrams = quoteBigrams(second);
  if (firstGrams.length === 0 || secondGrams.length === 0) {
    return 0;
  }
  const counts = new Map();
  for (const gram of firstGrams) {
    counts.set(gram, (counts.get(gram) || 0) + 1);
  }
  let intersection = 0;
  for (const gram of secondGrams) {
    const remaining = counts.get(gram) || 0;
    if (remaining > 0) {
      intersection += 1;
      counts.set(gram, remaining - 1);
    }
  }
  return (2 * intersection) / (firstGrams.length + secondGrams.length);
}

function sourceDistance(first, second) {
  return (
    Math.abs((first?.start || 0) - (second?.start || 0)) +
    Math.abs((first?.end || 0) - (second?.end || 0))
  );
}

function contentMatch(shot, draft) {
  const shotQuote = normalizeMatchQuote(shot.source?.quote);
  const draftQuote = normalizeMatchQuote(draft.source?.quote);
  if (!shotQuote || !draftQuote) {
    return null;
  }
  if (shotQuote === draftQuote) {
    return {
      matchType: 'exact',
      similarity: 1,
      distance: sourceDistance(shot.source, draft.source)
    };
  }
  const similarity = quoteSimilarity(shotQuote, draftQuote);
  if (similarity < RESPLIT_SIMILARITY_MIN) {
    return null;
  }
  return {
    matchType: 'similar',
    similarity,
    distance: sourceDistance(shot.source, draft.source)
  };
}

/**
 * 内容优先的一对一匹配：先配对所有原文精确项，再配高度相似项。
 * 数字区间只用于同一文本的消歧，不能单独构成匹配；
 * 重复文本按区间距离、再按出现顺序稳定消歧。
 */
function matchDrafts(existingShots, drafts) {
  const exactPairs = [];
  const similarPairs = [];
  existingShots.forEach((shot, shotIndex) => {
    drafts.forEach((draft, draftIndex) => {
      const match = contentMatch(shot, draft);
      if (!match) {
        return;
      }
      const pair = { shotIndex, draftIndex, ...match };
      if (match.matchType === 'exact') {
        exactPairs.push(pair);
      } else {
        similarPairs.push(pair);
      }
    });
  });

  exactPairs.sort(
    (a, b) =>
      a.distance - b.distance ||
      a.shotIndex - b.shotIndex ||
      a.draftIndex - b.draftIndex
  );
  similarPairs.sort(
    (a, b) =>
      b.similarity - a.similarity ||
      a.distance - b.distance ||
      a.shotIndex - b.shotIndex ||
      a.draftIndex - b.draftIndex
  );

  const matchedShots = new Set();
  const matchedDrafts = new Set();
  const matches = [];
  for (const pair of [...exactPairs, ...similarPairs]) {
    if (matchedShots.has(pair.shotIndex) || matchedDrafts.has(pair.draftIndex)) {
      continue;
    }
    matchedShots.add(pair.shotIndex);
    matchedDrafts.add(pair.draftIndex);
    matches.push(pair);
  }
  matches.sort((a, b) => a.draftIndex - b.draftIndex);
  return matches;
}

function stableStringify(value) {
  if (Array.isArray(value)) {
    return `[${value.map((item) => stableStringify(item)).join(',')}]`;
  }
  if (value && typeof value === 'object') {
    const keys = Object.keys(value).sort();
    return `{${keys
      .map((key) => `${JSON.stringify(key)}:${stableStringify(value[key])}`)
      .join(',')}}`;
  }
  return JSON.stringify(value);
}

function hashText(text, seed) {
  let hash = seed >>> 0;
  for (let index = 0; index < text.length; index += 1) {
    hash ^= text.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}

function resplitTokenFor(project) {
  const signature = stableStringify({
    schemaVersion: 1,
    projectId: project.id,
    scriptText: project.scriptText,
    rules: {
      revision: project.rules.revision,
      profileId: project.rules.profileId,
      targetShotIds: project.rules.targetShotIds
    },
    shots: project.shots.map((shot) => ({
      id: shot.id,
      revision: shot.revision,
      title: shot.title,
      sceneLabel: shot.sceneLabel,
      source: shot.source,
      fields: shot.fields,
      lockedFields: shot.lockedFields,
      referenceIds: shot.referenceIds,
      checks: shot.checks
    })),
    attempts: project.attempts.map((attempt) => ({
      id: attempt.id,
      shotId: attempt.shotId,
      arm: attempt.arm,
      take: attempt.take
    })),
    reviews: project.reviews.map((review) => ({
      attemptId: review.attemptId,
      blindId: review.blindId,
      overall: review.overall
    }))
  });
  const first = hashText(signature, 2166136261).toString(16).padStart(8, '0');
  const second = hashText(signature, 2246822519).toString(16).padStart(8, '0');
  return `resplit-v1-${first}${second}`;
}

function buildResplitPlan(project, now) {
  const { shots: drafts, warnings } = splitScript(project.scriptText, { now });
  const matches = matchDrafts(project.shots, drafts);
  const matchedShotIndexes = new Set(matches.map((match) => match.shotIndex));
  const matchedDraftIndexes = new Set(matches.map((match) => match.draftIndex));
  const matchByDraft = new Map(matches.map((match) => [match.draftIndex, match]));

  const attemptsByShot = new Map();
  for (const attempt of project.attempts) {
    if (!attemptsByShot.has(attempt.shotId)) {
      attemptsByShot.set(attempt.shotId, []);
    }
    attemptsByShot.get(attempt.shotId).push(attempt);
  }
  const reviewedAttemptIds = new Set(project.reviews.map((review) => review.attemptId));

  const items = [];
  let removedAttempts = 0;
  let removedReviews = 0;
  project.shots.forEach((shot, shotIndex) => {
    if (!matchedShotIndexes.has(shotIndex)) {
      const shotAttempts = attemptsByShot.get(shot.id) || [];
      const attemptCount = shotAttempts.length;
      const reviewCount = shotAttempts.filter((attempt) => reviewedAttemptIds.has(attempt.id))
        .length;
      removedAttempts += attemptCount;
      removedReviews += reviewCount;
      items.push({
        kind: 'remove',
        existingId: shot.id,
        title: shot.title,
        revision: shot.revision,
        edited: hasUserChanges(shot),
        attemptCount,
        reviewCount
      });
    }
  });
  drafts.forEach((draft, draftIndex) => {
    const match = matchByDraft.get(draftIndex);
    if (match) {
      const existing = project.shots[match.shotIndex];
      const item = {
        kind: 'keep',
        existingId: existing.id,
        title: draft.title,
        previousTitle: existing.title,
        sourceChanged:
          existing.source.start !== draft.source.start ||
          existing.source.end !== draft.source.end ||
          existing.source.quote !== draft.source.quote,
        edited: hasUserChanges(existing),
        matchType: match.matchType
      };
      if (match.matchType === 'similar') {
        item.similarity = Math.round(match.similarity * 1000) / 1000;
      }
      items.push(item);
    } else {
      items.push({ kind: 'add', title: draft.title, quote: draft.source.quote });
    }
  });

  const counts = {
    total: drafts.length,
    keep: matches.length,
    add: drafts.length - matches.length,
    remove: project.shots.length - matches.length,
    removedAttempts,
    removedReviews
  };
  const removedShotIds = new Set(
    project.shots
      .filter((_, shotIndex) => !matchedShotIndexes.has(shotIndex))
      .map((shot) => shot.id)
  );
  const removedAttemptIds = new Set(
    project.attempts
      .filter((attempt) => removedShotIds.has(attempt.shotId))
      .map((attempt) => attempt.id)
  );
  const removedReviewIds = new Set(
    project.reviews
      .filter((review) => removedAttemptIds.has(review.attemptId))
      .map((review) => review.attemptId)
  );
  const token = resplitTokenFor(project);
  const preview = {
    token,
    counts,
    requiresConfirmation: counts.remove > 0,
    items,
    warnings
  };
  return {
    drafts,
    matches,
    preview,
    token,
    removedShotIds,
    removedAttemptIds,
    removedReviewIds
  };
}

export function previewResplit(project, { now = nowIso() } = {}) {
  const plan = buildResplitPlan(project, now);
  return { ok: true, preview: plan.preview, token: plan.token };
}

export function applyResplit(
  project,
  { now = nowIso(), confirmRemove = false, expectedPreviewToken } = {}
) {
  const plan = buildResplitPlan(project, now);
  if (typeof expectedPreviewToken !== 'string' || !expectedPreviewToken.trim()) {
    return {
      ok: false,
      code: 'missing-preview-token',
      message: '应用重拆前必须先预览，并携带预览 token。请重新预览后再确认。',
      preview: plan.preview,
      token: plan.token
    };
  }
  if (expectedPreviewToken.trim() !== plan.token) {
    return {
      ok: false,
      code: 'stale-preview',
      message: '重拆预览已过期：剧本、规则、镜头或样例数据已变化。请基于最新预览重新确认。',
      preview: plan.preview,
      token: plan.token
    };
  }
  if (plan.preview.requiresConfirmation && !confirmRemove) {
    return {
      ok: false,
      code: 'needs-confirmation',
      message: `整本重拆将移除 ${plan.preview.counts.remove} 个无法匹配的镜头。请先确认预览。`,
      preview: plan.preview,
      token: plan.token
    };
  }

  const { drafts, matches } = plan;
  const draftToShot = new Map(matches.map((match) => [match.draftIndex, match.shotIndex]));

  const next = clone(project);
  const nextShots = [];
  let kept = 0;
  let added = 0;
  for (let draftIndex = 0; draftIndex < drafts.length; draftIndex += 1) {
    const draft = drafts[draftIndex];
    const shotIndex = draftToShot.get(draftIndex);
    if (shotIndex == null) {
      nextShots.push(draft);
      added += 1;
      continue;
    }
    const existing = next.shots[shotIndex];
    const sourceChanged =
      existing.source.start !== draft.source.start ||
      existing.source.end !== draft.source.end ||
      existing.source.quote !== draft.source.quote;
    existing.source = { ...draft.source };
    existing.sceneLabel = draft.sceneLabel;
    if (sourceChanged) {
      existing.revision += 1;
      existing.status = 'resplit';
      appendHistory(existing, now, '整本重拆：保留既有编辑与锁定字段');
    }
    nextShots.push(existing);
    kept += 1;
  }

  const removed = next.shots.length - matches.length;
  next.shots = nextShots;

  const shotIds = new Set(next.shots.map((shot) => shot.id));
  next.attempts = next.attempts.filter((attempt) => shotIds.has(attempt.shotId));
  const attemptIds = new Set(next.attempts.map((attempt) => attempt.id));
  next.reviews = next.reviews.filter((review) => attemptIds.has(review.attemptId));
  const removedAttempts = project.attempts.length - next.attempts.length;
  const removedReviews = project.reviews.length - next.reviews.length;

  const filteredTargets = next.rules.targetShotIds.filter((id) => shotIds.has(id));
  if (JSON.stringify(filteredTargets) !== JSON.stringify(next.rules.targetShotIds)) {
    next.rules.targetShotIds = filteredTargets;
    next.rules.revision += 1;
  }
  next.updatedAt = now;

  let normalized;
  try {
    normalized = normalizeProject(next, { now });
  } catch (error) {
    return {
      ok: false,
      code: 'invalid-result',
      message: `重拆结果未通过校验：${error.message}`,
      errors: error.errors || [],
      preview: plan.preview,
      token: plan.token
    };
  }

  return {
    ok: true,
    project: normalized,
    report: {
      kept,
      added,
      removed,
      removedAttempts,
      removedReviews,
      removedShotIds: [...plan.removedShotIds],
      confirmed: true,
      requiresConfirmation: false,
      warnings: plan.preview.warnings,
      token: plan.token
    }
  };
}

export function setTargetShotIds(project, targetShotIds, { now = nowIso() } = {}) {
  if (!Array.isArray(targetShotIds)) {
    return { ok: false, code: 'invalid-targets', message: 'targetShotIds 必须是数组。' };
  }
  const shotIds = new Set(project.shots.map((shot) => shot.id));
  const normalized = [];
  for (const id of targetShotIds) {
    if (typeof id !== 'string' || !shotIds.has(id)) {
      return { ok: false, code: 'invalid-targets', message: `目标镜头不存在：${String(id)}` };
    }
    if (!normalized.includes(id)) {
      normalized.push(id);
    }
  }
  if (normalized.length === 0) {
    return { ok: false, code: 'empty-targets', message: '至少保留一个目标镜头。' };
  }
  if (JSON.stringify(normalized) === JSON.stringify(project.rules.targetShotIds)) {
    return { ok: true, project, changed: false };
  }
  const next = clone(project);
  next.rules.targetShotIds = normalized;
  next.rules.revision += 1;
  next.updatedAt = now;
  return { ok: true, project: next, changed: true };
}

export function setScriptText(project, scriptText, { now = nowIso() } = {}) {
  if (typeof scriptText !== 'string') {
    return { ok: false, code: 'invalid-script', message: '剧本必须是字符串。' };
  }
  const next = clone(project);
  next.scriptText = scriptText;
  next.updatedAt = now;
  return { ok: true, project: next };
}

export function addAsset(
  project,
  { name, value = '', kind = 'image', note = '', now = nowIso(), id } = {}
) {
  if (typeof name !== 'string' || !name.trim()) {
    return { ok: false, code: 'invalid-asset', message: '参考资产必须有名称。' };
  }
  const next = clone(project);
  const asset = {
    id: id || createId('asset'),
    name: name.trim(),
    kind: typeof kind === 'string' && kind.trim() ? kind.trim() : 'image',
    value: typeof value === 'string' ? value.trim() : '',
    note: typeof note === 'string' ? note : '',
    createdAt: now
  };
  next.assets.push(asset);
  next.updatedAt = now;
  return { ok: true, project: next, asset };
}

export function removeAsset(project, assetId, { now = nowIso() } = {}) {
  const exists = project.assets.some((asset) => asset.id === assetId);
  if (!exists) {
    return { ok: false, code: 'asset-not-found', message: `未找到参考资产：${assetId}` };
  }
  const next = clone(project);
  next.assets = next.assets.filter((asset) => asset.id !== assetId);
  for (const shot of next.shots) {
    shot.referenceIds = shot.referenceIds.filter((id) => id !== assetId);
  }
  next.updatedAt = now;
  return { ok: true, project: next };
}

export function removeAttempt(project, attemptId, { now = nowIso() } = {}) {
  const attempt = project.attempts.find((item) => item.id === attemptId);
  if (!attempt) {
    return { ok: false, code: 'attempt-not-found', message: `未找到样例：${attemptId}` };
  }
  if (project.reviews.some((review) => review.attemptId === attemptId)) {
    return {
      ok: false,
      code: 'attempt-reviewed',
      message: '该样例已有盲评记录，不能删除。'
    };
  }
  const next = clone(project);
  next.attempts = next.attempts.filter((item) => item.id !== attemptId);
  next.updatedAt = now;
  return { ok: true, project: next };
}
