/**
 * views/dashboard.js - Dashboard Monitoring View
 * Source of Truth: Uploaded Reference Image 3 (Top-Left quadrant)
 */

import { Icons } from '../icons.js';
import { appStore } from '../state.js';
import { TempTrendChart } from '../chart.js';
import { renderAppShell, attachShellEvents } from './shell.js';

// Text for the ESP32 connection card: connected while telemetry is recent, otherwise when it was last seen
function deviceConnectionInfo(state) {
  const isOnline = state.systemStatus === 'Online';
  let detail;
  if (state.deviceLastSeenAt) {
    const seconds = Math.max(0, Math.round((Date.now() - state.deviceLastSeenAt) / 1000));
    let ago;
    if (seconds < 5) ago = 'just now';
    else if (seconds < 60) ago = `${seconds}s ago`;
    else if (seconds < 3600) ago = `${Math.floor(seconds / 60)} min ago`;
    else if (seconds < 86400) ago = `${Math.floor(seconds / 3600)} hr ago`;
    else ago = new Date(state.deviceLastSeenAt).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
    detail = isOnline
      ? `Receiving live readings over Wi-Fi · last reading ${ago}`
      : `Last reading ${ago}. Check that the ESP32 is powered on and connected to Wi-Fi.`;
  } else {
    detail = 'No readings received from the ESP32 yet. Check that it is powered on and connected to Wi-Fi.';
  }
  if (isOnline && state.sensorStatus === 'error') {
    return {
      isOnline,
      title: 'ESP32 Connected — sensor not reading',
      detail: 'The DHT11 is not giving a temperature. Check its wiring (data → GPIO 4). Manual mode still controls the fan.',
      badge: 'NO SENSOR'
    };
  }
  return {
    isOnline,
    title: isOnline ? 'ESP32 Connected' : 'ESP32 Not Connected',
    detail,
    badge: isOnline ? 'LIVE' : 'OFFLINE'
  };
}

// Fan status shown on the dashboard: 0% speed is always OFF
function fanIsOn(state) {
  return state.fanSpeed > 0;
}

function fanSubtext(state) {
  if (state.systemStatus !== 'Online') return 'ESP32 not connected';
  if (!fanIsOn(state)) return 'Fan is off (0% speed)';
  return state.controlMode === 'Manual' ? 'Speed set manually in Settings' : 'Adjusting speed based on temperature';
}

function humidityText(state) {
  return typeof state.humidity === 'number' ? `Humidity: ${Math.round(state.humidity)}%` : 'Humidity: —';
}

// Mini sparkline drawn from the latest sensor readings (empty until there are at least two)
function sparklineSvg(readings) {
  const temps = (readings || []).map(r => Number(r.temp)).filter(t => !isNaN(t));
  if (temps.length < 2) return '';
  const min = Math.min(...temps);
  const max = Math.max(...temps);
  const points = temps.map((t, i) => {
    const x = 2 + (i / (temps.length - 1)) * 96;
    const y = max === min ? 22 : 38 - ((t - min) / (max - min)) * 30;
    return [Math.round(x * 10) / 10, Math.round(y * 10) / 10];
  });
  const path = points.map(([x, y], i) => `${i === 0 ? 'M' : 'L'}${x} ${y}`).join(' ');
  const [lastX, lastY] = points[points.length - 1];
  return `<path d="${path}" stroke="#00d2aa" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"/>
                  <circle cx="${lastX}" cy="${lastY}" r="3.5" fill="#00d2aa"/>`;
}

