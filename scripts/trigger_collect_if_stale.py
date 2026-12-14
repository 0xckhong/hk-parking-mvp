#!/usr/bin/env python3
"""
Mac mini 本地 30 分鐘排程守護腳本 (scripts/trigger_collect_if_stale.py)
- 零第三方依賴、零硬編碼金鑰（自動讀取 GITHUB_TOKEN 環境變數或 macOS Keychain 內已授權之 git credential）
- 先檢查 GitHub Actions `collect-vacancy.yml` 最近一次執行時間：
  - 若 20 分鐘內已有排程執行（或正在執行中），自動略過，絕不重複觸發
  - 若超過 20 分鐘仍未執行（例如 GitHub 免費版排程延遲或冷啟動漏跑），即透過 `workflow_dispatch` API 補觸發雲端收集更新 `parking-stats` 分支
"""

from __future__ import annotations

import argparse
import json
import os
import subprocess
import sys
import urllib.error
import urllib.request
from datetime import datetime, timezone

REPO = "0xckhong/hk-parking-mvp"
WORKFLOW_FILE = "collect-vacancy.yml"
RUNS_URL = f"https://api.github.com/repos/{REPO}/actions/workflows/{WORKFLOW_FILE}/runs?per_page=1"
DISPATCH_URL = f"https://api.github.com/repos/{REPO}/actions/workflows/{WORKFLOW_FILE}/dispatches"


def get_github_token() -> str:
    env_tok = os.environ.get("GITHUB_TOKEN", "").strip()
    if env_tok:
        return env_tok

    proc = subprocess.run(
        ["git", "credential", "fill"],
        input="protocol=https\nhost=github.com\n\n",
        capture_output=True,
        text=True,
        timeout=10,
        check=False,
    )
    for line in proc.stdout.splitlines():
        if line.startswith("password="):
            return line.split("=", 1)[1].strip()
    return ""


def fetch_latest_run(token: str = "") -> dict | None:
    headers = {
        "User-Agent": "hk-parking-mvp-watchdog/1.0",
        "Accept": "application/vnd.github+json",
    }
    if token:
        headers["Authorization"] = f"Bearer {token}"
    req = urllib.request.Request(RUNS_URL, headers=headers)
    with urllib.request.urlopen(req, timeout=15) as resp:
        data = json.loads(resp.read().decode("utf-8"))
    runs = data.get("workflow_runs") or []
    return runs[0] if runs else None


def dispatch_workflow(token: str, ref: str = "main") -> None:
    payload = json.dumps({"ref": ref}).encode("utf-8")
    req = urllib.request.Request(
        DISPATCH_URL,
        data=payload,
        method="POST",
        headers={
            "User-Agent": "hk-parking-mvp-watchdog/1.0",
            "Accept": "application/vnd.github+json",
            "Authorization": f"Bearer {token}",
            "Content-Type": "application/json",
            "X-GitHub-Api-Version": "2022-11-28",
        },
    )
    with urllib.request.urlopen(req, timeout=15) as resp:
        if resp.status not in (200, 201, 204):
            raise RuntimeError(f"Unexpected HTTP status {resp.status}")


def main() -> int:
    parser = argparse.ArgumentParser(description="Trigger collect-vacancy.yml if GitHub cron missed a slot.")
    parser.add_argument("--max-age-minutes", type=float, default=20.0)
    parser.add_argument("--force", action="store_true", help="Trigger dispatch regardless of last run age.")
    args = parser.parse_args()

    token = get_github_token()
    latest = fetch_latest_run(token)
    age_min = None
    if latest:
        status = latest.get("status")
        if not args.force and status in ("queued", "in_progress", "waiting", "requested"):
            print(f"[SKIP] Run #{latest.get('run_number')} is already {status}.")
            return 0

        ts_str = latest.get("run_started_at") or latest.get("created_at")
        if ts_str:
            dt = datetime.fromisoformat(ts_str.replace("Z", "+00:00"))
            age_min = (datetime.now(timezone.utc) - dt).total_seconds() / 60.0
            if not args.force and age_min < args.max_age_minutes:
                print(
                    f"[SKIP] Latest run #{latest.get('run_number')} ({latest.get('event')}) "
                    f"started {age_min:.1f}m ago (< {args.max_age_minutes:.0f}m)."
                )
                return 0

    if not token:
        print("[ERROR] No GitHub token found in GITHUB_TOKEN or macOS Keychain.", file=sys.stderr)
        return 1

    try:
        dispatch_workflow(token, ref="main")
    except urllib.error.HTTPError as exc:
        body = exc.read().decode("utf-8", errors="ignore")
        print(f"[ERROR] GitHub dispatch HTTP {exc.code}: {body[:240]}", file=sys.stderr)
        return 1

    age_note = f"{age_min:.1f}m ago" if age_min is not None else "none"
    print(f"[DISPATCHED] Triggered {WORKFLOW_FILE} on main (previous run: {age_note}).")
    return 0


if __name__ == "__main__":
    sys.exit(main())
