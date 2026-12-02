import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { serializeProject } from '../../shared/model.js';
import {
  buildScoreBundle,
  computeMetrics,
  registerAttempt,
  reviewsToJsonl,
  submitReview
} from '../../shared/review.js';
import { interpretInput, scoreData } from '../../scripts/score.mjs';
import { LATER, buildSampleProject } from '../fixtures.js';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');

function historicalProject() {
  let project = buildSampleProject();
  const shot = project.shots[0];
  project.rules.targetShotIds = [shot.id];
  project = registerAttempt(project, { shotId: shot.id, arm: 'A', now: LATER }).project;
  project = registerAttempt(project, { shotId: shot.id, arm: 'B', now: LATER }).project;
  project = registerAttempt(project, {
    shotId: shot.id,
    attemptMode: 'historical',
    candidateLabel: '历史候选 1',
    sample: { kind: 'file', value: '04.mp4' },
    source: '本地授权历史素材；无生成记录',
    provenance: { kind: 'historical', hasGenerationRecord: false },
    id: 'attempt-historical-01',
    now: LATER
  }).project;
  project = registerAttempt(project, {
    shotId: shot.id,
    attemptMode: 'historical',
    candidateLabel: '历史候选 2',
    sample: { kind: 'file', value: '4-1.mp4' },
    source: '本地授权历史素材；无生成记录',
    provenance: { kind: 'historical', hasGenerationRecord: false },
    id: 'attempt-historical-02',
    now: LATER
  }).project;
  project = submitReview(project, {
    attemptId: 'attempt-historical-01',
    blindId: '盲样-历史-01',
    items: shot.checks.map((check) => ({ checkId: check.id, pass: true })),
    now: LATER
  }).project;
  return project;
}

test('历史候选：项目 JSON / bundle / JSONL / CLI 结果一致，且不进入 A/B 合并分母', async () => {
  const project = historicalProject();
  const page = computeMetrics(project, { now: LATER });
  assert.equal(page.combined.attempts.total, 2);
  assert.equal(page.byArm.A.firstTake.total, 1);
  assert.equal(page.byArm.B.firstTake.total, 1);
  assert.equal(page.historical.candidates, 2);
  assert.equal(page.historical.reviewed, 1);
  assert.equal(page.historical.hits, 1);

  const inputs = [
    interpretInput(serializeProject(project), 'project.json'),
    interpretInput(JSON.stringify(buildScoreBundle(project, { now: LATER })), 'bundle.json'),
    interpretInput(reviewsToJsonl(project, { now: LATER }), 'reviews.jsonl')
  ];
  for (const input of inputs) {
    const metrics = scoreData(input);
    assert.equal(metrics.combined.attempts.total, 2, input.sourceKind);
    assert.equal(metrics.byArm.A.firstTake.total, 1, input.sourceKind);
    assert.equal(metrics.byArm.B.firstTake.total, 1, input.sourceKind);
    assert.deepEqual(metrics.historical, page.historical, input.sourceKind);
  }

  const dir = await mkdtemp(join(tmpdir(), 'frameforge-historical-cli-'));
  try {
    for (const [name, text] of [
      ['bundle.json', JSON.stringify(buildScoreBundle(project, { now: LATER }))],
      ['reviews.jsonl', reviewsToJsonl(project, { now: LATER })]
    ]) {
      const file = join(dir, name);
      await writeFile(file, text, 'utf8');
      const output = execFileSync(
        process.execPath,
        ['scripts/score.mjs', file, '--json'],
        { cwd: ROOT, encoding: 'utf8' }
      );
      const parsed = JSON.parse(output);
      assert.equal(parsed.metrics.combined.attempts.total, 2, name);
      assert.equal(parsed.metrics.historical.candidates, 2, name);
      assert.equal(parsed.metrics.historical.hits, 1, name);
      assert.match(parsed.metrics.historicalNote, /不计首抽/, name);
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