export function renderDashboard(container, router) {
  const state = appStore.get();
  const calculated = appStore.calculateFanState();
  const connection = deviceConnectionInfo(state);

  const contentHTML = `
    <div class="dashboard-view">
      <!-- ESP32 Connection Status -->
      <div class="dash-card device-connection-card ${connection.isOnline ? 'is-online' : 'is-offline'}" id="dashDeviceCard" role="status" aria-live="polite">
        <div class="card-icon-badge device-connection-icon">
          ${Icons.wifi}
        </div>
        <div class="device-connection-body">
          <span class="device-connection-title" id="dashDeviceTitle">${connection.title}</span>
          <span class="card-subtext" id="dashDeviceDetail">${connection.detail}</span>
        </div>
        <span class="device-connection-badge" id="dashDeviceBadge">${connection.badge}</span>
      </div>

      <!-- Top Row: 3 Core Metric Cards -->
      <div class="stats-grid-row">
        <!-- Card 1: Current Temperature -->
        <div class="dash-card metric-card">
          <div class="metric-main">
            <div class="card-icon-badge icon-badge-pink">
              ${Icons.thermometer}
            </div>
            <div class="metric-body">
              <span class="card-title-sm">Current Temperature</span>
              <div class="metric-value-row">
                <div class="metric-value-col">
                  <div class="card-value-display">
                    <span id="dashTempDisplay">${state.temperature.toFixed(1)}°C</span>
                  </div>
                  <span class="card-status-badge badge-${calculated.tempLevel.toLowerCase()}" id="dashTempBadge">
                    ${calculated.tempLevel}
                  </span>
                  <span class="card-subtext dash-humidity" id="dashHumidityText">${humidityText(state)}</span>
                </div>
                <!-- Mini Sparkline of the latest sensor readings -->
                <svg class="mini-sparkline" id="dashSparkline" viewBox="0 0 104 44" fill="none" aria-hidden="true">
                  ${sparklineSvg(state.readings)}
                </svg>
              </div>
            </div>
          </div>
        </div>

        <!-- Card 2: Fan Status -->
        <div class="dash-card metric-card">
          <div class="metric-main">
            <div class="card-icon-badge icon-badge-teal">
              <div class="${fanIsOn(state) ? 'spin-active' : ''}" id="dashFanSpinIcon" style="display:flex; animation-duration: ${Math.max(0.4, 2.5 - (state.fanSpeed / 50))}s;">
                ${Icons.fan}
              </div>
            </div>
            <div class="metric-body">
              <span class="card-title-sm">Fan Status</span>
              <div class="card-value-display ${fanIsOn(state) ? 'is-on' : 'is-off'}" id="dashFanStatusValue">
                <span id="dashFanStatusText">${fanIsOn(state) ? 'ON' : 'OFF'}</span>
              </div>
              <div class="card-subtext" id="dashFanStatusSub">${fanSubtext(state)}</div>
            </div>
          </div>
        </div>

        <!-- Card 3: Fan Speed -->
        <div class="dash-card metric-card">
          <div class="metric-main">
            <div class="card-icon-badge icon-badge-green">
              ${Icons.speedometer}
            </div>
            <div class="metric-body">
              <span class="card-title-sm">Fan Speed</span>
              <div class="card-value-display">
                <span id="dashFanSpeedText">${state.fanSpeed}%</span>
              </div>
            </div>
          </div>
          <div class="speed-progress-wrap">
            <div class="progress-track">
              <div class="progress-bar-fill" id="dashSpeedBar" style="width: ${state.fanSpeed}%;"></div>
            </div>
            <div class="speed-labels-row">
              <span>Low</span>
              <span>Medium</span>
              <span>High</span>
            </div>
          </div>
        </div>
      </div>

      <!-- Second Row: 3 Operational Status Cards -->
      <div class="stats-grid-row">
        <!-- Card 4: Energy Efficient -->
        <div class="dash-card status-card">
          <div class="card-icon-badge icon-badge-green">
            ${Icons.lightning}
          </div>
          <div class="status-body">
            <span class="status-title">Energy Efficient</span>
            <span class="card-subtext">Runs only when needed</span>
          </div>
        </div>

        <!-- Card 5: Automatic Control -->
        <div class="dash-card status-card">
          <div class="card-icon-badge icon-badge-purple">
            ${Icons.clock}
          </div>
          <div class="status-body">
            <span class="status-title" id="dashControlModeValue">${state.controlMode} Control</span>
            <span class="card-subtext" id="dashControlModeSub">${state.controlMode === 'Manual' ? 'Fixed speed from the slider' : 'Real-time adjustment'}</span>
          </div>
        </div>

        <!-- Card 6: System Uptime -->
        <div class="dash-card status-card">
          <div class="card-icon-badge icon-badge-amber">
            ${Icons.monitor}
          </div>
          <div class="status-body">
            <span class="status-title">System Uptime</span>
            <span class="card-subtext" id="dashUptimeDisplay">${appStore.formatUptime()}</span>
          </div>
        </div>
      </div>

      <!-- Bottom Row: Temperature Trend Chart -->
      <div class="trend-chart-card">
        <div class="trend-header-row">
          <h2 class="trend-title">Temperature Trend</h2>
          <span class="trend-badge-sub">Last 12 readings</span>
        </div>
        <div class="chart-canvas-container">
          <canvas id="tempTrendChart"></canvas>
        </div>
      </div>
    </div>
  `;

  container.innerHTML = renderAppShell(
    '/dashboard',
    'Dashboard',
    'Real-time temperature monitoring and fan status',
    contentHTML,
    router
  );

  const cleanupShell = attachShellEvents(container, router);

  // Initialize Canvas Chart
  const chart = new TempTrendChart('tempTrendChart');
  chart.render(state.readings);

  // ESP32 connection card: refreshed with each status sync, and every second for the "last reading" time
  const deviceCard = container.querySelector('#dashDeviceCard');
  function updateDeviceCard() {
    if (!deviceCard || !document.body.contains(deviceCard)) return;
    const info = deviceConnectionInfo(appStore.get());
    deviceCard.classList.toggle('is-online', info.isOnline);
    deviceCard.classList.toggle('is-offline', !info.isOnline);
    const title = container.querySelector('#dashDeviceTitle');
    const detail = container.querySelector('#dashDeviceDetail');
    const badge = container.querySelector('#dashDeviceBadge');
    if (title && title.textContent !== info.title) title.textContent = info.title;
    if (detail && detail.textContent !== info.detail) detail.textContent = info.detail;
    if (badge && badge.textContent !== info.badge) badge.textContent = info.badge;
  }
  const deviceTimer = setInterval(updateDeviceCard, 1000);

  // Subscribe to live state updates
  const unsubscribe = appStore.subscribe((newState, event) => {
    if (event !== 'uptime') updateDeviceCard();
    // Update live elements
    const tempEl = container.querySelector('#dashTempDisplay');
    const badgeEl = container.querySelector('#dashTempBadge');
    const fanStatusEl = container.querySelector('#dashFanStatusText');
    const fanSpeedEl = container.querySelector('#dashFanSpeedText');
    const speedBar = container.querySelector('#dashSpeedBar');
    const fanIcon = container.querySelector('#dashFanSpinIcon');
    const uptimeEl = container.querySelector('#dashUptimeDisplay');
    const modeEl = container.querySelector('#dashControlModeValue');

    if (uptimeEl) uptimeEl.textContent = appStore.formatUptime();

    if (event === 'telemetry' || event === 'change') {
      const calc = appStore.calculateFanState();
      if (tempEl) tempEl.textContent = `${newState.temperature.toFixed(1)}°C`;
      const humidityEl = container.querySelector('#dashHumidityText');
      if (humidityEl) humidityEl.textContent = humidityText(newState);
      const sparkEl = container.querySelector('#dashSparkline');
      if (sparkEl) sparkEl.innerHTML = sparklineSvg(newState.readings);
      if (badgeEl) {
        badgeEl.textContent = calc.tempLevel;
        badgeEl.className = `card-status-badge badge-${calc.tempLevel.toLowerCase()}`;
      }
      const isOn = fanIsOn(newState);
      if (fanStatusEl) {
        fanStatusEl.textContent = isOn ? 'ON' : 'OFF';
        fanStatusEl.parentElement.className = `card-value-display ${isOn ? 'is-on' : 'is-off'}`;
      }
      if (fanSpeedEl) fanSpeedEl.textContent = `${newState.fanSpeed}%`;
      if (speedBar) speedBar.style.width = `${newState.fanSpeed}%`;
      if (fanIcon) {
        fanIcon.className = isOn ? 'spin-active' : '';
        fanIcon.style.animationDuration = `${Math.max(0.4, 2.5 - (newState.fanSpeed / 50))}s`;
      }
      if (modeEl) modeEl.textContent = `${newState.controlMode} Control`;
      const isManual = newState.controlMode === 'Manual';
      const fanSubEl = container.querySelector('#dashFanStatusSub');
      const modeSubEl = container.querySelector('#dashControlModeSub');
      if (fanSubEl) fanSubEl.textContent = fanSubtext(newState);
      if (modeSubEl) modeSubEl.textContent = isManual ? 'Fixed speed from the slider' : 'Real-time adjustment';

      // Update Chart
      chart.render(newState.readings);
    }
  });

  return () => {
    clearInterval(deviceTimer);
    unsubscribe();
    cleanupShell();
  };
}
