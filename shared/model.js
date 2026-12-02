/**
 * 帧序工坊数据模型：唯一权威 schema、默认值与导入校验。
 * 纯 ESM，无 DOM / Node 专属依赖，浏览器与 Node 测试共用。
 */
import { createId, nowIso } from './ids.js';

export const SCHEMA_VERSION = 1;
export const PROFILE_ID = 'manual-text';
export const PROFILE_VERSION = 1;
export const ASPECT_RATIOS = ['16:9', '9:16', '1:1', '4:3'];
export const DURATION_RANGE = [2, 15];
export const DEFAULT_NEGATIVE = '画面闪烁、主体变形、肢体错位、文字水印、低清晰度';

export const FIELD_DEFS = [
  {
    key: 'subject',
    label: '主体',
    hint: '谁或什么，外观、服装、年龄等可识别特征',
    type: 'text',
    required: true,
    placeholder: '例：28 岁的林夏，短发，深灰风衣'
  },
  {
    key: 'action',
    label: '动作',
    hint: '只写一个可独立拍摄的视觉事件，避免多事件拼贴',
    type: 'textarea',
    required: true,
    placeholder: '例：她把钥匙插进锁孔，停顿半秒后推开门'
  },
  {
    key: 'scene',
    label: '场景',
    hint: '地点、时间、天气、环境陈设',
    type: 'textarea',
    required: true,
    placeholder: '例：清晨的旧公寓走廊，窗外有薄雾'
  },
  {
    key: 'framing',
    label: '景别',
    hint: '画面取景范围',
    type: 'select',
    required: true,
    options: ['远景', '全景', '中景', '近景', '特写']
  },
  {
    key: 'camera',
    label: '运镜',
    hint: '摄影机如何运动',
    type: 'select',
    required: true,
    options: ['固定机位', '缓慢推镜', '缓慢拉镜', '横向摇镜', '跟拍', '手持跟拍', '环绕运镜']
  },
  {
    key: 'lighting',
    label: '光线',
    hint: '光源方向、色温与明暗氛围',
    type: 'text',
    required: true,
    placeholder: '例：清晨侧逆光，空气中有薄雾'
  },
  {
    key: 'style',
    label: '风格',
    hint: '影像质感与色彩倾向',
    type: 'text',
    required: true,
    placeholder: '例：写实电影感，低饱和，细腻颗粒'
  },
  {
    key: 'durationSec',
    label: '时长（秒）',
    hint: `单镜建议 ${DURATION_RANGE[0]}–${DURATION_RANGE[1]} 秒`,
    type: 'number',
    required: true,
    min: DURATION_RANGE[0],
    max: DURATION_RANGE[1]
  },
  {
    key: 'aspectRatio',
    label: '画幅',
    hint: '输出画幅比例',
    type: 'select',
    required: true,
    options: ASPECT_RATIOS
  },
  {
    key: 'negative',
    label: '负向提示',
    hint: '希望画面避免出现的内容',
    type: 'textarea',
    required: false,
    placeholder: DEFAULT_NEGATIVE
  },
  {
    key: 'notes',
    label: '备注',
    hint: '对白、道具、连续性等补充信息',
    type: 'textarea',
    required: false,
    placeholder: '例：对白「门没锁。」；道具必须与上一镜一致'
  }
];

export const FIELD_KEYS = FIELD_DEFS.map((definition) => definition.key);
export const REQUIRED_FIELD_KEYS = FIELD_DEFS.filter((definition) => definition.required).map(
  (definition) => definition.key
);

export const DEFAULT_CHECKS = [
  { id: 'check-subject', label: '主体外观与剧本一致' },
  { id: 'check-action', label: '动作/事件与剧本一致' },
  { id: 'check-scene', label: '场景、光线与剧本氛围一致' },
  { id: 'check-artifact', label: '画面无明显变形、穿模或水印' }
];

export const SAMPLE_KINDS = ['none', 'url', 'file'];
export const ARMS = ['A', 'B'];
export const ATTEMPT_MODES = ['ab', 'historical'];
export const PROVENANCE_KINDS = ['generated', 'historical', 'input-only', 'unknown'];
export const ARM_LABELS = {
  A: 'A 组 · 原剧本直投',
  B: 'B 组 · 拆镜输入'
};
export const SMALL_SAMPLE_NOTE = '小样本仅描述本次实验，不构成统计显著性结论。';

