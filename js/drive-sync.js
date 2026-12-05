// Google Drive Automatic Smart-Merge Sync Client (via personal Google Apps Script endpoint)
// Target folder: /日文學習/KanaStep/progress.json
// Transport: CORS-safe POST with Content-Type: text/plain;charset=utf-8 (no OPTIONS preflight!)

const DRIVE_CONFIG_KEY = 'kanastep_drive_sync_v1';
const DRIVE_CODE_PREFIX = 'KANADRIVE1:';

// ---------- Pure Smart-Merge Algorithm (works with canonical storage.js schema AND shorthand test fixtures) ----------
function uniqueSortedStrings(arrA = [], arrB = []) {
  const set = new Set();
  for (const list of [arrA, arrB]) {
    if (!Array.isArray(list)) continue;
    for (const item of list) {
      if (typeof item === 'string' && item.trim()) {
        set.add(item.trim());
      }
    }
  }
  return [...set].sort();
}

function uniqueStringsKeepOrder(arrA = [], arrB = []) {
  const set = new Set();
  for (const list of [arrA, arrB]) {
    if (!Array.isArray(list)) continue;
    for (const item of list) {
      if (typeof item === 'string' && item) {
        set.add(item);
      }
    }
  }
  return [...set];
}

function parseTimestampMs(val) {
  if (typeof val === 'number' && Number.isFinite(val)) return val;
  if (typeof val === 'string' && val) {
    const ms = Date.parse(val);
    if (Number.isFinite(ms)) return ms;
  }
  return 0;
}

function parseDateUtcMs(dateStr) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(dateStr || ''));
  if (!m) return null;
  return Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
}

export function computeStreakFromStudyDates(sortedDates = []) {
  if (!Array.isArray(sortedDates) || sortedDates.length === 0) return 0;
  const clean = uniqueSortedStrings(sortedDates);
  if (clean.length === 0) return 0;
  let streak = 1;
  for (let i = clean.length - 1; i > 0; i -= 1) {
    const curr = parseDateUtcMs(clean[i]);
    const prev = parseDateUtcMs(clean[i - 1]);
    if (curr === null || prev === null) break;
    const diffDays = Math.round((curr - prev) / 86400000);
    if (diffDays === 1) {
      streak += 1;
    } else if (diffDays > 1) {
      break;
    }
  }
  return streak;
}

