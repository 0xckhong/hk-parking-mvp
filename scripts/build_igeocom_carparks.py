#!/usr/bin/env python3
"""
地政總署 iGeoCom（社群地理資料庫）全港登記停車場補盲產生器

用途：
- 下載 data.gov.hk 公開嘅地政總署 iGeoCom POI（TYPE == 'CPO' 停車場：室內 / 露天 / 多層）
- HK1980 方格網座標 → WGS-84（與 js/api.js `hk80ToWgs84` 同一公式）
- 剔除已被「資料一線通」即時車場庫或本機 5 個精選庫覆蓋嘅場地（120 米內，或 400 米內同名）
- 輸出 js/igeocomCarparksData.js（精簡陣列格式，供前端地圖聚類及搜尋使用）

資料來源及授權：
  Geo-Community Database iGeoCom © 地政總署 (Lands Department)，經 DATA.GOV.HK 以開放數據條款提供
  https://data.gov.hk/tc-data/dataset/hk-landsd-openmap-development-hkms-digital-geocom

使用方法：
  python3 scripts/build_igeocom_carparks.py                 # 自動下載最新 iGeoCom
  python3 scripts/build_igeocom_carparks.py --csv path.csv  # 使用本機已解壓 CSV
"""

from __future__ import annotations

import argparse
import csv
import io
import json
import math
import re
import ssl
import sys
import urllib.request
import zipfile
from datetime import datetime
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
OUT_JS = ROOT / 'js' / 'igeocomCarparksData.js'
IGEOCOM_CSV_ZIP_URL = (
    'https://open.hkmapservice.gov.hk/OpenData/directDownload'
    '?productName=iGeoCom&sheetName=iGeoCom&productFormat=CSV'
)
DATA_GOV_INFO_URL = 'https://api.data.gov.hk/v1/carpark-info-vacancy?data=info&lang=zh_TW'
CURATED_JS_FILES = [
    'mtrData.js',
    'hkIslandData.js',
    'mallData.js',
    'hotelData.js',
    'hkExtraCarparksData.js',
]
COVER_RADIUS_M = 120
NAME_COVER_RADIUS_M = 400


def ssl_context() -> ssl.SSLContext:
    try:
        import certifi  # type: ignore

        return ssl.create_default_context(cafile=certifi.where())
    except Exception:
        return ssl.create_default_context()


def http_get(url: str, timeout: int = 120) -> bytes:
    req = urllib.request.Request(url, headers={'User-Agent': 'hk-parking-mvp/1.0'})
    try:
        with urllib.request.urlopen(req, timeout=timeout, context=ssl_context()) as resp:
            return resp.read()
    except ssl.SSLError:
        # macOS 系統 Python 未裝根證書時之後備（只用於讀取政府公開數據）
        with urllib.request.urlopen(req, timeout=timeout, context=ssl._create_unverified_context()) as resp:
            return resp.read()
    except urllib.error.URLError as err:  # type: ignore[attr-defined]
        if isinstance(getattr(err, 'reason', None), ssl.SSLError):
            with urllib.request.urlopen(req, timeout=timeout, context=ssl._create_unverified_context()) as resp:
                return resp.read()
        raise


