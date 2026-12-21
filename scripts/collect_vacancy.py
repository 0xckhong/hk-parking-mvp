#!/usr/bin/env python3
"""
香港政府「資料一線通」私家車即時空位自動抓取腳本 (Phase 2)
- 供 GitHub Actions 每 30 分鐘定時執行（零第三方 pip 依賴，純 Python 3 標準庫，啟動僅需 ~2 秒）
- 嚴格透過環境變數讀取 SUPABASE_URL 與 SUPABASE_SERVICE_ROLE_KEY（絕不硬編碼或落入前端）
- 自動以香港時區 (Asia/Hong_Kong, UTC+8) 計算 day_of_week (0=星期日..6=星期六) 及 hour_slot (0..47)
- 僅寫入 vacancy_type == 'A' 且 vacancy >= 0 之真實數字紀錄，避免 -1 (無實數) 污染歷史平均數
- 每日凌晨時段自動觸發 cleanup_old_vacancy_snapshots(60) 清理超過 60 日舊紀錄，確保低於 Supabase 500MB 免費上限
"""

from __future__ import annotations

import csv
import io
import json
import os
import re
import sys
import tempfile
import time
import urllib.error
import urllib.request
import xml.etree.ElementTree as ET
from datetime import date, datetime, timedelta
from pathlib import Path
from zoneinfo import ZoneInfo

DATA_GOV_VACANCY_URL = (
    "https://api.data.gov.hk/v1/carpark-info-vacancy"
    "?data=vacancy&vehicleTypes=privateCar&lang=zh_TW"
)
TD_METER_SPACE_INFO_CSV_URL = (
    "https://resource.data.one.gov.hk/td/psiparkingspaces/spaceinfo/parkingspaces.csv"
)
TD_METER_OCCUPANCY_CSV_URL = (
    "https://resource.data.one.gov.hk/td/psiparkingspaces/occupancystatus/occupancystatus.csv"
)
ELEMENTS_OFFICIAL_PARKING_URL = (
    "https://www.elementshk.com/eng/elements/location/parking"
)
FESTIVAL_WALK_OFFICIAL_PARKING_URL = (
    "https://backend.festivalwalk.com.hk/api/parking/space"
)
HKSTP_OFFICIAL_VACANCY_URL = (
    "https://opendata.hkstp.org/carpark/v1/vacancy"
)
WKCDA_OFFICIAL_CARPARK_URL = (
    "https://openapi.westkowloon.hk/datagovhk/carpark"
)
WKCDA_TO_GOV_PARK_ID = {
    "CP001": "tdc17p1",   # 戲曲中心停車場
    "CP002": "tdc17p2",   # 西九藝術公園(E區)停車場
    "CP003": "tdc52p1",   # M+ 停車場 (西九文化區F區)
    "CP004": "tdc117p1",  # 香港故宮文化博物館(B區)停車場
    "CP005": "tdc17p3",   # 西閘露天 / 項目辦公室(A區)停車場
}
LCSD_EVENTS_XML_URL = "https://www.lcsd.gov.hk/datagovhk/event/events.xml"
LCSD_MAJOR_VENUE_MAP = {
    "1117413": ("hk_coliseum", "紅館（香港體育館）"),
    "3210299": ("qe_stadium", "伊利沙伯體育館（伊館）"),
    "50110014": ("hk_cultural_centre", "香港文化中心"),
    "50110015": ("hk_cultural_centre", "香港文化中心"),
    "50110016": ("hk_cultural_centre", "香港文化中心"),
}
HKT_TZ = ZoneInfo("Asia/Hong_Kong")
RETENTION_DAYS = 60
# 60 日約等於 9 個星期同日同時段樣本；超過 9 次後採用滾動衰減權重，確保反映最近 60 日車況且檔案永不膨脹
MAX_ROLLING_WEEKS = 9


def build_meter_cluster_id(district: str, street: str, section_or_sub: str) -> str:
    """
    與前端 js/meters.js `buildMeterClusterId` 100% 位元級一致之 FNV-1a 32-bit 路段群組 ID
    """
    raw = f"{(district or '').strip()}|{(street or '').strip()}|{(section_or_sub or '').strip()}"
    h = 2166136261
    for ch in raw:
        h ^= ord(ch)
        h = (h * 16777619) & 0xFFFFFFFF
    return f"meter-{h:08x}"


def compute_hkt_slot(dt_utc_or_aware: datetime) -> tuple[str, int, int]:
    """
    將時間轉換為香港時區 (UTC+8)，回傳 (captured_at_iso, day_of_week, hour_slot)
    - day_of_week: 0 = 星期日, 1 = 星期一, ..., 6 = 星期六 (與 PostgreSQL DOW 及前端 JS getDay() 一致)
    - hour_slot: 0..47 (每 30 分鐘一格，如 14:00 -> 28, 14:30 -> 29)
    """
    hkt_dt = dt_utc_or_aware.astimezone(HKT_TZ)
    day_of_week = (hkt_dt.weekday() + 1) % 7
    hour_slot = hkt_dt.hour * 2 + (1 if hkt_dt.minute >= 30 else 0)
    return hkt_dt.isoformat(timespec="seconds"), day_of_week, hour_slot


def extract_valid_rows(payload: dict, captured_at: str, day_of_week: int, hour_slot: int) -> list[dict]:
    """
    從政府私家車即時空位 JSON 提取有效實數紀錄 (vacancy_type == 'A' 且 vacancy >= 0)
    """
    results = payload.get("results")
    if not isinstance(results, list):
        return []

    rows = []
    seen_ids = set()

    for item in results:
        if not isinstance(item, dict):
            continue
        park_id = str(item.get("park_Id") or "").strip()
        if not park_id or park_id in seen_ids:
            continue

        pc_list = item.get("privateCar")
        if not isinstance(pc_list, list) or len(pc_list) == 0:
            continue

        pc = pc_list[0] if isinstance(pc_list[0], dict) else {}
        v_type = str(pc.get("vacancy_type") or "").strip().upper()
        raw_vac = pc.get("vacancy")

        if v_type != "A" or raw_vac is None or raw_vac == "":
            continue

        try:
            vac_num = int(raw_vac)
        except (ValueError, TypeError):
            continue

        # 過濾 -1 (開放但無實數) 或異常負數
        if vac_num < 0:
            continue

        seen_ids.add(park_id)
        rows.append(
            {
                "park_id": park_id,
                "captured_at": captured_at,
                "day_of_week": day_of_week,
                "hour_slot": hour_slot,
                "vacancy": vac_num,
            }
        )

    return rows


