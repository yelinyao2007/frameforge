/**
 * 帧序工坊 · 单页应用逻辑。
 * 项目正文只经由本地 API 读写；localStorage 仅保存最近项目 id 与旧版迁移读取。
 */
import {
  FIELD_DEFS,
  FIELD_KEYS,
  ARM_LABELS,
  ProjectValidationError,
  clone,
  createProject,
  getShot,
  getTargetShotIds,
  parseProjectJson,
  serializeProject,
  SMALL_SAMPLE_NOTE
} from '../../shared/model.js';
import { createId, nowIso } from '../../shared/ids.js';
import {
  addAsset,
  applyResplit,
  previewResplit,
  removeAttempt,
  setScriptText,
  setTargetShotIds,
  updateShot
} from '../../shared/editing.js';
import * as api from './api.js';
import {
  compilePacket,
  formatPacketParameters,
  packetFileName,
  packetToJson
} from '../../shared/packet.js';
import {
  buildBlindQueue,
  buildScoreBundle,
  computeMetrics,
  nextTakeNumber,
  registerAttempt,
  reviewedAttemptsForReveal,
  reviewsToJsonl,
  submitReview
} from '../../shared/review.js';

const OLD_STORAGE_KEY = 'frameforge.project.v1';
const LAST_PROJECT_KEY = 'frameforge.lastProjectId';

// 与 harness/sample-script.md 保持一致的内置样例；仅作为可编辑起点，不是演示假数据。
const SAMPLE_SCRIPT = `第一场 清晨·旧公寓客厅

林夏把钥匙插进锁孔，停了半秒才推开门。屋里没有开灯，窗帘缝里漏进一线灰白的天光。

林夏：我回来了。

没有人回答。她把背包放在沙发上，伸手擦掉餐桌上的灰。

第二场 夜晚·天台

城市灯光在脚下铺开。林夏抱着纸箱走上天台，风把她的短发吹乱。

她看见栏杆边站着一个人，脚步突然停住。

那人慢慢转过身来。

林夏：是你？

纸箱从她手里滑落，在地上弹了一下。`;

const STATUS_LABELS = {
  draft: '草稿',
  edited: '已编辑',
  rerolled: '已重抽',
  resplit: '重拆保留'
};

const dom = {
  projectName: document.querySelector('#project-name'),
  projectMeta: document.querySelector('#project-meta'),
  saveStatus: document.querySelector('#save-status'),
  viewScript: document.querySelector('#view-script'),
  viewShots: document.querySelector('#view-shots'),
  viewReview: document.querySelector('#view-review'),
  scriptInput: document.querySelector('#script-input'),
  scriptCount: document.querySelector('#script-count'),
  scriptHint: document.querySelector('#script-hint'),
  splitWarnings: document.querySelector('#split-warnings'),
  splitSummary: document.querySelector('#split-summary'),
  resplitPreview: document.querySelector('#resplit-preview'),
  scriptShotList: document.querySelector('#script-shot-list'),
  shotCountChip: document.querySelector('#shot-count-chip'),
  shotSearch: document.querySelector('#shot-search'),
  shotList: document.querySelector('#shot-list'),
  shotListCount: document.querySelector('#shot-list-count'),
  editorPanel: document.querySelector('#editor-panel'),
  packetPanel: document.querySelector('#packet-panel'),
  reviewRoot: document.querySelector('#review-root'),
  toast: document.querySelector('#toast'),
  confirmDialog: document.querySelector('#confirm-dialog'),
  confirmTitle: document.querySelector('#confirm-title'),
  confirmMessage: document.querySelector('#confirm-message'),
  confirmOk: document.querySelector('#confirm-ok'),
  textDialog: document.querySelector('#text-dialog'),
  textTitle: document.querySelector('#text-title'),
  textBody: document.querySelector('#text-body'),
  importFile: document.querySelector('#import-file'),
  apiChip: document.querySelector('#api-chip'),
  saveRetry: document.querySelector('#save-retry'),
  migrateButton: document.querySelector('#migrate-local')
};

const placeholderProject = createProject({ name: '正在连接本地 API…' });

const state = {
  project: placeholderProject,
  serverProject: placeholderProject,
  ready: false,
  apiOnline: false,
  apiError: null,
  serverRevision: null,
  activeView: 'script',
  selectedShotId: null,
  editorBaseRevision: null,
  editorDirty: false,
  scriptDirty: false,
  scriptDraftOnly: false,
  splitWarnings: [],
  pendingResplit: null,
  resplitBusy: false,
  resplitStale: false,
  conflict: null,
  blindSession: false,
  blindQueue: [],
  blindIndex: 0,
  blindSubmitting: false,
  demoAttemptId: null,
  demoSubmitting: false,
  demoSelection: null,
  demoMediaReady: false,
  demoObjectUrl: null,
  demoUsedLocal: false,
  advancedOpen: false,
  reveal: false,
  attemptShotId: null,
  attemptArm: 'B',
  lastSavedAt: null,
  saveState: 'connecting',
  saveError: null,
  saveBlocked: false,
  pendingRetry: null,
  localSeq: 0,
  migrationAvailable: false
};

let scriptSaveTimer = null;
let toastTimer = null;
let writeChain = Promise.resolve();
let savePromptOpen = false;

/* ---------------- 基础工具 ---------------- */

function esc(value) {
  return String(value ?? '').replace(/[&<>"']/g, (char) => {
    switch (char) {
      case '&':
        return '&amp;';
      case '<':
        return '&lt;';
      case '>':
        return '&gt;';
      case '"':
        return '&quot;';
      default:
        return '&#39;';
    }
  });
}

function formatError(error) {
  if (error instanceof ProjectValidationError) {
    return [error.message, ...error.errors.map((item) => `${item.path}: ${item.message}`)].join('\n');
  }
  return error?.message || String(error);
}

function formatTime(value) {
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) {
    return String(value || '');
  }
  return date.toLocaleString('zh-CN', {
    hour12: false,
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit'
  });
}

function releaseDemoObjectUrl() {
  if (!state.demoObjectUrl) {
    return;
  }
  URL.revokeObjectURL(state.demoObjectUrl);
  state.demoObjectUrl = null;
}

function resetDemoState() {
  releaseDemoObjectUrl();
  state.demoAttemptId = null;
  state.demoSubmitting = false;
  state.demoSelection = null;
  state.demoMediaReady = false;
  state.demoUsedLocal = false;
  state.advancedOpen = false;
}

function fieldLabel(key) {
  return FIELD_DEFS.find((definition) => definition.key === key)?.label || key;
}

function toast(message, type = 'info', duration = 3600) {
  if (!dom.toast) {
    return;
  }
  dom.toast.textContent = message;
  dom.toast.className = `toast is-visible ${type}`;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    dom.toast.className = 'toast';
  }, duration);
}

function askConfirm({ title, message, confirmLabel = '确认', danger = false }) {
  return new Promise((resolve) => {
    dom.confirmTitle.textContent = title;
    dom.confirmMessage.textContent = message;
    dom.confirmOk.textContent = confirmLabel;
    dom.confirmOk.className = danger ? 'btn danger' : 'btn primary';
    dom.confirmDialog.returnValue = 'cancel';
    const onClose = () => {
      dom.confirmDialog.removeEventListener('close', onClose);
      resolve(dom.confirmDialog.returnValue === 'confirm');
    };
    dom.confirmDialog.addEventListener('close', onClose);
    dom.confirmDialog.showModal();
  });
}

function showTextDialog(title, text) {
  dom.textTitle.textContent = title;
  dom.textBody.textContent = text;
  if (dom.textDialog.open) {
    dom.textDialog.close();
  }
  dom.textDialog.showModal();
}

function safeHttpUrl(value) {
  try {
    const url = new URL(value);
    if (url.protocol === 'http:' || url.protocol === 'https:') {
      return url.href;
    }
  } catch {
    return null;
  }
  return null;
}

function downloadText(text, filename, type = 'application/json') {
  const blob = new Blob([text], { type: `${type};charset=utf-8` });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1500);
}

async function copyText(text) {
  try {
    if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
      await navigator.clipboard.writeText(text);
    } else {
      const area = document.createElement('textarea');
      area.value = text;
      area.style.position = 'fixed';
      area.style.opacity = '0';
      document.body.appendChild(area);
      area.select();
      document.execCommand('copy');
      area.remove();
    }
    toast('已复制到剪贴板。', 'success');
  } catch (error) {
    toast(`复制失败：${error.message}`, 'error');
  }
}

function safeFilePart(text) {
  return (
    String(text || '')
      .replace(/[^\w\u4e00-\u9fa5.-]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 40) || 'frameforge'
  );
}

function projectFileName() {
  return `frameforge-${safeFilePart(state.project.name)}-${state.project.id.slice(-6)}.json`;
}

function scoreFileName() {
  return `frameforge-score-${safeFilePart(state.project.name)}-${state.project.id.slice(-6)}.json`;
}

function reviewsFileName() {
  return `frameforge-reviews-${safeFilePart(state.project.name)}-${state.project.id.slice(-6)}.jsonl`;
}

function currentShot() {
  return state.selectedShotId ? getShot(state.project, state.selectedShotId) : null;
}

function ensureSelection() {
  if (!state.project.shots.some((shot) => shot.id === state.selectedShotId)) {
    state.selectedShotId = state.project.shots[0]?.id || null;
  }
  const shot = currentShot();
  state.editorBaseRevision = shot?.revision || null;
  state.editorDirty = false;
  state.conflict = null;
  if (!state.project.shots.some((shotItem) => shotItem.id === state.attemptShotId)) {
    state.attemptShotId = state.selectedShotId;
  }
}

function readLastProjectId() {
  try {
    return localStorage.getItem(LAST_PROJECT_KEY);
  } catch {
    return null;
  }
}

function rememberLastProjectId(id) {
  try {
    localStorage.setItem(LAST_PROJECT_KEY, id);
  } catch {
    // localStorage 不可用时只影响“最近项目”偏好，不影响服务端持久化。
  }
}

function hasOldLocalProject() {
  try {
    return Boolean(localStorage.getItem(OLD_STORAGE_KEY));
  } catch {
    return false;
  }
}

function formatApiError(error) {
  const lines = [error?.message || String(error)];
  if (error?.details?.errors) {
    for (const item of error.details.errors) {
      lines.push(`${item.path}: ${item.message}`);
    }
  }
  return lines.join('\n');
}

function setServerSnapshot(project, revision, { preserveDraft = false } = {}) {
  const draft = preserveDraft && state.scriptDraftOnly ? state.project.scriptText : null;
  state.serverProject = clone(project);
  state.serverRevision = revision;
  if (draft != null) {
    state.project = { ...clone(project), scriptText: draft };
  } else {
    state.project = clone(project);
    state.scriptDraftOnly = false;
  }
}

function applyLoadedProject(payload) {
  state.apiOnline = true;
  state.apiError = null;
  state.ready = true;
  state.serverRevision = payload.revision;
  state.serverProject = clone(payload.project);
  state.project = clone(payload.project);
  state.scriptDraftOnly = false;
  state.scriptDirty = false;
  state.saveBlocked = false;
  state.saveError = null;
  state.saveState = 'saved';
  state.pendingRetry = null;
  state.lastSavedAt = new Date();
  state.conflict = null;
  state.editorDirty = false;
  state.pendingResplit = null;
  state.resplitStale = false;
  state.blindSession = false;
  state.blindQueue = [];
  state.blindIndex = 0;
  state.blindSubmitting = false;
  resetDemoState();
  state.attemptArm = 'B';
  ensureSelection();
  state.attemptShotId = state.selectedShotId;
  rememberLastProjectId(state.project.id);
}

function renderMigrationButton() {
  if (!dom.migrateButton) {
    return;
  }
  dom.migrateButton.hidden = !(state.ready && state.apiOnline && state.migrationAvailable);
}

function renderSaveStatus() {
  if (dom.apiChip) {
    dom.apiChip.textContent = state.apiOnline
      ? `本地 API · ${api.API_BASE}`
      : 'API 未连接';
    dom.apiChip.classList.toggle('is-offline', !state.apiOnline);
  }
  if (!dom.saveStatus) {
    return;
  }
  if (!state.apiOnline) {
    dom.saveStatus.textContent = state.apiError
      ? `API 未连接：${state.apiError}`
      : '正在连接本地 API…';
  } else if (!state.ready) {
    dom.saveStatus.textContent = '正在从本地 API 载入项目…';
  } else if (state.saveBlocked) {
    dom.saveStatus.textContent = `保存冲突：本地修改未写入 · 服务端 r${state.serverRevision}`;
  } else if (state.saveState === 'saving') {
    dom.saveStatus.textContent = `保存中… · 服务端 r${state.serverRevision}`;
  } else if (state.saveState === 'error') {
    dom.saveStatus.textContent = `保存失败：${state.saveError || '未知错误'} · 服务端 r${state.serverRevision}`;
  } else if (state.scriptDraftOnly) {
    dom.saveStatus.textContent = `其他修改已保存；剧本草稿待重拆写入 · 服务端 r${state.serverRevision}`;
  } else if (state.lastSavedAt) {
    dom.saveStatus.textContent = `已保存到本地 API · r${state.serverRevision} · ${formatTime(
      state.lastSavedAt
    )}`;
  } else {
    dom.saveStatus.textContent = state.ready
      ? `已从本地 API 载入 · 服务端 r${state.serverRevision}`
      : '等待 API';
  }
  if (dom.saveRetry) {
    const visible = !state.apiOnline || state.saveBlocked || state.saveState === 'error';
    dom.saveRetry.hidden = !visible;
    dom.saveRetry.textContent = state.saveBlocked ? '重新加载' : apiOrRetryLabel();
  }
  renderMigrationButton();
}

function apiOrRetryLabel() {
  return state.apiOnline ? '重试保存' : '重试连接';
}

function markSaveFailure(error) {
  state.saveError = error?.message || String(error);
  state.saveState = error?.code === 'revision_conflict' ? 'conflict' : 'error';
  renderSaveStatus();
}

function enqueueWrite(task) {
  const run = writeChain
    .catch(() => {})
    .then(async () => {
      if (!state.ready) {
        throw new api.ApiError({
          code: 'not_ready',
          message: '本地 API 尚未就绪，写操作未执行。'
        });
      }
      if (state.saveBlocked) {
        throw new api.ApiError({
          code: 'save_blocked',
          message: '存在未解决的保存冲突；请先重新加载服务端版本。'
        });
      }
      state.saveState = 'saving';
      state.saveError = null;
      renderSaveStatus();
      try {
        const result = await task();
        state.lastSavedAt = new Date();
        if (!state.saveBlocked) {
          state.saveState = 'saved';
        }
        state.saveError = null;
        state.pendingRetry = null;
        renderSaveStatus();
        return result;
      } catch (error) {
        markSaveFailure(error);
        throw error;
      }
    });
  writeChain = run.catch(() => {});
  return run;
}

