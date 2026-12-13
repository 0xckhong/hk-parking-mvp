/**
 * Phase 3 預留擴展接口：香港運輸署「資料一線通」全港新式路邊咪錶即時空位模組 (js/meters.js)
 *
 * 官方開放數據源（免 API Key）：
 * 1. 全港路邊咪錶分佈及位置靜態表 (CSV)：
 *    https://resource.data.one.gov.hk/td/psiparkingspaces/spaceinfo/parkingspaces.csv
 * 2. 新式咪錶毫米波雷達即時佔用狀態 (CSV，每分鐘更新，`V` = Vacant 空置 / `O` = Occupied 已佔用)：
 *    https://resource.data.one.gov.hk/td/psiparkingspaces/occupancystatus/occupancystatus.csv
 *
 * 架構設計：
 * - 由於全港咪錶車位超過 18,000 個獨立 `ParkingSpaceId`，日後正式啟用時建議按 `SectionOfStreet` / `Street` + `PoleId`
 *   聚合成「路段咪錶群組卡片」，再透過下方統一 `MeterClusterAdapter` 併入主列表，與停車場一齊參與距離及步程排序。
 */

export const HK_STREET_METER_ENDPOINTS = {
  spaceInfoCsv:
    'https://resource.data.one.gov.hk/td/psiparkingspaces/spaceinfo/parkingspaces.csv',
  realTimeOccupancyCsv:
    'https://resource.data.one.gov.hk/td/psiparkingspaces/occupancystatus/occupancystatus.csv'
};

/**
 * 解析運輸署新式咪錶即時佔用 CSV (`ParkingSpaceId,ParkingMeterStatus,OccupancyStatus,OccupancyDateChanged`)
 * @returns {Map<string, { isOperating: boolean, isVacant: boolean, updatedAt: string }>}
 */
export function parseMeterOccupancyCsv(csvText) {
  const map = new Map();
  if (!csvText || typeof csvText !== 'string') return map;

  const lines = csvText.trim().split(/\r?\n/);
  for (let i = 1; i < lines.length; i += 1) {
    const cols = lines[i].split(',');
    if (cols.length < 3) continue;
    const spaceId = cols[0].trim();
    const meterStatus = cols[1].trim().toUpperCase(); // 'O' = Operating, 'NA' = Not Available
    const occStatus = cols[2].trim().toUpperCase(); // 'V' = Vacant, 'O' = Occupied
    const updatedAt = (cols[3] || '').trim();

    if (!spaceId) continue;
    map.set(spaceId, {
      isOperating: meterStatus === 'O',
      isVacant: meterStatus === 'O' && occStatus === 'V',
      updatedAt
    });
  }
  return map;
}

/**
 * 預留統一接口：查詢目的地附近之路邊咪錶群組並轉換為與停車場相容之卡片結構
 * （待日後正式開啟 `FEATURE_FLAGS.enableStreetMeters = true` 時接入空間索引與 HK1980->WGS84 座標轉換）
 */
export async function fetchNearbyMeteredClusters(
  _destLat,
  _destLon,
  _radiusKm,
  { enabled = false } = {}
) {
  if (!enabled) {
    return [];
  }
  // 預留擴展實作點：拉取並快取 spaceInfoCsv + realTimeOccupancyCsv，按街道聚合成虛擬 park 物件返回
  return [];
}
