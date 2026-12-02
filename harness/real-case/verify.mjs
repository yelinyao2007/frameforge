#!/usr/bin/env node
/**
 * 只读校验 harness/real-case/manifest.json。
 * 需要 FRAMEFORGE_MEDIA_ROOT 指向本地授权素材根目录。
 * 不复制、不打包、不上传任何素材。
 */
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { readFile, stat } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import { dirname, isAbsolute, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const MANIFEST_PATH = resolve(HERE, 'manifest.json');
const ROOT_INPUT = process.env.FRAMEFORGE_MEDIA_ROOT;

function die(message, code = 2) {
  console.error(message);
  process.exit(code);
}

if (!ROOT_INPUT) {
  die('缺少 FRAMEFORGE_MEDIA_ROOT。请把它指向本地授权素材根目录后重试。');
}

const ROOT = resolve(ROOT_INPUT);

function safePath(relativePath) {
  if (typeof relativePath !== 'string' || !relativePath || relativePath.includes('\0')) {
    throw new Error('relativePath 为空或包含非法字符');
  }
  if (isAbsolute(relativePath)) {
    throw new Error('relativePath 不能是绝对路径');
  }
  const full = resolve(ROOT, relativePath);
  if (full !== ROOT && !full.startsWith(ROOT + sep)) {
    throw new Error('relativePath 逃逸出 FRAMEFORGE_MEDIA_ROOT');
  }
  return full;
}

async function sha256(filePath) {
  const hash = createHash('sha256');
  await new Promise((resolvePromise, reject) => {
    const stream = createReadStream(filePath);
    stream.on('data', (chunk) => hash.update(chunk));
    stream.on('error', reject);
    stream.on('end', resolvePromise);
  });
  return hash.digest('hex');
}

function numberOrNull(value) {
  if (value == null || value === '') return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

function parseFps(value) {
  if (!value || typeof value !== 'string') return null;
  const [num, den] = value.split('/').map(Number);
  if (!Number.isFinite(num) || !Number.isFinite(den) || den === 0) return null;
  return num / den;
}

function probe(filePath) {
  const result = spawnSync(
    'ffprobe',
    ['-v', 'error', '-print_format', 'json', '-show_format', '-show_streams', filePath],
    { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 }
  );
  if (result.error?.code === 'ENOENT') return { unavailable: true };
  if (result.status !== 0) return { error: `ffprobe 退出码 ${result.status}` };
  try {
    return { data: JSON.parse(result.stdout) };
  } catch {
    return { error: 'ffprobe 输出不是合法 JSON' };
  }
}

function compareMedia(file, data, addError) {
  const streams = Array.isArray(data?.streams) ? data.streams : [];
  const video = streams.find((stream) => stream.codec_type === 'video');
  const audio = streams.find((stream) => stream.codec_type === 'audio');
  const expected = file.media || {};

  if (file.type === 'image') {
    if (!video) {
      addError(`${file.relativePath}: 未找到图片流`);
      return;
    }
    if (video.width !== expected.width || video.height !== expected.height) {
      addError(
        `${file.relativePath}: 宽高不符（期望 ${expected.width}x${expected.height}，实际 ${video.width}x${video.height}）`
      );
    }
    return;
  }

  if (!video) {
    addError(`${file.relativePath}: 未找到视频流`);
    return;
  }

  if (video.width !== expected.width || video.height !== expected.height) {
    addError(
      `${file.relativePath}: 宽高不符（期望 ${expected.width}x${expected.height}，实际 ${video.width}x${video.height}）`
    );
  }

  const actualDuration = numberOrNull(data?.format?.duration);
  if (actualDuration != null && expected.durationSec != null) {
    if (Math.abs(actualDuration - expected.durationSec) > 0.15) {
      addError(
        `${file.relativePath}: 时长不符（期望 ${expected.durationSec}s，实际 ${actualDuration.toFixed(3)}s）`
      );
    }
  }

  const actualFps = parseFps(video.r_frame_rate || video.avg_frame_rate);
  if (actualFps != null && expected.fps != null) {
    if (Math.abs(actualFps - expected.fps) > 0.01) {
      addError(`${file.relativePath}: fps 不符（期望 ${expected.fps}，实际 ${actualFps.toFixed(3)}）`);
    }
  }

  if (video.codec_name !== expected.videoCodec) {
    addError(`${file.relativePath}: 视频编码不符（期望 ${expected.videoCodec}，实际 ${video.codec_name}）`);
  }

  const actualHasAudio = Boolean(audio);
  if (actualHasAudio !== Boolean(expected.hasAudio)) {
    addError(`${file.relativePath}: 音轨存在性不符（期望 ${expected.hasAudio}，实际 ${actualHasAudio}）`);
  }

  if (audio && expected.audioCodec && audio.codec_name !== expected.audioCodec) {
    addError(`${file.relativePath}: 音频编码不符（期望 ${expected.audioCodec}，实际 ${audio.codec_name}）`);
  }

  if (audio && expected.audioChannels != null && audio.channels !== expected.audioChannels) {
    addError(`${file.relativePath}: 音频声道不符（期望 ${expected.audioChannels}，实际 ${audio.channels}）`);
  }

  if (audio && expected.audioSampleRate != null) {
    const actualRate = numberOrNull(audio.sample_rate);
    if (actualRate != null && actualRate !== expected.audioSampleRate) {
      addError(`${file.relativePath}: 音频采样率不符（期望 ${expected.audioSampleRate}，实际 ${actualRate}）`);
    }
  }

  const actualFrames = numberOrNull(video.nb_frames);
  if (actualFrames != null && expected.nbFrames != null && Math.abs(actualFrames - expected.nbFrames) > 1) {
    addError(`${file.relativePath}: 帧数不符（期望 ${expected.nbFrames}，实际 ${actualFrames}）`);
  }
}

let manifest;
try {
  manifest = JSON.parse(await readFile(MANIFEST_PATH, 'utf8'));
} catch (error) {
  die(`无法读取 manifest.json：${error.message}`);
}

if (!Array.isArray(manifest.files)) {
  die('manifest.json 缺少 files 数组。');
}

const errors = [];
const seenIds = new Set();
let ffprobeUnavailable = false;
let checked = 0;

for (const file of manifest.files) {
  if (!file || typeof file.id !== 'string' || !file.id) {
    errors.push('存在缺少 id 的文件记录');
    continue;
  }
  if (seenIds.has(file.id)) {
    errors.push(`id 重复：${file.id}`);
    continue;
  }
  seenIds.add(file.id);

  let full;
  try {
    full = safePath(file.relativePath);
  } catch (error) {
    errors.push(`${file.id}: ${error.message}`);
    continue;
  }

  try {
    const info = await stat(full);
    if (!info.isFile()) {
      errors.push(`${file.relativePath}: 不是普通文件`);
      continue;
    }
    if (info.size !== file.bytes) {
      errors.push(`${file.relativePath}: 字节数不符（期望 ${file.bytes}，实际 ${info.size}）`);
    }
    const digest = await sha256(full);
    if (digest !== file.sha256) {
      errors.push(`${file.relativePath}: SHA-256 不符`);
    }
  } catch (error) {
    errors.push(`${file.relativePath}: 无法读取（${error.code || error.message}）`);
    continue;
  }

  if (file.type === 'video' || file.type === 'image') {
    const result = probe(full);
    if (result.unavailable) {
      ffprobeUnavailable = true;
    } else if (result.error) {
      errors.push(`${file.relativePath}: ${result.error}`);
    } else {
      compareMedia(file, result.data, (message) => errors.push(message));
    }
  }

  checked += 1;
}

if (ffprobeUnavailable) {
  console.warn('警告：未找到 ffprobe，已跳过时长/宽高/fps/编码/音轨/帧数比对。');
}

if (errors.length > 0) {
  console.error(`校验失败：${errors.length} 项问题`);
  for (const error of errors) console.error(`- ${error}`);
  process.exit(1);
}

console.log(`OK：${checked}/${manifest.files.length} 个文件通过存在性、字节数与 SHA-256 校验。`);
if (!ffprobeUnavailable) {
  console.log('元数据校验：视频/图片的时长、宽高、fps、编码、音轨与帧数已与 ffprobe 结果比对。');
}
console.log('未复制、未打包、未上传任何素材。');
