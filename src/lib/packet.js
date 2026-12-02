/**
 * 模型输入 packet 编译。
 * 只做本地字符串组装与校验，不发起任何外部请求。
 */
import {
  ASPECT_RATIOS,
  DURATION_RANGE,
  FIELD_DEFS,
  FIELD_KEYS,
  PROFILE_ID,
  PROFILE_VERSION,
  getShot
} from './model.js';
import { shortId } from './ids.js';

export const MANUAL_TEXT_PROFILE = {
  id: PROFILE_ID,
  version: PROFILE_VERSION,
  label: '通用手动文生视频 · 文本输入',
  description:
    '把一个镜头编译成可直接粘贴到主流文生视频模型的中文提示词。单镜单事件，主体、动作、场景、景别、运镜、光线、风格与参数分离。',
  aspectRatios: ASPECT_RATIOS,
  durationRange: DURATION_RANGE,
  fields: FIELD_DEFS.map((definition) => ({
    key: definition.key,
    label: definition.label,
    hint: definition.hint
  }))
};

function cleanValue(value) {
  if (typeof value === 'number') {
    return Number.isFinite(value) ? String(value) : '';
  }
  return typeof value === 'string' ? value.trim() : '';
}

function asSentence(value) {
  const text = cleanValue(value).replace(/\s+/g, ' ').trim();
  if (!text) {
    return '（未填写）';
  }
  return `${text.replace(/[。！？!?；;]+$/g, '')}。`;
}

export function buildPrompt(fields) {
  const notes = cleanValue(fields.notes).replace(/\s+/g, ' ').trim();
  const lines = [
    '单个连续镜头，一镜到底，无剪辑、无转场。',
    `主体：${asSentence(fields.subject)}`,
    `动作：${asSentence(fields.action)}`,
    `场景：${asSentence(fields.scene)}`,
    `景别：${cleanValue(fields.framing) || '（未填写）'}；运镜：${cleanValue(fields.camera) || '（未填写）'}。`,
    `光线：${cleanValue(fields.lighting) || '（未填写）'}；风格：${cleanValue(fields.style) || '（未填写）'}。`
  ];
  if (notes) {
    lines.push(`补充：${asSentence(notes)}`);
  }
  lines.push(
    `时长约 ${cleanValue(fields.durationSec) || '（未填写）'} 秒；画幅 ${cleanValue(fields.aspectRatio) || '（未填写）'}。`
  );
  return lines.join('\n');
}

export function compilePacket(project, shotOrId) {
  const shot = typeof shotOrId === 'string' ? getShot(project, shotOrId) : shotOrId;
  if (!shot) {
    throw new Error(`未找到镜头：${typeof shotOrId === 'string' ? shotOrId : '未知'}`);
  }
  const warnings = [];
  const fields = shot.fields || {};

  for (const definition of FIELD_DEFS) {
    if (!definition.required) {
      continue;
    }
    const value = fields[definition.key];
    const empty =
      definition.type === 'number'
        ? typeof value !== 'number' || !Number.isFinite(value)
        : typeof value !== 'string' || !value.trim();
    if (empty) {
      warnings.push(`缺少必填字段「${definition.label}」。`);
    }
  }

  if (typeof fields.durationSec === 'number') {
    if (fields.durationSec < DURATION_RANGE[0] || fields.durationSec > DURATION_RANGE[1]) {
      warnings.push(
        `时长 ${fields.durationSec} 秒超出内置 profile 建议范围 ${DURATION_RANGE[0]}–${DURATION_RANGE[1]} 秒。`
      );
    }
  }
  if (fields.aspectRatio && !ASPECT_RATIOS.includes(fields.aspectRatio)) {
    warnings.push(`画幅 ${fields.aspectRatio} 不在内置 profile 支持列表内。`);
  }
  if (!cleanValue(fields.negative)) {
    warnings.push('未填写负向提示，建议补充以避免常见画面问题。');
  }
  if (!Array.isArray(shot.checks) || shot.checks.length === 0) {
    warnings.push('本镜没有验收 check，盲评无法给出命中判定。');
  }

  const lockedUnknown = (shot.lockedFields || []).filter((key) => !FIELD_KEYS.includes(key));
  if (lockedUnknown.length > 0) {
    warnings.push(`存在未知锁定字段：${lockedUnknown.join('、')}。`);
  }

  if (typeof fields.subject === 'string' && !fields.subject.trim()) {
    warnings.push('主体为空，首抽命中率通常会显著下降。');
  }
  if (typeof fields.action === 'string' && !fields.action.trim()) {
    warnings.push('动作为空，模型无法判断本镜要发生什么。');
  }

  const quoteMatches =
    Number.isInteger(shot.source?.start) &&
    Number.isInteger(shot.source?.end) &&
    project.scriptText.slice(shot.source.start, shot.source.end) === shot.source.quote;
  if (!quoteMatches) {
    warnings.push('source.quote 与剧本当前偏移不一致，请重新拆镜或核对原文。');
  }

  const assetIds = new Set(project.assets.map((asset) => asset.id));
  const referenceIds = [];
  for (const id of shot.referenceIds || []) {
    if (!assetIds.has(id)) {
      warnings.push(`参考资产不存在，已从 packet 中剔除：${id}`);
      continue;
    }
    if (!referenceIds.includes(id)) {
      referenceIds.push(id);
    }
  }

  if (project.rules.profileId !== PROFILE_ID) {
    warnings.push(
      `项目 profileId 为「${project.rules.profileId}」，当前仅内置「${PROFILE_ID}」，已按内置 profile 编译。`
    );
  }

  return {
    shotId: shot.id,
    shotRevision: shot.revision,
    rulesRevision: project.rules.revision,
    profileId: PROFILE_ID,
    prompt: buildPrompt(fields),
    negativePrompt: cleanValue(fields.negative),
    referenceIds,
    parameters: {
      durationSec: fields.durationSec,
      aspectRatio: fields.aspectRatio,
      profileVersion: PROFILE_VERSION
    },
    checks: (shot.checks || []).map((check) => ({ ...check })),
    warnings
  };
}

export function packetToJson(packet) {
  return `${JSON.stringify(packet, null, 2)}\n`;
}

export function packetFileName(packet) {
  return `packet-${packet.shotId}-r${packet.shotRevision}-${shortId(packet.shotId, 4)}.json`;
}

export function buildBaselineSource(project) {
  return project.scriptText.trim();
}