export class ProjectValidationError extends Error {
  constructor(errors) {
    const first = errors[0] ? `：${errors[0].path} ${errors[0].message}` : '';
    super(`项目数据校验失败（${errors.length} 项）${first}`);
    this.name = 'ProjectValidationError';
    this.errors = errors;
  }
}

export function clone(value) {
  if (typeof structuredClone === 'function') {
    return structuredClone(value);
  }
  return JSON.parse(JSON.stringify(value));
}

export function createDefaultFields() {
  return {
    subject: '',
    action: '',
    scene: '',
    framing: '中景',
    camera: '固定机位',
    lighting: '自然日光',
    style: '写实电影感',
    durationSec: 5,
    aspectRatio: '16:9',
    negative: DEFAULT_NEGATIVE,
    notes: ''
  };
}

export function createDefaultChecks() {
  return DEFAULT_CHECKS.map((check) => ({ ...check }));
}

export function createProject({ name = '未命名项目', scriptText = '', now = nowIso(), id } = {}) {
  return {
    schemaVersion: SCHEMA_VERSION,
    id: id || createId('project'),
    name,
    scriptText,
    rules: {
      revision: 1,
      profileId: PROFILE_ID,
      targetShotIds: []
    },
    shots: [],
    assets: [],
    attempts: [],
    reviews: [],
    createdAt: now,
    updatedAt: now
  };
}

export function createShot({
  id,
  title,
  source,
  fields,
  checks,
  sceneLabel = '',
  referenceIds = [],
  now = nowIso(),
  reason = '拆镜生成'
} = {}) {
  const normalizedFields = { ...createDefaultFields(), ...(fields || {}) };
  return {
    id: id || createId('shot'),
    revision: 1,
    title: title || '未命名镜头',
    source: {
      quote: String(source?.quote || ''),
      start: Number.isInteger(source?.start) ? source.start : 0,
      end: Number.isInteger(source?.end) ? source.end : 0
    },
    sceneLabel,
    fields: normalizedFields,
    lockedFields: [],
    checks: (checks || createDefaultChecks()).map((check) => ({ ...check })),
    status: 'draft',
    history: [
      {
        revision: 1,
        fields: clone(normalizedFields),
        changedAt: now,
        reason
      }
    ],
    referenceIds: [...referenceIds]
  };
}

function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function integerAtLeast(value, minimum) {
  return Number.isInteger(value) && value >= minimum;
}

function normalizeFields(raw, path, errors) {
  const fields = createDefaultFields();
  if (raw == null) {
    return fields;
  }
  if (!isPlainObject(raw)) {
    errors.push({ path, message: '必须是对象' });
    return fields;
  }
  for (const definition of FIELD_DEFS) {
    const value = raw[definition.key];
    if (value == null) {
      continue;
    }
    if (definition.type === 'number') {
      if (typeof value !== 'number' || !Number.isFinite(value)) {
        errors.push({ path: `${path}.${definition.key}`, message: '必须是数字' });
        continue;
      }
      fields[definition.key] = value;
      continue;
    }
    if (typeof value !== 'string') {
      errors.push({ path: `${path}.${definition.key}`, message: '必须是字符串' });
      continue;
    }
    if (definition.type === 'select' && !definition.options.includes(value)) {
      errors.push({
        path: `${path}.${definition.key}`,
        message: `取值必须是 ${definition.options.join(' / ')} 之一`
      });
      continue;
    }
    fields[definition.key] = value;
  }
  return fields;
}

function normalizeChecks(raw, path, errors) {
  if (raw == null) {
    return createDefaultChecks();
  }
  if (!Array.isArray(raw)) {
    errors.push({ path, message: '必须是数组' });
    return createDefaultChecks();
  }
  const seen = new Set();
  const checks = [];
  raw.forEach((check, index) => {
    const checkPath = `${path}[${index}]`;
    if (!isPlainObject(check)) {
      errors.push({ path: checkPath, message: '必须是对象' });
      return;
    }
    if (typeof check.id !== 'string' || !check.id.trim()) {
      errors.push({ path: `${checkPath}.id`, message: '必须是非空字符串' });
      return;
    }
    if (typeof check.label !== 'string' || !check.label.trim()) {
      errors.push({ path: `${checkPath}.label`, message: '必须是非空字符串' });
      return;
    }
    if (seen.has(check.id)) {
      errors.push({ path: `${checkPath}.id`, message: '镜头内 check id 重复' });
      return;
    }
    seen.add(check.id);
    checks.push({ id: check.id.trim(), label: check.label.trim() });
  });
  return checks;
}

