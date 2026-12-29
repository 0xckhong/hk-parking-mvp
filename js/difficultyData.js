/**
 * 香港停車場「難泊指數 & 地獄場避伏」資料庫與物理推算引擎 (js/difficultyData.js)
 *
 * 四層評估優先級：
 * 1. 車主自用本機標記（localStorage: easy / normal / hard / hell）
 * 2. 香港車主社群（連登 LIHKG / Parkbin 泊邊好 / 車主群組）公認地獄場、考牌場及闊落好泊場名單
 * 3. 政府 API 物理規格自動推算（限高 <=1.85m / 1.9m、露天平面場 off-street、單幢迷你場 <=35 位、升降機位 car-lift）
 * 4. 卡片按需即場抓取網上車主闊窄/刮鈴實測短評（配合 liveFeeLookup.js）
 */

export const DIFFICULTY_LEVEL_META = {
  easy: {
    level: 'easy',
    badgeText: '闊落好泊',
    dotColor: 'bg-emerald-400',
    scoreDelta: 4,
    chipClass: 'bg-emerald-950/60 border-emerald-500/40 text-emerald-300'
  },
  normal: {
    level: 'normal',
    badgeText: '標準車位',
    dotColor: 'bg-slate-400',
    scoreDelta: 0,
    chipClass: 'bg-slate-900/90 border-slate-700/80 text-slate-300'
  },
  caution: {
    level: 'caution',
    badgeText: '留意闊窄',
    dotColor: 'bg-amber-400',
    scoreDelta: -3,
    chipClass: 'bg-amber-950/50 border-amber-500/40 text-amber-200'
  },
  hard: {
    level: 'hard',
    badgeText: '偏窄考牌',
    dotColor: 'bg-orange-400',
    scoreDelta: -10,
    chipClass: 'bg-orange-950/60 border-orange-500/50 text-orange-300 font-semibold'
  },
  hell: {
    level: 'hell',
    badgeText: '地獄級難泊',
    dotColor: 'bg-rose-500',
    scoreDelta: -28,
    chipClass: 'bg-rose-950/80 border-rose-500/70 text-rose-300 font-bold'
  }
};

/**
 * 香港車主公認「地獄場 / 考牌窄場 / 新手友善闊場」精選清單
 */