def fetch_json_with_retry(url: str, retries: int = 3, timeout: int = 20) -> dict:
    last_err = None
    for attempt in range(1, retries + 1):
        try:
            req = urllib.request.Request(
                url,
                headers={"User-Agent": "hk-parking-mvp-collector/1.0"},
            )
            with urllib.request.urlopen(req, timeout=timeout) as resp:
                return json.loads(resp.read().decode("utf-8"))
        except Exception as err:
            last_err = err
            if attempt < retries:
                time.sleep(2 * attempt)
    raise RuntimeError(f"拉取政府空位 API 失敗 ({retries} 次重試後): {last_err}")


def fetch_text_with_retry(url: str, retries: int = 3, timeout: int = 25) -> str:
    last_err = None
    for attempt in range(1, retries + 1):
        try:
            req = urllib.request.Request(
                url,
                headers={
                    "User-Agent": "hk-parking-mvp-collector/1.0",
                },
            )
            with urllib.request.urlopen(req, timeout=timeout) as resp:
                raw_bytes = resp.read()
                return raw_bytes.decode("utf-8-sig", errors="replace")
        except Exception as exc:
            last_err = exc
            print(f"[Retry {attempt}/{retries}] 拉取 {url} 失敗: {exc}", file=sys.stderr)
            if attempt < retries:
                time.sleep(2 * attempt)
    raise RuntimeError(f"無法拉取 CSV ({url}): {last_err}")


def _parse_count_token_detail(raw_text: str) -> tuple[int, str, bool] | None:
    clean = re.sub(r"<[^>]+>", "", str(raw_text or "")).strip()
    if not clean:
        return None
    if re.search(r"full|滿", clean, re.I):
        return (0, "0", False)
    m = re.match(r"^(\d+)(\+)?$", clean)
    if not m:
        return None
    val = int(m.group(1))
    if val < 0:
        return None
    is_plus = bool(m.group(2))
    return (val, f"{val}+" if is_plus else str(val), is_plus)


def _parse_elements_count_token(raw_text: str) -> int | None:
    parsed = _parse_count_token_detail(raw_text)
    return parsed[0] if parsed else None


def _normalize_timestamp_str(raw_ts: str | None, fallback_iso: str) -> str:
    txt = str(raw_ts or "").strip()
    if not txt:
        return fallback_iso.replace("T", " ")[:19]
    # ISO e.g. "+2026-12-20T00:10:51+08:00" or "2026-12-20T00:10:51+08:00"
    m_iso = re.match(r"^\+?(\d{4}-\d{2}-\d{2})[T ](\d{2}:\d{2}:\d{2})", txt)
    if m_iso:
        return f"{m_iso.group(1)} {m_iso.group(2)}"
    # WKCDA e.g. "20/12/2026 00:14:33.000000"
    m_dmy = re.match(r"^(\d{2})/(\d{2})/(\d{4})\s+(\d{2}:\d{2}:\d{2})", txt)
    if m_dmy:
        return f"{m_dmy.group(3)}-{m_dmy.group(2)}-{m_dmy.group(1)} {m_dmy.group(4)}"
    return fallback_iso.replace("T", " ")[:19]


def parse_elements_official_rows(
    html_text: str,
    captured_at: str,
    day_of_week: int,
    hour_slot: int,
) -> tuple[list[dict], dict[str, dict]]:
    """
    從圓方官網公開停車場頁提取獨立嘅「北場 (tdc8p10-north)」與「南場 (tdc8p10-south)」實時空位，
    補齊政府 data.gov.hk 僅報合併總數 (tdc8p10) 嘅缺口。
    """
    if not html_text:
        return [], {}
    rows: list[dict] = []
    snapshots: dict[str, dict] = {}
    last_upd = _normalize_timestamp_str("", captured_at)
    for side, park_id, label in (
        ("north", "tdc8p10-north", "官方北場快照"),
        ("south", "tdc8p10-south", "官方南場快照"),
    ):
        m = re.search(
            rf"car-park-info__wrapper\s+{side}\b[\s\S]*?<h2>\s*([^<]+?)\s*</h2>",
            html_text,
            re.I,
        )
        if not m:
            continue
        parsed = _parse_count_token_detail(m.group(1))
        if parsed is None:
            continue
        vac_num, main_val, is_plus = parsed
        rows.append(
            {
                "park_id": park_id,
                "captured_at": captured_at,
                "day_of_week": day_of_week,
                "hour_slot": hour_slot,
                "vacancy": vac_num,
            }
        )
        snapshots[park_id] = {
            "vacancy": vac_num,
            "mainValue": main_val,
            "isPlus": is_plus,
            "sourceLabel": label,
            "lastUpdate": last_upd,
            "mode": "override",
        }
    return rows, snapshots


def collect_elements_official_rows(
    captured_at: str,
    day_of_week: int,
    hour_slot: int,
) -> tuple[list[dict], dict[str, dict]]:
    html_text = fetch_text_with_retry(ELEMENTS_OFFICIAL_PARKING_URL, retries=2, timeout=12)
    return parse_elements_official_rows(html_text, captured_at, day_of_week, hour_slot)


def parse_festival_walk_official_rows(
    payload: dict,
    captured_at: str,
    day_of_week: int,
    hour_slot: int,
) -> tuple[list[dict], dict[str, dict]]:
    """
    從又一城官網公開 JSON API 提取即時車位及充電位 (official-festival-walk)
    範例: {"data":{"last_updated":"+2026-12-20T00:10:51+08:00","lot":"100+","ev-fast":2,"tesla":0,"ev":29}}
    """
    data = payload.get("data") if isinstance(payload, dict) else None
    if not isinstance(data, dict):
        return [], {}
    parsed = _parse_count_token_detail(data.get("lot"))
    if parsed is None:
        return [], {}
    vac_num, main_val, is_plus = parsed
    last_upd = _normalize_timestamp_str(data.get("last_updated"), captured_at)

    def _opt_int(key: str) -> int | None:
        raw = data.get(key)
        if raw is None or raw == "":
            return None
        try:
            n = int(raw)
            return n if n >= 0 else None
        except (ValueError, TypeError):
            return None

    snap_entry: dict = {
        "vacancy": vac_num,
        "mainValue": main_val,
        "isPlus": is_plus,
        "sourceLabel": "又一城官方快照",
        "lastUpdate": last_upd,
        "mode": "override",
    }
    ev_fast = _opt_int("ev-fast")
    tesla = _opt_int("tesla")
    ev_med = _opt_int("ev")
    if ev_fast is not None:
        snap_entry["evFast"] = ev_fast
    if tesla is not None:
        snap_entry["tesla"] = tesla
    if ev_med is not None:
        snap_entry["evMed"] = ev_med

    row = {
        "park_id": "official-festival-walk",
        "captured_at": captured_at,
        "day_of_week": day_of_week,
        "hour_slot": hour_slot,
        "vacancy": vac_num,
    }
    return [row], {"official-festival-walk": snap_entry}