export function smartMergeProgress(localState, remoteState) {
  if (!localState && !remoteState) {
    return {
      version: 1,
      updatedAt: Date.now(),
      currentDay: 1,
      unlockedDay: 1,
      settings: { speechRate: 'normal', showGuide: true },
      streak: { count: 0, lastCheckInDate: null, historyDates: [] },
      studyDates: [],
      days: {},
      mastery: {},
      mistakes: {},
      mistakeMeta: {}
    };
  }
  if (!localState) return JSON.parse(JSON.stringify(remoteState));
  if (!remoteState) return JSON.parse(JSON.stringify(localState));

  const usesShorthand =
    Array.isArray(localState.completedDays) ||
    Array.isArray(remoteState.completedDays) ||
    Boolean(localState.dayTasks || remoteState.dayTasks) ||
    typeof localState.streak === 'number' ||
    typeof remoteState.streak === 'number';

  const localTs = parseTimestampMs(localState.updatedAt);
  const remoteTs = parseTimestampMs(remoteState.updatedAt);
  const remoteIsNewer = remoteTs > localTs;

  // 1. Merge days (canonical `days` + shorthand `dayTasks` / `completedDays`)
  const mergedDays = {};
  const mergedDayTasks = {};
  const completedDaySet = new Set();

  for (const list of [localState.completedDays, remoteState.completedDays]) {
    if (Array.isArray(list)) {
      list.forEach((d) => {
        const n = Number(d);
        if (Number.isInteger(n) && n >= 1 && n <= 21) completedDaySet.add(n);
      });
    }
  }

  const allDayKeys = new Set([
    ...Object.keys(localState.days || {}),
    ...Object.keys(remoteState.days || {}),
    ...Object.keys(localState.dayTasks || {}),
    ...Object.keys(remoteState.dayTasks || {})
  ]);

  let highestCompletedDay = 0;
  for (const key of allDayKeys) {
    const dayNum = Number(key);
    if (!Number.isInteger(dayNum) || dayNum < 1 || dayNum > 21) continue;

    const ld = localState.days?.[key] || {};
    const rd = remoteState.days?.[key] || {};
    const ldt = localState.dayTasks?.[key] || {};
    const rdt = remoteState.dayTasks?.[key] || {};

    const listen = Boolean(ld.tasks?.listen || rd.tasks?.listen || ldt.listen || rdt.listen);
    const write = Boolean(ld.tasks?.write || rd.tasks?.write || ldt.write || rdt.write);
    const quiz = Boolean(ld.tasks?.quiz || rd.tasks?.quiz || ldt.quiz || rdt.quiz);
    const recognizedIds = uniqueStringsKeepOrder(
      uniqueStringsKeepOrder(ld.recognizedIds, ldt.listenedIds),
      uniqueStringsKeepOrder(rd.recognizedIds, rdt.listenedIds)
    );
    const writtenIds = uniqueStringsKeepOrder(
      uniqueStringsKeepOrder(ld.writtenIds, ldt.writtenIds),
      uniqueStringsKeepOrder(rd.writtenIds, rdt.writtenIds)
    );

    const completed = Boolean(
      ld.completed || rd.completed || completedDaySet.has(dayNum) || (listen && write && quiz)
    );
    if (completed) {
      completedDaySet.add(dayNum);
      if (dayNum > highestCompletedDay) highestCompletedDay = dayNum;
    }

    const lScore = Number(ld.quizBestScore) || 0;
    const rScore = Number(rd.quizBestScore) || 0;
    const bestScore = Math.max(lScore, rScore);
    const quizTotal = Math.max(Number(ld.quizTotal) || 0, Number(rd.quizTotal) || 0);

    let completedAt = null;
    if (ld.completedAt && rd.completedAt) {
      completedAt =
        parseTimestampMs(ld.completedAt) <= parseTimestampMs(rd.completedAt)
          ? ld.completedAt
          : rd.completedAt;
    } else {
      completedAt = ld.completedAt || rd.completedAt || null;
    }

    mergedDays[dayNum] = {
      recognizedIds,
      writtenIds,
      tasks: { listen, write, quiz },
      quizBestScore: bestScore,
      quizTotal,
      completed,
      completedAt
    };

    mergedDayTasks[dayNum] = {
      listen,
      write,
      quiz,
      listenedIds: recognizedIds,
      writtenIds
    };
  }

  for (const d of completedDaySet) {
    if (d > highestCompletedDay) highestCompletedDay = d;
    if (!mergedDays[d]) {
      mergedDays[d] = {
        recognizedIds: [],
        writtenIds: [],
        tasks: { listen: true, write: true, quiz: true },
        quizBestScore: 0,
        quizTotal: 0,
        completed: true,
        completedAt: null
      };
    }
  }

  // 2. Merge mastery (take higher mastery level 0..3)
  const mergedMastery = {};
  const allMasteryIds = new Set([
    ...Object.keys(localState.mastery || {}),
    ...Object.keys(remoteState.mastery || {})
  ]);
  for (const id of allMasteryIds) {
    const lv = Number(localState.mastery?.[id]) || 0;
    const rv = Number(remoteState.mastery?.[id]) || 0;
    mergedMastery[id] = Math.max(0, Math.min(3, Math.max(lv, rv)));
  }

  // 3. Merge mistakes & mistakeMeta (timestamp conflict resolution so resolved mistakes don't resurrect!)
  const mergedMistakes = {};
  const mergedMistakeMeta = {};
  const allMistakeIds = new Set([
    ...Object.keys(localState.mistakes || {}),
    ...Object.keys(remoteState.mistakes || {}),
    ...Object.keys(localState.mistakeMeta || {}),
    ...Object.keys(remoteState.mistakeMeta || {})
  ]);

  for (const id of allMistakeIds) {
    const lm = localState.mistakes?.[id] || null;
    const rm = remoteState.mistakes?.[id] || null;
    const lMeta = localState.mistakeMeta?.[id] || {};
    const rMeta = remoteState.mistakeMeta?.[id] || {};

    const lUpdated = parseTimestampMs(lMeta.updatedAt) || (lm ? parseTimestampMs(lm.lastWrongAt || lm.updatedAt) : 0);
    const rUpdated = parseTimestampMs(rMeta.updatedAt) || (rm ? parseTimestampMs(rm.lastWrongAt || rm.updatedAt) : 0);
    const lResolved = parseTimestampMs(lMeta.resolvedAt);
    const rResolved = parseTimestampMs(rMeta.resolvedAt);

    const maxUpdated = Math.max(lUpdated, rUpdated);
    const maxResolved = Math.max(lResolved, rResolved);

    mergedMistakeMeta[id] = {
      updatedAt: maxUpdated,
      resolvedAt: maxResolved
    };

    // If a device resolved this mistake (2 consecutive correct answers) at or after the newest wrong answer, keep it removed!
    if (maxResolved > 0 && maxResolved >= maxUpdated) {
      continue;
    }

    if (lm && rm) {
      const newer = rUpdated > lUpdated ? rm : lm;
      const lCount = Number(lm.wrongCount ?? lm.count) || 1;
      const rCount = Number(rm.wrongCount ?? rm.count) || 1;
      const lStreak = Number(lm.correctStreak ?? lm.streak) || 0;
      const rStreak = Number(rm.correctStreak ?? rm.streak) || 0;
      const mergedCount = Math.max(lCount, rCount);
      const mergedStreak =
        rUpdated === lUpdated
          ? Math.max(lStreak, rStreak)
          : Number(newer.correctStreak ?? newer.streak) || 0;
      const lastWrongAt =
        parseTimestampMs(rm.lastWrongAt) >= parseTimestampMs(lm.lastWrongAt)
          ? rm.lastWrongAt || lm.lastWrongAt || new Date().toISOString()
          : lm.lastWrongAt || rm.lastWrongAt || new Date().toISOString();

      mergedMistakes[id] = usesShorthand && ('count' in lm || 'count' in rm)
        ? {
            count: mergedCount,
            streak: mergedStreak,
            wrongCount: mergedCount,
            correctStreak: mergedStreak,
            lastWrongAt
          }
        : {
            wrongCount: mergedCount,
            correctStreak: mergedStreak,
            lastWrongAt
          };
    } else if (lm || rm) {
      const single = lm || rm;
      const countVal = Math.max(1, Number(single.wrongCount ?? single.count) || 1);
      const streakVal = Math.max(0, Number(single.correctStreak ?? single.streak) || 0);
      const lastWrongAt = single.lastWrongAt || new Date().toISOString();

      mergedMistakes[id] = usesShorthand && 'count' in single
        ? {
            count: countVal,
            streak: streakVal,
            wrongCount: countVal,
            correctStreak: streakVal,
            lastWrongAt
          }
        : {
            wrongCount: countVal,
            correctStreak: streakVal,
            lastWrongAt
          };
    }
  }

  // 4. Merge studyDates & recalculate streak
  const localDates = uniqueSortedStrings(
    localState.studyDates,
    localState.streak?.historyDates
  );
  const remoteDates = uniqueSortedStrings(
    remoteState.studyDates,
    remoteState.streak?.historyDates
  );
  const mergedStudyDates = uniqueSortedStrings(localDates, remoteDates);
  const lastStudyDate =
    mergedStudyDates.length > 0
      ? mergedStudyDates[mergedStudyDates.length - 1]
      : localState.lastStudyDate ||
        remoteState.lastStudyDate ||
        localState.streak?.lastCheckInDate ||
        remoteState.streak?.lastCheckInDate ||
        null;

  const computedStreak = computeStreakFromStudyDates(mergedStudyDates);
  const localStreakVal = typeof localState.streak === 'number' ? localState.streak : Number(localState.streak?.count) || 0;
  const remoteStreakVal = typeof remoteState.streak === 'number' ? remoteState.streak : Number(remoteState.streak?.count) || 0;
  const localLast = localState.lastStudyDate || localState.streak?.lastCheckInDate || null;
  const remoteLast = remoteState.lastStudyDate || remoteState.streak?.lastCheckInDate || null;

  const finalStreakCount =
    mergedStudyDates.length > 0
      ? Math.max(
          computedStreak,
          lastStudyDate === localLast ? localStreakVal : 0,
          lastStudyDate === remoteLast ? remoteStreakVal : 0
        )
      : Math.max(localStreakVal, remoteStreakVal);

  // 5. Merge currentDay, unlockedDay & settings (newer updatedAt wins for settings)
  const mergedCurrentDay = Math.max(
    1,
    Math.min(21, Math.max(Number(localState.currentDay) || 1, Number(remoteState.currentDay) || 1))
  );
  const nextUnlock = highestCompletedDay > 0 ? Math.min(21, highestCompletedDay + 1) : 1;
  const mergedUnlockedDay = Math.max(
    1,
    Math.min(21, Math.max(Number(localState.unlockedDay) || 1, Number(remoteState.unlockedDay) || 1, nextUnlock))
  );

  const chosenSettings = remoteIsNewer
    ? remoteState.settings || localState.settings || {}
    : localState.settings || remoteState.settings || {};

  const mergedSettings = {
    speechRate: chosenSettings.speechRate === 'slow' || chosenSettings.slowSpeech === true ? 'slow' : 'normal',
    showGuide: typeof chosenSettings.showGuide === 'boolean' ? chosenSettings.showGuide : true
  };
  if (usesShorthand) {
    mergedSettings.slowSpeech = mergedSettings.speechRate === 'slow';
  }

  const baseResult = {
    version: 1,
    updatedAt: Math.max(localTs, remoteTs, Date.now()),
    currentDay: mergedCurrentDay,
    unlockedDay: mergedUnlockedDay,
    settings: mergedSettings,
    streak: usesShorthand && typeof localState.streak === 'number'
      ? finalStreakCount
      : {
          count: finalStreakCount,
          lastCheckInDate: lastStudyDate,
          historyDates: mergedStudyDates
        },
    studyDates: mergedStudyDates,
    days: mergedDays,
    mastery: mergedMastery,
    mistakes: mergedMistakes,
    mistakeMeta: mergedMistakeMeta
  };

  if (usesShorthand) {
    baseResult.completedDays = [...completedDaySet].sort((a, b) => a - b);
    baseResult.dayTasks = mergedDayTasks;
    baseResult.lastStudyDate = lastStudyDate;
  }

  return baseResult;
}

