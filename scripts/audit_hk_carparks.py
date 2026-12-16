#!/usr/bin/env python3
"""
香港全港停車場覆蓋率「自我審查 (Self-Audit)」與漏網掃描工具 (scripts/audit_hk_carparks.py)

用途：
1. 交叉比對 4 大獨立權威／開放數據源與本 App 現有車場庫：
   - 數據源 A：資料一線通即時空位車場庫 (`api.data.gov.hk/v1/carpark-info-vacancy?data=info`)
   - 數據源 B：運輸署香港出行易全港車場基本資料 (`resource.data.one.gov.hk/td/carpark/basic_info_all.json`)
   - 數據源 C：OpenStreetMap Overpass 全港 18 區命名非私人停車場普查 (`amenity=parking` + `name` + `access!=private`)
   - 數據源 D：香港車主 8 大類別・全港高頻必備地標審查矩陣 (跨境口岸、新商場、公私營醫院、文博體育館、多期商場、郊遊泳灘等)
2. 自動輸出：
   - 運輸署 `basic_info_all.json` 有收錄但 `carpark-info-vacancy` 缺失嘅官方車場清單
   - 全港必備高頻地標審查矩陣嘅 PASS / MISS 報告
   - OpenStreetMap 全港各區高價值（含容量/多層/地庫/商場/醫院）但本機未內置嘅候選車場

執行方式：
  python3 scripts/audit_hk_carparks.py
"""

from __future__ import annotations

import json
import math
import re
import sys
import urllib.parse
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent

DATA_GOV_INFO_URL = (
    "https://api.data.gov.hk/v1/carpark-info-vacancy?data=info&lang=zh_TW"
)
TD_BASIC_INFO_URL = (
    "https://resource.data.one.gov.hk/td/carpark/basic_info_all.json"
)
OVERPASS_URLS = [
    "https://overpass-api.de/api/interpreter",
    "https://overpass.kumi.systems/api/interpreter",
]

CURATED_JS_FILES = [
    "js/mtrData.js",
    "js/hkIslandData.js",
    "js/mallData.js",
    "js/hotelData.js",
    "js/hkExtraCarparksData.js",
]