export const CURATED_CARPARK_DIFFICULTY = [
  // === 💀 地獄級（5星難泊・大車/新手高危） ===
  {
    keywords: ['伊利停車場', '伊利大廈'],
    level: 'hell',
    note: '公認九龍地獄王：90度直角極窄入口、燈光暗、梅花樁柱極密，出入需扭多手軚'
  },
  {
    keywords: ['均益大廈'],
    level: 'hell',
    note: '港島著名地獄場：入門口即轉180度急窄彎，柱位奇特極窄，極易擦牆刮鈴'
  },
  {
    keywords: ['擺花街', '中環擺花街'],
    level: 'hell',
    note: '極斜窄坡落斜零緩衝90度轉彎入閘，雙向車道僅夠單車過，長闊車高危'
  },
  {
    keywords: ['美居中心'],
    level: 'hell',
    note: '80年代細車規格：車道極窄兼梅花樁柱多，SUV/七人車轉彎及開門極困難'
  },
  {
    keywords: ['秀茂坪商場', '秀茂坪邨'],
    level: 'hell',
    note: '上落斜道極窄且連環急彎，落斜壓迫感強，大車步步驚心'
  },
  {
    keywords: ['禮頓中心'],
    level: 'hell',
    note: '經典極窄螺旋斜路，彎位貼牆零容錯，闊身車極易刮花呔鈴'
  },
  {
    keywords: ['新翠商場', '新翠花園'],
    level: 'hell',
    note: '限高僅 1.7m 極矮兼舊式窄通道，SUV／七人車切勿駛入'
  },
  {
    keywords: ['總統商業大廈', '信和中心'],
    level: 'hell',
    note: '舊式商廈極窄通道／車升降機規格，大型車輛極難扭位'
  },

  // === ⚠️ 偏窄考牌級（4星難泊・需收鏡慢駛） ===
  {
    keywords: ['皇室堡'],
    level: 'hard',
    note: '出入口斜路頗急，場內樓底較矮(1.9m)，SUV開尾箱小心頂天花喉管'
  },
  {
    keywords: ['合和中心'],
    level: 'hard',
    note: '著名長螺旋「氹氹轉」斜路直上多層，考驗彎心控制與定油'
  },
  {
    keywords: ['伊利沙伯大廈', '愛群商業中心'],
    level: 'hard',
    note: '轉彎位偏窄，牆身與柱角多刮痕，過彎切忌太貼內側以防刮鈴'
  },
  {
    keywords: ['得寶花園'],
    level: 'hard',
    note: '場內光線偏暗，出口前微斜急左轉位靠右易刮底、靠左易擦牆'
  },
  {
    keywords: ['大埔超級城'],
    level: 'hard',
    note: '多層螺旋彎心偏窄，假日需連上多層並留意對頭車會車'
  },
  {
    keywords: ['粉嶺中心'],
    level: 'hard',
    note: '舊式轉彎位偏窄，彎角石壆容易刮鈴，建議慢駛多攞位'
  },
  {
    keywords: ['富嘉花園'],
    level: 'hard',
    note: '每層轉彎均為45度狹窄急彎，長身車或需褪後多扭一手軚'
  },
  {
    keywords: ['始創中心'],
    level: 'hard',
    note: '限高1.9m舊式地庫場，上落斜彎道偏窄，七人車及闊車宜慢駛'
  },
  {
    keywords: ['西九龍中心'],
    level: 'hard',
    note: '舊式商場多層通道與彎位較緊湊，且假日欽州街入口常大排長龍倒塞，大車入位需多扭幾手軚'
  },
  {
    keywords: ['新鴻基中心'],
    level: 'hard',
    note: '港灣道地庫入口限高僅 1.8m，高身七人車／SUV 切勿勉強駛入'
  },
  {
    keywords: ['沙田好運中心', '好運中心'],
    excludeKeywords: ['新城市', '沙田中心'],
    level: 'hard',
    note: '橫壆街入口限高僅 1.8m，屬舊式窄位旋轉車道，高身七人車／SUV 建議改泊新城市廣場或沙田中心'
  },
  {
    keywords: ['家樂坊', 'Gala Place'],
    level: 'hard',
    note: '旺角舊式大廈停車場限高僅 1.8m 且柱多窄位，大車建議改泊朗豪坊或 MOKO 新世紀廣場'
  },
  {
    keywords: ['利園一期', '利園二期'],
    level: 'caution',
    note: '限高1.9m，蘭芳道／恩平道出入口多行人及車流，高身車留意樓底'
  },
  {
    keywords: ['希慎廣場'],
    level: 'caution',
    note: '啓超道鬧市出入口多行人過路，場內車位較少，出入需耐心等候'
  },
  {
    keywords: ['海運大廈', '海港城海運'],
    level: 'caution',
    note: '室內段限高1.9m柱位較密（末端露天段則開揚好泊），高身七人車留意限高'
  },
  {
    keywords: ['新城市廣場'],
    level: 'caution',
    note: '限高1.9m，假日車流極多，部分期數螺旋斜道較急需留神'
  },
  {
    keywords: ['置富第一城', '第一城樂薈', '沙田第一城'],
    level: 'caution',
    note: '限高 1.9m，週末午晚飯時段銀城街入口車流多，主座滿車時可轉入銀城街 2 號樂薈場'
  },
  {
    keywords: ['黃金海岸商場', 'Gold Coast Piazza'],
    excludeKeywords: ['酒店', 'Hotel'],
    level: 'caution',
    note: '商場停車場限高僅 1.8m 且假日極易滿車，高身車輛建議改泊對面黃金海岸酒店場'
  },
  {
    keywords: ['海怡西商場', '海怡廣場'],
    excludeKeywords: ['新海怡'],
    level: 'caution',
    note: '場內限高約 1.85m 且柱位偏多，轉彎需留意車尾位置'
  },
  {
    keywords: ['奧海城三期', '奧海城3期'],
    excludeKeywords: ['一期', '1期', '二期', '2期'],
    level: 'caution',
    note: '帝峯·皇殿基座限高 2.4m 樓底高，惟時租位僅約 50 個且場內單雙程動線緊湊，需留神指示牌防行錯線'
  },

  // === 🟢 闊落好泊級（1–2星易泊・新手/大車友善） ===
  {
    keywords: ['圓方', 'ELEMENTS'],
    level: 'easy',
    note: '新式大型商場規格：雙線車道極闊落、車位寬敞明亮，新手及大車首選'
  },
  {
    keywords: ['AIRSIDE'],
    level: 'easy',
    note: '全新旗艦商場車場，限高2.1m，車道與車位極之闊落好泊'
  },
  {
    keywords: ['MegaBox', '企業廣場五期'],
    level: 'easy',
    note: '車位與車道寬敞好泊（上高層需行螺旋斜道但闊度充足）'
  },
  {
    keywords: ['又一城'],
    level: 'easy',
    note: '三層地庫動線清晰工整、車位闊度充足，相當易泊'
  },
  {
    keywords: ['長沙灣政府合署'],
    level: 'easy',
    note: '無限高平面／開揚政府場，無窄斜路壓迫感，新手大車均易泊'
  },
  {
    keywords: ['Stage IGC', '環球匯'],
    level: 'easy',
    note: '2026年全新落成西九高鐵站上蓋商場車場，限高 2.4m 極寬敞，全場 543 位 100% 配備 EV 充電樁；時租入口設於匯民道 C 閘'
  },
  {
    keywords: ['西九龍站', '戲曲中心', '藝術公園'],
    level: 'easy',
    note: '西九新落成大型基建車場，車道極闊、指示清晰、車位寬敞'
  },
  {
    keywords: ['圍方', 'PopCorn', 'YOHO MALL', 'YOHO MIX', '元點', '形點', '如心廣場', '利園三期', 'THE SOUTHSIDE', '長江集團中心', '太古坊', '港島東中心', '中環廣場', '數碼港', 'GO PARK', '天璽·天', '天壐·天', '海天晉滙', 'PopWalk', '天晉滙', 'life@KCC', '錦薈坊', '麗城薈', '屯門時代廣場', '港灣豪庭', '海逸坊', '曼坊', '逸瓏坊', '嘉亨灣'],
    level: 'easy',
    note: '現代大型商廈／商場車場規劃，樓底及車道闊度充裕，大車泊位友善'
  },
  {
    keywords: ['機場一號停車場', '機場四號停車場', '機場三號停車場'],
    excludeKeywords: ['的士', '輕型貨車'],
    level: 'easy',
    note: '大型機場多層車場，車道及泊位清晰寬敞；留意限高 2.0m'
  },
  {
    keywords: ['11 SKIES', '航天城'],
    level: 'easy',
    note: '全新大型商業車場，限高 2.4m 極充裕、車道寬敞，高身七人車及長泊友善'
  },
  {
    keywords: ['朗豪坊'],
    level: 'normal',
    note: '限高2.3m樓底充裕、場內標準；惟上海街入口繁忙多車需留意行人'
  },
  {
    keywords: ['奧海城一期', '奧海城1期'],
    excludeKeywords: ['二期', '2期', '三期', '3期'],
    level: 'easy',
    note: '海帆道入閘動線簡單直接，限高 2.2m 充裕且設 330 個時租位及大量充電位，三期之中最易泊'
  },
  {
    keywords: ['奧海城二期', '奧海城2期'],
    excludeKeywords: ['一期', '1期', '三期', '3期'],
    level: 'normal',
    note: '海庭道主場館入口，限高 2.1m 標準車位；惟假日車多且部分區域柱位較密，入位或需多扭一手'
  }
];

