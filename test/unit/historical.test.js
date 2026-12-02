import test from 'node:test';
import assert from 'node:assert/strict';

import { normalizeProject } from '../../shared/model.js';
import {
  buildBlindQueue,
  buildScoreBundle,
  computeMetrics,
  registerAttempt,
  reviewedAttemptsForReveal,
  reviewsToJsonl,
  submitReview
} from '../../shared/review.js';
import { LATER, buildSampleProject } from '../fixtures.js';

function addHistorical(project, shot, { id, label, file, provenance } = {}) {
  return registerAttempt(project, {
    shotId: shot.id,
    attemptMode: 'historical',
    candidateLabel: label,
    sample: { kind: 'file', value: file },
    source: '本地授权历史素材；无生成记录',
    provenance: provenance || {
      kind: 'historical',
      hasGenerationRecord: false,
      note: '用户提供的本地授权素材'
    },
    id,
    now: LATER
  });
}

test('旧 A/B 项目兼容：缺省 attemptMode / provenance 规范化为 ab + unknown', () => {
  const base = buildSampleProject();
  const shot = base.shots[0];
  const raw = {
    ...base,
    attempts: [
      {
        id: 'legacy-ab',
        shotId: shot.id,
        arm: 'A',
        take: 1,
        source: '旧输入',
        sample: { kind: 'none' },
        createdAt: LATER
      }
    ]
  };
  const project = normalizeProject(raw);
  assert.equal(project.attempts[0].attemptMode, 'ab');
  assert.deepEqual(project.attempts[0].provenance, {
    kind: 'unknown',
    hasGenerationRecord: false
  });
  assert.equal(project.attempts[0].arm, 'A');
  assert.equal(project.attempts[0].take, 1);
});

test('历史候选登记：无 arm/take、标签必填，可与 AB 同镜共存', () => {
  const base = buildSampleProject();
  const shot = base.shots[0];
  const missingLabel = registerAttempt(base, {
    shotId: shot.id,
    attemptMode: 'historical',
    sample: { kind: 'none' },
    now: LATER
  });
  assert.equal(missingLabel.ok, false);
  assert.equal(missingLabel.code, 'invalid-candidate-label');

  const withArm = addHistorical(base, shot, { label: '历史候选 1', file: '04.mp4' });
  assert.equal(withArm.ok, true);
  assert.equal(withArm.attempt.arm, null);
  assert.equal(withArm.attempt.take, null);
  assert.equal(withArm.attempt.attemptMode, 'historical');
  assert.equal(withArm.attempt.candidateLabel, '历史候选 1');
  assert.equal(withArm.attempt.provenance.hasGenerationRecord, false);

  const second = addHistorical(withArm.project, shot, {
    label: '历史候选 2',
    file: '4-1.mp4'
  });
  assert.equal(second.ok, true);
  assert.equal(second.attempt.arm, null);
  assert.equal(second.project.attempts.length, 2);

  const ab = registerAttempt(second.project, {
    shotId: shot.id,
    arm: 'A',
    now: LATER
  });
  assert.equal(ab.ok, true);
  assert.equal(ab.attempt.attemptMode, 'ab');
  const normalized = normalizeProject(ab.project);
  assert.equal(normalized.attempts.length, 3);
  assert.equal(normalized.attempts.filter((item) => item.attemptMode === 'historical').length, 2);
});

test('历史候选：盲评队列不泄露标签/组别/provenance/文件名，揭晓后才可见', () => {
  const base = buildSampleProject();
  const shot = base.shots[0];
  const historical = addHistorical(base, shot, {
    id: 'attempt-historical-01',
    label: '历史候选 1',
    file: '04.mp4'
  });
  const queue = buildBlindQueue(historical.project, { seed: 1 });
  assert.equal(queue.length, 1);
  const text = JSON.stringify(queue);
  assert.equal(text.includes('历史候选 1'), false);
  assert.equal(text.includes('04.mp4'), false);
  assert.equal(text.includes('"arm"'), false);
  assert.equal(text.includes('"take"'), false);
  assert.equal(text.includes('candidateLabel'), false);
  assert.equal(text.includes('provenance'), false);

  const reviewed = submitReview(historical.project, {
    attemptId: historical.attempt.id,
    blindId: queue[0].blindId,
    items: shot.checks.map((check) => ({ checkId: check.id, pass: true })),
    now: LATER
  });
  assert.equal(reviewed.ok, true);
  const reveal = reviewedAttemptsForReveal(reviewed.project);
  assert.equal(reveal.length, 1);
  assert.equal(reveal[0].attempt.candidateLabel, '历史候选 1');
  assert.equal(reveal[0].attempt.provenance.hasGenerationRecord, false);
});

test('历史候选不计 A/B 首抽与合并指标，只进入 historical 桶', () => {
  let project = buildSampleProject();
  const shot = project.shots[0];
  project.rules.targetShotIds = [shot.id];

  const abA = registerAttempt(project, { shotId: shot.id, arm: 'A', now: LATER });
  project = abA.project;
  const abB = registerAttempt(project, { shotId: shot.id, arm: 'B', now: LATER });
  project = abB.project;
  const hist1 = addHistorical(project, shot, {
    id: 'attempt-historical-01',
    label: '历史候选 1',
    file: '04.mp4'
  });
  project = hist1.project;
  const hist2 = addHistorical(project, shot, {
    id: 'attempt-historical-02',
    label: '历史候选 2',
    file: '4-1.mp4'
  });
  project = hist2.project;
  project = submitReview(project, {
    attemptId: hist1.attempt.id,
    blindId: '盲样-历史-01',
    items: shot.checks.map((check) => ({ checkId: check.id, pass: true })),
    now: LATER
  }).project;

  const metrics = computeMetrics(project, { now: LATER });
  assert.equal(metrics.byArm.A.attempts.total, 1);
  assert.equal(metrics.byArm.B.attempts.total, 1);
  assert.equal(metrics.byArm.A.firstTake.total, 1);
  assert.equal(metrics.byArm.B.firstTake.total, 1);
  assert.equal(metrics.combined.attempts.total, 2, '历史候选不得进入 A/B 合并分母');
  assert.deepEqual(metrics.historical, {
    candidates: 2,
    reviewed: 1,
    hits: 1,
    misses: 0,
    unreviewed: 1
  });
  assert.match(metrics.historicalNote, /不计首抽/);

  const bundle = buildScoreBundle(project, { now: LATER });
  const bundleHistorical = bundle.project.attempts.filter(
    (attempt) => attempt.attemptMode === 'historical'
  );
  assert.equal(bundleHistorical.length, 2);
  assert.equal(bundleHistorical[0].candidateLabel, '历史候选 1');
  assert.equal(bundleHistorical[0].provenance.hasGenerationRecord, false);

  const lines = reviewsToJsonl(project, { now: LATER }).split('\n').filter(Boolean);
  const meta = JSON.parse(lines[0]);
  const review = JSON.parse(lines[1]);
  const metaHistorical = meta.attempts.find((attempt) => attempt.id === hist1.attempt.id);
  assert.equal(metaHistorical.attemptMode, 'historical');
  assert.equal(metaHistorical.candidateLabel, '历史候选 1');
  assert.equal(metaHistorical.provenance.hasGenerationRecord, false);
  assert.equal(review.attemptMode, 'historical');
  assert.equal(review.candidateLabel, '历史候选 1');
  assert.equal(review.arm, null);
  assert.equal(review.take, null);
});