function persist({ quiet = false } = {}) {
  if (!state.ready || !state.project.id) {
    return Promise.resolve(null);
  }
  const seq = ++state.localSeq;
  const run = enqueueWrite(async () => {
    const snapshot = clone(state.project);
    if (state.scriptDraftOnly && state.serverProject) {
      snapshot.scriptText = state.serverProject.scriptText;
    }
    const result = await api.putProject(snapshot.id, {
      expectedRevision: state.serverRevision,
      project: snapshot
    });
    state.serverProject = clone(result.project);
    state.serverRevision = result.revision;
    if (state.localSeq === seq && !state.scriptDraftOnly) {
      state.project = clone(result.project);
    }
    return result;
  });
  run.catch((error) => {
    if (error?.code === 'save_blocked') {
      return;
    }
    if (error?.code === 'network_error' || error?.code === 'timeout') {
      state.apiOnline = false;
      state.apiError = error.message;
      state.ready = false;
      state.pendingRetry = () => persist();
      renderSaveStatus();
    }
    if (error?.code === 'revision_conflict') {
      state.saveBlocked = true;
      state.saveState = 'conflict';
      state.saveError = error.message;
      renderSaveStatus();
      promptReloadAfterConflict(error);
      return;
    }
    if (!quiet) {
      toast(`保存失败：${formatApiError(error)}`, 'error', 7000);
    }
  });
  return run;
}

async function reloadFromServer(message = '已重新加载服务端最新项目。') {
  if (!state.project.id) {
    return;
  }
  const payload = await api.getProject(state.project.id);
  setServerSnapshot(payload.project, payload.revision);
  state.saveBlocked = false;
  state.saveState = 'saved';
  state.saveError = null;
  state.pendingRetry = null;
  state.lastSavedAt = new Date();
  state.scriptDirty = false;
  state.pendingResplit = null;
  state.resplitStale = false;
  state.conflict = null;
  state.editorDirty = false;
  state.blindSession = false;
  state.blindQueue = [];
  state.blindIndex = 0;
  state.blindSubmitting = false;
  resetDemoState();
  ensureSelection();
  renderAll();
  toast(message, 'info', 4600);
}

function promptReloadAfterConflict(error) {
  if (savePromptOpen) {
    return;
  }
  savePromptOpen = true;
  askConfirm({
    title: '保存被服务端拒绝',
    message:
      '服务端项目已有更新，你的最近一次修改未写入。为避免覆盖，请重新加载服务端最新版本；本页未保存的修改会丢失。',
    confirmLabel: '重新加载',
    danger: true
  })
    .then((confirmed) => {
      savePromptOpen = false;
      if (!confirmed) {
        toast('仍处于保存冲突状态；可点击顶部「重新加载」放弃本地修改。', 'error', 6000);
        renderSaveStatus();
        return;
      }
      reloadFromServer('已重新加载服务端最新版本，本地未保存修改已丢弃。').catch((reloadError) => {
        toast(`重新加载失败：${formatApiError(reloadError)}`, 'error', 6000);
      });
    })
    .catch(() => {
      savePromptOpen = false;
    });
}

async function reconnectForRetry() {
  await api.health();
  state.apiOnline = true;
  state.apiError = null;
  state.ready = true;
  state.saveState = state.pendingRetry ? 'error' : 'saved';
  state.saveError = state.pendingRetry ? '已重新连接，正在重试上次保存。' : null;
  renderSaveStatus();
}

async function handleSaveRetry() {
  if (!state.apiOnline) {
    try {
      await reconnectForRetry();
    } catch (error) {
      state.apiOnline = false;
      state.ready = false;
      state.apiError = error?.message || String(error);
      state.saveState = 'error';
      state.saveError = state.apiError;
      renderSaveStatus();
      toast(`仍无法连接本地 API：${formatApiError(error)}`, 'error', 6000);
      return;
    }
    const retry = state.pendingRetry;
    if (retry) {
      state.pendingRetry = null;
      try {
        await retry();
      } catch {
        // 具体错误已由保存状态与 toast 展示；失败时 pendingRetry 会重新登记。
      }
      return;
    }
    await bootstrap();
    return;
  }
  if (state.saveBlocked) {
    try {
      await reloadFromServer('已重新加载服务端最新版本。');
    } catch (error) {
      toast(`重新加载失败：${formatApiError(error)}`, 'error', 6000);
    }
    return;
  }
  persist();
}

async function bootstrap() {
  state.ready = false;
  state.apiOnline = false;
  state.apiError = null;
  state.saveState = 'connecting';
  state.saveError = null;
  renderSaveStatus();
  try {
    await api.health();
    state.apiOnline = true;
    state.saveState = 'loading';
    renderSaveStatus();
    const list = await api.listProjects();
    const lastId = readLastProjectId();
    const requestedId = new URLSearchParams(location.search).get('project');
    let selected =
      list.projects.find((item) => item.id === requestedId) ||
      list.projects.find((item) => item.id === lastId) ||
      list.projects[0] ||
      null;
    let payload;
    if (selected) {
      payload = await api.getProject(selected.id);
    } else {
      payload = await api.createProject({ name: '未命名项目' });
      selected = { id: payload.project.id };
    }
    applyLoadedProject(payload);
    state.migrationAvailable = hasOldLocalProject();
    renderAll();
    renderSaveStatus();
    toast(
      selected && list.projects.length > 0
        ? `已从本地 API 载入「${state.project.name}」。`
        : '已在本地 API 创建空白项目。',
      'success',
      4200
    );
  } catch (error) {
    state.ready = false;
    state.apiOnline = false;
    state.apiError = error?.message || String(error);
    state.saveState = 'error';
    state.saveError = state.apiError;
    renderAll();
    renderSaveStatus();
    toast(`API 未连接：${state.apiError}`, 'error', 8000);
  }
}

function invalidateResplitPreview({ notify = true } = {}) {
  if (!state.pendingResplit) {
    return false;
  }
  state.pendingResplit = null;
  state.resplitStale = true;
  if (dom.resplitPreview) {
    dom.resplitPreview.hidden = true;
    dom.resplitPreview.innerHTML = '';
  }
  if (notify) {
    toast('项目已变化，原重拆预览已失效，请重新预览后再应用。', 'info', 4600);
  }
  return true;
}

function flushScript({ silentResplitInvalidation = false } = {}) {
  if (scriptSaveTimer) {
    clearTimeout(scriptSaveTimer);
    scriptSaveTimer = null;
  }
  const value = dom.scriptInput.value;
  if (value === state.project.scriptText) {
    state.scriptDraftOnly =
      state.project.shots.length > 0 &&
      Boolean(state.serverProject) &&
      state.project.scriptText !== state.serverProject.scriptText;
    return false;
  }
  const result = setScriptText(state.project, value, { now: nowIso() });
  if (!result.ok) {
    return false;
  }
  state.project = result.project;
  state.scriptDraftOnly =
    state.project.shots.length > 0 &&
    Boolean(state.serverProject) &&
    state.project.scriptText !== state.serverProject.scriptText;
  invalidateResplitPreview({ notify: !silentResplitInvalidation });
  if (state.scriptDraftOnly) {
    renderSaveStatus();
  } else {
    persist();
  }
  return true;
}

/* ---------------- 顶部与导航 ---------------- */

function renderHeader() {
  if (document.activeElement !== dom.projectName) {
    dom.projectName.value = state.project.name;
  }
  const targets = getTargetShotIds(state.project);
  dom.projectMeta.innerHTML = [
    `<span class="meta-chip">${state.project.shots.length} 镜</span>`,
    `<span class="meta-chip">服务端 r${state.serverRevision ?? '—'}</span>`,
    `<span class="meta-chip">rules r${state.project.rules.revision}</span>`,
    `<span class="meta-chip">已评 ${state.project.reviews.length} / ${state.project.attempts.length} 条</span>`,
    `<span class="meta-chip">目标 ${targets.length} 镜</span>`
  ].join('');
  renderSaveStatus();
}

function renderTabs() {
  document.querySelectorAll('.tab').forEach((tab) => {
    const active = tab.dataset.tab === state.activeView;
    tab.classList.toggle('is-active', active);
    tab.setAttribute('aria-selected', String(active));
  });
  dom.viewScript.hidden = state.activeView !== 'script';
  dom.viewShots.hidden = state.activeView !== 'shots';
  dom.viewReview.hidden = state.activeView !== 'review';
}

function switchView(view) {
  if (!['script', 'shots', 'review'].includes(view)) {
    return;
  }
  state.activeView = view;
  renderTabs();
  if (view === 'script') {
    renderScriptView();
  } else if (view === 'shots') {
    renderShotList();
    if (!dom.editorPanel.querySelector('#shot-form')) {
      renderShotEditor();
    }
    renderPacket();
  } else if (view === 'review') {
    if (!state.blindSession) {
      renderReviewView();
    }
  }
}

/* ---------------- 剧本与拆镜 ---------------- */

function renderScriptView() {
  if (document.activeElement !== dom.scriptInput) {
    dom.scriptInput.value = state.project.scriptText;
  }
  dom.scriptCount.textContent = `${dom.scriptInput.value.length} 字`;
  dom.scriptHint.textContent = state.scriptDraftOnly
    ? '已有镜头时，剧本草稿只保留在本页；请先预览并应用重拆，才会写入本地 API。'
    : state.resplitStale
      ? state.scriptDirty
        ? '剧本有未拆镜修改，且原重拆预览已失效；请重新预览拆镜。'
        : '项目已变化，原重拆预览已失效；请点击「重新拆镜（先预览）」重新预览。'
      : state.scriptDirty
        ? '剧本有未拆镜修改，建议重新预览拆镜。'
        : state.project.shots.length > 0
          ? '可随时整本重拆；重拆会先给出预览，不会静默丢弃编辑。'
          : '支持场标题、空行段落与句末标点；复制粘贴即可开始。';

  const splitButton = document.querySelector('#btn-split');
  if (splitButton) {
    splitButton.disabled = state.resplitBusy;
    splitButton.textContent = state.resplitBusy
      ? '处理中…'
      : state.project.shots.length > 0
        ? '重新拆镜（先预览）'
        : '整本拆镜';
  }

  dom.shotCountChip.textContent = `${state.project.shots.length} 镜`;
  renderSceneSummary();
  renderScriptShotList();
  renderSplitWarnings();

  if (state.pendingResplit) {
    renderResplitPreview();
  } else {
    dom.resplitPreview.hidden = true;
    dom.resplitPreview.innerHTML = '';
  }

  const gotoButton = document.querySelector('[data-action="goto-shots"]');
  if (gotoButton) {
    gotoButton.disabled = state.project.shots.length === 0;
  }
}

function renderSceneSummary() {
  if (state.project.shots.length === 0) {
    dom.splitSummary.innerHTML = '';
    return;
  }
  const groups = new Map();
  for (const shot of state.project.shots) {
    const key = shot.sceneLabel || '未标注场景';
    groups.set(key, (groups.get(key) || 0) + 1);
  }
  dom.splitSummary.innerHTML = [...groups.entries()]
    .map(
      ([label, count]) =>
        `<span class="scene-chip">${esc(label)} <b>${count}</b> 镜</span>`
    )
    .join('');
}

function renderScriptShotList() {
  if (state.project.shots.length === 0) {
    dom.scriptShotList.innerHTML = `
      <div class="empty-state">
        <h3>还没有镜头</h3>
        <p>粘贴剧本后点击「整本拆镜」。拆出的每个镜头都可以单独编辑、锁定和重抽。</p>
      </div>`;
    return;
  }
  dom.scriptShotList.innerHTML = state.project.shots
    .map((shot, index) => {
      const locked = shot.lockedFields.length
        ? `<span class="mini-chip accent">锁定 ${shot.lockedFields.length}</span>`
        : '';
      return `
        <button class="script-shot" type="button" data-action="open-shot" data-shot-id="${esc(shot.id)}">
          <span class="script-shot-index">${String(index + 1).padStart(2, '0')}</span>
          <span>
            <span class="script-shot-title">${esc(shot.title)}</span>
            <span class="script-shot-quote">${esc(shot.source.quote)}</span>
            <span class="script-shot-meta">
              <span>${esc(shot.fields.framing)}</span>
              <span>${esc(shot.fields.camera)}</span>
              <span>${shot.fields.durationSec} 秒</span>
              <span>源 ${shot.source.start}–${shot.source.end}</span>
              ${locked}
            </span>
          </span>
        </button>`;
    })
    .join('');
}

function renderSplitWarnings() {
  if (state.splitWarnings.length === 0) {
    dom.splitWarnings.innerHTML = '';
    return;
  }
  dom.splitWarnings.innerHTML = state.splitWarnings
    .map((warning) => `<div class="warning-item">${esc(warning)}</div>`)
    .join('');
}

function renderResplitPreview() {
  const preview = state.pendingResplit;
  if (!preview) {
    dom.resplitPreview.hidden = true;
    return;
  }
  const kindLabel = { keep: '保留', add: '新增', remove: '移除' };
  const items = preview.items
    .map((item) => {
      const label = kindLabel[item.kind] || item.kind;
      let extra = '';
      if (item.kind === 'remove') {
        const details = [];
        if (item.edited) {
          details.push('含既有编辑');
        }
        if (item.attemptCount > 0) {
          details.push(`${item.attemptCount} 条样例`);
        }
        if (item.reviewCount > 0) {
          details.push(`${item.reviewCount} 条盲评`);
        }
        extra = details.length > 0 ? `（${details.join(' · ')}）` : '';
      } else if (item.sourceChanged) {
        extra = '（原文位置已更新）';
      }
      const title = item.title || item.previousTitle || item.existingId || '';
      return `<div class="resplit-item resplit-item-${item.kind}">
        <span class="resplit-tag">${label}</span>
        <span>${esc(title)}${esc(extra)}</span>
      </div>`;
    })
    .join('');
  const removedAttempts = preview.counts.removedAttempts ?? 0;
  const removedReviews = preview.counts.removedReviews ?? 0;
  const warning = preview.requiresConfirmation
    ? `<div class="warning-item error">有 ${preview.counts.remove} 个镜头无法匹配到新结构，应用后将被移除；其 ${removedAttempts} 条样片和 ${removedReviews} 条盲评记录也会一并删除。请确认这些内容可以放弃，或先返回调整剧本。</div>`
    : '';
  const busyAttr = state.resplitBusy ? 'disabled' : '';
  const applyLabel = state.resplitBusy
    ? '应用中…'
    : preview.requiresConfirmation
      ? '确认移除并应用重拆'
      : '应用重拆';
  dom.resplitPreview.hidden = false;
  dom.resplitPreview.dataset.previewToken = preview.token || '';
  dom.resplitPreview.innerHTML = `
    <h3>重拆预览</h3>
    <div class="resplit-counts">
      <span>保留 <b>${preview.counts.keep}</b></span>
      <span>新增 <b>${preview.counts.add}</b></span>
      <span>移除 <b>${preview.counts.remove}</b></span>
      <span>连带样例 <b>${removedAttempts}</b></span>
      <span>连带盲评 <b>${removedReviews}</b></span>
    </div>
    ${warning}
    <div class="resplit-items">${items || '<span class="hint">没有结构变化。</span>'}</div>
    <div class="resplit-actions">
      <button class="btn primary small" type="button" data-action="apply-resplit" ${busyAttr}>
        ${applyLabel}
      </button>
      <button class="btn ghost small" type="button" data-action="cancel-resplit" ${busyAttr}>取消</button>
    </div>`;
}