function normalizeSource(raw, path, errors) {
  if (!isPlainObject(raw)) {
    errors.push({ path, message: '必须是对象' });
    return { quote: '', start: 0, end: 0 };
  }
  const quote = typeof raw.quote === 'string' ? raw.quote : '';
  if (typeof raw.quote !== 'string') {
    errors.push({ path: `${path}.quote`, message: '必须是字符串' });
  }
  const start = raw.start;
  const end = raw.end;
  if (!Number.isInteger(start) || start < 0) {
    errors.push({ path: `${path}.start`, message: '必须是大于等于 0 的整数' });
  }
  if (!Number.isInteger(end) || end < 0) {
    errors.push({ path: `${path}.end`, message: '必须是大于等于 0 的整数' });
  }
  if (Number.isInteger(start) && Number.isInteger(end) && end < start) {
    errors.push({ path: `${path}.end`, message: '必须不小于 start' });
  }
  return {
    quote,
    start: Number.isInteger(start) ? start : 0,
    end: Number.isInteger(end) ? end : 0
  };
}

function normalizeHistory(raw, fields, now, path, errors) {
  if (raw == null) {
    return [
      {
        revision: 1,
        fields: clone(fields),
        changedAt: now,
        reason: '导入项目'
      }
    ];
  }
  if (!Array.isArray(raw) || raw.length === 0) {
    errors.push({ path, message: '必须是非空数组' });
    return [
      {
        revision: 1,
        fields: clone(fields),
        changedAt: now,
        reason: '导入项目'
      }
    ];
  }
  return raw.map((entry, index) => {
    const entryPath = `${path}[${index}]`;
    if (!isPlainObject(entry)) {
      errors.push({ path: entryPath, message: '必须是对象' });
      return {
        revision: 1,
        fields: clone(fields),
        changedAt: now,
        reason: '导入项目'
      };
    }
    if (!integerAtLeast(entry.revision, 1)) {
      errors.push({ path: `${entryPath}.revision`, message: '必须是大于等于 1 的整数' });
    }
    if (typeof entry.changedAt !== 'string') {
      errors.push({ path: `${entryPath}.changedAt`, message: '必须是 ISO 时间字符串' });
    }
    if (typeof entry.reason !== 'string') {
      errors.push({ path: `${entryPath}.reason`, message: '必须是字符串' });
    }
    return {
      revision: integerAtLeast(entry.revision, 1) ? entry.revision : 1,
      fields: normalizeFields(entry.fields, `${entryPath}.fields`, errors),
      changedAt: typeof entry.changedAt === 'string' ? entry.changedAt : now,
      reason: typeof entry.reason === 'string' ? entry.reason : '导入项目'
    };
  });
}

