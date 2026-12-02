import test from 'node:test';
import assert from 'node:assert/strict';

import {
  ProjectValidationError,
  normalizeProject,
  parseProjectJson,
  serializeProject
} from '../../shared/model.js';
import { addAsset, updateShot } from '../../shared/editing.js';
import { registerAttempt, submitReview } from '../../shared/review.js';
import { LATER, buildSampleProject } from '../fixtures.js';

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

  const richShot = imported.shots[0];
  assert.equal(imported.assets.length, 1);
  assert.deepEqual(richShot.referenceIds, [imported.assets[0].id]);
  assert.equal(
    richShot.source.quote,
    imported.scriptText.slice(richShot.source.start, richShot.source.end)
  );
  assert.equal(imported.reviews.length, 2);
  for (const review of imported.reviews) {
    const attempt = imported.attempts.find((item) => item.id === review.attemptId);
    const shot = imported.shots.find((item) => item.id === attempt.shotId);
    assert.deepEqual(
      review.items.map((item) => item.checkId),
      shot.checks.map((check) => check.id)
    );
  }
});

function validationErrors(project) {
  try {
    normalizeProject(project);
  } catch (error) {
    assert.ok(error instanceof ProjectValidationError, error.message);
    return error.errors;
  }
  assert.fail('期望导入校验失败，但项目被接受');
}

function assertError(errors, path, messagePattern) {
  assert.ok(
    errors.some((item) => item.path === path && messagePattern.test(item.message)),
    `缺少错误 ${path} ${messagePattern}，实际：${JSON.stringify(errors)}`
  );
}

test('导入校验 M1：review 缺项 / 重复 check / overall 不一致 / quote 不一致 / 引用缺失', () => {
  const rich = buildRichProject();
  const [firstReview] = rich.reviews;
  const firstAttempt = rich.attempts.find((attempt) => attempt.id === firstReview.attemptId);
  const firstShot = rich.shots.find((shot) => shot.id === firstAttempt.shotId);

  const missingCheck = structuredClone(rich);
  missingCheck.reviews[0].items = missingCheck.reviews[0].items.slice(0, 1);
  assertError(
    validationErrors(missingCheck),
    'reviews[0].items',
    /缺少 check/
  );

  const duplicatedCheck = structuredClone(rich);
  duplicatedCheck.reviews[0].items.push({ ...duplicatedCheck.reviews[0].items[0] });
  assertError(
    validationErrors(duplicatedCheck),
    `reviews[0].items[${firstReview.items.length}].checkId`,
    /check 重复/
  );

  const extraCheck = structuredClone(rich);
  extraCheck.reviews[0].items.push({ checkId: 'check-not-in-shot', pass: true });
  assertError(
    validationErrors(extraCheck),
    `reviews[0].items[${firstShot.checks.length}].checkId`,
    /不在该 attempt 所属镜头的 checks 中/
  );

  const overallMismatch = structuredClone(rich);
  overallMismatch.reviews[0].items[0].pass = false;
  overallMismatch.reviews[0].overall = 'hit';
  assertError(
    validationErrors(overallMismatch),
    'reviews[0].overall',
    /与 items\.every\(pass\) 的推导值 miss 不一致/
  );

  const quoteMismatch = structuredClone(rich);
  quoteMismatch.shots[0].source.quote = '与偏移区间不一致的文本';
  assertError(
    validationErrors(quoteMismatch),
    'shots[0].source.quote',
    /必须与 scriptText\.slice\(start, end\) 完全一致/
  );

  const danglingReference = structuredClone(rich);
  danglingReference.shots[0].referenceIds = [rich.assets[0].id, 'asset-not-exist'];
  assertError(
    validationErrors(danglingReference),
    'shots[0].referenceIds[1]',
    /引用了不存在的资产：asset-not-exist/
  );
});

test('编辑保护：已有盲评的镜头不能修改 checks', () => {
  const project = buildRichProject();
  const shot = project.shots[0];
  const changed = shot.checks.map((check, index) =>
    index === 0 ? { ...check, label: `${check.label}（改）` } : check
  );
  const result = updateShot(
    project,
    shot.id,
    { checks: changed },
    { expectedRevision: shot.revision, now: LATER }
  );
  assert.equal(result.ok, false);
  assert.equal(result.code, 'checks-locked-by-review');
  assert.match(result.message, /已有盲评记录，不能修改 checks/);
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
