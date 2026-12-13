/**
 * Vercel Serverless Function: /api/analyze (Phase 3 預留香港區可用 AI 泊車難度與策略分析接口)
 *
 * 技術避坑說明：
 * - 香港地區無法直連 Google AI Studio (ai.google.dev / generativelanguage.googleapis.com) 前端 API。
 * - 此後端接口完全隔離 API Key，並原生預留支援香港可用之三大通道：
 *   1. OpenRouter API (`OPENROUTER_API_KEY`) —— 免地區限制，可調用 DeepSeek / Gemini / Claude 等模型
 *   2. DeepSeek 官方 API (`DEEPSEEK_API_KEY`) —— 香港直連極速且超低成本
 *   3. Google Cloud Vertex AI 香港區 (`VERTEX_PROJECT_ID` + `VERTEX_ACCESS_TOKEN`, 鎖定 `asia-east2` 香港節點)
 * - 若尚未設定任何 AI 環境變數，自動回傳結構化本地規則策略建議（優雅降級，絕不報錯）。
 */

function buildDeterministicFallback({ destination, arrivalLabel, carparks = [] }) {
  const openParks = carparks.filter((p) => (p.vacancyScore ?? 0) >= 0);
  const abundant = openParks.filter((p) => (p.rawVacancy ?? 0) > 15);
  const top = carparks[0];

  let difficulty = '中等';
  if (abundant.length >= 2) difficulty = '容易（車位充裕）';
  else if (openParks.length === 0) difficulty = '極高（附近多數滿座或暫停）';
  else if (abundant.length === 0) difficulty = '偏高（吉位緊張）';

  const summary = top
    ? `前往「${destination || '目的地'}」（${arrivalLabel || '即時'}）整體泊車難度屬【${difficulty}】。首選建議直航「${top.name}」（步程約 ${top.walkMinutes || '?'} 分鐘${top.hourlyRateText ? `，${top.hourlyRateText}` : ''}）${carparks[1] ? `，並以「${carparks[1].name}」作為滿座即轉後備方案。` : '。'}`
    : `「${destination || '目的地'}」附近暫無可用車場數據，建議擴大搜尋範圍至 2 公里。`;

  return {
    provider: 'rule-engine-fallback',
    difficulty,
    summary
  };
}

export default async function handler(req, res) {
  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Method Not Allowed. Use POST.' });
  }

  const body = typeof req.body === 'string' ? JSON.parse(req.body || '{}') : req.body || {};
  const { destination = '', arrivalLabel = '而家即時', carparks = [], question = '' } = body;

  const compactContext = carparks.slice(0, 7).map((p) => ({
    name: p.name,
    type: p.type || '停車場',
    status: p.statusLabel,
    vacancy: p.totalSpaces ? `${p.rawVacancy}/${p.totalSpaces}` : p.rawVacancy,
    heightLimit: p.heightLimit || '未標示',
    difficulty: p.difficulty || '標準',
    walkMins: p.walkMinutes,
    walkMeters: p.walkMeters,
    hourly: p.hourlyRateText || '未標示',
    promo: p.privilegeText || '未標示',
    prediction: p.predictionText || '收集中'
  }));

  const systemPrompt =
    '你係香港資深駕駛及泊車策略顧問。請用精簡地道廣東話（3點列點、120字內，免Emoji），根據提供嘅即時空位、新式路邊咪錶雷達空位、實際步程、限高難泊度、時租優惠及滿座風險，直接回答問題並俾出「首選方案＋後備方案＋慳錢/避伏貼士」。';
  const userPrompt = JSON.stringify({
    destination,
    arrivalLabel,
    question: question || '請分析現時最佳泊車策略同難度',
    nearbyCarparks: compactContext
  });

  try {
    // 通道 1：OpenRouter 或 DeepSeek (OpenAI 相容格式，香港直連可用)
    const openRouterKey = process.env.OPENROUTER_API_KEY;
    const deepSeekKey = process.env.DEEPSEEK_API_KEY;

    if (openRouterKey || deepSeekKey) {
      const endpoint = openRouterKey
        ? 'https://openrouter.ai/api/v1/chat/completions'
        : 'https://api.deepseek.com/chat/completions';
      const apiKey = openRouterKey || deepSeekKey;
      const model = openRouterKey
        ? process.env.OPENROUTER_MODEL || 'deepseek/deepseek-chat'
        : process.env.DEEPSEEK_MODEL || 'deepseek-chat';

      const llmRes = await fetch(endpoint, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${apiKey}`,
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({
          model,
          messages: [
            { role: 'system', content: systemPrompt },
            { role: 'user', content: userPrompt }
          ],
          max_tokens: 260,
          temperature: 0.3
        })
      });

      if (llmRes.ok) {
        const data = await llmRes.json();
        const text = data?.choices?.[0]?.message?.content?.trim();
        if (text) {
          return res.status(200).json({
            provider: openRouterKey ? 'openrouter' : 'deepseek',
            summary: text
          });
        }
      }
    }

    // 通道 2：Google Cloud Vertex AI (asia-east2 香港區節點)
    const vertexProject = process.env.VERTEX_PROJECT_ID;
    const vertexToken = process.env.VERTEX_ACCESS_TOKEN;
    const vertexLocation = process.env.VERTEX_LOCATION || 'asia-east2';
    const vertexModel = process.env.VERTEX_MODEL || 'gemini-2.5-flash';

    if (vertexProject && vertexToken) {
      const vertexUrl = `https://${vertexLocation}-aiplatform.googleapis.com/v1/projects/${vertexProject}/locations/${vertexLocation}/publishers/google/models/${vertexModel}:generateContent`;
      const vRes = await fetch(vertexUrl, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${vertexToken}`,
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({
          systemInstruction: { parts: [{ text: systemPrompt }] },
          contents: [{ role: 'user', parts: [{ text: userPrompt }] }],
          generationConfig: { maxOutputTokens: 260, temperature: 0.3 }
        })
      });

      if (vRes.ok) {
        const vData = await vRes.json();
        const text = vData?.candidates?.[0]?.content?.parts?.[0]?.text?.trim();
        if (text) {
          return res.status(200).json({
            provider: `vertex-ai-${vertexLocation}`,
            summary: text
          });
        }
      }
    }

    // 通道 3：未設定 AI 金鑰時自動回傳本地智能規則分析
    return res.status(200).json(
      buildDeterministicFallback({ destination, arrivalLabel, carparks })
    );
  } catch (err) {
    return res.status(200).json(
      buildDeterministicFallback({ destination, arrivalLabel, carparks })
    );
  }
}