// ---------- Local Cloud Sync Config Storage (kanastep_drive_sync_v1) ----------
export function createDefaultDriveConfig() {
  return {
    scriptUrl: '',
    token: '',
    autoSync: true,
    lastSyncedAt: null,
    pendingSync: false
  };
}

function normalizeDriveConfig(raw) {
  const base = createDefaultDriveConfig();
  if (!raw || typeof raw !== 'object') return base;
  return {
    scriptUrl: typeof raw.scriptUrl === 'string' ? raw.scriptUrl.trim() : '',
    token: typeof raw.token === 'string' ? raw.token.trim() : '',
    autoSync: typeof raw.autoSync === 'boolean' ? raw.autoSync : true,
    lastSyncedAt: typeof raw.lastSyncedAt === 'string' ? raw.lastSyncedAt : null,
    pendingSync: Boolean(raw.pendingSync)
  };
}

export function loadDriveConfig() {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return createDefaultDriveConfig();
    const raw = window.localStorage.getItem(DRIVE_CONFIG_KEY);
    if (!raw) return createDefaultDriveConfig();
    return normalizeDriveConfig(JSON.parse(raw));
  } catch {
    return createDefaultDriveConfig();
  }
}

export function saveDriveConfig(config) {
  const normalized = normalizeDriveConfig(config);
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      window.localStorage.setItem(DRIVE_CONFIG_KEY, JSON.stringify(normalized));
    }
    return normalized;
  } catch {
    return normalized;
  }
}

