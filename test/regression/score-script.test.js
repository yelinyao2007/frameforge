import test from 'node:test';
import assert from 'node:assert/strict';

import { interpretInput, scoreData } from '../../scripts/score.mjs';
import { ProjectValidationError, serializeProject } from '../../shared/model.js';
import {
  buildScoreBundle,
  computeMetrics,
  registerAttempt,
  reviewsToJsonl,
  submitReview
} from '../../shared/review.js';
import {
  EXPECTED_SCORE,
  LATER,
  buildSampleProject,
  buildScoreFixture
} from '../fixtures.js';

function assertExpected(metrics) {
  assert.equal(metrics.byArm.A.firstTake.hits, EXPECTED_SCORE.a.firstTake.hits);
  assert.equal(metrics.byArm.A.firstTake.total, EXPECTED_SCORE.a.firstTake.total);
  assert.equal(metrics.byArm.A.attempts.hits, EXPECTED_SCORE.a.attempts.hits);
  assert.equal(metrics.byArm.A.shots.withAnyHit, EXPECTED_SCORE.a.shots.withAnyHit);
  assert.equal(metrics.byArm.B.firstTake.hits, EXPECTED_SCORE.b.firstTake.hits);
  assert.equal(metrics.byArm.B.firstTake.total, EXPECTED_SCORE.b.firstTake.total);
  assert.equal(metrics.byArm.B.attempts.hits, EXPECTED_SCORE.b.attempts.hits);
  assert.equal(metrics.byArm.B.shots.withAnyHit, EXPECTED_SCORE.b.shots.withAnyHit);
  assert.equal(metrics.combined.attempts.hits, EXPECTED_SCORE.combined.attempts.hits);
  assert.equal(metrics.combined.shotsWithAnyHit, EXPECTED_SCORE.combined.shotsWithAnyHit);
}

test('独立评分函数与手工期望一致', () => {
  const metrics = scoreData(buildScoreFixture());
  assertExpected(metrics);
  assert.equal(metrics.byArm.A.firstTake.ratePct, 50);
  assert.equal(metrics.byArm.B.firstTake.ratePct, 33.3);
  assert.equal(metrics.targets.total, 3);
});

test('首抽分母为 0 时 rate 为 null，目标仍计入 noAttempt', () => {
  const metrics = scoreData({ targetShotIds: ['shot-x'], attempts: [], reviews: [] });
  assert.equal(metrics.targets.total, 1);
  for (const arm of ['A', 'B']) {
    assert.equal(metrics.byArm[arm].firstTake.total, 0);
    assert.equal(metrics.byArm[arm].firstTake.noAttempt, 1);
    assert.equal(metrics.byArm[arm].firstTake.rate, null);
    assert.equal(metrics.byArm[arm].firstTake.ratePct, null);
  }
  assert.equal(metrics.combined.attempts.total, 0);
  assert.equal(metrics.combined.shotsWithAnyHit, 0);
});

test('评分数据包 JSON 可被独立脚本复算', () => {
  const bundle = buildScoreBundle(buildScoreFixture(), { now: LATER });
  const input = interpretInput(JSON.stringify(bundle), '评分数据.json');
  assert.equal(input.sourceKind, '评分数据包');
  assertExpected(scoreData(input));
});

test('盲评 JSONL（含 meta）可被独立脚本复算完整 target / attempts 分母', () => {
  const jsonl = reviewsToJsonl(buildScoreFixture(), { now: LATER });
  const input = interpretInput(jsonl, '盲评.jsonl');
  assert.equal(input.sourceKind, 'JSONL（含 frameforge-score-meta，目标与 attempts 完整）');
  const metrics = scoreData(input);
  assertExpected(metrics);
  assert.equal(metrics.targetShotIds.length, 3);
  assert.equal(metrics.byArm.A.firstTake.noAttempt, 1);
  assert.equal(metrics.byArm.B.firstTake.unreviewed, 1);
  assert.equal(metrics.byArm.A.attempts.hits, 1);
  assert.equal(metrics.byArm.B.attempts.hits, 2);
  assert.equal(metrics.combined.attempts.hits, 3);
});

test('旧格式 JSONL 仍可解析，但明确标注为推断口径', () => {
  const jsonl = reviewsToJsonl(buildScoreFixture(), { now: LATER });
  const lines = jsonl.split('\n').filter(Boolean);
  const oldInput = interpretInput(lines.slice(1).join('\n'), '旧盲评.jsonl');
  assert.equal(
    oldInput.sourceKind,
    'JSONL（旧格式：目标与 attempts 按评审记录推断，不等同页面完整分母）'
  );
  assert.match(oldInput.sourceKind, /不等同页面完整分母/);
  const metrics = scoreData(oldInput);
  assert.equal(metrics.targetShotIds.length, 3);
  assert.equal(metrics.byArm.A.attempts.hits, 1);
  assert.equal(metrics.byArm.B.attempts.hits, 2);
});

