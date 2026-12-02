import test from 'node:test';
import assert from 'node:assert/strict';

import {
  applyResplit,
  previewResplit,
  rerollShot,
  setScriptText,
  updateShot
} from '../../shared/editing.js';
import { FIELD_KEYS } from '../../shared/model.js';
import { LATER, buildSampleProject } from '../fixtures.js';

test('编辑保存：revision+1、写入 history、旧版本字段保留', () => {
  const project = buildSampleProject();
  const shot = project.shots[0];
  const originalSubject = shot.fields.subject;
  const result = updateShot(
    project,
    shot.id,
    {
      fields: { subject: '自定义主体', durationSec: 8 },
      title: '新的镜头标题'
    },
    { expectedRevision: 1, now: LATER }
  );
  assert.equal(result.ok, true);
  assert.equal(result.shot.revision, 2);
  assert.equal(result.shot.fields.subject, '自定义主体');
  assert.equal(result.shot.fields.durationSec, 8);
  assert.equal(result.shot.title, '新的镜头标题');
  assert.equal(result.shot.history.length, 2);
  assert.equal(result.shot.history[0].fields.subject, originalSubject);
  assert.equal(result.shot.history[1].fields.subject, '自定义主体');
  assert.equal(result.project.updatedAt, LATER);
  assert.equal(project.shots[0].fields.subject, originalSubject, '不得修改入参');
});

test('expectedRevision 冲突：拒绝保存并返回差异', () => {
  const project = buildSampleProject();
  const shot = project.shots[0];
  const first = updateShot(
    project,
    shot.id,
    { fields: { subject: '第一次修改' } },
    { expectedRevision: 1, now: LATER }
  );
  const conflict = updateShot(
    first.project,
    shot.id,
    { fields: { subject: '第二次修改' } },
    { expectedRevision: 1, now: LATER }
  );
  assert.equal(conflict.ok, false);
  assert.equal(conflict.code, 'revision-conflict');
  assert.equal(conflict.conflict.actualRevision, 2);
  assert.equal(conflict.conflict.expectedRevision, 1);
  assert.equal(conflict.conflict.currentShot.fields.subject, '第一次修改');
  assert.ok(conflict.conflict.differences.some((item) => item.key === 'subject'));
});

test('缺少 expectedRevision 时拒绝保存', () => {
  const project = buildSampleProject();
  const result = updateShot(project, project.shots[0].id, { fields: { subject: 'x' } });
  assert.equal(result.ok, false);
  assert.equal(result.code, 'missing-expected-revision');
});

test('锁定字段：重抽保留锁定值，只动未锁定字段，且不影响其他镜头', () => {
  const project = buildSampleProject();
  const shot = project.shots[0];
  const otherShotBefore = JSON.stringify(project.shots[1]);
  const saved = updateShot(
    project,
    shot.id,
    {
      fields: { subject: '被锁定的主体', lighting: '手工布光' },
      lockedFields: ['subject']
    },
    { expectedRevision: 1, now: LATER }
  );
  assert.equal(saved.ok, true);

  const rerolled = rerollShot(saved.project, shot.id, {
    expectedRevision: 2,
    now: LATER,
    seed: 2
  });
  assert.equal(rerolled.ok, true);
  assert.equal(rerolled.shot.fields.subject, '被锁定的主体');
  assert.equal(rerolled.shot.revision, 3);
  assert.equal(rerolled.shot.lockedFields.includes('subject'), true);
  assert.ok(
    rerolled.changedFields.some((item) => item.key !== 'subject'),
    '至少应有一个未锁定字段发生变化'
  );
  assert.equal(JSON.stringify(rerolled.project.shots[1]), otherShotBefore, '其他镜头不得被修改');
});

test('全部字段锁定时重抽返回明确错误', () => {
  const project = buildSampleProject();
  const shot = project.shots[0];
  const saved = updateShot(
    project,
    shot.id,
    { lockedFields: FIELD_KEYS },
    { expectedRevision: 1, now: LATER }
  );
  const result = rerollShot(saved.project, shot.id, { expectedRevision: 2, now: LATER });
  assert.equal(result.ok, false);
  assert.equal(result.code, 'all-fields-locked');
});

test('整本重拆：预览给出保留/新增/移除，未确认时拒绝移除，确认后保留编辑内容', () => {
  const project = buildSampleProject();
  const editedShot = project.shots[1];
  const saved = updateShot(
    project,
    editedShot.id,
    { fields: { subject: '保留这个编辑' }, lockedFields: ['subject'] },
    { expectedRevision: 1, now: LATER }
  );
  assert.equal(saved.ok, true);

  const appendedScript = `${project.scriptText}\n\n第三场 清晨·车站\n\n远处传来第一班列车的刹车声。`;
  const withNewScene = setScriptText(saved.project, appendedScript, { now: LATER }).project;
  const appendPreview = previewResplit(withNewScene, { now: LATER });
  assert.equal(appendPreview.ok, true);
  assert.equal(appendPreview.preview.counts.add, 1);
  assert.equal(appendPreview.preview.counts.remove, 0);
  assert.equal(appendPreview.preview.requiresConfirmation, false);

  const applied = applyResplit(withNewScene, {
    now: LATER,
    expectedPreviewToken: appendPreview.token
  });
  assert.equal(applied.ok, true);
  assert.equal(applied.report.added, 1);
  assert.equal(applied.report.removed, 0);
  const preserved = applied.project.shots.find((item) => item.id === editedShot.id);
  assert.ok(preserved);
  assert.equal(preserved.fields.subject, '保留这个编辑');
  assert.deepEqual(preserved.lockedFields, ['subject']);

  const replaced = setScriptText(applied.project, '第一场 深夜\n\n完全不同的内容。', {
    now: LATER
  }).project;
  const replacedPreview = previewResplit(replaced, { now: LATER });
  const requiresConfirmation = applyResplit(replaced, {
    now: LATER,
    expectedPreviewToken: replacedPreview.token
  });
  assert.equal(requiresConfirmation.ok, false);
  assert.equal(requiresConfirmation.code, 'needs-confirmation');
  assert.ok(requiresConfirmation.preview.counts.remove > 0);

  const confirmed = applyResplit(replaced, {
    now: LATER,
    confirmRemove: true,
    expectedPreviewToken: replacedPreview.token
  });
  assert.equal(confirmed.ok, true);
  assert.equal(confirmed.project.shots.length, 1);
  assert.ok(confirmed.project.shots[0].source.quote.includes('完全不同的内容'));
});
