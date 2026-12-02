/**
 * 镜头编辑、字段锁定、单镜重抽与整本重拆。
 * 所有写操作都是纯函数：返回新 project，不修改入参。
 */
import { clone, FIELD_KEYS, FIELD_DEFS, getShot } from './model.js';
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

function overlapLength(a, b) {
  return Math.max(0, Math.min(a.end, b.end) - Math.max(a.start, b.start));
}

function matchDrafts(existingShots, drafts) {
  const pairs = [];
  existingShots.forEach((shot, shotIndex) => {
    drafts.forEach((draft, draftIndex) => {
      const overlap = overlapLength(shot.source, draft.source);
      if (overlap > 0) {
        pairs.push({ shotIndex, draftIndex, overlap });
      }
    });
  });
  pairs.sort((a, b) => b.overlap - a.overlap);
  const matchedShots = new Set();
  const matchedDrafts = new Set();
  const matches = [];
  for (const pair of pairs) {
    if (matchedShots.has(pair.shotIndex) || matchedDrafts.has(pair.draftIndex)) {
      continue;
    }
    matchedShots.add(pair.shotIndex);
    matchedDrafts.add(pair.draftIndex);
    matches.push({ shotIndex: pair.shotIndex, draftIndex: pair.draftIndex, overlap: pair.overlap });
  }
  matches.sort((a, b) => a.draftIndex - b.draftIndex);
  return matches;
}

export function previewResplit(project, { now = nowIso() } = {}) {
  const { shots: drafts, warnings } = splitScript(project.scriptText, { now });
  const matches = matchDrafts(project.shots, drafts);
  const matchedShotIndexes = new Set(matches.map((match) => match.shotIndex));
  const matchedDraftIndexes = new Set(matches.map((match) => match.draftIndex));
  const matchByShot = new Map(matches.map((match) => [match.shotIndex, match]));

  const items = [];
  project.shots.forEach((shot, shotIndex) => {
    if (!matchedShotIndexes.has(shotIndex)) {
      items.push({
        kind: 'remove',
        existingId: shot.id,
        title: shot.title,
        revision: shot.revision,
        edited: hasUserChanges(shot)
      });
    }
  });
  drafts.forEach((draft, draftIndex) => {
    if (matchedDraftIndexes.has(draftIndex)) {
      const match = [...matchByShot.values()].find((item) => item.draftIndex === draftIndex);
      const existing = project.shots[match.shotIndex];
      items.push({
        kind: 'keep',
        existingId: existing.id,
        title: draft.title,
        previousTitle: existing.title,
        sourceChanged:
          existing.source.start !== draft.source.start ||
          existing.source.end !== draft.source.end ||
          existing.source.quote !== draft.source.quote,
        edited: hasUserChanges(existing)
      });
    } else {
      items.push({ kind: 'add', title: draft.title, quote: draft.source.quote });
    }
  });

  const removed = items.filter((item) => item.kind === 'remove');
  return {
    ok: true,
    preview: {
      counts: {
        total: drafts.length,
        keep: items.filter((item) => item.kind === 'keep').length,
        add: items.filter((item) => item.kind === 'add').length,
        remove: removed.length
      },
      requiresConfirmation: removed.length > 0,
      items,
      warnings
    }
  };
}

export function applyResplit(project, { now = nowIso(), confirmRemove = false } = {}) {
  const previewResult = previewResplit(project, { now });
  const { preview } = previewResult;
  if (preview.requiresConfirmation && !confirmRemove) {
    return {
      ok: false,
      code: 'needs-confirmation',
      message: `整本重拆将移除 ${preview.counts.remove} 个无法匹配的镜头。请先确认预览。`,
      preview
    };
  }

  const { shots: drafts } = splitScript(project.scriptText, { now });
  const matches = matchDrafts(project.shots, drafts);
  const draftToShot = new Map(matches.map((match) => [match.draftIndex, match.shotIndex]));
  const matchedShotIndexes = new Set(matches.map((match) => match.shotIndex));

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

  const removed = next.shots.filter((_, index) => !matchedShotIndexes.has(index)).length;
  next.shots = nextShots;

  const shotIds = new Set(next.shots.map((shot) => shot.id));
  const filteredTargets = next.rules.targetShotIds.filter((id) => shotIds.has(id));
  if (JSON.stringify(filteredTargets) !== JSON.stringify(next.rules.targetShotIds)) {
    next.rules.targetShotIds = filteredTargets;
    next.rules.revision += 1;
  }
  next.updatedAt = now;

  return {
    ok: true,
    project: next,
    report: {
      kept,
      added,
      removed,
      confirmed: true,
      requiresConfirmation: false,
      warnings: preview.warnings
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