function normalizeShot(raw, index, scriptText, assetIds, now, errors) {
  const path = `shots[${index}]`;
  if (!isPlainObject(raw)) {
    errors.push({ path, message: '必须是对象' });
    return null;
  }
  if (typeof raw.id !== 'string' || !raw.id.trim()) {
    errors.push({ path: `${path}.id`, message: '必须是非空字符串' });
  }
  if (!integerAtLeast(raw.revision, 1)) {
    errors.push({ path: `${path}.revision`, message: '必须是大于等于 1 的整数' });
  }
  if (typeof raw.title !== 'string') {
    errors.push({ path: `${path}.title`, message: '必须是字符串' });
  }
  const fields = normalizeFields(raw.fields, `${path}.fields`, errors);
  const lockedFields = [];
  if (raw.lockedFields != null) {
    if (!Array.isArray(raw.lockedFields)) {
      errors.push({ path: `${path}.lockedFields`, message: '必须是数组' });
    } else {
      for (const key of raw.lockedFields) {
        if (!FIELD_KEYS.includes(key)) {
          errors.push({ path: `${path}.lockedFields`, message: `未知字段：${key}` });
        } else if (!lockedFields.includes(key)) {
          lockedFields.push(key);
        }
      }
    }
  }
  const referenceIds = [];
  if (raw.referenceIds != null) {
    if (!Array.isArray(raw.referenceIds)) {
      errors.push({ path: `${path}.referenceIds`, message: '必须是数组' });
    } else {
      for (const [referenceIndex, id] of raw.referenceIds.entries()) {
        if (typeof id !== 'string') {
          errors.push({ path: `${path}.referenceIds`, message: '元素必须是字符串' });
        } else {
          if (!assetIds.has(id)) {
            errors.push({
              path: `${path}.referenceIds[${referenceIndex}]`,
              message: `引用了不存在的资产：${id}`
            });
          }
          if (!referenceIds.includes(id)) {
            referenceIds.push(id);
          }
        }
      }
    }
  }
  const checks = normalizeChecks(raw.checks, `${path}.checks`, errors);
  const source = normalizeSource(raw.source, `${path}.source`, errors);
  if (
    typeof scriptText === 'string' &&
    Number.isInteger(source.start) &&
    Number.isInteger(source.end) &&
    source.start >= 0 &&
    source.end >= source.start
  ) {
    if (source.end > scriptText.length) {
      errors.push({
        path: `${path}.source.end`,
        message: `不能超过 scriptText 长度 ${scriptText.length}`
      });
    } else if (source.quote !== scriptText.slice(source.start, source.end)) {
      errors.push({
        path: `${path}.source.quote`,
        message: '必须与 scriptText.slice(start, end) 完全一致'
      });
    }
  }
  return {
    id: typeof raw.id === 'string' && raw.id.trim() ? raw.id.trim() : createId('shot'),
    revision: integerAtLeast(raw.revision, 1) ? raw.revision : 1,
    title: typeof raw.title === 'string' && raw.title.trim() ? raw.title : `镜头 ${index + 1}`,
    source,
    sceneLabel: typeof raw.sceneLabel === 'string' ? raw.sceneLabel : '',
    fields,
    lockedFields,
    checks,
    status: typeof raw.status === 'string' ? raw.status : 'draft',
    history: normalizeHistory(raw.history, fields, now, `${path}.history`, errors),
    referenceIds
  };
}

function normalizeAsset(raw, index, now, errors) {
  const path = `assets[${index}]`;
  if (!isPlainObject(raw)) {
    errors.push({ path, message: '必须是对象' });
    return null;
  }
  if (typeof raw.id !== 'string' || !raw.id.trim()) {
    errors.push({ path: `${path}.id`, message: '必须是非空字符串' });
  }
  if (typeof raw.name !== 'string' || !raw.name.trim()) {
    errors.push({ path: `${path}.name`, message: '必须是非空字符串' });
  }
  return {
    id: typeof raw.id === 'string' && raw.id.trim() ? raw.id.trim() : createId('asset'),
    name: typeof raw.name === 'string' ? raw.name.trim() : '',
    kind: typeof raw.kind === 'string' && raw.kind.trim() ? raw.kind.trim() : 'image',
    value: typeof raw.value === 'string' ? raw.value : '',
    note: typeof raw.note === 'string' ? raw.note : '',
    createdAt: typeof raw.createdAt === 'string' ? raw.createdAt : now
  };
}

function normalizeSample(raw, path, errors) {
  if (raw == null) {
    return { kind: 'none' };
  }
  if (!isPlainObject(raw)) {
    errors.push({ path, message: '必须是对象' });
    return { kind: 'none' };
  }
  const kind = typeof raw.kind === 'string' ? raw.kind : 'none';
  if (!SAMPLE_KINDS.includes(kind)) {
    errors.push({ path: `${path}.kind`, message: `取值必须是 ${SAMPLE_KINDS.join(' / ')}` });
    return { kind: 'none' };
  }
  const sample = { kind };
  if (raw.value != null) {
    if (typeof raw.value !== 'string') {
      errors.push({ path: `${path}.value`, message: '必须是字符串' });
    } else if (raw.value.trim()) {
      sample.value = raw.value.trim();
    }
  }
  return sample;
}

