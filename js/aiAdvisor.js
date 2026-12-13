/**
 * Phase 3 預留模組：香港區可用 AI 綜合泊車難度與策略分析前端接口 (js/aiAdvisor.js)
 *
 * - 部署於 Vercel 後會自動呼叫後端 `/api/analyze`（安全串接 Google Cloud Vertex AI `asia-east2` 香港區或 OpenRouter / DeepSeek）。
 * - 本地靜態預覽或未設定後端金鑰時，自動無縫使用內置香港泊車規則引擎生成即時廣東話策略建議。
 */

export function generateLocalStrategySummary({ destination, arrivalLabel, rankedCarparks = [] }) {
  if (!rankedCarparks.length) {
    return {
      providerLabel: '智能策略引擎',
      difficultyBadge: '範圍內無車場',
      difficultyTone: 'yellow',
      summary: `「${destination}」目前篩選範圍內未找到車場，建議點選上方「2公里」或「3.5公里」擴大搜尋範圍。`
    };
  }

  const openList = rankedCarparks.filter((p) => p.effectiveVacancyScore >= 0);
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
    difficultyBadge = '極難（全滿/暫停）';
    difficultyTone = 'red';
  } else if (plentyList.length === 0 && tightList.length > 0) {
    difficultyBadge = '車位緊張';
    difficultyTone = 'yellow';
  }

  const primary = rankedCarparks[0];
  const backup = rankedCarparks.find(
    (p, idx) =>
      idx > 0 &&
      (Number(p.vacancyEval?.rawVacancy) > 10 || p.effectiveVacancyScore > 0)
  );

  const walkPart = `實測步程約 ${primary.walkMinutes} 分鐘`;
  const diffPart = primary.difficultyEval?.badgeText
    ? `、泊位屬「${primary.difficultyEval.badgeText.replace(/^[^\s]+\s*/, '')}」`
    : '';
  const feePart = primary.hourlyRateText
    ? `（${primary.hourlyRateText.split('｜')[0]}）`
    : '';
  const promoPart = primary.privilegeText
    ? `；留意優惠：${primary.privilegeText.split('；')[0]}`
    : '';
  const backupPart = backup
    ? `。萬一臨場滿座，可即轉後備「${backup.name}」（${
        backup.vacancyEval?.rawVacancy > 0
          ? `現有 ${backup.vacancyEval.rawVacancy} 位，`
          : ''
      }步程約 ${backup.walkMinutes} 分鐘）。`
    : '。';

  return {
    providerLabel: '本地策略引擎（已預留 /api/analyze AI 接口）',
    difficultyBadge,
    difficultyTone,
    summary: `【${arrivalLabel}】前往「${destination}」：首選直入「${primary.name}」，${walkPart}${diffPart}${feePart}${promoPart}${backupPart}`
  };
}

export async function requestParkingStrategyAnalysis({
  destination,
  arrivalLabel,
  rankedCarparks = [],
  question = ''
}) {
  const localResult = generateLocalStrategySummary({
    destination,
    arrivalLabel,
    rankedCarparks
  });

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 6000);

  try {
    const payload = {
      destination,
      arrivalLabel,
      question,
      carparks: rankedCarparks.slice(0, 5).map((p) => ({
        name: p.name,
        statusLabel: p.vacancyEval?.label,
        rawVacancy: p.vacancyEval?.rawVacancy,
        vacancyScore: p.effectiveVacancyScore,
        walkMinutes: p.walkMinutes,
        walkMeters: Math.round((p.walkDistKm || p.distKm || 0) * 1000),
        hourlyRateText: p.hourlyRateText,
        privilegeText: p.privilegeText
      }))
    };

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
