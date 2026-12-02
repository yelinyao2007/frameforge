import test from 'node:test';
import assert from 'node:assert/strict';

import { clone } from '../src/lib/model.js';
import { addAsset, updateShot } from '../src/lib/editing.js';
import { compilePacket, packetFileName, packetToJson } from '../src/lib/packet.js';
import { NOW, buildSampleProject } from './fixtures.js';

test('packet 完整性：字段、参数、checks、rulesRevision 与警告', () => {
  const project = buildSampleProject();
  const shot = project.shots[0];
  const packet = compilePacket(project, shot);

  assert.equal(packet.shotId, shot.id);
  assert.equal(packet.shotRevision, 1);
  assert.equal(packet.rulesRevision, project.rules.revision);
  assert.equal(packet.profileId, 'manual-text');
  assert.ok(packet.prompt.includes('主体：'));
  assert.ok(packet.prompt.includes('动作：'));
  assert.ok(packet.prompt.includes('画幅 16:9'));
  assert.equal(packet.negativePrompt, shot.fields.negative);
  assert.deepEqual(packet.referenceIds, []);
  assert.equal(packet.parameters.durationSec, shot.fields.durationSec);
  assert.equal(packet.parameters.aspectRatio, shot.fields.aspectRatio);
  assert.deepEqual(packet.checks, shot.checks);
  assert.deepEqual(packet.warnings, []);

  const json = packetToJson(packet);
  assert.deepEqual(JSON.parse(json), packet);
  assert.match(packetFileName(packet), /^packet-.+-r1-.+\.json$/);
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

test('缺失必填字段与偏移不一致时给出 warnings，但仍可编译', () => {
  const project = buildSampleProject();
  const broken = clone(project);
  broken.shots[0].fields.subject = '';
  broken.shots[0].fields.action = '';
  broken.scriptText = '偏移已失效';
  const packet = compilePacket(broken, broken.shots[0].id);
  assert.ok(packet.warnings.some((warning) => warning.includes('主体')));
  assert.ok(packet.warnings.some((warning) => warning.includes('动作')));
  assert.ok(packet.warnings.some((warning) => warning.includes('source.quote')));
  assert.ok(packet.prompt.includes('（未填写）'));
});

test('rulesRevision 随目标镜头调整而变化，并进入 packet', () => {
  const project = buildSampleProject();
  const next = clone(project);
  next.rules.revision = 9;
  const packet = compilePacket(next, next.shots[0].id);
  assert.equal(packet.rulesRevision, 9);
});
