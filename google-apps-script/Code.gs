/**
 * KanaStep 五十音日常 — Google Drive 自動同步端點（Google Apps Script）
 *
 * 部署步驟（約 2 分鐘）：
 * 1. 前往 https://script.google.com 新增專案，將本檔全部程式碼貼入 Code.gs。
 * 2. 修改下方 CONFIG.SECRET_TOKEN 為你自己的密碼（例如：'my-kana-2026'），
 *    或在「專案設定 → 指令碼屬性」新增 KANASTEP_TOKEN。
 * 3. 點選右上角「部署 → 新增部署作業 → 網頁應用程式」：
 *    - 執行身分：我（你的 Google 帳號）
 *    - 誰可以存取：所有人
 * 4. 授權 Google Drive 存取後，複製產生的「網頁應用程式網址（/exec 結尾）」，
 *    貼到 KanaStep 設定視窗的「Google Drive 自動同步」欄位即可開始三裝置自動同步！
 */

var CONFIG = {
  // 會自動在你的 Google Drive 根目錄建立：/日文學習/KanaStep/progress.json
  FOLDER_PATH: ['日文學習', 'KanaStep'],
  FILE_NAME: 'progress.json',
  // 請改成你自訂的同步金鑰（或改設於 指令碼屬性 KANASTEP_TOKEN）
  SECRET_TOKEN: '請改成你自訂的同步金鑰'
};

function getExpectedToken_() {
  try {
    var propToken = PropertiesService.getScriptProperties().getProperty('KANASTEP_TOKEN');
    if (propToken && String(propToken).trim()) {
      return String(propToken).trim();
    }
  } catch (err) {
    // Ignore properties read error
  }
  return String(CONFIG.SECRET_TOKEN || '').trim();
}

function jsonOutput_(obj) {
  return ContentService
    .createTextOutput(JSON.stringify(obj))
    .setMimeType(ContentService.MimeType.JSON);
}

/**
 * GET 健康檢查（絕不外洩任何學習資料）
 */
function doGet() {
  return jsonOutput_({
    ok: true,
    service: 'KanaStep Google Drive Sync',
    folderPath: CONFIG.FOLDER_PATH.join('/'),
    fileName: CONFIG.FILE_NAME
  });
}

/**
 * POST 同步端點（前端以 Content-Type: text/plain;charset=utf-8 傳送 JSON，避免 CORS preflight）
 */
function doPost(e) {
  var payload;
  try {
    var raw = (e && e.postData && e.postData.contents) ? e.postData.contents : '{}';
    payload = JSON.parse(raw);
  } catch (err) {
    return jsonOutput_({ ok: false, error: 'INVALID_JSON', message: '請求格式不是合法 JSON' });
  }

  var expectedToken = getExpectedToken_();
  var providedToken = payload && payload.token ? String(payload.token).trim() : '';
  if (!expectedToken || !providedToken || providedToken !== expectedToken) {
    return jsonOutput_({ ok: false, error: 'INVALID_TOKEN', message: '同步金鑰不正確' });
  }

  var action = payload.action || 'sync';
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(10000)) {
    return jsonOutput_({ ok: false, error: 'LOCK_TIMEOUT', message: '另一台裝置正在同步中，請稍後再試' });
  }

  try {
    var folder = getOrCreateFolderPath_(CONFIG.FOLDER_PATH);
    var folderPathStr = CONFIG.FOLDER_PATH.join('/');
    var existingFile = findFileInFolder_(folder, CONFIG.FILE_NAME);

    if (action === 'ping') {
      return jsonOutput_({
        ok: true,
        folderPath: folderPathStr,
        fileName: CONFIG.FILE_NAME,
        hasFile: Boolean(existingFile),
        lastModified: existingFile ? existingFile.getLastUpdated().toISOString() : null
      });
    }

    if (action === 'pull') {
      var pulled = existingFile ? safeParseFile_(existingFile) : null;
      return jsonOutput_({
        ok: true,
        folderPath: folderPathStr,
        data: pulled,
        lastModified: existingFile ? existingFile.getLastUpdated().toISOString() : null
      });
    }

    if (action === 'sync') {
      var remoteData = existingFile ? safeParseFile_(existingFile) : null;
      var clientData = payload.data || null;
      var merged = smartMergeProgress(remoteData, clientData);
      var serialized = JSON.stringify(merged, null, 2);

      if (existingFile) {
        // 原地覆寫既有 progress.json，保留 Google Drive 版本紀錄且不產生重複檔案
        existingFile.setContent(serialized);
      } else {
        folder.createFile(CONFIG.FILE_NAME, serialized, MimeType.PLAIN_TEXT);
      }

      return jsonOutput_({
        ok: true,
        folderPath: folderPathStr,
        data: merged,
        syncedAt: new Date().toISOString()
      });
    }

    return jsonOutput_({ ok: false, error: 'UNKNOWN_ACTION', message: '不支援的同步動作：' + action });
  } catch (err) {
    return jsonOutput_({
      ok: false,
      error: 'SERVER_ERROR',
      message: err && err.message ? String(err.message) : '同步過程發生錯誤'
    });
  } finally {
    lock.releaseLock();
  }
}

