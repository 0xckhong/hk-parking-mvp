import { DEFAULT_FAVORITES } from './config.js';

const FAVORITES_KEY = 'hk_parking_favorites_v1';
const LAST_DEST_KEY = 'hk_parking_last_dest_v1';
const CUSTOM_FEE_NOTES_KEY = 'hk_parking_custom_fee_notes_v1';
const CUSTOM_DIFFICULTY_KEY = 'hk_parking_custom_difficulty_v1';
const SUPABASE_LOCAL_CFG_KEY = 'hk_parking_supabase_anon_cfg_v1';
const VEHICLE_PROFILE_KEY = 'hk_parking_vehicle_profile_v1';
const ONLY_WITH_VACANCY_KEY = 'hk_parking_only_with_vacancy_v1';

export function loadOnlyWithVacancy() {
  try {
    return localStorage.getItem(ONLY_WITH_VACANCY_KEY) === '1';
  } catch {
    return false;
  }
}

export function saveOnlyWithVacancy(enabled) {
  const val = Boolean(enabled);
  try {
    localStorage.setItem(ONLY_WITH_VACANCY_KEY, val ? '1' : '0');
  } catch {
    // Ignore
  }
  return val;
}

export function loadVehicleProfile() {
  try {
    const raw = localStorage.getItem(VEHICLE_PROFILE_KEY);
    if (raw === 'car' || raw === 'suv' || raw === 'ev' || raw === 'motorcycle') {
      return raw;
    }
  } catch {
    // Ignore
  }
  return 'car';
}

export function saveVehicleProfile(profileId) {
  const valid = ['car', 'suv', 'ev', 'motorcycle'].includes(profileId) ? profileId : 'car';
  try {
    localStorage.setItem(VEHICLE_PROFILE_KEY, valid);
  } catch {
    // Ignore
  }
  return valid;
}