# 香港車主高頻必備地標自我審查矩陣 (涵蓋 8 大類別・全港 18 區)
HK_MUST_HAVE_LANDMARKS = [
    # 1. 跨境口岸、機場及碼頭交通樞紐
    ("口岸/交通", "香園圍口岸", 22.5542, 114.1525, ["香園圍", "蓮塘"]),
    ("口岸/交通", "港珠澳大橋香港口岸", 22.3168, 113.9508, ["港珠澳", "香港口岸"]),
    ("口岸/交通", "亞洲國際博覽館", 22.3214, 113.9433, ["亞洲國際博覽館", "亞博", "AsiaWorld", "11 SKIES"]),
    ("口岸/交通", "香港國際機場一號/四號場", 22.3175, 113.9345, ["機場四號", "機場一號", "四號停車場"]),
    ("口岸/交通", "中港城（中國客運碼頭）", 22.2998, 114.1674, ["中港城", "China Hong Kong City"]),
    ("口岸/交通", "上環信德中心（港澳碼頭）", 22.2878, 114.1518, ["信德中心", "港澳碼頭"]),
    ("口岸/交通", "高鐵香港西九龍站", 22.3036, 114.1648, ["西九龍站"]),

    # 2. 近年新落成及核心大型商場（特別係容易漏嘅新場／多期場）
    ("新商場/核心商場", "啟德 AIRSIDE", 22.3315, 114.1979, ["AIRSIDE"]),
    ("新商場/核心商場", "啟德雙子匯 The Twins (啟德 SOGO)", 22.3318, 114.2008, ["雙子匯", "The Twins", "啟德崇光", "啟德SOGO"]),
    ("新商場/核心商場", "啟德體育園 / 啟德零售館", 22.32545, 114.19670, ["啟德體育園", "啟德零售館", "體藝館", "主場館"]),
    ("新商場/核心商場", "大圍圍方 The Wai", 22.3727, 114.1785, ["圍方", "The Wai"]),
    ("新商場/核心商場", "黃竹坑 THE SOUTHSIDE", 22.2481, 114.1678, ["SOUTHSIDE"]),
    ("新商場/核心商場", "觀塘裕民坊 YM²", 22.3137, 114.2248, ["裕民坊", "YM2", "YM²"]),
    ("新商場/核心商場", "荔枝角 D2 Place 一期", 22.3369, 114.1481, ["D2 Place 一期", "D2 Place 1", "D2 Place"]),
    ("新商場/核心商場", "荔枝角 D2 Place 二期", 22.3364, 114.1472, ["D2 Place 二期", "D2 Place 2", "D2 Place TWO"]),
    ("新商場/核心商場", "南昌站 V Walk", 22.3278, 114.1538, ["V Walk"]),
    ("新商場/核心商場", "九龍灣 MegaBox", 22.3197, 114.2083, ["MegaBox"]),
    ("新商場/核心商場", "九龍灣德福廣場", 22.3228, 114.2131, ["德福廣場"]),
    ("新商場/核心商場", "新蒲崗 Mikiki", 22.3338, 114.1969, ["Mikiki"]),
    ("新商場/核心商場", "尖沙咀海港城－海運大廈", 22.2951, 114.1688, ["海運大廈"]),
    ("新商場/核心商場", "尖沙咀海港城－港威大廈", 22.2977, 114.1685, ["港威", "Gateway"]),
    ("新商場/核心商場", "尖沙咀海港城－海洋中心", 22.2961, 114.1689, ["海洋中心", "馬哥孛羅"]),
    ("新商場/核心商場", "尖沙咀 The ONE", 22.2997, 114.1726, ["The ONE"]),
    ("新商場/核心商場", "尖沙咀美麗華廣場 Mira Place", 22.3008, 114.1723, ["美麗華", "Mira Place"]),
    ("新商場/核心商場", "尖沙咀 K11 MUSEA", 22.2941, 114.1743, ["K11 MUSEA"]),
    ("新商場/核心商場", "紅磡黃埔天地", 22.3046, 114.1901, ["黃埔", "Whampoa"]),
    ("新商場/核心商場", "荃灣荃新天地一期", 22.3702, 114.1139, ["荃新天地一期", "荃新天地1", "Citywalk 1", "荃新天地"]),
    ("新商場/核心商場", "荃灣荃新天地二期", 22.3686, 114.1151, ["荃新天地二期", "荃新天地2", "Citywalk 2"]),
    ("新商場/核心商場", "將軍澳 The LOHAS 康城", 22.2960, 114.2688, ["The LOHAS", "康城"]),
    ("新商場/核心商場", "沙田 HomeSquare / 新城市中央廣場", 22.3861, 114.1877, ["HomeSquare", "新城市中央廣場"]),
    ("新商場/核心商場", "科學園 Hong Kong Science Park", 22.4262, 114.2108, ["科學園", "Science Park"]),

    # 3. 西九文化區及大型文博／展覽／體育／主題樂園
    ("文娛/體育/樂園", "西九戲曲中心", 22.3025, 114.1672, ["戲曲中心"]),
    ("文娛/體育/樂園", "西九藝術公園（E區）/ M+", 22.3011, 114.1592, ["藝術公園", "M+"]),
    ("文娛/體育/樂園", "香港故宮文化博物館（西九F區）", 22.3017, 114.1558, ["故宮", "西九文化區F區", "博物館道"]),
    ("文娛/體育/樂園", "香港迪士尼樂園公眾停車場", 22.3135, 114.0413, ["迪士尼樂園停車場", "迪士尼公眾", "幻想道"]),
    ("文娛/體育/樂園", "海洋公園正門停車場", 22.2464, 114.1758, ["海洋公園正門", "海洋公園停車場"]),
    ("文娛/體育/樂園", "沙田馬場 / 彭福公園", 22.3995, 114.2051, ["彭福公園", "沙田馬場"]),
    ("文娛/體育/樂園", "銅鑼灣南華體育會 / 大球場周邊", 22.2758, 114.1878, ["南華體育會", "南華會", "加路連山"]),

    # 4. 全港高頻公立及私家醫院訪客停車場（睇醫生／探病剛需）
    ("醫院訪客場", "跑馬地養和醫院", 22.2692, 114.1836, ["養和醫院", "養和"]),
    ("醫院訪客場", "九龍城聖德肋撒醫院（法國醫院）", 22.3257, 114.1848, ["聖德肋撒", "法國醫院"]),
    ("醫院訪客場", "九龍塘香港浸會醫院", 22.3396, 114.1795, ["浸會醫院"]),
    ("醫院訪客場", "沙田仁安醫院", 22.3688, 114.1755, ["仁安醫院"]),
    ("醫院訪客場", "黃竹坑港怡醫院", 22.2516, 114.1767, ["港怡醫院", "Gleneagles"]),
    ("醫院訪客場", "馬料水香港中文大學醫院", 22.4146, 114.2121, ["中文大學醫院", "中大醫院", "CUHK Medical"]),
    ("醫院訪客場", "銅鑼灣聖保祿醫院", 22.2788, 114.1882, ["聖保祿醫院"]),
    ("醫院訪客場", "荃灣港安醫院", 22.3756, 114.1046, ["港安醫院"]),
    ("醫院訪客場", "薄扶林瑪麗醫院", 22.2704, 114.1312, ["瑪麗醫院"]),
    ("醫院訪客場", "沙田威爾斯親王醫院", 22.3798, 114.2016, ["威爾斯親王醫院", "威爾斯"]),
    ("醫院訪客場", "佐敦伊利沙伯醫院", 22.3089, 114.1750, ["伊利沙伯醫院"]),
    ("醫院訪客場", "屯門醫院", 22.4073, 113.9762, ["屯門醫院"]),
    ("醫院訪客場", "柴灣東區尤德夫人那打素醫院", 22.2693, 114.2363, ["東區尤德", "東區醫院"]),
    ("醫院訪客場", "觀塘基督教聯合醫院", 22.3230, 114.2275, ["聯合醫院"]),
    ("醫院訪客場", "葵涌瑪嘉烈醫院", 22.3408, 114.1345, ["瑪嘉烈醫院"]),
    ("醫院訪客場", "上水北區醫院", 22.4967, 114.1246, ["北區醫院"]),
    ("醫院訪客場", "將軍澳醫院", 22.3180, 114.2702, ["將軍澳醫院"]),

    # 5. 18 區地區核心商場與工商熱點補盲（確保區區無死角）
    ("18區地區商場", "油塘大本型 Domain", 22.2961, 114.2381, ["大本型", "Domain"]),
    ("18區地區商場", "九龍灣淘大商場", 22.3247, 114.2163, ["淘大商場", "淘大花園"]),
    ("18區地區商場", "觀塘海濱匯 The Quayside", 22.3142, 114.2144, ["海濱匯", "Quayside"]),
    ("18區地區商場", "紅磡置富都會（紅館旁）", 22.3029, 114.1832, ["置富都會", "國際都會"]),
    ("18區地區商場", "九龍城廣場 KCP", 22.3306, 114.1886, ["九龍城廣場"]),
    ("18區地區商場", "鑽石山荷里活廣場", 22.3406, 114.2020, ["荷里活廣場"]),
    ("18區地區商場", "黃大仙中心北館／南館", 22.3418, 114.1941, ["黃大仙中心"]),
    ("18區地區商場", "馬鞍山新港城中心 MOSTown", 22.4244, 114.2319, ["新港城", "MOSTown"]),
    ("18區地區商場", "馬鞍山 We Go MALL", 22.4161, 114.2251, ["We Go MALL", "WeGo"]),
    ("18區地區商場", "大埔超級城", 22.4515, 114.1688, ["大埔超級城"]),
    ("18區地區商場", "上水廣場 / 新都廣場", 22.5028, 114.1280, ["上水廣場", "新都廣場"]),
    ("18區地區商場", "粉嶺名都 / 嘉福 / 帝庭軒", 22.4926, 114.1398, ["粉嶺名都", "帝庭軒", "粉嶺中心"]),
    ("18區地區商場", "天水圍 +WOO 嘉湖 / T Town", 22.4573, 114.0045, ["嘉湖", "+WOO", "銀座", "T Town", "頌富"]),
    ("18區地區商場", "元朗廣場 / 千色匯", 22.4449, 114.0241, ["元朗廣場", "千色"]),
    ("18區地區商場", "荃灣悅來坊 Panda Place", 22.3711, 114.1219, ["悅來坊", "悅來酒店"]),
    ("18區地區商場", "葵涌廣場 / 新都會", 22.3581, 114.1272, ["葵涌廣場", "新都會"]),
    ("18區地區商場", "葵興九龍貿易中心 KCC", 22.3626, 114.1325, ["九龍貿易中心", "KCC"]),
    ("18區地區商場", "將軍澳新都城中心 MCP (一至三期)", 22.3231, 114.2580, ["新都城", "MCP"]),
    ("18區地區商場", "將軍澳 PopCorn / 將軍澳中心 / 東港城", 22.3079, 114.2597, ["PopCorn", "將軍澳中心", "東港城"]),

    # 6. 大學訪客停車場（畢業禮／開放日／講座高頻）
    ("大學校園場", "香港大學訪客停車場", 22.2833, 114.1372, ["香港大學", "HKU", "綜合大樓"]),
    ("大學校園場", "香港科技大學訪客停車場", 22.3364, 114.2634, ["科技大學", "科大", "HKUST"]),
    ("大學校園場", "香港城市大學／又一城周邊", 22.3372, 114.1735, ["城市大學", "又一城"]),

    # 7. 假日郊遊、泳灘及車聚熱點
    ("郊遊/泳灘", "西貢市中心（美裕街／親民街／西貢碼頭）", 22.3818, 114.2735, ["西貢", "美裕街", "西貢苑", "逸瓏園"]),
    ("郊遊/泳灘", "西貢北潭涌停車場", 22.3917, 114.3193, ["北潭涌"]),
    ("郊遊/泳灘", "大埔大美督（大尾篤）船灣淡水湖", 22.4735, 114.2345, ["大美督", "大尾篤"]),
    ("郊遊/泳灘", "港島石澳泳灘公眾停車場", 22.2307, 114.2516, ["石澳"]),
    ("郊遊/泳灘", "清水灣一灘／二灘停車場", 22.2873, 114.2889, ["清水灣"]),
    ("郊遊/泳灘", "深井（食燒鵝：碧堤坊／陳記）", 22.3672, 114.0598, ["碧堤坊", "深井", "陳記"]),
    ("郊遊/泳灘", "屯門三聖邨（食海鮮：三聖商場）", 22.3811, 113.9788, ["三聖"]),
    ("郊遊/泳灘", "流浮山（食海鮮：流浮山迴旋處／深灣路）", 22.4685, 113.9845, ["流浮山"]),
    ("置富商場", "置富第一城（銀城街1號主座）", 22.38638, 114.20331, ["置富第一城", "沙田第一城", "Fortune City One"]),
    ("置富商場", "置富第一城·樂薈（銀城街2號）", 22.3877, 114.20253, ["第一城樂薈", "樂薈停車場"]),
    ("置富商場", "馬鞍山廣場（海柏花園）", 22.4255, 114.23134, ["馬鞍山廣場", "Ma On Shan Plaza"]),
    ("置富商場", "都會駅（調景嶺站上蓋）", 22.30468, 114.25196, ["都會駅", "Metro Town"]),
    ("置富商場", "麗城薈（荃灣麗城花園）", 22.37169, 114.10146, ["麗城薈", "Belvedere Square"]),
    ("置富商場", "銀禧薈（火炭銀禧花園）", 22.39641, 114.19963, ["銀禧薈", "Jubilee Square"]),
    ("新界商場", "石門京瑞廣場一期／二期", 22.3885, 114.2084, ["京瑞廣場"]),
    ("新界商場", "沙田好運中心／沙田中心", 22.3829, 114.1903, ["好運中心", "沙田中心"]),
    ("新界商場", "荃灣南豐紗廠／8咪半", 22.3753, 114.1115, ["南豐紗廠", "8咪半"]),
    ("新界商場", "屯門時代廣場／華都花園", 22.3925, 113.9769, ["屯門時代廣場", "華都"]),
    ("九龍商場", "旺角家樂坊（登打士街）", 22.31515, 114.17108, ["家樂坊", "Gala Place"]),
    ("九龍商場", "大角咀港灣豪庭廣場", 22.32452, 114.1606, ["港灣豪庭", "Metro Harbour"]),
    ("九龍商場", "荔枝角碧海藍天（AEON）", 22.33268, 114.14853, ["碧海藍天", "AquaMarine"]),
    ("九龍商場", "紅磡海逸坊（海逸豪園）", 22.30919, 114.1914, ["海逸坊", "Laguna Verde"]),
    ("港島商場", "鴨脷洲海怡西／新海怡廣場", 22.2415, 114.1498, ["海怡西", "新海怡"]),
    ("港島商場", "小西灣藍灣廣場", 22.26619, 114.25073, ["藍灣廣場", "Island Resort"]),
    ("港島商場", "西灣河嘉亨灣（蘇豪東旁）", 22.28487, 114.22427, ["嘉亨灣", "Grand Promenade"]),
]