def collect_festival_walk_official_rows(
    captured_at: str,
    day_of_week: int,
    hour_slot: int,
) -> tuple[list[dict], dict[str, dict]]:
    payload = fetch_json_with_retry(FESTIVAL_WALK_OFFICIAL_PARKING_URL, retries=2, timeout=12)
    return parse_festival_walk_official_rows(payload, captured_at, day_of_week, hour_slot)


def parse_hkstp_official_rows(
    payload: dict,
    captured_at: str,
    day_of_week: int,
    hour_slot: int,
) -> tuple[list[dict], dict[str, dict]]:
    """
    從香港科學園 HKSTP 官方 Open API 提取政府 API 缺漏嘅 P4 停車場 (hkstp-p4) 即時空位。
    (P1/P2/P3 已在 data.gov.hk 即時提供，此處專注補漏 P4)
    """
    values = payload.get("value") if isinstance(payload, dict) else None
    if not isinstance(values, list):
        return [], {}
    last_upd = _normalize_timestamp_str("", captured_at)
    rows: list[dict] = []
    snapshots: dict[str, dict] = {}
    for item in values:
        if not isinstance(item, dict):
            continue
        cp_code = str(item.get("carpark") or "").strip().upper()
        if cp_code != "P4":
            continue
        pc = item.get("privateCar")
        raw_vac = pc.get("vacancy") if isinstance(pc, dict) else None
        try:
            vac_num = int(raw_vac)
        except (ValueError, TypeError):
            continue
        if vac_num < 0:
            continue
        rows.append(
            {
                "park_id": "hkstp-p4",
                "captured_at": captured_at,
                "day_of_week": day_of_week,
                "hour_slot": hour_slot,
                "vacancy": vac_num,
            }
        )
        snapshots["hkstp-p4"] = {
            "vacancy": vac_num,
            "mainValue": str(vac_num),
            "isPlus": False,
            "sourceLabel": "科學園官方",
            "lastUpdate": last_upd,
            "mode": "override",
        }
    return rows, snapshots


def collect_hkstp_official_rows(
    captured_at: str,
    day_of_week: int,
    hour_slot: int,
) -> tuple[list[dict], dict[str, dict]]:
    payload = fetch_json_with_retry(HKSTP_OFFICIAL_VACANCY_URL, retries=2, timeout=12)
    return parse_hkstp_official_rows(payload, captured_at, day_of_week, hour_slot)


def parse_wkcda_official_rows(
    payload: dict,
    captured_at: str,
    day_of_week: int,
    hour_slot: int,
    gov_valid_ids: set[str] | None = None,
) -> tuple[list[dict], dict[str, dict]]:
    """
    從西九文化區管理局 (WKCDA) 官方 Open API 提取 5 個停車場即時空位：
    重點修復政府 data.gov.hk 經常錯報 M+ 停車場 (tdc52p1) 為「C / 暫停開放」之問題。
    為免將深夜已關門（如故宮 B 區 23:00 後）之 0 位誤當開放爆滿：
    - 若該場已存在於政府有效名單 (gov_valid_ids)，採用 WKCDA 最新數字；
    - 若政府報為關閉/缺漏，僅在 WKCDA 實報 vacancy > 0 時才寫入（例如 M+ 實報 135 位）。
    """
    carparks = payload.get("carParks") if isinstance(payload, dict) else None
    if not isinstance(carparks, list):
        return [], {}
    gov_set = gov_valid_ids if gov_valid_ids is not None else set()
    rows: list[dict] = []
    snapshots: dict[str, dict] = {}
    for cp in carparks:
        if not isinstance(cp, dict):
            continue
        wk_id = str(cp.get("id") or "").strip().upper()
        gov_pid = WKCDA_TO_GOV_PARK_ID.get(wk_id)
        if not gov_pid:
            continue
        open_status = str(cp.get("openingStatus") or "").strip().upper()
        if open_status and open_status != "OPEN":
            continue
        vac_list = cp.get("vacancies")
        if not isinstance(vac_list, list):
            continue
        pc_entry = next(
            (v for v in vac_list if isinstance(v, dict) and str(v.get("vehicleType") or "").upper() == "P"),
            None,
        )
        if not pc_entry:
            continue
        try:
            vac_num = int(pc_entry.get("hourly"))
        except (ValueError, TypeError):
            continue
        if vac_num < 0:
            continue
        if gov_pid not in gov_set and vac_num == 0:
            # 政府報 CLOSED 且官網報 0，屬正常深夜休場，不寫入歷史統計以免污染滿座率
            continue
        last_upd = _normalize_timestamp_str(pc_entry.get("timestamp"), captured_at)
        rows.append(
            {
                "park_id": gov_pid,
                "captured_at": captured_at,
                "day_of_week": day_of_week,
                "hour_slot": hour_slot,
                "vacancy": vac_num,
            }
        )
        snapshots[gov_pid] = {
            "vacancy": vac_num,
            "mainValue": str(vac_num),
            "isPlus": False,
            "sourceLabel": "西九官方",
            "lastUpdate": last_upd,
            "mode": "heal_or_fresher",
        }
    return rows, snapshots


def collect_wkcda_official_rows(
    captured_at: str,
    day_of_week: int,
    hour_slot: int,
    gov_valid_ids: set[str] | None = None,
) -> tuple[list[dict], dict[str, dict]]:
    payload = fetch_json_with_retry(WKCDA_OFFICIAL_CARPARK_URL, retries=2, timeout=12)
    return parse_wkcda_official_rows(payload, captured_at, day_of_week, hour_slot, gov_valid_ids)


