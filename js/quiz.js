// Interactive quiz generator with anti-frustration SRS review & confusables training

function shuffle(arr) {
  const copy = [...arr];
  for (let i = copy.length - 1; i > 0; i -= 1) {
    const j = Math.floor(Math.random() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
}

function uniqueById(items) {
  const seen = new Set();
  const result = [];
  for (const item of items) {
    if (item && item.id && !seen.has(item.id)) {
      seen.add(item.id);
      result.push(item);
    }
  }
  return result;
}

function getLearnedKanaPool({ state, dayNum, daysByNum, kanaById, allKana }) {
  const ids = new Set();
  const maxDay = Math.max(dayNum, state.unlockedDay || 1);
  for (let d = 1; d <= maxDay; d += 1) {
    const day = daysByNum.get(d);
    if (day && Array.isArray(day.targetKanaIds)) {
      day.targetKanaIds.forEach((id) => ids.add(id));
    }
  }
  const pool = [...ids].map((id) => kanaById.get(id)).filter(Boolean);
  if (pool.length >= 5) return pool;
  return allKana.filter((k) => k.group === 'hiragana').slice(0, 15);
}

function pickDistractors(target, preferredPool, fallbackPool, count, getLabel) {
  const usedLabels = new Set([getLabel(target)]);
  const usedIds = new Set([target.id]);
  const picked = [];

  const tryAddFrom = (source) => {
    for (const candidate of shuffle(source)) {
      if (picked.length >= count) break;
      if (!candidate || usedIds.has(candidate.id)) continue;
      const lbl = getLabel(candidate);
      if (!lbl || usedLabels.has(lbl)) continue;
      usedIds.add(candidate.id);
      usedLabels.add(lbl);
      picked.push(candidate);
    }
  };

  // Prefer same script/group distractors so options look natural
  tryAddFrom(preferredPool.filter((k) => k.script === target.script && k.group === target.group));
  if (picked.length < count) {
    tryAddFrom(preferredPool.filter((k) => k.script === target.script));
  }
  if (picked.length < count) {
    tryAddFrom(fallbackPool.filter((k) => k.script === target.script && k.group === target.group));
  }
  if (picked.length < count) {
    tryAddFrom(fallbackPool.filter((k) => k.script === target.script));
  }
  if (picked.length < count) {
    tryAddFrom(fallbackPool);
  }

  return picked;
}

function buildListenToKanaQuestion(target, preferredPool, allKana, meta = {}) {
  const distractors = pickDistractors(target, preferredPool, allKana, 3, (k) => k.char);
  const options = shuffle([target, ...distractors]).map((k) => ({
    id: k.id,
    label: k.char,
    subLabel: '',
    isCorrect: k.id === target.id
  }));

  return {
    type: meta.confusableTip ? 'confusable-listen' : 'listen-to-kana',
    kanaId: target.id,
    kana: target,
    promptLabel: meta.confusableTip ? '易混淆辨音：聽發音選出正確假名' : '聽日語發音，選出正確的假名',
    promptMain: null,
    audioText: target.char,
    autoPlay: true,
    options,
    confusableTip: meta.confusableTip || null,
    isMistakeReview: Boolean(meta.isMistakeReview),
    isReviewDayItem: Boolean(meta.isReviewDayItem)
  };
}

function buildKanaToRomajiQuestion(target, preferredPool, allKana, meta = {}) {
  const distractors = pickDistractors(target, preferredPool, allKana, 3, (k) => k.romaji);
  const options = shuffle([target, ...distractors]).map((k) => ({
    id: k.id,
    label: k.romaji,
    subLabel: '',
    isCorrect: k.id === target.id
  }));

  return {
    type: 'kana-to-romaji',
    kanaId: target.id,
    kana: target,
    promptLabel: '看假名，選出正確的羅馬拼音',
    promptMain: target.char,
    audioText: target.char,
    autoPlay: false,
    options,
    confusableTip: meta.confusableTip || null,
    isMistakeReview: Boolean(meta.isMistakeReview),
    isReviewDayItem: Boolean(meta.isReviewDayItem)
  };
}

function buildRomajiToKanaQuestion(target, preferredPool, allKana, meta = {}) {
  const distractors = pickDistractors(target, preferredPool, allKana, 3, (k) => k.char);
  const options = shuffle([target, ...distractors]).map((k) => ({
    id: k.id,
    label: k.char,
    subLabel: '',
    isCorrect: k.id === target.id
  }));

  return {
    type: meta.confusableTip ? 'confusable-romaji' : 'romaji-to-kana',
    kanaId: target.id,
    kana: target,
    promptLabel: meta.confusableTip
      ? `易混淆辨識：哪一個是「${target.romaji}」？`
      : '看羅馬拼音，選出對應的假名',
    promptMain: target.romaji,
    audioText: target.char,
    autoPlay: false,
    options,
    confusableTip: meta.confusableTip || null,
    isMistakeReview: Boolean(meta.isMistakeReview),
    isReviewDayItem: Boolean(meta.isReviewDayItem)
  };
}

function buildScriptPairQuestion(target, kanaById, preferredPool, allKana, meta = {}) {
  const pair = target.pairId ? kanaById.get(target.pairId) : null;
  if (!pair) {
    return buildKanaToRomajiQuestion(target, preferredPool, allKana, meta);
  }
  const distractors = pickDistractors(pair, preferredPool, allKana, 3, (k) => k.char);
  const options = shuffle([pair, ...distractors]).map((k) => ({
    id: k.id,
    label: k.char,
    subLabel: '',
    isCorrect: k.id === pair.id
  }));

  const targetScriptName = target.script === 'hiragana' ? '平假名' : '片假名';
  const pairScriptName = pair.script === 'hiragana' ? '平假名' : '片假名';

  return {
    type: 'script-pair',
    kanaId: target.id,
    kana: target,
    promptLabel: `找出這個${targetScriptName}對應的${pairScriptName}`,
    promptMain: target.char,
    audioText: target.char,
    autoPlay: false,
    options,
    confusableTip: meta.confusableTip || null,
    isMistakeReview: Boolean(meta.isMistakeReview),
    isReviewDayItem: Boolean(meta.isReviewDayItem)
  };
}

export function generateQuizSession({
  mode,
  dayNum,
  state,
  daysByNum,
  kanaById,
  allKana,
  confusables,
  focusConfusableSetId = null
}) {
  const day = daysByNum.get(dayNum);
  const learnedPool = getLearnedKanaPool({ state, dayNum, daysByNum, kanaById, allKana });
  const mistakeIds = Object.keys(state.mistakes || {});
  const mistakeKana = mistakeIds.map((id) => kanaById.get(id)).filter(Boolean);

  let questions = [];
  let title = '互動測驗';
  let subtitle = '';

  if (mode === 'daily') {
    title = `Day ${dayNum} 綜合作業測驗`;
    subtitle = '包含今日目標、間隔複習與錯題強化';

    const todayKana = (day?.targetKanaIds || []).map((id) => kanaById.get(id)).filter(Boolean);
    const reviewKana = [];
    for (const rDay of day?.reviewDays || []) {
      const prevDay = daysByNum.get(rDay);
      if (prevDay && Array.isArray(prevDay.targetKanaIds)) {
        prevDay.targetKanaIds.forEach((id) => {
          const item = kanaById.get(id);
          if (item) reviewKana.push(item);
        });
      }
    }

    const combinedPool = uniqueById([...todayKana, ...reviewKana, ...mistakeKana, ...learnedPool]);
    const targets = [];

    // 1. Today's targets (up to 5 so daily quiz stays friendly at 6-8 questions)
    const todaySelected = shuffle(todayKana).slice(0, 5);
    todaySelected.forEach((k) => targets.push({ kana: k, isMistakeReview: false, isReviewDayItem: false }));

    // 2. Mistakes (up to 2)
    const todayIdSet = new Set(todaySelected.map((k) => k.id));
    shuffle(mistakeKana)
      .filter((k) => !todayIdSet.has(k.id))
      .slice(0, 2)
      .forEach((k) => {
        todayIdSet.add(k.id);
        targets.push({ kana: k, isMistakeReview: true, isReviewDayItem: false });
      });

    // 3. Review days (up to 2)
    shuffle(reviewKana)
      .filter((k) => !todayIdSet.has(k.id))
      .slice(0, 2)
      .forEach((k) => {
        todayIdSet.add(k.id);
        targets.push({ kana: k, isMistakeReview: false, isReviewDayItem: true });
      });

    // Ensure at least 5 questions even on small days (e.g. Day 8 with 3 kana)
    let extraIdx = 0;
    const extraSource = shuffle(todayKana.length > 0 ? todayKana : learnedPool);
    while (targets.length < 5 && extraSource.length > 0) {
      const k = extraSource[extraIdx % extraSource.length];
      targets.push({ kana: k, isMistakeReview: false, isReviewDayItem: false });
      extraIdx += 1;
    }

    const ordered = shuffle(targets).slice(0, 8);
    questions = ordered.map((entry, idx) => {
      if (idx % 2 === 0) {
        return buildListenToKanaQuestion(entry.kana, combinedPool, allKana, entry);
      }
      return buildKanaToRomajiQuestion(entry.kana, combinedPool, allKana, entry);
    });
  } else if (mode === 'listen') {
    title = '聽音辨字測驗';
    subtitle = '仔細聆聽發音，培養直接聲音反應';

    const pool = uniqueById([...mistakeKana, ...learnedPool]);
    const selected = shuffle(pool).slice(0, 8);
    while (selected.length < 6 && pool.length > 0) {
      selected.push(pool[selected.length % pool.length]);
    }
    questions = selected.map((k) =>
      buildListenToKanaQuestion(k, pool, allKana, { isMistakeReview: Boolean(state.mistakes?.[k.id]) })
    );
  } else if (mode === 'reading') {
    title = '看字選拼音與平片配對';
    subtitle = '強化字形辨識與平片假名對應';

    const pool = uniqueById([...mistakeKana, ...learnedPool]);
    const selected = shuffle(pool).slice(0, 8);
    while (selected.length < 6 && pool.length > 0) {
      selected.push(pool[selected.length % pool.length]);
    }
    const allowPair = dayNum >= 11 || selected.some((k) => k.script === 'katakana');
    questions = selected.map((k, idx) => {
      const meta = { isMistakeReview: Boolean(state.mistakes?.[k.id]) };
      if (allowPair && idx % 3 === 2 && k.pairId && kanaById.has(k.pairId)) {
        return buildScriptPairQuestion(k, kanaById, pool, allKana, meta);
      }
      if (idx % 2 === 1) {
        return buildRomajiToKanaQuestion(k, pool, allKana, meta);
      }
      return buildKanaToRomajiQuestion(k, pool, allKana, meta);
    });
  } else if (mode === 'confusables') {
    const sets = Array.isArray(confusables) ? confusables : [];
    const focused = focusConfusableSetId
      ? sets.filter((s) => s.id === focusConfusableSetId)
      : sets;
    const activeSets = focused.length > 0 ? focused : sets;

    title = focusConfusableSetId && activeSets[0]
      ? `易混淆特訓：${activeSets[0].title}`
      : '易混淆假名特訓';
    subtitle = '專門攻克最容易搞混的長相雙胞胎假名';

    const candidatePairs = [];
    for (const set of shuffle(activeSets)) {
      const setKana = (set.kanaIds || []).map((id) => kanaById.get(id)).filter(Boolean);
      if (setKana.length < 2) continue;
      for (const k of shuffle(setKana)) {
        candidatePairs.push({ set, kana: k, setKana });
      }
    }

    const picked = candidatePairs.slice(0, focusConfusableSetId ? Math.min(6, Math.max(4, candidatePairs.length)) : 8);
    // If a single focused set has 2-3 chars, allow a second round with opposite question type
    if (focusConfusableSetId && picked.length < 4 && candidatePairs.length > 0) {
      let i = 0;
      while (picked.length < 4) {
        picked.push(candidatePairs[i % candidatePairs.length]);
        i += 1;
      }
    }

    questions = picked.map(({ set, kana, setKana }, idx) => {
      // Force other chars in the same confusable set to appear as distractors!
      const setDistractors = setKana.filter((x) => x.id !== kana.id);
      const extraDistractors = pickDistractors(
        kana,
        [...setDistractors, ...allKana.filter((x) => x.script === kana.script)],
        allKana,
        Math.max(0, 3 - setDistractors.length),
        (k) => k.char
      );

      const used = new Set([kana.id]);
      const optionKana = [kana];
      for (const d of [...setDistractors, ...extraDistractors]) {
        if (optionKana.length >= 4) break;
        if (!used.has(d.id)) {
          used.add(d.id);
          optionKana.push(d);
        }
      }

      const options = shuffle(optionKana).map((k) => ({
        id: k.id,
        label: k.char,
        subLabel: '',
        isCorrect: k.id === kana.id
      }));

      const useListen = idx % 2 === 0;
      return {
        type: useListen ? 'confusable-listen' : 'confusable-romaji',
        kanaId: kana.id,
        kana,
        promptLabel: useListen
          ? `易混淆辨音（${set.title}）：聽發音選正確假名`
          : `易混淆辨字（${set.title}）：哪一個是「${kana.romaji}」？`,
        promptMain: useListen ? null : kana.romaji,
        audioText: kana.char,
        autoPlay: useListen,
        options,
        confusableTip: set.tip,
        isMistakeReview: Boolean(state.mistakes?.[kana.id]),
        isReviewDayItem: false
      };
    });
  } else if (mode === 'mistakes') {
    title = '錯題溫柔複習';
    subtitle = '連續答對 2 次就會從待複習清單畢業喔！';

    const pool = mistakeKana.length > 0 ? mistakeKana : learnedPool.slice(0, 5);
    const selected = shuffle(pool).slice(0, 8);
    questions = selected.map((k, idx) =>
      idx % 2 === 0
        ? buildListenToKanaQuestion(k, learnedPool, allKana, { isMistakeReview: true })
        : buildKanaToRomajiQuestion(k, learnedPool, allKana, { isMistakeReview: true })
    );
  }

  return {
    mode,
    dayNum,
    title,
    subtitle,
    questions: questions.map((q, index) => ({ ...q, index })),
    currentIndex: 0,
    score: 0,
    answers: [],
    finished: false
  };
}
