'use strict';

// Varsayılan GAS Web App URL'si (Deploy sonrası otomatik doldurulur; auth olmadan veri dönmez)
const DEFAULT_API_URL = 'https://script.google.com/macros/s/AKfycbzilJCdGceK1A8NHR6bpR6dT0rr80631VXMpQRKp9A-L_vmYqHqOOA-S3Aa2Yj4qpZO/exec';
const SWR_KEY = 'okx_fleet_swr_v1';

function getIstanbulMonthKey() {
  return new Date(Date.now() + 3 * 3600 * 1000).toISOString().slice(0, 7);
}

const state = {
  apiUrl: localStorage.getItem('okx_fleet_api_url') || DEFAULT_API_URL,
  apiToken: localStorage.getItem('okx_fleet_api_token') || '',
  fleet: 'live',      // 'live' | 'paper' | 'compare'
  tab: 'overview',    // 'overview' | 'charts' | 'calendar' | 'health' | 'trades'
  range: '30d',       // '24h' | '7d' | '30d' | 'all'
  eqMode: 'usd',      // 'usd' | 'pct'
  calMonth: getIstanbulMonthKey(),
  snapshot: null,
  history: null,
  calendar: null,
  health: null,
  trades: null,
  liveTickers: {},
  charts: {}
};

const PAIR_COLORS = {
  SOL: '#38bdf8',
  OKB: '#10b981',
  BTC: '#a855f7',
  ETH_K1V: '#f59e0b'
};

const tg = window.Telegram && window.Telegram.WebApp ? window.Telegram.WebApp : null;

function haptic() {
  try {
    if (tg && tg.HapticFeedback) tg.HapticFeedback.selectionChanged();
  } catch (e) {}
}

function initTelegram() {
  if (!tg) return;
  try {
    tg.ready();
    tg.expand();
    tg.setHeaderColor('#090b0f');
    tg.setBackgroundColor('#090b0f');
  } catch (e) {}
}

function escapeHtml(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function safeHttpsUrl(url) {
  const s = String(url || '').trim();
  return /^https:\/\//i.test(s) ? s : '#';
}

function fmtUsd(v) {
  const n = Number(v || 0);
  return (n >= 0 ? '+' : '') + n.toFixed(2) + '$';
}

function fmtPct(v) {
  const n = Number(v || 0);
  return (n >= 0 ? '+' : '') + n.toFixed(2) + '%';
}

function clsSign(v) {
  return Number(v || 0) >= 0 ? 'pos-text' : 'neg-text';
}

function badgeSign(v) {
  return Number(v || 0) >= 0 ? 'pos' : 'neg';
}

function destroyAllCharts() {
  Object.keys(state.charts).forEach(function(k) {
    try {
      if (state.charts[k]) state.charts[k].destroy();
    } catch (e) {}
  });
  state.charts = {};
}

function saveSwrCache() {
  try {
    if (state.snapshot && state.history) {
      localStorage.setItem(SWR_KEY, JSON.stringify({
        ts: Date.now(),
        range: state.range,
        snapshot: state.snapshot,
        history: state.history
      }));
    }
  } catch (e) {}
}

function hydrateFromSwrCache() {
  try {
    const raw = localStorage.getItem(SWR_KEY);
    if (!raw) return false;
    const cached = JSON.parse(raw);
    if (cached && cached.snapshot && cached.history) {
      state.snapshot = cached.snapshot;
      state.history = cached.history;
      if (cached.range) state.range = cached.range;
      return true;
    }
  } catch (e) {}
  return false;
}

async function callApi(action, extra) {
  if (!state.apiUrl) {
    showStatusBanner('⚙️ GAS Web App URL henüz ayarlı değil. Sağ üstteki ⚙ simgesinden API URL\'sini girin.');
    return null;
  }

  const payload = Object.assign({ action: action }, extra || {});
  if (tg && tg.initData) {
    payload.initData = tg.initData;
  } else if (state.apiToken) {
    payload.token = state.apiToken;
  }

  const res = await fetch(state.apiUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'text/plain;charset=utf-8' },
    body: JSON.stringify(payload)
  });
  const json = await res.json();
  if (!json.ok) {
    throw new Error(json.error || 'API Hatası');
  }
  hideStatusBanner();
  return json;
}

function showStatusBanner(msg) {
  const el = document.getElementById('status-banner');
  el.textContent = msg;
  el.classList.remove('hidden');
}

function hideStatusBanner() {
  document.getElementById('status-banner').classList.add('hidden');
}

// Canlı OKX V5 Ticker (15 saniyede bir; sekme gizliyken pil koruması için duraklar)
async function pollOkxLiveTickers() {
  if (document.hidden || !state.snapshot || !state.snapshot.bots) return;
  const pill = document.getElementById('okx-live-pill');
  try {
    const pairs = state.snapshot.bots.map(function(b) { return b.pair; });
    const results = await Promise.all(pairs.map(async function(p) {
      const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
      const timer = ctrl ? setTimeout(function() { ctrl.abort(); }, 5000) : null;
      try {
        const r = await fetch('https://www.okx.com/api/v5/market/ticker?instId=' + encodeURIComponent(p), ctrl ? { signal: ctrl.signal } : {});
        const j = await r.json();
        if (j && j.code === '0' && j.data && j.data[0]) {
          return [p, parseFloat(j.data[0].last)];
        }
      } finally {
        if (timer) clearTimeout(timer);
      }
      return [p, 0];
    }));

    let updated = false;
    results.forEach(function(item) {
      if (item[1] > 0) {
        state.liveTickers[item[0]] = item[1];
        updated = true;
      }
    });

    if (updated) {
      recalcLiveSnapshotFromTickers();
      pill.classList.remove('stale');
      pill.innerHTML = '<span class="pulse-dot"></span>OKX Canlı';
      if (state.tab === 'overview') updateOverviewLiveInPlace();
      if (state.tab === 'charts') updateChartsLiveInPlace();
    }
  } catch (e) {
    pill.classList.add('stale');
    pill.innerHTML = '<span class="pulse-dot"></span>OKX Beklemede';
  }
}

