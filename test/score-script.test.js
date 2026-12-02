import test from 'node:test';
import assert from 'node:assert/strict';

import { interpretInput, scoreData } from '../scripts/score.mjs';
import { serializeProject } from '../src/lib/model.js';
import {
  buildScoreBundle,
  computeMetrics,
  registerAttempt,
  reviewsToJsonl,
  submitReview
} from '../src/lib/review.js';
import {
  EXPECTED_SCORE,
  LATER,
  buildSampleProject,
  buildScoreFixture
} from './fixtures.js';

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
  assert.equal(metrics.byArm.A.firstTake.ratePct, 33.3);
  assert.equal(metrics.byArm.B.firstTake.ratePct, 33.3);
});

test('评分数据包 JSON 可被独立脚本复算', () => {
  const bundle = buildScoreBundle(buildScoreFixture(), { now: LATER });
  const input = interpretInput(JSON.stringify(bundle), '评分数据.json');
  assert.equal(input.sourceKind, '评分数据包');
  assertExpected(scoreData(input));
});

test('盲评 JSONL 可被独立脚本复算命中的尝试', () => {
  const jsonl = reviewsToJsonl(buildScoreFixture(), { now: LATER });
  const input = interpretInput(jsonl, '盲评.jsonl');
  assert.equal(input.sourceKind, 'JSONL（目标镜头按出现记录推断）');
  const metrics = scoreData(input);
  assert.equal(metrics.byArm.A.attempts.hits, 1);
  assert.equal(metrics.byArm.B.attempts.hits, 2);
  assert.equal(metrics.combined.attempts.hits, 3);
  assert.equal(metrics.targetShotIds.length, 3);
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
