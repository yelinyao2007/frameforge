import test from 'node:test';
import assert from 'node:assert/strict';

import { splitScript } from '../../shared/split.js';
import { NOW, SAMPLE_SCRIPT } from '../fixtures.js';

test('空剧本：不生成镜头，返回明确提示', () => {
  for (const input of ['', '   \n\t  ']) {
    const result = splitScript(input, { now: NOW });
    assert.equal(result.shots.length, 0);
    assert.equal(result.scenes.length, 0);
    assert.match(result.warnings[0], /剧本为空/);
  }
});

test('多场景：场标题被识别，source 偏移可精确定位原文', () => {
  const result = splitScript(SAMPLE_SCRIPT, { now: NOW });
  assert.equal(result.scenes.length, 2);
  assert.ok(result.shots.length >= 7, `应拆出至少 7 个镜头，实际 ${result.shots.length}`);
  for (const shot of result.shots) {
    assert.equal(
      SAMPLE_SCRIPT.slice(shot.source.start, shot.source.end),
      shot.source.quote,
      `镜头 ${shot.title} 的 source 偏移不一致`
    );
    assert.ok(shot.fields.subject);
    assert.ok(shot.fields.action);
    assert.ok(shot.fields.scene.length > 0);
    assert.ok(shot.checks.length >= 3);
  }
  assert.ok(result.shots.some((shot) => shot.title.includes('第一场')));
  assert.ok(result.shots.some((shot) => shot.title.includes('第二场')));
});

test('重复文本：用 start/end 消歧，两条相同台词得到不同偏移', () => {
  const script = `第一场 清晨

她把伞收起。

她把伞收起。`;
  const result = splitScript(script, { now: NOW });
  assert.equal(result.shots.length, 2);
  assert.equal(result.shots[0].source.quote, '她把伞收起。');
  assert.equal(result.shots[1].source.quote, '她把伞收起。');
  assert.notEqual(result.shots[0].source.start, result.shots[1].source.start);
  for (const shot of result.shots) {
    assert.equal(script.slice(shot.source.start, shot.source.end), shot.source.quote);
  }
  const firstIndex = script.indexOf('她把伞收起。');
  const secondIndex = script.indexOf('她把伞收起。', firstIndex + 1);
  assert.equal(result.shots[0].source.start, firstIndex);
  assert.equal(result.shots[1].source.start, secondIndex);
});

test('长动作：按句末标点与长度拆成多个可独立生成的镜头', () => {
  const longParagraph =
    '她沿着潮湿的街道向前走，路灯把影子拉得很长。' +
    '风从巷口灌进来，卷起地上的纸片。' +
    '她停在旧电影院门口，抬头看见褪色的招牌。' +
    '门缝里透出一线暖光，里面传来断断续续的钢琴声。' +
    '她伸出手，指尖在门把手上停了两秒。';
  const script = `第一场 夜晚·旧街\n\n${longParagraph}`;
  const result = splitScript(script, { now: NOW });
  assert.ok(result.shots.length >= 2, `长动作应被拆分，实际 ${result.shots.length}`);
  for (const shot of result.shots) {
    assert.equal(script.slice(shot.source.start, shot.source.end), shot.source.quote);
  }
});

test('对白识别：对白成为独立视觉事件，主体取说话人', () => {
  const script = `第一场 夜·咖啡馆

林夏：你来了。

她把杯子推到对面。`;
  const result = splitScript(script, { now: NOW });
  const dialogueShot = result.shots.find((shot) => shot.source.quote.includes('你来了'));
  assert.ok(dialogueShot);
  assert.equal(dialogueShot.fields.subject, '林夏');
  assert.match(dialogueShot.fields.action, /开口说话/);
  assert.equal(dialogueShot.source.quote, '林夏：你来了。');
});

test('拆镜结果可复现：同一输入两次拆分的镜头文本与字段一致', () => {
  const first = splitScript(SAMPLE_SCRIPT, { now: NOW });
  const second = splitScript(SAMPLE_SCRIPT, { now: NOW });
  assert.deepEqual(
    first.shots.map((shot) => ({
      source: shot.source,
      fields: shot.fields,
      title: shot.title,
      checks: shot.checks
    })),
    second.shots.map((shot) => ({
      source: shot.source,
      fields: shot.fields,
      title: shot.title,
      checks: shot.checks
    }))
  );
});
