import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseProjectJson } from '../../shared/model.js';
import { computeMetrics } from '../../shared/review.js';
import { startApiServer } from '../../backend/main.mjs';
import { startServer as startStaticServer } from '../../frontend/serve.mjs';
import { NOW, SAMPLE_SCRIPT } from '../fixtures.js';

async function makeTempDir() {
  return mkdtemp(join(tmpdir(), 'frameforge-api-test-'));
}

async function withApi(run) {
  const dataDir = await makeTempDir();
  const instance = await startApiServer({ dataDir, port: 0, corsOrigins: ['http://127.0.0.1:4173'] });
  try {
    await run({ ...instance, api: `${instance.url}/api`, dataDir });
  } finally {
    await instance.close();
    await rm(dataDir, { recursive: true, force: true });
  }
}

async function call(base, path, { method = 'GET', body, origin } = {}) {
  const headers = {};
  if (body !== undefined) {
    headers['Content-Type'] = 'application/json';
  }
  if (origin) {
    headers.Origin = origin;
  }
  const response = await fetch(`${base}${path}`, {
    method,
    headers,
    body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body)
  });
  const text = await response.text();
  let payload = null;
  try {
    payload = text ? JSON.parse(text) : null;
  } catch {
    payload = text;
  }
  return { status: response.status, payload, headers: response.headers };
}

async function createAndSplit(api) {
  const created = await call(api, '/projects', {
    method: 'POST',
    body: { name: 'API 纵切项目', scriptText: '' }
  });
  assert.equal(created.status, 201);
  const split = await call(api, `/projects/${created.payload.project.id}/split`, {
    method: 'POST',
    body: { expectedRevision: created.payload.revision, scriptText: SAMPLE_SCRIPT }
  });
  assert.equal(split.status, 200);
  assert.ok(split.payload.project.shots.length > 0);
  return {
    id: created.payload.project.id,
    split: split.payload
  };
}

function reviewedHarnessProject() {
  const base = parseProjectJson(readFileSync('harness/sample-project.json', 'utf8'));
  const shot = base.shots[0];
  const attempt = {
    id: 'attempt-import-review',
    shotId: shot.id,
    arm: 'B',
    take: 1,
    source: '镜头 packet 输入',
    sample: { kind: 'none' },
    createdAt: NOW
  };
  base.attempts = [attempt];
  base.reviews = [
    {
      attemptId: attempt.id,
      blindId: '盲样-导入-01',
      items: shot.checks.map((check) => ({ checkId: check.id, pass: true })),
      overall: 'hit',
      reviewedAt: NOW
    }
  ];
  return parseProjectJson(JSON.stringify(base));
}

test('API：健康检查、创建、初始拆镜、镜头编辑与锁定、GET 一致', async () => {
  await withApi(async ({ api }) => {
    const health = await call(api, '/health');
    assert.equal(health.status, 200);
    assert.deepEqual(health.payload, {
      ok: true,
      service: 'frameforge-api',
      schemaVersion: 1
    });

    const created = await call(api, '/projects', {
      method: 'POST',
      body: { name: 'API 纵切项目', scriptText: '' }
    });
    assert.equal(created.status, 201);
    assert.equal(created.payload.revision, 1);
    assert.equal(created.payload.project.name, 'API 纵切项目');

    const id = created.payload.project.id;
    const split = await call(api, `/projects/${id}/split`, {
      method: 'POST',
      body: { expectedRevision: 1, scriptText: SAMPLE_SCRIPT }
    });
    assert.equal(split.status, 200);
    assert.equal(split.payload.revision, 2);
    assert.ok(split.payload.project.shots.length >= 3);
    assert.ok(Array.isArray(split.payload.warnings));

    const shot = split.payload.project.shots[0];
    const updated = await call(api, `/projects/${id}/shots/${shot.id}`, {
      method: 'PATCH',
      body: {
        expectedRevision: split.payload.revision,
        expectedShotRevision: shot.revision,
        patch: {
          fields: { subject: 'API 锁定主体' },
          lockedFields: ['subject']
        }
      }
    });
    assert.equal(updated.status, 200);
    assert.equal(updated.payload.revision, 3);
    assert.equal(updated.payload.shot.revision, 2);
    assert.equal(updated.payload.shot.fields.subject, 'API 锁定主体');
    assert.deepEqual(updated.payload.shot.lockedFields, ['subject']);

    const fetched = await call(api, `/projects/${id}`);
    assert.equal(fetched.status, 200);
    assert.equal(fetched.payload.revision, 3);
    assert.deepEqual(fetched.payload.project, updated.payload.project);
    assert.equal(fetched.payload.project.shots[0].fields.subject, 'API 锁定主体');
    assert.deepEqual(fetched.payload.project.shots[0].lockedFields, ['subject']);

    const list = await call(api, '/projects');
    assert.equal(list.status, 200);
    assert.equal(list.payload.projects.length, 1);
    assert.equal(list.payload.projects[0].id, id);
    assert.equal(list.payload.projects[0].revision, 3);
    assert.equal(list.payload.projects[0].shotCount, split.payload.project.shots.length);
  });
});

