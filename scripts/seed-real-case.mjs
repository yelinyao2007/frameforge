#!/usr/bin/env node
/**
 * 用本地授权素材登记「叶公好龙·段4」真实案例。
 *
 * 只读取 harness/real-case/manifest.json 中的相对路径元数据与段 4 文本切片；
 * 视频只检查存在性与字节数，不读取、不哈希、不复制、不上传。
 * 项目写入 FRAMEFORGE_DATA_DIR（默认 .data/projects），不进入公开仓库。
 */
import { createHash } from 'node:crypto';
import { readFile, stat } from 'node:fs/promises';
import { dirname, isAbsolute, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

import { ProjectStore, StoreConflictError } from '../backend/store.mjs';
import { createProject, createShot, normalizeProject } from '../shared/model.js';
import { deriveShotFields } from '../shared/split.js';
import { registerAttempt } from '../shared/review.js';
import { nowIso } from '../shared/ids.js';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const PROJECT_ID = 'project-ye-gong-hao-long-seg4';
const SHOT_ID = 'shot-ye-gong-hao-long-seg4';
const DEFAULT_DATA_DIR = resolve(ROOT, '.data', 'projects');

export const SEGMENT4_CHECK = {
  id: 'check-seg4-close-up',
  label: '叶公抬头看雕龙，这一镜是近景吗？'
};

export function createSegment4Shot({ segmentText, heading, sceneLabel, now }) {
  const fields = deriveShotFields({ quote: segmentText, sceneLabel, variant: 0 });
  fields.durationSec = 9;
  return createShot({
    id: SHOT_ID,
    title: heading || '段4｜历史候选',
    source: { quote: segmentText, start: 0, end: segmentText.length },
    sceneLabel,
    fields,
    checks: [{ ...SEGMENT4_CHECK }],
    now,
    reason: '真实案例种子：按 manifest 段 4 元数据生成'
  });
}

function usage() {
  console.log(`用法：node scripts/seed-real-case.mjs [选项]

选项：
  --manifest <path>    覆盖 manifest 路径（默认 harness/real-case/manifest.json）
  --media-root <path>  覆盖 FRAMEFORGE_MEDIA_ROOT
  --data-dir <path>    覆盖 FRAMEFORGE_DATA_DIR
  --replace            重建已存在的同 id 项目
  --help               显示本说明
`);
}

function parseArgs(argv) {
  const options = { replace: false, manifest: null, mediaRoot: null, dataDir: null };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === '--help' || arg === '-h') {
      options.help = true;
    } else if (arg === '--replace') {
      options.replace = true;
    } else if (arg === '--manifest' || arg === '--media-root' || arg === '--data-dir') {
      const value = argv[index + 1];
      if (!value) {
        throw new Error(`${arg} 需要提供路径。`);
      }
      index += 1;
      if (arg === '--manifest') options.manifest = value;
      if (arg === '--media-root') options.mediaRoot = value;
      if (arg === '--data-dir') options.dataDir = value;
    } else {
      throw new Error(`未知参数：${arg}`);
    }
  }
  return options;
}

function isInside(parent, target) {
  const child = relative(parent, target);
  return child === '' || (!child.startsWith(`..${sep}`) && child !== '..' && !isAbsolute(child));
}

function resolveWithinRoot(root, relativePath, label) {
  if (typeof relativePath !== 'string' || !relativePath.trim() || relativePath.includes('\0')) {
    throw new Error(`${label} 缺少合法相对路径。`);
  }
  if (isAbsolute(relativePath) || /^[A-Za-z]:/.test(relativePath) || relativePath.startsWith('\\\\')) {
    throw new Error(`${label} 必须是相对路径。`);
  }
  const target = resolve(root, relativePath);
  if (!isInside(root, target)) {
    throw new Error(`${label} 逃逸出素材根目录。`);
  }
  return target;
}

async function readManifest(manifestPath) {
  let manifest;
  try {
    manifest = JSON.parse(await readFile(manifestPath, 'utf8'));
  } catch (error) {
    throw new Error(`无法读取 manifest：${error.message}`);
  }
  if (!manifest || typeof manifest !== 'object' || !manifest.segment4) {
    throw new Error('manifest 缺少 segment4 定义。');
  }
  return manifest;
}

