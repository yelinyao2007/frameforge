#!/usr/bin/env node
/**
 * 为真实浏览器 E2E 准备 Chrome / Chromium。
 *
 * 默认优先复用 CHROME_PATH 或系统已安装的 Chrome；找不到时才用固定版本
 * @puppeteer/browsers 下载 Chrome for Testing 到 .cache/chrome（已在 .gitignore）。
 * 只向 stdout 输出可直接赋给 CHROME_PATH 的可执行文件路径。
 *
 * 用法：
 *   node test/e2e/prepare-chrome.mjs
 *   node test/e2e/prepare-chrome.mjs --download  # 忽略本机安装，验证下载路径
 */
import { spawnSync } from 'node:child_process';
import { constants } from 'node:fs';
import { access, readdir } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { findChromePath } from './helpers/chrome.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const CACHE_DIR = join(ROOT, '.cache', 'chrome');
const BROWSERS_PACKAGE = '@puppeteer/browsers@3.3.0';
const forceDownload = process.argv.includes('--download');

async function isExecutable(filePath) {
  if (process.platform === 'win32') {
    return true;
  }
  try {
    await access(filePath, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

function isChromeBinary(name) {
  return name === 'chrome.exe' || name === 'chrome' || name === 'Google Chrome for Testing';
}

async function findChromeInCache(dir) {
  let entries;
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch {
    return null;
  }
  entries.sort((a, b) => a.name.localeCompare(b.name));
  for (const entry of entries) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      const nested = await findChromeInCache(full);
      if (nested) {
        return nested;
      }
      continue;
    }
    if (entry.isFile() && isChromeBinary(entry.name) && (await isExecutable(full))) {
      return full;
    }
  }
  return null;
}

function installChrome() {
  console.error(
    forceDownload
      ? `按 --download 忽略本机安装，正在用 ${BROWSERS_PACKAGE} 安装 Chrome for Testing 到 .cache/chrome …`
      : `未检测到本机 Chrome / Chromium，正在用 ${BROWSERS_PACKAGE} 下载 Chrome for Testing 到 .cache/chrome …`
  );
  const npxArgs = [
    '--yes',
    BROWSERS_PACKAGE,
    'install',
    'chrome@stable',
    '--path',
    '.cache/chrome'
  ];
  const windows = process.platform === 'win32';
  const command = windows ? process.env.ComSpec || 'cmd.exe' : 'npx';
  const args = windows
    ? ['/d', '/s', '/c', `npx ${npxArgs.join(' ')}`]
    : npxArgs;
  // npx 的 stdout（版本与进度）直接转到 stderr，保证本脚本 stdout 只有路径。
  const result = spawnSync(command, args, {
    cwd: ROOT,
    stdio: ['inherit', process.stderr, 'inherit']
  });
  if (result.error) {
    throw new Error(`无法启动 npx：${result.error.message}`);
  }
  if (result.status !== 0) {
    throw new Error(`Chrome for Testing 安装失败，npx 退出码 ${result.status}。`);
  }
}

async function main() {
  if (!forceDownload) {
    try {
      const existing = findChromePath();
      console.error(`使用已安装的 Chrome：${existing}`);
      console.log(existing);
      return;
    } catch {
      // 本机没有可用浏览器，进入下载路径。
    }
  }

  let cached = await findChromeInCache(CACHE_DIR);
  if (!cached) {
    installChrome();
    cached = await findChromeInCache(CACHE_DIR);
  }
  if (!cached) {
    throw new Error('下载命令已结束，但 .cache/chrome 中未找到 Chrome 可执行文件。');
  }
  console.error(`Chrome for Testing 已就绪：${cached}`);
  console.log(cached);
}

main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
