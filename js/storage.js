const STORAGE_KEY = 'kanastep_state_v1';
const SYNC_PREFIX = 'KANASTEP1:';

export function getLocalDateString(date = new Date()) {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function getYesterdayDateString(date = new Date()) {
  const prev = new Date(date);
  prev.setDate(prev.getDate() - 1);
  return getLocalDateString(prev);
}

export function createDefaultState() {
  return {
    version: 1,
    currentDay: 1,
    unlockedDay: 1,
    settings: {
      speechRate: 'normal', // 'normal' (0.95) | 'slow' (0.6)
      showGuide: true
    },
    streak: {
      count: 0,
      lastCheckInDate: null,
      historyDates: []
    },
    days: {},
    mastery: {},
    mistakes: {}
  };
}

export function createDefaultDayProgress() {
  return {
    recognizedIds: [],
    writtenIds: [],
    tasks: {
      listen: false,
      write: false,
      quiz: false
    },
    quizBestScore: 0,
    quizTotal: 0,
    completed: false,
    completedAt: null
  };
}

function normalizeState(raw) {
  const base = createDefaultState();
  if (!raw || typeof raw !== 'object') return base;

  const state = {
    version: 1,
    currentDay: clampDay(raw.currentDay, 1),
    unlockedDay: clampDay(raw.unlockedDay, 1),
    settings: {
      speechRate: raw.settings?.speechRate === 'slow' ? 'slow' : 'normal',
      showGuide: typeof raw.settings?.showGuide === 'boolean' ? raw.settings.showGuide : true
    },
    streak: {
      count: Number.isFinite(raw.streak?.count) ? Math.max(0, Math.floor(raw.streak.count)) : 0,
      lastCheckInDate: typeof raw.streak?.lastCheckInDate === 'string' ? raw.streak.lastCheckInDate : null,
      historyDates: Array.isArray(raw.streak?.historyDates)
        ? [...new Set(raw.streak.historyDates.filter((d) => typeof d === 'string'))]
        : []
    },
    days: {},
    mastery: {},
    mistakes: {}
  };

  if (raw.days && typeof raw.days === 'object') {
    for (const [k, v] of Object.entries(raw.days)) {
      const dayNum = Number(k);
      if (!Number.isInteger(dayNum) || dayNum < 1 || dayNum > 21 || !v || typeof v !== 'object') continue;
      state.days[dayNum] = {
        recognizedIds: Array.isArray(v.recognizedIds) ? [...new Set(v.recognizedIds.filter((x) => typeof x === 'string'))] : [],
        writtenIds: Array.isArray(v.writtenIds) ? [...new Set(v.writtenIds.filter((x) => typeof x === 'string'))] : [],
        tasks: {
          listen: Boolean(v.tasks?.listen),
          write: Boolean(v.tasks?.write),
          quiz: Boolean(v.tasks?.quiz)
        },
        quizBestScore: Number.isFinite(v.quizBestScore) ? Math.max(0, v.quizBestScore) : 0,
        quizTotal: Number.isFinite(v.quizTotal) ? Math.max(0, v.quizTotal) : 0,
        completed: Boolean(v.completed),
        completedAt: typeof v.completedAt === 'string' ? v.completedAt : null
      };
    }
  }

  if (raw.mastery && typeof raw.mastery === 'object') {
    for (const [k, v] of Object.entries(raw.mastery)) {
      if (typeof k === 'string' && Number.isFinite(v)) {
        state.mastery[k] = Math.max(0, Math.min(3, Math.floor(v)));
      }
    }
  }

  if (raw.mistakes && typeof raw.mistakes === 'object') {
    for (const [k, v] of Object.entries(raw.mistakes)) {
      if (typeof k === 'string' && v && typeof v === 'object') {
        state.mistakes[k] = {
          wrongCount: Number.isFinite(v.wrongCount) ? Math.max(1, Math.floor(v.wrongCount)) : 1,
          correctStreak: Number.isFinite(v.correctStreak) ? Math.max(0, Math.floor(v.correctStreak)) : 0,
          lastWrongAt: typeof v.lastWrongAt === 'string' ? v.lastWrongAt : new Date().toISOString()
        };
      }
    }
  }

  return state;
}

function clampDay(value, fallback = 1) {
  const num = Number(value);
  if (!Number.isFinite(num)) return fallback;
  return Math.max(1, Math.min(21, Math.floor(num)));
}

export function loadState() {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return createDefaultState();
    return normalizeState(JSON.parse(raw));
  } catch {
    return createDefaultState();
  }
}

