import {
  loadState,
  saveState,
  resetState,
  onProgressChanged,
  getSyncableProgress,
  applyMergedProgress,
  loadDevicePrefs,
  saveDevicePrefs,
  resolveActiveDevice,
  resolveEffectiveNibSize,
  getDayProgress,
  getEffectiveStreak,
  markKanaRecognized,
  markListenTaskComplete,
  markKanaWritten,
  recordKanaAnswer,
  recordQuizCompletion,
  manualCheckInDay,
  getCompletedDaysCount,
  getMistakeIds,
  getMasteredCount,
  exportSyncCode,
  importSyncCode,
  exportBackupJson,
  importBackupJson,
  getLocalDateString
} from './storage.js';
import { audioEngine } from './audio.js';
import { WritingCanvas } from './canvas.js';
import { generateQuizSession } from './quiz.js';
import { VoiceRecorder, buildBlindDrillQuestion } from './pronunciation.js';
import {
  DriveSyncController,
  loadDriveConfig,
  saveDriveConfig,
  exportDriveConfigCode,
  importDriveConfigCode,
  isDriveConfigured
} from './drive-sync.js';

export const APP_VERSION = '4.3.0';

const VALID_VIEWS = ['today', 'chart', 'speak', 'write', 'quiz'];

const DEVICE_LABELS = {
  iphone: 'iPhone',
  ipad: 'iPad',
  s24ultra: 'S24 Ultra'
};

// ---------- Global App Context ----------
const app = {
  state: loadState(),
  devicePrefs: loadDevicePrefs(),
  activeDevice: 'iphone',

  kanaList: [],
  kanaById: new Map(),
  days: [],
  daysByNum: new Map(),
  confusables: [],
  confusablesByKanaId: new Map(),
  drills: [],
  drillsById: new Map(),

  activeView: 'today',
  selectedDay: 1,
  chartTab: 'hiragana',

  // Pronunciation Studio & Drills state
  speakSubTab: 'studio', // 'studio' | 'drills'
  speakPoolMode: 'today', // 'today' | 'hiragana' | 'katakana' | 'dakuten' | 'yoon'
  speakKanaId: null,
  recorder: new VoiceRecorder(),
  recordStatusText: '',
  isLoopingSpeak: false,
  isComparingSpeak: false,
  blindDrill: null,

  // Writing state
  writeKanaId: null,
  writePoolMode: 'today', // 'today' | 'hiragana' | 'katakana'
  writingCanvas: null,
  lastPalmNoticeAt: 0,

  // Quiz state
  quizSession: null,
  quizFeedback: null,

  // Modals, Cloud Sync & PWA install state
  driveSync: null,
  showDriveToken: false,
  activeFlashcardId: null,
  resetConfirmArmed: false,
  deferredInstallPrompt: null,
  installBannerDismissed: false,
  isStandalone:
    typeof window !== 'undefined' &&
    (window.matchMedia?.('(display-mode: standalone)').matches || window.navigator?.standalone === true),
  toastTimer: null
};

// Apply device mode & voice preference immediately before first render
function applyDeviceMode() {
  app.activeDevice = resolveActiveDevice(app.devicePrefs);
  document.documentElement.dataset.device = app.activeDevice;
  audioEngine.setVoiceMode(app.devicePrefs.voiceMode || 'female');

  const badgeLabel = document.getElementById('device-badge-label');
  const badgeBtn = document.getElementById('device-badge-btn');
  const label = DEVICE_LABELS[app.activeDevice] || 'iPhone';
  if (badgeLabel) {
    badgeLabel.textContent = label;
  }
  if (badgeBtn) {
    const modeNote = app.devicePrefs.deviceMode === 'auto' ? '自動偵測' : '手動指定';
    badgeBtn.title = `目前顯示模式：${label}（${modeNote}），點擊切換`;
    badgeBtn.setAttribute('aria-label', `目前裝置模式 ${label}，點擊切換`);
  }

  if (app.writingCanvas && !app.devicePrefs.nibSize) {
    const effectiveNib = resolveEffectiveNibSize(app.devicePrefs, app.activeDevice);
    app.writingCanvas.setNibSize(effectiveNib);
    updateStylusToolbarUI();
  }
}

applyDeviceMode();