async function doSplit() {
  if (state.resplitBusy) {
    return;
  }
  state.resplitBusy = true;
  const splitButton = document.querySelector('#btn-split');
  if (splitButton) {
    splitButton.disabled = true;
    splitButton.textContent = '处理中…';
  }
  try {
    flushScript({ silentResplitInvalidation: true });
    const script = dom.scriptInput.value;
    if (!script.trim()) {
      toast('剧本为空，无法拆镜。', 'error');
      return;
    }
    if (state.project.shots.length === 0) {
      const response = await enqueueWrite(() =>
        api.splitProject(state.project.id, {
          expectedRevision: state.serverRevision,
          scriptText: script
        })
      );
      setServerSnapshot(response.project, response.revision);
      state.splitWarnings = response.warnings || [];
      if (state.project.shots.length === 0) {
        state.scriptDirty = false;
        state.resplitStale = false;
        renderAll();
        toast('没有拆出镜头，请检查剧本是否包含正文。', 'error');
        return;
      }
      const firstShot = state.project.shots[0];
      state.selectedShotId = firstShot.id;
      state.attemptShotId = firstShot.id;
      state.editorBaseRevision = firstShot.revision;
      state.editorDirty = false;
      state.scriptDirty = false;
      state.pendingResplit = null;
      state.resplitStale = false;
      renderAll();
      toast(
        `已拆出 ${state.project.shots.length} 个镜头并写入本地 API，可进入镜头工作台检查。`,
        'success'
      );
      return;
    }

    const result = previewResplit(state.project, { now: nowIso() });
    if (!result.ok) {
      toast(result.message || '重拆预览失败。', 'error');
      return;
    }
    state.pendingResplit = result.preview;
    state.splitWarnings = result.preview.warnings || [];
    state.scriptDirty = false;
    state.resplitStale = false;
    renderSaveStatus();
    toast('已生成重拆预览，请确认保留 / 新增 / 移除项。', 'info', 4200);
  } catch (error) {
    if (error?.code === 'network_error' || error?.code === 'timeout') {
      state.apiOnline = false;
      state.apiError = error.message;
      state.ready = false;
      renderSaveStatus();
    }
    toast(`拆镜失败：${formatApiError(error)}`, 'error', 6500);
  } finally {
    state.resplitBusy = false;
    renderScriptView();
    if (state.pendingResplit) {
      dom.resplitPreview.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    }
  }
}

async function doApplyResplit() {
  if (state.resplitBusy) {
    return;
  }
  if (!state.pendingResplit) {
    toast('没有待应用的重拆预览，请先重新预览。', 'info');
    return;
  }
  state.resplitBusy = true;
  renderResplitPreview();
  try {
    flushScript({ silentResplitInvalidation: true });
    if (!state.pendingResplit) {
      toast('剧本已更新，原重拆预览已失效。请重新预览并确认后再应用。', 'error', 5200);
      return;
    }
    const token = state.pendingResplit.token;
    const result = applyResplit(state.project, {
      now: nowIso(),
      confirmRemove: true,
      expectedPreviewToken: token
    });
    if (!result.ok) {
      if (
        result.code === 'stale-preview' ||
        result.code === 'needs-confirmation' ||
        result.code === 'missing-preview-token'
      ) {
        state.pendingResplit = result.preview || null;
        if (result.preview) {
          state.splitWarnings = result.preview.warnings || [];
          state.scriptDirty = false;
          state.resplitStale = false;
        } else {
          state.resplitStale = true;
        }
        toast(
          result.code === 'stale-preview'
            ? '项目已变化，原重拆预览已失效；已按最新数据刷新预览，请重新确认。'
            : result.message,
          'error',
          5600
        );
        return;
      }
      toast(result.message || '应用重拆失败。', 'error', 5600);
      return;
    }
    state.project = result.project;
    state.pendingResplit = null;
    state.splitWarnings = result.report.warnings || [];
    state.scriptDirty = false;
    state.resplitStale = false;
    state.scriptDraftOnly = false;
    ensureSelection();
    renderAll();
    try {
      await persist();
    } catch {
      toast('重拆已应用到本页，但写入本地 API 失败；请按顶部提示重试或重新加载。', 'error', 6500);
      return;
    }
    toast(
      `重拆完成并已写入本地 API：保留 ${result.report.kept}，新增 ${result.report.added}，移除 ${result.report.removed}；同时清理 ${result.report.removedAttempts} 条样例、${result.report.removedReviews} 条盲评。`,
      'success',
      5600
    );
  } finally {
    state.resplitBusy = false;
    renderScriptView();
  }
}

async function doLoadSample() {
  const hasContent = state.project.scriptText.trim() || state.project.shots.length > 0;
  if (hasContent) {
    const confirmed = await askConfirm({
      title: '载入样例剧本',
      message:
        '将用内置样例覆盖当前剧本原文。已有镜头不会自动删除；如需同步结构，请之后点击「重新拆镜（先预览）」。',
      confirmLabel: '载入样例'
    });
    if (!confirmed) {
      return;
    }
  }
  const result = setScriptText(state.project, SAMPLE_SCRIPT, { now: nowIso() });
  if (!result.ok) {
    toast(result.message, 'error');
    return;
  }
  state.project = result.project;
  state.scriptDraftOnly =
    state.project.shots.length > 0 &&
    Boolean(state.serverProject) &&
    state.project.scriptText !== state.serverProject.scriptText;
  invalidateResplitPreview();
  state.scriptDirty = true;
  if (state.scriptDraftOnly) {
    renderSaveStatus();
  } else {
    persist();
  }
  renderScriptView();
  toast('样例剧本已载入，点击「重新拆镜（先预览）」生成镜头。', 'success');
}

/* ---------------- 镜头列表 ---------------- */

function renderShotList() {
  const query = dom.shotSearch.value.trim().toLowerCase();
  const shots = state.project.shots.filter((shot) => {
    if (!query) {
      return true;
    }
    return [shot.title, shot.sceneLabel, shot.source.quote, shot.fields.subject]
      .join(' ')
      .toLowerCase()
      .includes(query);
  });
  dom.shotListCount.textContent = query
    ? `${shots.length}/${state.project.shots.length}`
    : String(state.project.shots.length);

  if (state.project.shots.length === 0) {
    dom.shotList.innerHTML = '<div class="empty-state"><p>还没有镜头，请先在「剧本与拆镜」生成。</p></div>';
    return;
  }
  if (shots.length === 0) {
    dom.shotList.innerHTML = '<div class="empty-state"><p>没有匹配的镜头。</p></div>';
    return;
  }
  dom.shotList.innerHTML = shots
    .map((shot) => {
      const active = shot.id === state.selectedShotId;
      const lockText = shot.lockedFields.length ? `锁 ${shot.lockedFields.length}` : '';
      return `
        <button class="shot-item ${active ? 'is-active' : ''}" type="button"
          data-action="select-shot" data-shot-id="${esc(shot.id)}">
          <span class="shot-item-head">
            <span class="shot-item-title">${esc(shot.title)}</span>
            <span class="shot-rev">r${shot.revision}</span>
          </span>
          <span class="shot-item-meta">
            <span>${esc(shot.sceneLabel || '未标注场景')}</span>
            ${lockText ? `<span class="mini-chip accent">${lockText}</span>` : ''}
            <span>${esc(shot.fields.framing)}</span>
          </span>
        </button>`;
    })
    .join('');
}

async function selectShot(shotId) {
  if (!shotId || shotId === state.selectedShotId) {
    return true;
  }
  if (state.editorDirty) {
    const confirmed = await askConfirm({
      title: '切换镜头',
      message: '当前镜头有尚未保存的表单修改，切换后会丢失。继续切换？',
      confirmLabel: '放弃修改并切换',
      danger: true
    });
    if (!confirmed) {
      return false;
    }
  }
  state.selectedShotId = shotId;
  state.editorDirty = false;
  state.conflict = null;
  renderShotList();
  renderShotEditor();
  renderPacket();
  return true;
}

/* ---------------- 镜头编辑器 ---------------- */

function renderShotEditor() {
  const shot = currentShot();
  if (!shot) {
    state.editorBaseRevision = null;
    dom.editorPanel.innerHTML = `
      <div class="editor-empty">
        <h3>请选择镜头</h3>
        <p>先在「剧本与拆镜」生成镜头，或从左侧列表选择一个镜头开始编辑。</p>
      </div>`;
    return;
  }
  state.editorBaseRevision = shot.revision;
  state.editorDirty = false;
  state.conflict = null;

  const fieldRows = FIELD_DEFS.map((definition) => {
    const locked = shot.lockedFields.includes(definition.key);
    const spanTwo =
      definition.type === 'textarea' || definition.key === 'subject' ? ' span-2' : '';
    return `
      <div class="field-row${spanTwo}${locked ? ' is-locked' : ''}" data-field-row="${definition.key}">
        <div class="field-label">
          <span>${esc(definition.label)}</span>
          <button type="button" class="lock-toggle" data-action="toggle-lock"
            data-lock="${definition.key}" aria-pressed="${locked}">
            ${locked ? '已锁定' : '锁定'}
          </button>
        </div>
        ${renderFieldControl(definition, shot.fields[definition.key])}
        <p class="field-hint">${esc(definition.hint)}</p>
      </div>`;
  }).join('');

  const checkRows = shot.checks
    .map(
      (check) => `
      <div class="check-row" data-check-id="${esc(check.id)}">
        <input class="check-label" type="text" value="${esc(check.label)}" maxlength="80"
          aria-label="验收 check 描述" />
        <button type="button" class="remove-check" data-action="remove-check">移除</button>
      </div>`
    )
    .join('');

  const assetRows =
    state.project.assets.length > 0
      ? state.project.assets
          .map((asset) => {
            const checked = shot.referenceIds.includes(asset.id);
            return `
              <label class="asset-item">
                <input class="ref-checkbox" type="checkbox" value="${esc(asset.id)}" ${checked ? 'checked' : ''} />
                <span class="asset-name">${esc(asset.name)}</span>
                ${asset.value ? `<span class="asset-value">${esc(asset.value)}</span>` : ''}
              </label>`;
          })
          .join('')
      : '<p class="hint">还没有参考资产。可在下方新建，仅本镜勾选的资产会进入 packet。</p>';

  const history = shot.history
    .slice()
    .reverse()
    .map(
      (entry) => `
      <li class="history-item">
        <b>r${entry.revision}</b>
        <span>${esc(entry.reason)}</span>
        <span>${esc(formatTime(entry.changedAt))}</span>
        <span>主体：${esc(entry.fields.subject || '—')}</span>
      </li>`
    )
    .join('');

  dom.editorPanel.innerHTML = `
    <form id="shot-form" class="shot-form" novalidate>
      <div class="editor-head">
        <div>
          <p class="eyebrow">${esc(shot.sceneLabel || '未标注场景')}</p>
          <h2>${esc(shot.title)}</h2>
          <span class="hint">revision r${shot.revision} · ${esc(
            STATUS_LABELS[shot.status] || shot.status
          )} · 原文 ${shot.source.start}–${shot.source.end}</span>
        </div>
        <div class="editor-head-actions">
          <span class="status-label">锁定 ${shot.lockedFields.length} 项</span>
          <button class="btn warn small" type="button" data-action="reroll">
            重抽未锁定字段
          </button>
        </div>
      </div>
      <div id="editor-conflict"></div>

      <label class="field-title">
        <span>镜头标题</span>
        <input id="shot-title-input" type="text" maxlength="80" value="${esc(shot.title)}" />
      </label>

      <div class="field-grid">${fieldRows}</div>

      <div class="checks-block">
        <div class="block-head">
          <h3>验收 checks（盲评逐项判定）</h3>
          <button class="btn ghost small" type="button" data-action="add-check">新增 check</button>
        </div>
        <div class="checks-list">${checkRows}</div>
      </div>

      <div class="assets-block">
        <div class="block-head">
          <h3>参考资产</h3>
          <span class="hint">仅勾选项进入本镜 packet</span>
        </div>
        <div class="asset-list">${assetRows}</div>
        <div class="asset-add">
          <input id="new-asset-name" type="text" maxlength="60" placeholder="资产名称，如角色定妆照" />
          <input id="new-asset-value" type="text" maxlength="200" placeholder="URL 或项目内相对路径（可空）" />
          <button class="btn ghost small" type="button" data-action="add-asset">新建并关联</button>
        </div>
      </div>

      <details class="history-block">
        <summary>版本历史（${shot.history.length} 条，保留旧版本字段）</summary>
        <ol class="history-list">${history}</ol>
      </details>

      <div class="form-footer">
        <span class="hint">保存会写入 revision r${shot.revision + 1} 并保留旧字段；锁定项在重抽/重拆时保持原值。</span>
        <button class="btn primary" type="submit">保存镜头（r${shot.revision} → r${
          shot.revision + 1
        }）</button>
      </div>
    </form>`;
}

function renderFieldControl(definition, value) {
  const common = `class="field-input" data-field="${definition.key}"`;
  if (definition.type === 'select') {
    const options = definition.options
      .map(
        (option) =>
          `<option value="${esc(option)}" ${option === value ? 'selected' : ''}>${esc(
            option
          )}</option>`
      )
      .join('');
    return `<select ${common}>${options}</select>`;
  }
  if (definition.type === 'textarea') {
    const rows = definition.key === 'notes' || definition.key === 'negative' ? 2 : 3;
    return `<textarea ${common} rows="${rows}">${esc(value ?? '')}</textarea>`;
  }
  if (definition.type === 'number') {
    return `<input ${common} type="number" min="${definition.min}" max="${definition.max}" step="1" value="${esc(
      value
    )}" />`;
  }
  return `<input ${common} type="text" value="${esc(value ?? '')}" placeholder="${esc(
    definition.placeholder || ''
  )}" />`;
}

function collectShotForm() {
  const form = document.querySelector('#shot-form');
  if (!form) {
    return null;
  }
  const fields = {};
  for (const definition of FIELD_DEFS) {
    const input = form.querySelector(`[data-field="${definition.key}"]`);
    if (!input) {
      continue;
    }
    if (definition.type === 'number') {
      const raw = input.value.trim();
      fields[definition.key] = raw === '' ? Number.NaN : Number(raw);
    } else {
      fields[definition.key] = input.value;
    }
  }
  const checks = [...form.querySelectorAll('.check-row')].map((row) => ({
    id: row.dataset.checkId,
    label: row.querySelector('.check-label').value
  }));
  const lockedFields = [...form.querySelectorAll('.lock-toggle[aria-pressed="true"]')].map(
    (button) => button.dataset.lock
  );
  const referenceIds = [...form.querySelectorAll('.ref-checkbox:checked')].map(
    (checkbox) => checkbox.value
  );
  const title = form.querySelector('#shot-title-input').value;
  return { fields, checks, lockedFields, referenceIds, title };
}