function hashHex(buffer) {
  return createHash('sha256').update(buffer).digest('hex');
}

async function readSegment4Text(manifest, mediaRoot) {
  const script = manifest.segment4?.script;
  if (!script || typeof script.relativePath !== 'string') {
    throw new Error('manifest.segment4.script 缺少相对路径。');
  }
  const filePath = resolveWithinRoot(mediaRoot, script.relativePath, '段 4 剧本路径');
  let bytes;
  try {
    bytes = await readFile(filePath);
  } catch (error) {
    throw new Error(`无法读取段 4 剧本：${error.code || error.message}`);
  }
  const offset = script.byteOffset;
  const length = script.byteLength;
  if (!Number.isInteger(offset) || !Number.isInteger(length) || offset < 0 || length <= 0) {
    throw new Error('manifest.segment4.script 的 byteOffset/byteLength 不合法。');
  }
  if (offset + length > bytes.length) {
    throw new Error('段 4 剧本切片超出文件长度。');
  }
  const slice = bytes.subarray(offset, offset + length);
  if (typeof script.segmentSha256 === 'string' && hashHex(slice) !== script.segmentSha256) {
    throw new Error('段 4 剧本切片 SHA-256 与 manifest 不一致。');
  }
  const text = new TextDecoder('utf-8').decode(slice).replace(/^\uFEFF/, '').trim();
  if (!text) {
    throw new Error('段 4 剧本切片为空。');
  }
  return text;
}

async function verifyCandidates(manifest, mediaRoot) {
  const candidates = Array.isArray(manifest.segment4?.candidates)
    ? manifest.segment4.candidates
    : [];
  if (candidates.length !== 2) {
    throw new Error(`段 4 应有 2 条历史候选，manifest 实际为 ${candidates.length} 条。`);
  }
  const filesById = new Map(
    (Array.isArray(manifest.files) ? manifest.files : []).map((file) => [file.id, file])
  );
  const verified = [];
  for (const [index, candidate] of candidates.entries()) {
    if (!candidate || typeof candidate.relativePath !== 'string') {
      throw new Error(`段 4 历史候选 ${index + 1} 缺少相对路径。`);
    }
    const file = filesById.get(candidate.id);
    if (!file || file.type !== 'video') {
      throw new Error(`段 4 历史候选 ${candidate.id} 未在 manifest.files 中登记为视频。`);
    }
    if (candidate.relativePath !== file.relativePath) {
      throw new Error(`段 4 历史候选 ${candidate.id} 的路径与 files 记录不一致。`);
    }
    if (!Number.isInteger(file.bytes) || file.bytes <= 0) {
      throw new Error(`段 4 历史候选 ${candidate.id} 缺少合法字节数。`);
    }
    const filePath = resolveWithinRoot(mediaRoot, candidate.relativePath, `候选 ${index + 1}`);
    let info;
    try {
      info = await stat(filePath);
    } catch (error) {
      throw new Error(
        `无法读取历史候选 ${index + 1}（${candidate.relativePath}）：${error.code || error.message}`
      );
    }
    if (!info.isFile()) {
      throw new Error(`历史候选 ${index + 1}（${candidate.relativePath}）不是普通文件。`);
    }
    if (info.size !== file.bytes) {
      throw new Error(
        `历史候选 ${index + 1}（${candidate.relativePath}）字节数为 ${info.size}，manifest 记录为 ${file.bytes}。`
      );
    }
    verified.push({
      candidate,
      file,
      label: `历史候选 ${index + 1}/2`
    });
  }
  return verified;
}

function sceneLabelFromHeading(heading) {
  if (typeof heading !== 'string') return '';
  const parts = heading.split('｜');
  return (parts[1] || heading).trim();
}

