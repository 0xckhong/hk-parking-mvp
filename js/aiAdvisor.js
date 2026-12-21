/**
 * Phase 3 正式版：香港區可用 AI 綜合泊車難度、自然語言問答與策略分析引擎 (js/aiAdvisor.js)
 *
 * 三層香港可用架構（徹底避開香港無法直連 Google AI Studio `ai.google.dev` 之地區封鎖）：
 * 1. Vercel Serverless `/api/analyze`（安全隔離後端 Google Cloud Vertex AI `asia-east2` 香港節點 / DeepSeek / OpenRouter）
 * 2. 本機自選 OpenRouter / DeepSeek 直連模式（適合 GitHub Pages 純靜態部署，Key 僅存於用戶手機 localStorage）
 * 3. 內置香港多維度廣東話泊車策略引擎（零 API Key 即開即用，自動綜合停車場吉位、新式路邊咪錶雷達、車位難泊度、SUV 限高、3 小時免泊成本及 GitHub 歷史滿座風險）
 */

const LOCAL_AI_CFG_KEY = 'hk_parking_ai_client_cfg_v1';

export const AI_QUICK_PROMPTS = [
  {
    id: 'overall',
    label: '綜合首選策略',
    question: ''
  },
  {
    id: 'cheapest',
    label: '最平慳錢／咪錶',
    question: '附近邊度泊車最平最抵？有冇路邊吉錶位或者泊車轉乘？'
  },
  {
    id: 'suv',
    label: '七人車／避開窄場',
    question: '我揸七人車/SUV驚窄場刮鈴同樓底矮，邊個場最闊落好泊？'
  },
  {
    id: 'stay3h',
    label: '食飯行街泊3粒鐘',
    question: '預計食飯行街泊 3 個鐘，計埋商場消費免費泊車邊度最划算？'
  },
  {
    id: 'ev',
    label: '⚡ 電動車充電位',
    question: '附近邊個停車場有電動車 EV 充電樁兼且而家有吉位？'
  },
  {
    id: 'night',
    label: '🌙 夜泊／免錶泊街',
    question: '今晚想泊過夜或者搵免入錶路邊位，附近邊度最抵又穩陣？'
  }
];

export function loadLocalAiConfig() {
  try {
    const raw = localStorage.getItem(LOCAL_AI_CFG_KEY);
    if (!raw) return { provider: 'openrouter', apiKey: '', model: 'deepseek/deepseek-chat' };
    const parsed = JSON.parse(raw);
    return {
      provider: parsed?.provider === 'deepseek' ? 'deepseek' : 'openrouter',
      apiKey: typeof parsed?.apiKey === 'string' ? parsed.apiKey.trim() : '',
      model:
        typeof parsed?.model === 'string' && parsed.model.trim()
          ? parsed.model.trim()
          : 'deepseek/deepseek-chat'
    };
  } catch {
    return { provider: 'openrouter', apiKey: '', model: 'deepseek/deepseek-chat' };
  }
}

export function saveLocalAiConfig({ provider = 'openrouter', apiKey = '', model = '' }) {
  const clean = {
    provider: provider === 'deepseek' ? 'deepseek' : 'openrouter',
    apiKey: String(apiKey || '').trim(),
    model:
      String(model || '').trim() ||
      (provider === 'deepseek' ? 'deepseek-chat' : 'deepseek/deepseek-chat')
  };
  try {
    if (!clean.apiKey) {
      localStorage.removeItem(LOCAL_AI_CFG_KEY);
    } else {
      localStorage.setItem(LOCAL_AI_CFG_KEY, JSON.stringify(clean));
    }
  } catch {
    // Ignore storage errors
  }
  return clean;
}

function extractFirstHourlyNumber(rateText) {
  if (!rateText) return null;
  const m = String(rateText).match(/\$\s*(\d{1,3})\s*(?:\/\s*(?:hr|小時)|（折合)/i) ||
    String(rateText).match(/(?:時租|平日|一至[四五]|全日[^\d]*)\s*\$\s*(\d{1,3})/i) ||
    String(rateText).match(/折合\s*\$\s*(\d{1,3})/i);
  if (!m) return null;
  const n = Number(m[1]);
  return Number.isFinite(n) && n > 0 ? n : null;
}