def fetch_json(url: str, timeout: int = 20):
    req = urllib.request.Request(
        url,
        headers={
            "User-Agent": "hk-parking-mvp-self-audit/1.0",
            "Accept": "application/json",
        },
    )
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        return json.loads(resp.read().decode("utf-8-sig", errors="replace"))


def fetch_overpass_hk() -> list[dict]:
    ql = (
        '[out:json][timeout:30];'
        '('
        'node["amenity"="parking"]["name"](22.15,113.82,22.56,114.45);'
        'way["amenity"="parking"]["name"](22.15,113.82,22.56,114.45);'
        ');'
        'out center tags;'
    )
    body = urllib.parse.urlencode({"data": ql}).encode("utf-8")
    for url in OVERPASS_URLS:
        try:
            req = urllib.request.Request(
                url,
                data=body,
                headers={
                    "User-Agent": "hk-parking-mvp-self-audit/1.0",
                    "Content-Type": "application/x-www-form-urlencoded;charset=UTF-8",
                },
            )
            with urllib.request.urlopen(req, timeout=35) as resp:
                data = json.loads(resp.read().decode("utf-8", errors="replace"))
                return data.get("elements", [])
        except Exception as exc:
            print(f"[warn] Overpass mirror {url} failed: {exc}", file=sys.stderr)
    return []