function recalcLiveSnapshotFromTickers() {
  if (!state.snapshot || !state.snapshot.bots) return;
  const sum = {
    live: { equity: 0, baseEquity: 0, activeCap: 0, lockedProfit: 0, openPnL: 0, longCount: 0, shortCount: 0, cashCount: 0 },
    paper: { equity: 0, baseEquity: 0, activeCap: 0, lockedProfit: 0, openPnL: 0, longCount: 0, shortCount: 0, cashCount: 0 }
  };

  state.snapshot.bots.forEach(function(b) {
    const px = state.liveTickers[b.pair] || b.livePrice;
    b.livePrice = px;

    if (b.posSide === 'NAKIT' || !b.entryPrice || px <= 0) {
      b.openPnLPct = 0;
      b.openPnLUsdt = 0;
      b.stopDistPct = null;
    } else {
      const lev = b.leverage || 1;
      const pct = b.posSide === 'LONG'
        ? ((px - b.entryPrice) / b.entryPrice) * 100 * lev
        : ((b.entryPrice - px) / b.entryPrice) * 100 * lev;
      b.openPnLPct = Number(pct.toFixed(2));
      b.openPnLUsdt = Number((b.activeCap * (pct / 100)).toFixed(2));
      if (b.stopPrice > 0) {
        const sd = b.posSide === 'LONG'
          ? ((px - b.stopPrice) / px) * 100
          : ((b.stopPrice - px) / px) * 100;
        b.stopDistPct = Number(sd.toFixed(2));
      } else {
        b.stopDistPct = null;
      }
    }

    b.totalLiveEquity = Number((b.activeCap + (b.lockedProfit || 0) + b.openPnLUsdt).toFixed(2));
    if (b.basePrice > 0 && px > 0) {
      b.holdPct = Number((((px - b.basePrice) / b.basePrice) * 100).toFixed(2));
    }
    if (b.baseEquity > 0) {
      b.botPct = Number((((b.totalLiveEquity - b.baseEquity) / b.baseEquity) * 100).toFixed(2));
    }
    b.alphaPct = Number((b.botPct - b.holdPct).toFixed(2));

    const fs = sum[b.fleet];
    fs.equity = Number((fs.equity + b.totalLiveEquity).toFixed(2));
    fs.baseEquity = Number((fs.baseEquity + b.baseEquity).toFixed(2));
    fs.activeCap = Number((fs.activeCap + b.activeCap).toFixed(2));
    fs.lockedProfit = Number((fs.lockedProfit + (b.lockedProfit || 0)).toFixed(2));
    fs.openPnL = Number((fs.openPnL + b.openPnLUsdt).toFixed(2));
    if (b.posSide === 'LONG') fs.longCount++;
    else if (b.posSide === 'SHORT') fs.shortCount++;
    else fs.cashCount++;
  });

  ['live', 'paper'].forEach(function(fl) {
    const f = sum[fl];
    f.returnPct = f.baseEquity > 0 ? Number((((f.equity - f.baseEquity) / f.baseEquity) * 100).toFixed(2)) : 0;
  });
  state.snapshot.fleetSummary = sum;
}

function getFilteredBots(bots) {
  if (!bots) return [];
  if (state.fleet === 'compare') return bots;
  return bots.filter(function(b) { return b.fleet === state.fleet; });
}