function formatVacancyBrief(p) {
  if (!p) return '';
  if (p.vacancyEval?.vacancyType === 'A' && p.vacancyEval?.rawVacancy >= 0) {
    return p.totalSpaces
      ? `現有 ${p.vacancyEval.rawVacancy}/${p.totalSpaces} 位`
      : `現有 ${p.vacancyEval.rawVacancy} 位`;
  }
  return p.vacancyEval?.label || '開放中';
}

/**
 * 內置香港多維度廣東話泊車策略與問答引擎（零延遲、免 Key 即時回答）
 */
export function generateLocalStrategySummary({
  destination,
  arrivalLabel,
  rankedCarparks = [],
  question = '',
  eventAlert = null
}) {
  if (!rankedCarparks.length) {
    return {
      providerLabel: '香港泊車策略引擎',
      difficultyBadge: '範圍內無車位',
      difficultyTone: 'yellow',
      summary: `「${destination}」目前篩選範圍內未找到相符車位，建議點選上方「全部車位」或擴大範圍至「2公里」。`
    };
  }

  const openList = rankedCarparks.filter((p) => p.effectiveVacancyScore >= 0);
  const offStreetOpen = openList.filter((p) => !p.isStreetMeter);
  const meterOpen = openList.filter(
    (p) => p.isStreetMeter && Number(p.vacancyEval?.rawVacancy) > 0
  );
  const plentyList = openList.filter(
    (p) =>
      p.vacancyEval?.vacancyType === 'A' &&
      Number(p.vacancyEval?.rawVacancy) > 15
  );
  const tightList = openList.filter(
    (p) =>
      p.vacancyEval?.vacancyType === 'A' &&
      Number(p.vacancyEval?.rawVacancy) >= 1 &&
      Number(p.vacancyEval?.rawVacancy) <= 5
  );

  let difficultyBadge = '泊位適中';
  let difficultyTone = 'blue';

  if (plentyList.length >= 2) {
    difficultyBadge = '容易搵位';
    difficultyTone = 'green';
  } else if (openList.length === 0) {
    difficultyBadge = '極難（全滿）';
    difficultyTone = 'red';
  } else if (plentyList.length === 0 && (tightList.length > 0 || openList.length <= 2)) {
    difficultyBadge = '車位緊張';
    difficultyTone = 'yellow';
  }

  const q = String(question || '').trim().toLowerCase();

  // 情境 1：問最平 / 慳錢 / 咪錶 / 幾錢
  if (/平|抵|慳|幾錢|收費|咪錶|轉乘/.test(q)) {
    const resolveEffectivePrice = (p) =>
      p.feeEval?.hasKnownFee ? p.feeEval.hourlyHkd : extractFirstHourlyNumber(p.hourlyRateText);

    const bestMeter = meterOpen[0] || null;
    const pricedParks = openList
      .map((p) => ({ park: p, price: resolveEffectivePrice(p) }))
      .filter((x) => x.price !== null)
      .sort((a, b) => a.price - b.price || a.park.walkMinutes - b.park.walkMinutes);

    const cheapestCarparkEntry = pricedParks.find((x) => !x.park.isStreetMeter);
    const cheapestCarpark = cheapestCarparkEntry?.park || offStreetOpen[0];
    const cheapestPrice = cheapestCarparkEntry?.price;
    const pnrPark = openList.find((p) => p.isMtrParkAndRide);

    const lines = [];
    if (bestMeter) {
      const meterPrice = resolveEffectivePrice(bestMeter);
      const meterFeeDesc =
        meterPrice === 0
          ? '該時段免入錶 ($0/hr)'
          : meterPrice
            ? `折合 $${meterPrice}/hr`
            : '按每15分鐘計費';
      lines.push(
        `• 路邊最平首選：「${bestMeter.name}」（${formatVacancyBrief(bestMeter)}，步程約 ${bestMeter.walkMinutes} 分鐘），${meterFeeDesc}（支援入錶易遙距續錶）。`
      );
    }
    if (cheapestCarpark) {
      lines.push(
        `• 室內／車場平選：「${cheapestCarpark.name}」（${formatVacancyBrief(cheapestCarpark)}，步程 ${cheapestCarpark.walkMinutes} 分鐘）${cheapestPrice ? `，時租約 $${cheapestPrice}/hr` : ''}${cheapestCarpark.privilegeText ? `；${cheapestCarpark.privilegeText.split('；')[0]}` : ''}。`
      );
    }
    if (pnrPark) {
      lines.push(
        `• 搭港鐵轉乘：「${pnrPark.name}」支援八達通泊車轉乘特惠價（記得用同一張八達通兼勿拍超過 8 次購物）。`
      );
    }
    return {
      providerLabel: '香港泊車策略引擎 · 慳錢比價',
      difficultyBadge,
      difficultyTone,
      summary: lines.join('\n') || `附近暫未標示明確時租，建議喺首選「${rankedCarparks[0].name}」卡片按「即查詳情」即時抓取網上收費。`
    };
  }

  // 情境 2：問七人車 / SUV / Alphard / 限高 / 闊落 / 避開地獄窄場
  if (/七人車|7人車|suv|alphard|vellfire|大車|高身|限高|窄|刮|地獄|好泊|新手/.test(q)) {
    const suvSafe = openList.filter((p) => {
      const hOk = p.isOpenAirHeight || !p.heightLimit || p.heightLimit >= 2.0;
      const diffOk = !['hell', 'hard'].includes(p.difficultyEval?.level);
      return hOk && diffOk;
    });
    const dangerousNearby = rankedCarparks.filter((p) =>
      ['hell', 'hard'].includes(p.difficultyEval?.level) || (p.heightLimit && p.heightLimit < 1.95)
    );

    const bestSuv =
      suvSafe.find((p) => !p.isStreetMeter && p.difficultyEval?.level === 'easy') ||
      suvSafe.find((p) => !p.isStreetMeter) ||
      suvSafe[0];

    const lines = [];
    if (bestSuv) {
      const hLabel = bestSuv.isOpenAirHeight
        ? '露天無限高'
        : bestSuv.heightLimit
          ? `限高 ${bestSuv.heightLimit}m`
          : '標準樓底';
      lines.push(
        `• 大車／新手穩陣首選：「${bestSuv.name}」（${formatVacancyBrief(bestSuv)}，${hLabel}，屬「${bestSuv.difficultyEval?.badgeText || '標準車位'}」，步程約 ${bestSuv.walkMinutes} 分鐘）。`
      );
    }
    if (suvSafe[1] && suvSafe[1].parkId !== bestSuv?.parkId) {
      lines.push(
        `• 闊落後備：「${suvSafe[1].name}」（${formatVacancyBrief(suvSafe[1])}，步程約 ${suvSafe[1].walkMinutes} 分鐘）。`
      );
    }
    if (dangerousNearby.length > 0) {
      const warnNames = dangerousNearby
        .slice(0, 2)
        .map((p) => `${p.name}${p.heightLimit && p.heightLimit < 1.95 ? `(限高${p.heightLimit}m)` : ''}`)
        .join('、');
      lines.push(`• 避伏警告：大車建議避開「${warnNames}」，通道偏窄或樓底較矮。`);
    }
    return {
      providerLabel: '香港泊車策略引擎 · 車型與難泊度分析',
      difficultyBadge,
      difficultyTone,
      summary: lines.join('\n')
    };
  }

  // 情境 3：問食飯 / 睇戲 / 3個鐘 / 商場免泊 / 夜泊 / 充電
  if (/3個鐘|三小時|3粒鐘|食飯|行街|睇戲|消費|優惠|免泊|夜泊|過夜|充電|ev|tesla/.test(q)) {
    const isEvQuery = /充電|ev|tesla/.test(q);
    if (isEvQuery) {
      const evParks = openList.filter(
        (p) =>
          p.extraDetails?.evSpaces > 0 ||
          /充電|Tesla|EV/i.test(`${p.displayAddress} ${p.privilegeText}`)
      );
      const topEv = evParks[0] || offStreetOpen[0] || rankedCarparks[0];
      return {
        providerLabel: '香港泊車策略引擎 · EV 充電配套',
        difficultyBadge,
        difficultyTone,
        summary: evParks.length
          ? `• EV 充電首選：「${topEv.name}」（${formatVacancyBrief(topEv)}，步程 ${topEv.walkMinutes} 分鐘）${topEv.extraDetails?.evSpaces ? `，官方登記設 ${topEv.extraDetails.evSpaces} 個充電位` : ''}。\n${evParks[1] ? `• 充電後備：「${evParks[1].name}」（步程 ${evParks[1].walkMinutes} 分鐘）。` : ''}`
          : `• 附近政府數據暫未標明獨立 EV 樁數，建議優先考慮大型商場場「${topEv.name}」並按「即查詳情」核對充電配置。`
      };
    }

    const mallPromoParks = offStreetOpen
      .filter((p) => p.privilegeText && /免\s*\d+\s*小時/.test(p.privilegeText))
      .sort((a, b) => (a.walkMinutes <= 15 ? 0 : 1) - (b.walkMinutes <= 15 ? 0 : 1));
    const topPromo = mallPromoParks[0] || offStreetOpen[0] || rankedCarparks[0];
    const hrPrice = extractFirstHourlyNumber(topPromo?.hourlyRateText);
    const raw3h = hrPrice ? `（正價 3 小時約 $${hrPrice * 3}，用埋商場免泊可慳大半）` : '';

    const lines = [
      `• 食飯行街首選：「${topPromo.name}」（${formatVacancyBrief(topPromo)}，步程 ${topPromo.walkMinutes} 分鐘）${raw3h}。`,
      topPromo.privilegeText
        ? `• 免泊攻略：${topPromo.privilegeText}。`
        : '• 建議入車後保留電子消費單據換領商場免費泊車。'
    ];
    if (meterOpen[0]) {
      const mPrice = extractFirstHourlyNumber(meterOpen[0].hourlyRateText);
      lines.push(
        `• 短泊替代：若唔打算消費，可泊「${meterOpen[0].name}」（現有 ${meterOpen[0].vacancyEval.rawVacancy}/${meterOpen[0].totalSpaces} 個吉錶，步程 ${meterOpen[0].walkMinutes} 分鐘${mPrice ? `，$${mPrice}/hr` : ''}，記得夠鐘用入錶易續錶）。`
      );
    }
    return {
      providerLabel: '香港泊車策略引擎 · 3小時消費免泊精算',
      difficultyBadge,
      difficultyTone,
      summary: lines.join('\n')
    };
  }

  // 預設情境：綜合首選 + 滿座後備 + 路邊吉錶 / 歷史風險提示
  const primary = openList[0] || rankedCarparks[0];
  const backup = openList.find(
    (p) =>
      p.parkId !== primary.parkId &&
      !p.isStreetMeter &&
      (Number(p.vacancyEval?.rawVacancy) > 8 || p.effectiveVacancyScore > 0)
  );
  const topMeter =
    !primary.isStreetMeter && meterOpen.length > 0 ? meterOpen[0] : null;

  const predHint =
    primary.prediction && primary.prediction.sampleCount >= 1
      ? `（往績同時段平均剩 ${primary.prediction.avgVacancy} 位，滿座風險 ${primary.prediction.fullProbPct}%）`
      : '';

  const lines = [
    `• 首選直航：「${primary.name}」（${formatVacancyBrief(primary)}，步程約 ${primary.walkMinutes} 分鐘，${primary.difficultyEval?.badgeText || '標準車位'}）${predHint}${primary.hourlyRateText ? `｜${primary.hourlyRateText.split('｜')[0]}` : ''}。`
  ];

  if (primary.privilegeText && !primary.isStreetMeter) {
    lines.push(`• 優惠貼士：${primary.privilegeText.split('；')[0]}。`);
  }
  if (backup) {
    lines.push(
      `• 滿座即轉後備：「${backup.name}」（${formatVacancyBrief(backup)}，步程約 ${backup.walkMinutes} 分鐘）。`
    );
  }
  if (topMeter) {
    const mPrice = extractFirstHourlyNumber(topMeter.hourlyRateText);
    lines.push(
      `• 路邊平泊吉錶：「${topMeter.name}」現有 ${topMeter.vacancyEval.rawVacancy}/${topMeter.totalSpaces} 個雷達吉錶（步程 ${topMeter.walkMinutes} 分鐘${mPrice ? `，$${mPrice}/hr` : ''}）。`
    );
  }

  if (eventAlert) {
    lines.unshift(
      `• 活動爆場預警：${eventAlert.headline}（${eventAlert.reasons?.[0] || eventAlert.tip}）。建議改泊外圍場如「${eventAlert.escapeOptions?.[0]?.label || '附近外圍車場'}」。`
    );
  }

  return {
    providerLabel: `香港泊車策略引擎（${arrivalLabel}）`,
    difficultyBadge: eventAlert?.severity === 'high' ? '活動爆場高危' : difficultyBadge,
    difficultyTone: eventAlert?.severity === 'high' ? 'red' : difficultyTone,
    summary: lines.join('\n')
  };
}

