import test from 'node:test';
import assert from 'node:assert/strict';

import { createProject, normalizeProject } from '../../shared/model.js';
import { registerAttempt, submitReview } from '../../shared/review.js';
import { nowIso } from '../../shared/ids.js';
import { SEGMENT4_CHECK, createSegment4Shot } from '../../scripts/seed-real-case.mjs';

const NOW = '2026-12-03T00:00:00.000Z';

function buildHistoricalProject() {
  const scriptText = '叶公好龙。叶公抬头看雕龙。';
  const shot = createSegment4Shot({
    segmentText: scriptText,
    heading: '段4｜叶公抬头看雕龙',
    sceneLabel: '叶公抬头看雕龙',
    now: NOW
  });
  let project = createProject({
    id: 'project-demo-review-test',
    name: '单问题历史候选测试',
    scriptText,
    now: NOW
  });
  project.shots = [shot];
  project.rules.targetShotIds = [shot.id];
  const registered = registerAttempt(project, {
    id: 'attempt-demo-review-test',
    shotId: shot.id,
    attemptMode: 'historical',
    candidateLabel: '历史候选 1/1',
    source: 'test:history',
    sample: { kind: 'none' },
    provenance: {
      kind: 'historical',
      hasGenerationRecord: false,
      note: '测试用历史候选。'
    },
    now: NOW
  });
  assert.equal(registered.ok, true, registered.message);
  project = registered.project;
  return { project, shot };
}

test('真实 seed 的段 4 镜头只保留一个精确问题', () => {
  const { shot } = buildHistoricalProject();
  assert.equal(shot.checks.length, 1);
  assert.deepEqual(shot.checks[0], SEGMENT4_CHECK);
  assert.equal(shot.checks[0].label, '叶公抬头看雕龙，这一镜是近景吗？');
  assert.equal(shot.title, '段4｜叶公抬头看雕龙');
  assert.equal(shot.fields.durationSec, 9);
});

test('单问题历史候选：符合映射 pass=true，不符合映射 pass=false', () => {
  for (const [pass, expectedOverall, expectedLabel] of [
    [true, 'hit', '符合'],
    [false, 'miss', '不符合']
  ]) {
    const { project, shot } = buildHistoricalProject();
    const result = submitReview(project, {
      attemptId: 'attempt-demo-review-test',
      blindId: '盲样-测试',
      items: [{ checkId: shot.checks[0].id, pass }],
      now: NOW
    });
    assert.equal(result.ok, true, result.message);
    assert.equal(result.review.overall, expectedOverall);
    assert.equal(result.review.items.length, 1);
    assert.equal(result.review.items[0].pass, pass);
    const normalized = normalizeProject(result.project, { now: NOW });
    assert.equal(normalized.reviews.length, 1);
    assert.equal(
      normalized.reviews[0].items[0].pass,
      pass,
      `已记录：${expectedLabel} 必须能重新加载`
    );
  }
});
