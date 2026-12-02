/**
 * 确定性拆镜引擎。
 *
 * 原则：
 * 1. 以“场标题 + 空行段落 + 句末标点”为边界，把剧本拆成一次可独立生成的视觉事件。
 * 2. 所有 source 偏移都基于原始剧本字符串计算，重复文本用 start/end 消歧。
 * 3. 不调用任何模型或网络，同一输入同一次输出可复现（ID 与时间戳除外）。
 */
import { createDefaultChecks, createShot, DEFAULT_NEGATIVE } from './model.js';
import { nowIso } from './ids.js';

const MAX_SHOT_CHARS = 90;
const MAX_UNIT_CHARS = 140;

const SCENE_HEADING_RE =
  /^\s*(?:第\s*[0-9一二三四五六七八九十百零〇]+\s*场(?:[\s·：:—-].*)?|场景\s*[0-9一二三四五六七八九十百零〇]+(?:[\s·：:—-].*)?|(?:内景|外景)(?:[\s·：:—-].*)?|(?:INT|EXT)\.?\s.*|\d+\s*[.、]\s*(?:内景|外景).*|【[^】]{2,30}】)\s*$/i;

const META_LABELS = new Set(['时间', '地点', '场景', '人物', '道具', '备注', '注', '字幕', '标题']);

const SUBJECT_VERBS =
  '在|把|将|从|向|朝|用|拿|握|推|拉|跑|走|站|坐|转身|低头|抬头|望|看|笑|哭|沉默|伸手|推开|收起|点燃|打开|关掉|穿过|走进|停|跪|蹲|举|扔|抱|擦|敲|按|穿|骑|爬|跳|靠|躺|醒|睁|闭|听|问|喊|说|砸|落|滴|照|吹|闪|响|传来|弥漫|摇|晃|滚|飘|涌|挤|铺|盖|挂|悬|亮|暗';

const NEGATIVE_VARIANTS = [
  DEFAULT_NEGATIVE,
  `${DEFAULT_NEGATIVE}、画面抖动、字幕、多余人物`,
  '画面过曝、主体变形、肢体错位、低清晰度、文字水印'
];

function collectLines(text) {
  const lines = [];
  let offset = 0;
  for (const raw of text.split('\n')) {
    const content = raw.endsWith('\r') ? raw.slice(0, -1) : raw;
    lines.push({ text: content, start: offset, end: offset + content.length });
    offset += raw.length + 1;
  }
  return lines;
}

export function isSceneHeading(line) {
  return SCENE_HEADING_RE.test(line);
}

function sceneNameFromHeading(heading) {
  if (!heading) {
    return '';
  }
  const stripped = heading
    .replace(/^第\s*[0-9一二三四五六七八九十百零〇]+\s*场\s*[：:·—-]?\s*/, '')
    .replace(/^场景\s*[0-9一二三四五六七八九十百零〇]+\s*[：:·—-]?\s*/, '')
    .replace(/^[【\[]\s*/, '')
    .replace(/\s*[】\]]$/, '')
    .trim();
  return stripped || heading.trim();
}

function sceneNumberFromHeading(heading, index) {
  const match = heading.match(/^(第\s*[0-9一二三四五六七八九十百零〇]+\s*场|场景\s*[0-9一二三四五六七八九十百零〇]+)/);
  return match ? match[1].replace(/\s+/g, '') : `场景 ${index + 1}`;
}

function buildParagraphs(lines) {
  const paragraphs = [];
  let current = null;
  for (const line of lines) {
    if (!line.text.trim()) {
      if (current) {
        paragraphs.push(current);
        current = null;
      }
      continue;
    }
    if (!current) {
      current = { lines: [], start: line.start, end: line.end };
    }
    current.lines.push(line);
    current.end = line.end;
  }
  if (current) {
    paragraphs.push(current);
  }
  return paragraphs;
}

function splitSentences(text) {
  const units = [];
  let start = 0;
  for (let i = 0; i < text.length; i += 1) {
    if ('。！？!?；;'.includes(text[i])) {
      let end = i + 1;
      while (end < text.length && '”"』」）)'.includes(text[end])) {
        end += 1;
      }
      const piece = text.slice(start, end);
      if (piece.trim()) {
        units.push({ text: piece, start, end });
      }
      start = end;
      i = end - 1;
    }
  }
  if (start < text.length) {
    const piece = text.slice(start);
    if (piece.trim()) {
      units.push({ text: piece, start, end: text.length });
    }
  }
  if (units.length === 0 && text.trim()) {
    units.push({ text, start: 0, end: text.length });
  }
  return units;
}