async function callDirectClientLlm(localCfg, payload) {
  const endpoint =
    localCfg.provider === 'deepseek'
      ? 'https://api.deepseek.com/chat/completions'
      : 'https://openrouter.ai/api/v1/chat/completions';

  const systemPrompt =
    '你係香港資深駕駛及泊車策略顧問。請用精簡地道廣東話（3點列點、共130字內，唔好用Emoji），根據提供嘅即時車場吉位、路邊咪錶雷達空位、實際步程、限高難泊度、時租優惠及往績滿座風險，直接回答車主問題並俾出「首選＋後備＋慳錢或避伏貼士」。';

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 9000);
  try {
    const res = await fetch(endpoint, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${localCfg.apiKey}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        model: localCfg.model,
        messages: [
          { role: 'system', content: systemPrompt },
          { role: 'user', content: JSON.stringify(payload) }
        ],
        max_tokens: 300,
        temperature: 0.3
      }),
      signal: controller.signal
    });
    if (!res.ok) return null;
    const data = await res.json();
    const text = data?.choices?.[0]?.message?.content?.trim();
    if (!text) return null;
    return {
      provider: `${localCfg.provider}:${localCfg.model}`,
      summary: text
    };
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

export async function requestParkingStrategyAnalysis({
  destination,
  arrivalLabel,
  rankedCarparks = [],
  question = '',
  eventAlert = null
}) {
  const localResult = generateLocalStrategySummary({
    destination,
    arrivalLabel,
    rankedCarparks,
    question,
    eventAlert
  });

  if (!rankedCarparks.length) return localResult;

  const payload = {
    destination,
    arrivalLabel,
    question: question || '請分析現時最佳泊車策略、後備方案及慳錢避伏建議',
    carparks: rankedCarparks.slice(0, 7).map((p) => ({
      name: p.name,
      type: p.isStreetMeter ? '路邊咪錶' : p.isMtrParkAndRide ? '港鐵泊車轉乘' : '停車場',
      statusLabel: p.vacancyEval?.label,
      rawVacancy: p.vacancyEval?.rawVacancy,
      totalSpaces: p.totalSpaces || null,
      vacancyScore: p.effectiveVacancyScore,
      heightLimit: p.isOpenAirHeight ? '露天無限高' : p.heightLimit ? `${p.heightLimit}m` : '未標示',
      difficulty: p.difficultyEval?.badgeText || '標準',
      walkMinutes: p.walkMinutes,
      walkMeters: Math.round((p.walkDistKm || p.distKm || 0) * 1000),
      hourlyRateText: p.hourlyRateText,
      privilegeText: p.privilegeText,
      predictionText:
        p.prediction && p.prediction.sampleCount >= 1
          ? `平均剩${p.prediction.avgVacancy}位/滿座率${p.prediction.fullProbPct}%`
          : '收集中'
    }))
  };

  // 優先 1：如用戶於本機設定咗香港直連可用嘅 OpenRouter / DeepSeek Key（適合 GitHub Pages 靜態環境）
  const localCfg = loadLocalAiConfig();
  if (localCfg.apiKey) {
    const directRes = await callDirectClientLlm(localCfg, payload);
    if (directRes?.summary) {
      return {
        ...localResult,
        providerLabel: `AI 顧問 (${directRes.provider})`,
        summary: directRes.summary
      };
    }
  }

  // 優先 2：嘗試呼叫後端 Vercel Serverless `/api/analyze`（支援 Vertex AI asia-east2 香港節點 / OpenRouter / DeepSeek）
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 5500);

  try {
    const res = await fetch('./api/analyze', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
      signal: controller.signal
    });

    if (!res.ok) return localResult;
    const contentType = res.headers.get('content-type') || '';
    if (!contentType.includes('application/json')) return localResult;

    const data = await res.json();
    if (data?.summary && data.provider && data.provider !== 'rule-engine-fallback') {
      return {
        ...localResult,
        providerLabel: `AI 顧問 (${data.provider})`,
        summary: data.summary
      };
    }
    return localResult;
  } catch {
    return localResult;
  } finally {
    clearTimeout(timer);
  }
}
