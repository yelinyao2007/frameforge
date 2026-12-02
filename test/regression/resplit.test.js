import test from 'node:test';
import assert from 'node:assert/strict';

import {
  createProject,
  getShot,
  normalizeProject,
  validateProject
} from '../../shared/model.js';
import { splitScript } from '../../shared/split.js';
import {
  addAsset,
  applyResplit,
  previewResplit,
  setScriptText,
  setTargetShotIds,
  updateShot
} from '../../shared/editing.js';
import { registerAttempt, submitReview } from '../../shared/review.js';
import { LATER, NOW } from '../fixtures.js';

const SCRIPT_TWO_SCENES = `第一场 清晨·房间

林夏推开门，看见桌上的钥匙。

第二场 夜晚·天台

林夏抱着纸箱走上天台，风很大。`;

const SCRIPT_SECOND_ONLY = `第二场 夜晚·天台

林夏抱着纸箱走上天台，风很大。`;

const SCRIPT_REPEATED = `第一场 重复

同一句话在风里回响。

第二场 重复

同一句话在风里回响。`;

function buildResplitProject(scriptText = SCRIPT_TWO_SCENES) {
  const project = createProject({
    id: 'project-resplit-test',
    name: '重拆测试项目',
    scriptText,
    now: NOW
  });
  const { shots } = splitScript(scriptText, { now: NOW });
  return {
    ...project,
    shots,
    rules: { ...project.rules, targetShotIds: shots.map((shot) => shot.id) }
  };
}

function registerSamples(project) {
  let next = project;
  for (const shot of next.shots) {
    const attemptResult = registerAttempt(next, {
      shotId: shot.id,
      arm: 'B',
      sample: { kind: 'none' },
      now: NOW
    });
    assert.equal(attemptResult.ok, true);
    next = attemptResult.project;
    const reviewResult = submitReview(next, {
      attemptId: attemptResult.attempt.id,
      blindId: `盲样-${shot.id}`,
      items: shot.checks.map((check) => ({ checkId: check.id, pass: true })),
      now: NOW
    });
    assert.equal(reviewResult.ok, true);
    next = reviewResult.project;
  }
  return next;
}

test('B1：移走首场后按原文保留第二场 ID/字段/锁定/历史/引用，并清理依赖', () => {
  let project = registerSamples(buildResplitProject());
  const second = project.shots[1];
  const first = project.shots[0];
  const firstAttempt = project.attempts.find((attempt) => attempt.shotId === first.id);
  const secondAttempt = project.attempts.find((attempt) => attempt.shotId === second.id);
  const secondReview = project.reviews.find((review) => review.attemptId === secondAttempt.id);
  assert.ok(firstAttempt && secondAttempt && secondReview);

  const assetResult = addAsset(project, {
    name: '第二场参考帧',
    value: 'assets/second.png',
    now: LATER
  });
  assert.equal(assetResult.ok, true);
  project = assetResult.project;
  const saved = updateShot(
    project,
    second.id,
    {
      fields: { subject: '第二场专属主体' },
      lockedFields: ['subject'],
      referenceIds: [assetResult.asset.id]
    },
    { expectedRevision: 1, now: LATER }
  );
  assert.equal(saved.ok, true);
  project = saved.project;
  const before = getShot(project, second.id);

  const moved = setScriptText(project, SCRIPT_SECOND_ONLY, { now: LATER }).project;
  const previewResult = previewResplit(moved, { now: LATER });
  const preview = previewResult.preview;
  assert.equal(preview.counts.keep, 1);
  assert.equal(preview.counts.remove, 1);
  assert.equal(preview.counts.removedAttempts, 1);
  assert.equal(preview.counts.removedReviews, 1);
  assert.equal(previewResult.token, preview.token);
  const keepItem = preview.items.find((item) => item.kind === 'keep');
  assert.equal(keepItem.existingId, second.id);
  assert.equal(keepItem.matchType, 'exact');
  const removeItem = preview.items.find((item) => item.kind === 'remove');
  assert.equal(removeItem.existingId, first.id);
  assert.equal(removeItem.attemptCount, 1);
  assert.equal(removeItem.reviewCount, 1);

  const applied = applyResplit(moved, {
    now: LATER,
    confirmRemove: true,
    expectedPreviewToken: preview.token
  });
  assert.equal(applied.ok, true);
  assert.equal(validateProject(applied.project).ok, true);
  assert.deepEqual(normalizeProject(applied.project), applied.project, '应用结果应已规范化');
  assert.deepEqual(
    {
      kept: applied.report.kept,
      added: applied.report.added,
      removed: applied.report.removed,
      removedAttempts: applied.report.removedAttempts,
      removedReviews: applied.report.removedReviews
    },
    {
      kept: preview.counts.keep,
      added: preview.counts.add,
      removed: preview.counts.remove,
      removedAttempts: preview.counts.removedAttempts,
      removedReviews: preview.counts.removedReviews
    },
    '预览与应用的保留/新增/移除计数必须一致'
  );

  assert.equal(applied.project.shots.length, 1);
  const kept = getShot(applied.project, second.id);
  assert.ok(kept, '第二场必须保留原镜头 ID');
  assert.equal(kept.title, before.title);
  assert.deepEqual(kept.fields, before.fields);
  assert.deepEqual(kept.lockedFields, ['subject']);
  assert.deepEqual(kept.referenceIds, [assetResult.asset.id]);
  assert.equal(kept.history.length, before.history.length + 1);
  assert.match(kept.history.at(-1).reason, /整本重拆/);
  assert.equal(kept.revision, before.revision + 1);
  assert.equal(kept.source.quote, second.source.quote);
  assert.equal(kept.source.start, SCRIPT_SECOND_ONLY.indexOf(second.source.quote));

  assert.equal(applied.project.attempts.length, 1);
  assert.equal(applied.project.attempts[0].id, secondAttempt.id);
  assert.equal(applied.project.attempts[0].shotId, second.id);
  assert.equal(applied.project.reviews.length, 1);
  assert.equal(applied.project.reviews[0].attemptId, secondAttempt.id);
  assert.deepEqual(applied.project.rules.targetShotIds, [second.id]);
  assert.equal(applied.project.rules.revision, project.rules.revision + 1);
});

