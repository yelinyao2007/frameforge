import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { parseProjectJson } from '../../shared/model.js';
import {
  buildBlindQueue,
  buildScoreBundle,
  computeMetrics,
  registerAttempt,
  reviewsToJsonl,
  submitReview
} from '../../shared/review.js';
import { LATER } from '../fixtures.js';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const FIXTURE_PATH = join(ROOT, 'test/fixtures/review-flow.json');

function assertMetricsMatch(actual, expected, label) {
  assert.deepEqual(actual.targetShotIds, expected.targets.ids, `${label} targetShotIds`);
  assert.equal(actual.targets.total, expected.targets.total, `${label} targets.total`);
  for (const arm of ['A', 'B']) {
    for (const key of ['total', 'attempted', 'reviewed', 'hits', 'misses', 'unreviewed', 'noAttempt']) {
      assert.equal(
        actual.byArm[arm].firstTake[key],
        expected.byArm[arm].firstTake[key],
        `${label} ${arm}.firstTake.${key}`
      );
    }
    for (const key of ['total', 'reviewed', 'hits', 'misses', 'unreviewed']) {
      assert.equal(
        actual.byArm[arm].attempts[key],
        expected.byArm[arm].attempts[key],
        `${label} ${arm}.attempts.${key}`
      );
    }
    assert.equal(
      actual.byArm[arm].shots.withAnyHit,
      expected.byArm[arm].shots.withAnyHit,
      `${label} ${arm}.shots.withAnyHit`
    );
  }
  for (const key of ['total', 'reviewed', 'hits', 'misses', 'unreviewed']) {
    assert.equal(
      actual.combined.attempts[key],
      expected.combined.attempts[key],
      `${label} combined.attempts.${key}`
    );
  }
  assert.equal(
    actual.combined.shotsWithAnyHit,
    expected.combined.shotsWithAnyHit,
    `${label} combined.shotsWithAnyHit`
  );
}