test('API：关闭并重启后从同一个 dataDir 恢复项目、锁与 revision', async () => {
  const dataDir = await makeTempDir();
  let first;
  try {
    first = await startApiServer({ dataDir, port: 0 });
    const api = `${first.url}/api`;
    const { id, split } = await createAndSplit(api);
    const shot = split.project.shots[1];
    const updated = await call(api, `/projects/${id}/shots/${shot.id}`, {
      method: 'PATCH',
      body: {
        expectedRevision: split.revision,
        expectedShotRevision: shot.revision,
        patch: { fields: { subject: '重启后仍保留' }, lockedFields: ['subject'] }
      }
    });
    assert.equal(updated.status, 200);
    await first.close();

    first = await startApiServer({ dataDir, port: 0 });
    const restartedApi = `${first.url}/api`;
    const fetched = await call(restartedApi, `/projects/${id}`);
    assert.equal(fetched.status, 200);
    assert.equal(fetched.payload.revision, 3);
    assert.equal(fetched.payload.project.shots[1].fields.subject, '重启后仍保留');
    assert.deepEqual(fetched.payload.project.shots[1].lockedFields, ['subject']);
    assert.equal(fetched.payload.project.shots.length, split.project.shots.length);
  } finally {
    if (first) {
      await first.close().catch(() => {});
    }
    await rm(dataDir, { recursive: true, force: true });
  }
});

test('API：过期项目版本与镜头 revision 返回 409 且不覆盖', async () => {
  await withApi(async ({ api }) => {
    const { id, split } = await createAndSplit(api);
    const shot = split.project.shots[0];

    const staleProject = await call(api, `/projects/${id}/shots/${shot.id}`, {
      method: 'PATCH',
      body: {
        expectedRevision: split.revision - 1,
        expectedShotRevision: shot.revision,
        patch: { title: '不应写入' }
      }
    });
    assert.equal(staleProject.status, 409);
    assert.equal(staleProject.payload.error.code, 'revision_conflict');
    assert.equal(staleProject.payload.error.currentRevision, split.revision);

    const staleShot = await call(api, `/projects/${id}/shots/${shot.id}`, {
      method: 'PATCH',
      body: {
        expectedRevision: split.revision,
        expectedShotRevision: shot.revision + 5,
        patch: { title: '也不应写入' }
      }
    });
    assert.equal(staleShot.status, 409);
    assert.equal(staleShot.payload.error.code, 'revision_conflict');
    assert.equal(staleShot.payload.error.details.actualShotRevision, shot.revision);
    assert.equal(staleShot.payload.error.details.currentShot.title, shot.title);
    assert.equal(staleShot.payload.error.currentRevision, split.revision);

    const current = await call(api, `/projects/${id}`);
    assert.equal(current.payload.revision, split.revision);
    assert.equal(current.payload.project.shots[0].title, shot.title);
    assert.equal(current.payload.project.shots[0].revision, shot.revision);

    const stalePatch = await call(api, `/projects/${id}`, {
      method: 'PATCH',
      body: {
        expectedRevision: split.revision - 1,
        name: '项目级旧版本不应写入'
      }
    });
    assert.equal(stalePatch.status, 409);
    assert.equal(stalePatch.payload.error.code, 'revision_conflict');
    assert.equal(stalePatch.payload.error.currentRevision, split.revision);

    const stalePut = await call(api, `/projects/${id}`, {
      method: 'PUT',
      body: {
        expectedRevision: split.revision - 1,
        project: current.payload.project
      }
    });
    assert.equal(stalePut.status, 409);
    assert.equal(stalePut.payload.error.code, 'revision_conflict');

    const after = await call(api, `/projects/${id}`);
    assert.equal(after.payload.revision, split.revision);
    assert.equal(after.payload.project.name, 'API 纵切项目');
    assert.deepEqual(after.payload.project, current.payload.project);
  });
});

test('API：导入保留镜头 / 目标 / 盲评，id 冲突默认分配新 id', async () => {
  await withApi(async ({ api }) => {
    const project = reviewedHarnessProject();
    const first = await call(api, '/projects/import', {
      method: 'POST',
      body: { project }
    });
    assert.equal(first.status, 201);
    assert.equal(first.payload.project.id, project.id);
    assert.equal(first.payload.revision, 1);
    assert.equal(first.payload.project.shots.length, 8);
    assert.deepEqual(first.payload.project.rules.targetShotIds, project.rules.targetShotIds);
    assert.equal(first.payload.project.attempts.length, 1);
    assert.equal(first.payload.project.reviews.length, 1);
    assert.equal(first.payload.project.reviews[0].overall, 'hit');

    const second = await call(api, '/projects/import', {
      method: 'POST',
      body: { project }
    });
    assert.equal(second.status, 201);
    assert.notEqual(second.payload.project.id, project.id);
    assert.deepEqual(
      second.payload.project.shots.map((shot) => shot.id),
      project.shots.map((shot) => shot.id)
    );
    assert.equal(second.payload.project.reviews.length, 1);

    const bad = await call(api, '/projects/import', {
      method: 'POST',
      body: { project: { ...project, name: '' } }
    });
    assert.equal(bad.status, 400);
    assert.equal(bad.payload.error.code, 'validation_error');
    assert.ok(bad.payload.error.details.errors.some((item) => item.path === 'name'));
  });
});

