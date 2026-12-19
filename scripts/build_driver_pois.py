#!/usr/bin/env python3
"""
香港司機配套開放數據產生器 (scripts/build_driver_pois.py)

整合兩大香港政府開放數據集（免 API Key、$0/月）：
1. 環保署 (EPD)「供公眾使用的電動車充電器」CSDI FeatureServer (1,000+ 個充電場地)：
   - 統計每個場地嘅標準 (BS1363)、中速 AC (IEC62196 Type 2 等) 及快速/高速 DC (CCS2/CHAdeMO/GB/T) 充電樁數量
2. 地政總署 iGeoCom 全港公廁 (TYPE == 'TOI') + 運輸署全港路邊咪錶 (parkingspaces.csv)：
   - 自動計算每個公廁距離最近合法路邊咪錶嘅直線米數 (`nearestMeterM`)，方便司機一眼睇出「門口有冇吉錶位防抄牌」

輸出：js/driverPoisData.js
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
import urllib.parse
import urllib.request
import zipfile
from datetime import datetime
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
OUT_JS = ROOT / 'js' / 'driverPoisData.js'

EPD_EV_QUERY_URL = (
    'https://portal.csdi.gov.hk/server/rest/services/common/'
    'epd_rcd_1631080339740_69941/FeatureServer/0/query'
)
IGEOCOM_CSV_ZIP_URL = (
    'https://open.hkmapservice.gov.hk/OpenData/directDownload'
    '?productName=iGeoCom&sheetName=iGeoCom&productFormat=CSV'
)
TD_METER_CSV_URL = (
    'https://resource.data.one.gov.hk/td/psiparkingspaces/spaceinfo/parkingspaces.csv'
)


def http_get(url: str, timeout: int = 120) -> bytes:
    req = urllib.request.Request(url, headers={'User-Agent': 'hk-parking-mvp/1.0'})
    try:
        ctx = ssl.create_default_context()
        try:
            import certifi  # type: ignore

            ctx = ssl.create_default_context(cafile=certifi.where())
        except Exception:
            pass
        with urllib.request.urlopen(req, timeout=timeout, context=ctx) as resp:
            return resp.read()
    except Exception:
        with urllib.request.urlopen(
            req, timeout=timeout, context=ssl._create_unverified_context()
        ) as resp:
            return resp.read()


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
        return a * (
            A0 * p - A2 * math.sin(2 * p) + A4 * math.sin(4 * p) - A6 * math.sin(6 * p)
        )

    Mp = (northing - N0 + arc(lat0)) / k0
    p = Mp / (a * A0)
    for _ in range(6):
        fv = arc(p) - Mp
        fp = a * (
            A0
            - 2 * A2 * math.cos(2 * p)
            + 4 * A4 * math.cos(4 * p)
            - 6 * A6 * math.cos(6 * p)
        )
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
        + x ** 4
        / 120
        * (
            -4 * psi ** 3 * (1 - 6 * t * t)
            + psi * psi * (9 - 68 * t * t)
            + 72 * psi * t * t
            + 24 * t ** 4
        )
    )
    return math.degrees(lat) - 5.5 / 3600, math.degrees(lon) + 8.8 / 3600


def haversine_m(lat1: float, lon1: float, lat2: float, lon2: float) -> float:
    R = 6371000.0
    p1, p2 = math.radians(lat1), math.radians(lat2)
    dp, dl = p2 - p1, math.radians(lon2 - lon1)
    h = math.sin(dp / 2) ** 2 + math.cos(p1) * math.cos(p2) * math.sin(dl / 2) ** 2
    return 2 * R * math.asin(math.sqrt(h))


def safe_int(val: object) -> int:
    try:
        n = int(float(str(val or '0').strip()))
        return max(0, n)
    except Exception:
        return 0


def fetch_epd_ev_stations() -> list[list]:
    features = []
    offset = 0
    page_size = 500
    while True:
        params = urllib.parse.urlencode(
            {
                'where': '1=1',
                'outFields': '*',
                'outSR': '4326',
                'resultOffset': str(offset),
                'resultRecordCount': str(page_size),
                'f': 'json',
            }
        )
        data = json.loads(http_get(f'{EPD_EV_QUERY_URL}?{params}').decode('utf-8'))
        batch = data.get('features') or []
        features.extend(batch)
        if len(batch) < page_size and not data.get('exceededTransferLimit'):
            break
        offset += len(batch)
        if not batch:
            break

    by_key: dict[tuple[str, int, int], dict] = {}
    for feat in features:
        attrs = feat.get('attributes') or {}
        geom = feat.get('geometry') or {}
        lon = geom.get('x')
        lat = geom.get('y')
        if not isinstance(lat, (int, float)) or not isinstance(lon, (int, float)):
            continue
        if not (22.13 <= lat <= 22.58 and 113.8 <= lon <= 114.46):
            continue

        name_tc = re.sub(
            r'\s*\([^)]*(?:LIMITED|有限公司|管理)[^)]*\)\s*',
            '',
            str(attrs.get('LOCATION_TC') or attrs.get('LOCATION_EN') or '').strip(),
            flags=re.I,
        ).strip()
        if not name_tc:
            continue
        dist_tc = str(attrs.get('NAME_OF_DISTRICT_COUNCIL_DISTRICT_TC') or '').strip()
        addr_tc = str(attrs.get('ADDRESS_TC') or '').strip()

        std_n = sum(
            safe_int(v) for k, v in attrs.items() if k.startswith('STANDARD_') and k.endswith('_no')
        )
        med_n = sum(
            safe_int(v) for k, v in attrs.items() if k.startswith('MEDIUM_') and k.endswith('_no')
        )
        fast_n = sum(
            safe_int(v)
            for k, v in attrs.items()
            if (k.startswith('QUICK_') or k.startswith('FAST_')) and k.endswith('_no')
        )
        if std_n + med_n + fast_n <= 0:
            med_n = 1

        k = (name_tc.lower(), round(lat * 1000), round(lon * 1000))
        if k in by_key:
            by_key[k]['std'] += std_n
            by_key[k]['med'] += med_n
            by_key[k]['fast'] += fast_n
        else:
            by_key[k] = {
                'id': f"ev-{attrs.get('OBJECTID') or len(by_key) + 1}",
                'name': name_tc,
                'district': dist_tc,
                'addr': addr_tc[:60],
                'lat': round(float(lat), 6),
                'lon': round(float(lon), 6),
                'std': std_n,
                'med': med_n,
                'fast': fast_n,
            }

    rows = sorted(by_key.values(), key=lambda r: (r['district'], r['name']))
    return [
        [r['id'], r['name'], r['district'], r['addr'], r['lat'], r['lon'], r['std'], r['med'], r['fast']]
        for r in rows
    ]


def load_meter_coords() -> list[tuple[float, float]]:
    txt = http_get(TD_METER_CSV_URL, timeout=45).decode('utf-8-sig')
    lines = txt.splitlines()
    hdr_idx = next(
        i for i, l in enumerate(lines[:15]) if 'parkingspaceid' in l.lower() and 'latitude' in l.lower()
    )
    reader = csv.DictReader(lines[hdr_idx:])
    pts = []
    for row in reader:
        vt = (row.get('VehicleType') or 'A').strip().upper()
        if vt not in ('A', 'P', ''):
            continue
        try:
            lat = float(row['Latitude'])
            lon = float(row['Longitude'])
            if 22.13 <= lat <= 22.58 and 113.8 <= lon <= 114.46:
                pts.append((lat, lon))
        except Exception:
            continue
    return pts


def build_public_toilets(csv_path: str | None, meter_pts: list[tuple[float, float]]) -> list[list]:
    if csv_path and Path(csv_path).exists():
        text = Path(csv_path).read_text(encoding='utf-8-sig')
    else:
        blob = http_get(IGEOCOM_CSV_ZIP_URL)
        with zipfile.ZipFile(io.BytesIO(blob)) as zf:
            member = next(n for n in zf.namelist() if n.lower().endswith('.csv'))
            text = zf.read(member).decode('utf-8-sig')

    # Spatial grid for fast nearest-meter lookup (~110m buckets)
    meter_grid: dict[tuple[int, int], list[tuple[float, float]]] = {}
    for mlat, mlon in meter_pts:
        gk = (int(mlat * 500), int(mlon * 500))
        meter_grid.setdefault(gk, []).append((mlat, mlon))

    def nearest_meter_m(lat: float, lon: float) -> int:
        gx, gy = int(lat * 500), int(lon * 500)
        best = 9999.0
        for dx in (-1, 0, 1):
            for dy in (-1, 0, 1):
                for mlat, mlon in meter_grid.get((gx + dx, gy + dy), ()):
                    d = haversine_m(lat, lon, mlat, mlon)
                    if d < best:
                        best = d
        return round(best) if best <= 150 else -1

    raw_rows = [r for r in csv.DictReader(io.StringIO(text)) if r.get('TYPE') == 'TOI']
    kept: list[dict] = []
    for r in raw_rows:
        zh = (r.get('CHINESENAME') or '').strip()
        site = (r.get('C_SITENAME') or '').strip()
        addr = (r.get('C_ADDRESS') or '').strip()
        district = (r.get('C_DISTRICT') or '').strip()

        # 過濾郊野燒烤場旱廁或重覆無名廁所，保留司機可到達之公廁／公園廁所
        if '燒烤場' in zh or '營地' in zh or '旱廁' in zh:
            continue
        try:
            lat, lon = hk80_to_wgs84(float(r['EASTING']), float(r['NORTHING']))
        except Exception:
            continue
        if not (22.13 <= lat <= 22.58 and 113.8 <= lon <= 114.46):
            continue

        label = zh
        if label in ('廁所', '公廁', '洗手間') and (site or addr):
            label = f"{site or addr}公廁"
        elif site and site not in label and len(label) <= 5:
            label = f"{site}{label}"

        if any(haversine_m(lat, lon, k['lat'], k['lon']) <= 45 for k in kept):
            continue

        nm = nearest_meter_m(lat, lon)
        kept.append(
            {
                'id': f"toi-{r['GEONAMEID']}",
                'name': label[:32],
                'district': district,
                'addr': (addr or site)[:44],
                'lat': round(lat, 6),
                'lon': round(lon, 6),
                'meter_m': nm,
            }
        )

    kept.sort(key=lambda x: (x['district'], x['name']))
    return [
        [k['id'], k['name'], k['district'], k['addr'], k['lat'], k['lon'], k['meter_m']]
        for k in kept
    ]


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument('--csv', help='本機 iGeoCOM_POI.csv 路徑')
    args = parser.parse_args()

    print('正在下載環保署全港公眾電動車充電站 (CSDI)...')
    ev_rows = fetch_epd_ev_stations()
    print(f'  -> 取得 {len(ev_rows)} 個充電站場地')

    print('正在下載運輸署咪錶座標並比對地政總署全港公廁...')
    meter_pts = load_meter_coords()
    toilet_rows = build_public_toilets(args.csv, meter_pts)
    near_meter_cnt = sum(1 for t in toilet_rows if 0 <= t[6] <= 80)
    print(f'  -> 取得 {len(toilet_rows)} 個司機可用公廁（其中 {near_meter_cnt} 個門口 80m 內有合法咪錶）')

    lines = [
        '/**',
        ' * 香港司機配套開放數據庫：環保署公眾充電站 + 地政總署公廁連最近咪錶距離 (js/driverPoisData.js)',
        ' *',
        ' * ⚠️ 自動產生檔案：python3 scripts/build_driver_pois.py',
        f' * 產生時間：{datetime.now().strftime("%Y-%m-%d %H:%M")}',
        f' * 1. EPD_EV_STATIONS ({len(ev_rows)} 場): [id, 名稱, 地區, 地址, lat, lon, 標準數, 中速數, 快充數]',
        f' * 2. HK_PUBLIC_TOILETS ({len(toilet_rows)} 個): [id, 名稱, 地區, 地址, lat, lon, 最近咪錶米數(-1=150m內無錶)]',
        ' */',
        '',
        'export const EPD_EV_STATIONS = [',
    ]
    for r in ev_rows:
        lines.append(f'  {json.dumps(r, ensure_ascii=False)},')
    lines.append('];')
    lines.append('')
    lines.append('export const HK_PUBLIC_TOILETS = [')
    for t in toilet_rows:
        lines.append(f'  {json.dumps(t, ensure_ascii=False)},')
    lines.append('];')
    lines.append('')

    OUT_JS.write_text('\n'.join(lines), encoding='utf-8')
    print(f'已寫入 {OUT_JS.relative_to(ROOT)} ({OUT_JS.stat().st_size // 1024} KB)')
    return 0


if __name__ == '__main__':
    sys.exit(main())