test('公开夹具：登记 → 盲评 → 导出 → 独立 score.mjs 复算', async () => {
  const fixture = JSON.parse(await readFile(FIXTURE_PATH, 'utf8'));
  let project = parseProjectJson(JSON.stringify(fixture.project));
  assert.equal(project.rules.targetShotIds.length, 3);
  assert.equal(project.attempts.length, 0);

  for (const registration of fixture.registrations) {
    const result = registerAttempt(project, {
      shotId: registration.shotId,
      arm: registration.arm,
      sample: registration.sample,
      id: registration.id,
      now: LATER
    });
    assert.equal(result.ok, true, registration.id);
    assert.equal(result.attempt.take, registration.expectedTake, `${registration.id} take`);
    project = result.project;
  }
  assert.equal(project.attempts.length, fixture.registrations.length);

  const duplicate = registerAttempt(project, {
    shotId: fixture.registrations[0].shotId,
    arm: 'A',
    take: 1,
    now: LATER
  });
  assert.equal(duplicate.ok, false);
  assert.equal(duplicate.code, 'duplicate-take');

  const queue = buildBlindQueue(project, { seed: 42 });
  assert.equal(queue.length, project.attempts.length);
  const queueText = JSON.stringify(queue);
  assert.equal(queueText.includes('"arm"'), false, '盲评队列不得泄露组别');
  assert.equal(queueText.includes('"take"'), false, '盲评队列不得泄露 take');
  assert.equal(queueText.includes('"sample"'), false, '盲评队列不得泄露样片引用');
  assert.equal(queueText.includes('example.invalid'), false, '盲评队列不得泄露 URL');
  assert.equal(
    queueText.includes('fixture-a-s2-t1.placeholder.mp4'),
    false,
    '盲评队列不得泄露文件名'
  );

  for (const reviewPlan of fixture.reviews) {
    const attempt = project.attempts.find((item) => item.id === reviewPlan.attemptId);
    const shot = project.shots.find((item) => item.id === attempt.shotId);
    const items = shot.checks.map((check, index) => ({
      checkId: check.id,
      pass: reviewPlan.passes[index]
    }));
    const result = submitReview(project, {
      attemptId: reviewPlan.attemptId,
      blindId: reviewPlan.blindId,
      items,
      now: LATER
    });
    assert.equal(result.ok, true, reviewPlan.attemptId);
    assert.equal(result.review.items.length, shot.checks.length);
    const expectedOverall = reviewPlan.passes.every(Boolean) ? 'hit' : 'miss';
    assert.equal(result.review.overall, expectedOverall);
    project = result.project;
  }
  assert.equal(project.reviews.length, fixture.reviews.length);

  const pageMetrics = computeMetrics(project, { now: LATER });
  assert.equal(pageMetrics.targets.total, 3);
  assert.equal(pageMetrics.byArm.A.firstTake.total, 2);
  assert.equal(pageMetrics.byArm.A.firstTake.hits, 1);
  assert.equal(pageMetrics.byArm.A.firstTake.reviewed, 1);
  assert.equal(pageMetrics.byArm.A.firstTake.unreviewed, 1);
  assert.equal(pageMetrics.byArm.A.firstTake.noAttempt, 1);
  assert.equal(pageMetrics.byArm.B.firstTake.total, 2);
  assert.equal(pageMetrics.byArm.B.firstTake.hits, 0);
  assert.equal(pageMetrics.byArm.B.firstTake.reviewed, 1);
  assert.equal(pageMetrics.byArm.B.firstTake.unreviewed, 1);
  assert.equal(pageMetrics.byArm.B.firstTake.noAttempt, 1);
  assert.equal(pageMetrics.byArm.B.attempts.total, 3);
  assert.equal(pageMetrics.byArm.B.attempts.hits, 1, 'take 2 命中不得改写 take 1 首抽');

  const noAttemptShotId = pageMetrics.targets.ids[2];
  for (const arm of ['A', 'B']) {
    const result = pageMetrics.byArm[arm].firstTake.results.find(
      (item) => item.shotId === noAttemptShotId
    );
    assert.equal(result.attemptId, null);
    assert.equal(result.reviewed, false);
    assert.equal(result.hit, false);
  }

  const bundle = buildScoreBundle(project, { now: LATER });
  assert.equal(bundle.kind, 'frameforge-score-bundle');
  assert.deepEqual(bundle.project.targetShotIds, pageMetrics.targets.ids);
  assert.equal(bundle.project.attempts.length, 5);
  assert.equal(bundle.project.reviews.length, 3);

  const jsonl = reviewsToJsonl(project, { now: LATER });
  const lines = jsonl.split('\n').filter(Boolean);
  assert.equal(lines.length, 4);
  const meta = JSON.parse(lines[0]);
  assert.equal(meta.kind, 'frameforge-score-meta');
  assert.deepEqual(meta.targetShotIds, pageMetrics.targets.ids);
  assert.equal(meta.attempts.length, 5);

  const dir = await mkdtemp(join(tmpdir(), 'frameforge-review-flow-'));
  try {
    const exports = [
      { name: 'bundle.json', text: JSON.stringify(bundle), sourceKind: '评分数据包' },
      {
        name: 'reviews.jsonl',
        text: jsonl,
        sourceKind: 'JSONL（含 frameforge-score-meta，目标与 attempts 完整）'
      }
    ];
    for (const entry of exports) {
      const file = join(dir, entry.name);
      await writeFile(file, entry.text, 'utf8');
      const output = execFileSync(
        process.execPath,
        ['scripts/score.mjs', file, '--json'],
        { cwd: ROOT, encoding: 'utf8' }
      );
      const parsed = JSON.parse(output);
      assert.equal(parsed.sourceKind, entry.sourceKind);
      assertMetricsMatch(parsed.metrics, pageMetrics, entry.name);
      assert.equal(parsed.metrics.byArm.A.firstTake.noAttempt, 1);
      assert.equal(parsed.metrics.byArm.B.firstTake.noAttempt, 1);
      assert.equal(parsed.metrics.combined.attempts.hits, 2);
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