function showConflict(conflict) {
  state.conflict = {
    shotId: conflict.shotId,
    actualRevision: conflict.actualRevision
  };
  const target = document.querySelector('#editor-conflict');
  if (!target) {
    toast(conflict.message || '保存冲突。', 'error');
    return;
  }
  const differences = conflict.differences || [];
  const rows =
    differences.length > 0
      ? differences
          .map(
            (item) => `
            <tr>
              <td>${esc(fieldLabel(item.key))}</td>
              <td>${esc(item.before)}</td>
              <td>${esc(item.after)}</td>
            </tr>`
          )
          .join('')
      : '<tr><td colspan="3">字段值无差异，可能只有锁定项 / checks / 标题发生变化。</td></tr>';
  target.innerHTML = `
    <div class="conflict-box">
      <h3>保存冲突：镜头已在他处更新</h3>
      <p>你基于 revision ${conflict.expectedRevision}，当前已是 revision ${conflict.actualRevision}。系统已拒绝覆盖，请对照后选择重新加载或明确覆盖。</p>
      <table class="conflict-table">
        <thead><tr><th>字段</th><th>当前已保存值</th><th>你的表单值</th></tr></thead>
        <tbody>${rows}</tbody>
      </table>
      <div class="conflict-actions">
        <button class="btn ghost small" type="button" data-action="reload-shot">重新加载最新版本</button>
        <button class="btn danger small" type="button" data-action="force-save">以最新 revision 覆盖保存</button>
      </div>
    </div>`;
  toast('检测到 revision 冲突，已阻止覆盖。', 'error', 5200);
}

function reportApiOffline(error) {
  if (error?.code !== 'network_error' && error?.code !== 'timeout') {
    return false;
  }
  state.apiOnline = false;
  state.apiError = error.message;
  state.ready = false;
  renderSaveStatus();
  return true;
}

function showApiShotConflict(error, shotId) {
  const details = error.details || {};
  state.saveState = 'saved';
  state.saveError = null;
  showConflict({
    shotId,
    expectedRevision: details.expectedShotRevision ?? details.expectedRevision,
    actualRevision: details.actualShotRevision ?? details.actualRevision,
    differences: [],
    message: error.message
  });
  renderSaveStatus();
}

function handleShotWriteFailure(error, shotId, retry) {
  if (reportApiOffline(error)) {
    state.pendingRetry = retry || (() => handleSaveShot());
    toast(`API 未连接：${error.message}`, 'error', 6500);
    return;
  }
  if (error?.code === 'revision_conflict') {
    const details = error.details || {};
    if (Number.isInteger(details.actualShotRevision)) {
      showApiShotConflict(error, shotId);
      return;
    }
    state.saveBlocked = true;
    state.saveState = 'conflict';
    state.saveError = error.message;
    renderSaveStatus();
    promptReloadAfterConflict(error);
    return;
  }
  if (error?.code === 'save_blocked') {
    toast('存在未解决的保存冲突，请先重新加载服务端版本。', 'error', 5200);
    return;
  }
  renderSaveStatus();
  toast(`镜头写入失败：${formatApiError(error)}`, 'error', 6500);
}

function applyShotResponse(payload) {
  setServerSnapshot(payload.project, payload.revision, { preserveDraft: true });
  state.editorBaseRevision = payload.shot.revision;
  state.editorDirty = false;
  state.conflict = null;
  state.saveBlocked = false;
  state.saveState = 'saved';
  state.saveError = null;
  state.lastSavedAt = new Date();
  invalidateResplitPreview({ notify: false });
}

function validateShotPatch(shot, patch) {
  const result = updateShot(clone(state.project), shot.id, patch, {
    expectedRevision: state.editorBaseRevision ?? shot.revision,
    now: nowIso()
  });
  if (result.ok) {
    return true;
  }
  if (result.code === 'revision-conflict') {
    showConflict(result.conflict);
  } else {
    toast(result.message, 'error', 5200);
  }
  return false;
}

async function handleSaveShot() {
  const shot = currentShot();
  const patch = collectShotForm();
  if (!shot || !patch) {
    return;
  }
  if (!validateShotPatch(shot, patch)) {
    return;
  }
  try {
    const response = await enqueueWrite(() =>
      api.updateShot(state.project.id, shot.id, {
        expectedRevision: state.serverRevision,
        expectedShotRevision: state.editorBaseRevision ?? shot.revision,
        patch
      })
    );
    applyShotResponse(response);
    renderAll();
    toast(`镜头已保存到本地 API，revision r${response.shot.revision}。`, 'success');
  } catch (error) {
    handleShotWriteFailure(error, shot.id, () => handleSaveShot());
  }
}

async function doForceSave() {
  const shot = currentShot();
  const patch = collectShotForm();
  if (!shot || !patch || !state.conflict) {
    return;
  }
  try {
    const response = await enqueueWrite(() =>
      api.updateShot(state.project.id, shot.id, {
        expectedRevision: state.serverRevision,
        expectedShotRevision: state.conflict.actualRevision,
        patch
      })
    );
    applyShotResponse(response);
    renderAll();
    toast(`已按最新 revision 覆盖保存为 r${response.shot.revision}。`, 'success');
  } catch (error) {
    handleShotWriteFailure(error, shot.id, () => doForceSave());
  }
}

async function doReloadShot() {
  const shotId = state.selectedShotId;
  if (!shotId) {
    return;
  }
  await writeChain.catch(() => {});
  try {
    const payload = await api.getProject(state.project.id);
    setServerSnapshot(payload.project, payload.revision, { preserveDraft: true });
    const shot = getShot(state.project, shotId);
    state.editorBaseRevision = shot?.revision ?? null;
    state.conflict = null;
    state.editorDirty = false;
    state.saveBlocked = false;
    state.saveState = 'saved';
    state.saveError = null;
    renderAll();
    toast('已从本地 API 重新加载镜头最新版本。', 'info');
  } catch (error) {
    if (!reportApiOffline(error)) {
      toast(`重新加载镜头失败：${formatApiError(error)}`, 'error', 6000);
    }
  }
}

async function doReroll() {
  const shot = currentShot();
  const patch = collectShotForm();
  if (!shot || !patch) {
    return;
  }
  const unlocked = FIELD_KEYS.length - patch.lockedFields.length;
  if (unlocked <= 0) {
    toast('所有字段都已锁定，无法重抽。请先解锁至少一个字段。', 'error');
    return;
  }
  if (!validateShotPatch(shot, patch)) {
    return;
  }
  const confirmed = await askConfirm({
    title: '重抽未锁定字段',
    message: `当前表单会由本地 API 原子保存，然后基于原文重抽 ${unlocked} 个未锁定字段；已锁定的 ${patch.lockedFields.length} 个字段保持原值。其他镜头不受影响。`,
    confirmLabel: '保存并重抽'
  });
  if (!confirmed) {
    return;
  }

  try {
    const response = await enqueueWrite(() =>
      api.rerollShot(state.project.id, shot.id, {
        expectedRevision: state.serverRevision,
        expectedShotRevision: state.editorBaseRevision ?? shot.revision,
        patch
      })
    );
    applyShotResponse(response);
    renderAll();
    const changedLabels = response.changedFields
      .slice(0, 4)
      .map((item) => fieldLabel(item.key))
      .join('、');
    toast(
      `已重抽并写入本地 API：r${response.shot.revision}，变化字段：${changedLabels}${
        response.changedFields.length > 4 ? ' 等' : ''
      }。`,
      'success',
      5200
    );
  } catch (error) {
    handleShotWriteFailure(error, shot.id, () => doReroll());
  }
}

function doAddCheck() {
  const list = document.querySelector('.checks-list');
  if (!list) {
    return;
  }
  const id = createId('check');
  const row = document.createElement('div');
  row.className = 'check-row';
  row.dataset.checkId = id;
  row.innerHTML = `
    <input class="check-label" type="text" value="" maxlength="80" placeholder="描述一个可人工观察的通过条件" aria-label="验收 check 描述" />
    <button type="button" class="remove-check" data-action="remove-check">移除</button>`;
  list.appendChild(row);
  row.querySelector('input').focus();
  state.editorDirty = true;
}

function doRemoveCheck(button) {
  const row = button.closest('.check-row');
  const list = document.querySelector('.checks-list');
  if (!row || !list) {
    return;
  }
  if (list.querySelectorAll('.check-row').length <= 1) {
    toast('至少保留一条 check。', 'error');
    return;
  }
  row.remove();
  state.editorDirty = true;
}

async function doAddAsset() {
  const shot = currentShot();
  if (!shot) {
    return;
  }
  const name = document.querySelector('#new-asset-name')?.value.trim() || '';
  const value = document.querySelector('#new-asset-value')?.value.trim() || '';
  if (!name) {
    toast('请填写参考资产名称。', 'error');
    return;
  }
  const assetResult = addAsset(state.project, { name, value, now: nowIso() });
  if (!assetResult.ok) {
    toast(assetResult.message, 'error');
    return;
  }
  state.project = assetResult.project;
  invalidateResplitPreview();
  const patch = collectShotForm();
  const checked = patch ? [...patch.referenceIds] : [];
  if (!checked.includes(assetResult.asset.id)) {
    checked.push(assetResult.asset.id);
  }
  const result = updateShot(
    state.project,
    shot.id,
    { ...patch, referenceIds: checked },
    { expectedRevision: state.editorBaseRevision ?? shot.revision, now: nowIso() }
  );
  if (!result.ok) {
    persist();
    renderHeader();
    if (result.code === 'revision-conflict') {
      showConflict(result.conflict);
    } else {
      toast(result.message, 'error');
    }
    return;
  }
  state.project = result.project;
  state.editorBaseRevision = result.shot.revision;
  state.editorDirty = false;
  invalidateResplitPreview();
  persist();
  renderAll();
  toast(`参考资产已创建并关联到本镜（r${result.shot.revision}）。`, 'success');
}

/* ---------------- packet ---------------- */

function compileForSelected() {
  const shot = currentShot();
  if (!shot) {
    return null;
  }
  try {
    return compilePacket(state.project, shot);
  } catch (error) {
    return { error };
  }
}

function renderPacket() {
  const shot = currentShot();
  if (!shot) {
    dom.packetPanel.innerHTML = `
      <div class="packet-head"><div><p class="eyebrow">MODEL INPUT</p><h2>模型输入 packet</h2></div></div>
      <div class="packet-empty">选择镜头后查看可复制的 JSON。</div>`;
    return;
  }
  const packet = compileForSelected();
  if (!packet || packet.error) {
    dom.packetPanel.innerHTML = `
      <div class="packet-head"><div><p class="eyebrow">MODEL INPUT</p><h2>模型输入 packet</h2></div></div>
      <div class="warning-item error">编译失败：${esc(packet?.error?.message || '未知错误')}</div>`;
    return;
  }
  const warnings = packet.warnings
    .map((warning) => `<div class="warning-item">${esc(warning)}</div>`)
    .join('');
  const parameterSummary = formatPacketParameters(packet);
  dom.packetPanel.innerHTML = `
    <div class="packet-head">
      <div>
        <p class="eyebrow">MODEL INPUT</p>
        <h2>模型输入 packet</h2>
      </div>
      <span class="chip">r${packet.shotRevision}</span>
    </div>
    <div class="packet-meta">
      <span class="mini-chip">profile ${esc(packet.profileId)} v${
        packet.parameters.profileVersion
      }</span>
      <span class="mini-chip">rules r${packet.rulesRevision}</span>
      <span class="mini-chip">${packet.referenceIds.length} 个参考资产</span>
      <span class="mini-chip ${packet.warnings.length ? 'accent' : ''}">${packet.warnings.length} 条警告</span>
    </div>
    ${
      parameterSummary
        ? `<div class="packet-parameters">
      <span class="packet-parameters-label">prompt 参数</span>
      <span class="mini-chip accent">${esc(parameterSummary)}</span>
    </div>`
        : ''
    }
    <div class="packet-actions">
      <button class="btn ghost small" type="button" data-action="copy-packet">复制 JSON</button>
      <button class="btn ghost small" type="button" data-action="download-packet">下载 JSON</button>
      <button class="btn ghost small" type="button" data-action="copy-prompt">复制 prompt</button>
    </div>
    <p class="hint">prompt 只含画面内容；时长、画幅与 profile 版本请按上方参数在模型中设置。packet 基于已保存的 r${shot.revision}，表单中未保存的修改不会进入此处。</p>
    ${warnings}
    <pre class="packet-json">${esc(packetToJson(packet))}</pre>`;
}

function doCopyPacket() {
  const packet = compileForSelected();
  if (!packet || packet.error) {
    toast('packet 编译失败，无法复制。', 'error');
    return;
  }
  copyText(packetToJson(packet));
}

function doDownloadPacket() {
  const packet = compileForSelected();
  if (!packet || packet.error) {
    toast('packet 编译失败，无法下载。', 'error');
    return;
  }
  downloadText(packetToJson(packet), packetFileName(packet), 'application/json');
  toast('packet JSON 已开始下载。', 'success');
}

function doCopyPrompt() {
  const packet = compileForSelected();
  if (!packet || packet.error) {
    toast('prompt 编译失败，无法复制。', 'error');
    return;
  }
  copyText(packet.prompt);
}

/* ---------------- 样片登记 ---------------- */

function sampleHtml(sample) {
  if (!sample || sample.kind === 'none' || !sample.value) {
    return '<span class="muted">无样片（仅输入对照）</span>';
  }
  if (sample.kind === 'url') {
    const safe = safeHttpUrl(sample.value);
    if (safe) {
      return `<a class="sample-link" href="${esc(safe)}" target="_blank" rel="noopener noreferrer">打开样片</a>`;
    }
    return `<span class="mono">${esc(sample.value)}</span>`;
  }
  return `<span class="mono">${esc(sample.value)}</span> <span class="hint">本地文件引用</span>`;
}

function blindSampleHtml(item) {
  if (item.sampleKind === 'url') {
    return `<span class="hint">URL 样片已登记。盲评期间不显示也不打开原地址，揭晓后可查看。</span>`;
  }
  if (item.sampleKind === 'file') {
    return `<video class="blind-video" controls preload="metadata"
        src="${esc(api.mediaUrl(item.attemptId))}"></video>
      <p class="hint">本地授权样片经不透明媒体路由读取，不显示文件名、组别或 take。</p>`;
  }
  return '<span class="muted">无样片（仅输入对照）</span>';
}

function statusBadge(review) {
  if (!review) {
    return '<span class="badge pending">待盲评</span>';
  }
  return review.overall === 'hit'
    ? '<span class="badge hit">命中</span>'
    : '<span class="badge miss">未命中</span>';
}

function armBadge(arm) {
  return `<span class="badge ${arm === 'B' ? 'arm-b' : 'arm-a'}">${esc(ARM_LABELS[arm] || arm)}</span>`;
}