test('API：GET /score 与共享 computeMetrics 对同一项目一致', async () => {
  await withApi(async ({ api }) => {
    const project = reviewedHarnessProject();
    const imported = await call(api, '/projects/import', {
      method: 'POST',
      body: { project }
    });
    assert.equal(imported.status, 201);
    const id = imported.payload.project.id;

    const score = await call(api, `/projects/${id}/score`);
    assert.equal(score.status, 200);
    assert.equal(score.payload.revision, imported.payload.revision);
    const expected = computeMetrics(imported.payload.project);
    assert.deepEqual(score.payload.metrics.targets, expected.targets);
    assert.deepEqual(score.payload.metrics.byArm, expected.byArm);
    assert.deepEqual(score.payload.metrics.combined, expected.combined);
    assert.equal(score.payload.metrics.note, expected.note);
  });
});

test('API：错误路径 / 方法 / JSON 与 CORS 预检', async () => {
  await withApi(async ({ api }) => {
    const missing = await call(api, '/nope');
    assert.equal(missing.status, 404);
    assert.equal(missing.payload.error.code, 'not_found');

    const method = await call(api, '/health', { method: 'POST' });
    assert.equal(method.status, 405);
    assert.equal(method.payload.error.code, 'method_not_allowed');
    assert.match(method.headers.get('allow') || '', /GET/);

    const badJson = await call(api, '/projects', {
      method: 'POST',
      body: '{not-json'
    });
    assert.equal(badJson.status, 400);
    assert.equal(badJson.payload.error.code, 'invalid_json');

    const badRevision = await call(api, '/projects/does-not-exist/split', {
      method: 'POST',
      body: { expectedRevision: 'one', scriptText: 'x' }
    });
    assert.equal(badRevision.status, 400);
    assert.equal(badRevision.payload.error.code, 'bad_request');

    const preflight = await call(api, '/projects', {
      method: 'OPTIONS',
      origin: 'http://127.0.0.1:4173'
    });
    assert.equal(preflight.status, 204);
    assert.equal(preflight.headers.get('access-control-allow-origin'), 'http://127.0.0.1:4173');
    assert.match(preflight.headers.get('access-control-allow-methods') || '', /PATCH/);

    const actual = await call(api, '/health', { origin: 'http://127.0.0.1:4173' });
    assert.equal(actual.status, 200);
    assert.equal(actual.headers.get('access-control-allow-origin'), 'http://127.0.0.1:4173');
    assert.match(actual.headers.get('vary') || '', /Origin/);

    const blocked = await call(api, '/projects', {
      method: 'OPTIONS',
      origin: 'http://evil.example'
    });
    assert.equal(blocked.status, 403);
    assert.equal(blocked.payload.error.code, 'cors_not_allowed');
  });
});

test('静态服务器：/src/web/ 与 /shared/ 映射、旧入口兼容与敏感路径拒绝', async () => {
  const server = await startStaticServer(0);
  const port = server.address().port;
  const base = `http://127.0.0.1:${port}`;
  try {
    const root = await fetch(`${base}/`, { redirect: 'manual' });
    assert.equal(root.status, 302);
    assert.equal(root.headers.get('location'), '/src/web/');

    const page = await fetch(`${base}/src/web/`);
    assert.equal(page.status, 200);
    assert.match(await page.text(), /帧序工坊/);

    const noSlash = await fetch(`${base}/src/web`, { redirect: 'manual' });
    assert.equal(noSlash.status, 302);
    assert.equal(noSlash.headers.get('location'), '/src/web/');

    const app = await fetch(`${base}/src/web/app.js`);
    assert.equal(app.status, 200);
    assert.match(await app.text(), /\.\.\/\.\.\/shared\/model\.js/);

    const shared = await fetch(`${base}/shared/model.js`);
    assert.equal(shared.status, 200);
    assert.match(shared.headers.get('content-type') || '', /javascript/);
    assert.match(await shared.text(), /normalizeProject/);

    const legacyShared = await fetch(`${base}/src/lib/model.js`);
    assert.equal(legacyShared.status, 200);
    assert.match(await legacyShared.text(), /normalizeProject/);

    for (const path of [
      '/.data/projects/project-test.json',
      '/backend/main.mjs',
      '/frontend/serve.mjs',
      '/test/integration/server.test.js',
      '/harness/sample-project.json',
      '/.git/config',
      '/package.json',
      '/api/health'
    ]) {
      const response = await fetch(`${base}${path}`, { redirect: 'manual' });
      assert.ok([403, 404].includes(response.status), `${path} 不应被静态服务返回`);
    }

    const traversal = await fetch(`${base}/src/web/%2e%2e/backend/main.mjs`, {
      redirect: 'manual'
    });
    assert.equal(traversal.status, 403);
  } finally {
    await new Promise((resolvePromise) => server.close(resolvePromise));
  }
});
