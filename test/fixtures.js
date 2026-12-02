import { createProject } from '../src/lib/model.js';
import { splitScript } from '../src/lib/split.js';

export const NOW = '2026-12-01T00:00:00.000Z';
export const LATER = '2026-12-02T08:30:00.000Z';

export const SAMPLE_SCRIPT = `第一场 清晨·旧公寓客厅

林夏把钥匙插进锁孔，停了半秒才推开门。屋里没有开灯，窗帘缝里漏进一线灰白的天光。

林夏：我回来了。

没有人回答。她把背包放在沙发上，伸手擦掉餐桌上的灰。

第二场 夜晚·天台

城市灯光在脚下铺开。林夏抱着纸箱走上天台，风把她的短发吹乱。

她看见栏杆边站着一个人，脚步突然停住。

那人慢慢转过身来。

林夏：是你？

纸箱从她手里滑落，在地上弹了一下。`;

export function buildSampleProject({ name = '单元测试项目' } = {}) {
  const project = createProject({
    id: 'project-test',
    name,
    scriptText: SAMPLE_SCRIPT,
    now: NOW
  });
  const { shots } = splitScript(SAMPLE_SCRIPT, { now: NOW });
  project.shots = shots;
  return project;
}

const SCORE_CHECKS = [
  { id: 'c1', label: '主体一致' },
  { id: 'c2', label: '动作一致' }
];

function review(attemptId, blindId, firstPass, secondPass) {
  const items = [
    { checkId: 'c1', pass: firstPass },
    { checkId: 'c2', pass: secondPass }
  ];
  return {
    attemptId,
    blindId,
    items,
    overall: items.every((item) => item.pass) ? 'hit' : 'miss',
    reviewedAt: LATER
  };
}

/**
 * 手工评分样例（首抽分母 = 该组别实际登记 take 1 的目标镜头）：
 * - A 组：shot-1 首抽 miss；shot-3 首抽 hit；shot-2 未登记。首抽 1/2，noAttempt=1。
 * - B 组：shot-1 首抽 hit；shot-2 首抽 miss、take2 hit；shot-3 首抽未盲评。首抽 1/3。
 * - 全部尝试命中：A=1，B=2；至少一次命中的镜头：A=1，B=2。
 */
export function buildScoreFixture() {
  const shots = [1, 2, 3].map((index) => ({
    id: `shot-${index}`,
    title: `测试镜头 ${index}`,
    checks: SCORE_CHECKS.map((check) => ({ ...check }))
  }));
  const attempts = [
    { id: 'a-shot1-t1', shotId: 'shot-1', arm: 'A', take: 1, sample: { kind: 'none' }, createdAt: NOW },
    { id: 'b-shot1-t1', shotId: 'shot-1', arm: 'B', take: 1, sample: { kind: 'url', value: 'https://example.com/1.mp4' }, createdAt: NOW },
    { id: 'b-shot2-t1', shotId: 'shot-2', arm: 'B', take: 1, sample: { kind: 'none' }, createdAt: NOW },
    { id: 'b-shot2-t2', shotId: 'shot-2', arm: 'B', take: 2, sample: { kind: 'none' }, createdAt: NOW },
    { id: 'a-shot3-t1', shotId: 'shot-3', arm: 'A', take: 1, sample: { kind: 'file', value: 'a3.mp4' }, createdAt: NOW },
    { id: 'b-shot3-t1', shotId: 'shot-3', arm: 'B', take: 1, sample: { kind: 'none' }, createdAt: NOW }
  ];
  const reviews = [
    review('a-shot1-t1', '盲样-01-a', true, false),
    review('b-shot1-t1', '盲样-02-b', true, true),
    review('b-shot2-t1', '盲样-03-c', false, true),
    review('b-shot2-t2', '盲样-04-d', true, true),
    review('a-shot3-t1', '盲样-05-e', true, true)
  ];
  return {
    schemaVersion: 1,
    id: 'project-score-fixture',
    name: '手工评分样例',
    scriptText: '',
    rules: {
      revision: 3,
      profileId: 'manual-text',
      targetShotIds: ['shot-1', 'shot-2', 'shot-3']
    },
    shots,
    assets: [],
    attempts,
    reviews,
    createdAt: NOW,
    updatedAt: LATER
  };
}

export const EXPECTED_SCORE = {
  a: {
    firstTake: { total: 2, attempted: 2, reviewed: 2, hits: 1, misses: 1, unreviewed: 0, noAttempt: 1 },
    attempts: { total: 2, reviewed: 2, hits: 1, misses: 1, unreviewed: 0 },
    shots: { withAttempts: 2, withAnyHit: 1 }
  },
  b: {
    firstTake: { total: 3, attempted: 3, reviewed: 2, hits: 1, misses: 1, unreviewed: 1, noAttempt: 0 },
    attempts: { total: 4, reviewed: 3, hits: 2, misses: 1, unreviewed: 1 },
    shots: { withAttempts: 3, withAnyHit: 2 }
  },
  combined: {
    attempts: { total: 6, reviewed: 5, hits: 3, misses: 2, unreviewed: 1 },
    shotsWithAnyHit: 3
  }
};