test('B1：区间重叠但文本不同不得匹配，移除镜头的 attempt/review 一并删除', () => {
  let project = registerSamples(buildResplitProject());
  const oldIds = project.shots.map((shot) => shot.id);
  const nextScript = `第一场 荒原

狂风卷起黄沙，覆盖整片荒原。`;
  const moved = setScriptText(project, nextScript, { now: LATER }).project;
  const previewResult = previewResplit(moved, { now: LATER });
  assert.equal(previewResult.preview.counts.total, 1);
  assert.equal(previewResult.preview.counts.keep, 0, '文本不同时不能仅凭区间重叠保留');
  assert.equal(previewResult.preview.counts.add, 1);
  assert.equal(previewResult.preview.counts.remove, 2);
  assert.equal(previewResult.preview.counts.removedAttempts, 2);
  assert.equal(previewResult.preview.counts.removedReviews, 2);

  const applied = applyResplit(moved, {
    now: LATER,
    confirmRemove: true,
    expectedPreviewToken: previewResult.token
  });
  assert.equal(applied.ok, true);
  assert.equal(applied.project.shots.length, 1);
  assert.equal(oldIds.includes(applied.project.shots[0].id), false);
  assert.match(applied.project.shots[0].source.quote, /狂风卷起黄沙/);
  assert.equal(applied.project.attempts.length, 0);
  assert.equal(applied.project.reviews.length, 0);
  assert.equal(validateProject(applied.project).ok, true);
});

