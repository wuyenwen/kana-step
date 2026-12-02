#!/usr/bin/env node
/**
 * KanaStep 五十音日常 — 自動化資料與結構驗證腳本
 * 用法：node tests/verify-data.mjs
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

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

function checkPngFile(relPath) {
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
      const requiredStr = ['id', 'group', 'script', 'row', 'col', 'char', 'romaji', 'mnemonic', 'strokeHint'];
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
    for (const ic of manifest.icons) {
      if (!ic.src) {
        fail('manifest icon 缺少 src');
        continue;
      }
      const rel = ic.src.replace(/^\.\//, '');
      if (rel.endsWith('.png')) checkPngFile(rel);
      else {
        const full = path.join(ROOT, rel);
        if (fs.existsSync(full) && fs.statSync(full).size > 0) pass(`圖示檔案存在: ${rel}`);
        else fail(`圖示檔案不存在或為空: ${rel}`);
      }
    }
  }
}

checkPngFile('icons/apple-touch-icon.png');
checkPngFile('icons/icon-192.png');
checkPngFile('icons/icon-512.png');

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

    // 確認關鍵資料檔皆被快取
    const mustCache = ['./data/kana-data.json', './data/curriculum-plan.json', './data/confusables.json', './js/app.js', './css/styles.css'];
    const notCached = mustCache.filter((p) => !uniqueUrls.includes(p));
    if (notCached.length === 0) pass('sw.js 已涵蓋所有核心 JSON、CSS 與 JS 檔案');
    else warn(`sw.js 可能未預快取以下核心檔: ${notCached.join(', ')}`);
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