def haversine_km(lat1: float, lon1: float, lat2: float, lon2: float) -> float:
    r = 6371.0
    dlat = math.radians(lat2 - lat1)
    dlon = math.radians(lon2 - lon1)
    a = (
        math.sin(dlat / 2) ** 2
        + math.cos(math.radians(lat1))
        * math.cos(math.radians(lat2))
        * math.sin(dlon / 2) ** 2
    )
    return 2 * r * math.atan2(math.sqrt(a), math.sqrt(1 - a))


def normalize_name(name: str) -> str:
    s = (name or "").lower()
    s = re.sub(r"停車場|多層|公眾|時租|商場|酒店|car\s*park|carpark|parking|\s+|[()（）\-·.,/]", "", s)
    return s.strip()


def load_local_curated_entries() -> list[dict]:
    entries = []
    obj_pattern = re.compile(
        r"\{\s*parkId:\s*['\"]([^'\"]+)['\"]([\s\S]*?)\n\s*\}", re.MULTILINE
    )
    for rel_path in CURATED_JS_FILES:
        p = ROOT / rel_path
        if not p.exists():
            continue
        text = p.read_text(encoding="utf-8")
        for m in obj_pattern.finditer(text):
            pid = m.group(1)
            body = m.group(2)
            name_m = re.search(r"name:\s*['\"]([^'\"]+)['\"]", body)
            lat_m = re.search(r"latitude:\s*([0-9.]+)", body)
            lon_m = re.search(r"longitude:\s*([0-9.]+)", body)
            if not (name_m and lat_m and lon_m):
                continue
            aliases = []
            al_block = re.search(r"aliases:\s*\[([\s\S]*?)\]", body)
            if al_block:
                aliases = re.findall(r"['\"]([^'\"]+)['\"]", al_block.group(1))
            entries.append(
                {
                    "source": rel_path,
                    "parkId": pid,
                    "name": name_m.group(1),
                    "aliases": aliases,
                    "lat": float(lat_m.group(1)),
                    "lon": float(lon_m.group(1)),
                }
            )
    return entries