export function isDriveConfigured(config = loadDriveConfig()) {
  return Boolean(config && config.scriptUrl && config.token);
}

// ---------- 3-Device Quick Pairing Code (KANADRIVE1:<base64>) ----------
function utf8ToBase64(str) {
  const bytes = new TextEncoder().encode(str);
  let binary = '';
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary);
}

function base64ToUtf8(base64) {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return new TextDecoder().decode(bytes);
}

export function exportDriveConfigCode(config = loadDriveConfig()) {
  const clean = normalizeDriveConfig(config);
  if (!clean.scriptUrl || !clean.token) {
    throw new Error('請先填寫 Apps Script 網址與同步金鑰');
  }
  const payload = {
    v: 1,
    scriptUrl: clean.scriptUrl,
    token: clean.token,
    autoSync: clean.autoSync
  };
  return DRIVE_CODE_PREFIX + utf8ToBase64(JSON.stringify(payload));
}

export function importDriveConfigCode(rawInput) {
  if (!rawInput || typeof rawInput !== 'string') {
    throw new Error('請貼上有效的雲端設定碼（KANADRIVE1:...）');
  }
  const trimmed = rawInput.trim();
  if (!trimmed.startsWith(DRIVE_CODE_PREFIX)) {
    throw new Error('雲端設定碼應以 KANADRIVE1: 開頭');
  }

  let parsed;
  try {
    const b64 = trimmed.slice(DRIVE_CODE_PREFIX.length).replace(/\s+/g, '');
    parsed = JSON.parse(base64ToUtf8(b64));
  } catch {
    throw new Error('雲端設定碼格式無效，請確認是否完整複製');
  }

  if (!parsed || typeof parsed.scriptUrl !== 'string' || !parsed.scriptUrl.trim() || typeof parsed.token !== 'string' || !parsed.token.trim()) {
    throw new Error('雲端設定碼缺少網址或同步金鑰');
  }

  const current = loadDriveConfig();
  const updated = saveDriveConfig({
    ...current,
    scriptUrl: parsed.scriptUrl.trim(),
    token: parsed.token.trim(),
    autoSync: typeof parsed.autoSync === 'boolean' ? parsed.autoSync : true
  });
  return updated;
}

