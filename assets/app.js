/* 나라장터 발주계획 대시보드 — 빌드 도구 없는 순수 JS. 데이터: data/orders.js (window.ORDERS) */
(() => {
  'use strict';

  // ---------- 데이터 준비 ----------
  const RAW = window.ORDERS;
  if (!RAW) {
    document.getElementById('loading').innerHTML = '<p>데이터 파일(data/orders.js)을 불러오지 못했습니다.</p>';
    return;
  }
  const N = RAW.count;
  const DICT = RAW.dict;
  const col = {};
  for (const [k, v] of Object.entries(RAW.cols)) {
    col[k] = k === 'no' ? v : k === 'amount' ? Float64Array.from(v) : Int32Array.from(v);
  }

  // 시·도 = 소재 시군구의 첫 단어
  const sidoNames = [];
  const sidoIdx = new Map();
  const regionToSido = DICT.region.map((r) => {
    const s = (r || '').split(' ')[0] || '미상';
    if (!sidoIdx.has(s)) { sidoIdx.set(s, sidoNames.length); sidoNames.push(s); }
    return sidoIdx.get(s);
  });
  const sido = new Int32Array(N);
  for (let i = 0; i < N; i++) sido[i] = regionToSido[col.region[i]];

  const MONTHS = DICT.month.map((m, i) => [m, i]).filter(([m]) => m).sort((a, b) => a[0].localeCompare(b[0]));
  const monthPos = new Int32Array(DICT.month.length).fill(-1);
  MONTHS.forEach(([, di], p) => { monthPos[di] = p; });
  const monthLabel = (m) => `${+m.slice(4)}월`;
  const monthLong = (m) => `${m.slice(0, 4)}년 ${+m.slice(4)}월`;

  const COLORS = ['#6d4aff', '#e5609f', '#2fa9d6', '#e3a21a', '#3faf73'];
  const CONTRACTS = ['수의계약', '제한경쟁', '일반경쟁', '지명경쟁'];
  const contractColor = (name) => COLORS[CONTRACTS.indexOf(name)] || '#a7a3c2';
  const METHODS = ['자체조달', '중앙조달'];
  const di = (key, value) => DICT[key].indexOf(value);

  // ---------- 서식 ----------
  const nf = new Intl.NumberFormat('ko-KR');
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  function wonParts(n) {
    const a = Math.abs(n);
    if (a >= 1e12) return [(n / 1e12).toFixed(1), '조원'];
    if (a >= 1e8) return [n / 1e8 >= 100 ? nf.format(Math.round(n / 1e8)) : (n / 1e8).toFixed(1).replace(/\.0$/, ''), '억원'];
    if (a >= 1e4) return [nf.format(Math.round(n / 1e4)), '만원'];
    return [nf.format(Math.round(n)), '원'];
  }
  const won = (n) => wonParts(n).join('');
  const text = (key, i) => DICT[key][col[key][i]] || '';

  // ---------- 라우팅 ----------
  const views = { dashboard: '대시보드', search: '발주계획 조회', about: '데이터 안내' };
  function parseHash() {
    const h = location.hash.replace(/^#\/?/, '');
    const [path, qs] = h.split('?');
    const route = views[path] ? path : 'dashboard';
    return { route, params: new URLSearchParams(qs || '') };
  }
  function go(route, params) {
    const qs = params && [...params].length ? `?${params}` : '';
    location.hash = `#/${route}${qs}`;
  }
  let lastRoute = null;
  function render() {
    const { route, params } = parseHash();
    if (!drawer.hidden) { drawer.hidden = true; backdrop.hidden = true; }
    document.getElementById('loading').hidden = true;
    for (const r of Object.keys(views)) document.getElementById(`view-${r}`).hidden = r !== route;
    document.querySelectorAll('.nav a').forEach((a) => a.classList.toggle('active', a.dataset.route === route));
    document.getElementById('page-title').textContent = views[route];
    document.title = `${views[route]} · 나라장터 발주계획 대시보드`;
    if (route === 'dashboard') renderDashboard(params);
    if (route === 'search') renderSearch(params);
    if (route === 'about') renderAbout();
    if (route !== lastRoute) window.scrollTo(0, 0);
    lastRoute = route;
    hideTip();
  }

  // ---------- 공통 필터 (기간 · 조달방식) ----------
  function periodFrom(params) {
    const from = params.get('from') || MONTHS[0][0];
    const to = params.get('to') || MONTHS[MONTHS.length - 1][0];
    return { from, to, fromP: MONTHS.findIndex(([m]) => m === from), toP: MONTHS.findIndex(([m]) => m === to) };
  }
  function monthOptions(selected) {
    return MONTHS.map(([m]) => `<option value="${m}"${m === selected ? ' selected' : ''}>${monthLong(m)}</option>`).join('');
  }

  // ---------- 대시보드 ----------
  const dashEl = document.getElementById('view-dashboard');
  function renderDashboard(params) {
    const p = periodFrom(params);
    const method = params.get('method') || '';
    const mIdx = method ? di('method', method) : -1;

    // 한 번 순회로 모든 집계
    const nC = CONTRACTS.length;
    const byMonthContract = MONTHS.map(() => new Float64Array(nC + 1));
    const monthAmounts = MONTHS.map(() => []);
    const contractCnt = new Float64Array(nC + 1);
    const orgCnt = new Map(); const orgAmt = new Map();
    const sidoCnt = new Float64Array(sidoNames.length); const sidoAmt = new Float64Array(sidoNames.length);
    const itemCnt = new Map();
    const methodCnt = [0, 0];
    const bins = [1e7, 5e7, 1e8, 5e8, 1e9, 1e10, Infinity];
    const binCnt = new Float64Array(bins.length);
    const amounts = [];
    const top = [];
    let count = 0, sum = 0, outlierSum = 0, outlierN = 0;
    const contractPos = DICT.contract.map((c) => { const k = CONTRACTS.indexOf(c); return k < 0 ? nC : k; });
    const methodName = DICT.method;

    for (let i = 0; i < N; i++) {
      const mp = monthPos[col.month[i]];
      if (mp < p.fromP || mp > p.toP) continue;
      if (mIdx >= 0 && col.method[i] !== mIdx) continue;
      const a = col.amount[i];
      count++; sum += a;
      if (a >= 1e12) { outlierSum += a; outlierN++; }
      amounts.push(a);
      const cp = contractPos[col.contract[i]];
      byMonthContract[mp][cp]++; contractCnt[cp]++;
      monthAmounts[mp].push(a);
      const o = col.org[i];
      orgCnt.set(o, (orgCnt.get(o) || 0) + 1); orgAmt.set(o, (orgAmt.get(o) || 0) + a);
      sidoCnt[sido[i]]++; sidoAmt[sido[i]] += a;
      const it = col.item[i];
      if (it) itemCnt.set(it, (itemCnt.get(it) || 0) + 1);
      methodCnt[METHODS.indexOf(methodName[col.method[i]])]++;
      let b = 0; while (a >= bins[b]) b++; binCnt[b]++;
      if (top.length < 8 || a > top[top.length - 1][0]) {
        top.push([a, i]); top.sort((x, y) => y[0] - x[0]); if (top.length > 8) top.pop();
      }
    }
    const med = median(amounts);
    const sidoUsed = [...sidoCnt].filter((c) => c > 0).length;
    const monthsInRange = MONTHS.slice(p.fromP, p.toP + 1);

    document.getElementById('topbar-meta').textContent =
      `${monthLong(p.from)} ~ ${monthLong(p.to)} · ${method || '전체 조달방식'}`;

    const [sumV, sumU] = wonParts(sum);
    const [medV, medU] = wonParts(med);
    const sumNote = outlierN
      ? `1조원 이상 ${outlierN}건 제외 시 ${won(sum - outlierSum)}`
      : `건당 평균 ${won(count ? sum / count : 0)}`;

    dashEl.innerHTML = `
      <div class="toolbar">
        <div class="segmented" role="group" aria-label="조달방식">
          ${['', ...METHODS].map((m) => `<button type="button" data-method="${m}" aria-pressed="${m === method}">${m || '전체'}</button>`).join('')}
        </div>
        <label class="month-range">기간
          <select id="d-from" aria-label="시작 월">${monthOptions(p.from)}</select> ~
          <select id="d-to" aria-label="끝 월">${monthOptions(p.to)}</select>
        </label>
        <button type="button" class="reset-btn" id="d-reset">초기화</button>
      </div>

      <div class="kpis">
        ${kpi('발주계획 건수', nf.format(count), '건', `자체조달 ${nf.format(methodCnt[0])} · 중앙조달 ${nf.format(methodCnt[1])}`, COLORS[0])}
        ${kpi('구매예정금액 합계', sumV, sumU, sumNote, COLORS[1])}
        ${kpi('건당 예산 중앙값', medV, medU, `건당 평균 ${won(count ? sum / count : 0)}`, COLORS[2])}
        ${kpi('발주기관', nf.format(orgCnt.size), '곳', `${sidoUsed}개 시·도`, COLORS[3])}
      </div>

      <div class="grid-2">
        <article class="card">
          <div class="card-head"><div><h2 class="card-title">계약방법별 비중</h2><p class="card-sub">발주계획 건수 기준</p></div></div>
          ${donut(contractCnt, count)}
        </article>
        <article class="card">
          <div class="card-head">
            <div><h2 class="card-title">월별 발주계획</h2><p class="card-sub">발주시기별 건수 · 계약방법으로 누적</p></div>
            <ul class="legend">${CONTRACTS.map((c, k) => `<li><span class="sw" style="background:${COLORS[k]}"></span>${c}</li>`).join('')}</ul>
          </div>
          <div class="chart" id="chart-month">${stackedMonth(monthsInRange, byMonthContract.slice(p.fromP, p.toP + 1))}</div>
        </article>
      </div>

      <div class="grid-3">
        ${rankCard('발주기관 TOP 10', '발주계획 건수 기준 · 누르면 조회로 이동', topN(orgCnt, 10).map(([o, c]) => ({ name: DICT.org[o] || '(미기재)', value: c, sub: `예산 ${won(orgAmt.get(o))}`, param: ['org', DICT.org[o]] })), COLORS[0])}
        ${rankCard('시·도별 발주', '발주계획 건수 기준', topN(new Map([...sidoCnt].map((c, k) => [k, c])), 10).filter(([, c]) => c > 0).map(([k, c]) => ({ name: sidoNames[k], value: c, sub: `예산 ${won(sidoAmt[k])}`, param: ['sido', sidoNames[k]] })), COLORS[1])}
        ${rankCard('많이 발주되는 품명', '품명이 기재된 물품 발주 기준', topN(itemCnt, 10).map(([it, c]) => ({ name: DICT.item[it], value: c, param: ['item', DICT.item[it]] })), COLORS[2])}
      </div>

      <div class="grid-eq">
        <article class="card">
          <div class="card-head"><div><h2 class="card-title">월별 건당 예산 중앙값</h2><p class="card-sub">이상치 영향을 줄이려고 합계 대신 중앙값 사용</p></div></div>
          <div class="chart" id="chart-median">${columns(monthsInRange.map(([m], k) => ({ label: monthLabel(m), value: median(monthAmounts[p.fromP + k]), tip: `<b>${monthLong(m)}</b><br>건당 예산 중앙값 ${won(median(monthAmounts[p.fromP + k]))}<br>${nf.format(monthAmounts[p.fromP + k].length)}건` })), COLORS[0], (v) => wonParts(v).join(''))}</div>
        </article>
        <article class="card">
          <div class="card-head"><div><h2 class="card-title">예산 규모 분포</h2><p class="card-sub">구매예정금액 구간별 건수 · 막대를 누르면 조회로 이동</p></div></div>
          <div class="chart" id="chart-bins">${columns(['~1천만', '1천만~5천만', '5천만~1억', '1억~5억', '5억~10억', '10억~100억', '100억~'].map((l, k) => ({ label: l, value: binCnt[k], tip: `<b>${l}원</b><br>${nf.format(binCnt[k])}건 (${pct(binCnt[k], count)})`, param: String(k) })), COLORS[1], (v) => nf.format(v), true)}</div>
        </article>
      </div>

      <article class="card">
        <div class="card-head">
          <div><h2 class="card-title">구매예정금액 상위 발주계획</h2><p class="card-sub">카드를 누르면 상세 정보를 볼 수 있습니다</p></div>
          <button class="link-btn" type="button" id="d-more">전체 조회 →</button>
        </div>
        <div class="big-list">${top.map(([a, i]) => bigCard(a, i)).join('')}</div>
      </article>`;

    // 이벤트
    const nav = (patch) => {
      const q = new URLSearchParams(params);
      for (const [k, v] of Object.entries(patch)) v ? q.set(k, v) : q.delete(k);
      go('dashboard', q);
    };
    dashEl.querySelectorAll('[data-method]').forEach((b) => b.addEventListener('click', () => nav({ method: b.dataset.method })));
    dashEl.querySelector('#d-from').addEventListener('change', (e) => {
      const to = e.target.value > p.to ? e.target.value : p.to;
      nav({ from: e.target.value, to });
    });
    dashEl.querySelector('#d-to').addEventListener('change', (e) => {
      const from = e.target.value < p.from ? e.target.value : p.from;
      nav({ from, to: e.target.value });
    });
    dashEl.querySelector('#d-reset').addEventListener('click', () => go('dashboard'));
    const toSearch = (extra) => {
      const q = new URLSearchParams();
      if (params.get('from')) q.set('from', p.from);
      if (params.get('to')) q.set('to', p.to);
      if (method) q.set('method', method);
      for (const [k, v] of Object.entries(extra)) q.set(k, v);
      go('search', q);
    };
    dashEl.querySelectorAll('[data-param]').forEach((b) => b.addEventListener('click', () => toSearch({ [b.dataset.param]: b.dataset.value })));
    dashEl.querySelectorAll('#chart-bins [data-col]').forEach((r) => r.addEventListener('click', () => toSearch({ amt: r.dataset.col })));
    dashEl.querySelectorAll('[data-row]').forEach((b) => b.addEventListener('click', () => openDrawer(+b.dataset.row)));
    dashEl.querySelector('#d-more').addEventListener('click', () => toSearch({}));
    bindChartHover(dashEl);
  }

  function kpi(label, value, unit, note, color) {
    return `<article class="card kpi">
      <div class="kpi-label"><span class="kpi-dot" style="background:${color}"></span>${label}</div>
      <div class="kpi-value">${value}<small>${unit}</small></div>
      <div class="kpi-note">${esc(note)}</div>
    </article>`;
  }
  const pct = (a, b) => (b ? `${((a / b) * 100).toFixed(1)}%` : '0%');
  function median(arr) {
    if (!arr.length) return 0;
    const s = Float64Array.from(arr).sort();
    const m = s.length >> 1;
    return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
  }
  function topN(map, n) { return [...map.entries()].sort((a, b) => b[1] - a[1]).slice(0, n); }

  // ---------- 차트: 도넛 ----------
  function donut(cnt, total) {
    const R = 100, r = 66, cx = 120, cy = 120;
    let a0 = -Math.PI / 2;
    const items = CONTRACTS.map((c, k) => ({ name: c, value: cnt[k], color: COLORS[k] }));
    if (cnt[CONTRACTS.length]) items.push({ name: '기타·미기재', value: cnt[CONTRACTS.length], color: '#a7a3c2' });
    const arcs = items.filter((d) => d.value > 0).map((d) => {
      const a1 = a0 + (d.value / total) * Math.PI * 2;
      const path = arcPath(cx, cy, R, r, a0, Math.min(a1, a0 + Math.PI * 2 - 1e-4));
      a0 = a1;
      const tip = `<b>${d.name}</b><br>${nf.format(d.value)}건 · ${pct(d.value, total)}`;
      return `<g class="mark" data-tip="${esc(tip)}"><path d="${path}" fill="${d.color}" stroke="#fff" stroke-width="2"/><path d="${path}" fill="url(#halftone)"/></g>`;
    }).join('');
    return `<div class="donut-wrap chart">
      <svg viewBox="0 0 240 240" role="img" aria-label="계약방법별 비중 도넛 차트">
        ${total ? arcs : `<circle cx="${cx}" cy="${cy}" r="${(R + r) / 2}" fill="none" stroke="#eee" stroke-width="${R - r}"/>`}
        <text x="${cx}" y="${cy + 4}" text-anchor="middle" class="donut-center-value">${nf.format(total)}</text>
        <text x="${cx}" y="${cy + 26}" text-anchor="middle" class="donut-center-label">건</text>
      </svg>
      <table class="legend-table"><tbody>
        ${items.map((d) => `<tr><td><span class="legend"><span class="sw" style="background:${d.color};display:inline-block;margin-right:7px;vertical-align:-1px"></span>${d.name}</span></td><td>${nf.format(d.value)}건</td><td>${pct(d.value, total)}</td></tr>`).join('')}
      </tbody></table>
    </div>`;
  }
  function arcPath(cx, cy, R, r, a0, a1) {
    const large = a1 - a0 > Math.PI ? 1 : 0;
    const p = (rad, a) => `${(cx + rad * Math.cos(a)).toFixed(2)},${(cy + rad * Math.sin(a)).toFixed(2)}`;
    return `M${p(R, a0)}A${R},${R} 0 ${large} 1 ${p(R, a1)}L${p(r, a1)}A${r},${r} 0 ${large} 0 ${p(r, a0)}Z`;
  }

  // ---------- 차트: 축 ----------
  function niceScale(max, ticks = 4) {
    if (max <= 0) return { step: 1, max: ticks };
    const raw = max / ticks;
    const p10 = 10 ** Math.floor(Math.log10(raw));
    const m = raw / p10;
    const step = (m <= 1 ? 1 : m <= 2 ? 2 : m <= 2.5 ? 2.5 : m <= 5 ? 5 : 10) * p10;
    return { step, max: step * Math.ceil(max / step) };
  }
  function yAxis(W, H, pad, scale, fmt) {
    let s = '';
    for (let v = 0; v <= scale.max + 1e-9; v += scale.step) {
      const y = H - pad.b - (v / scale.max) * (H - pad.t - pad.b);
      s += `<line class="grid-line" x1="${pad.l}" x2="${W - pad.r}" y1="${y}" y2="${y}"/>`;
      s += `<text class="axis-text" x="${pad.l - 8}" y="${y + 4}" text-anchor="end">${fmt(v)}</text>`;
    }
    return s;
  }
  const topRounded = (x, y, w, h, r) => {
    r = Math.min(r, w / 2, h);
    return `M${x},${y + h}V${y + r}Q${x},${y} ${x + r},${y}H${x + w - r}Q${x + w},${y} ${x + w},${y + r}V${y + h}Z`;
  };

  // ---------- 차트: 월별 누적 막대 ----------
  function stackedMonth(months, rows) {
    const W = 640, H = 300, pad = { t: 12, r: 8, b: 30, l: 52 };
    const totals = rows.map((r) => r.reduce((a, b) => a + b, 0));
    const scale = niceScale(Math.max(1, ...totals));
    const iw = W - pad.l - pad.r, ih = H - pad.t - pad.b;
    const band = iw / Math.max(1, months.length);
    const bw = Math.min(46, band * 0.62);
    let s = yAxis(W, H, pad, scale, (v) => nf.format(v));
    months.forEach(([m], k) => {
      const x = pad.l + band * k + (band - bw) / 2;
      let y = H - pad.b;
      let segs = '';
      const lines = [];
      rows[k].forEach((v, c) => {
        if (!v) return;
        const h = (v / scale.max) * ih;
        y -= h;
        const color = COLORS[c] || '#a7a3c2';
        segs += `<rect x="${x}" y="${y}" width="${bw}" height="${h}" rx="${Math.min(6, h / 2)}" fill="${color}" stroke="#fff" stroke-width="2"/>`;
        segs += `<rect x="${x}" y="${y}" width="${bw}" height="${h}" rx="${Math.min(6, h / 2)}" fill="url(#halftone)"/>`;
        lines.push(`<div class="tt-row"><span><span class="tt-sw" style="background:${color}"></span>${CONTRACTS[c] || '기타'}</span><b>${nf.format(v)}</b></div>`);
      });
      const tip = `<b>${monthLong(m)} · ${nf.format(totals[k])}건</b>${lines.reverse().join('')}`;
      s += `<g class="mark" data-tip="${esc(tip)}">${segs}<rect class="bar-hit" x="${pad.l + band * k}" y="${pad.t}" width="${band}" height="${ih}"/></g>`;
      s += `<text class="axis-text" x="${x + bw / 2}" y="${H - 8}" text-anchor="middle">${monthLabel(m)}</text>`;
    });
    return `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="월별 발주계획 건수 누적 막대 차트">${s}</svg>`;
  }

  // ---------- 차트: 단일 계열 세로 막대 ----------
  function columns(data, color, fmt, clickable) {
    const W = 640, H = 260, pad = { t: 22, r: 8, b: 30, l: 64 };
    const scale = niceScale(Math.max(1, ...data.map((d) => d.value)));
    const iw = W - pad.l - pad.r, ih = H - pad.t - pad.b;
    const band = iw / Math.max(1, data.length);
    const bw = Math.min(44, band * 0.6);
    const maxV = Math.max(...data.map((d) => d.value));
    let s = yAxis(W, H, pad, scale, fmt);
    data.forEach((d, k) => {
      const x = pad.l + band * k + (band - bw) / 2;
      const h = (d.value / scale.max) * ih;
      const y = H - pad.b - h;
      const path = topRounded(x, y, bw, h, 6);
      const label = d.value === maxV ? `<text class="axis-text" x="${x + bw / 2}" y="${y - 6}" text-anchor="middle" style="fill:var(--ink);font-weight:600">${fmt(d.value)}</text>` : '';
      s += `<g class="mark"${clickable ? ` data-col="${d.param}" style="cursor:pointer"` : ''} data-tip="${esc(d.tip)}">
        ${h > 0 ? `<path d="${path}" fill="${color}"/><path d="${path}" fill="url(#halftone)"/>` : ''}
        <rect class="bar-hit" x="${pad.l + band * k}" y="${pad.t}" width="${band}" height="${ih}"/></g>${label}`;
      s += `<text class="axis-text" x="${x + bw / 2}" y="${H - 8}" text-anchor="middle">${d.label}</text>`;
    });
    return `<svg viewBox="0 0 ${W} ${H}" role="img">${s}</svg>`;
  }

  // ---------- 순위 카드 ----------
  function rankCard(title, sub, items, color) {
    const max = Math.max(1, ...items.map((d) => d.value));
    return `<article class="card">
      <div class="card-head"><div><h2 class="card-title">${title}</h2><p class="card-sub">${sub}</p></div></div>
      <ol class="rank">${items.map((d, k) => `<li><button type="button" data-param="${d.param[0]}" data-value="${esc(d.param[1])}" title="${esc(d.name)} 발주계획 조회">
        <span class="no">${k + 1}</span><span class="nm">${esc(d.name)}</span><span class="val">${nf.format(d.value)}건</span>
        <span class="track"><span class="fill" style="width:${((d.value / max) * 100).toFixed(1)}%;background:${color}"></span></span>
        ${d.sub ? `<span class="sub">${esc(d.sub)}</span>` : ''}
      </button></li>`).join('') || '<li class="empty">데이터 없음</li>'}</ol>
    </article>`;
  }

  function avatarColor(s) { let h = 0; for (const ch of s) h = (h * 31 + ch.charCodeAt(0)) >>> 0; return COLORS[h % COLORS.length]; }
  function bigCard(a, i) {
    const org = text('org', i) || '(미기재)';
    const m = text('method', i);
    return `<button type="button" class="big-item" data-row="${i}">
      <span class="big-top">
        <span class="avatar" style="background:${avatarColor(org)}">${esc(org.replace(/^(국방부|한국)\s?/, '').slice(0, 1))}</span>
        <span style="min-width:0;display:flex;flex-direction:column;gap:4px">
          <span class="badge ${m === '중앙조달' ? 'pink' : ''}">${esc(m)}</span>
          <span class="big-org">${esc(org)}</span>
        </span>
      </span>
      <span class="big-amount">${won(a)}</span>
      ${a >= 1e12 ? '<span class="badge gray">금액 확인 필요 (원자료 이상치)</span>' : ''}
      <span class="big-name">${esc(text('name', i))}</span>
    </button>`;
  }

  // ---------- 툴팁 ----------
  const tipEl = document.getElementById('tooltip');
  function showTip(html, x, y) {
    tipEl.innerHTML = html; tipEl.hidden = false;
    const r = tipEl.getBoundingClientRect();
    let left = x + 16, top = y + 16;
    if (left + r.width > innerWidth - 8) left = x - r.width - 16;
    if (top + r.height > innerHeight - 8) top = y - r.height - 16;
    tipEl.style.left = `${Math.max(8, left)}px`; tipEl.style.top = `${Math.max(8, top)}px`;
  }
  function hideTip() { tipEl.hidden = true; }
  function bindChartHover(root) {
    root.querySelectorAll('.chart').forEach((chart) => {
      chart.querySelectorAll('.mark[data-tip]').forEach((m) => {
        m.addEventListener('pointermove', (e) => {
          chart.classList.add('hovering');
          chart.querySelectorAll('.mark.on').forEach((x) => x !== m && x.classList.remove('on'));
          m.classList.add('on');
          showTip(m.dataset.tip, e.clientX, e.clientY);
        });
        m.addEventListener('pointerleave', () => { chart.classList.remove('hovering'); m.classList.remove('on'); hideTip(); });
      });
    });
  }

  // ---------- 조회 ----------
  const searchEl = document.getElementById('view-search');
  const AMT_BINS = [[0, 1e7, '~1천만'], [1e7, 5e7, '1천만~5천만'], [5e7, 1e8, '5천만~1억'], [1e8, 5e8, '1억~5억'], [5e8, 1e9, '5억~10억'], [1e9, 1e10, '10억~100억'], [1e10, Infinity, '100억~']];
  const PAGE = 20;
  const lowerCache = {};
  const lower = (key) => (lowerCache[key] ||= DICT[key].map((s) => s.toLowerCase()));
  let nameRank = null;
  function getNameRank() {
    if (nameRank) return nameRank;
    const coll = new Intl.Collator('ko');
    const order = DICT.name.map((_, k) => k).sort((a, b) => coll.compare(DICT.name[a], DICT.name[b]));
    nameRank = new Int32Array(DICT.name.length);
    order.forEach((k, r) => { nameRank[k] = r; });
    return nameRank;
  }
  const SEARCH_KEYS = ['name', 'org', 'item', 'subitem', 'spec', 'usage', 'dept', 'region'];

  function filterRows(params) {
    const p = periodFrom(params);
    const eqIdx = (key, val) => (val ? di(key, val) : -1);
    const method = eqIdx('method', params.get('method'));
    const contract = eqIdx('contract', params.get('contract'));
    const intl = eqIdx('intl', params.get('intl'));
    const org = eqIdx('org', params.get('org'));
    const item = eqIdx('item', params.get('item'));
    const sidoSel = params.get('sido') ? sidoIdx.get(params.get('sido')) ?? -2 : -1;
    const amt = params.get('amt') !== null && AMT_BINS[+params.get('amt')] ? AMT_BINS[+params.get('amt')] : null;
    const missing = [params.get('method') && method < 0, params.get('contract') && contract < 0, params.get('org') && org < 0, params.get('item') && item < 0].some(Boolean);
    if (missing || sidoSel === -2) return [];

    const tokens = (params.get('q') || '').toLowerCase().split(/\s+/).filter(Boolean);
    const tokenFlags = tokens.map((t) => {
      const flags = {};
      for (const k of SEARCH_KEYS) {
        const L = lower(k);
        const f = new Uint8Array(L.length);
        for (let j = 0; j < L.length; j++) if (L[j].includes(t)) f[j] = 1;
        flags[k] = f;
      }
      return { t, flags };
    });

    const out = [];
    for (let i = 0; i < N; i++) {
      const mp = monthPos[col.month[i]];
      if (mp < p.fromP || mp > p.toP) continue;
      if (method >= 0 && col.method[i] !== method) continue;
      if (contract >= 0 && col.contract[i] !== contract) continue;
      if (intl >= 0 && col.intl[i] !== intl) continue;
      if (org >= 0 && col.org[i] !== org) continue;
      if (item >= 0 && col.item[i] !== item) continue;
      if (sidoSel >= 0 && sido[i] !== sidoSel) continue;
      if (amt && (col.amount[i] < amt[0] || col.amount[i] >= amt[1])) continue;
      let ok = true;
      for (const { t, flags } of tokenFlags) {
        let hit = col.no[i].toLowerCase().includes(t);
        for (let s = 0; !hit && s < SEARCH_KEYS.length; s++) hit = flags[SEARCH_KEYS[s]][col[SEARCH_KEYS[s]][i]] === 1;
        if (!hit) { ok = false; break; }
      }
      if (ok) out.push(i);
    }
    const sort = params.get('sort') || 'amount';
    const dir = params.get('dir') === 'asc' ? 1 : -1;
    const keyFn = {
      amount: (i) => col.amount[i],
      month: (i) => monthPos[col.month[i]],
      name: (() => { const r = getNameRank(); return (i) => r[col.name[i]]; })(),
      org: (i) => col.org[i],
    }[sort] || ((i) => col.amount[i]);
    if (sort === 'org') {
      const coll = new Intl.Collator('ko');
      const cache = new Map();
      out.sort((a, b) => {
        const oa = col.org[a], ob = col.org[b];
        if (oa === ob) return 0;
        const k = oa < ob ? `${oa}|${ob}` : `${ob}|${oa}`;
        if (!cache.has(k)) cache.set(k, coll.compare(DICT.org[Math.min(oa, ob)], DICT.org[Math.max(oa, ob)]));
        const c = cache.get(k);
        return dir * (oa < ob ? c : -c);
      });
    } else {
      out.sort((a, b) => dir * (keyFn(a) - keyFn(b)) || (col.amount[b] - col.amount[a]));
    }
    return out;
  }

  function selectOptions(values, selected, allLabel) {
    return `<option value="">${allLabel}</option>` + values.map((v) => `<option value="${esc(v)}"${v === selected ? ' selected' : ''}>${esc(v)}</option>`).join('');
  }

  let lastResults = [];
  function renderSearch(params) {
    const p = periodFrom(params);
    const rows = filterRows(params);
    lastResults = rows;
    const page = Math.max(1, Math.min(+params.get('page') || 1, Math.ceil(rows.length / PAGE) || 1));
    let sum = 0; for (const i of rows) sum += col.amount[i];
    const sort = params.get('sort') || 'amount';
    const dir = params.get('dir') === 'asc' ? 'asc' : 'desc';
    const amtSel = params.get('amt');
    const sidoSorted = [...sidoNames].sort((a, b) => a.localeCompare(b, 'ko'));
    document.getElementById('topbar-meta').textContent = `${nf.format(rows.length)}건 조회됨`;

    const chipsActive = [];
    if (params.get('org')) chipsActive.push(['org', `기관: ${params.get('org')}`]);
    if (params.get('item')) chipsActive.push(['item', `품명: ${params.get('item')}`]);

    const sortBtn = (key, label) => `<button type="button" data-sort="${key}" aria-sort="${sort === key ? (dir === 'asc' ? 'ascending' : 'descending') : 'none'}">${label}</button>`;

    searchEl.innerHTML = `
      <article class="card search-card">
        <form class="search-box" id="s-form" role="search">
          <svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="11" cy="11" r="6"/><path d="m20 20-4.2-4.2"/></svg>
          <input id="s-q" type="search" placeholder="사업명, 발주기관, 품명, 규격, 발주계획번호 검색 (띄어쓰기로 여러 단어)" value="${esc(params.get('q') || '')}" aria-label="검색어">
          <button class="btn-primary" type="submit">검색</button>
        </form>
        <div class="filters">
          <label class="field">시작 월<select data-f="from">${monthOptions(p.from)}</select></label>
          <label class="field">끝 월<select data-f="to">${monthOptions(p.to)}</select></label>
          <label class="field">조달방식<select data-f="method">${selectOptions(METHODS, params.get('method') || '', '전체')}</select></label>
          <label class="field">계약방법<select data-f="contract">${selectOptions(CONTRACTS, params.get('contract') || '', '전체')}</select></label>
          <label class="field">시·도<select data-f="sido">${selectOptions(sidoSorted, params.get('sido') || '', '전체 지역')}</select></label>
          <label class="field">국제입찰 대상<select data-f="intl">${selectOptions(['Y', 'N'], params.get('intl') || '', '전체')}</select></label>
        </div>
        <div class="chips" role="group" aria-label="예산 구간">
          <span class="muted" style="font-size:13px;margin-right:2px">예산</span>
          <button type="button" class="chip" data-amt="" aria-pressed="${amtSel === null}">전체</button>
          ${AMT_BINS.map(([, , l], k) => `<button type="button" class="chip" data-amt="${k}" aria-pressed="${amtSel === String(k)}">${l}</button>`).join('')}
        </div>
        ${chipsActive.length ? `<div class="active-filters">${chipsActive.map(([k, l]) => `<span class="badge">${esc(l)}<button type="button" data-clear="${k}" aria-label="${esc(l)} 필터 해제">×</button></span>`).join('')}</div>` : ''}
      </article>

      <article class="card">
        <div class="result-head">
          <div class="result-count"><b>${nf.format(rows.length)}</b>건 · 예산 합계 ${won(sum)}</div>
          <div class="toolbar">
            <button type="button" class="btn-ghost" id="s-reset">필터 초기화</button>
            <button type="button" class="btn-ghost" id="s-csv" ${rows.length ? '' : 'disabled'}>⬇ 결과 CSV 다운로드</button>
          </div>
        </div>
        <div class="table-wrap">
          <table class="results">
            <thead><tr>
              <th>${sortBtn('month', '발주시기')}</th><th>${sortBtn('name', '사업명')}</th><th>${sortBtn('org', '발주기관')}</th>
              <th>지역</th><th>계약방법</th><th>품명</th><th class="num">${sortBtn('amount', '구매예정금액')}</th>
            </tr></thead>
            <tbody>${rows.slice((page - 1) * PAGE, page * PAGE).map(rowHtml).join('') || `<tr><td colspan="7" class="empty">조건에 맞는 발주계획이 없습니다.</td></tr>`}</tbody>
          </table>
        </div>
        ${pager(page, Math.ceil(rows.length / PAGE))}
      </article>`;

    const nav = (patch, keepPage) => {
      const q = new URLSearchParams(params);
      for (const [k, v] of Object.entries(patch)) (v === '' || v === null || v === undefined) ? q.delete(k) : q.set(k, v);
      if (!keepPage) q.delete('page');
      go('search', q);
    };
    searchEl.querySelector('#s-form').addEventListener('submit', (e) => { e.preventDefault(); nav({ q: searchEl.querySelector('#s-q').value.trim() }); });
    searchEl.querySelectorAll('[data-f]').forEach((s) => s.addEventListener('change', () => {
      const f = s.dataset.f, v = s.value;
      if (f === 'from') nav({ from: v, to: v > p.to ? v : p.to });
      else if (f === 'to') nav({ to: v, from: v < p.from ? v : p.from });
      else nav({ [f]: v });
    }));
    searchEl.querySelectorAll('[data-amt]').forEach((b) => b.addEventListener('click', () => nav({ amt: b.dataset.amt })));
    searchEl.querySelectorAll('[data-clear]').forEach((b) => b.addEventListener('click', () => nav({ [b.dataset.clear]: '' })));
    searchEl.querySelectorAll('[data-sort]').forEach((b) => b.addEventListener('click', () => {
      const key = b.dataset.sort;
      const nextDir = sort === key ? (dir === 'asc' ? 'desc' : 'asc') : (key === 'amount' || key === 'month' ? 'desc' : 'asc');
      nav({ sort: key, dir: nextDir });
    }));
    searchEl.querySelectorAll('[data-page]').forEach((b) => b.addEventListener('click', () => nav({ page: b.dataset.page }, true)));
    searchEl.querySelectorAll('tbody tr[data-row]').forEach((tr) => {
      tr.addEventListener('click', () => openDrawer(+tr.dataset.row));
      tr.addEventListener('keydown', (e) => { if (e.key === 'Enter') openDrawer(+tr.dataset.row); });
    });
    searchEl.querySelector('#s-reset').addEventListener('click', () => go('search'));
    searchEl.querySelector('#s-csv').addEventListener('click', () => downloadCsv(lastResults));
  }

  function rowHtml(i) {
    const m = DICT.month[col.month[i]];
    return `<tr data-row="${i}" tabindex="0">
      <td class="c-month">${m ? monthLabel(m) : ''}</td>
      <td class="c-name"><div class="t-name">${esc(text('name', i))}</div><div class="t-no">${esc(col.no[i])}</div></td>
      <td class="c-org t-org">${esc(text('org', i))}</td>
      <td class="c-region">${esc(sidoNames[sido[i]])}</td>
      <td class="c-contract">${esc(text('contract', i))}</td>
      <td class="c-item">${esc(text('item', i) || text('subitem', i) || '-')}</td>
      <td class="num">${won(col.amount[i])}</td>
    </tr>`;
  }

  function pager(page, pages) {
    if (pages <= 1) return '';
    const nums = new Set([1, pages, page - 2, page - 1, page, page + 1, page + 2].filter((n) => n >= 1 && n <= pages));
    const list = [...nums].sort((a, b) => a - b);
    let html = `<nav class="pager" aria-label="페이지"><button type="button" data-page="${page - 1}" ${page === 1 ? 'disabled' : ''} aria-label="이전">‹</button>`;
    list.forEach((n, k) => {
      if (k && n - list[k - 1] > 1) html += '<span class="gap">…</span>';
      html += `<button type="button" data-page="${n}" ${n === page ? 'aria-current="page"' : ''}>${n}</button>`;
    });
    return `${html}<button type="button" data-page="${page + 1}" ${page === pages ? 'disabled' : ''} aria-label="다음">›</button></nav>`;
  }

  // ---------- 상세 드로어 ----------
  const drawer = document.getElementById('drawer');
  const backdrop = document.getElementById('drawer-backdrop');
  const FIELDS = [
    ['발주계획번호', (i) => col.no[i]], ['발주시기', (i) => { const m = text('month', i); return m ? monthLong(m) : ''; }],
    ['조달방식', (i) => text('method', i)], ['계약방법', (i) => text('contract', i)],
    ['발주기관', (i) => text('org', i)], ['담당부서', (i) => text('dept', i)], ['소재지', (i) => text('region', i)],
    ['품명', (i) => text('item', i)], ['세부품명', (i) => text('subitem', i)], ['용도', (i) => text('usage', i)],
    ['주요규격', (i) => text('spec', i)], ['수량', (i) => [text('qty', i), text('unit', i)].filter(Boolean).join(' ')],
    ['국제입찰 대상', (i) => text('intl', i)], ['협정구분', (i) => text('agree', i)], ['신규/장기', (i) => text('term', i)],
  ];
  let lastFocus = null;
  function openDrawer(i) {
    lastFocus = document.activeElement;
    const a = col.amount[i];
    drawer.innerHTML = `
      <button type="button" class="close" aria-label="닫기">×</button>
      <span class="badge ${text('method', i) === '중앙조달' ? 'pink' : ''}">${esc(text('method', i))}</span>
      <h2>${esc(text('name', i))}</h2>
      <div class="muted" style="font-size:14px">${esc(text('org', i))}</div>
      <div class="amount-hero"><span class="muted" style="font-size:13px">구매예정금액(예산액)</span><b>${won(a)}</b><span class="muted" style="font-size:13px">${nf.format(a)}원</span>
        ${a >= 1e12 ? '<div class="note">원자료 금액이 비정상적으로 큽니다. 단위 입력 오류일 수 있어 확인이 필요합니다.</div>' : ''}</div>
      <dl>${FIELDS.map(([k, f]) => `<dt>${k}</dt><dd>${esc(f(i) || '-')}</dd>`).join('')}</dl>
      <div class="drawer-actions">
        <button type="button" class="btn-ghost" data-act="org">이 기관의 발주계획 보기</button>
        <button type="button" class="btn-ghost" data-act="copy">발주계획번호 복사</button>
      </div>`;
    drawer.hidden = false; backdrop.hidden = false;
    drawer.querySelector('.close').focus();
    drawer.querySelector('.close').addEventListener('click', closeDrawer);
    drawer.querySelector('[data-act="org"]').addEventListener('click', () => {
      closeDrawer();
      const q = new URLSearchParams(); q.set('org', text('org', i)); go('search', q);
    });
    drawer.querySelector('[data-act="copy"]').addEventListener('click', async (e) => {
      try { await navigator.clipboard.writeText(col.no[i]); e.target.textContent = '복사했습니다 ✓'; } catch { e.target.textContent = col.no[i]; }
    });
  }
  function closeDrawer() {
    drawer.hidden = true; backdrop.hidden = true;
    if (lastFocus && document.contains(lastFocus)) lastFocus.focus();
  }
  backdrop.addEventListener('click', closeDrawer);
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !drawer.hidden) closeDrawer(); });

  // ---------- CSV 내보내기 ----------
  function downloadCsv(rows) {
    const head = ['발주계획번호', '발주시기', '조달방식', '사업명', '발주기관', '담당부서', '소재지', '계약방법', '국제입찰대상여부', '협정구분', '신규장기구분', '품명', '세부품명', '용도', '주요규격', '수량', '단위', '구매예정금액'];
    const q = (v) => { const s = String(v ?? ''); return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
    const lines = [head.join(',')];
    for (const i of rows) {
      lines.push([col.no[i], text('month', i), text('method', i), text('name', i), text('org', i), text('dept', i), text('region', i), text('contract', i), text('intl', i), text('agree', i), text('term', i), text('item', i), text('subitem', i), text('usage', i), text('spec', i), text('qty', i), text('unit', i), col.amount[i]].map(q).join(','));
    }
    const blob = new Blob(['﻿' + lines.join('\r\n')], { type: 'text/csv;charset=utf-8' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `발주계획_조회결과_${rows.length}건.csv`;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  }

  // ---------- 데이터 안내 ----------
  function renderAbout() {
    document.getElementById('topbar-meta').textContent = RAW.source;
    const months = `${monthLong(MONTHS[0][0])} ~ ${monthLong(MONTHS[MONTHS.length - 1][0])}`;
    document.getElementById('view-about').innerHTML = `
      <article class="card prose">
        <h3>데이터 출처</h3>
        <p>조달청 <b>조달데이터허브</b>(data.g2b.go.kr)의 보고서 「나라장터 발주계획 내역」(보고서 ID <code>UI-ADOCAA-003R</code>)에서 내려받은
        엑셀 파일 <code>${esc(RAW.source)}</code>을 그대로 변환했습니다. 발주시기 ${months}, 총 ${nf.format(N)}건입니다.</p>
        <h3>이 웹앱의 동작 방식</h3>
        <p>별도 서버 없이 브라우저 안에서 모든 집계·검색이 이루어집니다. 처음 접속할 때 데이터 파일(약 5.6MB, 압축 전송)을 한 번 받고,
        이후 필터·검색은 내 기기에서 즉시 계산됩니다. 화면의 주소(URL)에 필터 조건이 저장되므로 링크를 공유하면 같은 조회 결과를 볼 수 있습니다.</p>
        <h3>주요 항목</h3>
        <table><tbody>
          <tr><th>조달방식</th><td>자체조달(기관이 직접 발주) / 중앙조달(조달청에 요청)</td></tr>
          <tr><th>계약방법</th><td>수의계약 · 제한경쟁 · 일반경쟁 · 지명경쟁</td></tr>
          <tr><th>발주시기</th><td>발주 예정 연월</td></tr>
          <tr><th>발주기관 · 소재지</th><td>소재지 첫 단어를 시·도로 묶어 지역 집계에 사용</td></tr>
          <tr><th>품명 · 세부품명</th><td>물품 발주에만 기재되는 경우가 많아, 용역·공사는 비어 있을 수 있음</td></tr>
          <tr><th>구매예정금액(예산액)</th><td>원 단위 원자료 값</td></tr>
        </tbody></table>
        <h3>해석할 때 주의할 점</h3>
        <ul>
          <li>구매예정금액이 1조원 이상인 원자료가 1건 있습니다(산불진화 헬리콥터 구매, 약 50조원). 단위 입력 오류로 보이며, 대시보드 합계 카드에 이 건을 제외한 금액을 함께 표시합니다.</li>
          <li>금액이 0원으로 기재된 계획이 있습니다. 중앙값·분포에는 그대로 포함됩니다.</li>
          <li>발주계획은 예정 정보라 실제 입찰·계약 결과와 다를 수 있습니다.</li>
        </ul>
        <h3>데이터 갱신 방법</h3>
        <p>새 엑셀을 저장소 루트에 같은 이름으로 넣고 <code>uv run --no-project --with openpyxl python scripts/build_data.py</code>를 실행하면
        <code>data/orders.js</code>가 다시 만들어집니다.</p>
      </article>`;
  }

  // ---------- 시작 ----------
  document.getElementById('foot-count').textContent = `${nf.format(N)}건 · ${monthLabel(MONTHS[0][0])}~${monthLabel(MONTHS[MONTHS.length - 1][0])}`;
  window.addEventListener('hashchange', render);
  render();
})();