test('B1：重复原文按区间距离/出现顺序一对一消歧，并清理被移除的一份', () => {
  let project = registerSamples(buildResplitProject(SCRIPT_REPEATED));
  assert.equal(project.shots.length, 2);
  assert.equal(project.shots[0].source.quote, project.shots[1].source.quote);

  const first = project.shots[0];
  const second = project.shots[1];
  const firstEdit = updateShot(
    project,
    first.id,
    { fields: { subject: '第一份保留内容' }, lockedFields: ['subject'] },
    { expectedRevision: 1, now: LATER }
  );
  assert.equal(firstEdit.ok, true);
  project = firstEdit.project;
  const secondEdit = updateShot(
    project,
    second.id,
    { fields: { subject: '第二份应删除' }, lockedFields: ['subject'] },
    { expectedRevision: 1, now: LATER }
  );
  assert.equal(secondEdit.ok, true);
  project = secondEdit.project;

  const moved = setScriptText(
    project,
    `第一场 重复

同一句话在风里回响。`,
    { now: LATER }
  ).project;
  const previewResult = previewResplit(moved, { now: LATER });
  const keptItem = previewResult.preview.items.find((item) => item.kind === 'keep');
  const removedItem = previewResult.preview.items.find((item) => item.kind === 'remove');
  assert.equal(keptItem.existingId, first.id);
  assert.equal(removedItem.existingId, second.id);
  assert.equal(previewResult.preview.counts.removedAttempts, 1);
  assert.equal(previewResult.preview.counts.removedReviews, 1);

  const applied = applyResplit(moved, {
    now: LATER,
    confirmRemove: true,
    expectedPreviewToken: previewResult.token
  });
  assert.equal(applied.ok, true);
  assert.equal(applied.project.shots.length, 1);
  assert.equal(applied.project.shots[0].id, first.id);
  assert.equal(applied.project.shots[0].fields.subject, '第一份保留内容');
  assert.deepEqual(applied.project.shots[0].lockedFields, ['subject']);
  assert.equal(
    applied.project.attempts.some((attempt) => attempt.shotId === second.id),
    false
  );
  assert.equal(validateProject(applied.project).ok, true);
});

test('B2：预览 token 稳定；缺失/过期 token 拒绝写入并返回刷新预览', () => {
  const project = buildResplitProject();
  const firstPreview = previewResplit(project, { now: LATER });
  const secondPreview = previewResplit(project, { now: LATER });
  assert.match(firstPreview.token, /^resplit-v1-[0-9a-f]{16}$/);
  assert.equal(firstPreview.token, secondPreview.token);
  assert.equal(firstPreview.preview.token, firstPreview.token);

  const missing = applyResplit(project, { now: LATER, confirmRemove: true });
  assert.equal(missing.ok, false);
  assert.equal(missing.code, 'missing-preview-token');
  assert.equal(missing.project, undefined);
  assert.ok(missing.preview?.token);

  const valid = applyResplit(project, {
    now: LATER,
    expectedPreviewToken: firstPreview.token
  });
  assert.equal(valid.ok, true);
  assert.equal(valid.report.token, firstPreview.token);

  const edited = updateShot(
    project,
    project.shots[0].id,
    { fields: { subject: '预览后修改' } },
    { expectedRevision: 1, now: LATER }
  ).project;
  const beforeStale = structuredClone(edited);
  const stale = applyResplit(edited, {
    now: LATER,
    confirmRemove: true,
    expectedPreviewToken: firstPreview.token
  });
  assert.equal(stale.ok, false);
  assert.equal(stale.code, 'stale-preview');
  assert.equal(stale.project, undefined);
  assert.notEqual(stale.preview.token, firstPreview.token);
  assert.deepEqual(edited, beforeStale, '过期 token 不得写入项目');
});

test('B2：剧本、rules 或镜头 revision 变化都会更换 token 并改变结果', () => {
  const project = buildResplitProject();
  const baseline = previewResplit(project, { now: LATER });

  const appended = setScriptText(
    project,
    `${project.scriptText}\n\n第三场 清晨·车站\n\n远处传来第一班列车的刹车声。`,
    { now: LATER }
  ).project;
  const appendedPreview = previewResplit(appended, { now: LATER });
  assert.notEqual(appendedPreview.token, baseline.token);
  assert.equal(appendedPreview.preview.counts.add, baseline.preview.counts.add + 1);

  const targeted = setTargetShotIds(project, [project.shots[0].id], { now: LATER }).project;
  assert.equal(targeted.rules.revision, project.rules.revision + 1);
  const targetedPreview = previewResplit(targeted, { now: LATER });
  assert.notEqual(targetedPreview.token, baseline.token);

  const edited = updateShot(
    project,
    project.shots[0].id,
    { fields: { lighting: '只留一盏台灯' } },
    { expectedRevision: 1, now: LATER }
  ).project;
  const editedPreview = previewResplit(edited, { now: LATER });
  assert.notEqual(editedPreview.token, baseline.token);
  assert.equal(editedPreview.preview.counts.keep, baseline.preview.counts.keep);

  const staleAfterScript = applyResplit(appended, {
    now: LATER,
    confirmRemove: true,
    expectedPreviewToken: baseline.token
  });
  assert.equal(staleAfterScript.ok, false);
  assert.equal(staleAfterScript.code, 'stale-preview');
  assert.equal(staleAfterScript.preview.counts.total, appendedPreview.preview.counts.total);
});
