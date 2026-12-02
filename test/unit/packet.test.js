import test from 'node:test';
import assert from 'node:assert/strict';

import { clone } from '../../shared/model.js';
import { addAsset, updateShot } from '../../shared/editing.js';
import {
  compilePacket,
  formatPacketParameters,
  packetFileName,
  packetToJson
} from '../../shared/packet.js';
import { NOW, buildSampleProject } from '../fixtures.js';

test('packet 完整性：画面 prompt、参数、checks、rulesRevision 与警告', () => {
  const project = buildSampleProject();
  const shot = project.shots[0];
  const packet = compilePacket(project, shot);

  assert.equal(packet.shotId, shot.id);
  assert.equal(packet.shotRevision, 1);
  assert.equal(packet.rulesRevision, project.rules.revision);
  assert.equal(packet.profileId, 'manual-text');
  assert.ok(packet.prompt.includes('主体：'));
  assert.ok(packet.prompt.includes('动作：'));
  assert.ok(packet.prompt.includes('场景：'));
  assert.ok(!packet.prompt.includes('（未填写）'));
  assert.ok(!packet.prompt.includes('时长'));
  assert.ok(!packet.prompt.includes('画幅'));
  assert.ok(!packet.prompt.includes(shot.fields.aspectRatio));
  assert.ok(!packet.prompt.includes(`${shot.fields.durationSec} 秒`));
  assert.equal(packet.negativePrompt, shot.fields.negative);
  assert.deepEqual(packet.referenceIds, []);
  assert.deepEqual(packet.parameters, {
    durationSec: shot.fields.durationSec,
    aspectRatio: shot.fields.aspectRatio,
    profileVersion: 1
  });
  assert.equal(
    formatPacketParameters(packet),
    `${shot.fields.durationSec}s · ${shot.fields.aspectRatio} · manual-text v1`
  );
  assert.deepEqual(packet.checks, shot.checks);
  assert.deepEqual(packet.warnings, []);

  const json = packetToJson(packet);
  assert.deepEqual(JSON.parse(json), packet);
  assert.match(packetFileName(packet), /^packet-.+-r1-.+\.json$/);
});

test('空的可选槽位被省略，不输出占位符', () => {
  const project = buildSampleProject();
  const withoutNotes = clone(project);
  withoutNotes.shots[0].fields.notes = '';
  const packet = compilePacket(withoutNotes, withoutNotes.shots[0].id);
  assert.ok(!packet.prompt.includes('补充：'));
  assert.ok(!packet.prompt.includes('（未填写）'));
});

test('packet 只纳入本镜关联且真实存在的参考资产', () => {
  let project = buildSampleProject();
  const assetResult = addAsset(project, { name: '角色定妆照.png', value: 'assets/linxia.png', now: NOW });
  project = assetResult.project;
  const shot = project.shots[0];
  const otherShot = project.shots[1];
  const saved = updateShot(
    project,
    shot.id,
    { referenceIds: [assetResult.asset.id, 'asset-missing'] },
    { expectedRevision: 1, now: NOW }
  );
  assert.equal(saved.ok, true);
  assert.deepEqual(saved.shot.referenceIds, [assetResult.asset.id]);
  assert.ok(saved.warnings.some((warning) => warning.includes('asset-missing')));

  const packet = compilePacket(saved.project, saved.shot);
  assert.deepEqual(packet.referenceIds, [assetResult.asset.id]);
  const otherPacket = compilePacket(saved.project, otherShot.id);
  assert.deepEqual(otherPacket.referenceIds, [], '未关联的资产不得进入其他镜头');
});

test('空画面槽位被省略；必填为空与偏移不一致时仍产生 warnings', () => {
  const project = buildSampleProject();
  const broken = clone(project);
  Object.assign(broken.shots[0].fields, {
    subject: '',
    action: '',
    scene: '',
    framing: '',
    camera: '',
    lighting: '',
    style: '',
    notes: '',
    negative: ''
  });
  broken.scriptText = '偏移已失效';
  const packet = compilePacket(broken, broken.shots[0].id);
  for (const label of ['主体', '动作', '场景', '景别', '运镜', '光线', '风格']) {
    assert.ok(
      packet.warnings.some((warning) => warning.includes(`缺少必填字段「${label}」`)),
      `应提示缺少必填字段：${label}`
    );
  }
  assert.ok(packet.warnings.some((warning) => warning.includes('source.quote')));
  assert.ok(
    packet.warnings.some(
      (warning) =>
        warning.includes('目标模型支持负向提示') &&
        warning.includes('Runway Gen-4') &&
        warning.includes('可忽略')
    )
  );
  assert.equal(packet.prompt, '单个连续镜头，一镜到底，无剪辑、无转场。');
  assert.ok(!packet.prompt.includes('（未填写）'));
  assert.ok(!packet.prompt.includes('主体：'));
  assert.ok(!packet.prompt.includes('时长'));
  assert.ok(!packet.prompt.includes('画幅'));
});

test('rulesRevision 随目标镜头调整而变化，并进入 packet', () => {
  const project = buildSampleProject();
  const next = clone(project);
  next.rules.revision = 9;
  const packet = compilePacket(next, next.shots[0].id);
  assert.equal(packet.rulesRevision, 9);
});