function attemptBadge(attempt) {
  if (attempt.attemptMode === 'historical') {
    return '<span class="badge">历史候选</span>';
  }
  return armBadge(attempt.arm);
}

function attemptTakeCell(attempt) {
  if (attempt.attemptMode === 'historical') {
    return '<span class="mono">不计首抽</span>';
  }
  return `<span class="mono">take ${attempt.take}</span>`;
}

function provenanceHtml(attempt) {
  const provenance = attempt.provenance || {
    kind: 'unknown',
    hasGenerationRecord: false
  };
  const kindLabels = {
    generated: '生成',
    historical: '历史素材',
    'input-only': '仅输入',
    unknown: '来源未知'
  };
  const record = provenance.hasGenerationRecord ? '有生成记录' : '无生成记录';
  const details = [
    kindLabels[provenance.kind] || provenance.kind,
    record,
    provenance.model,
    provenance.modelVersion,
    provenance.experimentId,
    provenance.seed != null ? `seed ${provenance.seed}` : '',
    provenance.runId,
    provenance.generationOrder != null ? `顺序 ${provenance.generationOrder}` : ''
  ].filter(Boolean);
  return `<div class="hint">${esc(details.join(' · '))}</div>`;
}

function simplifiedDemoAttempts(project = state.project) {
  return project.attempts.filter((attempt) => {
    if (attempt.attemptMode !== 'historical') {
      return false;
    }
    const shot = getShot(project, attempt.shotId);
    return Array.isArray(shot?.checks) && shot.checks.length === 1;
  });
}

function hasSimplifiedDemo(project = state.project) {
  return simplifiedDemoAttempts(project).length > 0;
}

function findAttemptReview(attemptId, project = state.project) {
  return project.reviews.find((review) => review.attemptId === attemptId) || null;
}

function currentDemoAttempt(project = state.project) {
  const eligible = simplifiedDemoAttempts(project);
  if (eligible.length === 0) {
    return null;
  }
  const selected = eligible.find((attempt) => attempt.id === state.demoAttemptId);
  if (selected) {
    return selected;
  }
  const pending = eligible.find((attempt) => !findAttemptReview(attempt.id, project));
  if (pending) {
    return pending;
  }
  return eligible
    .filter((attempt) => findAttemptReview(attempt.id, project))
    .sort((left, right) =>
      String(findAttemptReview(right.id, project)?.reviewedAt || '').localeCompare(
        String(findAttemptReview(left.id, project)?.reviewedAt || '')
      )
    )[0];
}

function demoSourceName(attempt) {
  const sample = attempt.sample;
  if (!sample || sample.kind === 'none' || !sample.value) {
    return '无样片（仅输入对照）';
  }
  if (sample.kind === 'file') {
    return String(sample.value).split(/[\\/]/).pop() || '本地文件引用';
  }
  return 'URL 引用（盲评期不打开）';
}

function demoSourceHtml(attempt) {
  const badges = [];
  if (attempt.attemptMode === 'historical') {
    badges.push(attempt.candidateLabel || '历史候选');
    badges.push('历史素材');
    if (attempt.provenance?.hasGenerationRecord === false) {
      badges.push('无生成记录');
    }
  } else {
    badges.push(attempt.candidateLabel || ARM_LABELS[attempt.arm] || '样片');
  }
  return `
    <div class="demo-source">
      ${badges.map((item) => `<span class="mini-chip">${esc(item)}</span>`).join('')}
      <span class="demo-source-file">原文件：<span class="mono">${esc(
        demoSourceName(attempt)
      )}</span></span>
    </div>
    ${
      state.demoUsedLocal
        ? '<p class="hint">本次使用本地临时视频预览；未替换项目登记，刷新后需重选。</p>'
        : ''
    }`;
}

function demoResultHtml(attempt, review) {
  const pass = review.items?.[0]?.pass === true;
  return `
    <p class="demo-recorded-verdict">已记录：<b>${pass ? '符合' : '不符合'}</b></p>
    ${demoSourceHtml(attempt)}`;
}

function demoNextAttempt(attempt) {
  return simplifiedDemoAttempts().find(
    (item) => item.id !== attempt.id && !findAttemptReview(item.id)
  );
}

function demoActionsHtml(attempt, review) {
  if (!review) {
    return '<div class="demo-actions" data-role="demo-actions"></div>';
  }
  const next = demoNextAttempt(attempt);
  return `
    <div class="demo-actions" data-role="demo-actions">
      ${
        next
          ? '<button class="btn primary" type="button" data-action="demo-next">看另一条</button>'
          : ''
      }
      <button class="btn ghost" type="button" data-action="demo-goto-shots">返回工作台</button>
      <button class="btn ghost" type="button" data-action="demo-goto-reveal">查看揭晓</button>
    </div>`;
}

function demoInitialMediaStatus(attempt) {
  const kind = attempt.sample?.kind || 'none';
  if (kind === 'file') {
    return '视频加载中…';
  }
  if (kind === 'url') {
    return 'URL 样片在盲评期不打开；可选择本地视频临时预览后再判定。';
  }
  return '无片（仅输入对照）；可选择本地视频临时预览后再判定。';
}

function demoMediaHtml(attempt, review) {
  const recorded = Boolean(review);
  const hasFileSample = attempt.sample?.kind === 'file' && Boolean(attempt.sample.value);
  const status = recorded ? '已记录。可用播放器回看。' : demoInitialMediaStatus(attempt);
  return `
    <div class="demo-media" data-role="demo-media">
      ${
        hasFileSample
          ? `<video class="demo-video" controls preload="${recorded ? 'metadata' : 'auto'}"
              playsinline src="${esc(api.mediaUrl(attempt.id))}"></video>`
          : `<video class="demo-video" controls preload="auto" playsinline hidden></video>
            <div class="demo-media-empty">无片 / 盲评期不打开原地址</div>`
      }
      <p class="demo-media-status" data-role="demo-media-status" aria-live="polite">${esc(
        status
      )}</p>
      ${
        recorded
          ? ''
          : `<div class="demo-local-picker">
              <label class="btn ghost small demo-file-label">
                选择本地视频
                <input id="demo-local-video" class="demo-file-input" type="file" accept="video/*" />
              </label>
              <span class="hint">仅本页临时播放，不上传、不写库；刷新后需重选。</span>
            </div>`
      }
    </div>`;
}

function demoCardHtml(attempt, review) {
  const shot = getShot(state.project, attempt.shotId);
  const check = shot?.checks?.[0];
  if (!check) {
    return '<div class="empty-state"><p>该历史候选所在镜头没有唯一问题，已保留高级盲评入口。</p></div>';
  }
  const recorded = Boolean(review);
  const verdicts = recorded
    ? ''
    : `<div class="demo-verdicts" data-role="demo-verdicts">
        <button class="demo-verdict-btn pass" type="button" data-action="demo-verdict"
          data-verdict="pass" aria-pressed="false" disabled>符合</button>
        <button class="demo-verdict-btn fail" type="button" data-action="demo-verdict"
          data-verdict="fail" aria-pressed="false" disabled>不符合</button>
      </div>`;
  return `
    <div class="demo-card ${recorded ? 'is-recorded' : ''}" id="demo-card"
      data-attempt-id="${esc(attempt.id)}">
      <div class="demo-stage">${demoMediaHtml(attempt, review)}</div>
      <div class="demo-prompt">
        <p class="demo-question">${esc(check.label)}</p>
        ${verdicts}
        <p class="demo-media-status" data-role="demo-save-status" aria-live="polite"></p>
        <div class="demo-result" data-role="demo-result" ${recorded ? '' : 'hidden'}>
          ${recorded ? demoResultHtml(attempt, review) : ''}
        </div>
        ${demoActionsHtml(attempt, review)}
      </div>
    </div>`;
}

function renderDemoSection() {
  const target = document.querySelector('#demo-section');
  if (!target) {
    return;
  }
  const eligible = simplifiedDemoAttempts();
  const attempt = currentDemoAttempt();
  if (!attempt) {
    target.innerHTML = `
      <div class="review-section-head">
        <div>
          <p class="eyebrow">DEMO REVIEW</p>
          <h2>历史候选判定</h2>
        </div>
      </div>
      <div class="empty-state">
        <p>当前没有可用的历史候选。</p>
        <button class="btn ghost" type="button" data-action="demo-goto-shots">返回工作台</button>
      </div>`;
    return;
  }
  if (state.demoAttemptId !== attempt.id) {
    state.demoAttemptId = attempt.id;
    state.demoSelection = null;
    state.demoMediaReady = false;
    state.demoUsedLocal = false;
  }
  const review = findAttemptReview(attempt.id);
  target.innerHTML = `
    <div class="review-section-head demo-head">
      <div>
        <p class="eyebrow">ONE-SHOT REVIEW</p>
        <h2>看一镜，做一个判断</h2>
        <p class="hint">每次只显示一条候选。先看视频，再点「符合」或「不符合」；点击即保存。</p>
      </div>
      <span class="chip">${eligible.length} 条历史候选</span>
    </div>
    ${demoCardHtml(attempt, review)}`;
  bindDemoMedia(attempt, Boolean(review));
  applyDemoSelection();
}

function applyDemoSelection() {
  document.querySelectorAll('#demo-card [data-action="demo-verdict"]').forEach((button) => {
    const selected = button.dataset.verdict === state.demoSelection;
    button.classList.toggle('is-selected', selected);
    button.setAttribute('aria-pressed', String(selected));
  });
}

function setDemoVerdictButtonsDisabled(disabled) {
  document.querySelectorAll('#demo-card [data-action="demo-verdict"]').forEach((button) => {
    button.disabled = disabled || !state.demoMediaReady || state.demoSubmitting;
  });
}

function setDemoMediaStatus(text, tone = '') {
  const target = document.querySelector('#demo-card [data-role="demo-media-status"]');
  if (!target) {
    return;
  }
  target.textContent = text;
  target.dataset.tone = tone;
}

function bindDemoMedia(attempt, recorded) {
  state.demoMediaReady = false;
  setDemoVerdictButtonsDisabled(true);
  if (recorded) {
    setDemoMediaStatus('已记录。可用播放器回看。', 'success');
    return;
  }
  const card = document.querySelector('#demo-card');
  const video = card?.querySelector('.demo-video') || null;
  const input = card?.querySelector('#demo-local-video') || null;
  if (!card) {
    return;
  }

  const fail = (message) => {
    state.demoMediaReady = false;
    setDemoVerdictButtonsDisabled(true);
    setDemoMediaStatus(message, 'error');
  };
  const ready = () => {
    if (!video || video.readyState < 2) {
      return;
    }
    if (!video.videoWidth || !video.videoHeight) {
      fail('播放失败（视频尺寸为 0），请换一条或选择本地视频。');
      return;
    }
    state.demoMediaReady = true;
    setDemoVerdictButtonsDisabled(false);
    setDemoMediaStatus('视频已加载，可开始判定。', 'success');
  };

  if (video) {
    for (const eventName of ['loadeddata', 'canplay', 'playing']) {
      video.addEventListener(eventName, ready);
    }
    video.addEventListener('error', () => {
      fail('播放失败（HTTP 错误、无法解码或文件不可用），请换一条或选择本地视频。');
    });
    video.addEventListener('stalled', () => {
      if (!state.demoMediaReady) {
        setDemoMediaStatus('视频加载中断，仍在等待可用数据…', 'error');
      }
    });
    if (video.error) {
      fail('播放失败（HTTP 错误、无法解码或文件不可用），请换一条或选择本地视频。');
    } else if (video.readyState >= 2) {
      ready();
    }
  }

  input?.addEventListener('change', () => {
    const file = input.files?.[0];
    if (!file) {
      return;
    }
    releaseDemoObjectUrl();
    try {
      state.demoObjectUrl = URL.createObjectURL(file);
    } catch (error) {
      fail(`无法读取本地视频：${error.message}`);
      return;
    }
    state.demoUsedLocal = true;
    state.demoMediaReady = false;
    setDemoVerdictButtonsDisabled(true);
    const empty = card.querySelector('.demo-media-empty');
    if (empty) {
      empty.hidden = true;
    }
    video.hidden = false;
    video.src = state.demoObjectUrl;
    video.load();
    setDemoMediaStatus('正在加载本地视频…');
  });
}

function renderAdvancedReview() {
  const target = document.querySelector('#advanced-review-root');
  if (!target) {
    return;
  }
  if (!target.querySelector('#attempt-section')) {
    target.innerHTML = `
      <div class="review-root">
        <section class="review-section" id="attempt-section"></section>
        <div class="review-grid">
          <section class="review-section" id="blind-section"></section>
          <section class="review-section" id="reveal-section"></section>
        </div>
        <section class="review-section" id="stats-section"></section>
      </div>`;
  }
  renderAttemptSection();
  renderBlindSection();
  renderRevealSection();
  renderStatsSection();
}

function clearAdvancedReview() {
  const target = document.querySelector('#advanced-review-root');
  if (target) {
    target.innerHTML = '<p class="hint">展开后加载登记表、A/B 盲评与统计。</p>';
  }
}

function renderReviewView() {
  releaseDemoObjectUrl();
  state.demoMediaReady = false;
  state.demoUsedLocal = false;
  if (state.project.shots.length === 0) {
    state.blindSession = false;
    state.blindQueue = [];
    state.blindIndex = 0;
    dom.reviewRoot.innerHTML = `
      <section class="review-section">
        <div class="empty-state">
          <h3>还没有可评审的镜头</h3>
          <p>先在「剧本与拆镜」生成镜头，再登记 A/B 样片并进行盲评。</p>
          <button class="btn primary" type="button" data-action="goto-script">前往拆镜</button>
        </div>
      </section>`;
    return;
  }

  if (
    state.blindSession &&
    state.blindQueue.length > 0 &&
    state.blindIndex < state.blindQueue.length
  ) {
    renderBlindOnly();
    return;
  }

  state.blindSession = false;
  if (hasSimplifiedDemo()) {
    dom.reviewRoot.innerHTML = `
      <div class="review-root simplified-root">
        <section class="review-section demo-section" id="demo-section"></section>
        <details class="advanced-review" id="advanced-review" ${state.advancedOpen ? 'open' : ''}>
          <summary>高级：登记样片与 A/B 实验</summary>
          <div id="advanced-review-root" class="advanced-review-root">
            <p class="hint">展开后加载登记表、A/B 盲评与统计。</p>
          </div>
        </details>
      </div>`;
    renderDemoSection();
    if (state.advancedOpen) {
      renderAdvancedReview();
    }
    return;
  }

  dom.reviewRoot.innerHTML = `
    <div class="review-root">
      <section class="review-section" id="attempt-section"></section>
      <div class="review-grid">
        <section class="review-section" id="blind-section"></section>
        <section class="review-section" id="reveal-section"></section>
      </div>
      <section class="review-section" id="stats-section"></section>
    </div>`;
  renderAttemptSection();
  renderBlindSection();
  renderRevealSection();
  renderStatsSection();
}