function splitOversizeUnit(unit, maxChars = MAX_UNIT_CHARS) {
  if (unit.text.length <= maxChars) {
    return [unit];
  }
  const parts = [];
  let cursor = 0;
  while (unit.text.length - cursor > maxChars) {
    const lowerBound = cursor + Math.floor(maxChars * 0.5);
    const upperBound = cursor + maxChars;
    let cut = -1;
    for (let i = upperBound; i >= lowerBound; i -= 1) {
      if ('，,、；;：: '.includes(unit.text[i])) {
        cut = i + 1;
        break;
      }
    }
    if (cut <= cursor) {
      cut = upperBound;
    }
    parts.push({
      text: unit.text.slice(cursor, cut),
      start: unit.start + cursor,
      end: unit.start + cut
    });
    cursor = cut;
  }
  parts.push({
    text: unit.text.slice(cursor),
    start: unit.start + cursor,
    end: unit.start + unit.text.length
  });
  return parts.filter((part) => part.text.trim());
}

function parseDialogueLine(text) {
  const trimmed = text.trim();
  if (!trimmed) {
    return null;
  }
  const match = trimmed.match(/^([^：:\n]{1,12})[：:]\s*(.+)$/);
  if (!match) {
    if (/^[「『“"].+[」』”"]$/.test(trimmed)) {
      return { speaker: '', text: trimmed };
    }
    return null;
  }
  let speaker = match[1].trim();
  if (!speaker || META_LABELS.has(speaker) || /[，。！？!?；;]/.test(speaker)) {
    return null;
  }
  speaker = speaker
    .replace(/(?:低声|轻声|大声|冷冷地|笑着|哭着)?(?:说|道|问|喊|答|叫|嘟囔)$/, '')
    .trim();
  return { speaker, text: match[2].trim() };
}

function isStageDirection(text) {
  const trimmed = text.trim();
  return (
    (trimmed.startsWith('（') && trimmed.endsWith('）')) ||
    (trimmed.startsWith('(') && trimmed.endsWith(')'))
  );
}

function buildUnitsForParagraph(paragraph) {
  const units = [];
  for (const line of paragraph.lines) {
    const dialogue = parseDialogueLine(line.text);
    if (dialogue) {
      units.push({
        kind: 'dialogue',
        text: line.text,
        start: line.start,
        end: line.end,
        dialogue
      });
      continue;
    }
    if (isStageDirection(line.text)) {
      units.push({
        kind: 'stage',
        text: line.text,
        start: line.start,
        end: line.end
      });
      continue;
    }
    const sentenceUnits = splitSentences(line.text);
    for (const sentence of sentenceUnits) {
      const absolute = {
        ...sentence,
        start: line.start + sentence.start,
        end: line.start + sentence.end
      };
      for (const part of splitOversizeUnit(absolute)) {
        units.push({ kind: 'action', ...part });
      }
    }
  }
  return units;
}

function groupUnits(units) {
  const groups = [];
  let current = [];
  let currentLength = 0;
  for (const unit of units) {
    const unitLength = unit.text.trim().length;
    if (current.length > 0 && currentLength + unitLength > MAX_SHOT_CHARS) {
      groups.push(current);
      current = [];
      currentLength = 0;
    }
    current.push(unit);
    currentLength += unitLength;
  }
  if (current.length > 0) {
    groups.push(current);
  }
  return groups;
}

function pick(pool, variant) {
  const index = Math.abs(Math.trunc(variant)) % pool.length;
  return pool[index];
}

function guessSubject(actionText) {
  const cleaned = actionText.replace(/^[（(【][^）)】]*[）)】]\s*/, '').trim();
  const adverb = '(?:慢慢|缓缓|突然|忽然|轻轻|默默|终于|已经|正|刚|又|再|才|还)*';
  const verbMatch = cleaned.match(
    new RegExp(
      `^([\\u4e00-\\u9fa5A-Za-z][\\u4e00-\\u9fa5A-Za-z0-9·]{0,8}?)${adverb}(?:${SUBJECT_VERBS})`
    )
  );
  if (verbMatch) {
    return verbMatch[1];
  }
  const commaMatch = cleaned.match(/^([\u4e00-\u9fa5A-Za-z][\u4e00-\u9fa5A-Za-z0-9·]{1,9})[，,]/);
  if (commaMatch) {
    return commaMatch[1];
  }
  const firstClause = cleaned.split(/[，,。！？!?；;：:]/)[0].trim();
  return firstClause.slice(0, 14) || '未指定主体';
}