async function buildProject({ manifest, mediaRoot, now }) {
  const segmentText = await readSegment4Text(manifest, mediaRoot);
  const candidates = await verifyCandidates(manifest, mediaRoot);

  const scriptMeta = manifest.segment4.script;
  const heading = typeof scriptMeta.heading === 'string' ? scriptMeta.heading.trim() : '';
  const sceneLabel = sceneLabelFromHeading(heading);
  const shot = createSegment4Shot({ segmentText, heading, sceneLabel, now });

  let project = createProject({
    id: PROJECT_ID,
    name: '叶公好龙·段4历史候选',
    scriptText: segmentText,
    now
  });
  project.shots = [shot];
  project.rules.targetShotIds = [shot.id];

  for (const { candidate, label } of candidates) {
    const result = registerAttempt(project, {
      id: `attempt-ye-gong-hao-long-seg4-${candidate.id}`,
      shotId: shot.id,
      attemptMode: 'historical',
      candidateLabel: label,
      source: `manifest:${candidate.id}`,
      sample: { kind: 'file', value: candidate.relativePath },
      provenance: {
        kind: 'historical',
        hasGenerationRecord: false,
        note: '用户提供的本地演示素材；无生成记录，不推断 A/B、模型、种子、顺序或首抽。'
      },
      capturePacket: false,
      now
    });
    if (!result.ok) {
      throw new Error(`登记历史候选失败：${result.message}`);
    }
    project = result.project;
  }

  project.updatedAt = now;
  return normalizeProject(project, { now });
}

async function main() {
  let options;
  try {
    options = parseArgs(process.argv.slice(2));
  } catch (error) {
    console.error(error.message);
    usage();
    process.exitCode = 1;
    return;
  }
  if (options.help) {
    usage();
    return;
  }

  const mediaRootInput = options.mediaRoot || process.env.FRAMEFORGE_MEDIA_ROOT;
  if (!mediaRootInput) {
    console.error(
      '缺少 FRAMEFORGE_MEDIA_ROOT（或 --media-root）。请把它指向本地授权素材根目录。'
    );
    process.exitCode = 1;
    return;
  }
  const mediaRoot = resolve(mediaRootInput);
  const manifestPath = resolve(options.manifest || resolve(ROOT, 'harness', 'real-case', 'manifest.json'));
  const dataDir = resolve(options.dataDir || process.env.FRAMEFORGE_DATA_DIR || DEFAULT_DATA_DIR);

  try {
    const rootInfo = await stat(mediaRoot);
    if (!rootInfo.isDirectory()) {
      throw new Error('FRAMEFORGE_MEDIA_ROOT 不是目录。');
    }
  } catch (error) {
    console.error(`素材根目录不可用：${error.code || error.message}`);
    process.exitCode = 1;
    return;
  }

  let store;
  try {
    store = await new ProjectStore({ dataDir }).init();
  } catch (error) {
    console.error(`无法初始化项目存储：${error.message}`);
    process.exitCode = 1;
    return;
  }

  if (store.has(PROJECT_ID) && !options.replace) {
    console.error(`项目 ${PROJECT_ID} 已存在。如需重建，请附加 --replace。`);
    process.exitCode = 1;
    return;
  }

  try {
    const manifest = await readManifest(manifestPath);
    const project = await buildProject({ manifest, mediaRoot, now: nowIso() });
    const saved = options.replace
      ? await store.replace(project.id, project)
      : await store.create(project);
    const url = `http://127.0.0.1:4173/src/web/?project=${encodeURIComponent(saved.project.id)}`;
    console.log(`已${options.replace ? '重建' : '创建'}真实案例项目：${saved.project.id}`);
    console.log('项目名称：叶公好龙·段4历史候选');
    console.log('模式：historical（2 条历史候选，arm/take 为空）');
    console.log(`入口：${url}`);
    console.log('警告：历史候选不计首抽，也不进入 A/B 合并指标；没有生成记录，不声称提升。');
    console.log('媒体仅在本机通过 /api/media/:attemptId 读取，未复制、未上传。');
  } catch (error) {
    if (error instanceof StoreConflictError) {
      console.error(`项目 ${PROJECT_ID} 已存在。如需重建，请附加 --replace。`);
    } else {
      console.error(`生成真实案例失败：${error.message}`);
    }
    process.exitCode = 1;
  }
}

const invokedDirectly =
  process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (invokedDirectly) {
  await main();
}