// ---------- Helpers ----------
function escapeHtml(str) {
  if (str === null || str === undefined) return '';
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function showToast(message, duration = 2600) {
  const el = document.getElementById('toast');
  if (!el) return;
  el.textContent = message;
  el.hidden = false;
  if (app.toastTimer) clearTimeout(app.toastTimer);
  app.toastTimer = setTimeout(() => {
    el.hidden = true;
  }, duration);
}

function speakWithVisual(text, triggerEl, rateMode) {
  if (!text) return;
  app.isLoopingSpeak = false;
  app.isComparingSpeak = false;
  audioEngine.speak(text, {
    rateMode,
    onStart: () => {
      if (triggerEl) triggerEl.classList.add('playing');
    },
    onEnd: () => {
      if (triggerEl) triggerEl.classList.remove('playing');
    }
  });
}

function getScriptLabel(script) {
  return script === 'katakana' ? '片假名' : '平假名';
}

function getGroupLabel(group) {
  const map = {
    hiragana: '清音・平假名',
    katakana: '清音・片假名',
    dakuten: '濁音・半濁音',
    yoon: '拗音'
  };
  return map[group] || group;
}

function getSelectedDayData() {
  return app.daysByNum.get(app.selectedDay) || app.days[0] || null;
}

function getDefaultWriteKanaId(dayNum) {
  const day = app.daysByNum.get(dayNum);
  const progress = getDayProgress(app.state, dayNum);
  const targets = day?.targetKanaIds || [];
  const nextUnwritten = targets.find((id) => !progress.writtenIds.includes(id));
  return nextUnwritten || targets[0] || app.kanaList[0]?.id || null;
}

function getDefaultSpeakKanaId(dayNum) {
  const day = app.daysByNum.get(dayNum);
  const progress = getDayProgress(app.state, dayNum);
  const targets = day?.targetKanaIds || [];
  const nextUnseen = targets.find((id) => !progress.recognizedIds.includes(id));
  return nextUnseen || targets[0] || app.kanaList[0]?.id || null;
}

function getViewFromHash() {
  const raw = (window.location.hash || '').replace(/^#/, '').trim().toLowerCase();
  return VALID_VIEWS.includes(raw) ? raw : null;
}

function renderVoiceSwitcherHtml(sampleText = 'あ', compact = false) {
  const hasMale = audioEngine.hasMaleSupport();
  const meta = audioEngine.getVoiceMeta();
  let currentVoice = app.devicePrefs.voiceMode || 'female';
  if (currentVoice === 'male' && !hasMale) {
    currentVoice = 'female';
  }

  const femaleLabel = meta.female?.label || '女聲';
  const maleLabel = meta.male?.label || '男聲';
  const femaleShort = femaleLabel.replace(/（.*?）/g, '').trim() || '真人女聲';
  const maleShort = maleLabel.replace(/（.*?）/g, '').trim() || '真人男聲';

  const sourceInfo = audioEngine.getAudioSourceInfo(sampleText, currentVoice);
  const pills = [
    {
      id: 'female',
      label: compact ? `👩 ${femaleShort}（真人）` : `👩 ${femaleLabel}・真人感`
    }
  ];

  if (hasMale) {
    pills.push({
      id: 'male',
      label: compact ? `👨 ${maleShort}（真人）` : `👨 ${maleLabel}・真人感`
    });
  }

  pills.push({
    id: 'system',
    label: compact || hasMale ? '🔊 系統語音' : '🔊 系統語音（可選男／女聲）'
  });

  return `
    <div class="row-between" style="gap: 8px;">
      <div class="voice-switcher" role="radiogroup" aria-label="發音聲線切換">
        ${pills
          .map(
            (p) => `
            <button type="button" class="voice-pill ${currentVoice === p.id ? 'active' : ''}" data-action="set-voice-mode" data-voice="${p.id}" aria-pressed="${currentVoice === p.id}">
              ${escapeHtml(p.label)}
            </button>
          `
          )
          .join('')}
      </div>
      <span class="audio-source-tag ${sourceInfo.isHuman ? '' : 'system'}" title="目前使用的語音來源">
        ${sourceInfo.isHuman ? '✨ ' : ''}${escapeHtml(sourceInfo.label)}
      </span>
    </div>
  `;
}

function renderPronunciationBoxHtml(kana) {
  if (!kana || (!kana.mouthShape && !kana.pronunciationTip)) return '';
  return `
    <div class="pronunciation-box">
      <div class="row-between" style="gap: 8px; margin-bottom: 6px;">
        <strong>🗣️ 發音與嘴型秘訣</strong>
        ${kana.mouthShape ? `<span class="mouth-chip">👄 ${escapeHtml(kana.mouthShape)}</span>` : ''}
      </div>
      ${kana.pronunciationTip ? `<p class="pronunciation-tip" style="margin: 0;">${escapeHtml(kana.pronunciationTip)}</p>` : ''}
    </div>
  `;
}

function renderInstallBanner() {
  const banner = document.getElementById('install-banner');
  if (!banner) return;
  const shouldShow = Boolean(app.deferredInstallPrompt && !app.installBannerDismissed && !app.isStandalone);
  banner.hidden = !shouldShow;
}

async function triggerPwaInstall() {
  if (!app.deferredInstallPrompt) {
    openSyncModal();
    showToast('請參考設定視窗內的「加入主畫面」步驟安裝');
    return;
  }
  const promptEvent = app.deferredInstallPrompt;
  app.deferredInstallPrompt = null;
  renderInstallBanner();
  try {
    await promptEvent.prompt();
    const choice = await promptEvent.userChoice;
    if (choice?.outcome === 'accepted') {
      showToast('🎉 正在安裝 KanaStep 到主畫面！');
    }
  } catch {
    // User dismissed
  }
  renderSyncModalIfOpen();
}

function renderSyncModalIfOpen() {
  const modal = document.getElementById('sync-modal');
  if (modal && !modal.hidden) {
    renderSyncModal();
  }
}

function renderFlashcardModalIfOpen() {
  const modal = document.getElementById('flashcard-modal');
  if (modal && !modal.hidden) {
    renderFlashcardModal();
  }
}

// ---------- Data Bootstrap ----------
async function loadAllData() {
  const [kanaRes, planRes, confRes, drillsRes] = await Promise.all([
    fetch('./data/kana-data.json'),
    fetch('./data/curriculum-plan.json'),
    fetch('./data/confusables.json'),
    fetch('./data/pronunciation-drills.json').catch(() => null),
    audioEngine.loadManifest('./audio/audio-manifest.json')
  ]);

  if (!kanaRes.ok || !planRes.ok || !confRes.ok) {
    throw new Error('無法載入課程資料檔');
  }

  const [kanaJson, planJson, confJson] = await Promise.all([
    kanaRes.json(),
    planRes.json(),
    confRes.json()
  ]);

  let drillsJson = null;
  if (drillsRes && drillsRes.ok) {
    try {
      drillsJson = await drillsRes.json();
    } catch {
      drillsJson = null;
    }
  }

  app.kanaList = Array.isArray(kanaJson.kana) ? kanaJson.kana : [];
  app.kanaById = new Map(app.kanaList.map((k) => [k.id, k]));

  app.days = Array.isArray(planJson.days) ? planJson.days : [];
  app.daysByNum = new Map(app.days.map((d) => [Number(d.day), d]));

  app.confusables = Array.isArray(confJson.sets) ? confJson.sets : [];
  app.confusablesByKanaId = new Map();
  for (const set of app.confusables) {
    for (const id of set.kanaIds || []) {
      if (!app.confusablesByKanaId.has(id)) {
        app.confusablesByKanaId.set(id, []);
      }
      app.confusablesByKanaId.get(id).push(set);
    }
  }

  app.drills = Array.isArray(drillsJson?.drills) ? drillsJson.drills : [];
  app.drillsById = new Map(app.drills.map((d) => [d.id, d]));

  app.selectedDay = app.daysByNum.has(app.state.currentDay) ? app.state.currentDay : 1;
  app.writeKanaId = getDefaultWriteKanaId(app.selectedDay);
  app.speakKanaId = getDefaultSpeakKanaId(app.selectedDay);
}

// ---------- Top Bar & Navigation ----------
function renderHeaderAndNav() {
  applyDeviceMode();

  const streakEl = document.getElementById('streak-count');
  if (streakEl) {
    streakEl.textContent = String(getEffectiveStreak(app.state));
  }

  const speedLabelEl = document.getElementById('speed-toggle-label');
  const speedBtn = document.getElementById('speed-toggle-btn');
  const isSlow = app.state.settings.speechRate === 'slow';
  audioEngine.setRateMode(isSlow ? 'slow' : 'normal');
  if (speedLabelEl) {
    speedLabelEl.textContent = isSlow ? '慢速' : '正常';
  }
  if (speedBtn) {
    speedBtn.classList.toggle('slow', isSlow);
    speedBtn.setAttribute('aria-pressed', String(isSlow));
  }

  const mistakeCount = getMistakeIds(app.state).length;
  const badgeEl = document.getElementById('nav-mistake-badge');
  if (badgeEl) {
    badgeEl.textContent = String(mistakeCount);
    badgeEl.hidden = mistakeCount === 0;
  }

  document.querySelectorAll('.bottom-nav .nav-item').forEach((btn) => {
    const isActive = btn.dataset.view === app.activeView;
    btn.classList.toggle('active', isActive);
    if (isActive) {
      btn.setAttribute('aria-current', 'page');
    } else {
      btn.removeAttribute('aria-current');
    }
  });
}

function switchView(viewName, options = {}) {
  if (!VALID_VIEWS.includes(viewName)) return;

  if (app.activeView === 'write' && viewName !== 'write' && app.writingCanvas) {
    app.writingCanvas.destroy();
    app.writingCanvas = null;
  }

  if (app.activeView === 'speak' && viewName !== 'speak') {
    audioEngine.stopAll();
    app.isLoopingSpeak = false;
    app.isComparingSpeak = false;
    if (app.recorder.isRecording()) {
      app.recorder.stop();
    }
  }

  app.activeView = viewName;

  for (const name of VALID_VIEWS) {
    const sec = document.getElementById(`view-${name}`);
    if (!sec) continue;
    const isCurrent = name === viewName;
    sec.classList.toggle('active', isCurrent);
    sec.hidden = !isCurrent;
  }

  renderHeaderAndNav();

  if (viewName === 'today') {
    renderTodayView();
  } else if (viewName === 'chart') {
    renderChartView();
  } else if (viewName === 'speak') {
    if (options.subTab) {
      app.speakSubTab = options.subTab;
    }
    if (options.kanaId && app.kanaById.has(options.kanaId)) {
      app.speakKanaId = options.kanaId;
      app.recorder.clearRecording();
      app.recordStatusText = '';
      const day = getSelectedDayData();
      if (day && day.targetKanaIds.includes(options.kanaId)) {
        app.speakPoolMode = 'today';
      } else {
        const k = app.kanaById.get(options.kanaId);
        app.speakPoolMode = k?.group || 'hiragana';
      }
    } else if (!app.speakKanaId) {
      app.speakKanaId = getDefaultSpeakKanaId(app.selectedDay);
    }
    renderSpeakView();
  } else if (viewName === 'write') {
    if (options.kanaId && app.kanaById.has(options.kanaId)) {
      app.writeKanaId = options.kanaId;
      const day = getSelectedDayData();
      if (day && day.targetKanaIds.includes(options.kanaId)) {
        app.writePoolMode = 'today';
      } else {
        const k = app.kanaById.get(options.kanaId);
        app.writePoolMode = k?.script === 'katakana' ? 'katakana' : 'hiragana';
      }
    } else if (!app.writeKanaId) {
      app.writeKanaId = getDefaultWriteKanaId(app.selectedDay);
    }
    renderWriteView();
  } else if (viewName === 'quiz') {
    if (options.startMode) {
      startQuiz(options.startMode, options.focusConfusableSetId || null);
    } else {
      renderQuizView();
    }
  }

  window.scrollTo({ top: 0, behavior: 'instant' });
}

// ---------- VIEW 1: 今日作業儀表板 ----------
function renderTodayView() {
  const container = document.getElementById('view-today');
  const day = getSelectedDayData();
  if (!container || !day) return;

  const progress = getDayProgress(app.state, day.day);
  const targets = (day.targetKanaIds || []).map((id) => app.kanaById.get(id)).filter(Boolean);
  const recognizedCount = targets.filter((k) => progress.recognizedIds.includes(k.id)).length;
  const writtenCount = targets.filter((k) => progress.writtenIds.includes(k.id)).length;
  const completedDays = getCompletedDaysCount(app.state);
  const overallPercent = Math.round((completedDays / Math.max(1, app.days.length)) * 100);
  const dayTasksDone =
    (progress.tasks.listen ? 1 : 0) +
    (progress.tasks.write ? 1 : 0) +
    (progress.tasks.quiz ? 1 : 0);

  const nextDay = app.daysByNum.get(day.day + 1) || null;
  const nextDayChars = nextDay
    ? (nextDay.targetKanaIds || [])
        .slice(0, 6)
        .map((id) => app.kanaById.get(id)?.char)
        .filter(Boolean)
        .join('・')
    : '';

  const dayChipsHtml = app.days
    .map((d) => {
      const dp = app.state.days[d.day];
      const isDone = Boolean(dp?.completed);
      const isActive = d.day === day.day;
      const cls = ['day-chip', isDone ? 'completed' : '', isActive ? 'active' : ''].filter(Boolean).join(' ');
      return `
        <button type="button" class="${cls}" data-action="select-day" data-day="${d.day}" aria-label="切換至第 ${d.day} 天">
          <span>Day ${d.day}</span>
          <small aria-hidden="true">${isDone ? '✓ 完成' : '目標'}</small>
        </button>
      `;
    })
    .join('');

  const celebrationHtml = progress.completed
    ? `
      <div class="celebration-banner stack-sm" role="status">
        <div class="row-between">
          <strong>🎉 Day ${day.day} 今日作業完成並打卡成功！</strong>
          ${
            nextDay
              ? `<button type="button" class="btn btn-matcha btn-sm" data-action="go-next-day" data-day="${nextDay.day}">前往 Day ${nextDay.day} →</button>`
              : `<span class="badge badge-success">🏆 完成 21 天旅程</span>`
          }
        </div>
        <p style="margin-bottom:0;">${escapeHtml(day.encouragement || '太棒了，每天前進一小步，五十音自然就成為你的日常！')}</p>
      </div>
    `
    : '';

  const kanaPillsHtml = targets
    .map((k) => {
      const seen = progress.recognizedIds.includes(k.id);
      const written = progress.writtenIds.includes(k.id);
      const statusMark = [seen ? '✓' : '', written ? '✍' : ''].filter(Boolean).join('');
      return `
        <button type="button" class="kana-pill ${seen ? 'seen' : ''}" data-action="today-kana-tap" data-kana-id="${escapeHtml(k.id)}" aria-label="${escapeHtml(k.char)} 讀音 ${escapeHtml(k.romaji)}，點擊聽真人發音與發音秘訣">
          <strong class="kana-char">${escapeHtml(k.char)}</strong>
          <small class="kana-romaji">${escapeHtml(k.romaji)}${statusMark ? ` ${statusMark}` : ''}</small>
        </button>
      `;
    })
    .join('');

  const miniWordsHtml = (day.miniWords || [])
    .map(
      (w) => `
        <button type="button" class="word-chip" data-action="speak-word" data-word="${escapeHtml(w.word)}" aria-label="播放單字 ${escapeHtml(w.word)} ${escapeHtml(w.meaning)}">
          <div class="row-between" style="width:100%;">
            <strong class="word-jp">${escapeHtml(w.word)}</strong>
            <span aria-hidden="true">🔊</span>
          </div>
          <small class="word-meta">${escapeHtml(w.romaji)} · ${escapeHtml(w.meaning)}</small>
        </button>
      `
    )
    .join('');

  const reviewHint =
    Array.isArray(day.reviewDays) && day.reviewDays.length > 0
      ? `含 Day ${day.reviewDays.join('、')} 間隔複習`
      : '零基礎第一步，輕鬆建立手感';

  const firstTarget = targets[0] || null;
  const firstPronBox = firstTarget?.pronunciationTip
    ? `
      <div class="pronunciation-box" style="margin-top: 8px;">
        <div class="row-between" style="gap: 6px; margin-bottom: 4px;">
          <strong>🗣️ 今日發音焦點：${escapeHtml(firstTarget.char)}（${escapeHtml(firstTarget.romaji)}）</strong>
          ${firstTarget.mouthShape ? `<span class="mouth-chip">👄 ${escapeHtml(firstTarget.mouthShape)}</span>` : ''}
        </div>
        <p class="pronunciation-tip" style="margin: 0;">${escapeHtml(firstTarget.pronunciationTip)}</p>
      </div>
    `
    : '';

  container.innerHTML = `
    <div class="day-selector-strip" id="day-selector-strip" role="tablist" aria-label="21 天課程進度">
      ${dayChipsHtml}
    </div>

    <article class="hero-card stack-sm">
      <div class="row-between">
        <span class="badge badge-primary">${escapeHtml(day.phase || `第 ${day.day} 天`)}</span>
        <span class="muted-text">21 天總進度：${completedDays} / ${app.days.length}（${overallPercent}%）</span>
      </div>
      <div class="progress-bar" aria-label="21 天總進度 ${overallPercent}%">
        <div class="progress-fill" style="width: ${overallPercent}%"></div>
      </div>
      <h1 style="font-size: var(--text-2xl); line-height: var(--leading-tight); margin-bottom: 4px;">
        Day ${day.day}：${escapeHtml(day.title)}
      </h1>
      <p class="muted-text" style="margin-bottom: 0;">${escapeHtml(day.subtitle || '')}</p>
      <div class="row-actions" style="padding-top: 4px;">
        <span class="badge">今日目標 ${targets.length} 字</span>
        <span class="badge ${dayTasksDone === 3 ? 'badge-success' : 'badge-gentle'}">微作業 ${dayTasksDone} / 3</span>
      </div>
    </article>

    ${celebrationHtml}

    <section class="card stack-sm">
      <div class="row-between">
        <div>
          <h2 style="margin-bottom: 4px;">今日目標假名</h2>
          <p class="muted-text" style="margin-bottom: 0;">點一下聽真人日語發音、看嘴型秘訣與圖像口訣</p>
        </div>
        <div class="row-actions">
          <button type="button" class="btn btn-secondary btn-sm" data-action="go-speak-today">🎙️ 跟讀練習</button>
          ${
            !progress.tasks.listen
              ? `<button type="button" class="btn btn-ghost btn-sm" data-action="mark-listen-all">我都認識了 ✓</button>`
              : `<span class="badge badge-success">🎧 已完成認讀</span>`
          }
        </div>
      </div>
      ${renderVoiceSwitcherHtml(firstTarget?.char || 'あ', true)}
      <div class="kana-preview-row">
        ${kanaPillsHtml}
      </div>
      ${firstPronBox}
    </section>

    <section class="card stack-sm">
      <div class="row-between">
        <div>
          <h2 style="margin-bottom: 4px;">今日 3 步驟微作業</h2>
          <p class="muted-text" style="margin-bottom: 0;">每天 5～10 分鐘，三項完成自動打卡</p>
        </div>
        <span class="badge ${dayTasksDone === 3 ? 'badge-success' : 'badge-primary'}">${dayTasksDone} / 3</span>
      </div>

      <div class="task-list">
        <button type="button" class="task-card ${progress.tasks.listen ? 'done' : ''}" data-action="task-listen">
          <div style="display:flex;align-items:center;gap:12px;min-width:0;">
            <span style="font-size:1.5rem;flex-shrink:0;" aria-hidden="true">${progress.tasks.listen ? '✅' : '🎧'}</span>
            <div style="min-width:0;">
              <strong>1. 聽讀與發音跟讀</strong>
              <div class="muted-text">聽完今日假名真人發音與嘴型秘訣（已看 ${recognizedCount} / ${targets.length}）</div>
            </div>
          </div>
          <span class="badge ${progress.tasks.listen ? 'badge-success' : 'badge-primary'}">${progress.tasks.listen ? '再看一次' : '開始 →'}</span>
        </button>

        <button type="button" class="task-card ${progress.tasks.write ? 'done' : ''}" data-action="task-write">
          <div style="display:flex;align-items:center;gap:12px;min-width:0;">
            <span style="font-size:1.5rem;flex-shrink:0;" aria-hidden="true">${progress.tasks.write ? '✅' : '✍️'}</span>
            <div style="min-width:0;">
              <strong>2. 手寫描紅練習</strong>
              <div class="muted-text">在米字格畫布練習今日假名（已完成 ${writtenCount} / ${targets.length}）</div>
            </div>
          </div>
          <span class="badge ${progress.tasks.write ? 'badge-success' : 'badge-primary'}">${progress.tasks.write ? '繼續練' : '去手寫 →'}</span>
        </button>

        <button type="button" class="task-card ${progress.tasks.quiz ? 'done' : ''}" data-action="task-quiz">
          <div style="display:flex;align-items:center;gap:12px;min-width:0;">
            <span style="font-size:1.5rem;flex-shrink:0;" aria-hidden="true">${progress.tasks.quiz ? '✅' : '🎯'}</span>
            <div style="min-width:0;">
              <strong>3. 互動綜合測驗</strong>
              <div class="muted-text">${
                progress.tasks.quiz
                  ? `已完成測驗（最佳 ${progress.quizBestScore} / ${progress.quizTotal} 題）`
                  : `5～8 題輕鬆測驗・${escapeHtml(reviewHint)}`
              }</div>
            </div>
          </div>
          <span class="badge ${progress.tasks.quiz ? 'badge-success' : 'badge-primary'}">${progress.tasks.quiz ? '再測一次' : '去測驗 →'}</span>
        </button>
      </div>

      ${
        !progress.completed && dayTasksDone === 3
          ? `<div class="row-actions" style="padding-top: 6px;"><button type="button" class="btn btn-matcha" data-action="manual-checkin">✨ 一鍵完成 Day ${day.day} 打卡</button></div>`
          : ''
      }
    </section>

    ${
      miniWordsHtml
        ? `
        <section class="card stack-sm">
          <div>
            <h2 style="margin-bottom: 4px;">今日實用小單字</h2>
            <p class="muted-text" style="margin-bottom: 0;">只用已學假名就能讀懂，點一下聽真人日語發音</p>
          </div>
          <div class="mini-words-grid">
            ${miniWordsHtml}
          </div>
        </section>
      `
        : ''
    }

    ${
      nextDay
        ? `
        <section class="card">
          <div class="row-between">
            <div>
              <span class="badge">明日預告</span>
              <h3 style="margin: 6px 0 4px;">Day ${nextDay.day}：${escapeHtml(nextDay.title)}</h3>
              <p class="muted-text" style="margin-bottom: 0;">${escapeHtml(nextDayChars)}</p>
            </div>
            <button type="button" class="btn btn-secondary btn-sm" data-action="select-day" data-day="${nextDay.day}">先看 Day ${nextDay.day}</button>
          </div>
        </section>
      `
        : ''
    }
  `;

  requestAnimationFrame(() => {
    const activeChip = container.querySelector('.day-chip.active');
    if (activeChip && typeof activeChip.scrollIntoView === 'function') {
      activeChip.scrollIntoView({ behavior: 'smooth', inline: 'center', block: 'nearest' });
    }
  });
}

// ---------- VIEW 2: 互動五十音表 ----------
const BASIC_ROWS = ['a', 'ka', 'sa', 'ta', 'na', 'ha', 'ma', 'ya', 'ra', 'wa', 'n'];
const BASIC_COLS = ['a', 'i', 'u', 'e', 'o'];
const DAKUTEN_ROWS = ['ga', 'za', 'da', 'ba', 'pa'];
const YOON_ROWS = ['kya', 'sha', 'cha', 'nya', 'hya', 'mya', 'rya', 'gya', 'ja', 'bya', 'pya'];
const YOON_COLS = ['ya', 'yu', 'yo'];

function renderKanaCell(kana, todaySet) {
  if (!kana) {
    return `<div class="kana-cell empty" aria-hidden="true"></div>`;
  }
  const mastery = app.state.mastery[kana.id] || 0;
  const isWeak = Boolean(app.state.mistakes[kana.id]);
  const isToday = todaySet.has(kana.id);
  const cls = [
    'kana-cell',
    isToday ? 'today' : '',
    isWeak ? 'weak' : '',
    !isWeak && mastery >= 2 ? 'mastered' : ''
  ]
    .filter(Boolean)
    .join(' ');

  return `
    <button type="button" class="${cls}" data-action="chart-kana-tap" data-kana-id="${escapeHtml(kana.id)}" aria-label="${escapeHtml(kana.char)} ${escapeHtml(kana.romaji)}">
      <strong class="kana-char">${escapeHtml(kana.char)}</strong>
      <small class="kana-romaji">${escapeHtml(kana.romaji)}</small>
    </button>
  `;
}

function renderMatrixSection(items, rowOrder, colOrder, todaySet, heading = '') {
  const byRowCol = new Map();
  const placed = new Set();

  for (const item of items) {
    const key = `${item.row}:${item.col}`;
    if (!byRowCol.has(key)) {
      byRowCol.set(key, item);
    }
  }

  const cells = [];
  for (const row of rowOrder) {
    const rowItems = colOrder.map((col) => byRowCol.get(`${row}:${col}`) || null);
    if (row === 'n' && rowItems.every((x) => !x)) {
      const nItem = items.find((i) => i.row === 'n');
      if (nItem) rowItems[0] = nItem;
    }
    if (rowItems.every((x) => !x)) continue;

    for (const item of rowItems) {
      if (item) placed.add(item.id);
      cells.push(renderKanaCell(item, todaySet));
    }
  }

  const leftovers = items.filter((item) => !placed.has(item.id));
  for (const item of leftovers) {
    cells.push(renderKanaCell(item, todaySet));
  }

  const gridClass = colOrder.length === 3 ? 'kana-grid cols-3' : 'kana-grid';
  const gridColsAttr = colOrder.length === 3 ? ' data-cols="3"' : '';
  return `
    <section class="card stack-sm">
      ${heading ? `<h3 style="margin-bottom: 6px;">${escapeHtml(heading)}</h3>` : ''}
      <div class="${gridClass}"${gridColsAttr}>
        ${cells.join('')}
      </div>
    </section>
  `;
}

function renderChartView() {
  const container = document.getElementById('view-chart');
  if (!container) return;

  const day = getSelectedDayData();
  const todaySet = new Set(day?.targetKanaIds || []);

  const tabs = [
    { id: 'hiragana', label: '平假名 (46)' },
    { id: 'katakana', label: '片假名 (46)' },
    { id: 'dakuten', label: '濁音/半濁音' },
    { id: 'yoon', label: '拗音' },
    { id: 'confusables', label: '易混淆特訓' }
  ];

  const tabsHtml = tabs
    .map(
      (t) => `
      <button type="button" class="segment-tab ${app.chartTab === t.id ? 'active' : ''}" data-action="switch-chart-tab" data-tab="${t.id}">
        ${escapeHtml(t.label)}
      </button>
    `
    )
    .join('');

  let bodyHtml = '';

  if (app.chartTab === 'hiragana') {
    const list = app.kanaList.filter((k) => k.group === 'hiragana');
    bodyHtml = renderMatrixSection(list, BASIC_ROWS, BASIC_COLS, todaySet, '平假名清音 46 字（點擊聽真人發音與發音秘訣）');
  } else if (app.chartTab === 'katakana') {
    const list = app.kanaList.filter((k) => k.group === 'katakana');
    bodyHtml = renderMatrixSection(list, BASIC_ROWS, BASIC_COLS, todaySet, '片假名清音 46 字（外來語必備）');
  } else if (app.chartTab === 'dakuten') {
    const hList = app.kanaList.filter((k) => k.group === 'dakuten' && k.script === 'hiragana');
    const kList = app.kanaList.filter((k) => k.group === 'dakuten' && k.script === 'katakana');
    bodyHtml =
      renderMatrixSection(hList, DAKUTEN_ROWS, BASIC_COLS, todaySet, '平假名・濁音與半濁音（25 字）') +
      (kList.length > 0
        ? renderMatrixSection(kList, DAKUTEN_ROWS, BASIC_COLS, todaySet, '片假名・濁音與半濁音（25 字）')
        : '');
  } else if (app.chartTab === 'yoon') {
    const hList = app.kanaList.filter((k) => k.group === 'yoon' && k.script === 'hiragana');
    const kList = app.kanaList.filter((k) => k.group === 'yoon' && k.script === 'katakana');
    bodyHtml =
      renderMatrixSection(hList, YOON_ROWS, YOON_COLS, todaySet, '平假名・拗音（い段＋小ゃゅょ）') +
      (kList.length > 0
        ? renderMatrixSection(kList, YOON_ROWS, YOON_COLS, todaySet, '片假名・拗音（イ段＋小ャュョ）')
        : '');
  } else if (app.chartTab === 'confusables') {
    bodyHtml = `
      <div class="confusable-list">
        ${app.confusables
          .map((set) => {
            const setKana = (set.kanaIds || []).map((id) => app.kanaById.get(id)).filter(Boolean);
            const pills = setKana
              .map(
                (k) => `
                <button type="button" class="kana-pill" data-action="chart-kana-tap" data-kana-id="${escapeHtml(k.id)}">
                  <strong class="kana-char">${escapeHtml(k.char)}</strong>
                  <small class="kana-romaji">${escapeHtml(k.romaji)}</small>
                </button>
              `
              )
              .join('');

            return `
              <article class="confusable-card stack-sm">
                <div class="row-between">
                  <div class="row-actions">
                    <h3 style="margin-bottom:0;">${escapeHtml(set.title)}</h3>
                    <span class="badge">${escapeHtml(getScriptLabel(set.script))}</span>
                  </div>
                  <button type="button" class="btn btn-secondary btn-sm" data-action="train-confusable" data-set-id="${escapeHtml(set.id)}">
                    🎯 特訓這組
                  </button>
                </div>
                <div class="kana-preview-row">${pills}</div>
                <div class="mnemonic-box">
                  <strong>💡 辨別技巧：</strong>${escapeHtml(set.tip)}
                </div>
              </article>
            `;
          })
          .join('')}
      </div>
    `;
  }

  const legendHtml =
    app.chartTab !== 'confusables'
      ? `
      <div class="row-actions" aria-label="學習狀態圖例">
        <span class="badge badge-primary">● 今日目標</span>
        <span class="badge badge-success">✓ 已掌握</span>
        <span class="badge badge-gentle">● 易錯待複習</span>
      </div>
    `
      : '';

  container.innerHTML = `
    <div class="segment-tabs" role="tablist" aria-label="五十音分類">
      ${tabsHtml}
    </div>
    ${legendHtml}
    ${bodyHtml}
  `;
}

// ---------- VIEW 3: 🎙️ 發音特訓（Shadowing 跟讀錄音 + 發音辨析與盲聽） ----------
function getSpeakKanaPool() {
  const day = getSelectedDayData();
  if (app.speakPoolMode === 'today' && day) {
    const list = (day.targetKanaIds || []).map((id) => app.kanaById.get(id)).filter(Boolean);
    if (list.length > 0) return list;
  }
  if (app.speakPoolMode === 'katakana') {
    return app.kanaList.filter((k) => k.group === 'katakana');
  }
  if (app.speakPoolMode === 'dakuten') {
    return app.kanaList.filter((k) => k.group === 'dakuten' && k.script === 'hiragana');
  }
  if (app.speakPoolMode === 'yoon') {
    return app.kanaList.filter((k) => k.group === 'yoon' && k.script === 'hiragana');
  }
  return app.kanaList.filter((k) => k.group === 'hiragana');
}

function renderSpeakView() {
  const container = document.getElementById('view-speak');
  if (!container) return;

  const subTabsHtml = `
    <div class="segment-tabs" role="tablist" aria-label="發音特訓模式">
      <button type="button" class="segment-tab ${app.speakSubTab === 'studio' ? 'active' : ''}" data-action="switch-speak-subtab" data-subtab="studio">
        🎙️ 跟讀錄音工作台
      </button>
      <button type="button" class="segment-tab ${app.speakSubTab === 'drills' ? 'active' : ''}" data-action="switch-speak-subtab" data-subtab="drills">
        👂 發音辨析特訓 (${app.drills.length})
      </button>
    </div>
  `;

  if (app.speakSubTab === 'drills') {
    renderSpeakDrillsView(container, subTabsHtml);
    return;
  }

  const day = getSelectedDayData();
  const progress = day ? getDayProgress(app.state, day.day) : null;
  const pool = getSpeakKanaPool();

  if (!app.speakKanaId || !app.kanaById.has(app.speakKanaId)) {
    app.speakKanaId = pool[0]?.id || app.kanaList[0]?.id;
  }
  const currentKana = app.kanaById.get(app.speakKanaId);
  if (!currentKana) return;

  const dayTargets = day?.targetKanaIds || [];
  const seenCount = dayTargets.filter((id) => progress?.recognizedIds.includes(id)).length;
  const isCurrentSeen = Boolean(progress?.recognizedIds.includes(currentKana.id));
  const isRecording = app.recorder.isRecording();
  const hasRecording = Boolean(app.recorder.getBlobUrl());
  const micSupported = VoiceRecorder.isSupported();

  const statusMsg =
    app.recordStatusText ||
    (isRecording
      ? '🔴 正在錄音中… 唸完再點一次停止（最長 6 秒）'
      : hasRecording
      ? '✅ 錄音完成！點下方「真人 → 我 連續比對」立刻聽差異'
      : micSupported
      ? '先聽一次真人示範，再按下麥克風唸出來跟真人比對吧！'
      : '此瀏覽器不支援錄音，但仍可完整使用真人示範、慢速與連讀 3 次跟讀喔！');

  const stripHtml = pool
    .map((k) => {
      const isActive = k.id === currentKana.id;
      const isDone = Boolean(progress?.recognizedIds.includes(k.id));
      return `
        <button type="button" class="char-strip-btn ${isActive ? 'active' : ''} ${isDone ? 'done' : ''}" data-action="select-speak-kana" data-kana-id="${escapeHtml(k.id)}">
          <span>${escapeHtml(k.char)}</span>
          <small>${isDone ? '✓' : escapeHtml(k.romaji)}</small>
        </button>
      `;
    })
    .join('');

  container.innerHTML = `
    ${subTabsHtml}

    <div class="card stack-sm" style="padding: var(--space-3) var(--space-4);">
      ${renderVoiceSwitcherHtml(currentKana.char, false)}
    </div>

    <div class="segment-tabs" role="tablist" aria-label="跟讀字庫切換">
      <button type="button" class="segment-tab ${app.speakPoolMode === 'today' ? 'active' : ''}" data-action="switch-speak-pool" data-pool="today">
        Day ${day?.day || 1} 目標 (${seenCount}/${dayTargets.length})
      </button>
      <button type="button" class="segment-tab ${app.speakPoolMode === 'hiragana' ? 'active' : ''}" data-action="switch-speak-pool" data-pool="hiragana">
        平假名
      </button>
      <button type="button" class="segment-tab ${app.speakPoolMode === 'katakana' ? 'active' : ''}" data-action="switch-speak-pool" data-pool="katakana">
        片假名
      </button>
      <button type="button" class="segment-tab ${app.speakPoolMode === 'dakuten' ? 'active' : ''}" data-action="switch-speak-pool" data-pool="dakuten">
        濁音/半濁音
      </button>
      <button type="button" class="segment-tab ${app.speakPoolMode === 'yoon' ? 'active' : ''}" data-action="switch-speak-pool" data-pool="yoon">
        拗音
      </button>
    </div>

    <div class="char-strip" aria-label="選擇要跟讀的假名">
      ${stripHtml}
    </div>

    <div class="speak-layout">
      <article class="shadowing-card card stack-md">
        <div class="row-between">
          <div class="row-actions">
            <span class="badge badge-primary">${escapeHtml(getGroupLabel(currentKana.group))}</span>
            ${currentKana.pairChar ? `<span class="badge">對應 ${escapeHtml(currentKana.pairChar)}</span>` : ''}
          </div>
          ${isCurrentSeen ? '<span class="badge badge-success">✓ 已跟讀</span>' : ''}
        </div>

        <div style="text-align:center;">
          <div class="big-kana">${escapeHtml(currentKana.char)}</div>
          <div style="font-size:var(--text-2xl);font-weight:700;color:var(--color-primary);">${escapeHtml(currentKana.romaji)}</div>
        </div>

        ${renderPronunciationBoxHtml(currentKana)}

        <div class="playback-controls" role="group" aria-label="真人發音播放控制">
          <button type="button" id="speak-play-normal" class="audio-btn" data-action="speak-kana" data-text="${escapeHtml(currentKana.char)}">
            🔊 真人示範
          </button>
          <button type="button" id="speak-play-slow" class="audio-btn" data-action="speak-kana-slow" data-text="${escapeHtml(currentKana.char)}">
            🐢 0.7x 慢速
          </button>
          <button type="button" id="speak-play-loop" class="audio-btn loop-btn ${app.isLoopingSpeak ? 'playing' : ''}" data-action="speak-repeat" data-text="${escapeHtml(currentKana.char)}">
            ${app.isLoopingSpeak ? '⏹ 停止連讀' : '🔁 連讀 3 次'}
          </button>
        </div>

        ${
          currentKana.exampleWord
            ? `
            <div class="stack-sm">
              <span class="muted-text" style="font-weight:700;">在真實單字裡聽看看：</span>
              <button type="button" class="word-chip" style="width:100%;" data-action="speak-word" data-word="${escapeHtml(currentKana.exampleWord.word)}">
                <div class="row-between" style="width:100%;">
                  <strong class="word-jp">${escapeHtml(currentKana.exampleWord.word)}</strong>
                  <span aria-hidden="true">🔊</span>
                </div>
                <small class="word-meta">${escapeHtml(currentKana.exampleWord.romaji)} · ${escapeHtml(currentKana.exampleWord.meaning)}</small>
              </button>
            </div>
          `
            : ''
        }
      </article>

      <aside class="record-panel card stack-md">
        <div>
          <h3 style="margin-bottom: 4px;">🎙️ 錄音自測與真人比對</h3>
          <p class="muted-text" style="margin-bottom: 0;">所有錄音只留在你的裝置本機記憶體，絕不上傳伺服器</p>
        </div>

        <button type="button" id="record-toggle-btn" class="record-btn ${isRecording ? 'recording' : ''}" data-action="toggle-record" aria-pressed="${isRecording}">
          <span aria-hidden="true">${isRecording ? '⏹' : '🎙️'}</span>
          <span>${isRecording ? '點我停止錄音' : '按一下開始錄音跟讀'}</span>
        </button>

        <div id="record-status" class="record-status" role="status">${escapeHtml(statusMsg)}</div>

        ${
          hasRecording
            ? `
            <div class="compare-bar">
              <button type="button" id="play-user-btn" class="btn btn-secondary btn-sm" data-action="play-user-recording">
                ▶️ 聽我的錄音
              </button>
              <button type="button" id="play-compare-btn" class="btn btn-primary btn-sm ${app.isComparingSpeak ? 'playing' : ''}" data-action="play-ab-comparison">
                🔁 真人 → 我 連續比對
              </button>
            </div>
          `
            : ''
        }

        <div class="mnemonic-box">
          <strong>💡 順便記住字形口訣</strong>
          <p style="margin: 4px 0 0;">${escapeHtml(currentKana.mnemonic || '')}</p>
        </div>

        <div class="row-between" style="margin-top: auto;">
          <button type="button" class="btn btn-secondary btn-sm" data-action="speak-go-write" data-kana-id="${escapeHtml(currentKana.id)}">
            ✍️ 去手寫這字
          </button>
          <button type="button" class="btn btn-matcha" id="speak-complete-btn" data-action="complete-speak-kana">
            完成這字跟讀 ✓
          </button>
        </div>
      </aside>
    </div>
  `;
}

function renderSpeakDrillsView(container, subTabsHtml) {
  const blind = app.blindDrill;

  let blindPanelHtml = '';
  if (blind) {
    const answered = blind.answeredId !== null;
    const target = blind.target;
    const optionsHtml = blind.options
      .map((opt) => {
        let extra = '';
        if (answered) {
          if (opt.id === target.id) extra = 'correct';
          else if (opt.id === blind.answeredId && !blind.isCorrect) extra = 'wrong';
        }
        return `
          <button type="button" class="quiz-option ${extra}" data-action="answer-blind-drill" data-kana-id="${escapeHtml(opt.id)}" ${answered ? 'disabled' : ''}>
            <span>${escapeHtml(opt.char)}</span>
            <small style="font-size:0.75rem;color:var(--text-secondary);">${answered ? escapeHtml(opt.romaji) : '點我作答'}</small>
          </button>
        `;
      })
      .join('');

    let feedbackHtml = '';
    if (answered) {
      feedbackHtml = `
        <div class="feedback-panel ${blind.isCorrect ? 'success' : 'gentle'} stack-sm" role="status">
          <div class="row-between">
            <strong>${
              blind.isCorrect
                ? `✨ 聽得很準！剛剛念的是「${escapeHtml(target.char)}（${escapeHtml(target.romaji)}）」`
                : `🌿 差一點！剛剛念的是「${escapeHtml(target.char)}（${escapeHtml(target.romaji)}）」`
            }</strong>
            <button type="button" class="audio-btn btn-sm" data-action="speak-kana" data-text="${escapeHtml(target.char)}">🔊 再聽一次</button>
          </div>
          ${renderPronunciationBoxHtml(target)}
          <div class="drill-pair-row">
            ${blind.options
              .map(
                (opt) => `
                <button type="button" class="drill-pair-btn" data-action="speak-kana" data-text="${escapeHtml(opt.char)}">
                  <strong>${escapeHtml(opt.char)}</strong>
                  <small>${escapeHtml(opt.romaji)} 🔊</small>
                </button>
              `
              )
              .join('')}
          </div>
          <div class="row-actions" style="justify-content:flex-end;">
            <button type="button" class="btn btn-primary btn-sm" data-action="next-blind-drill" data-drill-id="${escapeHtml(blind.drillId)}">
              🎧 再聽一題 →
            </button>
          </div>
        </div>
      `;
    }

    blindPanelHtml = `
      <article class="card stack-sm" id="blind-drill-card" style="border: 1.5px solid var(--color-primary-border);">
        <div class="row-between">
          <div>
            <span class="badge badge-primary">🎧 立即盲聽小測驗</span>
            <h3 style="margin: 6px 0 0;">${escapeHtml(blind.drillTitle)}</h3>
          </div>
          <button type="button" class="btn btn-ghost btn-sm" data-action="close-blind-drill">✕ 關閉</button>
        </div>
        ${blind.pairNote ? `<p class="muted-text" style="margin-bottom:0;">對比重點：${escapeHtml(blind.pairNote)}</p>` : ''}
        <div class="row-actions" style="justify-content:center; padding: 8px 0;">
          <button type="button" id="blind-audio-btn" class="audio-btn" data-action="speak-kana" data-text="${escapeHtml(target.char)}">
            🔊 播放考題真人發音
          </button>
          <button type="button" class="audio-btn btn-sm" data-action="speak-kana-slow" data-text="${escapeHtml(target.char)}">
            🐢 慢速再聽
          </button>
        </div>
        <div class="quiz-options">
          ${optionsHtml}
        </div>
        ${feedbackHtml}
      </article>
    `;
  }

  const drillsHtml =
    app.drills.length > 0
      ? `
      <div class="drill-grid">
        ${app.drills
          .map((drill) => {
            const pairsHtml = (drill.pairs || [])
              .map((pair) => {
                const pairKana = (pair.kanaIds || []).map((id) => app.kanaById.get(id)).filter(Boolean);
                if (pairKana.length === 0) return '';
                return `
                  <div class="stack-sm">
                    <div class="drill-pair-row">
                      ${pairKana
                        .map(
                          (k) => `
                          <button type="button" class="drill-pair-btn" data-action="speak-kana" data-text="${escapeHtml(k.char)}" aria-label="聽 ${escapeHtml(k.char)} ${escapeHtml(k.romaji)} 發音">
                            <strong>${escapeHtml(k.char)}</strong>
                            <small>${escapeHtml(k.romaji)} 🔊</small>
                            ${k.mouthShape ? `<span class="mouth-chip" style="font-size:0.68rem;">${escapeHtml(k.mouthShape)}</span>` : ''}
                          </button>
                        `
                        )
                        .join('')}
                    </div>
                    ${pair.note ? `<p class="muted-text" style="margin: 0; font-size: var(--text-xs);">${escapeHtml(pair.note)}</p>` : ''}
                  </div>
                `;
              })
              .join('');

            const wordsHtml = (drill.practiceWords || [])
              .map(
                (w) => `
                <button type="button" class="word-chip" data-action="speak-word" data-word="${escapeHtml(w.word)}">
                  <div class="row-between" style="width:100%;">
                    <strong class="word-jp">${escapeHtml(w.word)}</strong>
                    <span aria-hidden="true">🔊</span>
                  </div>
                  <small class="word-meta">${escapeHtml(w.romaji)} · ${escapeHtml(w.meaning)}</small>
                </button>
              `
              )
              .join('');

            return `
              <article class="drill-card card stack-sm">
                <div class="row-between">
                  <div>
                    <span class="badge">${escapeHtml(drill.category || '發音辨析')}</span>
                    <h3 style="margin: 6px 0 0;">${escapeHtml(drill.title)}</h3>
                  </div>
                  <button type="button" class="btn btn-primary btn-sm" data-action="start-blind-drill" data-drill-id="${escapeHtml(drill.id)}">
                    🎧 盲聽小測
                  </button>
                </div>

                <div class="pronunciation-box">
                  <p class="pronunciation-tip" style="margin: 0;">${escapeHtml(drill.focusTip || '')}</p>
                </div>

                <div class="stack-sm">
                  ${pairsHtml}
                </div>

                ${
                  wordsHtml
                    ? `
                    <div class="stack-sm">
                      <span class="muted-text" style="font-weight:700; font-size: var(--text-xs);">實戰單字點讀對照：</span>
                      <div class="mini-words-grid">
                        ${wordsHtml}
                      </div>
                    </div>
                  `
                    : ''
                }
              </article>
            `;
          })
          .join('')}
      </div>
    `
      : `<div class="card"><p class="muted-text">發音辨析題庫載入中…</p></div>`;

  container.innerHTML = `
    ${subTabsHtml}
    <div class="card stack-sm" style="padding: var(--space-3) var(--space-4);">
      ${renderVoiceSwitcherHtml('う', false)}
    </div>
    ${blindPanelHtml}
    ${drillsHtml}
  `;
}

function handleToggleRecord() {
  if (app.recorder.isRecording()) {
    app.recorder.stop();
    return;
  }

  audioEngine.stopAll();
  app.isLoopingSpeak = false;
  app.isComparingSpeak = false;
  app.recordStatusText = '🔴 正在錄音中… 0.0s / 6.0s';

  app.recorder.start({
    onTick: (elapsed, max) => {
      const statusEl = document.getElementById('record-status');
      const txt = `🔴 正在錄音中… ${elapsed.toFixed(1)}s / ${max.toFixed(0)}s（唸完再按一次停止）`;
      app.recordStatusText = txt;
      if (statusEl) statusEl.textContent = txt;
    },
    onStop: (blobUrl) => {
      app.recordStatusText = blobUrl
        ? '✅ 錄音完成！點下方「真人 → 我 連續比對」聽看看差異吧'
        : '沒有收到聲音，請再按一次麥克風試試看';
      renderSpeakView();
    },
    onError: (msg) => {
      app.recordStatusText = msg;
      showToast(msg, 3600);
      renderSpeakView();
    }
  }).then((started) => {
    if (started) {
      renderSpeakView();
    }
  });
}

function handleCompleteSpeakKana() {
  const day = getSelectedDayData();
  const kanaId = app.speakKanaId;
  if (!kanaId || !day) return;

  audioEngine.stopAll();
  app.recorder.clearRecording();
  app.recordStatusText = '';

  const targetIds = day.targetKanaIds || [];
  const { newlyListenDone, newlyDayCompleted } = markKanaRecognized(app.state, day.day, kanaId, targetIds);
  renderHeaderAndNav();

  if (newlyDayCompleted) {
    audioEngine.playCelebration();
    showToast(`🎉 太棒了！Day ${day.day} 三項作業全完成並打卡成功！`, 3500);
  } else if (newlyListenDone) {
    audioEngine.playSuccessChime();
    showToast('🎧 今日聽讀與發音跟讀全數完成！接下來可以去手寫囉', 3000);
  } else {
    audioEngine.playSuccessChime();
    showToast('發音跟讀很棒！已記錄進度 ✓');
  }

  const pool = getSpeakKanaPool();
  const progress = getDayProgress(app.state, day.day);
  const currentIndex = pool.findIndex((k) => k.id === kanaId);
  const nextUnseen =
    pool.slice(currentIndex + 1).find((k) => !progress.recognizedIds.includes(k.id)) ||
    pool.find((k) => !progress.recognizedIds.includes(k.id)) ||
    pool[(currentIndex + 1) % Math.max(1, pool.length)];

  if (nextUnseen && nextUnseen.id !== kanaId) {
    app.speakKanaId = nextUnseen.id;
  }
  renderSpeakView();
}

// ---------- VIEW 4: 手寫描紅畫布（支援 S Pen / Apple Pencil 防誤觸與筆尖粗細） ----------
function getWriteKanaPool() {
  const day = getSelectedDayData();
  if (app.writePoolMode === 'today' && day) {
    const list = (day.targetKanaIds || []).map((id) => app.kanaById.get(id)).filter(Boolean);
    if (list.length > 0) return list;
  }
  if (app.writePoolMode === 'katakana') {
    return app.kanaList.filter((k) => k.group === 'katakana');
  }
  return app.kanaList.filter((k) => k.group === 'hiragana');
}

function getWriteIdleHint() {
  return app.devicePrefs.stylusOnly ? '僅手寫筆模式' : '在米字格內描寫';
}

function updateStylusToolbarUI() {
  const stylusBtn = document.getElementById('stylus-only-btn');
  const stylusOnly = Boolean(app.devicePrefs.stylusOnly);
  if (stylusBtn) {
    stylusBtn.classList.toggle('active', stylusOnly);
    stylusBtn.setAttribute('aria-pressed', String(stylusOnly));
    stylusBtn.innerHTML = `<span aria-hidden="true">${stylusOnly ? '🖊️' : '✋'}</span><span>${stylusOnly ? '僅手寫筆：開' : '防手掌誤觸'}</span>`;
  }

  const effectiveNib = resolveEffectiveNibSize(app.devicePrefs, app.activeDevice);
  document.querySelectorAll('.nib-group .nib-btn').forEach((btn) => {
    const isActive = btn.dataset.nib === effectiveNib;
    btn.classList.toggle('active', isActive);
    btn.setAttribute('aria-pressed', String(isActive));
  });

  const statusEl = document.getElementById('write-stroke-status');
  if (statusEl && (!app.writingCanvas || app.writingCanvas.getStrokeCount() === 0)) {
    statusEl.textContent = getWriteIdleHint();
  }
}

function renderWriteView() {
  const container = document.getElementById('view-write');
  if (!container) return;

  if (app.writingCanvas) {
    app.writingCanvas.destroy();
    app.writingCanvas = null;
  }

  const day = getSelectedDayData();
  const progress = day ? getDayProgress(app.state, day.day) : null;
  const pool = getWriteKanaPool();

  if (!app.writeKanaId || !app.kanaById.has(app.writeKanaId)) {
    app.writeKanaId = pool[0]?.id || app.kanaList[0]?.id;
  }
  const currentKana = app.kanaById.get(app.writeKanaId);
  if (!currentKana) return;

  const dayTargets = day?.targetKanaIds || [];
  const writtenCount = dayTargets.filter((id) => progress?.writtenIds.includes(id)).length;
  const isCurrentWritten = Boolean(progress?.writtenIds.includes(currentKana.id));
  const showGuide = app.state.settings.showGuide;
  const stylusOnly = Boolean(app.devicePrefs.stylusOnly);
  const effectiveNib = resolveEffectiveNibSize(app.devicePrefs, app.activeDevice);

  const stripHtml = pool
    .map((k) => {
      const isActive = k.id === currentKana.id;
      const isDone = Boolean(progress?.writtenIds.includes(k.id));
      return `
        <button type="button" class="char-strip-btn ${isActive ? 'active' : ''} ${isDone ? 'done' : ''}" data-action="select-write-kana" data-kana-id="${escapeHtml(k.id)}">
          <span>${escapeHtml(k.char)}</span>
          <small>${isDone ? '✓' : escapeHtml(k.romaji)}</small>
        </button>
      `;
    })
    .join('');

  container.innerHTML = `
    <div class="segment-tabs" role="tablist" aria-label="手寫字庫切換">
      <button type="button" class="segment-tab ${app.writePoolMode === 'today' ? 'active' : ''}" data-action="switch-write-pool" data-pool="today">
        Day ${day?.day || 1} 目標 (${writtenCount}/${dayTargets.length})
      </button>
      <button type="button" class="segment-tab ${app.writePoolMode === 'hiragana' ? 'active' : ''}" data-action="switch-write-pool" data-pool="hiragana">
        全部平假名
      </button>
      <button type="button" class="segment-tab ${app.writePoolMode === 'katakana' ? 'active' : ''}" data-action="switch-write-pool" data-pool="katakana">
        全部片假名
      </button>
    </div>

    <div class="char-strip" aria-label="選擇要練習的假名">
      ${stripHtml}
    </div>

    <div class="write-layout">
      <aside class="write-sidebar card">
        <div class="row-between">
          <div style="display:flex;align-items:baseline;gap:12px;">
            <span style="font-family:var(--font-kana);font-size:3rem;font-weight:700;line-height:1;">${escapeHtml(currentKana.char)}</span>
            <strong style="font-size:var(--text-xl);color:var(--color-primary);">${escapeHtml(currentKana.romaji)}</strong>
          </div>
          <div class="row-actions">
            <span class="badge">${escapeHtml(getScriptLabel(currentKana.script))}</span>
            ${currentKana.pairChar ? `<span class="badge">對應 ${escapeHtml(currentKana.pairChar)}</span>` : ''}
          </div>
        </div>

        <div class="row-actions">
          <button type="button" class="audio-btn btn-sm" data-action="speak-kana" data-text="${escapeHtml(currentKana.char)}">
            🔊 發音
          </button>
          <button type="button" class="audio-btn btn-sm" data-action="speak-kana-slow" data-text="${escapeHtml(currentKana.char)}">
            🐢 慢速
          </button>
        </div>

        <div class="stroke-box">
          <strong>✍️ 筆順提示（約 ${escapeHtml(currentKana.strokeCount || 1)} 畫）</strong>
          <p style="margin: 4px 0 0;">${escapeHtml(currentKana.strokeHint || '由上到下、由左到右平穩書寫。')}</p>
        </div>

        <div class="mnemonic-box">
          <strong>💡 記憶口訣</strong>
          <p style="margin: 4px 0 0;">${escapeHtml(currentKana.mnemonic || '')}</p>
        </div>

        ${
          currentKana.exampleWord
            ? `
            <button type="button" class="word-chip" style="width:100%;" data-action="speak-word" data-word="${escapeHtml(currentKana.exampleWord.word)}">
              <div class="row-between" style="width:100%;">
                <strong class="word-jp">${escapeHtml(currentKana.exampleWord.word)}</strong>
                <span aria-hidden="true">🔊</span>
              </div>
              <small class="word-meta">${escapeHtml(currentKana.exampleWord.romaji)} · ${escapeHtml(currentKana.exampleWord.meaning)}</small>
            </button>
          `
            : ''
        }
      </aside>

      <div class="write-stage card">
        <div class="write-status-bar">
          <span class="write-status-text muted-text" id="write-stroke-status">${escapeHtml(getWriteIdleHint())}</span>
          ${isCurrentWritten ? '<span class="badge badge-success">✓ 已練過</span>' : ''}
        </div>

        <div class="canvas-wrapper">
          <div class="canvas-guide-char ${showGuide ? '' : 'hidden'}" id="canvas-guide-char" aria-hidden="true">${escapeHtml(currentKana.char)}</div>
          <canvas id="writing-canvas" class="writing-canvas" aria-label="手寫練習畫布：${escapeHtml(currentKana.char)}"></canvas>
        </div>

        <div class="stylus-toolbar" aria-label="S Pen 與 Apple Pencil 手寫筆控制列">
          <button type="button" class="stylus-toggle ${stylusOnly ? 'active' : ''}" id="stylus-only-btn" data-action="toggle-stylus-only" aria-pressed="${stylusOnly}" title="開啟後只接受手寫筆，忽略手掌誤觸">
            <span aria-hidden="true">${stylusOnly ? '🖊️' : '✋'}</span>
            <span>${stylusOnly ? '僅手寫筆：開' : '防手掌誤觸'}</span>
          </button>

          <div class="nib-group" role="group" aria-label="筆尖粗細選擇">
            <button type="button" class="nib-btn ${effectiveNib === 'fine' ? 'active' : ''}" data-action="set-nib-size" data-nib="fine" aria-pressed="${effectiveNib === 'fine'}" title="細筆尖（推薦 S Pen / Apple Pencil）">細</button>
            <button type="button" class="nib-btn ${effectiveNib === 'medium' ? 'active' : ''}" data-action="set-nib-size" data-nib="medium" aria-pressed="${effectiveNib === 'medium'}" title="中等筆尖">中</button>
            <button type="button" class="nib-btn ${effectiveNib === 'bold' ? 'active' : ''}" data-action="set-nib-size" data-nib="bold" aria-pressed="${effectiveNib === 'bold'}" title="粗筆尖（適合手指書寫）">粗</button>
          </div>
        </div>

        <div class="canvas-toolbar">
          <button type="button" class="btn btn-ghost btn-sm" id="toggle-guide-btn" data-action="toggle-guide">
            ${showGuide ? '👁 描紅：開' : '👁 描紅：關'}
          </button>
          <button type="button" class="btn btn-secondary btn-sm" id="canvas-undo-btn" data-action="canvas-undo">
            ↩ 上一步
          </button>
          <button type="button" class="btn btn-secondary btn-sm" id="canvas-clear-btn" data-action="canvas-clear">
            🗑 清除
          </button>
          <button type="button" class="btn btn-matcha" id="write-complete-btn" data-action="complete-write-kana">
            完成這字 ✓
          </button>
        </div>
      </div>
    </div>
  `;

  const canvasEl = document.getElementById('writing-canvas');
  if (canvasEl) {
    app.writingCanvas = new WritingCanvas(canvasEl, {
      stylusOnly,
      nibSize: effectiveNib,
      onChange: (count) => {
        const statusEl = document.getElementById('write-stroke-status');
        if (statusEl) {
          statusEl.textContent = count > 0 ? `已寫 ${count} 筆` : getWriteIdleHint();
        }
      },
      onPalmRejected: ({ hasStrokes, lastPenActivityAt } = {}) => {
        // Completely silent during active stylus writing; never alter status text or show toast!
        const now = Date.now();
        const recentPen = lastPenActivityAt && now - lastPenActivityAt < 2000;
        if (hasStrokes || recentPen) return;
        if (now - app.lastPalmNoticeAt < 1200) return;
        app.lastPalmNoticeAt = now;

        const btn = document.getElementById('stylus-only-btn');
        if (btn) {
          btn.classList.remove('pulse-hint');
          // Restart zero-shift glow pulse cleanly
          void btn.offsetWidth;
          btn.classList.add('pulse-hint');
          setTimeout(() => btn.classList.remove('pulse-hint'), 600);
        }
      }
    });
  }
}

function handleCompleteWriteKana() {
  const day = getSelectedDayData();
  const kanaId = app.writeKanaId;
  if (!kanaId || !day) return;

  const hadStrokes = app.writingCanvas ? app.writingCanvas.hasStrokes() : false;
  const targetIds = day.targetKanaIds || [];
  const { newlyWriteDone, newlyDayCompleted } = markKanaWritten(app.state, day.day, kanaId, targetIds);
  renderHeaderAndNav();

  if (newlyDayCompleted) {
    audioEngine.playCelebration();
    showToast(`🎉 太棒了！Day ${day.day} 三項作業全完成並打卡成功！`, 3500);
  } else if (newlyWriteDone) {
    audioEngine.playSuccessChime();
    showToast('✨ 今日手寫作業全數完成！接下來可以去小測驗囉！', 3000);
  } else {
    audioEngine.playSuccessChime();
    showToast(hadStrokes ? '寫得很棒！已記錄手寫進度 ✓' : '已標記完成 ✓');
  }

  const pool = getWriteKanaPool();
  const progress = getDayProgress(app.state, day.day);
  const currentIndex = pool.findIndex((k) => k.id === kanaId);
  const nextUnwritten =
    pool.slice(currentIndex + 1).find((k) => !progress.writtenIds.includes(k.id)) ||
    pool.find((k) => !progress.writtenIds.includes(k.id)) ||
    pool[(currentIndex + 1) % Math.max(1, pool.length)];

  if (nextUnwritten && nextUnwritten.id !== kanaId) {
    app.writeKanaId = nextUnwritten.id;
  }
  renderWriteView();
}

// ---------- VIEW 5: 互動測驗 ----------
function startQuiz(mode, focusConfusableSetId = null) {
  const session = generateQuizSession({
    mode,
    dayNum: app.selectedDay,
    state: app.state,
    daysByNum: app.daysByNum,
    kanaById: app.kanaById,
    allKana: app.kanaList,
    confusables: app.confusables,
    focusConfusableSetId
  });

  if (!session.questions || session.questions.length === 0) {
    showToast('目前題庫尚無可測驗題目');
    return;
  }

  app.quizSession = session;
  app.quizFeedback = null;
  renderQuizView();

  const firstQ = session.questions[0];
  if (firstQ && firstQ.autoPlay) {
    setTimeout(() => {
      speakWithVisual(firstQ.audioText, document.getElementById('quiz-audio-btn'));
    }, 180);
  }
}

function handleQuizOptionSelect(optionId) {
  const session = app.quizSession;
  if (!session || session.finished || app.quizFeedback) return;

  const q = session.questions[session.currentIndex];
  const chosen = q.options.find((o) => o.id === optionId);
  if (!chosen) return;

  const isCorrect = Boolean(chosen.isCorrect);
  if (isCorrect) {
    session.score += 1;
    audioEngine.playSuccessChime();
  } else {
    audioEngine.playGentleHint();
  }

  const { clearedMistake } = recordKanaAnswer(app.state, q.kanaId, isCorrect);
  session.answers.push({
    kanaId: q.kanaId,
    isCorrect,
    chosenId: optionId
  });

  app.quizFeedback = {
    chosenId: optionId,
    isCorrect,
    clearedMistake
  };

  renderHeaderAndNav();
  renderQuizView();
}

function handleQuizNext() {
  const session = app.quizSession;
  if (!session) return;

  if (session.currentIndex + 1 < session.questions.length) {
    session.currentIndex += 1;
    app.quizFeedback = null;
    renderQuizView();

    const nextQ = session.questions[session.currentIndex];
    if (nextQ && nextQ.autoPlay) {
      setTimeout(() => {
        speakWithVisual(nextQ.audioText, document.getElementById('quiz-audio-btn'));
      }, 150);
    }
    return;
  }

  session.finished = true;
  app.quizFeedback = null;

  const isDailyQuiz = session.mode === 'daily';
  const { newlyDayCompleted } = recordQuizCompletion(
    app.state,
    session.dayNum,
    session.score,
    session.questions.length,
    isDailyQuiz
  );
  session.newlyDayCompleted = newlyDayCompleted;

  if (newlyDayCompleted) {
    audioEngine.playCelebration();
    showToast(`🎉 Day ${session.dayNum} 三項作業全部完成並打卡成功！`, 3500);
  } else {
    audioEngine.playSuccessChime();
  }

  renderHeaderAndNav();
  renderQuizView();
}

function renderQuizView() {
  const container = document.getElementById('view-quiz');
  if (!container) return;

  const day = getSelectedDayData();
  const mistakeIds = getMistakeIds(app.state);

  if (!app.quizSession) {
    const mistakeBannerHtml =
      mistakeIds.length > 0
        ? `
        <section class="card stack-sm">
          <div class="row-between">
            <div>
              <h2 style="margin-bottom: 4px;">🌿 溫柔錯題複習池（${mistakeIds.length} 字）</h2>
              <p class="muted-text" style="margin-bottom: 0;">答錯不扣分！在測驗中連續答對 2 次就會自動畢業移出</p>
            </div>
            <button type="button" class="btn btn-primary btn-sm" data-action="start-quiz" data-mode="mistakes">
              複習這 ${mistakeIds.length} 字
            </button>
          </div>
          <div class="kana-preview-row">
            ${mistakeIds
              .slice(0, 12)
              .map((id) => app.kanaById.get(id))
              .filter(Boolean)
              .map(
                (k) => `
                <button type="button" class="kana-pill" data-action="chart-kana-tap" data-kana-id="${escapeHtml(k.id)}">
                  <strong class="kana-char">${escapeHtml(k.char)}</strong>
                  <small class="kana-romaji">${escapeHtml(k.romaji)}</small>
                </button>
              `
              )
              .join('')}
          </div>
        </section>
      `
        : '';

    container.innerHTML = `
      ${mistakeBannerHtml}
      <div class="quiz-mode-grid">
        <button type="button" class="quiz-mode-card" data-action="start-quiz" data-mode="daily">
          <div class="row-between" style="width:100%;">
            <span style="font-size:1.6rem;" aria-hidden="true">🎯</span>
            <span class="badge badge-primary">今日作業必做</span>
          </div>
          <h3 style="margin:4px 0 0;">Day ${day?.day || 1} 綜合作業測驗</h3>
          <p class="muted-text" style="margin-bottom:4px;">結合今日目標、前幾天間隔複習與錯題強化</p>
          <span class="btn btn-primary btn-sm">開始今日測驗 →</span>
        </button>

        <button type="button" class="quiz-mode-card" data-action="start-quiz" data-mode="listen">
          <span style="font-size:1.6rem;" aria-hidden="true">🎧</span>
          <h3 style="margin:4px 0 0;">聽音辨字測驗</h3>
          <p class="muted-text" style="margin-bottom:4px;">聽真人日語發音選出正確假名，培養聲音直覺反應</p>
          <span class="btn btn-secondary btn-sm">開始聽音練習 →</span>
        </button>

        <button type="button" class="quiz-mode-card" data-action="start-quiz" data-mode="reading">
          <span style="font-size:1.6rem;" aria-hidden="true">🔤</span>
          <h3 style="margin:4px 0 0;">看字選拼音／平片配對</h3>
          <p class="muted-text" style="margin-bottom:4px;">強化假名與羅馬拼音對應，並練習平假名與片假名互配</p>
          <span class="btn btn-secondary btn-sm">開始認字測驗 →</span>
        </button>

        <button type="button" class="quiz-mode-card" data-action="start-quiz" data-mode="confusables">
          <span style="font-size:1.6rem;" aria-hidden="true">👀</span>
          <h3 style="margin:4px 0 0;">易混淆假名特訓</h3>
          <p class="muted-text" style="margin-bottom:4px;">專攻 あ/お、ぬ/め、シ/ツ、ソ/ン 等雙胞胎假名</p>
          <span class="btn btn-secondary btn-sm">開始特訓 →</span>
        </button>
      </div>
    `;
    return;
  }

  const session = app.quizSession;

  if (session.finished) {
    const total = session.questions.length;
    const pct = Math.round((session.score / Math.max(1, total)) * 100);
    const missedIds = [...new Set(session.answers.filter((a) => !a.isCorrect).map((a) => a.kanaId))];
    const missedKana = missedIds.map((id) => app.kanaById.get(id)).filter(Boolean);

    let praise = '完成測驗就是最棒的累積！多見幾次面就會自然記住囉 🌿';
    if (pct === 100) praise = '太厲害了！全部答對，你的五十音記憶越來越穩固了 🌟';
    else if (pct >= 75) praise = '表現很棒！已經熟悉大部分假名，繼續保持這個節奏 ✨';

    container.innerHTML = `
      <article class="quiz-card stack-md" style="text-align:center;">
        <div style="font-size:3rem;" aria-hidden="true">${pct === 100 ? '🏆' : '🌸'}</div>
        <h2 style="margin-bottom:0;">${escapeHtml(session.title)} 完成！</h2>
        <div style="font-size:var(--text-xl);font-weight:700;color:var(--color-primary);">
          答對 ${session.score} / ${total} 題（${pct}%）
        </div>
        <p class="muted-text" style="margin-bottom:0;">${escapeHtml(praise)}</p>

        ${
          session.newlyDayCompleted
            ? `
            <div class="celebration-banner stack-sm" style="text-align:left;">
              <strong>🎉 Day ${session.dayNum} 三項微作業全數達標，已自動打卡！</strong>
              <p style="margin-bottom:0;">${escapeHtml(day?.encouragement || '連續累積的力量正在發生！')}</p>
            </div>
          `
            : ''
        }

        ${
          missedKana.length > 0
            ? `
            <div class="stack-sm" style="text-align:left;">
              <h3 style="margin-bottom:0;">🌿 本次待複習假名（點字看口訣）</h3>
              <div class="kana-preview-row">
                ${missedKana
                  .map(
                    (k) => `
                    <button type="button" class="kana-pill" data-action="chart-kana-tap" data-kana-id="${escapeHtml(k.id)}">
                      <strong class="kana-char">${escapeHtml(k.char)}</strong>
                      <small class="kana-romaji">${escapeHtml(k.romaji)}</small>
                    </button>
                  `
                  )
                  .join('')}
              </div>
            </div>
          `
            : ''
        }

        <div class="row-actions" style="justify-content:center;">
          <button type="button" class="btn btn-primary" data-action="quiz-go-today">回到今日作業</button>
          <button type="button" class="btn btn-secondary" data-action="start-quiz" data-mode="${escapeHtml(session.mode)}">再測一次</button>
          <button type="button" class="btn btn-ghost" data-action="quiz-exit">選其他模式</button>
        </div>
      </article>
    `;
    return;
  }

  const q = session.questions[session.currentIndex];
  const fb = app.quizFeedback;
  const pct = Math.round(((session.currentIndex + (fb ? 1 : 0)) / session.questions.length) * 100);

  const optionsHtml = q.options
    .map((opt) => {
      let extraCls = '';
      if (fb) {
        if (opt.isCorrect) extraCls = 'correct';
        else if (opt.id === fb.chosenId && !fb.isCorrect) extraCls = 'wrong';
      }
      return `
        <button type="button" class="quiz-option ${extraCls}" data-action="quiz-answer" data-option-id="${escapeHtml(opt.id)}" ${fb ? 'disabled' : ''}>
          <span>${escapeHtml(opt.label)}</span>
        </button>
      `;
    })
    .join('');

  const extraTip =
    q.confusableTip ||
    (app.confusablesByKanaId.get(q.kanaId)?.[0]?.tip || null);

  let feedbackHtml = '';
  if (fb) {
    if (fb.isCorrect) {
      feedbackHtml = `
        <div class="feedback-panel success stack-sm" role="status">
          <div class="row-between">
            <strong>✨ 答對了！${escapeHtml(q.kana.char)} = ${escapeHtml(q.kana.romaji)}</strong>
            <button type="button" class="audio-btn btn-sm" data-action="speak-kana" data-text="${escapeHtml(q.kana.char)}">🔊 聽發音</button>
          </div>
          ${fb.clearedMistake ? `<p style="margin-bottom:0;"><strong>🎉 連續答對 2 次，已從待複習清單畢業！</strong></p>` : ''}
          ${
            q.confusableTip
              ? `<p style="margin-bottom:0;"><strong>辨別提示：</strong>${escapeHtml(q.confusableTip)}</p>`
              : `<p style="margin-bottom:0;"><strong>口訣回顧：</strong>${escapeHtml(q.kana.mnemonic)}</p>`
          }
          <div class="row-actions" style="justify-content:flex-end;">
            <button type="button" class="btn btn-matcha" data-action="quiz-next">
              ${session.currentIndex + 1 < session.questions.length ? '下一題 →' : '查看測驗結果 →'}
            </button>
          </div>
        </div>
      `;
    } else {
      feedbackHtml = `
        <div class="feedback-panel gentle stack-sm" role="status">
          <div class="row-between">
            <strong>🌿 沒關係！答案是「${escapeHtml(q.kana.char)}（${escapeHtml(q.kana.romaji)}）」</strong>
            <button type="button" class="audio-btn btn-sm" data-action="speak-kana" data-text="${escapeHtml(q.kana.char)}">🔊 再聽一次</button>
          </div>
          <p style="margin-bottom:0;"><strong>💡 記憶口訣：</strong>${escapeHtml(q.kana.mnemonic)}</p>
          ${q.kana.pronunciationTip ? `<p style="margin-bottom:0;"><strong>🗣️ 發音秘訣：</strong>${escapeHtml(q.kana.pronunciationTip)}</p>` : ''}
          ${extraTip ? `<p style="margin-bottom:0;"><strong>👀 辨別技巧：</strong>${escapeHtml(extraTip)}</p>` : ''}
          <p class="muted-text" style="margin-bottom:0;">已溫柔加入待複習清單，之後連續答對 2 次就會自動移出。</p>
          <div class="row-actions" style="justify-content:flex-end;">
            <button type="button" class="btn btn-primary" data-action="quiz-next">
              ${session.currentIndex + 1 < session.questions.length ? '記住了，下一題 →' : '查看測驗結果 →'}
            </button>
          </div>
        </div>
      `;
    }
  }

  container.innerHTML = `
    <div class="row-between">
      <button type="button" class="btn btn-ghost btn-sm" data-action="quiz-exit">← 結束測驗</button>
      <span class="badge">第 ${session.currentIndex + 1} / ${session.questions.length} 題</span>
    </div>
    <div class="progress-bar">
      <div class="progress-fill" style="width: ${pct}%"></div>
    </div>

    <article class="quiz-card">
      <div class="row-actions">
        <span class="badge badge-primary">${escapeHtml(session.title)}</span>
        ${q.isMistakeReview ? `<span class="badge badge-gentle">🌿 錯題強化</span>` : ''}
        ${q.isReviewDayItem ? `<span class="badge">🔄 間隔複習</span>` : ''}
      </div>

      <div class="quiz-prompt">
        <p class="muted-text" style="margin-bottom:0;">${escapeHtml(q.promptLabel)}</p>
        ${
          q.promptMain
            ? `
            <div class="big-kana">${escapeHtml(q.promptMain)}</div>
            ${
              q.type !== 'romaji-to-kana' && q.type !== 'confusable-romaji'
                ? `<button type="button" id="quiz-audio-btn" class="audio-btn btn-sm" data-action="speak-kana" data-text="${escapeHtml(q.audioText)}">🔊 聽發音</button>`
                : ''
            }
          `
            : `
            <div class="row-actions" style="justify-content:center;">
              <button type="button" id="quiz-audio-btn" class="audio-btn" data-action="speak-kana" data-text="${escapeHtml(q.audioText)}">
                🔊 播放真人發音
              </button>
              <button type="button" class="audio-btn btn-sm" data-action="speak-kana-slow" data-text="${escapeHtml(q.audioText)}">
                🐢 慢速播放
              </button>
            </div>
          `
        }
      </div>

      <div class="quiz-options">
        ${optionsHtml}
      </div>

      ${feedbackHtml}
    </article>
  `;
}

// ---------- FLASHCARD MODAL ----------
function openFlashcardModal(kanaId, options = {}) {
  const kana = app.kanaById.get(kanaId);
  if (!kana) return;

  app.activeFlashcardId = kanaId;

  const day = getSelectedDayData();
  if (day && day.targetKanaIds.includes(kanaId)) {
    const { newlyListenDone, newlyDayCompleted } = markKanaRecognized(
      app.state,
      day.day,
      kanaId,
      day.targetKanaIds
    );
    renderHeaderAndNav();
    if (newlyDayCompleted) {
      audioEngine.playCelebration();
      showToast(`🎉 Day ${day.day} 三項作業全部完成並打卡成功！`, 3400);
    } else if (newlyListenDone) {
      audioEngine.playSuccessChime();
      showToast('🎧 今日聽讀認字完成！可以繼續去手寫練習囉');
    }
    if (app.activeView === 'today') {
      renderTodayView();
    }
  }

  renderFlashcardModal();

  const modal = document.getElementById('flashcard-modal');
  if (modal) {
    modal.hidden = false;
    modal.setAttribute('aria-hidden', 'false');
  }

  if (options.autoPlay !== false) {
    speakWithVisual(kana.char, document.getElementById('flashcard-audio-normal'));
  }
}

function renderFlashcardModal() {
  const dialog = document.getElementById('flashcard-dialog');
  const kana = app.kanaById.get(app.activeFlashcardId);
  if (!dialog || !kana) return;

  const day = getSelectedDayData();
  const isTodayTarget = Boolean(day && day.targetKanaIds.includes(kana.id));
  const nextTargetId = isTodayTarget
    ? (() => {
        const idx = day.targetKanaIds.indexOf(kana.id);
        return day.targetKanaIds[(idx + 1) % day.targetKanaIds.length];
      })()
    : null;

  const pairKana = kana.pairId ? app.kanaById.get(kana.pairId) : null;
  const confusableItems = (kana.confusableIds || [])
    .map((id) => app.kanaById.get(id))
    .filter(Boolean);

  const mastery = app.state.mastery[kana.id] || 0;
  const masteryText = ['未學習', '初識', '熟悉', '已掌握'][mastery] || '初識';

  dialog.innerHTML = `
    <div class="row-between">
      <div class="row-actions">
        <span class="badge badge-primary">${escapeHtml(getGroupLabel(kana.group))}</span>
        <span class="badge ${mastery >= 2 ? 'badge-success' : ''}">掌握度：${escapeHtml(masteryText)}</span>
      </div>
      <button type="button" class="icon-btn" data-close-modal="flashcard-modal" aria-label="關閉字卡">✕</button>
    </div>

    ${renderVoiceSwitcherHtml(kana.char, true)}

    <div class="stack-sm" style="text-align:center;">
      <div class="big-kana" id="flashcard-title">${escapeHtml(kana.char)}</div>
      <div style="font-size:var(--text-2xl);font-weight:700;color:var(--color-primary);">${escapeHtml(kana.romaji)}</div>
      ${
        pairKana
          ? `<div><button type="button" class="btn btn-ghost btn-sm" data-action="jump-flashcard" data-kana-id="${escapeHtml(pairKana.id)}">
              對應${escapeHtml(getScriptLabel(pairKana.script))}：${escapeHtml(pairKana.char)} ↗
            </button></div>`
          : ''
      }
      <div class="row-actions" style="justify-content:center;">
        <button type="button" id="flashcard-audio-normal" class="audio-btn" data-action="speak-kana" data-text="${escapeHtml(kana.char)}">
          🔊 真人發音
        </button>
        <button type="button" class="audio-btn" data-action="speak-kana-slow" data-text="${escapeHtml(kana.char)}">
          🐢 0.7x 慢速
        </button>
      </div>
    </div>

    ${renderPronunciationBoxHtml(kana)}

    <div class="mnemonic-box">
      <strong>💡 圖像記憶口訣</strong>
      <p style="margin:4px 0 0;">${escapeHtml(kana.mnemonic)}</p>
    </div>

    <div class="stroke-box">
      <strong>✍️ 筆順提示（${escapeHtml(kana.strokeCount || 1)} 畫）</strong>
      <p style="margin:4px 0 0;">${escapeHtml(kana.strokeHint)}</p>
    </div>

    ${
      kana.exampleWord
        ? `
        <div class="stack-sm">
          <span class="muted-text" style="font-weight:700;">例字點讀</span>
          <button type="button" class="word-chip" style="width:100%;" data-action="speak-word" data-word="${escapeHtml(kana.exampleWord.word)}">
            <div class="row-between" style="width:100%;">
              <strong class="word-jp">${escapeHtml(kana.exampleWord.word)}</strong>
              <span aria-hidden="true">🔊</span>
            </div>
            <small class="word-meta">${escapeHtml(kana.exampleWord.romaji)} · ${escapeHtml(kana.exampleWord.meaning)}</small>
          </button>
        </div>
      `
        : ''
    }

    ${
      confusableItems.length > 0
        ? `
        <div class="stack-sm">
          <span class="muted-text" style="font-weight:700;">⚠️ 容易混淆的假名（點一下對比）</span>
          <div class="kana-preview-row" style="margin-top:4px;">
            ${confusableItems
              .map(
                (c) => `
                <button type="button" class="kana-pill" data-action="jump-flashcard" data-kana-id="${escapeHtml(c.id)}">
                  <strong class="kana-char">${escapeHtml(c.char)}</strong>
                  <small class="kana-romaji">${escapeHtml(c.romaji)}</small>
                </button>
              `
              )
              .join('')}
          </div>
        </div>
      `
        : ''
    }

    <div class="row-between">
      <div class="row-actions">
        <button type="button" class="btn btn-secondary btn-sm" data-action="flashcard-go-speak" data-kana-id="${escapeHtml(kana.id)}">
          🎙️ 跟讀錄音
        </button>
        <button type="button" class="btn btn-secondary btn-sm" data-action="flashcard-go-write" data-kana-id="${escapeHtml(kana.id)}">
          ✍️ 手寫
        </button>
      </div>
      ${
        isTodayTarget && nextTargetId && nextTargetId !== kana.id
          ? `<button type="button" class="btn btn-primary" data-action="jump-flashcard" data-kana-id="${escapeHtml(nextTargetId)}">我認識了，下一個 →</button>`
          : `<button type="button" class="btn btn-primary" data-close-modal="flashcard-modal">我認識了 ✓</button>`
      }
    </div>
  `;
}

function closeModal(modalId) {
  const modal = document.getElementById(modalId);
  if (!modal) return;
  modal.hidden = true;
  modal.setAttribute('aria-hidden', 'true');
  if (modalId === 'sync-modal') {
    app.resetConfirmArmed = false;
  }
}

// ---------- SYNC, DEVICE MODE, VOICE & SETTINGS MODAL ----------
function openSyncModal() {
  app.resetConfirmArmed = false;
  renderSyncModal();
  const modal = document.getElementById('sync-modal');
  if (modal) {
    modal.hidden = false;
    modal.setAttribute('aria-hidden', 'false');
  }
}

function renderInstallGuideHtml() {
  if (app.isStandalone) {
    return `
      <div class="install-card stack-sm">
        <strong>✅ 已透過主畫面 App 模式開啟</strong>
        <p class="muted-text" style="margin-bottom:0;">所有課程與常用真人音檔皆已快取，離線也能流暢學習與手寫練習。</p>
      </div>
    `;
  }

  if (app.deferredInstallPrompt) {
    return `
      <div class="install-card stack-sm">
        <strong>📲 一鍵安裝到主畫面（Android / Galaxy S24 Ultra）</strong>
        <p class="muted-text" style="margin-bottom:0;">安裝後享有全螢幕、離線使用與長按圖示快捷方式（直達今日作業／發音／手寫／測驗）。</p>
        <div class="row-actions">
          <button type="button" class="btn btn-primary btn-sm install-btn" data-action="trigger-install">📲 立即安裝 App</button>
        </div>
      </div>
    `;
  }

  if (app.activeDevice === 's24ultra') {
    return `
      <div class="install-card stack-sm">
        <strong>📲 Galaxy S24 Ultra 加入主畫面指引</strong>
        <p class="muted-text" style="margin-bottom:0;">在 <strong>Chrome</strong> 點右上角「⋮」→「安裝應用程式」，或在 <strong>Samsung Internet</strong> 點右下角「☰」→「新增頁面至 → 主螢幕」，即可獲得原生圖示與長按快捷方式。</p>
      </div>
    `;
  }

  return `
    <div class="install-card stack-sm">
      <strong>📲 iPhone / iPad Safari 加入主畫面指引</strong>
      <p class="muted-text" style="margin-bottom:0;">使用 Safari 開啟本頁，點選「分享 ⬆️」按鈕 →「加入主畫面」，即可全螢幕離線學習並流暢使用 Apple Pencil 手寫。</p>
    </div>
  `;
}

function formatLastSynced(isoStr) {
  if (!isoStr) return '尚未同步';
  try {
    const d = new Date(isoStr);
    if (Number.isNaN(d.getTime())) return '尚未同步';
    const mm = String(d.getMonth() + 1).padStart(2, '0');
    const dd = String(d.getDate()).padStart(2, '0');
    const hh = String(d.getHours()).padStart(2, '0');
    const min = String(d.getMinutes()).padStart(2, '0');
    return `${mm}/${dd} ${hh}:${min}`;
  } catch {
    return '尚未同步';
  }
}

function getCloudDotState() {
  const status = app.driveSync?.status || 'unconfigured';
  if (status === 'unconfigured') return null;
  if (['synced', 'syncing', 'offline', 'error'].includes(status)) return status;
  return 'offline';
}

function updateCloudStatusUI() {
  const dotState = getCloudDotState();
  const topDot = document.getElementById('top-cloud-dot');
  if (topDot) {
    topDot.className = `top-cloud-dot${dotState ? ` ${dotState}` : ''}`;
    topDot.hidden = !dotState;
  }

  const row = document.getElementById('cloud-status-row');
  if (row) {
    const cfg = loadDriveConfig();
    const statusText = app.driveSync?.statusMessage || '尚未設定 Google Drive 同步';
    const lastText = cfg.lastSyncedAt ? `最後同步：${formatLastSynced(cfg.lastSyncedAt)}` : '尚未同步';
    row.innerHTML = `
      <span style="display:inline-flex;align-items:center;gap:7px;">
        <span class="cloud-dot ${dotState || 'offline'}" aria-hidden="true"></span>
        <span>${escapeHtml(statusText)}</span>
      </span>
      <small>${escapeHtml(lastText)}</small>
    `;
  }
}

function readDriveFormIntoConfig() {
  const current = loadDriveConfig();
  const urlEl = document.getElementById('drive-script-url');
  const tokenEl = document.getElementById('drive-token');
  const autoEl = document.getElementById('drive-auto-sync');
  return saveDriveConfig({
    ...current,
    scriptUrl: urlEl ? urlEl.value.trim() : current.scriptUrl,
    token: tokenEl ? tokenEl.value.trim() : current.token,
    autoSync: autoEl ? Boolean(autoEl.checked) : current.autoSync
  });
}

function renderCloudSyncCardHtml() {
  const cfg = loadDriveConfig();
  const dotState = getCloudDotState();
  const statusText = app.driveSync?.statusMessage || '尚未設定（設定後自動備份至 /日文學習/KanaStep）';
  const lastText = cfg.lastSyncedAt ? `最後同步：${formatLastSynced(cfg.lastSyncedAt)}` : '尚未同步';
  const tokenType = app.showDriveToken ? 'text' : 'password';

  return `
    <section class="cloud-sync-card" aria-label="Google Drive 自動同步設定">
      <div class="row-between">
        <div>
          <h3 style="margin-bottom:2px;">☁️ Google Drive 自動同步</h3>
          <small class="muted-text">自動智慧合併並存於 <code>/日文學習/KanaStep</code></small>
        </div>
        <span class="badge ${isDriveConfigured(cfg) ? 'badge-success' : ''}">
          ${isDriveConfigured(cfg) ? '已設定' : '免伺服器方案'}
        </span>
      </div>

      <div id="cloud-status-row" class="cloud-status-row" role="status">
        <span style="display:inline-flex;align-items:center;gap:7px;">
          <span class="cloud-dot ${dotState || 'offline'}" aria-hidden="true"></span>
          <span>${escapeHtml(statusText)}</span>
        </span>
        <small>${escapeHtml(lastText)}</small>
      </div>

      <div class="cloud-form-group">
        <label class="cloud-label" for="drive-script-url">
          <span>Apps Script 網頁應用程式網址</span>
        </label>
        <input type="url" id="drive-script-url" class="cloud-input" value="${escapeHtml(cfg.scriptUrl)}" placeholder="https://script.google.com/macros/s/.../exec" autocomplete="off" spellcheck="false">
      </div>

      <div class="cloud-form-group">
        <label class="cloud-label" for="drive-token">
          <span>自訂同步金鑰（SECRET_TOKEN）</span>
          <button type="button" class="btn btn-ghost btn-sm" style="min-height:28px;padding:2px 8px;" data-action="drive-toggle-token">
            ${app.showDriveToken ? '🙈 隱藏' : '👁 顯示'}
          </button>
        </label>
        <input type="${tokenType}" id="drive-token" class="cloud-input" value="${escapeHtml(cfg.token)}" placeholder="填入你在 Code.gs 設定的自訂金鑰" autocomplete="off" spellcheck="false">
      </div>

      <label class="cloud-toggle-row">
        <span>進度更新時自動背景同步（智慧合併）</span>
        <input type="checkbox" id="drive-auto-sync" ${cfg.autoSync ? 'checked' : ''}>
      </label>

      <div class="cloud-actions">
        <button type="button" class="btn btn-secondary" data-action="drive-test">🔍 測試連線</button>
        <button type="button" class="btn btn-matcha" data-action="drive-sync-now">☁️ 立即同步</button>
        <button type="button" class="btn btn-primary" data-action="drive-copy-code">📋 複製雲端設定碼</button>
      </div>

      <div class="cloud-form-group">
        <label class="cloud-label" for="drive-config-code-input">
          <span>三裝置 3 秒配對：貼上他機的雲端設定碼</span>
        </label>
        <div class="row-actions" style="width:100%;">
          <input type="text" id="drive-config-code-input" class="cloud-input" style="flex:1 1 180px;" placeholder="貼上 KANADRIVE1:... 設定碼" autocomplete="off" spellcheck="false">
          <button type="button" class="btn btn-secondary btn-sm" style="min-height:44px;" data-action="drive-import-code">📥 貼上雲端設定碼</button>
        </div>
      </div>

      <details class="cloud-help-details">
        <summary>📖 2 分鐘完成 Google Drive 自動同步設定（4 步驟）</summary>
        <ol class="cloud-help-steps">
          <li>開啟 <code>script.google.com</code> 新增專案，完整貼入本專案 <code>google-apps-script/Code.gs</code> 程式碼。</li>
          <li>將開頭 <code>SECRET_TOKEN</code> 改成你自己的同步密碼（例如 <code>my-kana-2026</code>）並存檔。</li>
          <li>點右上角「部署 → 新增部署作業 → 網頁應用程式」，設定執行身分「我」、存取權限「所有人」，授權後複製 <code>/exec</code> 網址。</li>
          <li>貼入上方網址與金鑰並按「測試連線」，再用「複製雲端設定碼」傳給另外兩台裝置貼上即可三機自動同步！</li>
        </ol>
      </details>
    </section>
  `;
}

function renderSyncModal() {
  const dialog = document.getElementById('sync-dialog');
  if (!dialog) return;

  const syncCode = exportSyncCode(app.state);
  const completedDays = getCompletedDaysCount(app.state);
  const masteredCount = getMasteredCount(app.state);
  const mistakeCount = getMistakeIds(app.state).length;
  const streakCount = getEffectiveStreak(app.state);
  const isSlow = app.state.settings.speechRate === 'slow';
  const currentMode = app.devicePrefs.deviceMode;
  const activeLabel = DEVICE_LABELS[app.activeDevice] || 'iPhone';

  const deviceOptions = [
    { id: 'auto', label: '✨ 自動偵測', desc: `目前：${activeLabel}` },
    { id: 'iphone', label: '📱 iPhone', desc: '單手底部導覽' },
    { id: 'ipad', label: '📲 iPad', desc: '雙欄＋Apple Pencil' },
    { id: 's24ultra', label: '🖊️ Galaxy S24 Ultra', desc: 'One UI＋S Pen' }
  ];

  dialog.innerHTML = `
    <div class="row-between">
      <div class="row-actions" style="gap: 8px;">
        <h2 id="sync-modal-title" style="margin-bottom:0;">設定與三裝置同步</h2>
        <span class="badge version-badge" id="app-version-badge">v${APP_VERSION}</span>
      </div>
      <button type="button" class="icon-btn" data-close-modal="sync-modal" aria-label="關閉設定視窗">✕</button>
    </div>

    <div style="display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:8px;text-align:center;">
      <div style="padding:10px 6px;border-radius:var(--radius-md);background:var(--bg-washi);border:1px solid var(--border-subtle);">
        <strong style="display:block;font-size:var(--text-lg);color:var(--color-primary);">${completedDays}/21</strong>
        <small class="muted-text">完成天數</small>
      </div>
      <div style="padding:10px 6px;border-radius:var(--radius-md);background:var(--bg-washi);border:1px solid var(--border-subtle);">
        <strong style="display:block;font-size:var(--text-lg);color:var(--color-primary);">${streakCount}天</strong>
        <small class="muted-text">連續打卡</small>
      </div>
      <div style="padding:10px 6px;border-radius:var(--radius-md);background:var(--bg-washi);border:1px solid var(--border-subtle);">
        <strong style="display:block;font-size:var(--text-lg);color:var(--color-matcha);">${masteredCount}</strong>
        <small class="muted-text">已掌握字</small>
      </div>
      <div style="padding:10px 6px;border-radius:var(--radius-md);background:var(--bg-washi);border:1px solid var(--border-subtle);">
        <strong style="display:block;font-size:var(--text-lg);color:var(--color-amber-dark);">${mistakeCount}</strong>
        <small class="muted-text">待複習字</small>
      </div>
    </div>

    ${renderCloudSyncCardHtml()}

    <div class="stack-sm">
      <h3 style="margin-bottom:0;">🎙️ 真人感發音聲線</h3>
      <p class="muted-text" style="margin-bottom:0;">內建自然日語 MP3 真人感語音（聽過自動離線快取），亦可隨時切換裝置系統語音。</p>
      ${renderVoiceSwitcherHtml('あ', false)}
    </div>

    <div class="stack-sm">
      <div class="row-between">
        <h3 style="margin-bottom:0;">📐 裝置專屬顯示模式</h3>
        <span class="device-badge">${escapeHtml(activeLabel)}</span>
      </div>
      <p class="muted-text" style="margin-bottom:0;">本設定僅儲存在目前這台裝置，匯入跨裝置同步碼時不會被覆蓋。</p>
      <div class="device-switcher" role="radiogroup" aria-label="裝置專屬顯示模式">
        ${deviceOptions
          .map(
            (opt) => `
            <button type="button" class="device-chip ${currentMode === opt.id ? 'active' : ''}" data-action="set-device-mode" data-mode="${opt.id}" aria-pressed="${currentMode === opt.id}">
              <span>${escapeHtml(opt.label)}</span>
              <small>${escapeHtml(opt.desc)}</small>
            </button>
          `
          )
          .join('')}
      </div>
    </div>

    ${renderInstallGuideHtml()}

    <div class="stack-sm">
      <h3 style="margin-bottom:0;">🔊 預設發音語速</h3>
      <div class="segment-tabs">
        <button type="button" class="segment-tab ${!isSlow ? 'active' : ''}" data-action="set-speed" data-speed="normal">正常語速 (1.0x)</button>
        <button type="button" class="segment-tab ${isSlow ? 'active' : ''}" data-action="set-speed" data-speed="slow">慢速清晰 (0.72x)</button>
      </div>
    </div>

    <details class="advanced-backup-details">
      <summary>📦 進階：離線手動備份與還原（選用）</summary>
      <div class="stack-md" style="padding-top: 10px;">
        <p class="muted-text" style="margin-bottom:0;">已啟用 Google Drive 自動同步時平常無需使用，僅供離線或本機 .json 冷備份。</p>

        <div class="stack-sm">
          <h3 style="margin-bottom:0;font-size:var(--text-base);">📱 手動進度同步碼（KANASTEP1:...）</h3>
          <textarea id="sync-export-area" class="sync-textarea" readonly rows="3" aria-label="目前進度同步碼">${escapeHtml(syncCode)}</textarea>
          <div class="row-actions">
            <button type="button" class="btn btn-primary btn-sm" data-action="copy-sync-code">📋 一鍵複製同步碼</button>
            <button type="button" class="btn btn-secondary btn-sm" data-action="download-backup">⬇️ 下載 .json 備份</button>
          </div>
        </div>

        <div class="stack-sm">
          <h3 style="margin-bottom:0;font-size:var(--text-base);">🔄 貼上同步碼或匯入備份檔</h3>
          <textarea id="sync-import-area" class="sync-textarea" rows="3" placeholder="在此貼上從另一台裝置複製的 KANASTEP1:... 同步碼"></textarea>
          <div class="row-actions">
            <button type="button" class="btn btn-matcha btn-sm" data-action="import-sync-code">✨ 貼上同步碼還原</button>
            <label class="btn btn-secondary btn-sm" style="cursor:pointer;">
              📂 匯入 .json 檔
              <input type="file" id="import-json-input" accept=".json,application/json" hidden>
            </label>
          </div>
        </div>
      </div>
    </details>

    <div class="stack-sm" style="padding-top:12px;border-top:1px solid var(--border-subtle);">
      <h3 style="margin-bottom:0;">⚠️ 重置進度</h3>
      <p class="muted-text" style="margin-bottom:0;">若想從 Day 1 完全重新開始，建議先下載備份再重置。</p>
      <div class="row-actions">
        <button type="button" class="btn ${app.resetConfirmArmed ? 'btn-primary' : 'btn-ghost'} btn-sm" id="reset-progress-btn" data-action="reset-progress">
          ${app.resetConfirmArmed ? '❗ 再按一次確認清空全部進度' : '重置所有學習紀錄'}
        </button>
      </div>
    </div>

    <footer class="app-version-footer" id="app-version-footer">
      <div class="app-version-meta">
        <span>KanaStep 五十音日常 · v${APP_VERSION}</span>
        <small class="muted-text">${app.isStandalone ? 'PWA 模式' : '瀏覽器模式'}</small>
      </div>
      <button type="button" class="btn btn-secondary btn-sm" data-action="check-app-update">🔄 檢查更新</button>
    </footer>
  `;
}

async function checkAppUpdate() {
  if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) {
    showToast(`✨ 目前已是最新版本 v${APP_VERSION}`);
    return;
  }

  try {
    const reg = await navigator.serviceWorker.getRegistration();
    if (!reg) {
      showToast(`✨ 目前已是最新版本 v${APP_VERSION}`);
      return;
    }

    const activateWaiting = (worker) => {
      if (!worker) return;
      let reloading = false;
      navigator.serviceWorker.addEventListener(
        'controllerchange',
        () => {
          if (reloading) return;
          reloading = true;
          window.location.reload();
        },
        { once: true }
      );
      showToast('🔄 發現新版本，正在更新套用…', 3000);
      worker.postMessage({ type: 'SKIP_WAITING' });
    };

    await reg.update();

    if (reg.waiting) {
      activateWaiting(reg.waiting);
      return;
    }

    if (reg.installing) {
      const installing = reg.installing;
      let resolved = false;
      const fallbackTimer = setTimeout(() => {
        if (!resolved) {
          resolved = true;
          showToast(`✨ 目前已是最新版本 v${APP_VERSION}`);
        }
      }, 2500);

      installing.addEventListener('statechange', () => {
        if (resolved) return;
        if (installing.state === 'installed' && navigator.serviceWorker.controller) {
          resolved = true;
          clearTimeout(fallbackTimer);
          activateWaiting(installing);
        } else if (installing.state === 'redundant') {
          resolved = true;
          clearTimeout(fallbackTimer);
          showToast(`✨ 目前已是最新版本 v${APP_VERSION}`);
        }
      });
      return;
    }

    showToast(`✨ 目前已是最新版本 v${APP_VERSION}`);
  } catch {
    showToast(`✨ 目前已是最新版本 v${APP_VERSION}`);
  }
}

async function copySyncCodeToClipboard() {
  const area = document.getElementById('sync-export-area');
  const code = area ? area.value : exportSyncCode(app.state);

  try {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      await navigator.clipboard.writeText(code);
      showToast('📋 已複製同步碼！可貼到另一台裝置還原');
      return;
    }
  } catch {
    // Fallback below
  }

  try {
    if (area) {
      area.focus();
      area.select();
      area.setSelectionRange(0, code.length);
      document.execCommand('copy');
      showToast('📋 已複製同步碼！');
    }
  } catch {
    showToast('請長按上方文字框手動複製同步碼');
  }
}

