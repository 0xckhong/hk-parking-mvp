#!/usr/bin/env python3
"""
香港政府「資料一線通」私家車即時空位自動抓取腳本 (Phase 2)
- 供 GitHub Actions 每 30 分鐘定時執行（零第三方 pip 依賴，純 Python 3 標準庫，啟動僅需 ~2 秒）
- 嚴格透過環境變數讀取 SUPABASE_URL 與 SUPABASE_SERVICE_ROLE_KEY（絕不硬編碼或落入前端）
- 自動以香港時區 (Asia/Hong_Kong, UTC+8) 計算 day_of_week (0=星期日..6=星期六) 及 hour_slot (0..47)
- 僅寫入 vacancy_type == 'A' 且 vacancy >= 0 之真實數字紀錄，避免 -1 (無實數) 污染歷史平均數
- 每日凌晨時段自動觸發 cleanup_old_vacancy_snapshots(60) 清理超過 60 日舊紀錄，確保低於 Supabase 500MB 免費上限
"""

import json
import os
import sys
import time
import urllib.error
import urllib.request
from datetime import datetime
from zoneinfo import ZoneInfo

DATA_GOV_VACANCY_URL = (
    "https://api.data.gov.hk/v1/carpark-info-vacancy"
    "?data=vacancy&vehicleTypes=privateCar&lang=zh_TW"
)
HKT_TZ = ZoneInfo("Asia/Hong_Kong")
RETENTION_DAYS = 60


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
    print(f"[SELF-TEST OK] HKT={iso_str}, day_of_week={dow}, hour_slot={slot}, valid_rows={len(rows)}")
    return 0


def main() -> int:
    if "--self-test" in sys.argv:
        return run_self_test()

    supabase_url = os.environ.get("SUPABASE_URL", "").strip()
    service_key = os.environ.get("SUPABASE_SERVICE_ROLE_KEY", "").strip()
    dry_run = "--dry-run" in sys.argv

    if not dry_run and (not supabase_url or not service_key):
        print(
            "錯誤：缺少 SUPABASE_URL 或 SUPABASE_SERVICE_ROLE_KEY 環境變數。"
            "請於 GitHub Repo -> Settings -> Secrets and variables -> Actions 設定。",
            file=sys.stderr,
        )
        return 1

    now_hkt = datetime.now(HKT_TZ)
    captured_at, day_of_week, hour_slot = compute_hkt_slot(now_hkt)

    payload = fetch_json_with_retry(DATA_GOV_VACANCY_URL)
    rows = extract_valid_rows(payload, captured_at, day_of_week, hour_slot)

    print(
        f"[{captured_at}] HKT 星期({day_of_week}) 時段格({hour_slot}/47)："
        f"共擷取 {len(rows)} 個有效實數車場快照。"
    )

    if dry_run:
        print("[DRY-RUN] 首 3 筆樣本：", json.dumps(rows[:3], ensure_ascii=False))
        return 0

    if rows:
        # Batch Insert 一次過批次寫入 Supabase，使用 return=minimal 節省流量
        supabase_post(
            supabase_url,
            service_key,
            "/rest/v1/vacancy_snapshots",
            rows,
            extra_headers={"Prefer": "return=minimal"},
        )
        print(f"成功批次寫入 {len(rows)} 筆紀錄至 Supabase vacancy_snapshots。")

    # 每日香港時間凌晨 03:00-03:59 (hour_slot 6 或 7) 或手動帶 --cleanup 時自動清理 >60 日舊紀錄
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