// ---------- CORS-Safe Google Apps Script HTTP Transport ----------
async function postToGas(scriptUrl, bodyObj) {
  const url = String(scriptUrl || '').trim();
  if (!/^https?:\/\//i.test(url)) {
    throw new Error('請輸入正確的 https:// Apps Script 網頁應用程式網址');
  }

  // Strictly use text/plain;charset=utf-8 to avoid browser CORS OPTIONS preflight!
  const response = await fetch(url, {
    method: 'POST',
    headers: {
      'Content-Type': 'text/plain;charset=utf-8'
    },
    body: JSON.stringify(bodyObj),
    redirect: 'follow'
  });

  if (!response.ok) {
    throw new Error(`雲端同步伺服器回應錯誤（HTTP ${response.status}）`);
  }

  let data;
  try {
    data = await response.json();
  } catch {
    throw new Error('回傳格式非 JSON，請確認部署權限已設為「誰可以存取：所有人」');
  }

  if (!data || data.ok !== true) {
    if (data?.error === 'INVALID_TOKEN') {
      throw new Error('同步金鑰不正確，請確認與 Apps Script 內的 SECRET_TOKEN 一致');
    }
    throw new Error(data?.message || data?.error || '雲端同步失敗');
  }

  return data;
}

export async function pingDriveEndpoint(config = loadDriveConfig()) {
  if (!config.scriptUrl || !config.token) {
    throw new Error('請先填寫 Apps Script 網址與同步金鑰');
  }
  return postToGas(config.scriptUrl, {
    action: 'ping',
    token: config.token
  });
}