def merge_carpark_rows_dedup(base_rows: list[dict], extra_rows: list[dict]) -> list[dict]:
    """
    以 park_id 合併車場列，確保每個 park_id 在同一次 30 分鐘採集中只計入 1 次（後加入嘅官方實時數據可覆蓋過時政府紀錄）。
    """
    by_id: dict[str, dict] = {}
    for r in base_rows:
        pid = r.get("park_id")
        if pid:
            by_id[pid] = r
    for r in extra_rows:
        pid = r.get("park_id")
        if pid:
            by_id[pid] = r
    return list(by_id.values())


def _expand_lcsd_predate_dates(predate_text: str, start_date: date, end_date: date) -> tuple[list[str], list[str]]:
    """
    從康文署 predateC 字串解析出具體演出日期 (YYYY-MM-DD) 與開騷時間 (HH:MM)
    支援格式：
    - 20-21/2/2027 (六至日) 20:15
    - 25/12/2026 (五) 20:00
    - 28/12/2026-2/1/2027 20:15
    - 10,12,15/01/2027 19:30
    """
    txt = str(predate_text or "")
    matched_dates: set[date] = set()
    times = sorted(set(re.findall(r"\b([01]?\d|2[0-3]):([0-5]\d)\b", txt)))
    time_strs = [f"{int(h):02d}:{m}" for h, m in times][:4]

    # 1. 跨月範圍如 28/12/2026-2/1/2027
    for m in re.finditer(r"(\d{1,2})/(\d{1,2})/(\d{4})\s*[-–至]\s*(\d{1,2})/(\d{1,2})/(\d{4})", txt):
        try:
            d1 = date(int(m.group(3)), int(m.group(2)), int(m.group(1)))
            d2 = date(int(m.group(6)), int(m.group(5)), int(m.group(4)))
            if d1 <= d2 and (d2 - d1).days <= 45:
                cur = d1
                while cur <= d2:
                    if start_date <= cur <= end_date:
                        matched_dates.add(cur)
                    cur += timedelta(days=1)
        except ValueError:
            pass

    # 2. 同月多日範圍或逗號分隔如 20-21/2/2027 或 10,12/01/2027 或單日 25/12/2026
    for m in re.finditer(r"(\d{1,2}(?:\s*[-–,、]\s*\d{1,2})*)/(\d{1,2})/(\d{4})", txt):
        day_expr, month_s, year_s = m.group(1), m.group(2), m.group(3)
        try:
            month_i, year_i = int(month_s), int(year_s)
        except ValueError:
            continue
        for seg in re.split(r"[,、]", day_expr):
            seg = seg.strip()
            if not seg:
                continue
            rm = re.match(r"^(\d{1,2})\s*[-–]\s*(\d{1,2})$", seg)
            if rm:
                d_start, d_end = int(rm.group(1)), int(rm.group(2))
                if d_start <= d_end and d_end - d_start <= 31:
                    for day_i in range(d_start, d_end + 1):
                        try:
                            d = date(year_i, month_i, day_i)
                            if start_date <= d <= end_date:
                                matched_dates.add(d)
                        except ValueError:
                            pass
            elif seg.isdigit():
                try:
                    d = date(year_i, month_i, int(seg))
                    if start_date <= d <= end_date:
                        matched_dates.add(d)
                except ValueError:
                    pass

    return sorted(d.isoformat() for d in matched_dates), time_strs


def parse_lcsd_major_venue_events(xml_text: str, today_hkt: date, lookahead_days: int = 21) -> list[dict]:
    """
    解析康文署官方節目 XML (events.xml)，擷取未來 21 日內紅館／伊館／文化中心演出排期，
    供前端於車主前往相關場館周邊時主動提示「大型活動爆場預警」。
    """
    if not xml_text:
        return []
    root = ET.fromstring(xml_text.encode("utf-8"))
    end_date = today_hkt + timedelta(days=lookahead_days)
    items: list[dict] = []
    seen: set[tuple[str, str]] = set()

    for ev in root.findall("event"):
        vid = (ev.findtext("venueid") or "").strip()
        venue_info = LCSD_MAJOR_VENUE_MAP.get(vid)
        if not venue_info:
            continue
        venue_key, venue_name = venue_info
        title = (ev.findtext("titlec") or ev.findtext("titlee") or "").strip()
        predate = (ev.findtext("predateC") or ev.findtext("predateE") or "").strip()
        if not title or not predate:
            continue

        dates, times = _expand_lcsd_predate_dates(predate, today_hkt, end_date)
        if not dates:
            continue

        dedup_key = (venue_key, title)
        if dedup_key in seen:
            continue
        seen.add(dedup_key)

        items.append(
            {
                "venueKey": venue_key,
                "venueName": venue_name,
                "title": title[:60],
                "dates": dates,
                "times": times,
                "source": "LCSD 康文署官方節目表",
            }
        )

    items.sort(key=lambda x: (x["dates"][0], x["venueKey"]))
    return items


def refresh_events_schedule_file(stats_dir: Path | None, captured_at: str, today_hkt: date, force: bool = False) -> list[dict]:
    """
    每隔約 6 小時（或檔案不存在時）從康文署官方 Open Data 更新大型場館活動表 events_schedule.json。
    """
    out_file = stats_dir / "events_schedule.json" if stats_dir else None
    if not force and out_file and out_file.exists():
        try:
            existing = json.loads(out_file.read_text(encoding="utf-8"))
            upd = str(existing.get("updatedAt") or "")
            if upd:
                age_sec = (datetime.fromisoformat(captured_at) - datetime.fromisoformat(upd)).total_seconds()
                if 0 <= age_sec < 6 * 3600 and isinstance(existing.get("events"), list):
                    return existing["events"]
        except Exception:
            pass

    xml_text = fetch_text_with_retry(LCSD_EVENTS_XML_URL, retries=2, timeout=20)
    events = parse_lcsd_major_venue_events(xml_text, today_hkt, lookahead_days=21)
    if out_file:
        stats_dir.mkdir(parents=True, exist_ok=True)
        payload = {
            "updatedAt": captured_at,
            "lookaheadDays": 21,
            "events": events,
        }
        out_file.write_text(
            json.dumps(payload, ensure_ascii=False, separators=(",", ":")),
            encoding="utf-8",
        )
    return events


