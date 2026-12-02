import test from 'node:test';
import assert from 'node:assert/strict';

import { normalizeProject } from '../../shared/model.js';
import { buildBlindQueue, registerAttempt, submitReview } from '../../shared/review.js';
import { LATER, buildSampleProject } from '../fixtures.js';

test('盲评保存：镜头 checks 变更后，按 attempt 的冻结快照提交仍可规范化保存', () => {
  const base = buildSampleProject();
  const shot = base.shots[0];
  const frozenChecks = shot.checks.map((check) => ({ ...check }));
  const registered = registerAttempt(base, {
    shotId: shot.id,
    arm: 'B',
    sample: { kind: 'file', value: 'candidate.mp4' },
    now: LATER
  });
  assert.equal(registered.ok, true);
  const attempt = registered.attempt;
  assert.deepEqual(attempt.packetSnapshot.checks, frozenChecks);

  // 登记之后，镜头验收标准被编辑；冻结快照保持不变。
  const edited = {
    ...registered.project,
    shots: registered.project.shots.map((item) =>
      item.id === shot.id
        ? {
            ...item,
            checks: [{ id: 'new-check', label: '新验收标准' }]
          }
        : item
    )
  };

  const queue = buildBlindQueue(edited, { seed: 1 });
  assert.equal(queue.length, 1);
  const reviewed = submitReview(edited, {
    attemptId: attempt.id,
    blindId: queue[0].blindId,
    items: frozenChecks.map((check) => ({ checkId: check.id, pass: true })),
    now: LATER
  });
  assert.equal(reviewed.ok, true, reviewed.message);

  // 页面保存会走 normalizeProject；修复前这里会把已提交的盲评判为数据不合法。
  const saved = normalizeProject(JSON.parse(JSON.stringify(reviewed.project)));
  assert.equal(saved.reviews.length, 1);
  assert.equal(saved.reviews[0].attemptId, attempt.id);
  assert.equal(saved.reviews[0].overall, 'hit');
});

test('盲评保存：没有 packetSnapshot 的旧 attempt 仍按当前镜头 checks 校验', () => {
  const project = buildSampleProject();
  const shot = project.shots[0];
  const legacy = {
    ...project,
    attempts: [
      {
        id: 'legacy-attempt',
        shotId: shot.id,
        arm: 'A',
        take: 1,
        source: '旧数据',
        sample: { kind: 'none' },
        createdAt: LATER
      }
    ],
    reviews: []
  };
  const reviewed = submitReview(legacy, {
    attemptId: 'legacy-attempt',
    blindId: '盲样-旧数据',
    items: shot.checks.map((check) => ({ checkId: check.id, pass: true })),
    now: LATER
  });
  assert.equal(reviewed.ok, true);
  const saved = normalizeProject(reviewed.project);
  assert.equal(saved.reviews.length, 1);
});