function stripQuotes(text) {
  return text.replace(/^[「『“"]\s*/, '').replace(/\s*[」』”"]$/, '');
}

/**
 * 从镜头原文推导字段。导出用于“单镜重抽”：variant 变化会轮换导演性字段。
 */
export function deriveShotFields({ quote, sceneLabel = '', variant = 0 }) {
  const lines = String(quote || '')
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);

  const dialogue = [];
  const stage = [];
  const actionParts = [];
  for (const line of lines) {
    const parsed = parseDialogueLine(line);
    if (parsed) {
      dialogue.push(parsed);
      continue;
    }
    if (isStageDirection(line)) {
      stage.push(line.trim());
      continue;
    }
    actionParts.push(line.trim());
  }

  const dialogueOnly = actionParts.length === 0 && dialogue.length > 0;
  let actionText = actionParts.join(' ').trim();
  if (!actionText && dialogue.length > 0) {
    actionText = dialogue
      .map((item) => {
        const who = item.speaker ? `${item.speaker}` : '画外音';
        return `${who}开口说话，台词：「${stripQuotes(item.text)}」`;
      })
      .join('；');
  }
  if (!actionText) {
    actionText = String(quote || '').trim() || '（空镜头）';
  }

  const actionSubject = guessSubject(actionParts.join(' ').trim() || actionText);
  const subject =
    dialogueOnly && dialogue[0]?.speaker
      ? dialogue[0].speaker
      : actionSubject === '未指定主体' && dialogue[0]?.speaker
        ? dialogue[0].speaker
        : actionSubject;
  const searchText = `${actionText} ${quote}`;

  const framingBase = /特写|眼神|眼睛|手指|脸|唇|眉心|睫毛/.test(searchText)
    ? '特写'
    : /全身|奔跑|人群|街道|旷野|操场|远方|天空|全景/.test(searchText)
      ? '全景'
      : dialogueOnly
        ? '近景'
        : '中景';
  const framingPool = {
    远景: ['远景', '全景'],
    全景: ['全景', '远景'],
    中景: ['中景', '近景'],
    近景: ['近景', '中景'],
    特写: ['特写', '近景']
  };
  const framing = pick(framingPool[framingBase] || ['中景', '近景'], variant);

  const cameraBase = /追|奔跑|跑过|穿过|走进|离开/.test(searchText)
    ? '跟拍'
    : /推门|走近|靠近|凑近/.test(searchText)
      ? '缓慢推镜'
      : /环顾|环视|四周|扫视|望向/.test(searchText)
        ? '横向摇镜'
        : '固定机位';
  const cameraPool = {
    跟拍: ['跟拍', '手持跟拍', '固定机位'],
    缓慢推镜: ['缓慢推镜', '固定机位'],
    横向摇镜: ['横向摇镜', '固定机位'],
    固定机位: ['固定机位', '缓慢推镜', '横向摇镜']
  };
  const camera = pick(cameraPool[cameraBase], variant);

  const lightingBase = /夜|霓虹|路灯|月光|深夜/.test(searchText)
    ? ['夜景低照度', '夜景霓虹光', '冷月光']
    : /雨|阴|雾|雪/.test(searchText)
      ? ['阴雨柔光', '雾天漫射光']
      : /清晨|黎明|日出|晨光/.test(searchText)
        ? ['清晨侧逆光', '清晨柔光']
        : /室内|房间|客厅|走廊|公寓|咖啡馆/.test(searchText)
          ? ['室内暖光', '窗边自然光']
          : ['自然日光', '柔和侧光'];
  const lighting = pick(lightingBase, variant);

  const styleBase = /动画|漫画|二次元/.test(searchText)
    ? ['二维动画电影感', '手绘动画质感']
    : /赛博|霓虹|未来/.test(searchText)
      ? ['赛博朋克冷色调', '写实电影感']
      : ['写实电影感', '纪实手持质感', '柔和剧情片质感'];
  const style = pick(styleBase, variant);

  const baseDuration = Math.min(12, Math.max(3, 3 + Math.ceil(actionText.length / 40)));
  const durationAdjust = [0, 1, -1][Math.abs(Math.trunc(variant)) % 3];
  const durationSec = Math.min(15, Math.max(2, baseDuration + durationAdjust));

  const aspectRatio = /竖屏|手机|直播|短视频/.test(searchText) ? '9:16' : '16:9';
  const negative = pick(NEGATIVE_VARIANTS, variant);

  const noteParts = [];
  if (!dialogueOnly) {
    for (const item of dialogue) {
      noteParts.push(`对白：${item.speaker ? `${item.speaker}：` : ''}${item.text}`);
    }
  }
  if (stage.length > 0) {
    noteParts.push(`动作提示：${stage.join(' ')}`);
  }

  return {
    subject,
    action: actionText,
    scene: sceneLabel,
    framing,
    camera,
    lighting,
    style,
    durationSec,
    aspectRatio,
    negative,
    notes: noteParts.join('\n')
  };
}

