/**
 * 車場卡片內按需即場查價與優惠引擎 (js/liveFeeLookup.js)
 *
 * 精準提煉原則：
 * - 絕不輸出整段車場介紹、周邊景點或網站 SEO 水印。
 * - 先將網頁文本拆分為獨立短句，嚴格只保留含有「具體金額 ($XX)」或「具體免泊時數」嘅泊車收費／優惠短句（每句精簡清晰）。
 */

const LIVE_FEE_CACHE_KEY = 'hk_parking_live_fee_cache_v5';
const CACHE_TTL_MS = 24 * 60 * 60 * 1000;

const memoryLookupCache = new Map();

function loadPersistedCache() {
  try {
    const raw = localStorage.getItem(LIVE_FEE_CACHE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

function saveToPersistedCache(parkId, entry) {
  try {
    const all = loadPersistedCache();
    all[parkId] = { ...entry, cachedAt: Date.now() };
    const keys = Object.keys(all);
    if (keys.length > 80) {
      keys
        .sort((a, b) => (all[a]?.cachedAt || 0) - (all[b]?.cachedAt || 0))
        .slice(0, keys.length - 80)
        .forEach((k) => delete all[k]);
    }
    localStorage.setItem(LIVE_FEE_CACHE_KEY, JSON.stringify(all));
  } catch {
    // Ignore storage quota errors
  }
}

export function getCachedLiveFeeResult(parkId) {
  if (memoryLookupCache.has(parkId)) {
    return memoryLookupCache.get(parkId);
  }
  const persisted = loadPersistedCache()[parkId];
  if (persisted && Date.now() - (persisted.cachedAt || 0) < CACHE_TTL_MS) {
    memoryLookupCache.set(parkId, persisted);
    return persisted;
  }
  return null;
}

const FEE_CONTEXT_RE =
  /時租|每小時|半小時|首小時|其後|平日|星期|周[一二三四五六日末]|假日|假期|日間|夜間|非繁忙|繁忙|\d{1,2}:\d{2}|日泊|夜泊|全日泊|過夜|24小時|月租|免費泊車|免泊|消費滿|單一消費|電子消費|戲票|\/hr|\/小時/i;

const PRICE_RE =
  /(?:\$|HK\$|港幣)\s*\d[\d,]*(?:\s*[-–~至]\s*\$?\d[\d,]*)?|\d[\d,]*\s*(?:元|蚊)\s*(?:\/\s*(?:小時|半小時|hr)|起)?/i;

const PROMO_RE =
  /(?:消費|惠顧|餐飲|堂食|購物)?\s*滿\s*(?:\$|HK\$)?\s*\d[\d,]*[^。！？\n]{0,24}(?:免費|免泊|免|可享)[^。！？\n]{0,14}\d+\s*小時|免費泊車\s*\d+\s*小時|\d+\s*張[^。！？\n]{0,12}戲票[^。！？\n]{0,16}\d+\s*小時/i;

const NOISE_CLAUSE_RE =
  /cookie|privacy|登入|註冊|版權|all rights reserved|javascript|下載\s*app|搜尋設定|相關搜尋|充電位|車位總數|實時空位|完整收費表|心中有數|鄰近港鐵|核心政務|周邊商圈|辦理公務|購物車主|提供什麼服務|記錄中|門檻最低|最平嘅係|附近其他/i;

const BRAND_WATERMARK_RE =
  /\s*(?:[-·•|｜—–]\s*)?(?:InPark\s*AI|Parkbin\S*|Parkhaus\S*|香港泊車\S*|泊車好幫手\S*|搵位\S*|OpenRice\S*|MoneyHero\S*|Jetso\S*|Yahoo\S*|DuckDuckGo\S*).*$/gi;

const DIFFICULTY_REVIEW_RE =
  /難泊|好泊|易泊|地獄|車位窄|車道窄|通道窄|彎窄|窄彎|彎位窄|急彎|直角|斜路|斜坡|螺旋|氹氹轉|刮鈴|擦牆|刮底|梅花樁|柱位多|柱密|多柱|闊落|寬敞|車\s*lift|升降機|樓底矮|頂頭|扭幾手|多手軚|新手勿近|考牌/i;

const DIFFICULTY_NOISE_RE =
  /cookie|privacy|登入|註冊|版權|javascript|下載\s*app|搜尋設定|相關搜尋|十大|排行榜|黑名單總覽|點擊睇|影片|youtube|facebook|instagram/i;

/**
 * 從車主討論及泊車網摘要中，只精準抽取講述該車場「好唔好泊／闊窄／斜路／刮鈴」嘅精簡短評
 */
export function extractDifficultyReviews(rawText, parkName = '') {
  if (!rawText || typeof rawText !== 'string') return [];

  const coreName = String(parkName || '')
    .replace(/停車場|商場|多層/g, '')
    .trim();

  const clauses = rawText
    .replace(/\r/g, '\n')
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .split(/[。！？!?；;\n]|(?:\s+[·•｜|]\s+)/)
    .map((c) =>
      c
        .replace(/[*#_>`~]+/g, ' ')
        .replace(/([\u4e00-\u9fff])\s+([\u4e00-\u9fff])/g, '$1$2')
        .replace(/([\u4e00-\u9fff])\s+([\u4e00-\u9fff])/g, '$1$2')
        .replace(BRAND_WATERMARK_RE, '')
        .replace(/^\d+\s*[.、)\]]\s*/, '')
        .replace(/^(?:問|答|Q|A)\s*[：:]\s*/i, '')
        .replace(/\s*(?:\.\.\.+|…+)$/, '')
        .replace(/\s+/g, ' ')
        .trim()
    )
    .filter((c) => c.length >= 6 && c.length <= 74);

  const results = [];
  const seen = new Set();

  for (const c of clauses) {
    if (!DIFFICULTY_REVIEW_RE.test(c)) continue;
    if (DIFFICULTY_NOISE_RE.test(c)) continue;

    // 避免抽到講緊其他車場嘅排行榜句子：若句中出現「停車場」但唔包含本場核心名，跳過
    if (
      coreName.length >= 2 &&
      c.includes('停車場') &&
      !c.toLowerCase().includes(coreName.toLowerCase())
    ) {
      continue;
    }

    const key = c.slice(0, 18).toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);

    results.push(c);
    if (results.length >= 3) break;
  }

  return results;
}

function cleanAndTrimFeeClause(rawClause, parkName = '') {
  let s = String(rawClause || '').trim();
  if (!s) return '';

  // 消除搜尋引擎高亮詞彙造成嘅中文字中間多餘空白（如「時 租」->「時租」）並移除網站水印
  s = s
    .replace(/([\u4e00-\u9fff])\s+([\u4e00-\u9fff])/g, '$1$2')
    .replace(/([\u4e00-\u9fff])\s+([\u4e00-\u9fff])/g, '$1$2')
    .replace(/\$\s+(\d)/g, '$$$1')
    .replace(BRAND_WATERMARK_RE, '')
    .replace(/^\d+\s*[.、)\]]\s*/, '')
    .replace(/^(?:問|答|Q|A)\s*[：:]\s*/i, '')
    .replace(/^提供(?:私家車)?/, '')
    .trim();

  // 移除冗贅車場名稱前綴（卡片本身已有車場名）
  if (parkName) {
    const escapedFull = parkName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const shortName = parkName.replace(/停車場|商場/g, '').trim();
    const escapedShort = shortName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    s = s.replace(new RegExp(`^${escapedFull}[a-zA-Z\\s]*[：:—–\\-]?\\s*`, 'i'), '');
    if (shortName.length >= 3) {
      s = s.replace(
        new RegExp(`^${escapedShort}(?:停車場)?[a-zA-Z\\s]*[：:—–\\-]?\\s*`, 'i'),
        ''
      );
    }
  }

  s = s
    .replace(/^(?:本停車場|該停車場|停車場|私家車|車場)\s*(?:一般|標準)?/, (m) =>
      m.includes('私家車') ? '' : ''
    )
    .replace(/^為\s*/, '')
    .replace(/為\s*(\$\d+)/g, ' $1')
    .replace(/\s*\.\.\.+$/, '')
    .replace(/\s*…+$/, '')
    .replace(/^[,，:：·\-—–\s]+|[,，:：·\-—–\s]+$/g, '')
    .replace(/\s+/g, ' ')
    .trim();

  // 若句子仍然偏長（>56字），按逗號只保留同時間/收費/優惠直接相關嘅子句
  if (s.length > 56) {
    const subParts = s
      .split(/[，,]/)
      .map((p) => p.trim())
      .filter(
        (p) =>
          p &&
          !NOISE_CLAUSE_RE.test(p) &&
          (PRICE_RE.test(p) || PROMO_RE.test(p) || FEE_CONTEXT_RE.test(p))
      );
    if (subParts.length > 0) {
      s = subParts.join('，');
    }
  }

  // 最終長度上限保護（避免任何長篇大論漏網）
  if (s.length > 72) {
    return '';
  }

  return s;
}

