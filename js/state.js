/**
 * state.js - Centralized Application State Store
 * Synchronizes with MySQL backend (readings, thresholds, settings, history)
 * Live readings come from the ESP32, which posts its telemetry to MySQL over Wi-Fi.
 */

const STORAGE_KEY = 'tempfan_iot_state_v1';

const defaultState = {
  auth: {
    isLoggedIn: false,
    user: null
  },
  temperature: 32.0,
  humidity: null,
  fanStatus: 'OFF',
  fanSpeed: 0,
  controlMode: 'Automatic',
  manualFanSpeed: 70,
  thresholds: {
    low: { maxTemp: 30.0, speed: 30 },
    med: { minTemp: 31.0, maxTemp: 35.0, speed: 60 },
    high: { minTemp: 36.0, speed: 100 }
  },
  systemStatus: 'Offline',
  // When the ESP32 last sent telemetry (ms timestamp on this device's clock), or null if never
  deviceLastSeenAt: null,
  // 'error' while the ESP32 is online but its DHT11 sensor gives no reading
  sensorStatus: 'ok',
  databaseConnected: false,
  uptimeSeconds: 6 * 3600 + 42 * 60,
  // Chart readings come from the ESP32 through MySQL (php/readings.php)
  readings: [],
  // History logs and the Archive live in MySQL only (php/history.php); these are in-memory copies
  history: [],
  archive: []
};

class Store {
  constructor() {
    this.listeners = new Set();
    this.state = this.loadState();

    // Increment uptime
    setInterval(() => {
      this.state.uptimeSeconds++;
      this.notify('uptime');
    }, 1000);

    // Initial sync with MySQL backend
    this.syncWithBackend();
    // ESP32 telemetry is posted over Wi-Fi, so refresh the shared dashboard state.
    // Poll every 2 seconds so new ESP32 readings show up on the dashboard almost immediately
    setInterval(() => this.syncWithBackend(), 2000);

    // History logs and the Archive are read from MySQL, never from browser storage
    this.lastLogId = 0;
    this.logsLoaded = false;
    this.logsRequest = null;
    this.syncLogs();
    setInterval(() => this.syncLogs(), 5000);
  }

  loadState() {
    try {
      const stored = localStorage.getItem(STORAGE_KEY);
      if (stored) {
        const parsed = JSON.parse(stored);
        const merged = { ...defaultState, ...parsed };
        // Discard thresholds saved in an incomplete shape so views never read a missing band
        const t = merged.thresholds;
        if (!t || !t.low || !t.med || !t.high) {
          merged.thresholds = JSON.parse(JSON.stringify(defaultState.thresholds));
        }
        // Logs saved in the browser by older versions are ignored; MySQL is the only source
        // The device status is unknown until the first check with the server, so start as offline
        merged.systemStatus = 'Offline';
        merged.fanSpeed = 0;
        merged.fanStatus = 'OFF';
        merged.history = [];
        merged.archive = [];
        return merged;
      }
    } catch (e) {
      console.warn('Failed to load stored state', e);
    }
    return JSON.parse(JSON.stringify(defaultState));
  }

  saveState() {
    try {
      // History logs and the Archive are kept in MySQL only, so they are left out of browser storage
      const { history, archive, ...persisted } = this.state;
      localStorage.setItem(STORAGE_KEY, JSON.stringify(persisted));
    } catch (e) {
      console.warn('Failed to persist state', e);
    }
  }

  get() {
    return this.state;
  }

  update(partial, eventName = 'change') {
    this.state = { ...this.state, ...partial };
    this.saveState();
    this.notify(eventName);
  }