export function loadCustomDifficultyMap() {
  try {
    const raw = localStorage.getItem(CUSTOM_DIFFICULTY_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

export function saveCustomDifficulty(parkId, level) {
  if (!parkId) return loadCustomDifficultyMap();
  const map = loadCustomDifficultyMap();
  if (!level || level === 'reset') {
    delete map[parkId];
  } else {
    map[parkId] = {
      level,
      updatedAt: new Date().toISOString()
    };
  }
  try {
    localStorage.setItem(CUSTOM_DIFFICULTY_KEY, JSON.stringify(map));
  } catch {
    // Ignore quota errors
  }
  return map;
}

export function loadLocalSupabaseConfig() {
  try {
    const raw = localStorage.getItem(SUPABASE_LOCAL_CFG_KEY);
    if (!raw) return { url: '', anonKey: '' };
    const parsed = JSON.parse(raw);
    return {
      url: String(parsed?.url || '').trim(),
      anonKey: String(parsed?.anonKey || '').trim()
    };
  } catch {
    return { url: '', anonKey: '' };
  }
}

export function saveLocalSupabaseConfig({ url, anonKey }) {
  const clean = {
    url: String(url || '').trim().replace(/\/+$/, ''),
    anonKey: String(anonKey || '').trim()
  };
  try {
    if (!clean.url && !clean.anonKey) {
      localStorage.removeItem(SUPABASE_LOCAL_CFG_KEY);
    } else {
      localStorage.setItem(SUPABASE_LOCAL_CFG_KEY, JSON.stringify(clean));
    }
  } catch {
    // Ignore storage quota errors
  }
  return clean;
}

export function loadCustomFeeNotes() {
  try {
    const raw = localStorage.getItem(CUSTOM_FEE_NOTES_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

export function saveCustomFeeNote(parkId, { hourlyRateText, privilegeText, totalSpaces }) {
  if (!parkId) return loadCustomFeeNotes();
  const notes = loadCustomFeeNotes();
  const cleanHourly = String(hourlyRateText || '').trim();
  const cleanPriv = String(privilegeText || '').trim();
  const parsedSpaces = Number(totalSpaces);
  const cleanSpaces =
    Number.isFinite(parsedSpaces) && parsedSpaces > 0
      ? Math.round(parsedSpaces)
      : null;

  if (!cleanHourly && !cleanPriv && !cleanSpaces) {
    delete notes[parkId];
  } else {
    notes[parkId] = {
      hourlyRateText: cleanHourly,
      privilegeText: cleanPriv,
      totalSpaces: cleanSpaces,
      updatedAt: new Date().toISOString()
    };
  }
  try {
    localStorage.setItem(CUSTOM_FEE_NOTES_KEY, JSON.stringify(notes));
  } catch {
    // Ignore quota errors
  }
  return notes;
}

export function loadFavorites() {
  try {
    const raw = localStorage.getItem(FAVORITES_KEY);
    if (!raw) {
      localStorage.setItem(FAVORITES_KEY, JSON.stringify(DEFAULT_FAVORITES));
      return [...DEFAULT_FAVORITES];
    }
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) {
      return [...DEFAULT_FAVORITES];
    }
    return parsed.filter(
      (item) =>
        item &&
        typeof item.alias === 'string' &&
        Number.isFinite(Number(item.lat)) &&
        Number.isFinite(Number(item.lon))
    ).map((item) => ({
      alias: item.alias.trim(),
      lat: Number(item.lat),
      lon: Number(item.lon)
    }));
  } catch {
    return [...DEFAULT_FAVORITES];
  }
}

export function saveFavorites(list) {
  try {
    localStorage.setItem(FAVORITES_KEY, JSON.stringify(list));
  } catch (err) {
    console.warn('無法儲存常用目的地至 localStorage:', err);
  }
}

export function addFavorite({ alias, lat, lon }) {
  const cleanAlias = String(alias || '').trim();
  if (!cleanAlias) return loadFavorites();

  const numLat = Number(lat);
  const numLon = Number(lon);
  if (!Number.isFinite(numLat) || !Number.isFinite(numLon)) {
    return loadFavorites();
  }

  const current = loadFavorites();
  const existingIdx = current.findIndex(
    (item) => item.alias.toLowerCase() === cleanAlias.toLowerCase()
  );

  const entry = {
    alias: cleanAlias,
    lat: Number(numLat.toFixed(6)),
    lon: Number(numLon.toFixed(6))
  };

  if (existingIdx >= 0) {
    current[existingIdx] = entry;
  } else {
    current.unshift(entry);
  }

  saveFavorites(current);
  return current;
}

export function removeFavorite(index) {
  const current = loadFavorites();
  if (index >= 0 && index < current.length) {
    current.splice(index, 1);
    saveFavorites(current);
  }
  return current;
}

export function restoreDefaultFavorites() {
  saveFavorites(DEFAULT_FAVORITES);
  return [...DEFAULT_FAVORITES];
}

export function loadLastDestination() {
  const defaultDest = {
    label: DEFAULT_FAVORITES[0].alias,
    lat: DEFAULT_FAVORITES[0].lat,
    lon: DEFAULT_FAVORITES[0].lon,
    source: 'favorite'
  };
  try {
    const raw = localStorage.getItem(LAST_DEST_KEY);
    if (!raw) return defaultDest;
    const parsed = JSON.parse(raw);
    const resolvedLabel = parsed?.label || parsed?.alias;
    if (
      parsed &&
      typeof resolvedLabel === 'string' &&
      Number.isFinite(Number(parsed.lat)) &&
      Number.isFinite(Number(parsed.lon))
    ) {
      return {
        label: resolvedLabel,
        lat: Number(parsed.lat),
        lon: Number(parsed.lon),
        source: parsed.source || 'favorite'
      };
    }
  } catch {
    // Fallback below
  }
  return defaultDest;
}

export function saveLastDestination(dest) {
  try {
    localStorage.setItem(LAST_DEST_KEY, JSON.stringify(dest));
  } catch {
    // Ignore storage quota errors
  }
}
