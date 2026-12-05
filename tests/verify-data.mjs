#!/usr/bin/env node
/**
 * KanaStep 五十音日常 — 自動化資料與結構驗證腳本
 * 用法：node tests/verify-data.mjs
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  smartMergeProgress,
  exportDriveConfigCode,
  importDriveConfigCode,
} from '../js/drive-sync.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, '..');

let passCount = 0;
let failCount = 0;
let warnCount = 0;

function pass(msg) {
  passCount++;
  console.log(`  [PASS] ${msg}`);
}

function fail(msg) {
  failCount++;
  console.error(`  [FAIL] ${msg}`);
}

function warn(msg) {
  warnCount++;
  console.warn(`  [WARN] ${msg}`);
}

function section(title) {
  console.log(`\n=== ${title} ===`);
}

function readJson(relPath) {
  const fullPath = path.join(ROOT, relPath);
  if (!fs.existsSync(fullPath)) {
    fail(`檔案不存在: ${relPath}`);
    return null;
  }
  try {
    const raw = fs.readFileSync(fullPath, 'utf8');
    const data = JSON.parse(raw);
    pass(`JSON 語法合法: ${relPath}`);
    return data;
  } catch (err) {
    fail(`JSON 解析失敗 (${relPath}): ${err.message}`);
    return null;
  }
}

function checkPngFile(relPath, expectedSize = null) {
  const fullPath = path.join(ROOT, relPath);
  if (!fs.existsSync(fullPath)) {
    fail(`PNG 圖示不存在: ${relPath}`);
    return false;
  }
  const buf = fs.readFileSync(fullPath);
  if (buf.length < 24) {
    fail(`PNG 檔案過小或為空 (${buf.length} bytes): ${relPath}`);
    return false;
  }
  const pngSig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  if (!buf.subarray(0, 8).equals(pngSig)) {
    fail(`檔案非有效 PNG 格式 (magic header 不符): ${relPath}`);
    return false;
  }
  const width = buf.readUInt32BE(16);
  const height = buf.readUInt32BE(20);
  if (width <= 0 || height <= 0) {
    fail(`PNG 尺寸異常 (${width}x${height}): ${relPath}`);
    return false;
  }
  if (expectedSize && (width !== expectedSize.width || height !== expectedSize.height)) {
    fail(`PNG 尺寸不符 (${relPath}): 預期 ${expectedSize.width}x${expectedSize.height}，實際 ${width}x${height}`);
    return false;
  }
  pass(`有效 PNG 圖示: ${relPath} (${width}x${height}, ${buf.length} bytes)`);
  return true;
}

function resolveLocalPath(ref) {
  if (!ref || typeof ref !== 'string') return null;
  if (/^(https?:|data:|mailto:|#|blob:)/i.test(ref)) return null;
  const cleaned = ref.split('?')[0].split('#')[0];
  if (cleaned === './' || cleaned === '/' || cleaned === '.') {
    return path.join(ROOT, 'index.html');
  }
  const normalized = cleaned.replace(/^\.\//, '').replace(/^\//, '');
  return path.join(ROOT, normalized);
}

// ---------------------------------------------------------------------------
// 1. 驗證 data/kana-data.json
// ---------------------------------------------------------------------------
section('1. 假名資料庫 (data/kana-data.json)');
const kanaJson = readJson('data/kana-data.json');
const kanaMap = new Map();
const kanaCharToIds = new Map();

if (kanaJson) {
  if (!Array.isArray(kanaJson.kana)) {
    fail('kana-data.json 根鍵必須包含陣列 "kana"');
  } else {
    const items = kanaJson.kana;
    pass(`讀取到 ${items.length} 筆假名資料`);

    const duplicateIds = [];
    const groupCounts = { hiragana: 0, katakana: 0, dakuten_h: 0, dakuten_k: 0, yoon_h: 0, yoon_k: 0 };
    const missingFields = [];

    for (const item of items) {
      if (!item || typeof item !== 'object') {
        fail('發現非物件的假名項目');
        continue;
      }
      if (!item.id || typeof item.id !== 'string') {
        fail(`假名缺少有效 id: ${JSON.stringify(item)}`);
        continue;
      }
      if (kanaMap.has(item.id)) {
        duplicateIds.push(item.id);
      } else {
        kanaMap.set(item.id, item);
      }

      if (item.char) {
        if (!kanaCharToIds.has(item.char)) kanaCharToIds.set(item.char, []);
        kanaCharToIds.get(item.char).push(item.id);
      }

      // 分組統計
      if (item.group === 'hiragana' && item.script === 'hiragana') groupCounts.hiragana++;
      else if (item.group === 'katakana' && item.script === 'katakana') groupCounts.katakana++;
      else if (item.group === 'dakuten' && item.script === 'hiragana') groupCounts.dakuten_h++;
      else if (item.group === 'dakuten' && item.script === 'katakana') groupCounts.dakuten_k++;
      else if (item.group === 'yoon' && item.script === 'hiragana') groupCounts.yoon_h++;
      else if (item.group === 'yoon' && item.script === 'katakana') groupCounts.yoon_k++;

      // 必要欄位檢查
      const requiredStr = ['id', 'group', 'script', 'row', 'col', 'char', 'romaji', 'mnemonic', 'strokeHint', 'mouthShape', 'pronunciationTip'];
      for (const f of requiredStr) {
        if (typeof item[f] !== 'string' || item[f].trim() === '') {
          missingFields.push(`${item.id}.${f}`);
        }
      }
      if (typeof item.strokeCount !== 'number' || item.strokeCount < 1) {
        missingFields.push(`${item.id}.strokeCount`);
      }
      if (!item.exampleWord || !item.exampleWord.word || !item.exampleWord.romaji || !item.exampleWord.meaning) {
        missingFields.push(`${item.id}.exampleWord`);
      }
      if (!Array.isArray(item.confusableIds)) {
        missingFields.push(`${item.id}.confusableIds`);
      }
    }

    if (duplicateIds.length === 0) pass('無重複假名 id');
    else fail(`發現重複假名 id: ${duplicateIds.join(', ')}`);

    if (missingFields.length === 0) pass('所有假名必要欄位完整');
    else fail(`假名缺少或無效欄位 (${missingFields.length} 處): ${missingFields.slice(0, 10).join(', ')}`);

    // 數量規格驗證
    if (groupCounts.hiragana === 46) pass(`平假名清音齊全 (${groupCounts.hiragana} 字)`);
    else fail(`平假名清音數量應為 46，實際為 ${groupCounts.hiragana}`);

    if (groupCounts.katakana === 46) pass(`片假名清音齊全 (${groupCounts.katakana} 字)`);
    else fail(`片假名清音數量應為 46，實際為 ${groupCounts.katakana}`);

    if (groupCounts.dakuten_h === 25 && groupCounts.dakuten_k === 25) {
      pass(`平/片濁音與半濁音齊全 (平 ${groupCounts.dakuten_h} + 片 ${groupCounts.dakuten_k})`);
    } else {
      fail(`濁音/半濁音數量應為平 25 + 片 25，實際為平 ${groupCounts.dakuten_h} + 片 ${groupCounts.dakuten_k}`);
    }

    if (groupCounts.yoon_h >= 33) {
      pass(`拗音齊全 (平 ${groupCounts.yoon_h} + 片 ${groupCounts.yoon_k})`);
    } else {
      fail(`平假名拗音應至少 33 個，實際為 ${groupCounts.yoon_h}`);
    }

    // 參照完整性驗證 (pairId, confusableIds)
    const badPairRefs = [];
    const badConfRefs = [];
    for (const item of items) {
      if (item.pairId !== null && item.pairId !== undefined) {
        if (!kanaMap.has(item.pairId)) {
          badPairRefs.push(`${item.id} -> ${item.pairId}`);
        } else if (item.pairId === item.id) {
          badPairRefs.push(`${item.id} (self pairId)`);
        }
      }
      if (Array.isArray(item.confusableIds)) {
        for (const cid of item.confusableIds) {
          if (!kanaMap.has(cid)) badConfRefs.push(`${item.id} -> ${cid}`);
          if (cid === item.id) badConfRefs.push(`${item.id} (self confusable)`);
        }
      }
    }
    if (badPairRefs.length === 0) pass('所有 pairId 參照皆有效');
    else fail(`無效 pairId 參照: ${badPairRefs.slice(0, 10).join(', ')}`);

    if (badConfRefs.length === 0) pass('所有 confusableIds 參照皆有效');
    else fail(`無效 confusableIds 參照: ${badConfRefs.slice(0, 10).join(', ')}`);
  }
}

// ---------------------------------------------------------------------------
// 2. 驗證 data/curriculum-plan.json
// ---------------------------------------------------------------------------
section('2. 21 天課程計畫 (data/curriculum-plan.json)');
const planJson = readJson('data/curriculum-plan.json');

if (planJson) {
  if (!Array.isArray(planJson.days)) {
    fail('curriculum-plan.json 根鍵必須包含陣列 "days"');
  } else {
    const days = planJson.days;
    if (days.length === 21) pass('課程完整涵蓋 21 天');
    else fail(`課程應為 21 天，實際為 ${days.length} 天`);

    const seenDays = new Set();
    const badTargetRefs = [];
    const badReviewDays = [];
    const day1to10Ids = new Set();
    const day11to18Ids = new Set();
    const day1to10Overload = [];

    for (const d of days) {
      if (seenDays.has(d.day)) fail(`重複的天數: Day ${d.day}`);
      seenDays.add(d.day);

      if (!d.title || !d.subtitle || !d.phase || !d.encouragement) {
        fail(`Day ${d.day} 缺少必要文字欄位 (title/subtitle/phase/encouragement)`);
      }
      if (!Array.isArray(d.targetKanaIds) || d.targetKanaIds.length === 0) {
        fail(`Day ${d.day} targetKanaIds 為空或非陣列`);
      } else {
        for (const tid of d.targetKanaIds) {
          if (!kanaMap.has(tid)) badTargetRefs.push(`Day ${d.day}: ${tid}`);
        }
        if (d.day >= 1 && d.day <= 10) {
          if (d.targetKanaIds.length > 5) day1to10Overload.push(`Day ${d.day} (${d.targetKanaIds.length}字)`);
          d.targetKanaIds.forEach((id) => day1to10Ids.add(id));
        }
        if (d.day >= 11 && d.day <= 18) {
          d.targetKanaIds.forEach((id) => day11to18Ids.add(id));
        }
      }

      if (!Array.isArray(d.reviewDays)) {
        fail(`Day ${d.day} reviewDays 非陣列`);
      } else {
        for (const rd of d.reviewDays) {
          if (typeof rd !== 'number' || rd < 1 || rd >= d.day) {
            badReviewDays.push(`Day ${d.day} -> reviewDay ${rd}`);
          }
        }
      }

      if (!Array.isArray(d.miniWords) || d.miniWords.length < 3) {
        fail(`Day ${d.day} miniWords 應至少 3 個，實際為 ${Array.isArray(d.miniWords) ? d.miniWords.length : 0}`);
      } else {
        for (const mw of d.miniWords) {
          if (!mw.word || !mw.romaji || !mw.meaning) {
            fail(`Day ${d.day} miniWord 欄位不完整: ${JSON.stringify(mw)}`);
          }
        }
      }
    }

    for (let i = 1; i <= 21; i++) {
      if (!seenDays.has(i)) fail(`缺少 Day ${i}`);
    }

    if (badTargetRefs.length === 0) pass('21 天所有 targetKanaIds 皆存在於 kana-data.json');
    else fail(`無效 targetKanaIds: ${badTargetRefs.slice(0, 10).join(', ')}`);

    if (badReviewDays.length === 0) pass('所有 reviewDays 皆為有效的先前天數');
    else fail(`無效 reviewDays: ${badReviewDays.join(', ')}`);

    if (day1to10Overload.length === 0) pass('Day 1–10 每日新字皆 <= 5 字（防挫折設計）');
    else fail(`Day 1–10 單日字數超過 5 字: ${day1to10Overload.join(', ')}`);

    // 驗證 Day 1-10 涵蓋全部 46 平假名，Day 11-18 涵蓋全部 46 片假名
    const allHiraganaIds = [...kanaMap.values()].filter((k) => k.group === 'hiragana').map((k) => k.id);
    const missingH = allHiraganaIds.filter((id) => !day1to10Ids.has(id));
    if (missingH.length === 0) pass('Day 1–10 完整涵蓋 46 個平假名');
    else fail(`Day 1–10 遺漏平假名: ${missingH.join(', ')}`);

    const allKatakanaIds = [...kanaMap.values()].filter((k) => k.group === 'katakana').map((k) => k.id);
    const missingK = allKatakanaIds.filter((id) => !day11to18Ids.has(id));
    if (missingK.length === 0) pass('Day 11–18 完整涵蓋 46 個片假名');
    else fail(`Day 11–18 遺漏片假名: ${missingK.join(', ')}`);
  }
}

// ---------------------------------------------------------------------------
// 3. 驗證 data/confusables.json
// ---------------------------------------------------------------------------
section('3. 易混淆假名清單 (data/confusables.json)');
const confJson = readJson('data/confusables.json');

if (confJson) {
  if (!Array.isArray(confJson.sets)) {
    fail('confusables.json 根鍵必須包含陣列 "sets"');
  } else {
    const sets = confJson.sets;
    if (sets.length >= 12) pass(`共 ${sets.length} 組易混淆假名對比（>= 12 組）`);
    else fail(`易混淆假名應至少 12 組，實際為 ${sets.length} 組`);

    const setIds = new Set();
    const badSetRefs = [];
    const coveredCharSets = [];

    for (const s of sets) {
      if (!s.id || setIds.has(s.id)) fail(`confusables set id 缺失或重複: ${s.id}`);
      setIds.add(s.id);
      if (!s.title || !s.script || !s.tip) fail(`confusables set ${s.id} 缺少 title/script/tip`);
      if (!Array.isArray(s.kanaIds) || s.kanaIds.length < 2) {
        fail(`confusables set ${s.id} 的 kanaIds 應至少 2 個`);
      } else {
        const chars = new Set();
        for (const kid of s.kanaIds) {
          if (!kanaMap.has(kid)) badSetRefs.push(`${s.id} -> ${kid}`);
          else chars.add(kanaMap.get(kid).char);
        }
        coveredCharSets.push(chars);
      }
    }

    if (badSetRefs.length === 0) pass('所有 confusables kanaIds 參照皆有效');
    else fail(`無效 confusables kanaIds: ${badSetRefs.join(', ')}`);

    const requiredGroups = [
      ['あ', 'お'],
      ['ぬ', 'め'],
      ['れ', 'わ', 'ね'],
      ['は', 'ほ'],
      ['さ', 'ち'],
      ['き', 'さ'],
      ['シ', 'ツ'],
      ['ソ', 'ン'],
      ['ウ', 'ワ'],
      ['ク', 'ケ', 'タ'],
      ['ノ', 'メ'],
      ['コ', 'ユ'],
    ];
    const missingRequired = [];
    for (const grp of requiredGroups) {
      const found = coveredCharSets.some((charSet) => grp.every((ch) => charSet.has(ch)));
      if (!found) missingRequired.push(grp.join('/'));
    }
    if (missingRequired.length === 0) pass('12 組必備經典易混淆假名全數涵蓋');
    else fail(`缺少必備易混淆組合: ${missingRequired.join(', ')}`);
  }
}

// ---------------------------------------------------------------------------
// 3.5 驗證 data/pronunciation-drills.json 與真人語音 audio/audio-manifest.json
// ---------------------------------------------------------------------------
section('3.5 發音辨析特訓與真人感語音檔 (pronunciation-drills.json & audio/)');
const drillsJson = readJson('data/pronunciation-drills.json');
if (drillsJson) {
  if (!Array.isArray(drillsJson.drills) || drillsJson.drills.length < 8) {
    fail(`pronunciation-drills.json 應至少 8 組特訓，實際為 ${Array.isArray(drillsJson.drills) ? drillsJson.drills.length : 0}`);
  } else {
    let badDrillRefs = [];
    let pairTotal = 0;
    for (const d of drillsJson.drills) {
      if (!d.id || !d.title || !d.category || !d.focusTip || !Array.isArray(d.pairs)) {
        fail(`發音特訓組欄位不完整: ${d?.id}`);
        continue;
      }
      for (const p of d.pairs) {
        pairTotal++;
        for (const kid of p.kanaIds || []) {
          if (!kanaMap.has(kid)) badDrillRefs.push(`${d.id}->${kid}`);
        }
      }
    }
    if (badDrillRefs.length === 0) pass(`發音辨析特訓共 ${drillsJson.drills.length} 組 / ${pairTotal} 對比組，全部 kanaIds 有效`);
    else fail(`發音特訓無效 kanaIds: ${badDrillRefs.slice(0, 10).join(', ')}`);
  }
}

function isValidMp3Buffer(buf) {
  if (!buf || buf.length < 1024) return false;
  // ID3 tag ("ID3") or MPEG audio frame sync (0xFF followed by 0xE0..0xFF)
  if (buf[0] === 0x49 && buf[1] === 0x44 && buf[2] === 0x33) return true;
  if (buf[0] === 0xff && (buf[1] & 0xe0) === 0xe0) return true;
  return false;
}

const audioManifest = readJson('audio/audio-manifest.json');
if (audioManifest) {
  const uniqueFiles = new Set();
  const missingAudio = [];
  const invalidMp3 = [];
  let totalBytes = 0;

  for (const voiceKey of ['female', 'male']) {
    const map = audioManifest[voiceKey];
    if (!map || typeof map !== 'object') continue;
    const entries = Object.entries(map);
    pass(`audio-manifest.json [${voiceKey}] 映射條目數: ${entries.length}`);
    for (const [, rel] of entries) {
      const resolved = resolveLocalPath(rel);
      if (!resolved) continue;
      if (uniqueFiles.has(resolved)) continue;
      uniqueFiles.add(resolved);
      if (!fs.existsSync(resolved)) {
        missingAudio.push(rel);
      } else {
        const buf = fs.readFileSync(resolved);
        totalBytes += buf.length;
        if (!isValidMp3Buffer(buf)) invalidMp3.push(`${rel} (${buf.length}B)`);
      }
    }
  }

  // 確認全部 208 個假名字元皆在 female 映射中
  if (audioManifest.female && kanaMap.size > 0) {
    const missingKanaAudio = [...kanaMap.values()]
      .map((k) => k.char)
      .filter((ch) => !audioManifest.female[ch]);
    if (missingKanaAudio.length === 0) pass('audio-manifest.json [female] 完整涵蓋全部 208 個假名字元');
    else fail(`audio-manifest.json [female] 遺漏假名: ${missingKanaAudio.slice(0, 10).join(', ')}`);
  }

  if (missingAudio.length === 0) pass(`所有 ${uniqueFiles.size} 個 MP3 真人音檔皆存在（總計 ${(totalBytes / 1024 / 1024).toFixed(2)} MB）`);
  else fail(`缺少 MP3 音檔 (${missingAudio.length}): ${missingAudio.slice(0, 10).join(', ')}`);

  if (invalidMp3.length === 0) pass(`所有 ${uniqueFiles.size} 個 MP3 皆 > 1KB 且具合法 ID3/MPEG 檔頭`);
  else fail(`無效或過小 MP3 (${invalidMp3.length}): ${invalidMp3.slice(0, 10).join(', ')}`);
}

// ---------------------------------------------------------------------------
// 4. 驗證 PWA Manifest 與圖示
// ---------------------------------------------------------------------------
section('4. PWA Manifest 與圖示 (manifest.json & icons/)');
const manifest = readJson('manifest.json');

if (manifest) {
  if (!manifest.name || !manifest.short_name) fail('manifest.json 缺少 name 或 short_name');
  else pass(`App 名稱: ${manifest.name} (${manifest.short_name})`);

  if (manifest.start_url && manifest.start_url.startsWith('./')) {
    pass(`start_url 使用相對路徑 (${manifest.start_url})`);
  } else {
    warn(`start_url 建議使用相對路徑 "./" 以相容 GitHub Pages 子路徑，目前為: ${manifest.start_url}`);
  }

  if (!Array.isArray(manifest.icons) || manifest.icons.length === 0) {
    fail('manifest.json icons 陣列為空');
  } else {
    let hasMaskable192 = false;
    let hasMaskable512 = false;
    for (const ic of manifest.icons) {
      if (!ic.src) {
        fail('manifest icon 缺少 src');
        continue;
      }
      const rel = ic.src.replace(/^\.\//, '');
      const purpose = String(ic.purpose || '');
      if (purpose.includes('maskable') && rel.includes('192')) hasMaskable192 = true;
      if (purpose.includes('maskable') && rel.includes('512')) hasMaskable512 = true;
      if (rel.endsWith('.png')) checkPngFile(rel);
      else {
        const full = path.join(ROOT, rel);
        if (fs.existsSync(full) && fs.statSync(full).size > 0) pass(`圖示檔案存在: ${rel}`);
        else fail(`圖示檔案不存在或為空: ${rel}`);
      }
    }
    if (hasMaskable192 && hasMaskable512) {
      pass('manifest.json 包含 192 與 512 Android maskable 圖示設定');
    } else {
      fail(`manifest.json 缺少專用 maskable 圖示設定 (192=${hasMaskable192}, 512=${hasMaskable512})`);
    }
  }

  if (manifest.id) {
    pass(`manifest.json 包含 id: ${manifest.id}`);
  } else {
    fail('manifest.json 缺少 id 欄位');
  }

  if (Array.isArray(manifest.shortcuts) && manifest.shortcuts.length >= 4) {
    const urls = manifest.shortcuts.map((s) => s.url || '');
    const allValid = manifest.shortcuts.every((s) => s.name && s.url);
    const hasSpeak = urls.some((u) => u.includes('#speak'));
    if (allValid && hasSpeak) pass(`manifest.json 包含 ${manifest.shortcuts.length} 個 PWA 快捷方式（含 #speak：${urls.join(', ')}）`);
    else fail(`manifest.json shortcuts 缺少 name/url 或 #speak: ${urls.join(', ')}`);
  } else {
    fail('manifest.json 缺少至少 4 個 shortcuts 快捷方式（含今日作業/發音/手寫/測驗）');
  }
}

checkPngFile('icons/apple-touch-icon.png', { width: 180, height: 180 });
checkPngFile('icons/icon-192.png', { width: 192, height: 192 });
checkPngFile('icons/icon-512.png', { width: 512, height: 512 });
checkPngFile('icons/icon-maskable-192.png', { width: 192, height: 192 });
checkPngFile('icons/icon-maskable-512.png', { width: 512, height: 512 });

// ---------------------------------------------------------------------------
// 5. 驗證 index.html 與資源連結
// ---------------------------------------------------------------------------
section('5. index.html 與 iOS PWA 設定');
const indexPath = path.join(ROOT, 'index.html');
if (!fs.existsSync(indexPath)) {
  fail('index.html 不存在');
} else {
  const html = fs.readFileSync(indexPath, 'utf8');
  const requiredTokens = [
    ['viewport-fit=cover', 'viewport-fit=cover 安全區域設定'],
    ['apple-mobile-web-app-capable', 'iOS PWA capable meta'],
    ['apple-mobile-web-app-status-bar-style', 'iOS 狀態列樣式 meta'],
    ['apple-mobile-web-app-title', 'iOS 主畫面標題 meta'],
    ['apple-touch-icon', 'iOS apple-touch-icon 連結'],
    ['manifest.json', 'PWA manifest 連結'],
    ['tokens.css', 'tokens.css 引用'],
    ['styles.css', 'styles.css 引用'],
    ['js/app.js', 'ES Module 進入點 js/app.js'],
  ];
  for (const [token, desc] of requiredTokens) {
    if (html.includes(token)) pass(`index.html 包含 ${desc}`);
    else fail(`index.html 缺少 ${desc} (${token})`);
  }

  // 檢查所有 href/src 相對資源存在
  const refRegex = /(?:href|src)=["']([^"']+)["']/g;
  let m;
  const brokenRefs = [];
  while ((m = refRegex.exec(html)) !== null) {
    const ref = m[1];
    const resolved = resolveLocalPath(ref);
    if (resolved && !fs.existsSync(resolved)) {
      brokenRefs.push(ref);
    }
  }
  if (brokenRefs.length === 0) pass('index.html 所有本地 href/src 參照檔案皆存在');
  else fail(`index.html 找不到參照檔案: ${brokenRefs.join(', ')}`);
}

// ---------------------------------------------------------------------------
// 6. 驗證 sw.js 離線快取清單
// ---------------------------------------------------------------------------
section('6. Service Worker 離線快取清單 (sw.js)');
const swPath = path.join(ROOT, 'sw.js');
if (!fs.existsSync(swPath)) {
  fail('sw.js 不存在');
} else {
  const swText = fs.readFileSync(swPath, 'utf8');
  const urlMatches = [...swText.matchAll(/['"](\.\/[^'"]*)['"]/g)].map((x) => x[1]);
  const uniqueUrls = [...new Set(urlMatches)];
  if (uniqueUrls.length === 0) {
    fail('sw.js 未偵測到任何以 "./" 開頭的快取路徑');
  } else {
    const missingCached = [];
    for (const u of uniqueUrls) {
      const resolved = resolveLocalPath(u);
      if (resolved && !fs.existsSync(resolved)) {
        missingCached.push(u);
      }
    }
    if (missingCached.length === 0) {
      pass(`sw.js 快取清單共 ${uniqueUrls.length} 項路徑皆真實存在`);
    } else {
      fail(`sw.js 快取清單指向不存在的檔案: ${missingCached.join(', ')}`);
    }

    // 確認關鍵資料檔與 maskable 圖示皆被快取
    const mustCache = [
      './data/kana-data.json',
      './data/curriculum-plan.json',
      './data/confusables.json',
      './data/pronunciation-drills.json',
      './audio/audio-manifest.json',
      './js/app.js',
      './js/pronunciation.js',
      './js/drive-sync.js',
      './css/styles.css',
      './icons/icon-maskable-192.png',
      './icons/icon-maskable-512.png',
    ];
    const notCached = mustCache.filter((p) => !uniqueUrls.includes(p));
    if (notCached.length === 0) pass('sw.js 已涵蓋所有核心 JSON、語音索引、發音與雲端同步模組、CSS、JS 與 Android maskable 圖示');
    else fail(`sw.js 預快取清單缺少檔案: ${notCached.join(', ')}`);

    // 確認快取版本號與 js/app.js 的 APP_VERSION 嚴格一致（v4.3.0+）
    const cacheMatch = swText.match(/CACHE_NAME\s*=\s*['"]kanastep-v([0-9]+\.[0-9]+\.[0-9]+)['"]/);
    const appJsText = fs.existsSync(path.join(ROOT, 'js/app.js')) ? fs.readFileSync(path.join(ROOT, 'js/app.js'), 'utf8') : '';
    const appVerMatch = appJsText.match(/export\s+const\s+APP_VERSION\s*=\s*['"]([0-9]+\.[0-9]+\.[0-9]+)['"]/);
    if (cacheMatch && appVerMatch && cacheMatch[1] === appVerMatch[1]) {
      pass(`sw.js (kanastep-v${cacheMatch[1]}) 與 js/app.js (APP_VERSION=${appVerMatch[1]}) 版本完全一致`);
    } else {
      fail(`版本不一致或缺失: sw.js=${cacheMatch ? cacheMatch[1] : '未找到'}, app.js=${appVerMatch ? appVerMatch[1] : '未找到'}`);
    }

    if (swText.includes('SKIP_WAITING')) {
      pass('sw.js 支援 SKIP_WAITING 即時更新訊息');
    } else {
      fail('sw.js 缺少 SKIP_WAITING 訊息處理');
    }

    // 確認跨網域請求直接放行（不攔截 script.google.com）
    if (/url\.origin\s*!==\s*self\.location\.origin\)\s*return/.test(swText)) {
      pass('sw.js 嚴格放行跨網域請求（不攔截 Google Apps Script 同步端點）');
    } else {
      fail('sw.js 缺少跨網域放行保護 (url.origin !== self.location.origin)');
    }
  }
}

// ---------------------------------------------------------------------------
// 7. 驗證 CSS 觸控與安全區域規則
// ---------------------------------------------------------------------------
section('7. CSS 防護與 iOS/iPadOS 樣式檢查');
const stylesPath = path.join(ROOT, 'css/styles.css');
const tokensPath = path.join(ROOT, 'css/tokens.css');
if (!fs.existsSync(tokensPath)) fail('css/tokens.css 不存在');
else pass('css/tokens.css 存在');

if (!fs.existsSync(stylesPath)) {
  fail('css/styles.css 不存在');
} else {
  const css = fs.readFileSync(stylesPath, 'utf8');
  if (/touch-action\s*:\s*none/i.test(css)) pass('styles.css 包含 touch-action: none 手寫防捲動');
  else fail('styles.css 缺少 touch-action: none');

  if (/safe-area-inset/i.test(css)) pass('styles.css 包含 safe-area-inset 安全區域支援');
  else fail('styles.css 缺少 env(safe-area-inset-*) 支援');

  if (/@media\s*\(\s*min-width\s*:\s*768px\s*\)/i.test(css)) pass('styles.css 包含 iPad 響應式斷點 (min-width: 768px)');
  else warn('styles.css 未找到標準 min-width: 768px 斷點');

  for (const selector of ['data-device="s24ultra"', 'data-device="ipad"', '.device-switcher', '.stylus-toolbar', '.voice-switcher', '.pronunciation-box', '.speak-layout', '.record-panel', '.drill-grid', '.cloud-sync-card', '.top-cloud-dot', '.write-status-bar', '.write-status-text', '.stylus-toggle.pulse-hint', '.advanced-backup-details', '.version-badge', '.app-version-footer']) {
    if (css.includes(selector)) pass(`styles.css 包含關鍵樣式規則 (${selector})`);
    else fail(`styles.css 缺少關鍵樣式規則 (${selector})`);
  }
}

// ---------------------------------------------------------------------------
// 8. 驗證 Google Drive 自動同步端點 (Code.gs) 與智慧合併單元測試
// ---------------------------------------------------------------------------
section('8. Google Drive 同步端點 (Code.gs) 與智慧合併單元測試');
const gasPath = path.join(ROOT, 'google-apps-script/Code.gs');
if (!fs.existsSync(gasPath)) {
  fail('google-apps-script/Code.gs 不存在');
} else {
  const gasText = fs.readFileSync(gasPath, 'utf8');
  for (const token of ['日文學習', 'KanaStep', 'progress.json', 'LockService', 'doPost', 'smartMergeProgress']) {
    if (gasText.includes(token)) pass(`Code.gs 包含關鍵邏輯: ${token}`);
    else fail(`Code.gs 缺少關鍵邏輯: ${token}`);
  }
}

const driveSyncPath = path.join(ROOT, 'js/drive-sync.js');
if (!fs.existsSync(driveSyncPath)) {
  fail('js/drive-sync.js 不存在');
} else {
  pass('js/drive-sync.js 存在');

  // Unit Test 8.1: Cross-device union of days, tasks, recognizedIds, writtenIds
  const localSample = {
    version: 1,
    updatedAt: 2000,
    currentDay: 1,
    unlockedDay: 2,
    settings: { speechRate: 'normal', showGuide: true },
    streak: { count: 2, lastCheckInDate: '2026-12-02', historyDates: ['2026-12-01', '2026-12-02'] },
    studyDates: ['2026-12-01', '2026-12-02'],
    days: {
      1: {
        recognizedIds: ['h-a', 'h-i', 'h-u', 'h-e', 'h-o'],
        writtenIds: ['h-a'],
        tasks: { listen: true, write: false, quiz: false },
        quizBestScore: 4,
        quizTotal: 5,
        completed: false,
        completedAt: null,
      },
    },
    mastery: { 'h-a': 3, 'h-i': 1 },
    mistakes: {
      'h-u': { wrongCount: 1, correctStreak: 0, lastWrongAt: '2026-12-02T01:00:00.000Z' },
    },
    mistakeMeta: {
      // Device A already resolved h-o at t=5000 (after Device B's old mistake at t=1000)
      'h-o': { updatedAt: 1000, resolvedAt: 5000 },
      'h-u': { updatedAt: 2000, resolvedAt: 0 },
    },
  };

  const remoteSample = {
    version: 1,
    updatedAt: 3000,
    currentDay: 2,
    unlockedDay: 2,
    settings: { speechRate: 'slow', showGuide: false },
    streak: { count: 2, lastCheckInDate: '2026-12-03', historyDates: ['2026-12-02', '2026-12-03'] },
    studyDates: ['2026-12-02', '2026-12-03'],
    days: {
      1: {
        recognizedIds: ['h-a'],
        writtenIds: ['h-a', 'h-i', 'h-u', 'h-e', 'h-o'],
        tasks: { listen: false, write: true, quiz: true },
        quizBestScore: 5,
        quizTotal: 5,
        completed: false,
        completedAt: null,
      },
      2: {
        recognizedIds: ['h-ka', 'h-ki'],
        writtenIds: [],
        tasks: { listen: false, write: false, quiz: false },
        quizBestScore: 0,
        quizTotal: 0,
        completed: false,
        completedAt: null,
      },
    },
    mastery: { 'h-a': 1, 'h-i': 3, 'h-ka': 2 },
    mistakes: {
      // Stale mistake from Device B (t=1000) should NOT resurrect because Device A resolved at t=5000
      'h-o': { wrongCount: 2, correctStreak: 0, lastWrongAt: '2026-12-01T00:00:00.000Z' },
      // Brand new mistake from Device B (t=6000) MUST be preserved
      'h-ka': { wrongCount: 1, correctStreak: 0, lastWrongAt: '2026-12-03T01:00:00.000Z' },
    },
    mistakeMeta: {
      'h-o': { updatedAt: 1000, resolvedAt: 0 },
      'h-ka': { updatedAt: 6000, resolvedAt: 0 },
    },
  };

  const merged = smartMergeProgress(localSample, remoteSample);

  const d1 = merged.days[1];
  if (
    d1 &&
    d1.tasks.listen === true &&
    d1.tasks.write === true &&
    d1.tasks.quiz === true &&
    d1.completed === true &&
    d1.recognizedIds.length === 5 &&
    d1.writtenIds.length === 5 &&
    d1.quizBestScore === 5 &&
    merged.days[2]?.recognizedIds?.length === 2
  ) {
    pass('smartMergeProgress：跨裝置每日任務 OR 與假名清單聯集合併正確，且自動標記 Day 1 完成');
  } else {
    fail(`smartMergeProgress 每日合併異常: ${JSON.stringify(merged.days)}`);
  }

  if (merged.mastery['h-a'] === 3 && merged.mastery['h-i'] === 3 && merged.mastery['h-ka'] === 2) {
    pass('smartMergeProgress：mastery 掌握度皆取較高值');
  } else {
    fail(`smartMergeProgress mastery 異常: ${JSON.stringify(merged.mastery)}`);
  }

  if (!merged.mistakes['h-o'] && Boolean(merged.mistakes['h-u']) && Boolean(merged.mistakes['h-ka'])) {
    pass('smartMergeProgress：已解決錯題 (h-o) 不復活，新錯題 (h-u, h-ka) 正確保留');
  } else {
    fail(`smartMergeProgress mistakes 衝突處理異常: ${JSON.stringify(merged.mistakes)}`);
  }

  if (
    JSON.stringify(merged.studyDates) === JSON.stringify(['2026-12-01', '2026-12-02', '2026-12-03']) &&
    merged.streak.count === 3 &&
    merged.streak.lastCheckInDate === '2026-12-03'
  ) {
    pass('smartMergeProgress：studyDates 聯集與 streak 連續天數重算正確 (3 天)');
  } else {
    fail(`smartMergeProgress studyDates/streak 異常: ${JSON.stringify({ dates: merged.studyDates, streak: merged.streak })}`);
  }

  // Unit Test 8.2: KANADRIVE1 config code export/import round-trip
  try {
    const sampleCfg = {
      scriptUrl: 'https://script.google.com/macros/s/test-deploy-id/exec',
      token: 'kana-secret-2026',
      autoSync: true,
    };
    const code = exportDriveConfigCode(sampleCfg);
    const restoredCfg = importDriveConfigCode(code);
    if (
      code.startsWith('KANADRIVE1:') &&
      restoredCfg.scriptUrl === sampleCfg.scriptUrl &&
      restoredCfg.token === sampleCfg.token &&
      restoredCfg.autoSync === true
    ) {
      pass('KANADRIVE1 雲端設定碼匯出／匯入往返完全一致');
    } else {
      fail(`KANADRIVE1 設定碼往返異常: ${JSON.stringify(restoredCfg)}`);
    }
  } catch (err) {
    fail(`KANADRIVE1 設定碼測試拋錯: ${err.message}`);
  }
}

// ---------------------------------------------------------------------------
// 總結
// ---------------------------------------------------------------------------
console.log('\n====================================');
console.log(`驗證完成：PASS ${passCount} | WARN ${warnCount} | FAIL ${failCount}`);
console.log('====================================');

if (failCount > 0) {
  process.exit(1);
}
