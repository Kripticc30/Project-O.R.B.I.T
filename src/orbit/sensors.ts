import type {
  OrbitSensorChip,
  OrbitSensorPreferences,
  OrbitSensorSnapshot,
} from './types';

export const SENSOR_PREFS_STORAGE_KEY = 'orbit_sensor_prefs_v1';
export const SENSOR_DISMISSED_STORAGE_KEY = 'orbit_sensor_dismissed_v1';

export const DEFAULT_SENSOR_PREFS: OrbitSensorPreferences = {
  battery: true,
  network: true,
  motion: false,
  light: false,
  location: false,
};

export function loadSensorPreferences(): OrbitSensorPreferences {
  if (typeof window === 'undefined') return DEFAULT_SENSOR_PREFS;
  try {
    const raw = window.localStorage.getItem(SENSOR_PREFS_STORAGE_KEY);
    if (!raw) return DEFAULT_SENSOR_PREFS;
    const parsed = JSON.parse(raw) as Partial<OrbitSensorPreferences>;
    return {
      battery: typeof parsed.battery === 'boolean' ? parsed.battery : DEFAULT_SENSOR_PREFS.battery,
      network: typeof parsed.network === 'boolean' ? parsed.network : DEFAULT_SENSOR_PREFS.network,
      motion: typeof parsed.motion === 'boolean' ? parsed.motion : DEFAULT_SENSOR_PREFS.motion,
      light: typeof parsed.light === 'boolean' ? parsed.light : DEFAULT_SENSOR_PREFS.light,
      location:
        typeof parsed.location === 'boolean' ? parsed.location : DEFAULT_SENSOR_PREFS.location,
    };
  } catch {
    return DEFAULT_SENSOR_PREFS;
  }
}

export function saveSensorPreferences(prefs: OrbitSensorPreferences): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(SENSOR_PREFS_STORAGE_KEY, JSON.stringify(prefs));
  } catch {
    // ignore quota errors
  }
}

export function loadDismissedSensorChips(): string[] {
  if (typeof window === 'undefined') return [];
  try {
    const raw = window.localStorage.getItem(SENSOR_DISMISSED_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === 'string') : [];
  } catch {
    return [];
  }
}

export function saveDismissedSensorChips(ids: string[]): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(SENSOR_DISMISSED_STORAGE_KEY, JSON.stringify(ids.slice(0, 20)));
  } catch {
    // ignore
  }
}

interface BatteryManagerLike {
  level: number;
  charging: boolean;
}

interface NetworkInformationLike {
  effectiveType?: string;
  downlink?: number;
}

/**
 * Safely gathers ONLY explicitly permitted / enabled device signals.
 * Never throws or prompts without user opt-in.
 */
export async function collectDeviceSignals(
  prefs: OrbitSensorPreferences,
  options?: { isOnline?: boolean; localReachable?: boolean }
): Promise<OrbitSensorSnapshot> {
  const snapshot: OrbitSensorSnapshot = {
    capturedAt: new Date().toISOString(),
  };

  if (typeof navigator === 'undefined') {
    if (prefs.network && typeof options?.isOnline === 'boolean') {
      snapshot.network = {
        online: options.isOnline,
        localReachable: options.localReachable,
      };
    }
    return snapshot;
  }

  // 1) Battery (zero OS prompt; guarded for Safari/Firefox absence)
  if (prefs.battery) {
    try {
      const nav = navigator as Navigator & {
        getBattery?: () => Promise<BatteryManagerLike>;
      };
      if (typeof nav.getBattery === 'function') {
        const battery = await Promise.race<BatteryManagerLike | null>([
          nav.getBattery(),
          new Promise((resolve) => setTimeout(() => resolve(null), 500)),
        ]);
        if (battery && typeof battery.level === 'number') {
          snapshot.battery = {
            levelPct: Math.round(Math.max(0, Math.min(1, battery.level)) * 100),
            charging: Boolean(battery.charging),
          };
        }
      }
    } catch {
      // ignore unsupported battery API
    }
  }

  // 2) Network / LAN state
  if (prefs.network) {
    const nav = navigator as Navigator & { connection?: NetworkInformationLike };
    snapshot.network = {
      online: typeof options?.isOnline === 'boolean' ? options.isOnline : navigator.onLine,
      effectiveType: nav.connection?.effectiveType,
      downlinkMbps:
        typeof nav.connection?.downlink === 'number' ? nav.connection.downlink : undefined,
      localReachable: options?.localReachable,
    };
  }

  // 3) Motion / orientation (opt-in only; safe passive check)
  if (prefs.motion && typeof window !== 'undefined') {
    const isLandscapeCompact =
      window.innerWidth > window.innerHeight &&
      window.innerWidth >= 640 &&
      window.innerHeight <= 520;
    snapshot.motion = {
      posture: isLandscapeCompact ? 'vehicle-tilt' : 'stationary',
      carSuggested: isLandscapeCompact,
    };
  }

  // 4) Ambient light / dark environment (opt-in only)
  if (prefs.light && typeof window !== 'undefined') {
    const prefersDark = window.matchMedia?.('(prefers-color-scheme: dark)').matches ?? false;
    snapshot.light = {
      level: prefersDark ? 'dark' : 'dim',
    };
  }

  // 5) Geolocation (strictly opt-in + respects already-granted permission)
  if (prefs.location && navigator.geolocation) {
    try {
      const perm = await navigator.permissions?.query?.({
        name: 'geolocation' as PermissionName,
      });
      if (!perm || perm.state !== 'denied') {
        const coords = await new Promise<{ lat: number; lon: number } | null>((resolve) => {
          navigator.geolocation.getCurrentPosition(
            (pos) =>
              resolve({
                lat: Math.round(pos.coords.latitude * 100) / 100,
                lon: Math.round(pos.coords.longitude * 100) / 100,
              }),
            () => resolve(null),
            { timeout: 1800, maximumAge: 5 * 60 * 1000 }
          );
        });
        if (coords) {
          snapshot.location = {
            label: `${coords.lat.toFixed(2)}, ${coords.lon.toFixed(2)}`,
            lat: coords.lat,
            lon: coords.lon,
          };
        }
      }
    } catch {
      // ignore location errors
    }
  }

  return snapshot;
}