export function saveState(state) {
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
    return true;
  } catch {
    return false;
  }
}

export function resetState() {
  const fresh = createDefaultState();
  saveState(fresh);
  return fresh;
}

export function getDayProgress(state, dayNum) {
  if (!state.days[dayNum]) {
    state.days[dayNum] = createDefaultDayProgress();
  }
  return state.days[dayNum];
}

export function getEffectiveStreak(state) {
  const { count, lastCheckInDate } = state.streak;
  if (!count || !lastCheckInDate) return 0;
  const today = getLocalDateString();
  const yesterday = getYesterdayDateString();
  if (lastCheckInDate === today || lastCheckInDate === yesterday) {
    return count;
  }
  return 0;
}

function updateStreakOnCheckIn(state) {
  const today = getLocalDateString();
  const yesterday = getYesterdayDateString();

  if (state.streak.lastCheckInDate === today) {
    state.streak.count = Math.max(1, state.streak.count);
  } else if (state.streak.lastCheckInDate === yesterday) {
    state.streak.count = Math.max(1, state.streak.count + 1);
  } else {
    state.streak.count = 1;
  }

  state.streak.lastCheckInDate = today;
  if (!state.streak.historyDates.includes(today)) {
    state.streak.historyDates.push(today);
  }
}

export function checkAndCompleteDay(state, dayNum) {
  const progress = getDayProgress(state, dayNum);
  const allTasksDone = progress.tasks.listen && progress.tasks.write && progress.tasks.quiz;
  if (allTasksDone && !progress.completed) {
    progress.completed = true;
    progress.completedAt = new Date().toISOString();
    updateStreakOnCheckIn(state);
    if (dayNum >= state.unlockedDay && dayNum < 21) {
      state.unlockedDay = dayNum + 1;
    }
    saveState(state);
    return true; // newly completed!
  }
  return false;
}

export function manualCheckInDay(state, dayNum) {
  const progress = getDayProgress(state, dayNum);
  if (progress.completed) return false;
  progress.completed = true;
  progress.completedAt = new Date().toISOString();
  updateStreakOnCheckIn(state);
  if (dayNum >= state.unlockedDay && dayNum < 21) {
    state.unlockedDay = dayNum + 1;
  }
  saveState(state);
  return true;
}

export function markKanaRecognized(state, dayNum, kanaId, targetKanaIds = []) {
  const progress = getDayProgress(state, dayNum);
  if (kanaId && !progress.recognizedIds.includes(kanaId)) {
    progress.recognizedIds.push(kanaId);
  }
  if (kanaId && (state.mastery[kanaId] || 0) < 1) {
    state.mastery[kanaId] = 1;
  }

  const allTargetsSeen =
    targetKanaIds.length > 0 &&
    targetKanaIds.every((id) => progress.recognizedIds.includes(id));

  let newlyListenDone = false;
  if (allTargetsSeen && !progress.tasks.listen) {
    progress.tasks.listen = true;
    newlyListenDone = true;
  }

  const newlyDayCompleted = checkAndCompleteDay(state, dayNum);
  saveState(state);
  return { newlyListenDone, newlyDayCompleted };
}

export function markListenTaskComplete(state, dayNum, targetKanaIds = []) {
  const progress = getDayProgress(state, dayNum);
  for (const id of targetKanaIds) {
    if (!progress.recognizedIds.includes(id)) {
      progress.recognizedIds.push(id);
    }
    if ((state.mastery[id] || 0) < 1) {
      state.mastery[id] = 1;
    }
  }
  const newlyListenDone = !progress.tasks.listen;
  progress.tasks.listen = true;
  const newlyDayCompleted = checkAndCompleteDay(state, dayNum);
  saveState(state);
  return { newlyListenDone, newlyDayCompleted };
}