def write_official_live_snapshot(
    stats_dir: Path,
    entries: dict[str, dict],
    captured_at: str,
) -> None:
    """
    將非 CORS 官方公開數據（科學園 P4、西九文化區 M+ 等）及後備快照寫入 parking-stats/live_official_snapshot.json，
    供前端透過 raw.githubusercontent.com (CORS=*) 零成本讀取最新官方空位。
    """
    stats_dir.mkdir(parents=True, exist_ok=True)
    snap_file = stats_dir / "live_official_snapshot.json"
    merged_entries: dict[str, dict] = {}
    if snap_file.exists():
        try:
            old = json.loads(snap_file.read_text(encoding="utf-8"))
            if isinstance(old, dict) and isinstance(old.get("entries"), dict):
                merged_entries.update(old["entries"])
        except Exception:
            pass
    merged_entries.update(entries)
    payload = {
        "updatedAt": captured_at,
        "entries": merged_entries,
    }
    snap_file.write_text(
        json.dumps(payload, ensure_ascii=False, separators=(",", ":")),
        encoding="utf-8",
    )


def parse_meter_space_index_csv(csv_text: str) -> dict[str, str]:
    """
    解析 parkingspaces.csv，建立 ParkingSpaceId -> meter-<fnv32> 路段群組索引（僅保留私家車可用 A / P 錶位）
    """
    lines = csv_text.splitlines()
    header_idx = -1
    col_map: dict[str, int] = {}

    for idx in range(min(15, len(lines))):
        low = lines[idx].lower()
        if "parkingspaceid" in low and "latitude" in low:
            header_idx = idx
            header_cols = next(csv.reader([lines[idx]]))
            for c_i, h_name in enumerate(header_cols):
                col_map[h_name.lstrip("\ufeff").strip().lower()] = c_i
            break

    if header_idx == -1:
        return {}

    idx_space = col_map.get("parkingspaceid")
    idx_dist = col_map.get("district_tc", col_map.get("district"))
    idx_sub = col_map.get("subdistrict_tc", col_map.get("subdistrict"))
    idx_street = col_map.get("street_tc", col_map.get("street"))
    idx_sec = col_map.get("sectionofstreet_tc", col_map.get("sectionofstreet"))
    idx_lat = col_map.get("latitude")
    idx_lon = col_map.get("longitude")
    idx_veh = col_map.get("vehicletype")

    if idx_space is None or idx_lat is None or idx_lon is None:
        return {}

    space_to_cluster: dict[str, str] = {}
    reader = csv.reader(lines[header_idx + 1 :])
    for cols in reader:
        if not cols or len(cols) <= max(idx_space, idx_lat, idx_lon):
            continue
        space_id = cols[idx_space].strip()
        if not space_id:
            continue

        veh = (cols[idx_veh].strip().upper() if idx_veh is not None and idx_veh < len(cols) else "A") or "A"
        if veh not in ("A", "P"):
            continue

        try:
            lat = float(cols[idx_lat])
            lon = float(cols[idx_lon])
        except (ValueError, TypeError):
            continue

        if not (22.13 <= lat <= 22.58 and 113.8 <= lon <= 114.46):
            continue

        dist = cols[idx_dist].strip() if idx_dist is not None and idx_dist < len(cols) else ""
        sub = cols[idx_sub].strip() if idx_sub is not None and idx_sub < len(cols) else ""
        street = (cols[idx_street].strip() if idx_street is not None and idx_street < len(cols) else "") or "路邊咪錶"
        sec = cols[idx_sec].strip() if idx_sec is not None and idx_sec < len(cols) else ""

        cid = build_meter_cluster_id(dist, street, sec or sub)
        space_to_cluster[space_id] = cid

    return space_to_cluster


def collect_street_meter_cluster_rows(
    stats_dir: Path | None,
    captured_at: str,
    day_of_week: int,
    hour_slot: int,
) -> list[dict]:
    """
    拉取全港新式路邊咪錶毫米波雷達即時佔用 CSV，聚合成 ~1,400 組街道群組之即時吉錶數。
    靜態錶位索引快取於 stats_dir/meter_index.json，並於每日凌晨自動刷新。
    """
    index_file = stats_dir / "meter_index.json" if stats_dir else None
    space_to_cluster: dict[str, str] = {}

    refresh_static_index = hour_slot in (6, 7)
    if index_file and index_file.exists() and not refresh_static_index:
        try:
            loaded = json.loads(index_file.read_text(encoding="utf-8"))
            if isinstance(loaded, dict) and len(loaded) > 1000:
                space_to_cluster = loaded
        except Exception:
            space_to_cluster = {}

    if not space_to_cluster:
        space_csv = fetch_text_with_retry(TD_METER_SPACE_INFO_CSV_URL)
        space_to_cluster = parse_meter_space_index_csv(space_csv)
        if index_file and space_to_cluster:
            stats_dir.mkdir(parents=True, exist_ok=True)
            index_file.write_text(
                json.dumps(space_to_cluster, ensure_ascii=False, separators=(",", ":")),
                encoding="utf-8",
            )

    if not space_to_cluster:
        return []

    occ_csv = fetch_text_with_retry(TD_METER_OCCUPANCY_CSV_URL)
    occ_lines = occ_csv.splitlines()
    start_idx = 0
    for i in range(min(10, len(occ_lines))):
        if "parkingspaceid" in occ_lines[i].lower():
            start_idx = i + 1
            break

    cluster_active: dict[str, int] = {}
    cluster_vacant: dict[str, int] = {}

    for line in occ_lines[start_idx:]:
        if not line:
            continue
        parts = line.split(",")
        if len(parts) < 3:
            continue
        sid = parts[0].strip()
        cid = space_to_cluster.get(sid)
        if not cid:
            continue

        m_status = parts[1].strip().upper()
        occ_status = parts[2].strip().upper()
        is_normal = m_status == "N" or (m_status not in ("NU", "NA", ""))
        if not is_normal or occ_status not in ("V", "O"):
            continue

        cluster_active[cid] = cluster_active.get(cid, 0) + 1
        if occ_status == "V":
            cluster_vacant[cid] = cluster_vacant.get(cid, 0) + 1

    meter_rows = []
    for cid, active_cnt in cluster_active.items():
        if active_cnt <= 0:
            continue
        meter_rows.append(
            {
                "park_id": cid,
                "captured_at": captured_at,
                "day_of_week": day_of_week,
                "hour_slot": hour_slot,
                "vacancy": cluster_vacant.get(cid, 0),
            }
        )
    return meter_rows