function downloadJsonBackup() {
  const content = exportBackupJson(app.state);
  const blob = new Blob([content], { type: 'application/json;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `kanastep-backup-${getLocalDateString()}.json`;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  showToast('⬇️ 已下載進度備份檔');
}

function applyImportedState(restored) {
  app.state = restored;
  app.selectedDay = app.daysByNum.has(restored.currentDay) ? restored.currentDay : 1;
  app.writeKanaId = getDefaultWriteKanaId(app.selectedDay);
  app.speakKanaId = getDefaultSpeakKanaId(app.selectedDay);
  app.quizSession = null;
  app.quizFeedback = null;
  renderHeaderAndNav();
  if (app.activeView === 'today') renderTodayView();
  else if (app.activeView === 'chart') renderChartView();
  else if (app.activeView === 'speak') renderSpeakView();
  else if (app.activeView === 'write') renderWriteView();
  else if (app.activeView === 'quiz') renderQuizView();
  renderSyncModal();
  showToast('✨ 學習進度已成功還原（本機裝置模式已保留）！');
}

// ---------- Event Delegation ----------
function bindGlobalEvents() {
  audioEngine.onMissingVoiceNotice = () => {
    showToast('此裝置尚未安裝日語語音，已使用柔和提示音輔助；可在系統語音設定下載日語語音', 4200);
  };

  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    app.deferredInstallPrompt = e;
    renderInstallBanner();
    renderSyncModalIfOpen();
  });

  window.addEventListener('appinstalled', () => {
    app.deferredInstallPrompt = null;
    app.isStandalone = true;
    renderInstallBanner();
    renderSyncModalIfOpen();
    showToast('🎉 KanaStep 已成功安裝到主畫面！');
  });

  window.addEventListener('resize', () => {
    if (app.devicePrefs.deviceMode === 'auto') {
      const prev = app.activeDevice;
      applyDeviceMode();
      if (prev !== app.activeDevice) {
        renderSyncModalIfOpen();
      }
    }
  });

  window.addEventListener('hashchange', () => {
    const hashView = getViewFromHash();
    if (hashView && hashView !== app.activeView) {
      switchView(hashView);
    }
  });

  const brandTrigger = document.getElementById('brand-home-trigger');
  if (brandTrigger) {
    brandTrigger.addEventListener('click', () => switchView('today'));
    brandTrigger.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        switchView('today');
      }
    });
  }

  const deviceBadgeBtn = document.getElementById('device-badge-btn');
  if (deviceBadgeBtn) {
    deviceBadgeBtn.addEventListener('click', openSyncModal);
  }

  const speedBtn = document.getElementById('speed-toggle-btn');
  if (speedBtn) {
    speedBtn.addEventListener('click', () => {
      const next = app.state.settings.speechRate === 'slow' ? 'normal' : 'slow';
      app.state.settings.speechRate = next;
      saveState(app.state);
      renderHeaderAndNav();
      showToast(next === 'slow' ? '🐢 已切換為慢速清晰發音 (0.72x)' : '🔊 已切換為正常語速 (1.0x)');
    });
  }

  const syncBtn = document.getElementById('open-sync-btn');
  if (syncBtn) {
    syncBtn.addEventListener('click', openSyncModal);
  }

  document.querySelectorAll('.bottom-nav .nav-item').forEach((btn) => {
    btn.addEventListener('click', () => {
      switchView(btn.dataset.view);
    });
  });

  document.addEventListener('click', (e) => {
    const closeTarget = e.target.closest('[data-close-modal]');
    if (closeTarget) {
      closeModal(closeTarget.dataset.closeModal);
      return;
    }

    const actionEl = e.target.closest('[data-action]');
    if (!actionEl) return;
    const action = actionEl.dataset.action;

    switch (action) {
      case 'trigger-install': {
        triggerPwaInstall();
        break;
      }

      case 'dismiss-install-banner': {
        app.installBannerDismissed = true;
        renderInstallBanner();
        break;
      }

      case 'set-voice-mode': {
        const voice = actionEl.dataset.voice;
        if (['female', 'male', 'system'].includes(voice)) {
          app.devicePrefs.voiceMode = voice;
          saveDevicePrefs(app.devicePrefs);
          audioEngine.setVoiceMode(voice);
          const meta = audioEngine.getVoiceMeta();
          const names = {
            female: `👩 ${meta.female?.label || '真人女聲'}`,
            male: `👨 ${meta.male?.label || '真人男聲'}`,
            system: '🔊 系統語音'
          };
          showToast(`已切換發音聲線：${names[voice]}`);
          if (app.activeView === 'today') renderTodayView();
          else if (app.activeView === 'speak') renderSpeakView();
          renderSyncModalIfOpen();
          renderFlashcardModalIfOpen();
        }
        break;
      }

      case 'set-device-mode': {
        const mode = actionEl.dataset.mode;
        if (['auto', 'iphone', 'ipad', 's24ultra'].includes(mode)) {
          app.devicePrefs.deviceMode = mode;
          saveDevicePrefs(app.devicePrefs);
          applyDeviceMode();
          renderSyncModal();
          const label = DEVICE_LABELS[app.activeDevice] || 'iPhone';
          showToast(
            mode === 'auto'
              ? `✨ 已切換為自動偵測（目前：${label}）`
              : `📐 已切換為 ${label} 專屬模式`
          );
        }
        break;
      }

      case 'toggle-stylus-only': {
        app.devicePrefs.stylusOnly = !app.devicePrefs.stylusOnly;
        saveDevicePrefs(app.devicePrefs);
        if (app.writingCanvas) {
          app.writingCanvas.setStylusOnly(app.devicePrefs.stylusOnly);
        }
        updateStylusToolbarUI();
        break;
      }

      case 'set-nib-size': {
        const nib = actionEl.dataset.nib;
        if (['fine', 'medium', 'bold'].includes(nib)) {
          app.devicePrefs.nibSize = nib;
          saveDevicePrefs(app.devicePrefs);
          if (app.writingCanvas) {
            app.writingCanvas.setNibSize(nib);
          }
          updateStylusToolbarUI();
        }
        break;
      }

      // ---- Speak View Actions ----
      case 'go-speak-today': {
        app.speakSubTab = 'studio';
        app.speakPoolMode = 'today';
        app.speakKanaId = getDefaultSpeakKanaId(app.selectedDay);
        switchView('speak');
        break;
      }

      case 'switch-speak-subtab': {
        audioEngine.stopAll();
        app.isLoopingSpeak = false;
        app.isComparingSpeak = false;
        app.speakSubTab = actionEl.dataset.subtab === 'drills' ? 'drills' : 'studio';
        renderSpeakView();
        break;
      }

      case 'switch-speak-pool': {
        audioEngine.stopAll();
        app.isLoopingSpeak = false;
        app.recorder.clearRecording();
        app.recordStatusText = '';
        app.speakPoolMode = actionEl.dataset.pool || 'today';
        const pool = getSpeakKanaPool();
        app.speakKanaId =
          app.speakPoolMode === 'today'
            ? getDefaultSpeakKanaId(app.selectedDay)
            : pool[0]?.id || app.speakKanaId;
        renderSpeakView();
        break;
      }

      case 'select-speak-kana': {
        const kanaId = actionEl.dataset.kanaId;
        if (app.kanaById.has(kanaId)) {
          audioEngine.stopAll();
          app.isLoopingSpeak = false;
          app.isComparingSpeak = false;
          app.recorder.clearRecording();
          app.recordStatusText = '';
          app.speakKanaId = kanaId;
          renderSpeakView();
          const k = app.kanaById.get(kanaId);
          if (k) speakWithVisual(k.char, document.getElementById('speak-play-normal'));
        }
        break;
      }

      case 'speak-repeat': {
        const text = actionEl.dataset.text;
        if (app.isLoopingSpeak) {
          audioEngine.stopAll();
          app.isLoopingSpeak = false;
          renderSpeakView();
          break;
        }
        app.isLoopingSpeak = true;
        actionEl.classList.add('playing');
        audioEngine.speakRepeat(text, 3, 650, {
          onProgress: (step, total) => {
            const btn = document.getElementById('speak-play-loop');
            if (btn) {
              btn.classList.add('playing');
              btn.textContent = `🔁 連讀中 (${step}/${total})`;
            }
          },
          onEnd: () => {
            app.isLoopingSpeak = false;
            const btn = document.getElementById('speak-play-loop');
            if (btn) {
              btn.classList.remove('playing');
              btn.textContent = '🔁 連讀 3 次';
            }
          }
        });
        break;
      }

      case 'toggle-record': {
        handleToggleRecord();
        break;
      }

      case 'play-user-recording': {
        const blobUrl = app.recorder.getBlobUrl();
        if (!blobUrl) break;
        const btn = document.getElementById('play-user-btn');
        audioEngine.playBlobUrl(blobUrl, {
          onStart: () => {
            if (btn) btn.classList.add('playing');
            const st = document.getElementById('record-status');
            if (st) st.textContent = '▶️ 正在播放你的錄音…';
          },
          onEnd: () => {
            if (btn) btn.classList.remove('playing');
            const st = document.getElementById('record-status');
            if (st) st.textContent = '✅ 播放完畢，可以點「真人 → 我 連續比對」對照發音！';
          }
        });
        break;
      }

      case 'play-ab-comparison': {
        const blobUrl = app.recorder.getBlobUrl();
        const k = app.kanaById.get(app.speakKanaId);
        if (!blobUrl || !k) break;
        app.isComparingSpeak = true;
        const btn = document.getElementById('play-compare-btn');
        if (btn) btn.classList.add('playing');
        audioEngine.playComparison(k.char, blobUrl, {
          gapMs: 450,
          onStage: (stage) => {
            const st = document.getElementById('record-status');
            if (!st) return;
            st.textContent = stage === 'model' ? '🔊 [1/2] 先聽真人標準示範…' : '🎙️ [2/2] 接著聽你的發音…';
          },
          onEnd: () => {
            app.isComparingSpeak = false;
            if (btn) btn.classList.remove('playing');
            const st = document.getElementById('record-status');
            if (st) st.textContent = '✨ 比對完成！覺得有差異可以再重錄一次喔';
          }
        });
        break;
      }

      case 'complete-speak-kana': {
        handleCompleteSpeakKana();
        break;
      }

      case 'speak-go-write': {
        const kanaId = actionEl.dataset.kanaId;
        switchView('write', { kanaId });
        break;
      }

      case 'start-blind-drill':
      case 'next-blind-drill': {
        const drillId = actionEl.dataset.drillId;
        const drill = app.drillsById.get(drillId);
        const q = buildBlindDrillQuestion(drill, app.kanaById);
        if (!q) {
          showToast('這組目前沒有可盲聽的對比假名');
          break;
        }
        app.blindDrill = q;
        renderSpeakView();
        setTimeout(() => {
          const card = document.getElementById('blind-drill-card');
          if (card && typeof card.scrollIntoView === 'function') {
            card.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
          }
          speakWithVisual(q.target.char, document.getElementById('blind-audio-btn'));
        }, 120);
        break;
      }

      case 'answer-blind-drill': {
        const chosenId = actionEl.dataset.kanaId;
        if (!app.blindDrill || app.blindDrill.answeredId !== null) break;
        const isCorrect = chosenId === app.blindDrill.target.id;
        app.blindDrill.answeredId = chosenId;
        app.blindDrill.isCorrect = isCorrect;
        if (isCorrect) audioEngine.playSuccessChime();
        else audioEngine.playGentleHint();
        renderSpeakView();
        break;
      }

      case 'close-blind-drill': {
        app.blindDrill = null;
        renderSpeakView();
        break;
      }

      // ---- Today, Chart, Flashcard, Write, Quiz, Sync Actions ----
      case 'select-day':
      case 'go-next-day': {
        const dayNum = Number(actionEl.dataset.day);
        if (app.daysByNum.has(dayNum)) {
          app.selectedDay = dayNum;
          app.state.currentDay = dayNum;
          saveState(app.state);
          app.writeKanaId = getDefaultWriteKanaId(dayNum);
          app.writePoolMode = 'today';
          app.speakKanaId = getDefaultSpeakKanaId(dayNum);
          app.speakPoolMode = 'today';
          renderTodayView();
        }
        break;
      }

      case 'today-kana-tap': {
        const kanaId = actionEl.dataset.kanaId;
        openFlashcardModal(kanaId, { autoPlay: true });
        break;
      }

      case 'mark-listen-all': {
        const day = getSelectedDayData();
        if (!day) break;
        const { newlyDayCompleted } = markListenTaskComplete(app.state, day.day, day.targetKanaIds);
        renderHeaderAndNav();
        renderTodayView();
        if (newlyDayCompleted) {
          audioEngine.playCelebration();
          showToast(`🎉 Day ${day.day} 三項作業全部完成並打卡成功！`, 3400);
        } else {
          audioEngine.playSuccessChime();
          showToast('🎧 已完成今日聽讀認字！');
        }
        break;
      }

      case 'task-listen': {
        const day = getSelectedDayData();
        if (!day) break;
        const progress = getDayProgress(app.state, day.day);
        const nextUnseen =
          day.targetKanaIds.find((id) => !progress.recognizedIds.includes(id)) ||
          day.targetKanaIds[0];
        if (nextUnseen) {
          openFlashcardModal(nextUnseen, { autoPlay: true });
        }
        break;
      }

      case 'task-write': {
        app.writePoolMode = 'today';
        app.writeKanaId = getDefaultWriteKanaId(app.selectedDay);
        switchView('write');
        break;
      }

      case 'task-quiz': {
        switchView('quiz', { startMode: 'daily' });
        break;
      }

      case 'manual-checkin': {
        const day = getSelectedDayData();
        if (!day) break;
        if (manualCheckInDay(app.state, day.day)) {
          audioEngine.playCelebration();
          renderHeaderAndNav();
          renderTodayView();
          showToast(`🎉 Day ${day.day} 打卡成功！`);
        }
        break;
      }

      case 'speak-word': {
        const word = actionEl.dataset.word;
        speakWithVisual(word, actionEl);
        break;
      }

      case 'speak-kana': {
        const text = actionEl.dataset.text;
        speakWithVisual(text, actionEl);
        break;
      }

      case 'speak-kana-slow': {
        const text = actionEl.dataset.text;
        speakWithVisual(text, actionEl, 'slow');
        break;
      }

      case 'switch-chart-tab': {
        app.chartTab = actionEl.dataset.tab || 'hiragana';
        renderChartView();
        break;
      }

      case 'chart-kana-tap': {
        const kanaId = actionEl.dataset.kanaId;
        openFlashcardModal(kanaId, { autoPlay: true });
        break;
      }

      case 'jump-flashcard': {
        const kanaId = actionEl.dataset.kanaId;
        openFlashcardModal(kanaId, { autoPlay: true });
        break;
      }

      case 'flashcard-go-speak': {
        const kanaId = actionEl.dataset.kanaId;
        closeModal('flashcard-modal');
        switchView('speak', { kanaId, subTab: 'studio' });
        break;
      }

      case 'flashcard-go-write': {
        const kanaId = actionEl.dataset.kanaId;
        closeModal('flashcard-modal');
        switchView('write', { kanaId });
        break;
      }

      case 'train-confusable': {
        const setId = actionEl.dataset.setId;
        switchView('quiz', { startMode: 'confusables', focusConfusableSetId: setId });
        break;
      }

      case 'switch-write-pool': {
        app.writePoolMode = actionEl.dataset.pool || 'today';
        const pool = getWriteKanaPool();
        app.writeKanaId =
          app.writePoolMode === 'today'
            ? getDefaultWriteKanaId(app.selectedDay)
            : pool[0]?.id || app.writeKanaId;
        renderWriteView();
        break;
      }

      case 'select-write-kana': {
        const kanaId = actionEl.dataset.kanaId;
        if (app.kanaById.has(kanaId)) {
          app.writeKanaId = kanaId;
          renderWriteView();
          const k = app.kanaById.get(kanaId);
          if (k) audioEngine.speak(k.char);
        }
        break;
      }

      case 'toggle-guide': {
        app.state.settings.showGuide = !app.state.settings.showGuide;
        saveState(app.state);
        const guideEl = document.getElementById('canvas-guide-char');
        const btnEl = document.getElementById('toggle-guide-btn');
        if (guideEl) guideEl.classList.toggle('hidden', !app.state.settings.showGuide);
        if (btnEl) btnEl.textContent = app.state.settings.showGuide ? '👁 描紅：開' : '👁 描紅：關';
        break;
      }

      case 'canvas-undo': {
        if (app.writingCanvas) {
          app.writingCanvas.undo();
        }
        break;
      }

      case 'canvas-clear': {
        if (app.writingCanvas) {
          app.writingCanvas.clear();
        }
        break;
      }

      case 'complete-write-kana': {
        handleCompleteWriteKana();
        break;
      }

      case 'start-quiz': {
        const mode = actionEl.dataset.mode || 'daily';
        startQuiz(mode);
        break;
      }

      case 'quiz-answer': {
        handleQuizOptionSelect(actionEl.dataset.optionId);
        break;
      }

      case 'quiz-next': {
        handleQuizNext();
        break;
      }

      case 'quiz-exit': {
        app.quizSession = null;
        app.quizFeedback = null;
        renderQuizView();
        break;
      }

      case 'quiz-go-today': {
        app.quizSession = null;
        app.quizFeedback = null;
        switchView('today');
        break;
      }

      case 'set-speed': {
        const speed = actionEl.dataset.speed === 'slow' ? 'slow' : 'normal';
        app.state.settings.speechRate = speed;
        saveState(app.state);
        renderHeaderAndNav();
        renderSyncModal();
        showToast(speed === 'slow' ? '🐢 已設定為慢速清晰發音 (0.72x)' : '🔊 已設定為正常語速 (1.0x)');
        break;
      }

      case 'copy-sync-code': {
        copySyncCodeToClipboard();
        break;
      }

      case 'download-backup': {
        downloadJsonBackup();
        break;
      }

      case 'import-sync-code': {
        const inputEl = document.getElementById('sync-import-area');
        try {
          const restored = importSyncCode(inputEl?.value || '');
          applyImportedState(restored);
        } catch (err) {
          showToast(err.message || '同步碼還原失敗', 3200);
        }
        break;
      }

      case 'drive-toggle-token': {
        readDriveFormIntoConfig();
        app.showDriveToken = !app.showDriveToken;
        renderSyncModal();
        break;
      }

      case 'drive-test': {
        const cfg = readDriveFormIntoConfig();
        app.driveSync
          ?.testConnection(cfg)
          .then((res) => {
            showToast(`✅ 連線成功！目標資料夾：/${res.folderPath || '日文學習/KanaStep'}`);
          })
          .catch((err) => {
            showToast(err?.message || '連線測試失敗', 3400);
          });
        break;
      }

      case 'drive-sync-now': {
        const cfg = readDriveFormIntoConfig();
        app.driveSync
          ?.syncNow({ silent: false, customConfig: cfg })
          .then((res) => {
            if (res?.ok) {
              showToast(`☁️ 已智慧合併同步至 /${res.folderPath}`);
              renderSyncModalIfOpen();
            }
          })
          .catch((err) => {
            showToast(err?.message || '雲端同步失敗', 3400);
          });
        break;
      }

      case 'drive-copy-code': {
        const cfg = readDriveFormIntoConfig();
        try {
          const code = exportDriveConfigCode(cfg);
          if (navigator.clipboard && navigator.clipboard.writeText) {
            navigator.clipboard
              .writeText(code)
              .then(() => showToast('📋 已複製雲端設定碼（KANADRIVE1:...）！'))
              .catch(() => {
                const inp = document.getElementById('drive-config-code-input');
                if (inp) {
                  inp.value = code;
                  inp.focus();
                  inp.select();
                }
                showToast('📋 已產生雲端設定碼於下方欄位，可長按複製');
              });
          } else {
            const inp = document.getElementById('drive-config-code-input');
            if (inp) {
              inp.value = code;
              inp.focus();
              inp.select();
              document.execCommand('copy');
            }
            showToast('📋 已複製雲端設定碼（KANADRIVE1:...）！');
          }
        } catch (err) {
          showToast(err?.message || '請先填寫網址與同步金鑰', 3000);
        }
        break;
      }

      case 'drive-import-code': {
        const inputEl = document.getElementById('drive-config-code-input');
        try {
          const updated = importDriveConfigCode(inputEl?.value || '');
          app.driveSync?.refreshInitialStatus();
          renderSyncModal();
          showToast('✨ 已匯入 Google Drive 雲端設定碼，正在自動同步…');
          app.driveSync?.syncNow({ silent: true, customConfig: updated });
        } catch (err) {
          showToast(err?.message || '雲端設定碼匯入失敗', 3200);
        }
        break;
      }

      case 'check-app-update': {
        checkAppUpdate();
        break;
      }

      case 'reset-progress': {
        if (!app.resetConfirmArmed) {
          app.resetConfirmArmed = true;
          renderSyncModal();
          showToast('請再按一次確認清空全部進度', 2800);
        } else {
          const fresh = resetState();
          app.resetConfirmArmed = false;
          applyImportedState(fresh);
          showToast('已重置全部學習進度，歡迎重新出發 🌱');
        }
        break;
      }

      default:
        break;
    }
  });

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      closeModal('flashcard-modal');
      closeModal('sync-modal');
    }
  });

  document.addEventListener('input', (e) => {
    if (e.target && (e.target.id === 'drive-script-url' || e.target.id === 'drive-token')) {
      readDriveFormIntoConfig();
      app.driveSync?.refreshInitialStatus();
    }
  });

  document.addEventListener('change', (e) => {
    if (e.target && e.target.id === 'drive-auto-sync') {
      readDriveFormIntoConfig();
      app.driveSync?.refreshInitialStatus();
      showToast(e.target.checked ? '☁️ 已開啟自動背景同步' : '已暫停自動同步（仍可手動點「立即同步」）');
      return;
    }

    if (e.target && e.target.id === 'import-json-input') {
      const file = e.target.files?.[0];
      if (!file) return;
      const reader = new FileReader();
      reader.onload = () => {
        try {
          const restored = importBackupJson(String(reader.result || ''));
          applyImportedState(restored);
        } catch (err) {
          showToast(err.message || '備份檔格式無效', 3200);
        }
      };
      reader.readAsText(file);
      e.target.value = '';
    }
  });
}

