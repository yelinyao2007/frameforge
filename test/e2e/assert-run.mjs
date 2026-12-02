#!/usr/bin/env node
/**
 * 校验真实浏览器 E2E 日志：
 * - 六个已命名用例都实际执行；
 * - test runner 汇总为 tests 6 / pass 6 / fail 0。
 *
 * 兼容 Node spec 与 TAP 两种汇总行；校验失败以非零退出码结束。
 */
import { readFile } from 'node:fs/promises';

const EXPECTED_TESTS = [
  'E2E：真实浏览器保存后刷新，subject 锁与 framing 持久化',
  'E2E：双标签旧 revision 保存触发冲突，服务端保留新值',
  'E2E：API 离线保存明确失败，恢复后重试成功',
  'E2E：简化演示一镜一题、可解码播放、一键判定、来源揭晓与刷新恢复',
  'E2E：无片禁用、本地视频临时播放、保存失败不前进与重试',
  'E2E：旧多 check 项目仍可进入高级盲评并逐项提交'
];

function summaryValue(text, key) {
  const match = text.match(new RegExp(`^\\s*(?:ℹ|#)\\s*${key}\\s+(\\d+)\\s*$`, 'm'));
  return match ? Number(match[1]) : null;
}

async function main() {
  const file = process.argv[2];
  if (!file) {
    console.error('用法：node test/e2e/assert-run.mjs <E2E 日志文件>');
    process.exitCode = 2;
    return;
  }
  let text;
  try {
    text = await readFile(file, 'utf8');
  } catch (error) {
    console.error(`::error::无法读取 E2E 日志 ${file}：${error.message}`);
    process.exitCode = 1;
    return;
  }

  const clean = text.replace(/\u001b\[[0-9;]*m/g, '');
  const tests = summaryValue(clean, 'tests');
  const pass = summaryValue(clean, 'pass');
  const fail = summaryValue(clean, 'fail');
  const missing = EXPECTED_TESTS.filter((name) => !clean.includes(name));

  if (missing.length > 0) {
    console.error(`::error::E2E 未执行预期用例：${missing.join('、')}`);
    process.exitCode = 1;
    return;
  }
  if (tests !== 6 || pass !== 6 || fail !== 0) {
    console.error(
      `::error::E2E 计数不符：tests=${String(tests)} pass=${String(pass)} fail=${String(fail)}，期望 6/6/0。`
    );
    process.exitCode = 1;
    return;
  }
  console.log('E2E 断言通过：6 个用例全部执行，tests 6 / pass 6 / fail 0。');
}

main();