export async function pullFromDrive(config = loadDriveConfig()) {
  if (!config.scriptUrl || !config.token) {
    throw new Error('尚未設定 Google Drive 同步');
  }
  return postToGas(config.scriptUrl, {
    action: 'pull',
    token: config.token
  });
}

export async function syncWithDrive(localProgress, config = loadDriveConfig()) {
  if (!config.scriptUrl || !config.token) {
    throw new Error('尚未設定 Google Drive 同步');
  }
  const res = await postToGas(config.scriptUrl, {
    action: 'sync',
    token: config.token,
    data: localProgress
  });
  // Client-side safety smart-merge in case endpoint returned partial/older snapshot
  const merged = res.data ? smartMergeProgress(localProgress, res.data) : localProgress;
  const syncedAt = res.syncedAt || new Date().toISOString();
  saveDriveConfig({
    ...config,
    lastSyncedAt: syncedAt,
    pendingSync: false
  });
  return {
    ok: true,
    data: merged,
    syncedAt,
    folderPath: res.folderPath || '日文學習/KanaStep'
  };
}

// ---------- Auto-Sync Manager (Startup + 2.5s Debounce + Online + VisibilityChange) ----------
export class DriveSyncController {
  constructor({ getProgress, applyMerged, onStatusChange } = {}) {
    this.getProgress = getProgress;
    this.applyMerged = applyMerged;
    this.onStatusChange = onStatusChange || (() => {});

    this.status = 'unconfigured'; // 'unconfigured' | 'synced' | 'syncing' | 'offline' | 'error'
    this.statusMessage = '尚未設定 Google Drive 同步';
    this.lastError = null;
    this.debounceTimer = null;
    this.inFlight = false;
    this.queuedAfterFlight = false;
    this._boundOnline = this._handleOnline.bind(this);
    this._boundOffline = this._handleOffline.bind(this);
    this._boundVisibility = this._handleVisibilityChange.bind(this);

    this.refreshInitialStatus();
  }

