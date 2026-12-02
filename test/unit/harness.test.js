import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parseProjectJson } from '../../shared/model.js';
import { interpretInput, scoreData } from '../../scripts/score.mjs';

function readJson(relativePath) {
  return JSON.parse(readFileSync(relativePath, 'utf8'));
}

test('harness 样例项目可导入，冻结目标与镜头 checks 一致', () => {
  const project = parseProjectJson(readFileSync('harness/sample-project.json', 'utf8'));
  const freeze = readJson('harness/experiment.freeze.json');

  assert.equal(project.shots.length, 8);
  assert.deepEqual(project.rules.targetShotIds, freeze.targets.map((target) => target.shotId));
  assert.equal(freeze.targets.length, 3);

  for (const target of freeze.targets) {
    const shot = project.shots.find((item) => item.id === target.shotId);
    assert.ok(shot, `冻结目标不存在：${target.shotId}`);
    assert.deepEqual(
      shot.checks.map((check) => check.id),
      target.checks.map((check) => check.id)
    );
    assert.deepEqual(shot.source, target.source);
  }
});

test('冻结配置预算为 0，登记顺序覆盖每目标 A/B take 1', () => {
  const freeze = readJson('harness/experiment.freeze.json');

  assert.equal(freeze.budget.paidVideoCalls, 0);
  assert.equal(freeze.budget.paidApiSpendCny, 0);
  assert.equal(freeze.registrationOrder.length, freeze.targets.length * 2);
  for (const target of freeze.targets) {
    for (const arm of ['A', 'B']) {
      assert.ok(
        freeze.registrationOrder.some(
          (item) =>
            item.shotId === target.shotId && item.arm === arm && item.take === 1
        ),
        `缺少登记顺序：${target.shotId} ${arm} take 1`
      );
    }
  }
});

test('harness 评分示例与独立评分期望一致，模板 JSONL 可解析', () => {
  const bundle = readJson('harness/scoring-example.json');
  const metrics = scoreData({
    targetShotIds: bundle.project.targetShotIds,
    attempts: bundle.project.attempts,
    reviews: bundle.project.reviews
  });

  assert.equal(metrics.byArm.A.firstTake.hits, 1);
  assert.equal(metrics.byArm.A.firstTake.total, 2);
  assert.equal(metrics.byArm.A.firstTake.noAttempt, 1);
  assert.equal(metrics.byArm.B.firstTake.hits, 1);
  assert.equal(metrics.byArm.B.firstTake.unreviewed, 1);
  assert.equal(metrics.combined.attempts.hits, 3);
  assert.equal(metrics.combined.attempts.reviewed, 5);

  const templateText = readFileSync('harness/templates/review-export.template.jsonl', 'utf8');
  const templateLines = templateText
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  assert.equal(templateLines.length, 2);
  const [meta, template] = templateLines.map((line) => JSON.parse(line));
  assert.equal(meta.kind, 'frameforge-score-meta');
  assert.equal(meta.schemaVersion, 1);
  assert.deepEqual(meta.targetShotIds, ['shot-sample-01', 'shot-sample-02', 'shot-sample-06']);
  assert.ok(Array.isArray(meta.attempts) && meta.attempts.length > 0);
  assert.equal(template.kind, 'frameforge-review');
  assert.ok(meta.attempts.some((attempt) => attempt.id === template.attemptId));
  assert.ok(Array.isArray(template.items) && template.items.length > 0);

  const templateInput = interpretInput(templateText, 'review-export.template.jsonl');
  assert.equal(templateInput.sourceKind, 'JSONL（含 frameforge-score-meta，目标与 attempts 完整）');
  assert.deepEqual(templateInput.targetShotIds, meta.targetShotIds);
  assert.equal(templateInput.attempts.length, meta.attempts.length);
  assert.equal(templateInput.reviews.length, 1);
});
