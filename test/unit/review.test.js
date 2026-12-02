import test from 'node:test';
import assert from 'node:assert/strict';

import {
  buildBlindQueue,
  buildScoreBundle,
  computeMetrics,
  registerAttempt,
  reviewsToJsonl,
  seededShuffle,
  submitReview
} from '../../shared/review.js';
import { EXPECTED_SCORE, LATER, buildSampleProject, buildScoreFixture } from '../fixtures.js';

test('登记 B 组样例：自动生成 packet 快照与 prompt 输入', () => {
  const project = buildSampleProject();
  const shot = project.shots[0];
  const result = registerAttempt(project, {
    shotId: shot.id,
    arm: 'B',
    sample: { kind: 'url', value: 'https://example.com/take1.mp4' },
    now: LATER
  });
  assert.equal(result.ok, true);
  assert.equal(result.attempt.take, 1);
  assert.ok(result.attempt.source.includes('主体：'));
  assert.ok(result.attempt.packetSnapshot);
  assert.equal(result.attempt.packetSnapshot.shotId, shot.id);
  assert.equal(result.project.attempts.length, 1);
  assert.equal(project.attempts.length, 0, '不得修改入参');
});

test('同镜同组 take 编号递增且拒绝重复', () => {
  const project = buildSampleProject();
  const shot = project.shots[0];
  const first = registerAttempt(project, { shotId: shot.id, arm: 'A', now: LATER });
  const second = registerAttempt(first.project, { shotId: shot.id, arm: 'A', now: LATER });
  assert.equal(second.ok, true);
  assert.equal(second.attempt.take, 2);
  const duplicate = registerAttempt(second.project, {
    shotId: shot.id,
    arm: 'A',
    take: 1,
    now: LATER
  });
  assert.equal(duplicate.ok, false);
  assert.equal(duplicate.code, 'duplicate-take');
});

test('盲评队列：打乱、隐藏组别、可复现', () => {
  const project = buildSampleProject();
  let current = project;
  for (const shot of project.shots.slice(0, 4)) {
    current = registerAttempt(current, { shotId: shot.id, arm: 'B', now: LATER }).project;
    current = registerAttempt(current, { shotId: shot.id, arm: 'A', now: LATER }).project;
  }
  const first = buildBlindQueue(current, { seed: 42 });
  const second = buildBlindQueue(current, { seed: 42 });
  assert.deepEqual(first, second);
  assert.equal(first.length, 8);
  for (const item of first) {
    assert.equal(Object.hasOwn(item, 'arm'), false, '盲评队列不得包含组别');
    assert.equal(Object.hasOwn(item, 'take'), false, '盲评队列不得包含 take');
    assert.equal(Object.hasOwn(item, 'sample'), false, '盲评队列不得包含样片值');
    assert.equal(Object.hasOwn(item, 'packetSnapshot'), false);
    assert.ok(item.blindId.startsWith('盲样-'));
    assert.equal(item.sampleKind, 'none');
    assert.ok(item.checks.length > 0);
  }
  const shuffled = seededShuffle([1, 2, 3, 4, 5], 7);
  assert.deepEqual(shuffled, seededShuffle([1, 2, 3, 4, 5], 7));
  assert.notDeepEqual(shuffled, [1, 2, 3, 4, 5]);
});

test('盲评队列：只暴露样片类型，不泄露 URL / 本地文件名 / take / 组别', () => {
  const queue = buildBlindQueue({ ...buildScoreFixture(), reviews: [] }, { seed: 1 });
  const text = JSON.stringify(queue);
  assert.equal(text.includes('https://example.com/1.mp4'), false);
  assert.equal(text.includes('a3.mp4'), false);
  assert.equal(text.includes('"take"'), false);
  assert.equal(text.includes('"arm"'), false);
  const urlItem = queue.find((item) => item.attemptId === 'b-shot1-t1');
  const fileItem = queue.find((item) => item.attemptId === 'a-shot3-t1');
  assert.equal(urlItem.sampleKind, 'url');
  assert.equal(fileItem.sampleKind, 'file');
});