def main() -> int:
    print("=== 香港全港停車場覆蓋率自我審查 (HK Carpark Coverage Self-Audit) ===\n")

    curated = load_local_curated_entries()
    print(f"[1] 本機精選補充庫 ({len(CURATED_JS_FILES)} 模組): 共 {len(curated)} 個獨立車場")

    gov_data = fetch_json(DATA_GOV_INFO_URL)
    gov_results = gov_data.get("results", [])
    gov_parks = []
    gov_ids = set()
    for item in gov_results:
        pid = str(item.get("park_Id") or "")
        lat = item.get("latitude")
        lon = item.get("longitude")
        if not pid or lat is None or lon is None:
            continue
        lat_f, lon_f = float(lat), float(lon)
        if not (22.1 <= lat_f <= 22.65 and 113.8 <= lon_f <= 114.5):
            continue
        gov_ids.add(pid)
        gov_parks.append(
            {
                "source": "data.gov.hk",
                "parkId": pid,
                "name": item.get("name") or "",
                "aliases": [],
                "lat": lat_f,
                "lon": lon_f,
                "district": item.get("district") or "",
            }
        )
    print(f"[2] 資料一線通 (carpark-info-vacancy): 共 {len(gov_parks)} 個有效座標車場")

    td_data = fetch_json(TD_BASIC_INFO_URL)
    td_list = td_data.get("car_park", [])
    td_only = []
    for item in td_list:
        pid = str(item.get("park_id") or "")
        lat = item.get("latitude")
        lon = item.get("longitude")
        name_tc = item.get("name_tc") or item.get("name_en") or ""
        if not pid:
            continue
        if pid not in gov_ids:
            td_only.append(
                {
                    "parkId": pid,
                    "name": name_tc,
                    "district": item.get("district_tc") or "",
                    "address": item.get("displayAddress_tc") or "",
                    "lat": float(lat) if lat is not None else None,
                    "lon": float(lon) if lon is not None else None,
                    "remark_tc": item.get("remark_tc") or "",
                }
            )
    print(
        f"[3] 運輸署出行易 (basic_info_all.json): 共 {len(td_list)} 筆｜其中 data.gov.hk 未收錄之額外官方車場: {len(td_only)} 個"
    )
    if td_only:
        for sample in td_only[:15]:
            print(f"    - [TD獨有] {sample['parkId']} | {sample['district']} | {sample['name']} ({sample['lat']}, {sample['lon']})")

    all_app_parks = gov_parks + curated

    # 4. 審查全港必備高頻地標矩陣
    print(f"\n[4] 全港高頻必備地標自我審查矩陣 (共 {len(HK_MUST_HAVE_LANDMARKS)} 大必備地標):")
    passed = []
    missed = []
    for cat, label, lat, lon, kws in HK_MUST_HAVE_LANDMARKS:
        hit = None
        for p in all_app_parks:
            d = haversine_km(lat, lon, p["lat"], p["lon"])
            if d > 0.65:
                continue
            hay = " ".join([p["name"]] + p.get("aliases", [])).lower()
            if any(k.lower() in hay for k in kws):
                hit = (p["name"], p["source"], d)
                break
        if hit:
            passed.append((cat, label, hit))
        else:
            missed.append((cat, label, lat, lon, kws))

    print(f"    -> 通過 (PASS): {len(passed)} / {len(HK_MUST_HAVE_LANDMARKS)}")
    print(f"    -> 缺失 (MISS): {len(missed)} / {len(HK_MUST_HAVE_LANDMARKS)}")
    for cat, label, lat, lon, kws in missed:
        print(f"    ❌ [MISS - {cat}] {label} ({lat}, {lon})")

    # 5. OpenStreetMap 全港命名公眾／商場／醫院／多層停車場普查
    osm_elements = fetch_overpass_hk()
    osm_valid = []
    for el in osm_elements:
        tags = el.get("tags") or {}
        access = (tags.get("access") or "").lower()
        if access in ("private", "no", "residents", "staff", "military", "permit", "delivery"):
            continue
        name = (
            tags.get("name:zh-Hant")
            or tags.get("name:zh-HK")
            or tags.get("name:zh")
            or tags.get("name")
            or ""
        ).strip()
        if not name or len(name) < 2 or name in ("停車場", "Car Park", "Parking"):
            continue
        if re.search(r"單車|電單車|巴士|小巴|貨櫃|的士站|上落客|垃圾", name, re.I):
            continue
        lat = el.get("lat") or (el.get("center") or {}).get("lat")
        lon = el.get("lon") or (el.get("center") or {}).get("lon")
        if lat is None or lon is None:
            continue
        osm_valid.append(
            {
                "id": f"{el.get('type')}/{el.get('id')}",
                "name": name,
                "lat": float(lat),
                "lon": float(lon),
                "parking": tags.get("parking") or "",
                "capacity": tags.get("capacity") or "",
                "fee": tags.get("fee") or "",
                "operator": tags.get("operator") or "",
            }
        )

    osm_uncovered = []
    for o in osm_valid:
        o_norm = normalize_name(o["name"])
        matched = False
        for p in all_app_parks:
            d = haversine_km(o["lat"], o["lon"], p["lat"], p["lon"])
            if d <= 0.11:
                matched = True
                break
            if d <= 0.35 and len(o_norm) >= 2:
                p_norm = normalize_name(p["name"])
                if p_norm and (o_norm in p_norm or p_norm in o_norm):
                    matched = True
                    break
        if not matched:
            osm_uncovered.append(o)

    print(
        f"\n[5] OpenStreetMap 全港命名非私人車場普查: 共 {len(osm_valid)} 個｜已靜態/官方覆蓋: {len(osm_valid) - len(osm_uncovered)} 個｜餘下由動態 OSM 引擎或待補入: {len(osm_uncovered)} 個"
    )

    # 篩選出 OSM 中高價值（有車位數、多層 multi-storey / underground、或含商場/醫院/廣場/中心/大廈/體育館/泳灘字眼）嘅未內置車場
    high_value_osm = [
        o
        for o in osm_uncovered
        if o["parking"] in ("multi-storey", "underground")
        or (o["capacity"].isdigit() and int(o["capacity"]) >= 40)
        or re.search(r"商場|廣場|中心|醫院|體育|泳灘|碼頭|口岸|大學|博物館|公園|街市|政府", o["name"])
    ]
    print(f"    -> 其中高價值地標級未內置 OSM 車場候選: {len(high_value_osm)} 個 (顯示前 35 個):")
    for o in high_value_osm[:35]:
        extra = f" [{o['parking']} cap={o['capacity']}]" if (o["parking"] or o["capacity"]) else ""
        print(f"       • {o['name']} ({o['lat']:.4f}, {o['lon']:.4f}){extra}")

    return 0


if __name__ == "__main__":
    raise SystemExit(main())