def supabase_post(supabase_url: str, service_key: str, path: str, body_obj, extra_headers: dict | None = None):
    url = f"{supabase_url.rstrip('/')}{path}"
    data = json.dumps(body_obj).encode("utf-8")
    headers = {
        "apikey": service_key,
        "Authorization": f"Bearer {service_key}",
        "Content-Type": "application/json",
    }
    if extra_headers:
        headers.update(extra_headers)

    req = urllib.request.Request(url, data=data, headers=headers, method="POST")
    try:
        with urllib.request.urlopen(req, timeout=25) as resp:
            raw = resp.read().decode("utf-8").strip()
            return json.loads(raw) if raw else None
    except urllib.error.HTTPError as http_err:
        err_body = http_err.read().decode("utf-8", errors="replace")
        raise RuntimeError(f"Supabase HTTP {http_err.code} ({path}): {err_body}") from http_err


def update_github_rolling_stats(
    stats_dir: Path,
    rows: list[dict],
    captured_at: str,
    day_of_week: int,
    hour_slot: int,
) -> int:
    """
    純 GitHub 零資料庫模式：
    將當次有效實數快照更新至 stats_day_{0..6}.json（按星期幾分檔，單檔僅 ~50-200KB）。
    每格紀錄格式為 [sample_count, sum_vacancy, full_count]，超過 MAX_ROLLING_WEEKS (9周 ≈ 63日) 自動滾動衰減。
    """
    stats_dir.mkdir(parents=True, exist_ok=True)
    day_file = stats_dir / f"stats_day_{day_of_week}.json"

    day_data = {
        "dayOfWeek": day_of_week,
        "updatedAt": captured_at,
        "maxWindowWeeks": MAX_ROLLING_WEEKS,
        "slots": {},
    }
    if day_file.exists():
        try:
            loaded = json.loads(day_file.read_text(encoding="utf-8"))
            if isinstance(loaded, dict) and isinstance(loaded.get("slots"), dict):
                day_data = loaded
        except Exception as exc:
            print(f"警告：讀取舊 {day_file.name} 失敗，將重新初始化 ({exc})", file=sys.stderr)

    slot_key = str(hour_slot)
    slot_map = day_data["slots"].get(slot_key)
    if not isinstance(slot_map, dict):
        slot_map = {}

    decay = (MAX_ROLLING_WEEKS - 1) / MAX_ROLLING_WEEKS
    updated_count = 0

    for r in rows:
        pid = r["park_id"]
        vac = int(r["vacancy"])
        is_full = 1.0 if vac == 0 else 0.0

        prev = slot_map.get(pid)
        if isinstance(prev, list) and len(prev) >= 3:
            prev_n = float(prev[0])
            prev_sum = float(prev[1])
            prev_full = float(prev[2])
            if prev_n < MAX_ROLLING_WEEKS:
                new_n = int(prev_n) + 1
                new_sum = round(prev_sum + vac, 2)
                new_full = round(prev_full + is_full, 3)
            else:
                new_n = MAX_ROLLING_WEEKS
                new_sum = round(prev_sum * decay + vac, 2)
                new_full = round(prev_full * decay + is_full, 3)
            slot_map[pid] = [new_n, new_sum, new_full]
        else:
            slot_map[pid] = [1, vac, int(is_full)]
        updated_count += 1

    day_data["dayOfWeek"] = day_of_week
    day_data["updatedAt"] = captured_at
    day_data["maxWindowWeeks"] = MAX_ROLLING_WEEKS
    day_data["slots"][slot_key] = slot_map

    day_file.write_text(
        json.dumps(day_data, ensure_ascii=False, separators=(",", ":")),
        encoding="utf-8",
    )

    meta_file = stats_dir / "meta.json"
    meta = {
        "firstCapturedAt": captured_at,
        "lastCapturedAt": captured_at,
        "totalRuns": 0,
        "lastDayOfWeek": day_of_week,
        "lastHourSlot": hour_slot,
        "lastParkCount": updated_count,
    }
    if meta_file.exists():
        try:
            old_meta = json.loads(meta_file.read_text(encoding="utf-8"))
            if isinstance(old_meta, dict):
                meta["firstCapturedAt"] = old_meta.get("firstCapturedAt") or captured_at
                meta["totalRuns"] = int(old_meta.get("totalRuns") or 0)
        except Exception:
            pass

    meta["totalRuns"] += 1
    meta["lastCapturedAt"] = captured_at
    meta["lastDayOfWeek"] = day_of_week
    meta["lastHourSlot"] = hour_slot
    meta["lastParkCount"] = updated_count
    meta_file.write_text(
        json.dumps(meta, ensure_ascii=False, indent=2),
        encoding="utf-8",
    )

    readme_file = stats_dir / "README.md"
    if not readme_file.exists():
        readme_file.write_text(
            "# HK Parking Rolling Vacancy Stats (`parking-stats`)\n\n"
            "此分支由 GitHub Actions 每 30 分鐘自動更新全港停車場各星期及時段之滾動平均吉位與滿座機率（單一 Commit 快照，永不膨脹 Repo 體積）。\n",
            encoding="utf-8",
        )

    return updated_count