/**
 * Produces compact, dismissible status chips ONLY when a device signal is genuinely relevant
 * (never renders noisy telemetry dumps).
 */
export function getRelevantSensorChips(
  snapshot: OrbitSensorSnapshot,
  dismissedIds: string[] = []
): OrbitSensorChip[] {
  const dismissed = new Set(dismissedIds);
  const chips: OrbitSensorChip[] = [];

  if (snapshot.battery) {
    if (!snapshot.battery.charging && snapshot.battery.levelPct <= 22) {
      const id = `sensor-battery-low-${snapshot.battery.levelPct <= 12 ? 'crit' : 'warn'}`;
      if (!dismissed.has(id)) {
        chips.push({
          id,
          kind: 'battery',
          label: `Battery ${snapshot.battery.levelPct}%`,
          tone: 'warn',
        });
      }
    }
  }

  if (snapshot.network && !snapshot.network.online) {
    const id = 'sensor-network-offline';
    if (!dismissed.has(id)) {
      chips.push({
        id,
        kind: 'network',
        label: snapshot.network.localReachable ? 'LAN Only' : 'No Signal',
        tone: snapshot.network.localReachable ? 'info' : 'warn',
      });
    }
  } else if (
    snapshot.network?.effectiveType &&
    (snapshot.network.effectiveType === '2g' || snapshot.network.effectiveType === 'slow-2g')
  ) {
    const id = 'sensor-network-slow';
    if (!dismissed.has(id)) {
      chips.push({
        id,
        kind: 'network',
        label: `Slow Link (${snapshot.network.effectiveType})`,
        tone: 'warn',
      });
    }
  }

  if (snapshot.motion?.carSuggested) {
    const id = 'sensor-motion-car';
    if (!dismissed.has(id)) {
      chips.push({
        id,
        kind: 'motion',
        label: 'Vehicle Posture',
        tone: 'info',
      });
    }
  }

  if (snapshot.location) {
    const id = 'sensor-location-active';
    if (!dismissed.has(id)) {
      chips.push({
        id,
        kind: 'location',
        label: `Loc ${snapshot.location.label}`,
        tone: 'ok',
      });
    }
  }

  return chips;
}

/**
 * Formats a concise 1-line summary for scoped context injection (never a raw sensor JSON dump).
 */
export function formatBriefSensorSummary(snapshot: OrbitSensorSnapshot): string | null {
  const parts: string[] = [];

  if (snapshot.battery) {
    parts.push(
      `Battery ${snapshot.battery.levelPct}%${snapshot.battery.charging ? ' (charging)' : ''}`
    );
  }
  if (snapshot.network) {
    const netBase = snapshot.network.online
      ? snapshot.network.effectiveType
        ? `Online (${snapshot.network.effectiveType})`
        : 'Online'
      : 'Offline';
    parts.push(
      snapshot.network.localReachable ? `${netBase} · Local LAN ready` : netBase
    );
  }
  if (snapshot.motion && snapshot.motion.carSuggested) {
    parts.push('Vehicle dash orientation');
  }
  if (snapshot.light && snapshot.light.level !== 'unknown') {
    parts.push(`Lighting ${snapshot.light.level}`);
  }
  if (snapshot.location) {
    parts.push(`Coords ${snapshot.location.label}`);
  }

  if (parts.length === 0) return null;
  return `Device signals: ${parts.join(' | ')}`;
}