// ============================================================================
// SEKME 1: ÖZET (OVERVIEW) + SERMAYE GETİRİ GRAFİĞİ
// ============================================================================
function renderOverview() {
  const el = document.getElementById('view-overview');
  if (!state.snapshot) {
    el.innerHTML = '<div class="card muted-text">Veriler yükleniyor...</div>';
    return;
  }

  destroyAllCharts();
  const snap = state.snapshot;
  const activeFleet = state.fleet === 'paper' ? 'paper' : 'live';
  const fs = snap.fleetSummary[activeFleet];
  const bots = getFilteredBots(snap.bots);

  let html = '';

  if (state.fleet === 'compare') {
    const lv = snap.fleetSummary.live;
    const pp = snap.fleetSummary.paper;
    html += `
      <div class="card hero-card">
        <div class="hero-label">⚖️ CANLI vs PAPER KARŞILAŞTIRMA</div>
        <div style="display:grid;grid-template-columns:1fr 1fr;gap:10px;margin-top:6px;">
          <div>
            <div class="metric-label">🔥 Canlı Filo</div>
            <div class="mono" style="font-size:20px;font-weight:700;">${lv.equity.toFixed(2)} $</div>
            <span class="badge ${badgeSign(lv.returnPct)} mono">${fmtPct(lv.returnPct)}</span>
          </div>
          <div>
            <div class="metric-label">🧪 Paper Filo</div>
            <div class="mono" style="font-size:20px;font-weight:700;">${pp.equity.toFixed(2)} $</div>
            <span class="badge ${badgeSign(pp.returnPct)} mono">${fmtPct(pp.returnPct)}</span>
          </div>
        </div>
      </div>`;
  } else {
    const totalBots = fs.longCount + fs.shortCount + fs.cashCount;
    const longPct = totalBots > 0 ? Math.round((fs.longCount / totalBots) * 100) : 0;
    const shortPct = totalBots > 0 ? Math.round((fs.shortCount / totalBots) * 100) : 0;
    const cashPct = Math.max(0, 100 - longPct - shortPct);

    const lockedPart = activeFleet === 'live' && fs.lockedProfit > 0
      ? `<span class="badge info mono">🔒 Kilitli: ${fs.lockedProfit.toFixed(2)}$</span>`
      : '';

    html += `
      <div class="card hero-card">
        <div class="hero-label">${activeFleet === 'live' ? '🔥 CANLI FİLO TOPLAM BAKİYE' : '🧪 PAPER FİLO TOPLAM BAKİYE'}</div>
        <div id="hero-eq-val" class="hero-value mono">${fs.equity.toFixed(2)} <span style="font-size:14px;color:var(--text-muted)">USDT</span></div>
        <div class="hero-sub">
          <span id="hero-ret-badge" class="badge ${badgeSign(fs.returnPct)} mono">Getiri: ${fmtPct(fs.returnPct)}</span>
          <span id="hero-pnl-badge" class="badge ${badgeSign(fs.openPnL)} mono">Açık PnL: ${fmtUsd(fs.openPnL)}</span>
          ${lockedPart}
        </div>
        <div class="bar-wrap">
          <div class="bar-head">
            <span>Net Filo Yönü (Korelasyon)</span>
            <span class="mono">${fs.longCount}L · ${fs.shortCount}S · ${fs.cashCount} Nakit</span>
          </div>
          <div class="bar-track">
            <div class="bar-fill" style="width:${longPct}%;background:var(--emerald);"></div>
            <div class="bar-fill" style="width:${shortPct}%;background:var(--coral);"></div>
            <div class="bar-fill" style="width:${cashPct}%;background:#334155;"></div>
          </div>
        </div>
      </div>`;
  }

  // Sermaye Getiri Grafiği Kartı
  const toggleHtml = state.fleet === 'compare'
    ? '<span class="badge info mono">Normalize %</span>'
    : `<div class="mini-toggle">
         <button data-eq-mode="usd" class="${state.eqMode === 'usd' ? 'active' : ''}">$</button>
         <button data-eq-mode="pct" class="${state.eqMode === 'pct' ? 'active' : ''}">%</button>
       </div>`;

  html += `
    <div class="card">
      <div class="chart-head-row">
        <div class="hero-label" style="margin:0;">💰 SERMAYE GETİRİ GRAFİĞİ</div>
        ${toggleHtml}
      </div>
      <div class="chart-box-sm"><canvas id="canvas-overview-eq"></canvas></div>
    </div>`;

  bots.forEach(function(b) {
    const fleetBadge = b.fleet === 'live' ? '<span class="badge pos">🔥 CANLI</span>' : '<span class="badge warn">🧪 PAPER</span>';
    const posBadge = b.posSide === 'LONG'
      ? `<span class="badge pos">🟢 LONG</span>`
      : (b.posSide === 'SHORT' ? `<span class="badge neg">🔴 SHORT</span>` : `<span class="badge neutral">⚪ NAKİT</span>`);
    const stgBadge = `<span class="badge info mono">Stg ${escapeHtml(b.weinstein.stage)} · RS ${b.weinstein.rsVsBtc >= 0 ? '+' : ''}${b.weinstein.rsVsBtc}%</span>`;
    const hBadge = b.health.status === 'HEALTHY'
      ? `<span class="badge pos mono">🩺 ${b.health.score}</span>`
      : (b.health.status === 'WATCH' ? `<span class="badge warn mono">🩺 ${b.health.score}</span>` : `<span class="badge neg mono">🔧 ${b.health.score}</span>`);

    let bottomBar = '';
    if (b.posSide !== 'NAKIT' && b.stopDistPct !== null) {
      const breached = b.stopDistPct <= 0;
      const fillW = breached ? 2 : Math.max(4, Math.min(100, (b.stopDistPct / Math.max(0.5, b.stopPct || 4)) * 100));
      const barCol = breached || b.stopDistPct < 1.0 ? 'var(--coral)' : (b.stopDistPct < 2.0 ? 'var(--amber)' : 'var(--emerald)');
      const stopTxt = breached ? `🚨 STOP AŞILDI (${b.stopDistPct}%)` : `${b.stopDistPct}% kaldı`;
      bottomBar = `
        <div class="bar-wrap">
          <div class="bar-head">
            <span>Stop-Loss Mesafe Radarı (Stop: <span class="mono">${b.stopPrice}</span>)</span>
            <span id="stop-txt-${b.id}" class="mono" style="color:${barCol}">${stopTxt}</span>
          </div>
          <div class="bar-track">
            <div id="stop-bar-${b.id}" class="bar-fill" style="width:${fillW}%;background:${barCol};"></div>
          </div>
        </div>`;
    } else {
      bottomBar = `<div class="radar-box">📡 <strong>Sinyal Radarı:</strong> ${escapeHtml(b.signalRadar.proximityText)}</div>`;
    }

    html += `
      <div class="card">
        <div class="bot-head">
          <div>
            <div class="bot-title">${escapeHtml(b.label)} ${fleetBadge}</div>
            <div class="bot-sub">${escapeHtml(b.strategyLabel)}</div>
          </div>
          <div style="display:flex;gap:4px;flex-wrap:wrap;justify-content:flex-end;">
            ${posBadge} ${hBadge}
          </div>
        </div>
        <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:4px;">
          <span id="px-${b.id}" class="mono" style="font-size:16px;font-weight:700;">$${b.livePrice}</span>
          ${stgBadge}
        </div>
        <div class="bot-grid">
          <div>
            <div class="metric-label">Canlı Bakiye</div>
            <div id="eq-${b.id}" class="metric-val mono">${b.totalLiveEquity.toFixed(2)}$</div>
          </div>
          <div>
            <div class="metric-label">Bot vs Al-Tut</div>
            <div id="bvh-${b.id}" class="metric-val mono"><span class="${clsSign(b.botPct)}">${fmtPct(b.botPct)}</span> / <span class="${clsSign(b.holdPct)}">${fmtPct(b.holdPct)}</span></div>
          </div>
          <div>
            <div class="metric-label">Alfa / Açık PnL</div>
            <div id="alp-${b.id}" class="metric-val mono"><span class="${clsSign(b.alphaPct)}">${fmtPct(b.alphaPct)}</span> · <span class="${clsSign(b.openPnLUsdt)}">${fmtUsd(b.openPnLUsdt)}</span></div>
          </div>
        </div>
        ${bottomBar}
      </div>`;
  });

  el.innerHTML = html;

  el.querySelectorAll('[data-eq-mode]').forEach(function(btn) {
    btn.addEventListener('click', function() {
      haptic();
      state.eqMode = btn.getAttribute('data-eq-mode');
      renderOverview();
    });
  });

  renderOverviewEquityChart();
}

function renderOverviewEquityChart() {
  const canvas = document.getElementById('canvas-overview-eq');
  if (!canvas || !state.history || !state.history.fleetSeries || !state.snapshot) return;

  const fsLive = state.snapshot.fleetSummary.live;
  const fsPaper = state.snapshot.fleetSummary.paper;
  const liveSeries = state.history.fleetSeries.live || [];
  const paperSeries = state.history.fleetSeries.paper || [];

  let labels = [];
  let datasets = [];
  let isPct = (state.fleet === 'compare' || state.eqMode === 'pct');

  if (state.fleet === 'compare') {
    const baseSrc = liveSeries.length >= paperSeries.length ? liveSeries : paperSeries;
    labels = baseSrc.map(function(p) { return p.t; }).concat(['Canlı']);
    datasets = [
      {
        label: '🔥 Canlı Filo %',
        data: liveSeries.map(function(p) { return p.retPct; }).concat([fsLive.returnPct]),
        borderColor: '#10b981',
        backgroundColor: 'rgba(16, 185, 129, 0.10)',
        fill: true,
        borderWidth: 2.2,
        pointRadius: 0,
        tension: 0.25
      },
      {
        label: '🧪 Paper Filo %',
        data: paperSeries.map(function(p) { return p.retPct; }).concat([fsPaper.returnPct]),
        borderColor: '#f59e0b',
        backgroundColor: 'rgba(245, 158, 11, 0.08)',
        fill: true,
        borderWidth: 2.2,
        pointRadius: 0,
        tension: 0.25
      }
    ];
  } else {
    const fl = state.fleet === 'paper' ? 'paper' : 'live';
    const src = state.history.fleetSeries[fl] || [];
    const curFs = state.snapshot.fleetSummary[fl];
    const col = fl === 'live' ? '#10b981' : '#f59e0b';
    const fillCol = fl === 'live' ? 'rgba(16, 185, 129, 0.12)' : 'rgba(245, 158, 11, 0.12)';
    labels = src.map(function(p) { return p.t; }).concat(['Canlı']);
    datasets = [{
      label: fl === 'live' ? (isPct ? 'Canlı Getiri %' : 'Canlı Sermaye ($)') : (isPct ? 'Paper Getiri %' : 'Paper Sermaye ($)'),
      data: src.map(function(p) { return isPct ? p.retPct : p.eq; }).concat([isPct ? curFs.returnPct : curFs.equity]),
      borderColor: col,
      backgroundColor: fillCol,
      fill: true,
      borderWidth: 2.3,
      pointRadius: 0,
      tension: 0.25
    }];
  }

  state.charts.overviewEq = new Chart(canvas, {
    type: 'line',
    data: { labels: labels, datasets: datasets },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      interaction: { mode: 'index', intersect: false },
      plugins: {
        legend: { labels: { color: '#94a3b8', boxWidth: 10, font: { size: 11 } } }
      },
      scales: {
        x: { ticks: { color: '#64748b', maxTicksLimit: 5, font: { size: 10 } }, grid: { color: '#1e2530' } },
        y: {
          ticks: {
            color: '#94a3b8',
            font: { size: 10 },
            callback: function(v) { return isPct ? (v + '%') : ('$' + v); }
          },
          grid: { color: '#1e2530' }
        }
      }
    }
  });
}