export function extractDetectedTotalSpaces(rawText) {
  if (!rawText || typeof rawText !== 'string') return null;
  const normalized = rawText
    .replace(/([\u4e00-\u9fff])\s+([\u4e00-\u9fff])/g, '$1$2')
    .replace(/,/g, '');
  const m = normalized.match(
    /(?:車位總數|車位數目|私家車位數目|共提供|合共提供|設有約?|提供約?|共有)\s*[：:約逾]?\s*(\d{2,4})\s*個?(?:私家|時租|室內|多層)?車位/i
  );
  if (!m) return null;
  const n = Number(m[1]);
  return Number.isFinite(n) && n >= 15 && n <= 5000 ? n : null;
}

/**
 * 從搜尋引擎或車場官方網頁文本中，只精準抽取出簡短嘅「時租 / 日夜泊 / 月租 / 泊車優惠」收費項目
 */
export function extractParkingFeeHighlights(rawText, parkName = '') {
  if (!rawText || typeof rawText !== 'string') {
    return { snippets: [], suggestedHourly: '', suggestedPrivilege: '' };
  }

  // 1. 先處理跨行標題與價錢（如領展官網「時租泊車 (07:00-23:59)」下一行先寫「平日: $25」）
  const rawLines = rawText
    .replace(/\r/g, '\n')
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .split('\n')
    .map((l) =>
      l
        .replace(/[*#_>`~]+/g, ' ')
        .replace(/\|+/g, ' · ')
        .replace(/\s+/g, ' ')
        .trim()
    )
    .filter((l) => l.length >= 2);

  const preMergedLines = [];
  for (let i = 0; i < rawLines.length; i += 1) {
    const cur = rawLines[i];
    const next = rawLines[i + 1] || '';
    if (
      cur.length <= 42 &&
      /(?:時租|日泊|夜泊|\d{2}:\d{2}|星期|平日|假日|免費泊車)/.test(cur) &&
      !PRICE_RE.test(cur) &&
      (PRICE_RE.test(next) || PROMO_RE.test(next))
    ) {
      preMergedLines.push(`${cur}：${next}`);
      i += 1;
      continue;
    }
    preMergedLines.push(cur);
  }

  // 2. 將整段文字拆細成單句／短子句，徹底踢走無收費數字嘅介紹句
  const candidateClauses = [];
  for (const line of preMergedLines) {
    const pieces = line.split(/[。！？!?；;\n]|(?:\s+[·•｜|]\s+)/);
    for (const piece of pieces) {
      const trimmed = piece.trim();
      if (trimmed.length >= 4) {
        candidateClauses.push(trimmed);
      }
    }
  }

  const scored = [];
  const seenFingerprints = new Set();

  for (const rawClause of candidateClauses) {
    if (NOISE_CLAUSE_RE.test(rawClause)) continue;

    const hasPrice = PRICE_RE.test(rawClause);
    const hasPromo = PROMO_RE.test(rawClause);
    const hasFeeContext = FEE_CONTEXT_RE.test(rawClause);

    // 必須同時有（價錢 + 泊車收費語境）或（明確免費泊車優惠條件）
    if (!(hasPrice && hasFeeContext) && !hasPromo) continue;

    const cleaned = cleanAndTrimFeeClause(rawClause, parkName);
    if (!cleaned || cleaned.length < 4) continue;
    if (!PRICE_RE.test(cleaned) && !PROMO_RE.test(cleaned)) continue;

    // 去重：以句子內所有數字 + 核心收費類型做指紋，避免重複顯示兩句「時租 $26 起」
    const nums = (cleaned.match(/\d[\d,]*/g) || []).join('-');
    const kind = /月租/.test(cleaned)
      ? 'M'
      : /夜泊|日泊|全日/.test(cleaned)
        ? 'DN'
        : hasPromo
          ? 'P'
          : 'H';
    const fingerprint = `${kind}:${nums}`;
    if (nums && seenFingerprints.has(fingerprint)) continue;
    if (nums) seenFingerprints.add(fingerprint);

    let priority = 0;
    if (/時租|每小時|半小時|\/hr|\/小時/.test(cleaned)) priority += 10;
    if (/平日|星期|日間|夜間|\d{2}:\d{2}/.test(cleaned)) priority += 5;
    if (/日泊|夜泊|全日泊/.test(cleaned)) priority += 7;
    if (hasPromo) priority += 8;
    if (/月租/.test(cleaned)) priority += 2; // 月租排喺時租同優惠後面

    scored.push({
      line: cleaned,
      priority,
      kind,
      hasPromo
    });
  }

  scored.sort((a, b) => b.priority - a.priority);
  const topSnippets = scored.slice(0, 4).map((s) => s.line);

  const bestHourly = scored.find((s) => s.kind === 'H')?.line || '';
  const bestPromo = scored.find((s) => s.hasPromo)?.line || '';

  return {
    snippets: topSnippets,
    suggestedHourly: bestHourly,
    suggestedPrivilege: bestPromo
  };
}

async function tryServerlessFeeEndpoint(park) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 3500);
  try {
    const params = new URLSearchParams({
      name: park.name || '',
      district: park.district || '',
      website: park.extraDetails?.officialWebsite || ''
    });
    const res = await fetch(`./api/parking-fee?${params.toString()}`, {
      signal: controller.signal
    });
    if (!res.ok) return null;
    const contentType = res.headers.get('content-type') || '';
    if (!contentType.includes('application/json')) return null;
    const data = await res.json();
    if (data && Array.isArray(data.snippets) && data.snippets.length > 0) {
      return data;
    }
    return null;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

async function fetchJinaMarkdown(targetUrl, timeoutMs = 9000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(`https://r.jina.ai/${targetUrl}`, {
      method: 'GET',
      headers: {
        Accept: 'text/plain'
      },
      signal: controller.signal
    });
    if (!res.ok) return '';
    return await res.text();
  } catch {
    return '';
  } finally {
    clearTimeout(timer);
  }
}

/**
 * 按需即時檢索指定停車場嘅網上時租、日夜泊與優惠精簡項目
 */
export async function lookupLiveParkingFee(park, { forceRefresh = false } = {}) {
  if (!park?.parkId) {
    return { status: 'empty', snippets: [], sourceLabel: '' };
  }

  if (!forceRefresh) {
    const cached = getCachedLiveFeeResult(park.parkId);
    if (cached) return cached;
  }

  // 1. 優先嘗試同源 Vercel Serverless API (`/api/parking-fee`)
  const serverlessData = await tryServerlessFeeEndpoint(park);
  if (serverlessData) {
    const result = {
      status: 'ok',
      snippets: serverlessData.snippets || [],
      difficultyReviews: serverlessData.difficultyReviews || [],
      suggestedHourly: serverlessData.suggestedHourly || '',
      suggestedPrivilege: serverlessData.suggestedPrivilege || '',
      sourceLabel: serverlessData.sourceLabel || '即時收費提煉',
      fetchedAtText: new Date().toLocaleTimeString('zh-HK', {
        hour12: false,
        hour: '2-digit',
        minute: '2-digit'
      })
    };
    memoryLookupCache.set(park.parkId, result);
    saveToPersistedCache(park.parkId, result);
    return result;
  }

  // 2. 瀏覽器直連 CORS Jina Reader 同步檢索「泊車收費」與「車主難泊/闊窄實測短評」
  const feeQuery = `${park.name} 時租 泊車優惠`;
  const diffQuery = `${park.name} 難泊 窄 斜路 刮鈴 好泊`;
  const yahooFeeTarget = `https://hk.search.yahoo.com/search?p=${encodeURIComponent(feeQuery)}`;
  const yahooDiffTarget = `https://hk.search.yahoo.com/search?p=${encodeURIComponent(diffQuery)}`;

  const [feeSearchText, diffSearchText, officialSiteText] = await Promise.all([
    fetchJinaMarkdown(yahooFeeTarget, 9500),
    fetchJinaMarkdown(yahooDiffTarget, 8500),
    park.extraDetails?.officialWebsite
      ? fetchJinaMarkdown(park.extraDetails.officialWebsite, 8500)
      : Promise.resolve('')
  ]);

  const combinedFeeText = [officialSiteText, feeSearchText].filter(Boolean).join('\n');
  const extracted = extractParkingFeeHighlights(combinedFeeText, park.name);
  const detectedTotalSpaces = extractDetectedTotalSpaces(combinedFeeText);
  const difficultyReviews = extractDifficultyReviews(
    `${diffSearchText}\n${feeSearchText}`,
    park.name
  );

  const result = {
    status:
      extracted.snippets.length > 0 || difficultyReviews.length > 0
        ? 'ok'
        : 'official_only',
    snippets: extracted.snippets,
    difficultyReviews,
    detectedTotalSpaces,
    suggestedHourly: extracted.suggestedHourly,
    suggestedPrivilege: extracted.suggestedPrivilege,
    sourceLabel:
      extracted.snippets.length > 0
        ? '即時泊車收費提煉'
        : '已載入車場詳細檔案',
    fetchedAtText: new Date().toLocaleTimeString('zh-HK', {
      hour12: false,
      hour: '2-digit',
      minute: '2-digit'
    })
  };

  memoryLookupCache.set(park.parkId, result);
  if (result.snippets.length > 0 || difficultyReviews.length > 0) {
    saveToPersistedCache(park.parkId, result);
  }
  return result;
}
