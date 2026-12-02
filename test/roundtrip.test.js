import test from 'node:test';
import assert from 'node:assert/strict';

import {
  ProjectValidationError,
  normalizeProject,
  parseProjectJson,
  serializeProject
} from '../src/lib/model.js';
import { addAsset, updateShot } from '../src/lib/editing.js';
import { registerAttempt, submitReview } from '../src/lib/review.js';
import { LATER, buildSampleProject } from './fixtures.js';

function buildRichProject() {
  let project = buildSampleProject();
  const asset = addAsset(project, {
    name: '定妆照.png',
    value: 'assets/linxia.png',
    now: LATER
  });
  project = asset.project;
  const shot = project.shots[0];
  const saved = updateShot(
    project,
    shot.id,
    {
      fields: { subject: '林夏（定妆照版本）', notes: '门锁道具需与上一镜一致' },
      lockedFields: ['subject'],
      referenceIds: [asset.asset.id]
    },
    { expectedRevision: 1, now: LATER }
  );
  project = saved.project;

  const attemptB = registerAttempt(project, {
    shotId: shot.id,
    arm: 'B',
    sample: { kind: 'url', value: 'https://example.com/b-take1.mp4' },
    now: LATER
  });
  project = attemptB.project;
  const attemptA = registerAttempt(project, { shotId: shot.id, arm: 'A', now: LATER });
  project = attemptA.project;

  const shotChecks = project.shots[0].checks;
  const reviewB = submitReview(project, {
    attemptId: attemptB.attempt.id,
    blindId: '盲样-01-test',
    items: shotChecks.map((check) => ({ checkId: check.id, pass: true })),
    now: LATER
  });
  project = reviewB.project;
  const reviewA = submitReview(project, {
    attemptId: attemptA.attempt.id,
    blindId: '盲样-02-test',
    items: shotChecks.map((check) => ({ checkId: check.id, pass: false })),
    now: LATER
  });
  return reviewA.project;
}

test('项目 JSON 导入导出往返：完整数据不丢失', () => {
  const project = buildRichProject();
  const json = serializeProject(project);
  const imported = parseProjectJson(json);
  assert.deepEqual(imported, project);
  assert.equal(serializeProject(imported), json);

  const normalized = normalizeProject(project);
  assert.deepEqual(normalized, project);
});

test('导入校验：非法 JSON 与不支持的 schemaVersion 报中文错误', () => {
  assert.throws(() => parseProjectJson('{ 不是合法 json'), ProjectValidationError);
  const project = buildSampleProject();
  const broken = { ...project, schemaVersion: 999 };
  assert.throws(
    () => normalizeProject(broken),
    (error) => error instanceof ProjectValidationError && /schemaVersion/.test(error.message)
  );
});

test('导入校验：重复镜头 ID 与未知引用会被拒绝', () => {
  const project = buildSampleProject();
  const duplicated = structuredClone(project);
  duplicated.shots[1].id = duplicated.shots[0].id;
  assert.throws(() => normalizeProject(duplicated), /镜头 id 重复/);

  const badTarget = structuredClone(project);
  badTarget.rules.targetShotIds = ['shot-not-exist'];
  assert.throws(() => normalizeProject(badTarget), /不存在的镜头/);
});