function normalizeProvenance(raw, path, errors) {
  if (raw == null) {
    return { kind: 'unknown', hasGenerationRecord: false };
  }
  if (!isPlainObject(raw)) {
    errors.push({ path, message: '必须是对象' });
    return { kind: 'unknown', hasGenerationRecord: false };
  }
  const kind =
    typeof raw.kind === 'string' && PROVENANCE_KINDS.includes(raw.kind)
      ? raw.kind
      : 'unknown';
  if (raw.kind != null && kind === 'unknown' && raw.kind !== 'unknown') {
    errors.push({ path: `${path}.kind`, message: `取值必须是 ${PROVENANCE_KINDS.join(' / ')}` });
  }
  let hasGenerationRecord = false;
  if (raw.hasGenerationRecord != null) {
    if (typeof raw.hasGenerationRecord !== 'boolean') {
      errors.push({ path: `${path}.hasGenerationRecord`, message: '必须是布尔值' });
    } else {
      hasGenerationRecord = raw.hasGenerationRecord;
    }
  }
  const provenance = { kind, hasGenerationRecord };
  for (const key of ['experimentId', 'model', 'modelVersion', 'runId', 'generatedAt', 'note']) {
    const value = raw[key];
    if (value == null) {
      continue;
    }
    if (typeof value !== 'string') {
      errors.push({ path: `${path}.${key}`, message: '必须是字符串' });
    } else if (value.trim()) {
      provenance[key] = value.trim();
    }
  }
  for (const key of ['budget', 'actualCost']) {
    const value = raw[key];
    if (value == null) {
      continue;
    }
    if (typeof value === 'number' && Number.isFinite(value) && value >= 0) {
      provenance[key] = value;
    } else if (typeof value === 'string' && value.trim()) {
      provenance[key] = value.trim();
    } else {
      errors.push({ path: `${path}.${key}`, message: '必须是非负数字或非空字符串' });
    }
  }
  if (raw.seed != null) {
    if (typeof raw.seed === 'number' && Number.isFinite(raw.seed)) {
      provenance.seed = raw.seed;
    } else if (typeof raw.seed === 'string' && raw.seed.trim()) {
      provenance.seed = raw.seed.trim();
    } else {
      errors.push({ path: `${path}.seed`, message: '必须是数字或非空字符串' });
    }
  }
  if (raw.generationOrder != null) {
    if (!integerAtLeast(raw.generationOrder, 1)) {
      errors.push({ path: `${path}.generationOrder`, message: '必须是大于等于 1 的整数' });
    } else {
      provenance.generationOrder = raw.generationOrder;
    }
  }
  return provenance;
}

export function normalizeAttemptProvenance(raw, path = 'provenance') {
  const errors = [];
  const provenance = normalizeProvenance(raw, path, errors);
  return errors.length > 0
    ? { ok: false, errors, message: errors.map((item) => item.message).join('；') }
    : { ok: true, provenance };
}