  refreshInitialStatus() {
    const cfg = loadDriveConfig();
    if (!isDriveConfigured(cfg)) {
      this._setStatus('unconfigured', '尚未設定（設定後自動備份至 /日文學習/KanaStep）');
    } else if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      this._setStatus('offline', '離線中（恢復網路後將自動同步）');
    } else if (cfg.lastSyncedAt) {
      this._setStatus('synced', '已連線至 /日文學習/KanaStep');
    } else {
      this._setStatus('synced', '已設定完成，待同步');
    }
  }

  _setStatus(status, message, error = null) {
    this.status = status;
    this.statusMessage = message;
    this.lastError = error;
    this.onStatusChange({
      status: this.status,
      message: this.statusMessage,
      error: this.lastError,
      config: loadDriveConfig()
    });
  }

  attachLifecycleListeners() {
    if (typeof window === 'undefined') return;
    window.addEventListener('online', this._boundOnline);
    window.addEventListener('offline', this._boundOffline);
    document.addEventListener('visibilitychange', this._boundVisibility);
  }

  _handleOnline() {
    const cfg = loadDriveConfig();
    if (!isDriveConfigured(cfg) || !cfg.autoSync) return;
    this.syncNow({ silent: true });
  }

  _handleOffline() {
    const cfg = loadDriveConfig();
    if (!isDriveConfigured(cfg)) return;
    this._setStatus('offline', '目前離線，進度已安全存於本機，連線後自動同步');
  }

  _handleVisibilityChange() {
    if (document.visibilityState === 'hidden') {
      const cfg = loadDriveConfig();
      if (isDriveConfigured(cfg) && cfg.autoSync && cfg.pendingSync && navigator.onLine !== false) {
        this.syncNow({ silent: true });
      }
    }
  }

  scheduleAutoSync(delayMs = 2500) {
    const cfg = loadDriveConfig();
    if (!isDriveConfigured(cfg) || !cfg.autoSync) return;

    saveDriveConfig({ ...cfg, pendingSync: true });

    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      this._setStatus('offline', '離線中，已排程於恢復網路後自動同步');
      return;
    }

    if (this.debounceTimer) {
      clearTimeout(this.debounceTimer);
    }
    this.debounceTimer = setTimeout(() => {
      this.debounceTimer = null;
      this.syncNow({ silent: true });
    }, delayMs);
  }

  async startupSync() {
    const cfg = loadDriveConfig();
    if (!isDriveConfigured(cfg) || !cfg.autoSync) {
      this.refreshInitialStatus();
      return null;
    }
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      this._setStatus('offline', '離線中，恢復連線後將自動同步');
      return null;
    }
    return this.syncNow({ silent: true });
  }

  async testConnection(customConfig = null) {
    const cfg = customConfig || loadDriveConfig();
    this._setStatus('syncing', '正在測試連線至 Google Drive…');
    try {
      const res = await pingDriveEndpoint(cfg);
      const folder = res.folderPath || '日文學習/KanaStep';
      const detail = res.hasFile
        ? `連線成功！已找到 /${folder}/progress.json`
        : `連線成功！已自動備妥 /${folder} 資料夾`;
      this._setStatus('synced', detail);
      return res;
    } catch (err) {
      const msg = err?.message || '連線測試失敗';
      this._setStatus('error', msg, msg);
      throw err;
    }
  }

  async syncNow({ silent = false, customConfig = null } = {}) {
    const cfg = customConfig || loadDriveConfig();
    if (!isDriveConfigured(cfg)) {
      this._setStatus('unconfigured', '請先填寫 Apps Script 網址與同步金鑰');
      if (!silent) throw new Error('請先填寫 Apps Script 網址與同步金鑰');
      return null;
    }

    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      saveDriveConfig({ ...cfg, pendingSync: true });
      this._setStatus('offline', '目前離線，恢復網路後將自動同步');
      if (!silent) throw new Error('目前處於離線狀態，恢復網路後即可同步');
      return null;
    }

    if (this.inFlight) {
      this.queuedAfterFlight = true;
      return null;
    }

    if (this.debounceTimer) {
      clearTimeout(this.debounceTimer);
      this.debounceTimer = null;
    }

    this.inFlight = true;
    this._setStatus('syncing', '正在與 Google Drive 智慧合併同步…');

    try {
      const localProgress = this.getProgress();
      const result = await syncWithDrive(localProgress, cfg);
      if (this.applyMerged && result.data) {
        this.applyMerged(result.data);
      }
      this._setStatus('synced', `已智慧合併同步至 /${result.folderPath}`);
      return result;
    } catch (err) {
      saveDriveConfig({ ...cfg, pendingSync: true });
      const msg = err?.message || '雲端同步失敗，已保留本機進度';
      this._setStatus('error', msg, msg);
      if (!silent) throw err;
      return null;
    } finally {
      this.inFlight = false;
      if (this.queuedAfterFlight) {
        this.queuedAfterFlight = false;
        setTimeout(() => this.syncNow({ silent: true }), 800);
      }
    }
  }
}