function renderAttemptSection() {
  const target = document.querySelector('#attempt-section');
  if (!target) {
    return;
  }
  let shotId = state.attemptShotId;
  if (!state.project.shots.some((shot) => shot.id === shotId)) {
    shotId = state.selectedShotId || state.project.shots[0].id;
    state.attemptShotId = shotId;
  }
  const arm = state.attemptArm === 'A' ? 'A' : 'B';
  const shot = getShot(state.project, shotId);
  const take = nextTakeNumber(state.project, shotId, arm);
  const packet = arm === 'B' && shot ? safeCompile(shot.id) : null;
  const preview =
    arm === 'A'
      ? state.project.scriptText.trim() || '（剧本为空）'
      : packet && !packet.error
        ? packet.prompt
        : '（packet 编译失败）';
  const packetHint =
    arm === 'B' && packet && !packet.error && packet.warnings.length > 0
      ? `packet 有 ${packet.warnings.length} 条警告，建议先回镜头工作台补全。`
      : arm === 'B'
        ? 'B 组在登记时冻结当前 packet 快照，便于之后审计。'
        : 'A 组使用整本剧本原文作为唯一输入。';

  const options = state.project.shots
    .map(
      (item) =>
        `<option value="${esc(item.id)}" ${item.id === shotId ? 'selected' : ''}>${esc(
          item.title
        )}</option>`
    )
    .join('');

  const rows = state.project.attempts
    .slice()
    .reverse()
    .map((attempt) => {
      const itemShot = getShot(state.project, attempt.shotId);
      const review = state.project.reviews.find((entry) => entry.attemptId === attempt.id);
      return `
        <tr>
          <td>${esc(itemShot?.title || '未知镜头')}</td>
          <td>${attemptBadge(attempt)}${
            attempt.candidateLabel
              ? `<div class="hint">${esc(attempt.candidateLabel)}</div>`
              : ''
          }</td>
          <td>${attemptTakeCell(attempt)}</td>
          <td>${sampleHtml(attempt.sample)}</td>
          <td>${statusBadge(review)}${
            review ? `<div class="hint mono">${esc(review.blindId)}</div>` : ''
          }</td>
          <td class="actions">
            <button class="btn ghost small" type="button" data-action="view-source"
              data-attempt-id="${esc(attempt.id)}">查看输入</button>
            ${
              review
                ? ''
                : `<button class="btn ghost small danger-text" type="button" data-action="delete-attempt"
                    data-attempt-id="${esc(attempt.id)}">删除</button>`
            }
          </td>
        </tr>`;
    })
    .join('');

  target.innerHTML = `
    <div class="review-section-head">
      <div>
        <p class="eyebrow">SAMPLES</p>
        <h2>登记样片</h2>
        <p class="hint">A = 原剧本直投对照组；B = 拆镜输入组。样片可留空、填 URL 或本地文件名，系统只记录引用，不上传、不生成视频。</p>
      </div>
      <span class="chip">${state.project.attempts.length} 条</span>
    </div>
    <form id="attempt-form" class="attempt-form" novalidate>
      <div class="form-grid">
        <label class="field">
          <span>镜头</span>
          <select id="attempt-shot">${options}</select>
        </label>
        <fieldset class="arm-choice">
          <legend>组别</legend>
          <div class="arm-options">
            <label class="arm-option"><input type="radio" name="attempt-arm" value="A" ${
              arm === 'A' ? 'checked' : ''
            } /> A 原剧本</label>
            <label class="arm-option"><input type="radio" name="attempt-arm" value="B" ${
              arm === 'B' ? 'checked' : ''
            } /> B 拆镜输入</label>
          </div>
        </fieldset>
        <label class="field">
          <span>take</span>
          <input id="attempt-take" type="number" min="1" step="1" value="${take}" />
        </label>
        <label class="field">
          <span>样片类型</span>
          <select id="attempt-sample-kind">
            <option value="none">无样片</option>
            <option value="url">URL</option>
            <option value="file">本地文件名</option>
          </select>
        </label>
        <label class="field">
          <span>样片引用</span>
          <input id="attempt-sample-value" type="text" maxlength="300" disabled
            placeholder="选择类型后填写" />
        </label>
        <label class="field full">
          <span>实际输入预览（只读，登记时固化）</span>
          <textarea id="attempt-source" class="attempt-source" readonly>${esc(preview)}</textarea>
        </label>
      </div>
      <div class="form-row">
        <button class="btn primary" type="submit">登记样例</button>
        <span class="hint" id="attempt-hint">${esc(packetHint)}</span>
      </div>
    </form>
    <div class="table-wrap" style="margin-top: 16px">
      ${
        state.project.attempts.length === 0
          ? '<div class="empty-state" style="min-height: 140px"><p>尚未登记样片。先跑至少一条 A 组和 B 组，才能做对照盲评。</p></div>'
          : `<table class="data-table">
              <thead><tr><th>镜头</th><th>组别</th><th>take</th><th>样片</th><th>盲评</th><th>操作</th></tr></thead>
              <tbody>${rows}</tbody>
            </table>`
      }
    </div>`;
}

function safeCompile(shotId) {
  try {
    return compilePacket(state.project, shotId);
  } catch (error) {
    return { error };
  }
}

function updateAttemptDraft({ resetTake = true } = {}) {
  const form = document.querySelector('#attempt-form');
  if (!form) {
    return;
  }
  const shotSelect = form.querySelector('#attempt-shot');
  const armInput = form.querySelector('input[name="attempt-arm"]:checked');
  const takeInput = form.querySelector('#attempt-take');
  const source = form.querySelector('#attempt-source');
  const hint = form.querySelector('#attempt-hint');
  if (!shotSelect || !armInput || !takeInput || !source) {
    return;
  }
  const shotId = shotSelect.value;
  const arm = armInput.value;
  state.attemptShotId = shotId;
  state.attemptArm = arm;
  if (resetTake) {
    takeInput.value = nextTakeNumber(state.project, shotId, arm);
  }
  if (arm === 'A') {
    source.value = state.project.scriptText.trim() || '（剧本为空）';
    if (hint) {
      hint.textContent = 'A 组使用整本剧本原文作为唯一输入。';
    }
    return;
  }
  const packet = safeCompile(shotId);
  if (!packet || packet.error) {
    source.value = '（packet 编译失败）';
    if (hint) {
      hint.textContent = 'packet 编译失败，请检查镜头字段。';
    }
    return;
  }
  source.value = packet.prompt;
  if (hint) {
    hint.textContent = packet.warnings.length
      ? `packet 有 ${packet.warnings.length} 条警告，建议先回镜头工作台补全。`
      : 'B 组在登记时冻结当前 packet 快照，便于之后审计。';
  }
}

function updateSampleField() {
  const kind = document.querySelector('#attempt-sample-kind');
  const value = document.querySelector('#attempt-sample-value');
  if (!kind || !value) {
    return;
  }
  const disabled = kind.value === 'none';
  value.disabled = disabled;
  value.placeholder =
    kind.value === 'url'
      ? 'https://…（仅作引用，不自动打开）'
      : kind.value === 'file'
        ? '例：shot03-take1.mp4'
        : '选择类型后填写';
}

function handleAttemptRegister() {
  const form = document.querySelector('#attempt-form');
  if (!form) {
    return;
  }
  const shotId = form.querySelector('#attempt-shot').value;
  const arm = form.querySelector('input[name="attempt-arm"]:checked')?.value;
  const takeRaw = form.querySelector('#attempt-take').value.trim();
  const take = takeRaw === '' ? undefined : Number(takeRaw);
  const kind = form.querySelector('#attempt-sample-kind').value;
  const value = form.querySelector('#attempt-sample-value').value.trim();
  const result = registerAttempt(state.project, {
    shotId,
    arm,
    take,
    sample: kind === 'none' ? { kind: 'none' } : { kind, value },
    now: nowIso()
  });
  if (!result.ok) {
    toast(result.message, 'error', 5000);
    return;
  }
  state.project = result.project;
  state.attemptShotId = shotId;
  state.attemptArm = arm;
  invalidateResplitPreview();
  persist();
  renderHeader();
  renderAttemptSection();
  if (!state.blindSession) {
    renderBlindSection();
  }
  renderRevealSection();
  renderStatsSection();
  const warningCount = result.attempt.packetSnapshot?.warnings?.length || 0;
  toast(
    `已登记 ${ARM_LABELS[arm]} · take ${result.attempt.take}${
      warningCount ? `；packet 有 ${warningCount} 条警告` : ''
    }。`,
    'success',
    4200
  );
}

/* ---------------- 盲评 ---------------- */

function renderBlindOnly() {
  const item = state.blindQueue[state.blindIndex];
  if (!item) {
    state.blindSession = false;
    renderReviewView();
    return;
  }
  const progress = Math.round((state.blindIndex / state.blindQueue.length) * 100);
  dom.reviewRoot.innerHTML = `
    <div class="review-root">
      <section class="review-section">
        <div class="review-section-head">
          <div>
            <p class="eyebrow">BLIND REVIEW</p>
            <h2>盲评进行中</h2>
            <p class="hint">为保持盲评，样片登记表、统计和揭晓区已临时隐藏。完成本批后自动恢复；也可稍后继续（会重新打乱顺序）。</p>
          </div>
          <span class="chip">${state.blindIndex + 1} / ${state.blindQueue.length}</span>
        </div>
        <div class="blind-progress">
          <span class="hint">本批进度</span>
          <div class="progress-track"><div class="progress-fill" style="width: ${progress}%"></div></div>
          <span class="hint">${progress}%</span>
        </div>
        ${renderBlindCard(item)}
        <div class="blind-actions">
          <button class="btn primary" type="button" data-action="submit-blind" ${
            state.blindSubmitting ? 'disabled' : ''
          }>${state.blindSubmitting ? '保存中…' : '提交并查看下一条'}</button>
          <button class="btn ghost" type="button" data-action="later-blind">稍后继续</button>
        </div>
      </section>
    </div>`;
}

function renderBlindCard(item) {
  const sample = blindSampleHtml(item);
  const checks = item.checks
    .map(
      (check, index) => `
      <div class="blind-check" data-check-id="${esc(check.id)}">
        <p class="blind-check-label">${esc(check.label)}</p>
        <div class="blind-check-options">
          <label class="radio-pill">
            <input type="radio" name="blind-check-${index}" value="pass" /> 通过
          </label>
          <label class="radio-pill">
            <input type="radio" name="blind-check-${index}" value="fail" /> 不通过
          </label>
          <input class="blind-note" type="text" maxlength="120" placeholder="该 check 的备注（可选）" />
        </div>
      </div>`
    )
    .join('');
  return `
    <div class="blind-card">
      <div class="blind-card-head">
        <div>
          <span class="blind-id">${esc(item.blindId)}</span>
          <p class="hint">${esc(item.shotTitle)}</p>
        </div>
        <span class="badge pending">组别隐藏</span>
      </div>
      <div class="blind-sample">${sample}</div>
      <div class="blind-checks">${checks}</div>
    </div>`;
}

function renderBlindSection() {
  const target = document.querySelector('#blind-section');
  if (!target) {
    return;
  }
  const pending = state.project.attempts.filter(
    (attempt) => !state.project.reviews.some((review) => review.attemptId === attempt.id)
  ).length;
  const reviewed = state.project.reviews.length;

  let body = '';
  if (state.project.attempts.length === 0) {
    body = `
      <div class="empty-state">
        <h3>先登记样片</h3>
        <p>盲评只针对已登记的样片（或留空样片的输入对照）。登记后可开始随机盲评。</p>
      </div>`;
  } else if (pending === 0) {
    body = `
      <div class="empty-state">
        <h3>所有样片都已完成盲评</h3>
        <p>共 ${reviewed} 条记录。可在下方揭晓对照，或到统计区导出评分数据。</p>
        <button class="btn ghost" type="button" data-action="reveal-toggle">揭晓对照</button>
      </div>`;
  } else {
    body = `
      <div class="blind-progress">
        <span class="hint">待盲评 <b>${pending}</b> 条</span>
        <div class="progress-track"><div class="progress-fill" style="width: ${Math.round(
          (reviewed / Math.max(1, state.project.attempts.length)) * 100
        )}%"></div></div>
        <span class="hint">已评 ${reviewed} / ${state.project.attempts.length}</span>
      </div>
      <p class="hint">开始后按随机顺序逐条评审，组别与登记表会隐藏；提交最后一条后恢复并可供揭晓。</p>
      <div class="blind-actions">
        <button class="btn primary" type="button" data-action="start-blind">开始盲评（打乱顺序）</button>
      </div>`;
  }

  target.innerHTML = `
    <div class="review-section-head">
      <div>
        <p class="eyebrow">BLIND</p>
        <h2>盲评</h2>
      </div>
      <span class="chip">${pending} 待评</span>
    </div>
    ${body}`;
}

function startBlind() {
  const pending = state.project.attempts.filter(
    (attempt) => !state.project.reviews.some((review) => review.attemptId === attempt.id)
  );
  if (pending.length === 0) {
    toast('没有待盲评的样片。', 'info');
    return;
  }
  const seed = (Date.now() ^ Math.floor(Math.random() * 0xffffffff)) >>> 0;
  state.blindQueue = buildBlindQueue(state.project, { seed });
  if (state.blindQueue.length === 0) {
    toast('没有生成盲评队列。', 'error');
    return;
  }
  state.blindIndex = 0;
  state.blindSession = true;
  state.blindSubmitting = false;
  renderReviewView();
  dom.reviewRoot.scrollIntoView({ behavior: 'smooth', block: 'start' });
}

async function handleBlindSubmit() {
  if (!state.blindSession || state.blindSubmitting) {
    return;
  }
  const item = state.blindQueue[state.blindIndex];
  if (!item) {
    return;
  }
  if (!state.ready || !state.apiOnline) {
    toast('本地 API 未连接，盲评未提交也未记录；请恢复连接后重试。', 'error', 6200);
    return;
  }
  const rows = [...document.querySelectorAll('#view-review .blind-check')];
  const items = [];
  for (const row of rows) {
    const checked = row.querySelector('input[type="radio"]:checked');
    if (!checked) {
      toast('请为每一条 check 选择「通过 / 不通过」。', 'error');
      return;
    }
    const note = row.querySelector('.blind-note')?.value.trim() || '';
    const entry = { checkId: row.dataset.checkId, pass: checked.value === 'pass' };
    if (note) {
      entry.note = note;
    }
    items.push(entry);
  }
  if (items.length === 0) {
    toast('没有可提交的 check。', 'error');
    return;
  }

  const previousProject = state.project;
  const result = submitReview(previousProject, {
    attemptId: item.attemptId,
    blindId: item.blindId,
    items,
    now: nowIso()
  });

  if (!result.ok) {
    if (result.code === 'already-reviewed') {
      toast('该样例已被盲评，已跳到下一条。', 'info');
      advanceBlind();
      return;
    }
    toast(result.message, 'error', 5200);
    return;
  }

  state.blindSubmitting = true;
  const submitButton = document.querySelector('[data-action="submit-blind"]');
  if (submitButton) {
    submitButton.disabled = true;
    submitButton.textContent = '保存中…';
  }
  state.project = result.project;
  try {
    // 服务端保存成功后才允许提示“已记录”并进入下一条；失败时恢复卡片状态可重试。
    await persist({ quiet: true });
    invalidateResplitPreview();
    renderHeader();
    const verdict = result.review.overall === 'hit' ? '命中（全部 checks 通过）' : '未命中';
    toast(`已保存：${verdict}。组别仍保持隐藏。`, 'success', 3600);
    advanceBlind();
  } catch (error) {
    state.project = previousProject;
    renderHeader();
    toast(
      `保存失败，本轮盲评未记录，请重试：${formatApiError(error)}`,
      'error',
      7600
    );
    if (submitButton?.isConnected) {
      submitButton.disabled = false;
      submitButton.textContent = '提交并查看下一条';
    }
  } finally {
    state.blindSubmitting = false;
  }
}