function normalizeAttempt(raw, index, shotIds, now, errors) {
  const path = `attempts[${index}]`;
  if (!isPlainObject(raw)) {
    errors.push({ path, message: '必须是对象' });
    return null;
  }
  if (typeof raw.id !== 'string' || !raw.id.trim()) {
    errors.push({ path: `${path}.id`, message: '必须是非空字符串' });
  }
  if (!shotIds.has(raw.shotId)) {
    errors.push({ path: `${path}.shotId`, message: '引用了不存在的镜头' });
  }
  const attemptMode =
    raw.attemptMode == null
      ? 'ab'
      : ATTEMPT_MODES.includes(raw.attemptMode)
        ? raw.attemptMode
        : 'ab';
  if (raw.attemptMode != null && !ATTEMPT_MODES.includes(raw.attemptMode)) {
    errors.push({
      path: `${path}.attemptMode`,
      message: `取值必须是 ${ATTEMPT_MODES.join(' / ')}`
    });
  }
  const candidateLabel =
    typeof raw.candidateLabel === 'string' ? raw.candidateLabel.trim() : '';
  let arm = null;
  let take = null;
  if (attemptMode === 'historical') {
    if (raw.arm != null || raw.take != null) {
      errors.push({
        path,
        message: '历史候选不得使用 arm / take，也不进入 A/B 首抽统计'
      });
    }
    if (!candidateLabel) {
      errors.push({
        path: `${path}.candidateLabel`,
        message: '历史候选必须提供非空中性标签'
      });
    }
  } else {
    if (!ARMS.includes(raw.arm)) {
      errors.push({ path: `${path}.arm`, message: '必须是 A 或 B' });
    } else {
      arm = raw.arm;
    }
    if (!integerAtLeast(raw.take, 1)) {
      errors.push({ path: `${path}.take`, message: '必须是大于等于 1 的整数' });
    } else {
      take = raw.take;
    }
  }
  if (typeof raw.source !== 'string') {
    errors.push({ path: `${path}.source`, message: '必须是字符串' });
  }
  const attempt = {
    id: typeof raw.id === 'string' && raw.id.trim() ? raw.id.trim() : createId('attempt'),
    shotId: raw.shotId,
    attemptMode,
    arm,
    take,
    source: typeof raw.source === 'string' ? raw.source : '',
    sample: normalizeSample(raw.sample, `${path}.sample`, errors),
    provenance: normalizeProvenance(raw.provenance, `${path}.provenance`, errors),
    createdAt: typeof raw.createdAt === 'string' ? raw.createdAt : now
  };
  if (candidateLabel) {
    attempt.candidateLabel = candidateLabel;
  }
  if (raw.packetSnapshot != null) {
    if (!isPlainObject(raw.packetSnapshot)) {
      errors.push({ path: `${path}.packetSnapshot`, message: '必须是对象' });
    } else {
      attempt.packetSnapshot = clone(raw.packetSnapshot);
    }
  }
  return attempt;
}

function normalizeReview(raw, index, attemptsById, shotsById, now, errors) {
  const path = `reviews[${index}]`;
  if (!isPlainObject(raw)) {
    errors.push({ path, message: '必须是对象' });
    return null;
  }
  const attempt = attemptsById.get(raw.attemptId);
  if (!attempt) {
    errors.push({ path: `${path}.attemptId`, message: '引用了不存在的样例' });
  }
  // 盲评提交后镜头 checks 可能被编辑；attempt 的 packetSnapshot 是登记时的冻结口径，
  // 必须优先于当前镜头 checks，否则已提交的盲评会在保存时被判为不合法。
  const frozenChecks = attempt?.packetSnapshot?.checks;
  const expectedChecks = Array.isArray(frozenChecks) && frozenChecks.length > 0
    ? frozenChecks
    : attempt
      ? shotsById.get(attempt.shotId)?.checks
      : null;
  const expectedIds = new Set((expectedChecks || []).map((check) => check.id));
  if (typeof raw.blindId !== 'string' || !raw.blindId.trim()) {
    errors.push({ path: `${path}.blindId`, message: '必须是非空字符串' });
  }
  const items = [];
  const seenIds = new Set();
  if (!Array.isArray(raw.items) || raw.items.length === 0) {
    errors.push({ path: `${path}.items`, message: '必须是非空数组' });
  } else {
    raw.items.forEach((item, itemIndex) => {
      const itemPath = `${path}.items[${itemIndex}]`;
      if (!isPlainObject(item)) {
        errors.push({ path: itemPath, message: '必须是对象' });
        return;
      }
      if (typeof item.checkId !== 'string' || !item.checkId.trim()) {
        errors.push({ path: `${itemPath}.checkId`, message: '必须是非空字符串' });
        return;
      }
      if (expectedChecks && !expectedIds.has(item.checkId)) {
        errors.push({
          path: `${itemPath}.checkId`,
          message: '不在该 attempt 所属镜头的 checks 中'
        });
      }
      if (seenIds.has(item.checkId)) {
        errors.push({ path: `${itemPath}.checkId`, message: `check 重复：${item.checkId}` });
      }
      seenIds.add(item.checkId);
      if (typeof item.pass !== 'boolean') {
        errors.push({ path: `${itemPath}.pass`, message: '必须是布尔值' });
        return;
      }
      const normalized = { checkId: item.checkId, pass: item.pass };
      if (item.note != null) {
        if (typeof item.note !== 'string') {
          errors.push({ path: `${itemPath}.note`, message: '必须是字符串' });
        } else if (item.note.trim()) {
          normalized.note = item.note.trim();
        }
      }
      items.push(normalized);
    });
  }
  if (expectedChecks) {
    for (const check of expectedChecks) {
      if (!seenIds.has(check.id)) {
        errors.push({ path: `${path}.items`, message: `缺少 check：${check.id}` });
      }
    }
  }
  const derivedOverall = items.length > 0 && items.every((item) => item.pass) ? 'hit' : 'miss';
  if (raw.overall != null && raw.overall !== 'hit' && raw.overall !== 'miss') {
    errors.push({ path: `${path}.overall`, message: '必须是 hit 或 miss' });
  } else if (
    (raw.overall === 'hit' || raw.overall === 'miss') &&
    raw.overall !== derivedOverall
  ) {
    errors.push({
      path: `${path}.overall`,
      message: `与 items.every(pass) 的推导值 ${derivedOverall} 不一致`
    });
  }
  return {
    attemptId: raw.attemptId,
    blindId: typeof raw.blindId === 'string' ? raw.blindId : '',
    items,
    overall: raw.overall === 'hit' || raw.overall === 'miss' ? raw.overall : derivedOverall,
    reviewedAt: typeof raw.reviewedAt === 'string' ? raw.reviewedAt : now
  };
}