function updateOverviewLiveInPlace() {
  if (!state.snapshot) return;
  const activeFleet = state.fleet === 'paper' ? 'paper' : 'live';
  const fs = state.snapshot.fleetSummary[activeFleet];

  const heroEq = document.getElementById('hero-eq-val');
  if (heroEq) heroEq.innerHTML = `${fs.equity.toFixed(2)} <span style="font-size:14px;color:var(--text-muted)">USDT</span>`;
  const heroRet = document.getElementById('hero-ret-badge');
  if (heroRet) {
    heroRet.className = `badge ${badgeSign(fs.returnPct)} mono`;
    heroRet.textContent = `Getiri: ${fmtPct(fs.returnPct)}`;
  }
  const heroPnl = document.getElementById('hero-pnl-badge');
  if (heroPnl) {
    heroPnl.className = `badge ${badgeSign(fs.openPnL)} mono`;
    heroPnl.textContent = `Açık PnL: ${fmtUsd(fs.openPnL)}`;
  }

  getFilteredBots(state.snapshot.bots).forEach(function(b) {
    const pxEl = document.getElementById('px-' + b.id);
    if (pxEl) pxEl.textContent = '$' + b.livePrice;
    const eqEl = document.getElementById('eq-' + b.id);
    if (eqEl) eqEl.textContent = b.totalLiveEquity.toFixed(2) + '$';
    const bvhEl = document.getElementById('bvh-' + b.id);
    if (bvhEl) bvhEl.innerHTML = `<span class="${clsSign(b.botPct)}">${fmtPct(b.botPct)}</span> / <span class="${clsSign(b.holdPct)}">${fmtPct(b.holdPct)}</span>`;
    const alpEl = document.getElementById('alp-' + b.id);
    if (alpEl) alpEl.innerHTML = `<span class="${clsSign(b.alphaPct)}">${fmtPct(b.alphaPct)}</span> · <span class="${clsSign(b.openPnLUsdt)}">${fmtUsd(b.openPnLUsdt)}</span>`;

    if (b.posSide !== 'NAKIT' && b.stopDistPct !== null) {
      const stopTxt = document.getElementById('stop-txt-' + b.id);
      const stopBar = document.getElementById('stop-bar-' + b.id);
      const breached = b.stopDistPct <= 0;
      const barCol = breached || b.stopDistPct < 1.0 ? 'var(--coral)' : (b.stopDistPct < 2.0 ? 'var(--amber)' : 'var(--emerald)');
      if (stopTxt) {
        stopTxt.style.color = barCol;
        stopTxt.textContent = breached ? `🚨 STOP AŞILDI (${b.stopDistPct}%)` : `${b.stopDistPct}% kaldı`;
      }
      if (stopBar) {
        stopBar.style.background = barCol;
        stopBar.style.width = (breached ? 2 : Math.max(4, Math.min(100, (b.stopDistPct / Math.max(0.5, b.stopPct || 4)) * 100))) + '%';
      }
    }
  });

  const ch = state.charts.overviewEq;
  if (ch) {
    if (state.fleet === 'compare') {
      const d0 = ch.data.datasets[0].data;
      const d1 = ch.data.datasets[1].data;
      d0[d0.length - 1] = state.snapshot.fleetSummary.live.returnPct;
      d1[d1.length - 1] = state.snapshot.fleetSummary.paper.returnPct;
    } else {
      const fl = state.fleet === 'paper' ? 'paper' : 'live';
      const d0 = ch.data.datasets[0].data;
      d0[d0.length - 1] = state.eqMode === 'pct' ? state.snapshot.fleetSummary[fl].returnPct : state.snapshot.fleetSummary[fl].equity;
    }
    ch.update('none');
  }
}

// ============================================================================
// SEKME 2: CANLI GRAFİKLER (HER PARİTE AYRI BOT vs BEYAZ AL-TUT + DRAWDOWN)
// ============================================================================
function buildAlignedDrawdownDatasets(bots) {
  const allTs = [];
  const labelByTs = {};
  bots.forEach(function(b) {
    (state.history.seriesByBot[b.id] || []).forEach(function(p) {
      if (!labelByTs[p.tsMs]) {
        labelByTs[p.tsMs] = p.t;
        allTs.push(p.tsMs);
      }
    });
  });
  allTs.sort(function(a, b) { return a - b; });
  const labels = allTs.map(function(ts) { return labelByTs[ts]; }).concat(['Canlı']);

  const datasets = bots.map(function(b) {
    const raw = state.history.seriesByBot[b.id] || [];
    let rIdx = 0;
    let lastDD = 0;
    const ddArr = allTs.map(function(ts) {
      while (rIdx < raw.length && raw[rIdx].tsMs <= ts) {
        lastDD = raw[rIdx].ddPct;
        rIdx++;
      }
      return lastDD;
    });
    const lastEq = b.totalLiveEquity;
    const peakEq = raw.reduce(function(mx, p) { return Math.max(mx, p.eq || 0); }, lastEq);
    const liveDd = peakEq > 0 ? Number((((lastEq - peakEq) / peakEq) * 100).toFixed(2)) : 0;
    ddArr.push(liveDd);

    return {
      label: b.id + ' DD %',
      data: ddArr,
      borderColor: PAIR_COLORS[b.id] || '#ef4444',
      backgroundColor: 'rgba(239, 68, 68, 0.08)',
      fill: true,
      borderWidth: 1.8,
      pointRadius: 0,
      tension: 0.2
    };
  });

  return { labels: labels, datasets: datasets };
}