function advanceBlind() {
  state.blindIndex += 1;
  if (state.blindIndex >= state.blindQueue.length) {
    state.blindSession = false;
    state.blindQueue = [];
    state.blindIndex = 0;
    renderReviewView();
    toast('本批盲评已完成，可揭晓对照并查看统计。', 'success', 4800);
    return;
  }
  renderReviewView();
}

function laterBlind() {
  state.blindSession = false;
  state.blindQueue = [];
  state.blindIndex = 0;
  renderReviewView();
  toast('已暂停盲评；下次开始会重新打乱顺序。', 'info');
}

function markDemoCardRecorded(attempt, review, { justSaved = false } = {}) {
  const card = document.querySelector('#demo-card');
  if (!card) {
    renderReviewView();
    return;
  }
  card.classList.add('is-recorded');
  const verdicts = card.querySelector('[data-role="demo-verdicts"]');
  if (verdicts) {
    verdicts.hidden = true;
  }
  const localPicker = card.querySelector('.demo-local-picker');
  if (localPicker) {
    localPicker.hidden = true;
  }
  const result = card.querySelector('[data-role="demo-result"]');
  if (result) {
    result.hidden = false;
    result.innerHTML = demoResultHtml(attempt, review);
  }
  const actions = card.querySelector('[data-role="demo-actions"]');
  if (actions) {
    actions.outerHTML = demoActionsHtml(attempt, review);
  }
  const saveStatus = card.querySelector('[data-role="demo-save-status"]');
  if (saveStatus) {
    saveStatus.textContent = justSaved ? '已保存到本地 API。' : '';
    saveStatus.dataset.tone = justSaved ? 'success' : '';
  }
  setDemoMediaStatus('已记录。可用播放器回看。', 'success');
  setDemoVerdictButtonsDisabled(true);
}

async function handleDemoVerdict(verdict) {
  if (verdict !== 'pass' && verdict !== 'fail') {
    return;
  }
  if (state.demoSubmitting) {
    return;
  }
  const attempt = currentDemoAttempt();
  if (!attempt) {
    return;
  }
  if (findAttemptReview(attempt.id)) {
    renderReviewView();
    return;
  }
  if (!state.demoMediaReady) {
    toast('视频尚未加载完成或播放失败，暂时不能判定。', 'error', 4200);
    return;
  }
  if (!state.ready || !state.apiOnline) {
    toast('本地 API 未连接，本轮判定未记录；请恢复连接后重试。', 'error', 6200);
    return;
  }
  const shot = getShot(state.project, attempt.shotId);
  const check = shot?.checks?.[0];
  if (!check) {
    toast('该历史候选没有唯一问题，请到高级盲评处理。', 'error', 5200);
    return;
  }
  const blind = buildBlindQueue(state.project, { seed: 1 }).find(
    (item) => item.attemptId === attempt.id
  );
  const previousProject = state.project;
  const result = submitReview(previousProject, {
    attemptId: attempt.id,
    blindId: blind?.blindId,
    items: [{ checkId: check.id, pass: verdict === 'pass' }],
    now: nowIso()
  });
  if (!result.ok) {
    if (result.code === 'already-reviewed') {
      renderReviewView();
      return;
    }
    toast(result.message, 'error', 5200);
    return;
  }

  const review = result.review;
  state.demoSubmitting = true;
  state.demoSelection = verdict;
  applyDemoSelection();
  setDemoVerdictButtonsDisabled(true);
  const saveStatus = document.querySelector(
    '#demo-card [data-role="demo-save-status"]'
  );
  if (saveStatus) {
    saveStatus.textContent = '保存中…';
    saveStatus.dataset.tone = '';
  }
  state.project = result.project;
  try {
    // 服务端 PUT 成功后才显示“已记录”与来源；失败必须保留当前视频与选择。
    await persist({ quiet: true });
    invalidateResplitPreview();
    renderHeader();
    markDemoCardRecorded(attempt, review, { justSaved: true });
    if (state.advancedOpen) {
      renderAdvancedReview();
    }
  } catch (error) {
    state.project = previousProject;
    renderHeader();
    state.demoSubmitting = false;
    if (saveStatus?.isConnected) {
      saveStatus.textContent = `保存失败，本轮判定未记录，可重试：${formatApiError(error)}`;
      saveStatus.dataset.tone = 'error';
    }
    setDemoVerdictButtonsDisabled(false);
    applyDemoSelection();
    return;
  } finally {
    state.demoSubmitting = false;
  }
}

function showNextDemoAttempt() {
  const attempt = currentDemoAttempt();
  if (!attempt) {
    return;
  }
  const next = demoNextAttempt(attempt);
  if (!next) {
    toast('没有其它待判定的历史候选。', 'info');
    return;
  }
  releaseDemoObjectUrl();
  state.demoAttemptId = next.id;
  state.demoSelection = null;
  state.demoMediaReady = false;
  state.demoUsedLocal = false;
  renderReviewView();
  document.querySelector('#demo-section')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
}

function gotoDemoReveal() {
  state.reveal = true;
  state.advancedOpen = true;
  renderReviewView();
  const details = document.querySelector('#advanced-review');
  if (details) {
    details.open = true;
    renderAdvancedReview();
    details.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }
}

function gotoDemoShots() {
  releaseDemoObjectUrl();
  switchView('shots');
}

/* ---------------- 揭晓与统计 ---------------- */

function renderRevealSection() {
  const target = document.querySelector('#reveal-section');
  if (!target) {
    return;
  }
  const reviewed = reviewedAttemptsForReveal(state.project);
  const toggleLabel = state.reveal ? '隐藏组别' : '揭晓已评对照';
  let body = '';
  if (reviewed.length === 0) {
    body = `
      <div class="empty-state">
        <h3>还没有盲评结果</h3>
        <p>完成盲评后可在这里揭晓 A / B 对照。揭晓只影响显示，不会改变已有结果。</p>
      </div>`;
  } else if (!state.reveal) {
    body = `
      <p class="hint">已有 ${reviewed.length} 条盲评记录。默认保持隐藏；确认需要对照时再揭晓。</p>
      <div class="blind-actions">
        <button class="btn ghost" type="button" data-action="reveal-toggle">${toggleLabel}</button>
      </div>`;
  } else {
    const rows = reviewed
      .slice()
      .sort((a, b) => String(b.review.reviewedAt).localeCompare(String(a.review.reviewedAt)))
      .map(
        (entry) => `
        <tr>
          <td>
            <span class="mono">${esc(entry.review.blindId)}</span>
            <div class="hint">${esc(formatTime(entry.review.reviewedAt))}</div>
          </td>
          <td>${esc(entry.shot?.title || '未知镜头')}</td>
          <td>${attemptBadge(entry.attempt)}${
            entry.attempt.candidateLabel
              ? `<div class="hint">${esc(entry.attempt.candidateLabel)}</div>`
              : ''
          }</td>
          <td>${attemptTakeCell(entry.attempt)}</td>
          <td>${sampleHtml(entry.attempt.sample)}${
            entry.attempt.attemptMode === 'historical' ||
            entry.attempt.provenance?.hasGenerationRecord ||
            (entry.attempt.provenance?.kind &&
              entry.attempt.provenance.kind !== 'unknown')
              ? provenanceHtml(entry.attempt)
              : ''
          }</td>
          <td>${statusBadge(entry.review)}</td>
        </tr>`
      )
      .join('');
    body = `
      <div class="blind-actions">
        <button class="btn ghost small" type="button" data-action="reveal-toggle">${toggleLabel}</button>
        <span class="hint">已揭晓 ${reviewed.length} 条记录。</span>
      </div>
      <div class="table-wrap reveal-table">
        <table class="data-table">
          <thead><tr><th>盲样 / 时间</th><th>镜头</th><th>组别</th><th>take</th><th>样片</th><th>结果</th></tr></thead>
          <tbody>${rows}</tbody>
        </table>
      </div>`;
  }

  target.innerHTML = `
    <div class="review-section-head">
      <div>
        <p class="eyebrow">COMPARE</p>
        <h2>揭晓对照</h2>
      </div>
      <span class="chip">${reviewed.length} 条已评</span>
    </div>
    ${body}`;
}

function firstTakeText(result) {
  if (!result || !result.attemptId) {
    return '<span class="muted">无 take 1</span>';
  }
  if (!result.reviewed) {
    return '<span class="badge pending">未盲评</span>';
  }
  return result.hit ? '<span class="badge hit">命中</span>' : '<span class="badge miss">未命中</span>';
}

function renderStatsSection() {
  const target = document.querySelector('#stats-section');
  if (!target) {
    return;
  }
  const metrics = computeMetrics(state.project, { now: nowIso() });
  const targets = new Set(getTargetShotIds(state.project));
  const b = metrics.byArm.B;
  const a = metrics.byArm.A;
  const historical = metrics.historical;
  const fmtPct = (value) => (value == null ? '—' : `${value}%`);

  const targetItems = state.project.shots
    .map(
      (shot) => `
      <label class="target-item">
        <input class="target-toggle" type="checkbox" value="${esc(shot.id)}" ${
          targets.has(shot.id) ? 'checked' : ''
        } />
        ${esc(shot.title)}
      </label>`
    )
    .join('');

  const targetShotIds = new Set(metrics.targets.ids);
  const detailRows = state.project.shots
    .filter((shot) => targetShotIds.has(shot.id))
    .map((shot) => {
      const aResult = a.firstTake.results.find((item) => item.shotId === shot.id);
      const bResult = b.firstTake.results.find((item) => item.shotId === shot.id);
      return `
        <tr>
          <td>${esc(shot.title)}</td>
          <td>${firstTakeText(aResult)}</td>
          <td>${firstTakeText(bResult)}</td>
        </tr>`;
    })
    .join('');

  target.innerHTML = `
    <div class="review-section-head">
      <div>
        <p class="eyebrow">SCORE</p>
        <h2>验收统计</h2>
        <p class="hint">首抽命中率 = 该组别中已登记 take 1 的目标镜头里，盲评为命中的镜头数 / 已登记 take 1 的目标镜头数。未登记 take 1 的目标镜头单独计入 noAttempt，不进入分母；未盲评仍计入分母并单独报告。</p>
      </div>
      <span class="chip">rules r${state.project.rules.revision}</span>
    </div>

    <div class="metrics-grid">
      <div class="metric-card primary">
        <span class="metric-label">B 组 · 首抽命中率</span>
        <span class="metric-value">${fmtPct(b.firstTake.ratePct)}</span>
        <span class="metric-sub">${b.firstTake.hits} / ${b.firstTake.total} 已登记首抽；目标 ${metrics.targets.total} 镜</span>
      </div>
      <div class="metric-card">
        <span class="metric-label">A 组 · 首抽命中率</span>
        <span class="metric-value">${fmtPct(a.firstTake.ratePct)}</span>
        <span class="metric-sub">${a.firstTake.hits} / ${a.firstTake.total} 已登记首抽；目标 ${metrics.targets.total} 镜</span>
      </div>
      <div class="metric-card">
        <span class="metric-label">B 组 · 全部尝试命中数</span>
        <span class="metric-value">${b.attempts.hits}</span>
        <span class="metric-sub">共 ${b.attempts.total} 次，已评 ${b.attempts.reviewed}</span>
      </div>
      <div class="metric-card">
        <span class="metric-label">B 组 · 至少一次命中的镜头</span>
        <span class="metric-value">${b.shots.withAnyHit}</span>
        <span class="metric-sub">目标 ${metrics.targets.total} 镜；有尝试 ${b.shots.withAttempts}</span>
      </div>
    </div>

    ${
      historical.candidates > 0
        ? `<div class="metric-card historical-metric">
            <span class="metric-label">历史候选（不计首抽）</span>
            <span class="metric-value">${historical.candidates}</span>
            <span class="metric-sub">已评 ${historical.reviewed} · 命中 ${historical.hits} · 未命中 ${historical.misses} · 未评 ${historical.unreviewed}</span>
            <p class="hint">${esc(metrics.historicalNote)}</p>
          </div>`
        : ''
    }

    <table class="metrics-table">
      <thead><tr><th>指标</th><th>A 组 · 原剧本直投</th><th>B 组 · 拆镜输入</th></tr></thead>
      <tbody>
        <tr class="emphasis"><td>首抽命中率（原始 hits / total）</td><td>${fmtPct(a.firstTake.ratePct)}（${a.firstTake.hits} / ${a.firstTake.total}）</td><td>${fmtPct(b.firstTake.ratePct)}（${b.firstTake.hits} / ${b.firstTake.total}）</td></tr>
        <tr><td>首抽已评 / 已登记首抽</td><td>${a.firstTake.reviewed} / ${a.firstTake.total}</td><td>${b.firstTake.reviewed} / ${b.firstTake.total}</td></tr>
        <tr><td>首抽未登记 take 1（noAttempt）</td><td>${a.firstTake.noAttempt}</td><td>${b.firstTake.noAttempt}</td></tr>
        <tr><td>首抽未盲评</td><td>${a.firstTake.unreviewed}</td><td>${b.firstTake.unreviewed}</td></tr>
        <tr><td>目标镜头总数</td><td>${metrics.targets.total}</td><td>${metrics.targets.total}</td></tr>
        <tr><td>全部尝试命中数</td><td>${a.attempts.hits} / ${a.attempts.total}</td><td>${b.attempts.hits} / ${b.attempts.total}</td></tr>
        <tr><td>至少一次命中的镜头数</td><td>${a.shots.withAnyHit}</td><td>${b.shots.withAnyHit}</td></tr>
      </tbody>
    </table>

    <div class="block-head">
      <h3>目标镜头清单</h3>
      <span class="hint">取消勾选会提升 rules revision；至少保留一个。</span>
    </div>
    <div class="target-list">${targetItems}</div>

    <details class="history-block">
      <summary>逐镜头首抽对照（A / B）</summary>
      <div class="table-wrap" style="margin-top: 10px">
        <table class="data-table">
          <thead><tr><th>镜头</th><th>A 组首抽</th><th>B 组首抽</th></tr></thead>
          <tbody>${detailRows}</tbody>
        </table>
      </div>
    </details>

    <div class="small-sample-note">${esc(SMALL_SAMPLE_NOTE)}</div>
    <div class="export-actions">
      <button class="btn primary" type="button" data-action="export-score">导出评分数据 JSON</button>
      <button class="btn ghost" type="button" data-action="export-jsonl">导出盲评 JSONL</button>
      <button class="btn ghost" type="button" data-action="copy-score-command">复制复算命令</button>
    </div>
    <p class="command-hint">独立复算：node scripts/score.mjs ${esc(scoreFileName())}</p>`;
}