function getOrCreateFolderPath_(segments) {
  var current = DriveApp.getRootFolder();
  for (var i = 0; i < segments.length; i += 1) {
    var name = segments[i];
    var iter = current.getFoldersByName(name);
    if (iter.hasNext()) {
      current = iter.next();
    } else {
      current = current.createFolder(name);
    }
  }
  return current;
}

function findFileInFolder_(folder, fileName) {
  var iter = folder.getFilesByName(fileName);
  if (iter.hasNext()) {
    return iter.next();
  }
  return null;
}

function safeParseFile_(file) {
  try {
    var text = file.getBlob().getDataAsString('UTF-8');
    if (!text || !text.trim()) return null;
    return JSON.parse(text);
  } catch (err) {
    return null;
  }
}

/* ============================================================================
 * 智慧合併演算法（與前端 js/drive-sync.js 的 smartMergeProgress 邏輯一致）
 * ============================================================================ */

function uniqueStrings_(arrA, arrB) {
  var map = {};
  var out = [];
  var lists = [arrA || [], arrB || []];
  for (var i = 0; i < lists.length; i += 1) {
    var list = lists[i];
    if (!Array.isArray(list)) continue;
    for (var j = 0; j < list.length; j += 1) {
      var val = list[j];
      if (typeof val === 'string' && val && !map[val]) {
        map[val] = true;
        out.push(val);
      }
    }
  }
  return out;
}

function computeStreakFromDates_(sortedDates) {
  if (!sortedDates || sortedDates.length === 0) return 0;
  var streak = 1;
  for (var i = sortedDates.length - 1; i > 0; i -= 1) {
    var curr = parseDateParts_(sortedDates[i]);
    var prev = parseDateParts_(sortedDates[i - 1]);
    if (!curr || !prev) break;
    var diffDays = Math.round((curr - prev) / 86400000);
    if (diffDays === 1) {
      streak += 1;
    } else if (diffDays > 1) {
      break;
    }
  }
  return streak;
}

function parseDateParts_(str) {
  var m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(str || ''));
  if (!m) return null;
  return Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
}

function parseIsoMs_(val) {
  if (typeof val === 'number' && isFinite(val)) return val;
  if (typeof val === 'string' && val) {
    var parsed = Date.parse(val);
    if (!isNaN(parsed)) return parsed;
  }
  return 0;
}

