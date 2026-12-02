/**
 * 文件持久化与项目级串行写入。
 *
 * 每个项目一个文件：<project-id>.json（目录由 FRAMEFORGE_DATA_DIR 指定）。
 * 文件内保存服务端 revision 与完整项目；写入使用同目录临时文件 + rename。
 */
import { mkdir, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { randomBytes } from 'node:crypto';
import { clone, normalizeProject } from '../shared/model.js';
import { nowIso } from '../shared/ids.js';

const FILE_KIND = 'frameforge-project-file';
const FILE_SCHEMA_VERSION = 1;

export class StoreNotFoundError extends Error {
  constructor(id) {
    super(`未找到项目：${id}`);
    this.name = 'StoreNotFoundError';
    this.id = id;
  }
}

export class StoreConflictError extends Error {
  constructor(actualRevision, expectedRevision) {
    super(`项目版本冲突：期望 revision ${expectedRevision}，当前 revision ${actualRevision}`);
    this.name = 'StoreConflictError';
    this.actualRevision = actualRevision;
    this.expectedRevision = expectedRevision;
  }
}

function fileNameForId(id) {
  // encodeURIComponent 避免路径分隔符与 Windows 保留字符；普通项目 id 保持字面文件名。
  return `${encodeURIComponent(id)}.json`;
}

function isPositiveInteger(value) {
  return Number.isInteger(value) && value >= 1;
}

export class ProjectStore {
  constructor({ dataDir }) {
    this.dataDir = resolve(dataDir);
    this.entries = new Map();
    this.queues = new Map();
  }

  async init() {
    await mkdir(this.dataDir, { recursive: true });
    const names = (await readdir(this.dataDir)).filter((name) => name.endsWith('.json'));
    for (const name of names.sort()) {
      const filePath = join(this.dataDir, name);
      try {
        const raw = JSON.parse(await readFile(filePath, 'utf8'));
        const projectInput =
          raw && raw.kind === FILE_KIND && raw.project ? raw.project : raw;
        const project = normalizeProject(projectInput);
        const revision =
          raw && raw.kind === FILE_KIND && isPositiveInteger(raw.revision) ? raw.revision : 1;
        if (this.entries.has(project.id)) {
          console.warn(`跳过重复项目文件：${name}（id ${project.id}）`);
          continue;
        }
        this.entries.set(project.id, { project, revision, filePath });
      } catch (error) {
        console.warn(`跳过无法读取的项目文件 ${name}：${error.message}`);
      }
    }
    return this;
  }

  has(id) {
    return this.entries.has(id);
  }

  list() {
    return [...this.entries.values()]
      .map((entry) => ({
        id: entry.project.id,
        name: entry.project.name,
        shotCount: entry.project.shots.length,
        updatedAt: entry.project.updatedAt,
        revision: entry.revision
      }))
      .sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)));
  }

  get(id) {
    const entry = this.entries.get(id);
    if (!entry) {
      throw new StoreNotFoundError(id);
    }
    return { project: clone(entry.project), revision: entry.revision };
  }

  /**
   * 媒体路由只持有不透明 attemptId；按全局 attempt id 定位所属项目。
   * 返回副本，避免调用方修改内存中的权威项目。
   */
  findAttempt(attemptId) {
    if (typeof attemptId !== 'string' || !attemptId) {
      return null;
    }
    for (const entry of this.entries.values()) {
      const attempt = entry.project.attempts.find((item) => item.id === attemptId);
      if (attempt) {
        return {
          project: clone(entry.project),
          attempt: clone(attempt),
          revision: entry.revision
        };
      }
    }
    return null;
  }

  async create(project) {
    return this.#withLock(project.id, async () => {
      if (this.entries.has(project.id)) {
        throw new StoreConflictError(this.entries.get(project.id).revision, 0);
      }
      const filePath = join(this.dataDir, fileNameForId(project.id));
      await this.#writeFile(filePath, project, 1);
      this.entries.set(project.id, { project: clone(project), revision: 1, filePath });
      return { project: clone(project), revision: 1 };
    });
  }

  /**
   * 在项目级锁内执行读-改-写：expectedRevision 不匹配时绝不写入。
   */
  async transact(id, expectedRevision, mutator) {
    return this.#withLock(id, async () => {
      const entry = this.entries.get(id);
      if (!entry) {
        throw new StoreNotFoundError(id);
      }
      if (!isPositiveInteger(expectedRevision)) {
        throw new StoreConflictError(entry.revision, expectedRevision);
      }
      if (entry.revision !== expectedRevision) {
        throw new StoreConflictError(entry.revision, expectedRevision);
      }
      const outcome = await mutator(clone(entry.project), entry.revision);
      if (!outcome || !outcome.project) {
        throw new Error('项目事务必须返回 project');
      }
      const nextRevision = entry.revision + 1;
      await this.#writeFile(entry.filePath, outcome.project, nextRevision);
      this.entries.set(id, {
        project: clone(outcome.project),
        revision: nextRevision,
        filePath: entry.filePath
      });
      return {
        project: clone(outcome.project),
        revision: nextRevision,
        value: outcome.value
      };
    });
  }

  /**
   * 导入覆盖：不依赖 expectedRevision，仅由 POST /import 的 replace:true 调用。
   */
  async replace(id, project) {
    return this.#withLock(id, async () => {
      const entry = this.entries.get(id);
      const filePath = entry?.filePath || join(this.dataDir, fileNameForId(id));
      const nextRevision = entry ? entry.revision + 1 : 1;
      await this.#writeFile(filePath, project, nextRevision);
      this.entries.set(id, { project: clone(project), revision: nextRevision, filePath });
      return { project: clone(project), revision: nextRevision };
    });
  }

  async #withLock(id, task) {
    const previous = this.queues.get(id) || Promise.resolve();
    const run = previous.catch(() => {}).then(task);
    this.queues.set(id, run);
    run
      .finally(() => {
        if (this.queues.get(id) === run) {
          this.queues.delete(id);
        }
      })
      .catch(() => {});
    return run;
  }

  async #writeFile(filePath, project, revision) {
    const payload = {
      kind: FILE_KIND,
      schemaVersion: FILE_SCHEMA_VERSION,
      revision,
      savedAt: nowIso(),
      project
    };
    const tempPath = `${filePath}.${process.pid}.${randomBytes(6).toString('hex')}.tmp`;
    try {
      await writeFile(tempPath, `${JSON.stringify(payload, null, 2)}\n`, {
        encoding: 'utf8',
        flag: 'wx'
      });
      await rename(tempPath, filePath);
    } catch (error) {
      await rm(tempPath, { force: true }).catch(() => {});
      throw error;
    }
  }
}