def hk80_to_wgs84(easting: float, northing: float) -> tuple[float, float]:
    N0, E0, k0 = 819069.8, 836694.05, 1.0
    lat0 = math.radians(22 + 18 / 60 + 43.68 / 3600)
    lon0 = math.radians(114 + 10 / 60 + 42.8 / 3600)
    a, f = 6378388.0, 1 / 297.0
    e2 = 2 * f - f * f
    e4, e6 = e2 * e2, e2 ** 3
    A0 = 1 - e2 / 4 - 3 * e4 / 64 - 5 * e6 / 256
    A2 = 3 / 8 * (e2 + e4 / 4 + 15 * e6 / 128)
    A4 = 15 / 256 * (e4 + 3 * e6 / 4)
    A6 = 35 * e6 / 3072

    def arc(p: float) -> float:
        return a * (A0 * p - A2 * math.sin(2 * p) + A4 * math.sin(4 * p) - A6 * math.sin(6 * p))

    Mp = (northing - N0 + arc(lat0)) / k0
    p = Mp / (a * A0)
    for _ in range(6):
        fv = arc(p) - Mp
        fp = a * (A0 - 2 * A2 * math.cos(2 * p) + 4 * A4 * math.cos(4 * p) - 6 * A6 * math.cos(6 * p))
        p -= fv / fp
    s, c, t = math.sin(p), math.cos(p), math.tan(p)
    nu = a / math.sqrt(1 - e2 * s * s)
    rho = a * (1 - e2) / (1 - e2 * s * s) ** 1.5
    psi = nu / rho
    dE = easting - E0
    x = dE / (k0 * nu)
    lat = p - (t / (k0 * rho)) * (dE * x / 2) * (
        1 - x * x / 12 * (5 + 3 * t * t + psi - 9 * psi * t * t)
    )
    lon = lon0 + (x / c) * (
        1
        - x * x / 6 * (psi + 2 * t * t)
        + x ** 4 / 120 * (
            -4 * psi ** 3 * (1 - 6 * t * t) + psi * psi * (9 - 68 * t * t) + 72 * psi * t * t + 24 * t ** 4
        )
    )
    return math.degrees(lat) - 5.5 / 3600, math.degrees(lon) + 8.8 / 3600


def haversine_m(lat1: float, lon1: float, lat2: float, lon2: float) -> float:
    R = 6371000.0
    p1, p2 = math.radians(lat1), math.radians(lat2)
    dp, dl = p2 - p1, math.radians(lon2 - lon1)
    h = math.sin(dp / 2) ** 2 + math.cos(p1) * math.cos(p2) * math.sin(dl / 2) ** 2
    return 2 * R * math.asin(math.sqrt(h))


def norm_name(name: str) -> str:
    s = re.sub(r'[（(].*?[）)]', '', name or '')
    s = re.sub(r'停車場|商場|購物中心|car\s*park|\s|[·・．.\-]', '', s, flags=re.I)
    return s.lower()


def names_overlap(a: str, b: str) -> bool:
    na, nb = norm_name(a), norm_name(b)
    if len(na) < 2 or len(nb) < 2:
        return False
    return na in nb or nb in na


def load_existing() -> list[tuple[str, float, float]]:
    existing: list[tuple[str, float, float]] = []
    gov = json.loads(http_get(DATA_GOV_INFO_URL, timeout=40).decode('utf-8-sig'))
    for g in gov.get('results', []):
        try:
            existing.append((g.get('name', ''), float(g['latitude']), float(g['longitude'])))
        except (KeyError, TypeError, ValueError):
            continue
    obj_re = re.compile(
        r"parkId:\s*'([^']+)'[\s\S]*?name:\s*'([^']+)'[\s\S]*?latitude:\s*([\d.]+),\s*longitude:\s*([\d.]+)"
    )
    for fname in CURATED_JS_FILES:
        txt = (ROOT / 'js' / fname).read_text(encoding='utf-8')
        for m in obj_re.finditer(txt):
            existing.append((m.group(2), float(m.group(3)), float(m.group(4))))
    return existing


def load_igeocom_rows(csv_path: str | None) -> list[dict]:
    if csv_path:
        text = Path(csv_path).read_text(encoding='utf-8-sig')
    else:
        blob = http_get(IGEOCOM_CSV_ZIP_URL)
        with zipfile.ZipFile(io.BytesIO(blob)) as zf:
            member = next(n for n in zf.namelist() if n.lower().endswith('.csv'))
            text = zf.read(member).decode('utf-8-sig')
    return list(csv.DictReader(io.StringIO(text)))