function renderCharts() {
  const el = document.getElementById('view-charts');
  if (!state.history || !state.history.seriesByBot) {
    el.innerHTML = '<div class="card muted-text">Grafik serisi yükleniyor...</div>';
    return;
  }

  destroyAllCharts();
  const bots = getFilteredBots(state.snapshot ? state.snapshot.bots : []);
  if (bots.length === 0) return;

  const pairCardsHtml = bots.map(function(b) {
    return `
      <div class="card">
        <div class="chart-head-row">
          <div class="hero-label" style="margin:0;">📈 ${escapeHtml(b.label)}: BOT (%) vs AL-TUT (%)</div>
          <div id="chart-badges-${b.id}" class="mono" style="font-size:11px;">
            <span class="${clsSign(b.botPct)}">Bot ${fmtPct(b.botPct)}</span> ·
            <span style="color:#ffffff">Al-Tut ${fmtPct(b.holdPct)}</span>
          </div>
        </div>
        <div class="chart-box-sm"><canvas id="canvas-pair-${b.id}"></canvas></div>
      </div>`;
  }).join('');

  el.innerHTML = `
    <div class="pill-row">
      ${['24h', '7d', '30d', 'all'].map(function(r) {
        const lbl = r === '24h' ? '24S' : (r === '7d' ? '7G' : (r === '30d' ? '30G' : 'Tümü'));
        return `<button class="pill-btn ${state.range === r ? 'active' : ''}" data-range="${r}">${lbl}</button>`;
      }).join('')}
    </div>
    ${pairCardsHtml}
    <div class="card">
      <div class="hero-label">📉 CANLI DRAWDOWN (UNDERWATER %)</div>
      <div class="chart-box"><canvas id="canvas-dd"></canvas></div>
    </div>`;

  el.querySelectorAll('[data-range]').forEach(function(btn) {
    btn.addEventListener('click', async function() {
      haptic();
      state.range = btn.getAttribute('data-range');
      state.history = await callApi('history', { range: state.range });
      saveSwrCache();
      renderCharts();
    });
  });

  const commonOpts = {
    responsive: true,
    maintainAspectRatio: false,
    interaction: { mode: 'index', intersect: false },
    plugins: {
      legend: { labels: { color: '#94a3b8', boxWidth: 10, font: { size: 11 } } }
    },
    scales: {
      x: { ticks: { color: '#64748b', maxTicksLimit: 5, font: { size: 10 } }, grid: { color: '#1e2530' } },
      y: { ticks: { color: '#94a3b8', font: { size: 10 }, callback: function(v) { return v + '%'; } }, grid: { color: '#1e2530' } }
    }
  };

  // Her parite için ayrı Bot (parite rengi) vs Al-Tut (HER ZAMAN BEYAZ #ffffff)
  bots.forEach(function(b) {
    const raw = state.history.seriesByBot[b.id] || [];
    const labels = raw.map(function(p) { return p.t; }).concat(['Canlı']);
    const botArr = raw.map(function(p) { return p.botPct; }).concat([b.botPct]);
    const holdArr = raw.map(function(p) { return p.holdPct; }).concat([b.holdPct]);
    const canvas = document.getElementById('canvas-pair-' + b.id);
    if (!canvas) return;

    state.charts['pair_' + b.id] = new Chart(canvas, {
      type: 'line',
      data: {
        labels: labels,
        datasets: [
          {
            label: b.id + ' Bot %',
            data: botArr,
            borderColor: PAIR_COLORS[b.id] || '#10b981',
            borderWidth: 2.3,
            pointRadius: 0,
            tension: 0.25
          },
          {
            label: b.id + ' Al-Tut %',
            data: holdArr,
            borderColor: '#ffffff',
            borderDash: [5, 4],
            borderWidth: 1.7,
            pointRadius: 0,
            tension: 0.25
          }
        ]
      },
      options: commonOpts
    });
  });

  const ddData = buildAlignedDrawdownDatasets(bots);
  state.charts.dd = new Chart(document.getElementById('canvas-dd'), {
    type: 'line',
    data: ddData,
    options: commonOpts
  });
}

function updateChartsLiveInPlace() {
  if (!state.snapshot || !state.history || !state.history.seriesByBot) return;
  const bots = getFilteredBots(state.snapshot.bots);

  bots.forEach(function(b, idx) {
    const badgeEl = document.getElementById('chart-badges-' + b.id);
    if (badgeEl) {
      badgeEl.innerHTML = `<span class="${clsSign(b.botPct)}">Bot ${fmtPct(b.botPct)}</span> · <span style="color:#ffffff">Al-Tut ${fmtPct(b.holdPct)}</span>`;
    }
    const ch = state.charts['pair_' + b.id];
    if (ch) {
      const dBot = ch.data.datasets[0].data;
      const dHold = ch.data.datasets[1].data;
      dBot[dBot.length - 1] = b.botPct;
      dHold[dHold.length - 1] = b.holdPct;
      ch.update('none');
    }
    if (state.charts.dd && state.charts.dd.data.datasets[idx]) {
      const raw = state.history.seriesByBot[b.id] || [];
      const lastEq = b.totalLiveEquity;
      const peakEq = raw.reduce(function(mx, p) { return Math.max(mx, p.eq || 0); }, lastEq);
      const liveDd = peakEq > 0 ? Number((((lastEq - peakEq) / peakEq) * 100).toFixed(2)) : 0;
      const dArr = state.charts.dd.data.datasets[idx].data;
      dArr[dArr.length - 1] = liveDd;
    }
  });
  if (state.charts.dd) state.charts.dd.update('none');
}