test('盲评提交：逐项 check 决定命中，重复提交被拒绝', () => {
  const project = buildSampleProject();
  const shot = project.shots[0];
  const attempt = registerAttempt(project, { shotId: shot.id, arm: 'B', now: LATER }).project
    .attempts[0];
  const queue = buildBlindQueue(
    { ...project, attempts: [attempt] },
    { seed: 1 }
  );
  assert.equal(queue.length, 1);

  const incomplete = submitReview(
    { ...project, attempts: [attempt] },
    {
      attemptId: attempt.id,
      blindId: queue[0].blindId,
      items: [{ checkId: shot.checks[0].id, pass: true }],
      now: LATER
    }
  );
  assert.equal(incomplete.ok, false);
  assert.equal(incomplete.code, 'incomplete-items');

  const items = shot.checks.map((check) => ({ checkId: check.id, pass: true }));
  const result = submitReview(
    { ...project, attempts: [attempt] },
    { attemptId: attempt.id, blindId: queue[0].blindId, items, now: LATER }
  );
  assert.equal(result.ok, true);
  assert.equal(result.review.overall, 'hit');
  assert.equal(result.project.reviews.length, 1);

  const duplicate = submitReview(result.project, {
    attemptId: attempt.id,
    blindId: queue[0].blindId,
    items,
    now: LATER
  });
  assert.equal(duplicate.ok, false);
  assert.equal(duplicate.code, 'already-reviewed');
});

test('评分公式与手工样例一致（A/B 与合并）', () => {
  const metrics = computeMetrics(buildScoreFixture(), { now: LATER });
  assert.equal(metrics.targets.total, 3);

  for (const arm of ['A', 'B']) {
    const expected = EXPECTED_SCORE[arm.toLowerCase()];
    const actual = metrics.byArm[arm];
    for (const key of ['total', 'attempted', 'reviewed', 'hits', 'misses', 'unreviewed', 'noAttempt']) {
      assert.equal(actual.firstTake[key], expected.firstTake[key], `${arm}.firstTake.${key}`);
    }
    assert.equal(actual.attempts.total, expected.attempts.total);
    assert.equal(actual.attempts.reviewed, expected.attempts.reviewed);
    assert.equal(actual.attempts.hits, expected.attempts.hits);
    assert.equal(actual.shots.withAttempts, expected.shots.withAttempts);
    assert.equal(actual.shots.withAnyHit, expected.shots.withAnyHit);
  }
  assert.equal(metrics.byArm.A.firstTake.rate, 1 / 2);
  assert.equal(metrics.byArm.B.firstTake.rate, 1 / 3);
  assert.equal(metrics.byArm.A.firstTake.noAttempt, 1);
  assert.equal(metrics.byArm.B.firstTake.noAttempt, 0);
  assert.equal(metrics.combined.attempts.hits, EXPECTED_SCORE.combined.attempts.hits);
  assert.equal(metrics.combined.attempts.total, EXPECTED_SCORE.combined.attempts.total);
  assert.equal(metrics.combined.shotsWithAnyHit, EXPECTED_SCORE.combined.shotsWithAnyHit);
  assert.match(metrics.note, /小样本/);
});

test('导出：评分 bundle 目标清单完整，JSONL 每行可解析且含揭晓组别', () => {
  const project = buildScoreFixture();
  const bundle = buildScoreBundle(project, { now: LATER });
  assert.equal(bundle.kind, 'frameforge-score-bundle');
  assert.deepEqual(bundle.project.targetShotIds, ['shot-1', 'shot-2', 'shot-3']);
  assert.equal(bundle.project.attempts.length, 6);
  assert.equal(bundle.project.reviews.length, 5);

  const jsonl = reviewsToJsonl(project, { now: LATER });
  const lines = jsonl.split('\n').filter(Boolean);
  assert.equal(lines.length, 6);
  const [meta, ...reviewRecords] = lines.map((line) => JSON.parse(line));
  assert.equal(meta.kind, 'frameforge-score-meta');
  assert.equal(meta.schemaVersion, 1);
  assert.equal(meta.projectId, project.id);
  assert.equal(meta.projectName, project.name);
  assert.equal(meta.rulesRevision, 3);
  assert.deepEqual(meta.targetShotIds, ['shot-1', 'shot-2', 'shot-3']);
  assert.deepEqual(
    meta.attempts.map(({ id, shotId, arm, take }) => ({ id, shotId, arm, take })),
    project.attempts.map(({ id, shotId, arm, take }) => ({ id, shotId, arm, take }))
  );
  assert.equal(meta.exportedAt, LATER);
  assert.ok(reviewRecords.every((record) => record.kind === 'frameforge-review'));
  assert.ok(reviewRecords.some((record) => record.arm === 'B' && record.take === 2));
  assert.ok(reviewRecords.every((record) => record.items.length === 2));
});
