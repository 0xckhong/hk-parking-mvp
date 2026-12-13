/**
 * Vercel Serverless Function: /api/parking-fee
 * 後端按需抓取指定香港停車場嘅最新網上時租、日夜泊及免費泊車優惠短句（過濾所有長篇介紹與無關字眼）
 */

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

function cleanAndTrimFeeClause(rawClause, parkName = '') {
  let s = String(rawClause || '')
    .trim()
    .replace(/([\u4e00-\u9fff])\s+([\u4e00-\u9fff])/g, '$1$2')
    .replace(/([\u4e00-\u9fff])\s+([\u4e00-\u9fff])/g, '$1$2')
    .replace(/\$\s+(\d)/g, '$$$1')
    .replace(BRAND_WATERMARK_RE, '')
    .replace(/^\d+\s*[.、)\]]\s*/, '')
    .replace(/^(?:問|答|Q|A)\s*[：:]\s*/i, '')
    .replace(/^提供(?:私家車)?/, '')
    .trim();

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
    .replace(/^(?:本停車場|該停車場|停車場|私家車|車場)\s*(?:一般|標準)?/, '')
    .replace(/^為\s*/, '')
    .replace(/為\s*(\$\d+)/g, ' $1')
    .replace(/\s*(?:\.\.\.+|…+)$/, '')
    .replace(/^[,，:：·\-—–\s]+|[,，:：·\-—–\s]+$/g, '')
    .replace(/\s+/g, ' ')
    .trim();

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
    if (subParts.length > 0) s = subParts.join('，');
  }

  return s.length <= 72 ? s : '';
}

function extractHighlightsServer(rawText, parkName = '') {
  const rawLines = String(rawText || '')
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

  const preMerged = [];
  for (let i = 0; i < rawLines.length; i += 1) {
    const cur = rawLines[i];
    const next = rawLines[i + 1] || '';
    if (
      cur.length <= 42 &&
      /(?:時租|日泊|夜泊|\d{2}:\d{2}|星期|平日|假日|免費泊車)/.test(cur) &&
      !PRICE_RE.test(cur) &&
      (PRICE_RE.test(next) || PROMO_RE.test(next))
    ) {
      preMerged.push(`${cur}：${next}`);
      i += 1;
      continue;
    }
    preMerged.push(cur);
  }

  const clauses = [];
  for (const line of preMerged) {
    for (const p of line.split(/[。！？!?；;\n]|(?:\s+[·•｜|]\s+)/)) {
      if (p.trim().length >= 4) clauses.push(p.trim());
    }
  }

  const scored = [];
  const seen = new Set();

  for (const rawClause of clauses) {
    if (NOISE_CLAUSE_RE.test(rawClause)) continue;
    const hasPrice = PRICE_RE.test(rawClause);
    const hasPromo = PROMO_RE.test(rawClause);
    const hasFeeContext = FEE_CONTEXT_RE.test(rawClause);
    if (!(hasPrice && hasFeeContext) && !hasPromo) continue;

    const cleaned = cleanAndTrimFeeClause(rawClause, parkName);
    if (!cleaned || cleaned.length < 4) continue;
    if (!PRICE_RE.test(cleaned) && !PROMO_RE.test(cleaned)) continue;

    const nums = (cleaned.match(/\d[\d,]*/g) || []).join('-');
    const kind = /月租/.test(cleaned)
      ? 'M'
      : /夜泊|日泊|全日/.test(cleaned)
        ? 'DN'
        : hasPromo
          ? 'P'
          : 'H';
    const fp = `${kind}:${nums}`;
    if (nums && seen.has(fp)) continue;
    if (nums) seen.add(fp);

    let priority = 0;
    if (/時租|每小時|半小時|\/hr|\/小時/.test(cleaned)) priority += 10;
    if (/平日|星期|日間|夜間|\d{2}:\d{2}/.test(cleaned)) priority += 5;
    if (/日泊|夜泊|全日泊/.test(cleaned)) priority += 7;
    if (hasPromo) priority += 8;
    if (/月租/.test(cleaned)) priority += 2;

    scored.push({ line: cleaned, priority, kind, hasPromo });
  }

  scored.sort((a, b) => b.priority - a.priority);
  return {
    snippets: scored.slice(0, 4).map((s) => s.line),
    suggestedHourly: scored.find((s) => s.kind === 'H')?.line || '',
    suggestedPrivilege: scored.find((s) => s.hasPromo)?.line || ''
  };
}

export default async function handler(req, res) {
  const name = String(req.query?.name || '').trim();
  const district = String(req.query?.district || '').trim();
  const website = String(req.query?.website || '').trim();

  if (!name) {
    return res.status(400).json({ error: 'Missing carpark name' });
  }

  res.setHeader('Cache-Control', 's-maxage=43200, stale-while-revalidate=86400');

  try {
    const feeQuery = `${name} ${district} 時租 泊車優惠`;
    const diffQuery = `${name} 難泊 窄 斜路 刮鈴 好泊`;
    const yahooFeeUrl = `https://r.jina.ai/https://hk.search.yahoo.com/search?p=${encodeURIComponent(feeQuery)}`;
    const yahooDiffUrl = `https://r.jina.ai/https://hk.search.yahoo.com/search?p=${encodeURIComponent(diffQuery)}`;

    const [feeText, diffText, siteText] = await Promise.all([
      fetch(yahooFeeUrl, { headers: { Accept: 'text/plain' } }).then((r) => (r.ok ? r.text() : '')),
      fetch(yahooDiffUrl, { headers: { Accept: 'text/plain' } }).then((r) => (r.ok ? r.text() : '')).catch(() => ''),
      website && /^https?:\/\//i.test(website)
        ? fetch(`https://r.jina.ai/${website}`, { headers: { Accept: 'text/plain' } })
            .then((r) => (r.ok ? r.text() : ''))
            .catch(() => '')
        : Promise.resolve('')
    ]);

    const extracted = extractHighlightsServer(`${siteText}\n${feeText}`, name);
    const diffRe =
      /難泊|好泊|易泊|地獄|車位窄|車道窄|彎窄|急彎|斜路|螺旋|刮鈴|擦牆|梅花樁|柱位多|闊落|寬敞|車\s*lift|樓底矮|扭幾手/i;
    const coreName = name.replace(/停車場|商場/g, '').trim();
    const difficultyReviews = `${diffText}\n${feeText}`
      .split(/[。！？!?；;\n]/)
      .map((c) => cleanAndTrimFeeClause(c, name))
      .filter(
        (c) =>
          c.length >= 6 &&
          diffRe.test(c) &&
          (!c.includes('停車場') || !coreName || c.includes(coreName))
      )
      .slice(0, 3);

    return res.status(200).json({
      snippets: extracted.snippets,
      difficultyReviews,
      suggestedHourly: extracted.suggestedHourly,
      suggestedPrivilege: extracted.suggestedPrivilege,
      sourceLabel: '即時泊車收費提煉'
    });
  } catch (err) {
    return res.status(200).json({
      snippets: [],
      sourceLabel: '暫無額外網上摘要'
    });
  }
}
