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
from datetime import datetime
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


def _parse_elements_count_token(raw_text: str) -> int | None:
    clean = re.sub(r"<[^>]+>", "", str(raw_text or "")).strip()
    if not clean:
        return None
    if re.search(r"full|滿", clean, re.I):
        return 0
    m = re.match(r"^(\d+)\+?$", clean)
    if not m:
        return None
    val = int(m.group(1))
    return val if val >= 0 else None


def parse_elements_official_rows(
    html_text: str,
    captured_at: str,
    day_of_week: int,
    hour_slot: int,
) -> list[dict]:
    """
    從圓方官網公開停車場頁提取獨立嘅「北場 (tdc8p10-north)」與「南場 (tdc8p10-south)」實時空位，
    補齊政府 data.gov.hk 僅報合併總數 (tdc8p10) 嘅缺口。
    """
    if not html_text:
        return []
    rows: list[dict] = []
    for side, park_id in (("north", "tdc8p10-north"), ("south", "tdc8p10-south")):
        m = re.search(
            rf"car-park-info__wrapper\s+{side}\b[\s\S]*?<h2>\s*([^<]+?)\s*</h2>",
            html_text,
            re.I,
        )
        if not m:
            continue
        vac_num = _parse_elements_count_token(m.group(1))
        if vac_num is None:
            continue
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


def collect_elements_official_rows(
    captured_at: str,
    day_of_week: int,
    hour_slot: int,
) -> list[dict]:
    html_text = fetch_text_with_retry(ELEMENTS_OFFICIAL_PARKING_URL, retries=2, timeout=12)
    return parse_elements_official_rows(html_text, captured_at, day_of_week, hour_slot)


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
        el_rows = parse_elements_official_rows(mock_elements_html, iso_str, dow, slot)
        assert len(el_rows) == 2, f"Expected 2 ELEMENTS rows, got {len(el_rows)}"
        el_map = {r["park_id"]: r["vacancy"] for r in el_rows}
        assert el_map["tdc8p10-north"] == 99 and el_map["tdc8p10-south"] == 12

        test_rows = rows + el_rows + [
            {"park_id": sample_cid, "captured_at": iso_str, "day_of_week": dow, "hour_slot": slot, "vacancy": 1}
        ]
        for wk in range(12):
            update_github_rolling_stats(tmp_path, test_rows, iso_str, dow, slot)
        saved = json.loads((tmp_path / f"stats_day_{dow}.json").read_text(encoding="utf-8"))
        assert saved["slots"][str(slot)]["p_ok_full"][0] == MAX_ROLLING_WEEKS
        assert saved["slots"][str(slot)]["p_ok_full"][2] > 0
        assert round(saved["slots"][str(slot)]["p_ok_25"][1] / MAX_ROLLING_WEEKS) == 25
        assert saved["slots"][str(slot)][sample_cid][0] == MAX_ROLLING_WEEKS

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
    carpark_rows = extract_valid_rows(payload, captured_at, day_of_week, hour_slot)

    elements_rows: list[dict] = []
    try:
        elements_rows = collect_elements_official_rows(captured_at, day_of_week, hour_slot)
        if elements_rows:
            carpark_rows.extend(elements_rows)
    except Exception as exc:
        print(f"警告：拉取圓方官網南北場實時空位暫時略過 ({exc})", file=sys.stderr)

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
        f"擷取 {len(carpark_rows)} 個車場（含圓方官網南北場 {len(elements_rows)} 筆）+ {len(meter_rows)} 組路邊咪錶路段快照。"
    )

    if dry_run:
        print("[DRY-RUN] 車場樣本：", json.dumps(carpark_rows[:2], ensure_ascii=False))
        print("[DRY-RUN] 圓方官網樣本：", json.dumps(elements_rows, ensure_ascii=False))
        print("[DRY-RUN] 咪錶樣本：", json.dumps(meter_rows[:2], ensure_ascii=False))
        return 0

    combined_stats_rows = carpark_rows + meter_rows
    if has_github_stats and combined_stats_rows:
        cnt = update_github_rolling_stats(
            Path(stats_dir_str), combined_stats_rows, captured_at, day_of_week, hour_slot
        )
        print(
            f"[GitHub Rolling Stats] 已更新 stats_day_{day_of_week}.json"
            f"（時段 {hour_slot}，合共 {cnt} 個車場及咪錶路段）。"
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
