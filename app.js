'use strict';

// Varsayılan GAS Web App URL'si (Deploy sonrası otomatik doldurulur; auth olmadan veri dönmez)
const DEFAULT_API_URL = 'https://script.google.com/macros/s/AKfycbzilJCdGceK1A8NHR6bpR6dT0rr80631VXMpQRKp9A-L_vmYqHqOOA-S3Aa2Yj4qpZO/exec';

const state = {
  apiUrl: localStorage.getItem('okx_fleet_api_url') || DEFAULT_API_URL,
  apiToken: localStorage.getItem('okx_fleet_api_token') || '',
  fleet: 'live',      // 'live' | 'paper' | 'compare'
  tab: 'overview',    // 'overview' | 'charts' | 'calendar' | 'health' | 'trades'
  range: '30d',       // '24h' | '7d' | '30d' | 'all'
  calMonth: new Date().toISOString().slice(0, 7),
  snapshot: null,
  history: null,
  calendar: null,
  health: null,
  trades: null,
  liveTickers: {},
  chartPerf: null,
  chartDD: null
};

const tg = window.Telegram && window.Telegram.WebApp ? window.Telegram.WebApp : null;

function haptic(type) {
  try {
    if (tg && tg.HapticFeedback) {
      tg.HapticFeedback.selectionChanged();
    }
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

// Canlı OKX V5 Ticker (15 saniyede bir doğrudan OKX Public API)
async function pollOkxLiveTickers() {
  if (!state.snapshot || !state.snapshot.bots) return;
  const pill = document.getElementById('okx-live-pill');
  try {
    const pairs = state.snapshot.bots.map(function(b) { return b.pair; });
    const results = await Promise.all(pairs.map(async function(p) {
      const r = await fetch('https://www.okx.com/api/v5/market/ticker?instId=' + encodeURIComponent(p));
      const j = await r.json();
      if (j && j.code === '0' && j.data && j.data[0]) {
        return [p, parseFloat(j.data[0].last)];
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
      if (state.tab === 'overview') renderOverview();
      if (state.tab === 'charts') renderCharts();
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

    if (b.posSide !== 'NAKIT' && b.entryPrice > 0 && px > 0) {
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
// SEKME 1: ÖZET (OVERVIEW)
// ============================================================================
function renderOverview() {
  const el = document.getElementById('view-overview');
  if (!state.snapshot) {
    el.innerHTML = '<div class="card muted-text">Veriler yükleniyor...</div>';
    return;
  }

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
        <div class="hero-value mono">${fs.equity.toFixed(2)} <span style="font-size:14px;color:var(--text-muted)">USDT</span></div>
        <div class="hero-sub">
          <span class="badge ${badgeSign(fs.returnPct)} mono">Getiri: ${fmtPct(fs.returnPct)}</span>
          <span class="badge ${badgeSign(fs.openPnL)} mono">Açık PnL: ${fmtUsd(fs.openPnL)}</span>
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
      const fillW = Math.max(4, Math.min(100, (b.stopDistPct / Math.max(1, b.stopPct || 4)) * 100));
      const barCol = b.stopDistPct < 1.0 ? 'var(--coral)' : (b.stopDistPct < 2.0 ? 'var(--amber)' : 'var(--emerald)');
      bottomBar = `
        <div class="bar-wrap">
          <div class="bar-head">
            <span>Stop-Loss Mesafe Radarı (Stop: <span class="mono">${b.stopPrice}</span>)</span>
            <span class="mono" style="color:${barCol}">${b.stopDistPct}% kaldı</span>
          </div>
          <div class="bar-track">
            <div class="bar-fill" style="width:${fillW}%;background:${barCol};"></div>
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
          <span class="mono" style="font-size:16px;font-weight:700;">$${b.livePrice}</span>
          ${stgBadge}
        </div>
        <div class="bot-grid">
          <div>
            <div class="metric-label">Canlı Bakiye</div>
            <div class="metric-val mono">${b.totalLiveEquity.toFixed(2)}$</div>
          </div>
          <div>
            <div class="metric-label">Bot vs Al-Tut</div>
            <div class="metric-val mono"><span class="${clsSign(b.botPct)}">${fmtPct(b.botPct)}</span> / <span class="${clsSign(b.holdPct)}">${fmtPct(b.holdPct)}</span></div>
          </div>
          <div>
            <div class="metric-label">Alfa / Açık PnL</div>
            <div class="metric-val mono"><span class="${clsSign(b.alphaPct)}">${fmtPct(b.alphaPct)}</span> · <span class="${clsSign(b.openPnLUsdt)}">${fmtUsd(b.openPnLUsdt)}</span></div>
          </div>
        </div>
        ${bottomBar}
      </div>`;
  });

  el.innerHTML = html;
}

// ============================================================================
// SEKME 2: CANLI GRAFİKLER (BOT vs AL-TUT & DRAWDOWN)
// ============================================================================
function renderCharts() {
  const el = document.getElementById('view-charts');
  if (!state.history || !state.history.seriesByBot) {
    el.innerHTML = '<div class="card muted-text">Grafik serisi yükleniyor...</div>';
    return;
  }

  const bots = getFilteredBots(state.snapshot ? state.snapshot.bots : []);
  if (bots.length === 0) return;

  el.innerHTML = `
    <div class="pill-row">
      ${['24h', '7d', '30d', 'all'].map(function(r) {
        const lbl = r === '24h' ? '24S' : (r === '7d' ? '7G' : (r === '30d' ? '30G' : 'Tümü'));
        return `<button class="pill-btn ${state.range === r ? 'active' : ''}" data-range="${r}">${lbl}</button>`;
      }).join('')}
    </div>
    <div class="card">
      <div class="hero-label">📈 CANLI BOT (%) vs AL-TUT (%)</div>
      <div class="chart-box"><canvas id="canvas-perf"></canvas></div>
    </div>
    <div class="card">
      <div class="hero-label">📉 CANLI DRAWDOWN (UNDERWATER %)</div>
      <div class="chart-box"><canvas id="canvas-dd"></canvas></div>
    </div>`;

  el.querySelectorAll('[data-range]').forEach(function(btn) {
    btn.addEventListener('click', async function() {
      haptic();
      state.range = btn.getAttribute('data-range');
      state.history = await callApi('history', { range: state.range });
      renderCharts();
    });
  });

  const colors = { SOL: '#38bdf8', OKB: '#10b981', BTC: '#a855f7', ETH_K1V: '#f59e0b' };
  const baseLabels = (state.history.seriesByBot[bots[0].id] || []).map(function(p) { return p.t; });
  const labels = baseLabels.concat(['Canlı']);

  const perfDatasets = [];
  const ddDatasets = [];

  bots.forEach(function(b) {
    const raw = state.history.seriesByBot[b.id] || [];
    const botArr = raw.map(function(p) { return p.botPct; }).concat([b.botPct]);
    const holdArr = raw.map(function(p) { return p.holdPct; }).concat([b.holdPct]);
    const ddArr = raw.map(function(p) { return p.ddPct; });
    const lastEq = b.totalLiveEquity;
    const peakEq = raw.reduce(function(mx, p) { return Math.max(mx, p.eq || 0); }, lastEq);
    const liveDd = peakEq > 0 ? Number((((lastEq - peakEq) / peakEq) * 100).toFixed(2)) : 0;
    ddArr.push(liveDd);

    perfDatasets.push({
      label: b.id + ' Bot %',
      data: botArr,
      borderColor: colors[b.id] || '#10b981',
      borderWidth: 2.2,
      pointRadius: 0,
      tension: 0.25
    });
    if (state.fleet !== 'compare') {
      perfDatasets.push({
        label: b.id + ' Al-Tut %',
        data: holdArr,
        borderColor: colors[b.id] || '#94a3b8',
        borderDash: [5, 4],
        borderWidth: 1.5,
        pointRadius: 0,
        tension: 0.25
      });
    }

    ddDatasets.push({
      label: b.id + ' DD %',
      data: ddArr,
      borderColor: colors[b.id] || '#ef4444',
      backgroundColor: 'rgba(239, 68, 68, 0.08)',
      fill: true,
      borderWidth: 1.8,
      pointRadius: 0,
      tension: 0.2
    });
  });

  if (state.chartPerf) state.chartPerf.destroy();
  if (state.chartDD) state.chartDD.destroy();

  const commonOpts = {
    responsive: true,
    maintainAspectRatio: false,
    interaction: { mode: 'index', intersect: false },
    plugins: {
      legend: { labels: { color: '#94a3b8', boxWidth: 10, font: { size: 11 } } }
    },
    scales: {
      x: { ticks: { color: '#64748b', maxTicksLimit: 6, font: { size: 10 } }, grid: { color: '#1e2530' } },
      y: { ticks: { color: '#94a3b8', font: { size: 10 }, callback: function(v) { return v + '%'; } }, grid: { color: '#1e2530' } }
    }
  };

  state.chartPerf = new Chart(document.getElementById('canvas-perf'), {
    type: 'line',
    data: { labels: labels, datasets: perfDatasets },
    options: commonOpts
  });

  state.chartDD = new Chart(document.getElementById('canvas-dd'), {
    type: 'line',
    data: { labels: labels, datasets: ddDatasets },
    options: commonOpts
  });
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

  const cal = state.calendar;
  const parts = cal.month.split('-');
  const yr = parseInt(parts[0], 10);
  const mo = parseInt(parts[1], 10);
  const firstDow = (new Date(yr, mo - 1, 1).getDay() + 6) % 7; // Pzt=0..Paz=6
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
    let noteDot = (cal.notes && cal.notes[dk]) ? '<span class="cal-note-dot"></span>' : '';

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
      <textarea id="day-note-input" class="input-field" rows="3" placeholder="Örn: FED gecesi stop / v4.2 ilk gün...">${escapeHtml(info.note || '')}</textarea>
      <button id="save-day-note-btn" class="btn-primary" style="width:100%;">Notu Kaydet</button>
    </div>
  `);

  document.getElementById('save-day-note-btn').addEventListener('click', async function() {
    const txt = document.getElementById('day-note-input').value;
    await callApi('saveNote', { dateKey: dateKey, fleet: fleet, note: txt });
    if (!cal.notes) cal.notes = {};
    cal.notes[dateKey] = txt;
    closeBottomSheet();
    renderCalendar();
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
      <a class="btn-primary" href="${escapeHtml(state.trades.raporPortalUrl || '#')}" target="_blank" rel="noopener">Portal ↗</a>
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
    state.apiUrl = document.getElementById('cfg-api-url').value.trim();
    state.apiToken = document.getElementById('cfg-api-token').value.trim();
    localStorage.setItem('okx_fleet_api_url', state.apiUrl);
    localStorage.setItem('okx_fleet_api_token', state.apiToken);
    closeBottomSheet();
    loadActiveTabData(true);
  });
}

async function loadActiveTabData(force) {
  try {
    if (!state.snapshot || force) {
      state.snapshot = await callApi('snapshot');
      if (state.tab === 'overview') renderOverview();
      pollOkxLiveTickers();
    }
    if (state.tab === 'charts' && (!state.history || force)) {
      state.history = await callApi('history', { range: state.range });
      renderCharts();
    }
    if (state.tab === 'calendar' && (!state.calendar || force)) {
      const fl = state.fleet === 'compare' ? 'all' : state.fleet;
      state.calendar = await callApi('calendar', { fleet: fl, month: state.calMonth });
      renderCalendar();
    }
    if (state.tab === 'health' && (!state.health || force)) {
      state.health = await callApi('health');
      renderHealth();
    }
    if (state.tab === 'trades' && (!state.trades || force)) {
      const fl = state.fleet === 'compare' ? 'all' : state.fleet;
      state.trades = await callApi('trades', { fleet: fl });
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
  loadActiveTabData(true);
  setInterval(pollOkxLiveTickers, 15000);
});