def js_str(s: str) -> str:
    return json.dumps(s or '', ensure_ascii=False)


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument('--csv', help='已解壓之 iGeoCOM_POI.csv 路徑（預設自動下載）')
    args = parser.parse_args()

    rows = [r for r in load_igeocom_rows(args.csv) if r.get('TYPE') == 'CPO']
    existing = load_existing()
    print(f'iGeoCom 停車場: {len(rows)} | 現有覆蓋點: {len(existing)}')

    kept = []
    seen_keys = set()
    for r in rows:
        try:
            lat, lon = hk80_to_wgs84(float(r['EASTING']), float(r['NORTHING']))
        except (TypeError, ValueError):
            continue
        if not (22.13 <= lat <= 22.58 and 113.8 <= lon <= 114.46):
            continue
        zh = (r.get('CHINESENAME') or '').strip()
        en = (r.get('ENGLISHNAME') or '').strip()
        if not zh and not en:
            continue
        covered = False
        for ename, elat, elon in existing:
            d = haversine_m(lat, lon, elat, elon)
            if d <= COVER_RADIUS_M or (d <= NAME_COVER_RADIUS_M and (names_overlap(zh, ename) or names_overlap(en, ename))):
                covered = True
                break
        if covered:
            continue
        key = (norm_name(zh or en), round(lat, 4), round(lon, 4))
        if key in seen_keys:
            continue
        seen_keys.add(key)
        kept.append(
            {
                'id': f"lands-{r['GEONAMEID']}",
                'zh': zh or en,
                'en': en,
                'sub': {'CPINDR': 'I', 'CPOPEN': 'O', 'CPMULT': 'M'}.get(r.get('SUBCAT', ''), 'I'),
                'district': (r.get('C_DISTRICT') or '').strip(),
                'addr': (r.get('C_ADDRESS') or '').strip(),
                'lat': round(lat, 6),
                'lon': round(lon, 6),
            }
        )

    kept.sort(key=lambda k: (k['district'], k['zh']))
    rev_dates = sorted({(r.get('REV_DATE') or '').strip() for r in rows if r.get('REV_DATE')})
    rev_text = rev_dates[-1] if rev_dates else ''

    lines = [
        '/**',
        ' * 地政總署 iGeoCom 全港登記停車場補盲庫 (js/igeocomCarparksData.js)',
        ' *',
        ' * ⚠️ 自動產生檔案，請勿手動修改：python3 scripts/build_igeocom_carparks.py',
        ' * 資料來源：Geo-Community Database iGeoCom © 地政總署 (Lands Department)，經 DATA.GOV.HK 開放數據提供',
        f' * 資料修訂日期：{rev_text or "N/A"}｜產生時間：{datetime.now().strftime("%Y-%m-%d %H:%M")}',
        f' * 已剔除「資料一線通」即時車場及本機精選庫已覆蓋場地，餘下 {len(kept)} 個漏網官方登記停車場。',
        ' * 欄位：[parkId, 中文名, 英文名, 類型(I=室內 O=露天 M=多層), 地區, 地址, 緯度, 經度]',
        ' * 注意：iGeoCom 只提供位置及名稱，並無收費、限高或即時空位；部分屋苑車場可能只供住戶使用。',
        ' */',
        '',
        'export const IGEOCOM_CARPARK_ROWS = [',
    ]
    for k in kept:
        lines.append(
            f"  [{js_str(k['id'])}, {js_str(k['zh'])}, {js_str(k['en'])}, {js_str(k['sub'])}, "
            f"{js_str(k['district'])}, {js_str(k['addr'])}, {k['lat']}, {k['lon']}],"
        )
    lines.append('];')
    lines.append('')
    OUT_JS.write_text('\n'.join(lines), encoding='utf-8')
    print(f'已寫入 {OUT_JS.relative_to(ROOT)}：{len(kept)} 個漏網官方登記停車場')
    return 0


if __name__ == '__main__':
    sys.exit(main())