def run_self_test() -> int:
    # 驗證星期日 14:05 HKT -> day_of_week=0, hour_slot=28
    sample_dt = datetime(2026, 12, 13, 14, 5, 0, tzinfo=HKT_TZ)  # 2026-12-13 是星期日
    iso_str, dow, slot = compute_hkt_slot(sample_dt)
    assert dow == 0, f"Expected Sunday=0, got {dow}"
    assert slot == 28, f"Expected 14:05->slot 28, got {slot}"

    # 驗證過濾邏輯 (-1, C, B 不寫入；A 且 >= 0 正常寫入)
    mock_payload = {
        "results": [
            {"park_Id": "p_ok_full", "privateCar": [{"vacancy_type": "A", "vacancy": 0}]},
            {"park_Id": "p_ok_25", "privateCar": [{"vacancy_type": "A", "vacancy": 25}]},
            {"park_Id": "p_minus1", "privateCar": [{"vacancy_type": "A", "vacancy": -1}]},
            {"park_Id": "p_closed", "privateCar": [{"vacancy_type": "C", "vacancy": 0}]},
            {"park_Id": "p_type_b", "privateCar": [{"vacancy_type": "B", "vacancy": 1}]},
        ]
    }
    rows = extract_valid_rows(mock_payload, iso_str, dow, slot)
    assert len(rows) == 2, f"Expected 2 valid rows, got {len(rows)}"
    assert rows[0]["park_id"] == "p_ok_full" and rows[0]["vacancy"] == 0
    assert rows[1]["park_id"] == "p_ok_25" and rows[1]["vacancy"] == 25

    with tempfile.TemporaryDirectory() as tmp:
        tmp_path = Path(tmp)
        sample_cid = build_meter_cluster_id("深水埗", "海棠路", "高槐路")
        assert sample_cid.startswith("meter-") and len(sample_cid) == 14

        mock_space_csv = (
            "ParkingSpaceId,PoleId,District_tc,SubDistrict_tc,Street_tc,SectionOfStreet_tc,Latitude,Longitude,VehicleType\n"
            "S1,9716,深水埗,又一村,海棠路,高槐路,22.3338,114.1721,A\n"
            "S2,9716,深水埗,又一村,海棠路,高槐路,22.3339,114.1722,A\n"
            "S3,9717,深水埗,又一村,海棠路,高槐路,22.3340,114.1723,G\n"
        )
        idx_map = parse_meter_space_index_csv(mock_space_csv)
        assert len(idx_map) == 2 and idx_map["S1"] == sample_cid

        mock_elements_html = (
            '<div class="car-park-info__wrapper south "><h2>12</h2></div>'
            '<div class="car-park-info__wrapper north "><h2>99+</h2></div>'
        )
        el_rows, el_snaps = parse_elements_official_rows(mock_elements_html, iso_str, dow, slot)
        assert len(el_rows) == 2, f"Expected 2 ELEMENTS rows, got {len(el_rows)}"
        el_map = {r["park_id"]: r["vacancy"] for r in el_rows}
        assert el_map["tdc8p10-north"] == 99 and el_map["tdc8p10-south"] == 12
        assert el_snaps["tdc8p10-north"]["mainValue"] == "99+" and el_snaps["tdc8p10-north"]["isPlus"]

        mock_fw_payload = {
            "data": {
                "last_updated": "+2026-12-20T00:10:51+08:00",
                "lot": "100+",
                "ev-fast": 2,
                "tesla": 0,
                "ev": 29,
            }
        }
        fw_rows, fw_snaps = parse_festival_walk_official_rows(mock_fw_payload, iso_str, dow, slot)
        assert len(fw_rows) == 1 and fw_rows[0]["park_id"] == "official-festival-walk"
        assert fw_rows[0]["vacancy"] == 100
        assert fw_snaps["official-festival-walk"]["evFast"] == 2
        assert fw_snaps["official-festival-walk"]["lastUpdate"] == "2026-12-20 00:10:51"

        mock_hkstp_payload = {
            "value": [
                {"carpark": "P1", "privateCar": {"vacancy": 190}},
                {"carpark": "P4", "privateCar": {"vacancy": 42}},
            ]
        }
        hkstp_rows, hkstp_snaps = parse_hkstp_official_rows(mock_hkstp_payload, iso_str, dow, slot)
        assert len(hkstp_rows) == 1 and hkstp_rows[0]["park_id"] == "hkstp-p4" and hkstp_rows[0]["vacancy"] == 42
        assert hkstp_snaps["hkstp-p4"]["vacancy"] == 42

        mock_wkcda_payload = {
            "carParks": [
                {
                    "id": "CP003",
                    "openingStatus": "OPEN",
                    "vacancies": [{"vehicleType": "P", "hourly": 135, "timestamp": "20/12/2026 00:14:33.000000"}],
                },
                {
                    "id": "CP004",
                    "openingStatus": "OPEN",
                    "vacancies": [{"vehicleType": "P", "hourly": 0, "timestamp": "20/12/2026 00:14:33.000000"}],
                },
            ]
        }
        # 假設政府名單缺 CP003 (M+) 與 CP004 (故宮)：CP003 有 135 位應修復寫入，CP004 報 0 屬深夜關門不應誤寫
        wk_rows, wk_snaps = parse_wkcda_official_rows(mock_wkcda_payload, iso_str, dow, slot, gov_valid_ids=set())
        assert len(wk_rows) == 1 and wk_rows[0]["park_id"] == "tdc52p1" and wk_rows[0]["vacancy"] == 135
        assert wk_snaps["tdc52p1"]["lastUpdate"] == "2026-12-20 00:14:33"

        all_snaps = {**el_snaps, **fw_snaps, **hkstp_snaps, **wk_snaps}
        write_official_live_snapshot(tmp_path, all_snaps, iso_str)
        saved_snap = json.loads((tmp_path / "live_official_snapshot.json").read_text(encoding="utf-8"))
        assert saved_snap["entries"]["hkstp-p4"]["vacancy"] == 42
        assert saved_snap["entries"]["tdc52p1"]["vacancy"] == 135

        mock_lcsd_xml = (
            '<?xml version="1.0" encoding="UTF-8"?><events>'
            '<event id="1"><venueid>1117413</venueid><titlec><![CDATA[紅館跨年演唱會]]></titlec>'
            '<predateC><![CDATA[14-15/12/2026 (一至二) 20:15]]></predateC></event>'
            '<event id="2"><venueid>9999999</venueid><titlec><![CDATA[非目標場地]]></titlec>'
            '<predateC><![CDATA[14/12/2026 20:00]]></predateC></event>'
            '</events>'
        )
        ev_items = parse_lcsd_major_venue_events(mock_lcsd_xml, date(2026, 12, 13), lookahead_days=7)
        assert len(ev_items) == 1 and ev_items[0]["venueKey"] == "hk_coliseum"
        assert ev_items[0]["dates"] == ["2026-12-14", "2026-12-15"]
        assert ev_items[0]["times"] == ["20:15"]

        test_rows = merge_carpark_rows_dedup(
            rows,
            el_rows + fw_rows + hkstp_rows + wk_rows + [
                {"park_id": sample_cid, "captured_at": iso_str, "day_of_week": dow, "hour_slot": slot, "vacancy": 1}
            ],
        )
        for wk in range(12):
            update_github_rolling_stats(tmp_path, test_rows, iso_str, dow, slot)
        saved = json.loads((tmp_path / f"stats_day_{dow}.json").read_text(encoding="utf-8"))
        assert saved["slots"][str(slot)]["p_ok_full"][0] == MAX_ROLLING_WEEKS
        assert saved["slots"][str(slot)]["p_ok_full"][2] > 0
        assert round(saved["slots"][str(slot)]["p_ok_25"][1] / MAX_ROLLING_WEEKS) == 25
        assert saved["slots"][str(slot)][sample_cid][0] == MAX_ROLLING_WEEKS
        assert saved["slots"][str(slot)]["official-festival-walk"][0] == MAX_ROLLING_WEEKS
        assert saved["slots"][str(slot)]["hkstp-p4"][0] == MAX_ROLLING_WEEKS
        assert saved["slots"][str(slot)]["tdc52p1"][0] == MAX_ROLLING_WEEKS

    print(
        f"[SELF-TEST OK] HKT={iso_str}, day_of_week={dow}, hour_slot={slot}, "
        f"sample_meter_id={sample_cid}"
    )
    return 0


