#!/usr/bin/env node
/** 将首个 E2E 失败及汇总写入 Job Summary；路径和动态端口先脱敏。 */
import { readFileSync } from 'node:fs';

const filePath = process.argv[2];
if (!filePath) {
  throw new Error('用法：node test/e2e/report-failure.mjs <e2e.log>');
}

let raw;
try {
  raw = readFileSync(filePath, 'utf8');
} catch (error) {
  console.log(`未读取到 E2E 日志：${error.message}`);
  process.exit(0);
}

let text = raw.replace(/\x1b\[[0-9;]*m/g, '');
for (const [name, placeholder] of [
  ['RUNNER_TEMP', '<runner-temp>'],
  ['GITHUB_WORKSPACE', '<workspace>'],
  ['HOME', '<home>']
]) {
  const value = process.env[name];
  if (value) {
    text = text.split(value).join(placeholder);
  }
}
text = text
  .replace(/https?:\/\/127\.0\.0\.1:\d+/g, 'http://127.0.0.1:<port>')
  .replace(/ws:\/\/127\.0\.0\.1:\d+/g, 'ws://127.0.0.1:<port>')
  .replace(/```/g, '` ` `');

const lines = text.split(/\r?\n/);
const firstFailure = lines.findIndex((line) => /^\s*(?:not ok\s+\d+|[✖✗])/.test(line));
const start = firstFailure >= 0 ? firstFailure : lines.findIndex((line) => /Error:|failed/i.test(line));
const excerpt = lines.slice(Math.max(0, start), Math.max(0, start) + 140);
const counts = lines.filter((line) => /^ℹ (?:tests|pass|fail|cancelled|skipped|todo)\s/.test(line));
console.log(excerpt.join('\n').trim() || '日志存在，但未定位到失败摘要。');
if (counts.length > 0) {
  console.log('\n测试计数：\n' + counts.join('\n'));
}

if (process.env.GITHUB_ACTIONS === 'true' && firstFailure >= 0) {
  const annotation = excerpt
    .filter((line) => line.trim())
    .slice(0, 12)
    .join('\n');
  const escaped = annotation
    .replace(/%/g, '%25')
    .replace(/\r/g, '%0D')
    .replace(/\n/g, '%0A');
  console.error(`::error title=E2E 首个失败（已脱敏）::${escaped}`);
}
