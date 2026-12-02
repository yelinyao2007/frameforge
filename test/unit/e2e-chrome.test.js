import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { findChromePath } from '../e2e/helpers/chrome.mjs';

test('缺失浏览器：findChromePath 抛出安装与 CHROME_PATH 指引', () => {
  assert.throws(
    () => findChromePath({ candidates: [] }),
    (error) => {
      assert.match(error.message, /Chrome\/Chromium/);
      assert.match(error.message, /npm run test:e2e:prepare/);
      assert.match(error.message, /CHROME_PATH/);
      return true;
    }
  );
});

test('浏览器路径注入：只检查传入候选，不依赖本机 Chrome', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'frameforge-chrome-path-'));
  try {
    const fakeChrome = join(dir, 'chrome-fixture');
    await writeFile(fakeChrome, '#!/bin/sh\nexit 0\n', 'utf8');
    assert.equal(
      findChromePath({ candidates: [join(dir, 'missing-chrome'), fakeChrome] }),
      fakeChrome
    );
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