// ============================================================================
// SEKME 3: TAKVİM ISI HARİTASI + SEANS BAZLI İSTATİSTİK
// ============================================================================
function renderCalendar() {
  const el = document.getElementById('view-calendar');
  if (!state.calendar) {
    el.innerHTML = '<div class="card muted-text">Takvim yükleniyor...</div>';
    return;
  }

  destroyAllCharts();
  const cal = state.calendar;
  const parts = cal.month.split('-');
  const yr = parseInt(parts[0], 10);
  const mo = parseInt(parts[1], 10);
  const firstDow = (new Date(yr, mo - 1, 1).getDay() + 6) % 7;
  const daysInMonth = new Date(yr, mo, 0).getDate();

  let cellsHtml = '';
  for (let i = 0; i < firstDow; i++) {
    cellsHtml += '<div class="cal-cell empty"></div>';
  }
  for (let d = 1; d <= daysInMonth; d++) {
    const dk = cal.month + '-' + (d < 10 ? '0' + d : d);
    const info = cal.days[dk];
    let bg = 'var(--surface-2)';
    let borderCol = 'var(--border)';
    let pnlHtml = '';
    const noteDot = (cal.notes && cal.notes[dk]) ? '<span class="cal-note-dot"></span>' : '';

    if (info && info.count > 0) {
      if (info.netUsdt > 0) {
        const alpha = Math.min(0.45, 0.12 + Math.abs(info.netUsdt) * 0.08);
        bg = `rgba(16, 185, 129, ${alpha})`;
        borderCol = 'rgba(16, 185, 129, 0.45)';
        pnlHtml = `<span class="cal-pnl mono pos-text">+${info.netUsdt.toFixed(1)}$</span>`;
      } else if (info.netUsdt < 0) {
        const alpha = Math.min(0.45, 0.12 + Math.abs(info.netUsdt) * 0.08);
        bg = `rgba(239, 68, 68, ${alpha})`;
        borderCol = 'rgba(239, 68, 68, 0.45)';
        pnlHtml = `<span class="cal-pnl mono neg-text">${info.netUsdt.toFixed(1)}$</span>`;
      } else {
        pnlHtml = '<span class="cal-pnl mono muted-text">0.0$</span>';
      }
    }

    cellsHtml += `
      <div class="cal-cell" data-date="${dk}" style="background:${bg};border-color:${borderCol};">
        ${noteDot}
        <span class="mono">${d}</span>
        ${pnlHtml}
      </div>`;
  }

  let sessRows = '';
  (cal.sessionStats || []).forEach(function(s) {
    sessRows += `
      <tr>
        <td>${escapeHtml(s.label)}</td>
        <td class="mono">${s.count}</td>
        <td class="mono">%${s.winRate}</td>
        <td class="mono ${clsSign(s.netUsdt)}">${fmtUsd(s.netUsdt)}</td>
      </tr>`;
  });

  el.innerHTML = `
    <div class="card">
      <div class="cal-header">
        <button id="cal-prev" class="icon-btn">◀</button>
        <strong class="mono">${cal.month} (${state.fleet === 'paper' ? 'Paper' : (state.fleet === 'live' ? 'Canlı' : 'Tümü')})</strong>
        <button id="cal-next" class="icon-btn">▶</button>
      </div>
      <div class="cal-grid">
        <div class="cal-dow">Pzt</div><div class="cal-dow">Sal</div><div class="cal-dow">Çar</div>
        <div class="cal-dow">Per</div><div class="cal-dow">Cum</div><div class="cal-dow">Cmt</div><div class="cal-dow">Paz</div>
        ${cellsHtml}
      </div>
    </div>
    <div class="card">
      <div class="hero-label">🕒 AÇILIŞ SAATİ & SEANS PERFORMANSI (UTC+3)</div>
      <table class="data-table">
        <thead><tr><th>Seans</th><th>Adet</th><th>WR</th><th>Net</th></tr></thead>
        <tbody>${sessRows || '<tr><td colspan="4" class="muted-text">Henüz seans verisi yok.</td></tr>'}</tbody>
      </table>
    </div>`;

  document.getElementById('cal-prev').addEventListener('click', function() { shiftCalMonth(-1); });
  document.getElementById('cal-next').addEventListener('click', function() { shiftCalMonth(1); });

  el.querySelectorAll('.cal-cell[data-date]').forEach(function(cell) {
    cell.addEventListener('click', function() {
      haptic();
      openCalendarDaySheet(cell.getAttribute('data-date'));
    });
  });
}

async function shiftCalMonth(delta) {
  haptic();
  const p = state.calMonth.split('-');
  const d = new Date(parseInt(p[0], 10), parseInt(p[1], 10) - 1 + delta, 1);
  state.calMonth = d.getFullYear() + '-' + (d.getMonth() + 1 < 10 ? '0' + (d.getMonth() + 1) : (d.getMonth() + 1));
  const fl = state.fleet === 'compare' ? 'all' : state.fleet;
  state.calendar = await callApi('calendar', { fleet: fl, month: state.calMonth });
  renderCalendar();
}

function openCalendarDaySheet(dateKey) {
  const cal = state.calendar;
  const info = (cal.days && cal.days[dateKey]) ? cal.days[dateKey] : { netUsdt: 0, trades: [], note: (cal.notes && cal.notes[dateKey]) || '' };
  const fleet = state.fleet === 'compare' ? 'live' : state.fleet;

  let tradesHtml = '';
  (info.trades || []).forEach(function(t) {
    tradesHtml += `
      <div class="trade-item">
        <div class="trade-top">
          <strong>${escapeHtml(t.botId)} · ${escapeHtml(t.side)} (${escapeHtml(t.closeType)})</strong>
          <span class="mono ${clsSign(t.netUsdt)}">${fmtUsd(t.netUsdt)} (${fmtPct(t.netPct)})</span>
        </div>
        <div class="trade-meta">
          ${escapeHtml(t.entrySessionLabel || '')} · Stg ${escapeHtml(t.entryStage)} → ${escapeHtml(t.exitStage)}
        </div>
      </div>`;
  });

  openBottomSheet(dateKey + ' Özeti', `
    <div style="margin-bottom:10px;">
      <span class="badge ${badgeSign(info.netUsdt)} mono">Gün Net: ${fmtUsd(info.netUsdt)}</span>
    </div>
    ${tradesHtml || '<div class="muted-text" style="margin-bottom:10px;">Bu tarihte kapanmış işlem yok.</div>'}
    <div style="margin-top:12px;">
      <div class="hero-label">📝 GÜN NOTU (JOURNAL)</div>
      <textarea id="day-note-input" class="input-field" rows="3" placeholder="Örn: FED gecesi stop / v4.2 ilk gün...">${escapeHtml(info.note || (cal.notes && cal.notes[dateKey]) || '')}</textarea>
      <button id="save-day-note-btn" class="btn-primary" style="width:100%;">Notu Kaydet</button>
    </div>
  `);

  document.getElementById('save-day-note-btn').addEventListener('click', async function() {
    const btn = document.getElementById('save-day-note-btn');
    const txt = document.getElementById('day-note-input').value;
    btn.disabled = true;
    btn.textContent = 'Kaydediliyor...';
    try {
      await callApi('saveNote', { dateKey: dateKey, fleet: fleet, note: txt });
      if (!cal.notes) cal.notes = {};
      cal.notes[dateKey] = txt;
      if (cal.days && cal.days[dateKey]) cal.days[dateKey].note = txt;
      closeBottomSheet();
      renderCalendar();
    } catch (err) {
      btn.disabled = false;
      btn.textContent = 'Notu Kaydet';
      showStatusBanner('⚠️ Not kaydedilemedi: ' + err.message);
    }
  });
}