function handleTargetChange(checkbox) {
  const checked = [...document.querySelectorAll('.target-toggle:checked')].map(
    (item) => item.value
  );
  if (checked.length === 0) {
    checkbox.checked = true;
    toast('至少保留一个目标镜头。', 'error');
    return;
  }
  const result = setTargetShotIds(state.project, checked, { now: nowIso() });
  if (!result.ok) {
    checkbox.checked = true;
    toast(result.message, 'error');
    return;
  }
  state.project = result.project;
  invalidateResplitPreview();
  persist();
  renderHeader();
  renderStatsSection();
  toast(
    result.changed ? '目标镜头清单已更新，rules revision 已提升。' : '目标清单未变化。',
    result.changed ? 'success' : 'info'
  );
}

function doExportProject() {
  flushScript({ silentResplitInvalidation: true });
  downloadText(serializeProject(state.project), projectFileName(), 'application/json');
  toast('项目 JSON 已开始下载，可用于备份或迁移。', 'success');
}

function doExportScore() {
  const bundle = buildScoreBundle(state.project, { now: nowIso() });
  downloadText(
    `${JSON.stringify(bundle, null, 2)}\n`,
    scoreFileName(),
    'application/json'
  );
  toast('评分数据已导出，可用独立脚本复算。', 'success');
}

function doExportJsonl() {
  if (state.project.reviews.length === 0) {
    toast('还没有盲评记录，无法导出 JSONL。', 'error');
    return;
  }
  downloadText(reviewsToJsonl(state.project, { now: nowIso() }), reviewsFileName(), 'application/x-ndjson');
  toast('盲评 JSONL 已开始下载。', 'success');
}

/* ---------------- 导入 / 新建 ---------------- */

async function handleImportFile(file) {
  if (!file) {
    return;
  }
  let text;
  try {
    text = await file.text();
  } catch (error) {
    toast(`读取文件失败：${error.message}`, 'error');
    return;
  }
  let project;
  try {
    project = parseProjectJson(text);
  } catch (error) {
    showTextDialog('导入失败', formatError(error));
    return;
  }
  const confirmed = await askConfirm({
    title: '导入项目到本地 API',
    message: `将把「${project.name}」（${project.shots.length} 镜，${project.attempts.length} 条样例）导入本地 API，并切换到该副本。当前项目不会被删除；若 id 冲突，服务端会自动分配新 id。`,
    confirmLabel: '确认导入'
  });
  if (!confirmed) {
    return;
  }
  if (scriptSaveTimer) {
    clearTimeout(scriptSaveTimer);
    scriptSaveTimer = null;
  }
  try {
    const payload = await enqueueWrite(() => api.importProject({ project }));
    applyLoadedProject(payload);
    state.splitWarnings = [];
    state.reveal = false;
    state.attemptArm = 'B';
    state.lastSavedAt = new Date();
    renderAll();
    switchView('script');
    toast(
      payload.project.id === project.id
        ? `已导入「${payload.project.name}」并写入本地 API。`
        : `检测到项目 id 冲突，已作为新项目「${payload.project.name}」（${payload.project.id}）导入。`,
      'success',
      6200
    );
  } catch (error) {
    if (!reportApiOffline(error)) {
      showTextDialog('导入失败', `${formatApiError(error)}\n\n当前项目与本地 API 数据保持不变。`);
    }
  }
}

async function doResetProject() {
  const confirmed = await askConfirm({
    title: '新建项目',
    message: '将在本地 API 新建空白项目并切换到它。当前项目不会被删除；请先导出需要保留的数据。',
    confirmLabel: '新建并切换',
    danger: true
  });
  if (!confirmed) {
    return;
  }
  try {
    const payload = await enqueueWrite(() => api.createProject({ name: '未命名项目' }));
    applyLoadedProject(payload);
    state.splitWarnings = [];
    state.reveal = false;
    state.attemptArm = 'B';
    renderAll();
    switchView('script');
    toast(`已通过本地 API 新建空白项目（${payload.project.id}）。`, 'success');
  } catch (error) {
    if (!reportApiOffline(error)) {
      toast(`新建项目失败：${formatApiError(error)}`, 'error', 6000);
    }
  }
}

async function doMigrateLocalProject() {
  let raw;
  try {
    raw = localStorage.getItem(OLD_STORAGE_KEY);
  } catch (error) {
    toast(`读取本机旧项目失败：${error.message}`, 'error', 6000);
    return;
  }
  if (!raw) {
    state.migrationAvailable = false;
    renderMigrationButton();
    toast('没有检测到本机旧项目。', 'info');
    return;
  }
  let project;
  try {
    project = parseProjectJson(raw);
  } catch (error) {
    showTextDialog(
      '旧项目无法迁移',
      `${formatError(error)}\n\n旧数据仍保留在 localStorage（frameforge.project.v1）。`
    );
    return;
  }
  const confirmed = await askConfirm({
    title: '迁移本机旧项目',
    message: `将把本机旧项目「${project.name}」（${project.shots.length} 镜）导入本地 API 并切换过去。只有导入成功后才会删除旧 key；若 id 冲突，服务端会分配新 id。`,
    confirmLabel: '迁移到本地 API'
  });
  if (!confirmed) {
    return;
  }
  try {
    const payload = await enqueueWrite(() => api.importProject({ project }));
    applyLoadedProject(payload);
    localStorage.removeItem(OLD_STORAGE_KEY);
    state.migrationAvailable = false;
    state.splitWarnings = [];
    state.reveal = false;
    state.attemptArm = 'B';
    renderAll();
    switchView('script');
    toast(`旧项目已迁移到本地 API（${payload.project.id}），旧 localStorage 副本已删除。`, 'success', 6500);
  } catch (error) {
    renderMigrationButton();
    if (!reportApiOffline(error)) {
      showTextDialog(
        '迁移失败',
        `${formatApiError(error)}\n\n旧项目仍保留在 localStorage（frameforge.project.v1），不会删除。`
      );
    }
  }
}

/* ---------------- 渲染入口 ---------------- */

function renderAll() {
  ensureSelection();
  renderHeader();
  renderTabs();
  renderScriptView();
  renderShotList();
  renderShotEditor();
  renderPacket();
  renderReviewView();
}

/* ---------------- 事件绑定 ---------------- */

function bindEvents() {
  document.addEventListener('click', (event) => {
    const element = event.target.closest('[data-action]');
    if (!element) {
      return;
    }
    const action = element.dataset.action;
    Promise.resolve(handleAction(action, element, event)).catch((error) => {
      console.error(error);
      toast(`操作失败：${error.message}`, 'error', 5000);
    });
  });

  document.addEventListener('submit', (event) => {
    if (event.target.id === 'shot-form') {
      event.preventDefault();
      handleSaveShot();
    } else if (event.target.id === 'attempt-form') {
      event.preventDefault();
      handleAttemptRegister();
    }
  });

  document.addEventListener(
    'toggle',
    (event) => {
      if (event.target?.id !== 'advanced-review') {
        return;
      }
      state.advancedOpen = event.target.open;
      if (state.advancedOpen) {
        renderAdvancedReview();
      } else {
        clearAdvancedReview();
      }
    },
    true
  );

  window.addEventListener('pagehide', () => {
    releaseDemoObjectUrl();
  });

  document.addEventListener('change', (event) => {
    const target = event.target;
    if (target.id === 'project-name') {
      if (!state.ready) {
        target.value = state.project.name;
        toast('本地 API 尚未连接，项目名未保存。', 'error');
        return;
      }
      const name = target.value.trim() || '未命名项目';
      state.project = { ...state.project, name, updatedAt: nowIso() };
      invalidateResplitPreview();
      persist();
      renderHeader();
      return;
    }
    if (target.classList.contains('target-toggle')) {
      handleTargetChange(target);
      return;
    }
    if (target.id === 'attempt-shot' || target.name === 'attempt-arm') {
      updateAttemptDraft({ resetTake: true });
      return;
    }
    if (target.id === 'attempt-sample-kind') {
      updateSampleField();
      return;
    }
    if (target.closest('#shot-form')) {
      state.editorDirty = true;
    }
  });

  document.addEventListener('input', (event) => {
    const target = event.target;
    if (target.id === 'script-input') {
      state.scriptDirty = true;
      invalidateResplitPreview({ notify: false });
      dom.scriptCount.textContent = `${target.value.length} 字`;
      dom.scriptHint.textContent = state.resplitStale
        ? '剧本有未拆镜修改，且原重拆预览已失效；请重新预览拆镜。'
        : '剧本有未拆镜修改，建议重新预览拆镜。';
      if (scriptSaveTimer) {
        clearTimeout(scriptSaveTimer);
      }
      scriptSaveTimer = setTimeout(() => {
        const result = setScriptText(state.project, target.value, { now: nowIso() });
        if (result.ok) {
          state.project = result.project;
          state.scriptDraftOnly =
            state.project.shots.length > 0 &&
            Boolean(state.serverProject) &&
            state.project.scriptText !== state.serverProject.scriptText;
          invalidateResplitPreview({ notify: false });
          if (state.scriptDraftOnly) {
            renderSaveStatus();
            renderScriptView();
          } else {
            persist();
          }
        }
      }, 350);
      return;
    }
    if (target.id === 'shot-search') {
      renderShotList();
      return;
    }
    if (target.closest('#shot-form')) {
      state.editorDirty = true;
      return;
    }
    if (target.id === 'attempt-sample-value') {
      return;
    }
  });

  dom.importFile.addEventListener('change', () => {
    const file = dom.importFile.files?.[0];
    dom.importFile.value = '';
    handleImportFile(file);
  });

  window.addEventListener('beforeunload', (event) => {
    if (state.editorDirty || state.scriptDirty) {
      event.preventDefault();
      event.returnValue = '';
    }
  });
}

async function handleAction(action, element) {
  switch (action) {
    case 'tab':
      switchView(element.dataset.tab);
      return;
    case 'goto-script':
      switchView('script');
      return;
    case 'goto-shots':
      switchView('shots');
      return;
    case 'import-project':
      dom.importFile.click();
      return;
    case 'save-retry':
      await handleSaveRetry();
      return;
    case 'migrate-local':
      await doMigrateLocalProject();
      return;
    case 'export-project':
      doExportProject();
      return;
    case 'reset-project':
      await doResetProject();
      return;
    case 'split':
      await doSplit();
      return;
    case 'apply-resplit':
      await doApplyResplit();
      return;
    case 'cancel-resplit':
      if (state.resplitBusy) {
        return;
      }
      state.pendingResplit = null;
      state.resplitStale = false;
      renderScriptView();
      toast('已取消重拆预览。', 'info');
      return;
    case 'load-sample':
      await doLoadSample();
      return;
    case 'open-shot': {
      const shotId = element.dataset.shotId;
      const changed = await selectShot(shotId);
      if (changed) {
        switchView('shots');
      }
      return;
    }
    case 'select-shot':
      await selectShot(element.dataset.shotId);
      return;
    case 'toggle-lock': {
      const button = element;
      const row = button.closest('.field-row');
      const pressed = button.getAttribute('aria-pressed') === 'true';
      button.setAttribute('aria-pressed', String(!pressed));
      button.textContent = pressed ? '锁定' : '已锁定';
      if (row) {
        row.classList.toggle('is-locked', !pressed);
      }
      state.editorDirty = true;
      return;
    }
    case 'add-check':
      doAddCheck();
      return;
    case 'remove-check':
      doRemoveCheck(element);
      return;
    case 'add-asset':
      await doAddAsset();
      return;
    case 'reroll':
      await doReroll();
      return;
    case 'reload-shot':
      doReloadShot();
      return;
    case 'force-save':
      await doForceSave();
      return;
    case 'copy-packet':
      doCopyPacket();
      return;
    case 'download-packet':
      doDownloadPacket();
      return;
    case 'copy-prompt':
      doCopyPrompt();
      return;
    case 'demo-verdict':
      await handleDemoVerdict(element.dataset.verdict);
      return;
    case 'demo-next':
      showNextDemoAttempt();
      return;
    case 'demo-goto-shots':
      gotoDemoShots();
      return;
    case 'demo-goto-reveal':
      gotoDemoReveal();
      return;
    case 'start-blind':
      startBlind();
      return;
    case 'submit-blind':
      await handleBlindSubmit();
      return;
    case 'later-blind':
      laterBlind();
      return;
    case 'reveal-toggle':
      state.reveal = !state.reveal;
      renderRevealSection();
      return;
    case 'view-source': {
      const attempt = state.project.attempts.find(
        (item) => item.id === element.dataset.attemptId
      );
      if (!attempt) {
        return;
      }
      const shot = getShot(state.project, attempt.shotId);
      const sourceTitle =
        attempt.attemptMode === 'historical'
          ? `样例输入 · ${attempt.candidateLabel || '历史候选'} · 不计首抽 · ${shot?.title || ''}`
          : `样例输入 · ${ARM_LABELS[attempt.arm]} · take ${attempt.take} · ${shot?.title || ''}`;
      showTextDialog(sourceTitle, attempt.source);
      return;
    }
    case 'delete-attempt': {
      const attempt = state.project.attempts.find(
        (item) => item.id === element.dataset.attemptId
      );
      if (!attempt) {
        return;
      }
      const confirmed = await askConfirm({
        title: '删除样片登记',
        message: '将删除这条未盲评的样例记录（不会删除任何视频文件）。此操作不可撤销。',
        confirmLabel: '删除',
        danger: true
      });
      if (!confirmed) {
        return;
      }
      const result = removeAttempt(state.project, attempt.id, { now: nowIso() });
      if (!result.ok) {
        toast(result.message, 'error');
        return;
      }
      state.project = result.project;
      state.blindSession = false;
      state.blindQueue = [];
      state.blindIndex = 0;
      invalidateResplitPreview();
      persist();
      renderHeader();
      renderReviewView();
      toast('样例记录已删除。', 'info');
      return;
    }
    case 'export-score':
      doExportScore();
      return;
    case 'export-jsonl':
      doExportJsonl();
      return;
    case 'copy-score-command':
      copyText(`node scripts/score.mjs ${scoreFileName()}`);
      return;
    case 'close-text':
      dom.textDialog.close();
      return;
    default:
      return;
  }
}

/* ---------------- 启动 ---------------- */

bindEvents();
renderAll();
renderSaveStatus();
bootstrap();