function smartMergeProgress(localState, remoteState) {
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

  var localTs = parseIsoMs_(localState.updatedAt);
  var remoteTs = parseIsoMs_(remoteState.updatedAt);
  var remoteIsNewer = remoteTs > localTs;

  // 1. 合併每日微作業進度（OR 與聯集去重）
  var mergedDays = {};
  var highestCompletedDay = 0;
  var dayKeyMap = {};
  var k;
  if (localState.days) { for (k in localState.days) dayKeyMap[k] = true; }
  if (remoteState.days) { for (k in remoteState.days) dayKeyMap[k] = true; }

  for (var dayKey in dayKeyMap) {
    var dNum = Number(dayKey);
    if (!isFinite(dNum) || dNum < 1 || dNum > 21) continue;
    var ld = (localState.days && localState.days[dayKey]) || {};
    var rd = (remoteState.days && remoteState.days[dayKey]) || {};
    var lTasks = ld.tasks || {};
    var rTasks = rd.tasks || {};

    var listen = Boolean(lTasks.listen || rTasks.listen);
    var write = Boolean(lTasks.write || rTasks.write);
    var quiz = Boolean(lTasks.quiz || rTasks.quiz);
    var completed = Boolean(ld.completed || rd.completed || (listen && write && quiz));

    var lScore = Number(ld.quizBestScore) || 0;
    var rScore = Number(rd.quizBestScore) || 0;
    var bestScore = Math.max(lScore, rScore);
    var quizTotal = lScore >= rScore
      ? Math.max(Number(ld.quizTotal) || 0, Number(rd.quizTotal) || 0)
      : Math.max(Number(rd.quizTotal) || 0, Number(ld.quizTotal) || 0);

    var completedAt = null;
    if (ld.completedAt && rd.completedAt) {
      completedAt = parseIsoMs_(ld.completedAt) <= parseIsoMs_(rd.completedAt) ? ld.completedAt : rd.completedAt;
    } else {
      completedAt = ld.completedAt || rd.completedAt || null;
    }

    if (completed && dNum > highestCompletedDay) {
      highestCompletedDay = dNum;
    }

    mergedDays[dayKey] = {
      recognizedIds: uniqueStrings_(ld.recognizedIds, rd.recognizedIds),
      writtenIds: uniqueStrings_(ld.writtenIds, rd.writtenIds),
      tasks: { listen: listen, write: write, quiz: quiz },
      quizBestScore: bestScore,
      quizTotal: quizTotal,
      completed: completed,
      completedAt: completedAt
    };
  }

  // 2. 合併 mastery（取較高熟練度）
  var mergedMastery = {};
  var mKeys = {};
  if (localState.mastery) { for (k in localState.mastery) mKeys[k] = true; }
  if (remoteState.mastery) { for (k in remoteState.mastery) mKeys[k] = true; }
  for (var mk in mKeys) {
    var lv = Number(localState.mastery && localState.mastery[mk]) || 0;
    var rv = Number(remoteState.mastery && remoteState.mastery[mk]) || 0;
    mergedMastery[mk] = Math.max(0, Math.min(3, Math.max(lv, rv)));
  }

  // 3. 合併 mistakes 與 mistakeMeta（時間戳衝突解決，已解決錯題不復活）
  var mergedMistakes = {};
  var mergedMistakeMeta = {};
  var allMistakeKeys = {};
  if (localState.mistakes) { for (k in localState.mistakes) allMistakeKeys[k] = true; }
  if (remoteState.mistakes) { for (k in remoteState.mistakes) allMistakeKeys[k] = true; }
  if (localState.mistakeMeta) { for (k in localState.mistakeMeta) allMistakeKeys[k] = true; }
  if (remoteState.mistakeMeta) { for (k in remoteState.mistakeMeta) allMistakeKeys[k] = true; }

  for (var id in allMistakeKeys) {
    var lm = (localState.mistakes && localState.mistakes[id]) || null;
    var rm = (remoteState.mistakes && remoteState.mistakes[id]) || null;
    var lMeta = (localState.mistakeMeta && localState.mistakeMeta[id]) || {};
    var rMeta = (remoteState.mistakeMeta && remoteState.mistakeMeta[id]) || {};

    var lUpdated = parseIsoMs_(lMeta.updatedAt) || (lm ? parseIsoMs_(lm.lastWrongAt) : 0);
    var rUpdated = parseIsoMs_(rMeta.updatedAt) || (rm ? parseIsoMs_(rm.lastWrongAt) : 0);
    var lResolved = parseIsoMs_(lMeta.resolvedAt);
    var rResolved = parseIsoMs_(rMeta.resolvedAt);

    var maxUpdated = Math.max(lUpdated, rUpdated);
    var maxResolved = Math.max(lResolved, rResolved);

    mergedMistakeMeta[id] = {
      updatedAt: maxUpdated,
      resolvedAt: maxResolved
    };

    if (maxResolved > 0 && maxResolved >= maxUpdated) {
      // 較新操作為連續答對 2 次移出錯題池，避免被舊裝置復活
      continue;
    }

    if (lm && rm) {
      var newer = rUpdated > lUpdated ? rm : lm;
      var wrongCount = Math.max(Number(lm.wrongCount) || 1, Number(rm.wrongCount) || 1);
      var correctStreak = rUpdated === lUpdated
        ? Math.max(Number(lm.correctStreak) || 0, Number(rm.correctStreak) || 0)
        : (Number(newer.correctStreak) || 0);
      var lastWrongAt = parseIsoMs_(rm.lastWrongAt) >= parseIsoMs_(lm.lastWrongAt)
        ? (rm.lastWrongAt || lm.lastWrongAt)
        : (lm.lastWrongAt || rm.lastWrongAt);
      mergedMistakes[id] = {
        wrongCount: wrongCount,
        correctStreak: correctStreak,
        lastWrongAt: lastWrongAt || new Date().toISOString()
      };
    } else if (lm || rm) {
      var single = lm || rm;
      mergedMistakes[id] = {
        wrongCount: Math.max(1, Number(single.wrongCount) || 1),
        correctStreak: Math.max(0, Number(single.correctStreak) || 0),
        lastWrongAt: single.lastWrongAt || new Date().toISOString()
      };
    }
  }

  // 4. 合併打卡日期 studyDates 與重算連續天數 streak
  var localDates = uniqueStrings_(
    localState.studyDates,
    localState.streak && localState.streak.historyDates
  );
  var remoteDates = uniqueStrings_(
    remoteState.studyDates,
    remoteState.streak && remoteState.streak.historyDates
  );
  var mergedDates = uniqueStrings_(localDates, remoteDates).sort();
  var lastDate = mergedDates.length > 0 ? mergedDates[mergedDates.length - 1] : null;
  var computedStreak = computeStreakFromDates_(mergedDates);
  var localStreakCount = (localState.streak && Number(localState.streak.count)) || 0;
  var remoteStreakCount = (remoteState.streak && Number(remoteState.streak.count)) || 0;
  var finalStreakCount = mergedDates.length > 0
    ? Math.max(computedStreak, lastDate === (localState.streak && localState.streak.lastCheckInDate) ? localStreakCount : 0, lastDate === (remoteState.streak && remoteState.streak.lastCheckInDate) ? remoteStreakCount : 0)
    : Math.max(localStreakCount, remoteStreakCount);

  // 5. 合併進度天數與設定（設定取較新 updatedAt 一方）
  var mergedCurrentDay = Math.max(Number(localState.currentDay) || 1, Number(remoteState.currentDay) || 1);
  var nextUnlock = highestCompletedDay > 0 ? Math.min(21, highestCompletedDay + 1) : 1;
  var mergedUnlockedDay = Math.max(
    Number(localState.unlockedDay) || 1,
    Number(remoteState.unlockedDay) || 1,
    nextUnlock
  );

  var preferredSettings = remoteIsNewer
    ? (remoteState.settings || localState.settings || {})
    : (localState.settings || remoteState.settings || {});

  return {
    version: 1,
    updatedAt: Math.max(localTs, remoteTs, Date.now()),
    currentDay: Math.max(1, Math.min(21, mergedCurrentDay)),
    unlockedDay: Math.max(1, Math.min(21, mergedUnlockedDay)),
    settings: {
      speechRate: preferredSettings.speechRate === 'slow' ? 'slow' : 'normal',
      showGuide: typeof preferredSettings.showGuide === 'boolean' ? preferredSettings.showGuide : true
    },
    streak: {
      count: finalStreakCount,
      lastCheckInDate: lastDate || (localState.streak && localState.streak.lastCheckInDate) || (remoteState.streak && remoteState.streak.lastCheckInDate) || null,
      historyDates: mergedDates
    },
    studyDates: mergedDates,
    days: mergedDays,
    mastery: mergedMastery,
    mistakes: mergedMistakes,
    mistakeMeta: mergedMistakeMeta
  };
}