// ============================================================================
// SEKME 4: BOT SAĞLIĞI, WEINSTEIN (1A-4C) & RE-OPTİMİZASYON
// ============================================================================
function renderHealth() {
  const el = document.getElementById('view-health');
  if (!state.health || !state.health.bots) {
    el.innerHTML = '<div class="card muted-text">Sağlık & Weinstein verisi yükleniyor...</div>';
    return;
  }

  destroyAllCharts();
  const bots = getFilteredBots(state.health.bots);
  let html = '';

  bots.forEach(function(b) {
    const h = b.health;
    const w = b.weinstein;
    const m = b.metrics;
    const hBadgeCls = h.status === 'HEALTHY' ? 'pos' : (h.status === 'WATCH' ? 'warn' : 'neg');

    const reasonsHtml = (h.reasons || []).map(function(r) {
      return `<li>${escapeHtml(r)}</li>`;
    }).join('');

    const stageRows = (m.byStage || []).map(function(s) {
      return `<tr><td class="mono">${escapeHtml(s.stage)}</td><td class="mono">${s.count}</td><td class="mono">%${s.winRate}</td><td class="mono">${s.pf}</td><td class="mono ${clsSign(s.netUsdt)}">${fmtUsd(s.netUsdt)}</td></tr>`;
    }).join('');

    const promoHtml = b.fleet === 'paper' && m.promotion
      ? `<div class="radar-box" style="margin-top:8px;">
           <strong>🧪 Canlıya Terfi Skoru: %${m.promotion.score}</strong>
           ${m.promotion.checks.map(function(c) {
             return `<div>${c.passed ? '✅' : '⬜'} ${escapeHtml(c.label)}</div>`;
           }).join('')}
         </div>`
      : '';

    html += `
      <div class="card">
        <div class="bot-head">
          <div>
            <div class="bot-title">${escapeHtml(b.label)} <span class="badge ${hBadgeCls} mono">${h.score}/100 · ${escapeHtml(h.label)}</span></div>
            <div class="bot-sub">Heartbeat: ${h.heartbeatOk ? '🟢 Normal' : '🔴 Gecikmeli'} (${h.minutesSinceLastCheck !== null ? h.minutesSinceLastCheck + ' dk önce' : '?'})</div>
          </div>
        </div>
        <ul style="margin:6px 0 10px 18px;padding:0;font-size:12px;color:var(--text-muted);">${reasonsHtml}</ul>

        <div class="radar-box">
          <strong>🌊 Günlük (1D) Stan Weinstein: Stage ${escapeHtml(w.stage)} (${escapeHtml(w.bias)})</strong><br/>
          <span>${escapeHtml(w.description)}</span><br/>
          <span class="mono">MA210 Uzaklık: ${w.distMa210Pct >= 0 ? '+' : ''}${w.distMa210Pct}% · Eğim: ${w.slope20Pct >= 0 ? '+' : ''}${w.slope20Pct}% · RS (vs BTC): ${w.rsVsBtc >= 0 ? '+' : ''}${w.rsVsBtc}% · Funding: ${w.fundingPct >= 0 ? '+' : ''}${w.fundingPct}%</span>
        </div>

        <div class="bot-grid" style="margin-top:10px;">
          <div>
            <div class="metric-label">Long (WR / Net)</div>
            <div class="metric-val mono">%${m.bySide.LONG.count ? Math.round((m.bySide.LONG.wins / m.bySide.LONG.count) * 100) : 0} · ${fmtUsd(m.bySide.LONG.netUsdt)}</div>
          </div>
          <div>
            <div class="metric-label">Short (WR / Net)</div>
            <div class="metric-val mono">%${m.bySide.SHORT.count ? Math.round((m.bySide.SHORT.wins / m.bySide.SHORT.count) * 100) : 0} · ${fmtUsd(m.bySide.SHORT.netUsdt)}</div>
          </div>
          <div>
            <div class="metric-label">Max DD / PF</div>
            <div class="metric-val mono">%${m.maxDDPct} · ${m.profitFactor}</div>
          </div>
        </div>

        <div class="hero-label" style="margin-top:8px;">📊 WEINSTEIN AŞAMA PERFORMANS MATRİSİ</div>
        <table class="data-table">
          <thead><tr><th>Aşama</th><th>Adet</th><th>WR</th><th>PF</th><th>Net</th></tr></thead>
          <tbody>${stageRows || '<tr><td colspan="5" class="muted-text">Henüz aşama etiketi birikmedi.</td></tr>'}</tbody>
        </table>
        ${promoHtml}
      </div>`;
  });

  el.innerHTML = html;
}

// ============================================================================
// SEKME 5: İŞLEMLER, SLİPPAGE DENETİMİ & RAPOR PORTALI
// ============================================================================
function renderTrades() {
  const el = document.getElementById('view-trades');
  if (!state.trades) {
    el.innerHTML = '<div class="card muted-text">İşlemler yükleniyor...</div>';
    return;
  }

  destroyAllCharts();
  const m = state.trades.metrics || {};
  const list = state.trades.trades || [];
  const slipTxt = m.avgSlippagePct !== null && m.avgSlippagePct !== undefined ? (m.avgSlippagePct + '%') : 'Hesaplanıyor';

  const itemsHtml = list.map(function(t) {
    return `
      <div class="trade-item">
        <div class="trade-top">
          <strong>${escapeHtml(t.botId)} · ${escapeHtml(t.side)} <span class="badge neutral">${escapeHtml(t.closeType)}</span></strong>
          <span class="mono ${clsSign(t.netUsdt)}">${fmtUsd(t.netUsdt)} (${fmtPct(t.netPct)})</span>
        </div>
        <div class="trade-meta mono">
          ${escapeHtml(t.openTime)} → ${escapeHtml(t.closeTime)}
        </div>
        <div class="trade-meta">
          🕒 ${escapeHtml(t.entrySessionLabel || '-')} · 🌊 ${escapeHtml(t.entryStage)} → ${escapeHtml(t.exitStage)}
          ${t.note ? `<br/>📝 ${escapeHtml(t.note)}` : ''}
        </div>
      </div>`;
  }).join('');

  el.innerHTML = `
    <div class="card" style="display:flex;justify-content:space-between;align-items:center;gap:10px;">
      <div>
        <div class="hero-label">📄 COLAB OPTİMİZASYON RAPORLARI</div>
        <div class="muted-text" style="font-size:12px;">HTML raporlarını indirmeden aç</div>
      </div>
      <a class="btn-primary" href="${escapeHtml(safeHttpsUrl(state.trades.raporPortalUrl))}" target="_blank" rel="noopener">Portal ↗</a>
    </div>
    <div class="card">
      <div class="bot-grid" style="border:none;margin:0;padding:0;">
        <div><div class="metric-label">Toplam İşlem</div><div class="metric-val mono">${m.totalTrades || 0}</div></div>
        <div><div class="metric-label">Win Rate / PF</div><div class="metric-val mono">%${m.winRate || 0} · ${m.profitFactor || 0}</div></div>
        <div><div class="metric-label">Ort. Maliyet/Slip</div><div class="metric-val mono">${slipTxt}</div></div>
      </div>
    </div>
    <div class="card">
      <div class="hero-label">📑 SON İŞLEMLER AKIŞI</div>
      ${itemsHtml || '<div class="muted-text">Henüz işlem kaydı yok.</div>'}
    </div>`;
}

