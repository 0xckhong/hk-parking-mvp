---
description: Multi-Mac automatic Git sync, PWA Service Worker cache busting, and Hong Kong parking domain guardrails for hk-parking-mvp.
---

# Project Rules — hk-parking-mvp

This repository powers the live `$0/month` Hong Kong Real-Time Parking, Street Meter Radar & 30-Min Vacancy Prediction PWA:
- **GitHub Repo**: `https://github.com/0xckhong/hk-parking-mvp`
- **Live iPhone PWA (GitHub Pages)**: `https://0xckhong.github.io/hk-parking-mvp/` (served directly from `main` root `/`)
- **Automated 30-Min Rolling Stats Branch**: `parking-stats` (orphan data branch updated by GitHub Actions)

---

## 1. Multi-Mac Automatic Git Sync (`開工自動 Pull，完工自動 Push`)

This project is edited across multiple Macs (main Mac & Mac mini). Do **not** store the live git repository inside Google Drive / iCloud Drive sync folders; use GitHub (`origin/main`) as the single source of truth.

1. **Before modifying any file (Start of Task)**:
   - Verify you are on branch `main` (`git status`).
   - Run `git pull --rebase origin main` so commits pushed from the other Mac are pulled before making edits.
   - *(If local uncommitted edits exist, stash them first with `git stash --include-untracked`, run `git pull --rebase origin main`, then `git stash pop`.)*
2. **Never touch `parking-stats` manually**:
   - The `parking-stats` branch is maintained exclusively every 30 minutes by `.github/workflows/collect-vacancy.yml` (`scripts/collect_vacancy.py`). Never checkout, merge, rebase, or manually push to `parking-stats`.
3. **After completing and verifying changes (End of Task)**:
   - Run `git status` and `git diff` to verify changes are clean and contain no secrets.
   - Automatically stage, commit with a concise descriptive message, and run `git push origin main` so both Macs and the live iPhone PWA stay synced without requiring the user to ask manually.

---

## 2. PWA Service Worker Cache Busting (`sw.js`)

iPhone Safari Home Screen PWAs cache the App Shell aggressively via `sw.js`:
- Whenever **any** frontend file (`index.html`, `manifest.json`, `css/*`, `js/*`, `icons/*`) is modified, added, or removed:
  1. Increment `CACHE_NAME` in `sw.js` by +1 (e.g. `'hk-parking-shell-v33'` → `'hk-parking-shell-v34'`).
  2. Add any newly created frontend asset path to the `APP_SHELL` array in `sw.js` (or remove deleted paths).

---

## 3. Core Architecture & Hong Kong Domain Guardrails

1. **Zero-Build Static Deployment**:
   - Keep the frontend pure vanilla HTML + CSS + ES Modules (`type="module"`) so GitHub Pages serves `main` directly with zero build step and `$0/month` hosting cost.
2. **Dual-Map WGS-84 Navigation Accuracy**:
   - **Amap (`高德車道導航`)** MUST strictly keep longitude-first `{lon},{lat}` order and `coordinate=wgs84&callnative=1`:
     `https://uri.amap.com/navigation?to={lon},{lat},{encodeURIComponent(name)}&mode=car&coordinate=wgs84&callnative=1`
     *(Dropping `coordinate=wgs84` or reversing lat/lon causes a 300–500m GCJ-02 Mars-coordinate offset in Hong Kong.)*
   - **Google Maps** uses latitude-first `{lat},{lon}`:
     `https://www.google.com/maps/dir/?api=1&destination={lat},{lon}&travelmode=driving`
3. **Strict Multi-Phase & Multi-Entrance Carpark Separation**:
   - Never merge distinct carpark phases, entrances, or adjacent buildings into one generic record (e.g., `圓方北` vs `圓方南`, `ifc 一期` vs `二期`, `希慎廣場` vs `利園一/二/三期` vs `禮頓中心` vs `時代廣場`, `會展港灣道` vs `博覽道中`, `太古廣場正義道` vs `三座永豐街`, `北角匯一期` vs `二及三期`, `太古城太豐路` vs `星輝臺`, `九龍站` vs `高鐵西九龍站`, `荃灣站` vs `荃灣西站`).
   - Always configure `excludeGovKeywords` (or `splitFromGovMatch` when splitting one `data.gov.hk` entry into separate physical entrances) across `js/mallData.js`, `js/hkIslandData.js`, `js/mtrData.js`, and `js/difficultyData.js` (`excludeKeywords`).
4. **Data.gov.hk Stale Status & Street Meter Radar Parity**:
   - Preserve stale `opening_status === 'CLOSED'` auto-recovery in `js/api.js` when a carpark still reports positive real-time vacancy (`vacancy > 0`, e.g. MOKO).
   - In Transport Department `occupancystatus.csv`, `ParkingMeterStatus === 'N'` means Normal (`'NU'` = Not for Use), while `OccupancyStatus` uses `'V'` (Vacant) and `'O'` (Occupied).
   - Keep the FNV-1a 32-bit `buildMeterClusterId` (`js/meters.js`) and `build_meter_cluster_id` (`scripts/collect_vacancy.py`) **bit-identical** (`meter-<8hex>`). Whenever modifying `scripts/collect_vacancy.py`, run `python3 scripts/collect_vacancy.py --self-test`.
5. **Security & Key Isolation**:
   - Never commit `.env`, `SUPABASE_SERVICE_ROLE_KEY`, or private AI keys (`OPENROUTER_API_KEY`, `DEEPSEEK_API_KEY`) to git.
6. **Language Preference**:
   - Respond to the user in concise, natural Hong Kong Cantonese unless requested otherwise.
