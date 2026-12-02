import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { startApiServer } from '../../backend/main.mjs';
import { registerAttempt } from '../../shared/review.js';
import { LATER, buildSampleProject } from '../fixtures.js';

const FAKE_BYTES = Buffer.from('0123456789abcdef', 'utf8');

async function setupMediaFixture() {
  const root = await mkdtemp(join(tmpdir(), 'frameforge-media-test-'));
  const dataDir = join(root, '.data');
  const mediaRoot = join(root, 'media');
  const outsideDir = join(root, 'outside');
  await mkdir(mediaRoot, { recursive: true });
  await mkdir(outsideDir, { recursive: true });
  await writeFile(join(mediaRoot, '04.mp4'), FAKE_BYTES);
  await writeFile(join(mediaRoot, '剧本.md'), Buffer.from('secret-script-body'));
  await writeFile(join(outsideDir, 'secret.mp4'), Buffer.from('secret-outside-root'));
  return { root, dataDir, mediaRoot, outside: join(outsideDir, 'secret.mp4') };
}

function projectWithMediaAttempts() {
  const base = buildSampleProject({ name: '媒体路由测试' });
  const shot = base.shots[0];
  let project = base;
  const attempts = {};
  const add = (key, options) => {
    const result = registerAttempt(project, {
      shotId: shot.id,
      now: LATER,
      ...options
    });
    assert.equal(result.ok, true, `${key}: ${result.message}`);
    project = result.project;
    attempts[key] = result.attempt;
  };
  add('file', {
    id: 'attempt-media-file',
    arm: 'A',
    sample: { kind: 'file', value: '04.mp4' }
  });
  add('missing', {
    id: 'attempt-media-missing',
    arm: 'A',
    take: 2,
    sample: { kind: 'file', value: 'missing.mp4' }
  });
  add('traversal', {
    id: 'attempt-media-traversal',
    arm: 'B',
    sample: { kind: 'file', value: '../outside/secret.mp4' }
  });
  add('absolute', {
    id: 'attempt-media-absolute',
    arm: 'B',
    take: 2,
    sample: { kind: 'file', value: 'C:\\secret.mp4' }
  });
  add('url', {
    id: 'attempt-media-url',
    arm: 'B',
    take: 3,
    sample: { kind: 'url', value: 'https://example.invalid/video.mp4' }
  });
  add('none', {
    id: 'attempt-media-none',
    arm: 'A',
    take: 3,
    sample: { kind: 'none' }
  });
  add('text', {
    id: 'attempt-media-text',
    arm: 'B',
    take: 4,
    sample: { kind: 'file', value: '剧本.md' }
  });
  return { project, attempts };
}

async function importProject(api, project) {
  const response = await fetch(`${api}/projects/import`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ project })
  });
  assert.equal(response.status, 201);
  return response.json();
}

async function withServer(options, run) {
  const instance = await startApiServer({ port: 0, ...options });
  try {
    await run(instance);
  } finally {
    await instance.close();
  }
}

test('媒体路由：本地文件 200/206/416、HEAD 与 CORS，不读取根目录外文件', async () => {
  const fixture = await setupMediaFixture();
  try {
    const { project, attempts } = projectWithMediaAttempts();
    await withServer(
      { dataDir: fixture.dataDir, mediaRoot: fixture.mediaRoot },
      async (instance) => {
        const api = `${instance.url}/api`;
        await importProject(api, project);

        const full = await fetch(`${api}/media/${attempts.file.id}`, {
          headers: { Origin: 'http://127.0.0.1:4173' }
        });
        assert.equal(full.status, 200);
        assert.equal(full.headers.get('content-type'), 'video/mp4');
        assert.equal(full.headers.get('accept-ranges'), 'bytes');
        assert.equal(full.headers.get('content-length'), String(FAKE_BYTES.length));
        assert.equal(
          full.headers.get('access-control-allow-origin'),
          'http://127.0.0.1:4173'
        );
        assert.deepEqual(Buffer.from(await full.arrayBuffer()), FAKE_BYTES);

        const middle = await fetch(`${api}/media/${attempts.file.id}`, {
          headers: { Range: 'bytes=4-7' }
        });
        assert.equal(middle.status, 206);
        assert.equal(middle.headers.get('content-range'), `bytes 4-7/${FAKE_BYTES.length}`);
        assert.equal(middle.headers.get('content-length'), '4');
        assert.equal(await middle.text(), '4567');

        const suffix = await fetch(`${api}/media/${attempts.file.id}`, {
          headers: { Range: 'bytes=-4' }
        });
        assert.equal(suffix.status, 206);
        assert.equal(suffix.headers.get('content-range'), `bytes 12-15/${FAKE_BYTES.length}`);
        assert.equal(await suffix.text(), 'cdef');

        const openEnded = await fetch(`${api}/media/${attempts.file.id}`, {
          headers: { Range: 'bytes=8-' }
        });
        assert.equal(openEnded.status, 206);
        assert.equal(await openEnded.text(), '89abcdef');

        const head = await fetch(`${api}/media/${attempts.file.id}`, { method: 'HEAD' });
        assert.equal(head.status, 200);
        assert.equal(head.headers.get('content-length'), String(FAKE_BYTES.length));
        assert.equal((await head.arrayBuffer()).byteLength, 0);

        const unsatisfiable = await fetch(`${api}/media/${attempts.file.id}`, {
          headers: { Range: 'bytes=99-120' }
        });
        assert.equal(unsatisfiable.status, 416);
        assert.equal(
          unsatisfiable.headers.get('content-range'),
          `bytes */${FAKE_BYTES.length}`
        );

        for (const key of ['missing', 'traversal', 'absolute', 'url', 'none', 'text']) {
          const response = await fetch(`${api}/media/${attempts[key].id}`);
          assert.ok(
            response.status === 403 || response.status === 404,
            `${key} 不应可读，实际 ${response.status}`
          );
          const text = await response.text();
          assert.equal(text.includes('secret-outside-root'), false, `${key} 不得泄露根目录外内容`);
          assert.equal(text.includes('secret-script-body'), false, `${key} 不得泄露文本正文`);
        }
      }
    );
  } finally {
    await rm(fixture.root, { recursive: true, force: true });
  }
});

test('媒体路由：未配置 FRAMEFORGE_MEDIA_ROOT 时返回明确 503', async () => {
  const fixture = await setupMediaFixture();
  try {
    const { project, attempts } = projectWithMediaAttempts();
    await withServer(
      { dataDir: fixture.dataDir, mediaRoot: null },
      async (instance) => {
        const api = `${instance.url}/api`;
        await importProject(api, project);
        const response = await fetch(`${api}/media/${attempts.file.id}`);
        assert.equal(response.status, 503);
        const payload = await response.json();
        assert.equal(payload.error.code, 'media_root_unconfigured');
        assert.match(payload.error.message, /FRAMEFORGE_MEDIA_ROOT/);
      }
    );
  } finally {
    await rm(fixture.root, { recursive: true, force: true });
  }
});