// ============================================================================
// ÇEKMECE (MODAL) & AYARLAR
// ============================================================================
function openBottomSheet(title, bodyHtml) {
  document.getElementById('sheet-title').textContent = title;
  document.getElementById('sheet-body').innerHTML = bodyHtml;
  document.getElementById('sheet-backdrop').classList.add('open');
}

function closeBottomSheet() {
  document.getElementById('sheet-backdrop').classList.remove('open');
}

function openSettingsSheet() {
  openBottomSheet('⚙️ Bağlantı Ayarları', `
    <div class="hero-label">GAS WEB APP URL (/exec)</div>
    <input id="cfg-api-url" class="input-field mono" type="url" value="${escapeHtml(state.apiUrl)}" placeholder="https://script.google.com/macros/s/.../exec" />
    <div class="hero-label">API_SECRET_TOKEN (Opsiyonel — Sadece Tarayıcı Testi İçin)</div>
    <input id="cfg-api-token" class="input-field mono" type="password" value="${escapeHtml(state.apiToken)}" placeholder="Telegram içinde boş bırakılabilir" />
    <button id="cfg-save-btn" class="btn-primary" style="width:100%;">Kaydet ve Yenile</button>
  `);
  document.getElementById('cfg-save-btn').addEventListener('click', function() {
    const newUrl = document.getElementById('cfg-api-url').value.trim();
    if (newUrl && !/^https:\/\/script\.google\.com\/macros\/s\//i.test(newUrl)) {
      showStatusBanner('⚠️ Geçersiz GAS Web App URL (https://script.google.com/macros/s/... ile başlamalı).');
      return;
    }
    state.apiUrl = newUrl;
    state.apiToken = document.getElementById('cfg-api-token').value.trim();
    localStorage.setItem('okx_fleet_api_url', state.apiUrl);
    localStorage.setItem('okx_fleet_api_token', state.apiToken);
    closeBottomSheet();
    loadActiveTabData(true);
  });
}

async function loadActiveTabData(force) {
  try {
    if (!state.snapshot || !state.history || force) {
      const boot = await callApi('bootstrap', { range: state.range, force: !!force });
      if (boot) {
        if (boot.snapshot) state.snapshot = boot.snapshot;
        if (boot.history) state.history = boot.history;
        recalcLiveSnapshotFromTickers();
        saveSwrCache();
        if (state.tab === 'overview') renderOverview();
        if (state.tab === 'charts') renderCharts();
        pollOkxLiveTickers();
      }
    }
    if (state.tab === 'calendar' && (!state.calendar || force)) {
      const fl = state.fleet === 'compare' ? 'all' : state.fleet;
      state.calendar = await callApi('calendar', { fleet: fl, month: state.calMonth, force: !!force });
      renderCalendar();
    }
    if (state.tab === 'health' && (!state.health || force)) {
      state.health = await callApi('health', { force: !!force });
      renderHealth();
    }
    if (state.tab === 'trades' && (!state.trades || force)) {
      const fl = state.fleet === 'compare' ? 'all' : state.fleet;
      state.trades = await callApi('trades', { fleet: fl, force: !!force });
      renderTrades();
    }
  } catch (err) {
    showStatusBanner('⚠️ Bağlantı Hatası: ' + err.message);
  }
}

function bindEvents() {
  document.querySelectorAll('[data-fleet-btn]').forEach(function(btn) {
    btn.addEventListener('click', function() {
      haptic();
      state.fleet = btn.getAttribute('data-fleet-btn');
      document.body.setAttribute('data-fleet', state.fleet);
      document.querySelectorAll('[data-fleet-btn]').forEach(function(b) { b.classList.remove('active'); });
      btn.classList.add('active');
      state.calendar = null;
      state.trades = null;
      if (state.tab === 'overview') renderOverview();
      else if (state.tab === 'charts') renderCharts();
      else if (state.tab === 'health') renderHealth();
      else loadActiveTabData(false);
    });
  });

  document.querySelectorAll('[data-tab]').forEach(function(btn) {
    btn.addEventListener('click', function() {
      haptic();
      state.tab = btn.getAttribute('data-tab');
      document.querySelectorAll('[data-tab]').forEach(function(b) { b.classList.remove('active'); });
      btn.classList.add('active');
      document.querySelectorAll('.view-section').forEach(function(s) { s.classList.add('hidden'); });
      document.getElementById('view-' + state.tab).classList.remove('hidden');
      if (state.tab === 'overview' && state.snapshot) renderOverview();
      else if (state.tab === 'charts' && state.history) renderCharts();
      loadActiveTabData(false);
    });
  });

  document.getElementById('btn-refresh').addEventListener('click', function() {
    haptic();
    loadActiveTabData(true);
  });
  document.getElementById('btn-settings').addEventListener('click', openSettingsSheet);
  document.getElementById('sheet-close').addEventListener('click', closeBottomSheet);
  document.getElementById('sheet-backdrop').addEventListener('click', function(e) {
    if (e.target.id === 'sheet-backdrop') closeBottomSheet();
  });
}

document.addEventListener('DOMContentLoaded', function() {
  initTelegram();
  bindEvents();
  if (hydrateFromSwrCache()) {
    renderOverview();
  }
  loadActiveTabData(false);
  setInterval(pollOkxLiveTickers, 15000);
});