function collectProject(input, now = nowIso()) {
  const errors = [];
  if (!isPlainObject(input)) {
    return { project: null, errors: [{ path: '$', message: '项目必须是 JSON 对象' }] };
  }
  if (input.schemaVersion !== SCHEMA_VERSION) {
    errors.push({
      path: 'schemaVersion',
      message: `仅支持 ${SCHEMA_VERSION}，收到 ${String(input.schemaVersion)}`
    });
  }
  if (typeof input.id !== 'string' || !input.id.trim()) {
    errors.push({ path: 'id', message: '必须是非空字符串' });
  }
  if (typeof input.name !== 'string' || !input.name.trim()) {
    errors.push({ path: 'name', message: '必须是非空字符串' });
  }
  if (typeof input.scriptText !== 'string') {
    errors.push({ path: 'scriptText', message: '必须是字符串' });
  }

  const rulesRaw = isPlainObject(input.rules) ? input.rules : {};
  if (input.rules != null && !isPlainObject(input.rules)) {
    errors.push({ path: 'rules', message: '必须是对象' });
  }
  if (!integerAtLeast(rulesRaw.revision, 1)) {
    errors.push({ path: 'rules.revision', message: '必须是大于等于 1 的整数' });
  }
  const profileId =
    typeof rulesRaw.profileId === 'string' && rulesRaw.profileId.trim()
      ? rulesRaw.profileId.trim()
      : PROFILE_ID;
  const targetShotIds = [];
  if (rulesRaw.targetShotIds != null) {
    if (!Array.isArray(rulesRaw.targetShotIds)) {
      errors.push({ path: 'rules.targetShotIds', message: '必须是数组' });
    } else {
      for (const id of rulesRaw.targetShotIds) {
        if (typeof id !== 'string') {
          errors.push({ path: 'rules.targetShotIds', message: '元素必须是字符串' });
        } else if (!targetShotIds.includes(id)) {
          targetShotIds.push(id);
        }
      }
    }
  }

  const assets = [];
  if (!Array.isArray(input.assets)) {
    errors.push({ path: 'assets', message: '必须是数组' });
  } else {
    input.assets.forEach((raw, index) => {
      const asset = normalizeAsset(raw, index, now, errors);
      if (asset) {
        assets.push(asset);
      }
    });
  }
  const assetIds = new Set();
  for (const asset of assets) {
    if (assetIds.has(asset.id)) {
      errors.push({ path: 'assets', message: `资产 id 重复：${asset.id}` });
    }
    assetIds.add(asset.id);
  }

  const scriptText = typeof input.scriptText === 'string' ? input.scriptText : '';
  const shots = [];
  if (!Array.isArray(input.shots)) {
    errors.push({ path: 'shots', message: '必须是数组' });
  } else {
    input.shots.forEach((raw, index) => {
      const shot = normalizeShot(raw, index, scriptText, assetIds, now, errors);
      if (shot) {
        shots.push(shot);
      }
    });
  }
  const shotIds = new Set();
  const shotsById = new Map();
  for (const shot of shots) {
    if (shotIds.has(shot.id)) {
      errors.push({ path: 'shots', message: `镜头 id 重复：${shot.id}` });
    }
    shotIds.add(shot.id);
    shotsById.set(shot.id, shot);
  }
  for (const id of targetShotIds) {
    if (!shotIds.has(id)) {
      errors.push({ path: 'rules.targetShotIds', message: `引用了不存在的镜头：${id}` });
    }
  }

  const attempts = [];
  if (!Array.isArray(input.attempts)) {
    errors.push({ path: 'attempts', message: '必须是数组' });
  } else {
    input.attempts.forEach((raw, index) => {
      const attempt = normalizeAttempt(raw, index, shotIds, now, errors);
      if (attempt) {
        attempts.push(attempt);
      }
    });
  }
  const attemptsById = new Map();
  for (const attempt of attempts) {
    if (attemptsById.has(attempt.id)) {
      errors.push({ path: 'attempts', message: `样例 id 重复：${attempt.id}` });
    }
    attemptsById.set(attempt.id, attempt);
  }
  const attemptKeys = new Set();
  for (const attempt of attempts) {
    if (attempt.attemptMode !== 'ab') {
      continue;
    }
    const key = `${attempt.shotId}::${attempt.arm}::${attempt.take}`;
    if (attemptKeys.has(key)) {
      errors.push({
        path: 'attempts',
        message: `同一镜头、同一组别、同一 take 重复：${key}`
      });
    }
    attemptKeys.add(key);
  }

  const reviews = [];
  if (!Array.isArray(input.reviews)) {
    errors.push({ path: 'reviews', message: '必须是数组' });
  } else {
    input.reviews.forEach((raw, index) => {
      const review = normalizeReview(raw, index, attemptsById, shotsById, now, errors);
      if (review) {
        reviews.push(review);
      }
    });
  }
  const reviewed = new Set();
  for (const review of reviews) {
    if (reviewed.has(review.attemptId)) {
      errors.push({ path: 'reviews', message: `同一样例存在重复盲评：${review.attemptId}` });
    }
    reviewed.add(review.attemptId);
  }

  const project = {
    schemaVersion: SCHEMA_VERSION,
    id: typeof input.id === 'string' ? input.id : '',
    name: typeof input.name === 'string' ? input.name : '',
    scriptText,
    rules: {
      revision: integerAtLeast(rulesRaw.revision, 1) ? rulesRaw.revision : 1,
      profileId,
      targetShotIds
    },
    shots,
    assets,
    attempts,
    reviews,
    createdAt: typeof input.createdAt === 'string' ? input.createdAt : now,
    updatedAt: typeof input.updatedAt === 'string' ? input.updatedAt : now
  };
  return { project, errors };
}

export function validateProject(input) {
  const { errors } = collectProject(input);
  return { ok: errors.length === 0, errors };
}

export function normalizeProject(input, { now = nowIso() } = {}) {
  const { project, errors } = collectProject(input, now);
  if (errors.length > 0) {
    throw new ProjectValidationError(errors);
  }
  return project;
}

export function parseProjectJson(text, options = {}) {
  let data;
  try {
    data = JSON.parse(text);
  } catch (error) {
    throw new ProjectValidationError([{ path: '$', message: `JSON 解析失败：${error.message}` }]);
  }
  return normalizeProject(data, options);
}

export function serializeProject(project) {
  return `${JSON.stringify(project, null, 2)}\n`;
}

export function getTargetShotIds(project) {
  const existing = new Set(project.shots.map((shot) => shot.id));
  const explicit = project.rules.targetShotIds.filter((id) => existing.has(id));
  if (explicit.length > 0) {
    return explicit;
  }
  return project.shots.map((shot) => shot.id);
}

export function getFieldDefinition(key) {
  return FIELD_DEFS.find((definition) => definition.key === key);
}

export function getShot(project, shotId) {
  return project.shots.find((shot) => shot.id === shotId) || null;
}