def _get_arg_value(flag: str) -> str:
    for idx, arg in enumerate(sys.argv):
        if arg == flag and idx + 1 < len(sys.argv):
            return sys.argv[idx + 1].strip()
        if arg.startswith(f"{flag}="):
            return arg.split("=", 1)[1].strip()
    return ""


def main() -> int:
    if "--self-test" in sys.argv:
        return run_self_test()

    supabase_url = os.environ.get("SUPABASE_URL", "").strip()
    service_key = os.environ.get("SUPABASE_SERVICE_ROLE_KEY", "").strip()
    stats_dir_str = _get_arg_value("--github-stats-dir")
    dry_run = "--dry-run" in sys.argv

    has_supabase = bool(supabase_url and service_key)
    has_github_stats = bool(stats_dir_str)

    if not dry_run and not has_supabase and not has_github_stats:
        print(
            "錯誤：未提供 --github-stats-dir 且缺少 SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY。",
            file=sys.stderr,
        )
        return 1

    now_hkt = datetime.now(HKT_TZ)
    captured_at, day_of_week, hour_slot = compute_hkt_slot(now_hkt)

    payload = fetch_json_with_retry(DATA_GOV_VACANCY_URL)
    gov_rows = extract_valid_rows(payload, captured_at, day_of_week, hour_slot)
    gov_valid_ids = {r["park_id"] for r in gov_rows}

    official_extra_rows: list[dict] = []
    official_snapshot_entries: dict[str, dict] = {}
    official_summary_parts: list[str] = []

    for source_name, collector_fn in (
        ("圓方官網南北場", lambda: collect_elements_official_rows(captured_at, day_of_week, hour_slot)),
        ("又一城官方API", lambda: collect_festival_walk_official_rows(captured_at, day_of_week, hour_slot)),
        ("科學園P4官方API", lambda: collect_hkstp_official_rows(captured_at, day_of_week, hour_slot)),
        ("西九文化區官方API", lambda: collect_wkcda_official_rows(captured_at, day_of_week, hour_slot, gov_valid_ids)),
    ):
        try:
            src_rows, src_snaps = collector_fn()
            if src_rows:
                official_extra_rows.extend(src_rows)
            if src_snaps:
                official_snapshot_entries.update(src_snaps)
            official_summary_parts.append(f"{source_name}:{len(src_rows)}")
        except Exception as exc:
            print(f"警告：拉取{source_name}實時空位暫時略過 ({exc})", file=sys.stderr)
            official_summary_parts.append(f"{source_name}:0")

    carpark_rows = merge_carpark_rows_dedup(gov_rows, official_extra_rows)

    meter_rows: list[dict] = []
    if has_github_stats or dry_run:
        try:
            meter_rows = collect_street_meter_cluster_rows(
                Path(stats_dir_str) if has_github_stats else None,
                captured_at,
                day_of_week,
                hour_slot,
            )
        except Exception as exc:
            print(f"警告：拉取新式路邊咪錶雷達 CSV 暫時略過 ({exc})", file=sys.stderr)

    print(
        f"[{captured_at}] HKT 星期({day_of_week}) 時段格({hour_slot}/47)："
        f"擷取 {len(carpark_rows)} 個車場（官方直連 {' / '.join(official_summary_parts)}）+ {len(meter_rows)} 組路邊咪錶路段快照。"
    )

    if dry_run:
        ev_preview: list[dict] = []
        try:
            ev_preview = refresh_events_schedule_file(None, captured_at, now_hkt.date(), force=True)
        except Exception as exc:
            print(f"警告：拉取康文署大型場館活動表略過 ({exc})", file=sys.stderr)
        print("[DRY-RUN] 車場樣本：", json.dumps(carpark_rows[:2], ensure_ascii=False))
        print("[DRY-RUN] 官方直連樣本：", json.dumps(official_extra_rows, ensure_ascii=False))
        print("[DRY-RUN] 官方快照鍵：", sorted(official_snapshot_entries.keys()))
        print(f"[DRY-RUN] 未來21日大型場館活動數：{len(ev_preview)}，樣本：", json.dumps(ev_preview[:3], ensure_ascii=False))
        print("[DRY-RUN] 咪錶樣本：", json.dumps(meter_rows[:2], ensure_ascii=False))
        return 0

    combined_stats_rows = carpark_rows + meter_rows
    if has_github_stats and combined_stats_rows:
        stats_path = Path(stats_dir_str)
        cnt = update_github_rolling_stats(
            stats_path, combined_stats_rows, captured_at, day_of_week, hour_slot
        )
        if official_snapshot_entries:
            write_official_live_snapshot(stats_path, official_snapshot_entries, captured_at)
        ev_cnt = 0
        try:
            ev_list = refresh_events_schedule_file(stats_path, captured_at, now_hkt.date(), force=False)
            ev_cnt = len(ev_list)
        except Exception as exc:
            print(f"警告：更新康文署大型場館活動表略過 ({exc})", file=sys.stderr)
        print(
            f"[GitHub Rolling Stats] 已更新 stats_day_{day_of_week}.json"
            f"（時段 {hour_slot}，合共 {cnt} 個車場及咪錶路段；官方快照 {len(official_snapshot_entries)} 項；場館活動 {ev_cnt} 項）。"
        )

    if has_supabase and carpark_rows:
        # 雙軌兼容：如有同時設定 Supabase Secrets，一併批次寫入原始快照
        supabase_post(
            supabase_url,
            service_key,
            "/rest/v1/vacancy_snapshots",
            carpark_rows,
            extra_headers={"Prefer": "return=minimal"},
        )
        print(f"成功批次寫入 {len(carpark_rows)} 筆紀錄至 Supabase vacancy_snapshots。")

        if hour_slot in (6, 7) or "--cleanup" in sys.argv:
            deleted = supabase_post(
                supabase_url,
                service_key,
                "/rest/v1/rpc/cleanup_old_vacancy_snapshots",
                {"p_retention_days": RETENTION_DAYS},
            )
            print(f"已執行 {RETENTION_DAYS} 日過期快照清理，共刪除舊紀錄數：{deleted}")

    return 0


if __name__ == "__main__":
    sys.exit(main())