/**
 * 綜合評估單一停車場嘅難泊等級、標籤與伏位提示
 */
export function evaluateCarparkDifficulty(park, customDiffMap = {}) {
  if (!park) {
    return {
      ...DIFFICULTY_LEVEL_META.normal,
      note: '',
      source: 'default'
    };
  }

  // 1. 優先採用用戶本機自用實測評級
  const userSaved = customDiffMap?.[park.parkId];
  if (userSaved && DIFFICULTY_LEVEL_META[userSaved.level]) {
    const meta = DIFFICULTY_LEVEL_META[userSaved.level];
    return {
      ...meta,
      badgeText: `自評 · ${meta.badgeText}`,
      note: userSaved.note || '',
      source: 'user'
    };
  }

  // 2. 配對香港車主社群公認名單
  const parkNameLower = String(park.name || '').toLowerCase();
  if (park.isValetOnly) {
    return {
      ...DIFFICULTY_LEVEL_META.easy,
      scoreDelta: 2,
      badgeText: '正門代客泊車',
      shortLabel: '代客泊車',
      note: '駛至酒店正門迴旋處交由禮賓部代泊（不設自助泊位，免落窄斜路，大車／七人車友善）',
      source: 'valet'
    };
  }

  const targetName = `${park.name || ''} ${(park.aliases || []).join(' ')}`.toLowerCase();
  for (const item of CURATED_CARPARK_DIFFICULTY) {
    if (
      Array.isArray(item.excludeKeywords) &&
      item.excludeKeywords.some((ek) => parkNameLower.includes(ek.toLowerCase()))
    ) {
      continue;
    }
    if (item.keywords.some((kw) => targetName.includes(kw.toLowerCase()))) {
      const meta = DIFFICULTY_LEVEL_META[item.level] || DIFFICULTY_LEVEL_META.normal;
      return {
        ...meta,
        note: item.note,
        source: 'curated'
      };
    }
  }

  // 3. 根據政府 API 物理規格自動推算（限高、露天平面、車升降機、車場規模）
  const h = park.heightLimit;
  const totalSpaces = park.extraDetails?.totalSpaces || null;
  const hasCarLift = Boolean(park.extraDetails?.hasCarLift);
  const isOpenAirSurface =
    Boolean(park.isOpenAirHeight) ||
    park.extraDetails?.carparkType === 'surface' ||
    park.extraDetails?.carparkType === 'open-air';

  if (hasCarLift) {
    return {
      ...DIFFICULTY_LEVEL_META.hard,
      badgeText: '需入車Lift',
      note: '政府資料顯示設有汽車升降機（Car Lift），闊車／長車需特別留意尺寸限制',
      source: 'physical'
    };
  }

  if (h && h > 0 && h <= 1.85) {
    return {
      ...DIFFICULTY_LEVEL_META.hard,
      badgeText: `極矮 ${h}m 窄場`,
      note: `限高僅 ${h}m，多屬早期舊式地庫規格，柱密彎窄，高身七人車／SUV 切勿勉強駛入`,
      source: 'physical'
    };
  }

  if (h && h > 1.85 && h <= 1.95) {
    return {
      ...DIFFICULTY_LEVEL_META.caution,
      badgeText: '樓底偏矮留意彎位',
      note: `限高 ${h}m，建議留意斜道轉彎闊度及開尾門高度`,
      source: 'physical'
    };
  }

  if (park.isStreetMeter) {
    return {
      ...DIFFICULTY_LEVEL_META.easy,
      scoreDelta: 3,
      badgeText: '路邊直泊',
      note: '',
      source: 'meter'
    };
  }

  if (isOpenAirSurface) {
    return {
      ...DIFFICULTY_LEVEL_META.easy,
      badgeText: '露天/開揚易泊',
      note: '',
      source: 'physical'
    };
  }

  if (totalSpaces && totalSpaces > 0 && totalSpaces <= 35) {
    return {
      ...DIFFICULTY_LEVEL_META.caution,
      badgeText: '單幢細場留意闊窄',
      note: `全場僅約 ${totalSpaces} 個私家車位，單幢車場通道或轉彎位通常較緊湊`,
      source: 'physical'
    };
  }

  if (h && h >= 2.25 && (!totalSpaces || totalSpaces >= 100)) {
    return {
      ...DIFFICULTY_LEVEL_META.easy,
      badgeText: '高樓底大場好泊',
      note: '',
      source: 'physical'
    };
  }

  return {
    ...DIFFICULTY_LEVEL_META.normal,
    note: '',
    source: 'default'
  };
}