test('项目 JSON 经独立脚本复算与页面评分一致', () => {
  let project = buildSampleProject();
  const shot = project.shots[0];
  const b = registerAttempt(project, { shotId: shot.id, arm: 'B', now: LATER });
  project = b.project;
  const a = registerAttempt(project, { shotId: shot.id, arm: 'A', now: LATER });
  project = a.project;
  const checks = project.shots[0].checks;
  project = submitReview(project, {
    attemptId: b.attempt.id,
    blindId: '盲样-01-a',
    items: checks.map((check, index) => ({ checkId: check.id, pass: index !== 0 })),
    now: LATER
  }).project;
  project = submitReview(project, {
    attemptId: a.attempt.id,
    blindId: '盲样-02-b',
    items: checks.map((check) => ({ checkId: check.id, pass: true })),
    now: LATER
  }).project;

  const pageMetrics = computeMetrics(project, { now: LATER });
  const input = interpretInput(serializeProject(project), '项目.json');
  const cliMetrics = scoreData(input);
  assert.equal(cliMetrics.targetShotIds.length, pageMetrics.targets.total);
  for (const arm of ['A', 'B']) {
    assert.equal(cliMetrics.byArm[arm].firstTake.hits, pageMetrics.byArm[arm].firstTake.hits);
    assert.equal(cliMetrics.byArm[arm].attempts.hits, pageMetrics.byArm[arm].attempts.hits);
    assert.equal(cliMetrics.byArm[arm].shots.withAnyHit, pageMetrics.byArm[arm].shots.withAnyHit);
  }
  assert.equal(cliMetrics.combined.attempts.hits, pageMetrics.combined.attempts.hits);
  assert.equal(cliMetrics.combined.shotsWithAnyHit, pageMetrics.combined.shotsWithAnyHit);
});

test('JSONL 校验：meta 引用、review attempt 与坏行均清晰报错', () => {
  const jsonl = reviewsToJsonl(buildScoreFixture(), { now: LATER });
  const lines = jsonl.split('\n').filter(Boolean);

  const badTargetLines = [...lines];
  const badTargetMeta = JSON.parse(badTargetLines[0]);
  badTargetMeta.targetShotIds.push('shot-not-exist');
  badTargetLines[0] = JSON.stringify(badTargetMeta);
  assert.throws(
    () => interpretInput(badTargetLines.join('\n'), 'bad-target.jsonl'),
    (error) =>
      error instanceof ProjectValidationError &&
      error.errors.some(
        (item) => item.path.endsWith('.targetShotIds') && /不存在的镜头/.test(item.message)
      )
  );

  const badAttemptLines = [...lines];
  const badReview = JSON.parse(badAttemptLines[1]);
  badReview.attemptId = 'attempt-not-exist';
  badAttemptLines[1] = JSON.stringify(badReview);
  assert.throws(
    () => interpretInput(badAttemptLines.join('\n'), 'bad-attempt.jsonl'),
    (error) =>
      error instanceof ProjectValidationError &&
      error.errors.some(
        (item) => item.path.endsWith('.attemptId') && /不存在的样例/.test(item.message)
      )
  );

  assert.throws(
    () => interpretInput(`${lines[0]}\n{不是合法 JSON`, 'bad-line.jsonl'),
    (error) =>
      error instanceof ProjectValidationError &&
      error.errors.some((item) => item.path === 'JSONL 第 2 行')
  );
});

test('四种输入口径一致：含无 attempt 目标与未盲评 attempt', () => {
  let project = buildSampleProject();
  project.rules.targetShotIds = project.shots.slice(0, 3).map((shot) => shot.id);
  project.updatedAt = LATER;
  const shot = project.shots[0];
  const b = registerAttempt(project, { shotId: shot.id, arm: 'B', sample: { kind: 'url', value: 'https://example.com/b.mp4' }, now: LATER });
  project = b.project;
  const a = registerAttempt(project, { shotId: shot.id, arm: 'A', now: LATER });
  project = a.project;
  project = submitReview(project, {
    attemptId: b.attempt.id,
    blindId: '盲样-01-a',
    items: shot.checks.map((check) => ({ checkId: check.id, pass: true })),
    now: LATER
  }).project;

  const pageMetrics = computeMetrics(project, { now: LATER });
  assert.equal(pageMetrics.targets.total, 3);
  assert.equal(pageMetrics.byArm.A.firstTake.hits, 0);
  assert.equal(pageMetrics.byArm.A.firstTake.total, 1);
  assert.equal(pageMetrics.byArm.A.firstTake.noAttempt, 2);
  assert.equal(pageMetrics.byArm.A.firstTake.unreviewed, 1);
  assert.equal(pageMetrics.byArm.B.firstTake.hits, 1);
  assert.equal(pageMetrics.byArm.B.firstTake.total, 1);
  assert.equal(pageMetrics.byArm.B.firstTake.noAttempt, 2);
  assert.equal(pageMetrics.byArm.B.firstTake.unreviewed, 0);

  const inputs = [
    interpretInput(JSON.stringify(buildScoreBundle(project, { now: LATER })), 'bundle.json'),
    interpretInput(serializeProject(project), 'project.json'),
    interpretInput(reviewsToJsonl(project, { now: LATER }), 'reviews.jsonl')
  ];
  for (const input of inputs) {
    const cliMetrics = scoreData(input);
    assert.deepEqual(cliMetrics.targetShotIds, pageMetrics.targets.ids, input.sourceKind);
    assert.equal(cliMetrics.targets.total, pageMetrics.targets.total, input.sourceKind);
    for (const arm of ['A', 'B']) {
      const expected = pageMetrics.byArm[arm];
      const actual = cliMetrics.byArm[arm];
      for (const key of ['hits', 'total', 'noAttempt', 'unreviewed', 'reviewed']) {
        assert.equal(actual.firstTake[key], expected.firstTake[key], `${input.sourceKind} ${arm}.firstTake.${key}`);
      }
      for (const key of ['hits', 'total', 'reviewed', 'unreviewed']) {
        assert.equal(actual.attempts[key], expected.attempts[key], `${input.sourceKind} ${arm}.attempts.${key}`);
      }
    }
  }
});