  subscribe(listener) {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  notify(event) {
    for (const listener of this.listeners) {
      try {
        listener(this.state, event);
      } catch (err) {
        console.error('State listener error', err);
      }
    }
  }

  getApiBase() {
    return window.location.pathname.includes('/html') ? '../php/' : 'php/';
  }

  async syncWithBackend() {
    if (typeof window !== 'undefined' && window.location.protocol === 'file:') {
      this.update({ databaseConnected: false });
      return;
    }
    const base = this.getApiBase();
    const fetchWithTimeout = async (url, ms = 1800) => {
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), ms);
      try {
        const resp = await fetch(url, { signal: ctrl.signal });
        clearTimeout(timer);
        return resp;
      } catch (err) {
        clearTimeout(timer);
        throw err;
      }
    };

    try {
      const [readingsRes, threshRes, settsRes] = await Promise.allSettled([
        fetchWithTimeout(base + 'readings.php'),
        fetchWithTimeout(base + 'thresholds.php'),
        fetchWithTimeout(base + 'settings.php')
      ]);

      const updates = {};
      let hasTelemetry = false;

      if (readingsRes.status === 'fulfilled' && readingsRes.value && readingsRes.value.ok) {
        try {
          const data = await readingsRes.value.json();
          if (data.success && data.readings && data.readings.length > 0) {
            const latest = data.latest || data.readings[data.readings.length - 1];
            updates.databaseConnected = true;
            updates.temperature = latest.temp;
            updates.humidity = latest.humidity ?? null;
            updates.fanSpeed = latest.speed;
            // 0% means the fan is not spinning, so it always counts as OFF
            updates.fanStatus = latest.speed > 0 ? 'ON' : 'OFF';
            updates.readings = data.readings;
            hasTelemetry = true;
          }
        } catch (_) {}
      }

      if (threshRes.status === 'fulfilled' && threshRes.value && threshRes.value.ok) {
        try {
          const threshData = await threshRes.value.json();
          const t = threshData.thresholds;
          if (threshData.success && t && t.low && t.med && t.high) {
            updates.thresholds = t;
          }
        } catch (_) {}
      }

      if (settsRes.status === 'fulfilled' && settsRes.value && settsRes.value.ok) {
        try {
          const setts = await settsRes.value.json();
          if (setts.success && setts.controlMode) {
            updates.controlMode = setts.controlMode;
            if (setts.manualFanSpeed !== undefined) {
              updates.manualFanSpeed = setts.manualFanSpeed;
            }
            updates.deviceLastSeenAt = typeof setts.deviceLastSeenSeconds === 'number'
              ? Date.now() - setts.deviceLastSeenSeconds * 1000
              : null;
            updates.sensorStatus = setts.sensorStatus === 'error' ? 'error' : 'ok';
            // Without sensor readings there is no new log, so take the fan speed the ESP32 reported directly
            if (updates.sensorStatus === 'error' && typeof setts.deviceFanSpeed === 'number') {
              updates.fanSpeed = setts.deviceFanSpeed;
              updates.fanStatus = setts.deviceFanSpeed > 0 ? 'ON' : 'OFF';
            }
            if (setts.systemStatus === 'online') {
              updates.systemStatus = 'Online';
            } else {
              // No recent ESP32 telemetry: show the device as offline instead of keeping a stale status,
              // and don't show the last reported fan speed as if the fan were still running
              updates.systemStatus = 'Offline';
              updates.fanSpeed = 0;
              updates.fanStatus = 'OFF';
            }
          }
        } catch (_) {}
      }

      if (Object.keys(updates).length > 0) {
        this.update(updates, hasTelemetry ? 'telemetry' : 'change');
      }
    } catch (err) {
      this.update({ databaseConnected: false });
    }
  }

  // Which threshold band a temperature falls in. Low and High are the outer limits set in Settings;
  // anything between them (including a gap between two ranges) counts as Medium.
  getTempBand(temp) {
    const { low, high } = this.state.thresholds;
    if (temp <= low.maxTemp) return 'low';
    if (temp >= high.minTemp) return 'high';
    return 'med';
  }

  calculateFanState(temp = this.state.temperature) {
    const band = this.getTempBand(temp);
    const tempLevel = band === 'low' ? 'Normal' : band === 'med' ? 'Warm' : 'Hot';

    if (this.state.controlMode === 'Manual') {
      const speed = this.state.manualFanSpeed;
      return {
        speed,
        status: speed > 0 ? 'ON' : 'OFF',
        speedLevel: speed <= 35 ? 'Low Speed' : speed <= 70 ? 'Medium Speed' : 'High Speed',
        tempLevel
      };
    }

    const { low, med, high } = this.state.thresholds;
    let speed = low.speed;
    let speedLevel = 'Low Speed';

    if (band === 'low') {
      speed = low.speed;
      speedLevel = 'Low Speed';
    } else if (band === 'med') {
      speed = med.speed;
      speedLevel = 'Medium Speed';
    } else {
      speed = high.speed;
      speedLevel = 'High Speed';
    }

    const status = speed > 0 ? 'ON' : 'OFF';

    return { speed, status, speedLevel, tempLevel };
  }

  // Loads History logs and the Archive from MySQL. Week-old logs are archived by the server on each call.
  // Calls run one after another; a routine refresh is skipped while one is already in flight.
  syncLogs(forceFull = false) {
    if (this.logsRequest && !forceFull) return this.logsRequest;
    const run = () => this.fetchLogs(forceFull);
    const request = (this.logsRequest || Promise.resolve()).then(run, run);
    this.logsRequest = request;
    request.finally(() => {
      if (this.logsRequest === request) this.logsRequest = null;
    });
    return request;
  }

  async fetchLogs(forceFull) {
    if (typeof window !== 'undefined' && window.location.protocol === 'file:') return false;
    try {
      let url = this.getApiBase() + 'history.php';
      if (this.logsLoaded && !forceFull) {
        // Ask only for logs newer than the ones already loaded; the server sends everything if more changed
        url += `?since=${this.lastLogId}&active=${this.state.history.length}&archived=${this.state.archive.length}`;
      }
      const resp = await fetch(url, { cache: 'no-store' });
      const data = await resp.json();
      if (!data.success || !Array.isArray(data.logs)) return false;

      for (const log of data.logs) if (log.id > this.lastLogId) this.lastLogId = log.id;
      if (data.full) {
        const archive = Array.isArray(data.archive) ? data.archive : [];
        for (const log of archive) if (log.id > this.lastLogId) this.lastLogId = log.id;
        this.logsLoaded = true;
        this.update({ history: data.logs, archive }, 'logs');
      } else if (data.logs.length > 0) {
        this.update({ history: [...data.logs, ...this.state.history] }, 'logs');
      }
      return true;
    } catch (err) {
      return false;
    }
  }

  // Archives History logs, or restores / permanently deletes archived logs, in MySQL.
  // `ids` is a list of log IDs (sent in batches the server accepts), or 'all' for restore and delete.
  // Resolves with the number of logs changed; rejects when the database could not be reached.
  async changeLogs(action, ids) {
    const batches = [];
    if (ids === 'all') batches.push(ids);
    else for (let i = 0; i < ids.length; i += 1000) batches.push(ids.slice(i, i + 1000));

    let count = 0;
    try {
      for (const batch of batches) {
        const resp = await fetch(this.getApiBase() + 'history.php', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ action, ids: batch })
        });
        const data = await resp.json();
        if (!data.success) throw new Error(data.error || data.message || 'The database could not be updated.');
        count += data.count;
      }
    } finally {
      // Reload even after a failure so the page shows what was actually changed
      await this.syncLogs(true);
    }
    return count;
  }

  // Moves History logs to the Archive by hand (automatic archiving happens on the server)
  archiveLogs(ids) {
    return this.changeLogs('archive', ids);
  }

  restoreArchivedLogs(ids) {
    return this.changeLogs('restore', ids);
  }

  deleteArchivedLogs(ids) {
    return this.changeLogs('delete', ids);
  }

  formatUptime() {
    const s = this.state.uptimeSeconds;
    const hours = Math.floor(s / 3600);
    const mins = Math.floor((s % 3600) / 60);
    return `${hours}h ${mins}m since boot`;
  }
}

export const appStore = new Store();