export function markKanaWritten(state, dayNum, kanaId, targetKanaIds = []) {
  const progress = getDayProgress(state, dayNum);
  if (kanaId && !progress.writtenIds.includes(kanaId)) {
    progress.writtenIds.push(kanaId);
  }
  if (kanaId && (state.mastery[kanaId] || 0) < 1) {
    state.mastery[kanaId] = 1;
  }

  const allTargetsWritten =
    targetKanaIds.length > 0 &&
    targetKanaIds.every((id) => progress.writtenIds.includes(id));

  let newlyWriteDone = false;
  if (allTargetsWritten && !progress.tasks.write) {
    progress.tasks.write = true;
    newlyWriteDone = true;
  }

  const newlyDayCompleted = checkAndCompleteDay(state, dayNum);
  saveState(state);
  return { newlyWriteDone, newlyDayCompleted };
}

export function recordKanaAnswer(state, kanaId, isCorrect) {
  if (!kanaId) return { clearedMistake: false, addedMistake: false };

  if (isCorrect) {
    const prevMastery = state.mastery[kanaId] || 0;
    state.mastery[kanaId] = Math.min(3, prevMastery + 1);

    let clearedMistake = false;
    if (state.mistakes[kanaId]) {
      state.mistakes[kanaId].correctStreak = (state.mistakes[kanaId].correctStreak || 0) + 1;
      if (state.mistakes[kanaId].correctStreak >= 2) {
        delete state.mistakes[kanaId];
        clearedMistake = true;
      }
    }
    saveState(state);
    return { clearedMistake, addedMistake: false };
  }

  const prev = state.mistakes[kanaId];
  state.mistakes[kanaId] = {
    wrongCount: (prev?.wrongCount || 0) + 1,
    correctStreak: 0,
    lastWrongAt: new Date().toISOString()
  };
  saveState(state);
  return { clearedMistake: false, addedMistake: true };
}

export function recordQuizCompletion(state, dayNum, score, total, isDailyQuiz = true) {
  const progress = getDayProgress(state, dayNum);
  let newlyQuizDone = false;
  let newlyDayCompleted = false;

  if (isDailyQuiz) {
    if (score >= progress.quizBestScore) {
      progress.quizBestScore = score;
      progress.quizTotal = total;
    }
    if (!progress.tasks.quiz) {
      progress.tasks.quiz = true;
      newlyQuizDone = true;
    }
    newlyDayCompleted = checkAndCompleteDay(state, dayNum);
  }

  saveState(state);
  return { newlyQuizDone, newlyDayCompleted };
}

export function getCompletedDaysCount(state) {
  return Object.values(state.days).filter((d) => d && d.completed).length;
}

export function getMistakeIds(state) {
  return Object.keys(state.mistakes || {});
}

export function getMasteredCount(state) {
  return Object.values(state.mastery || {}).filter((lvl) => lvl >= 2).length;
}

// UTF-8 safe Base64 encode/decode for cross-device iPhone <-> iPad sync codes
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

export function exportSyncCode(state) {
  const json = JSON.stringify(state);
  return SYNC_PREFIX + utf8ToBase64(json);
}

export function importSyncCode(rawInput) {
  if (!rawInput || typeof rawInput !== 'string') {
    throw new Error('請貼上有效的同步碼');
  }
  const trimmed = rawInput.trim();
  if (!trimmed) {
    throw new Error('請貼上有效的同步碼');
  }

  let parsed;
  try {
    if (trimmed.startsWith(SYNC_PREFIX)) {
      const payload = trimmed.slice(SYNC_PREFIX.length).replace(/\s+/g, '');
      parsed = JSON.parse(base64ToUtf8(payload));
    } else if (trimmed.startsWith('{')) {
      parsed = JSON.parse(trimmed);
    } else {
      const payload = trimmed.replace(/\s+/g, '');
      parsed = JSON.parse(base64ToUtf8(payload));
    }
  } catch {
    throw new Error('同步碼格式不正確，請確認是否完整複製');
  }

  if (!parsed || typeof parsed !== 'object' || !('days' in parsed || 'mastery' in parsed || 'streak' in parsed)) {
    throw new Error('同步資料內容無效，無法還原');
  }

  const normalized = normalizeState(parsed);
  saveState(normalized);
  return normalized;
}

export function exportBackupJson(state) {
  return JSON.stringify(state, null, 2);
}

export function importBackupJson(jsonText) {
  return importSyncCode(jsonText);
}