// ---------- Service Worker Registration ----------
function registerServiceWorker() {
  if ('serviceWorker' in navigator && (window.location.protocol === 'https:' || window.location.hostname === 'localhost' || window.location.hostname === '127.0.0.1')) {
    window.addEventListener('load', () => {
      navigator.serviceWorker.register('./sw.js').catch(() => {
        // Non-fatal in restricted/local preview contexts
      });
    });
  }
}

function initDriveSync() {
  app.driveSync = new DriveSyncController({
    getProgress: () => getSyncableProgress(app.state),
    applyMerged: (merged) => {
      app.state = applyMergedProgress(merged);
      if (app.daysByNum.has(app.state.currentDay)) {
        app.selectedDay = app.state.currentDay;
      }
      renderHeaderAndNav();
      if (app.activeView === 'today') renderTodayView();
      else if (app.activeView === 'chart') renderChartView();
      else if (app.activeView === 'speak') renderSpeakView();
      else if (app.activeView === 'write') renderWriteView();
      else if (app.activeView === 'quiz' && !app.quizSession) renderQuizView();
    },
    onStatusChange: () => {
      updateCloudStatusUI();
    }
  });
  app.driveSync.attachLifecycleListeners();
  onProgressChanged(() => {
    app.driveSync?.scheduleAutoSync(2500);
  });
  updateCloudStatusUI();
}

// ---------- App Startup ----------
async function init() {
  initDriveSync();
  bindGlobalEvents();
  registerServiceWorker();
  renderInstallBanner();

  try {
    await loadAllData();
    const initialView = getViewFromHash() || 'today';
    if (initialView !== 'today') {
      switchView(initialView);
    } else {
      renderHeaderAndNav();
      renderTodayView();
    }
    // Non-blocking background sync on startup if configured & online
    app.driveSync?.startupSync();
  } catch (err) {
    const todayView = document.getElementById('view-today');
    if (todayView) {
      todayView.innerHTML = `
        <div class="card stack-sm">
          <h2>載入課程資料時發生問題</h2>
          <p class="muted-text">${escapeHtml(err.message || '請確認使用靜態伺服器開啟本頁面，或重新整理再試一次。')}</p>
          <button type="button" class="btn btn-primary" onclick="window.location.reload()">重新整理</button>
        </div>
      `;
    }
  }
}

init();