function buildTitle({ sceneHeading, sceneIndex, fields }) {
  const sceneNumber = sceneNumberFromHeading(sceneHeading, sceneIndex);
  const source = fields.action
    .replace(/\s+/g, ' ')
    .replace(/[。！？!?；;，,]+$/g, '')
    .trim();
  const limit = 20;
  let core = source.slice(0, limit).trim();
  if (source.length > limit) {
    core = `${core}…`;
  }
  return `${sceneNumber}｜${core || '未命名镜头'}`;
}

function makeShotFromUnits({ units, scriptText, sceneHeading, sceneName, sceneIndex, now }) {
  const start = units[0].start;
  const end = units[units.length - 1].end;
  const quote = scriptText.slice(start, end);
  const fields = deriveShotFields({ quote, sceneLabel: sceneName, variant: 0 });
  return createShot({
    title: buildTitle({ sceneHeading, sceneIndex, fields }),
    source: { quote, start, end },
    sceneLabel: sceneName,
    fields,
    checks: createDefaultChecks(),
    now,
    reason: '拆镜生成'
  });
}

/**
 * @param {string} scriptText 剧本原文
 * @returns {{shots: import('./model.js').Project['shots'], warnings: string[], scenes: Array}}
 */
export function splitScript(scriptText, { now = nowIso() } = {}) {
  const text = typeof scriptText === 'string' ? scriptText : '';
  if (!text.trim()) {
    return { shots: [], warnings: ['剧本为空，未生成镜头。'], scenes: [] };
  }

  const lines = collectLines(text);
  const sceneDefs = [];
  let current = { heading: '', headingLine: null, lines: [], start: 0, end: 0 };
  for (const line of lines) {
    if (isSceneHeading(line.text)) {
      const hasBody = current.lines.some((item) => item.text.trim());
      if (current.heading || hasBody) {
        sceneDefs.push(current);
      }
      current = { heading: line.text.trim(), headingLine: line, lines: [], start: line.start, end: line.end };
      continue;
    }
    current.lines.push(line);
    if (line.text.trim()) {
      current.end = line.end;
    }
  }
  if (current.heading || current.lines.some((item) => item.text.trim())) {
    sceneDefs.push(current);
  }

  const shots = [];
  const warnings = [];
  const scenes = [];

  sceneDefs.forEach((scene, sceneIndex) => {
    const heading = scene.heading;
    const sceneName = sceneNameFromHeading(heading);
    const label = heading || `场景 ${sceneIndex + 1}`;
    const paragraphs = buildParagraphs(scene.lines);
    const sceneShotStart = shots.length;

    if (paragraphs.length === 0) {
      warnings.push(`场景「${label}」没有正文，未生成镜头。`);
    }

    for (const paragraph of paragraphs) {
      const units = buildUnitsForParagraph(paragraph);
      if (units.length === 0) {
        continue;
      }
      const groups = groupUnits(units);
      for (const group of groups) {
        shots.push(
          makeShotFromUnits({
            units: group,
            scriptText: text,
            sceneHeading: heading,
            sceneName,
            sceneIndex,
            now
          })
        );
      }
    }

    const sceneEnd = scene.lines.length > 0 ? scene.lines[scene.lines.length - 1].end : scene.end;
    scenes.push({
      label,
      heading,
      start: scene.start,
      end: sceneEnd,
      shotCount: shots.length - sceneShotStart
    });
  });

  if (shots.length === 0) {
    warnings.push('没有生成任何镜头，请检查剧本是否包含正文。');
  }

  return { shots, warnings, scenes };
}
