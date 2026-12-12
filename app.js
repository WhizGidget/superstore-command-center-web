(function () {
  'use strict';

  var root = document.getElementById('app');
  document.body.setAttribute('data-theme', 'dark');
  // Order dates are shifted so the earliest year in the data lands on this year.
  var BASE_YEAR = 2023;
  var NS = 'http://www.w3.org/2000/svg';

  var MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

  // Columns data.json must contain (written by the Tableau app's one-time export).
  var REQUIRED_COLUMNS = ['Region', 'Customer Segment', 'Customer Name', 'Department', 'Category', 'Item', 'Order Priority',
    'Ship Mode', 'Container', 'YEAR(Order Date)', 'MONTH(Order Date)', 'SUM(Sales)', 'SUM(Profit)', 'SUM(Order Quantity)'];

  // ---- state ----
  var state = {
    theme: 'dark',
    drawer: false,
    region: null,      // null = all
    segment: null,
    dept: null,
    priority: null,
    shipMode: null,
    container: null,
    customer: null,
    year: null,
    grain: 'year',     // 'year' | 'quarter' | 'month' - which finer time pills are shown
    quarter: null,
    month: null,
    category: null,    // drill level 1 (Department)
    subCategory: null, // drill level 2
    item: null         // drill level 3 (Item) -> level 4 lists its customers
  };
  var FILTER_KEYS = ['region', 'segment', 'dept', 'priority', 'shipMode', 'container', 'customer', 'year', 'quarter', 'month'];
  var FILTER_LABELS = {
    region: 'Region', segment: 'Segment', dept: 'Department', priority: 'Order priority',
    shipMode: 'Ship mode', container: 'Container', customer: 'Customer', year: 'Year', quarter: 'Quarter', month: 'Month'
  };
  var rows = [];       // fact rows
  var yearShift = 0;   // added to every source year

  function renderError(msg) {
    root.textContent = '';
    var p = document.createElement('p');
    p.className = 'error';
    p.textContent = msg;
    root.appendChild(p);
  }

  // ---- helpers ----
  function el(tag, cls, text) {
    var e = document.createElement(tag);
    if (cls) { e.className = cls; }
    if (text !== undefined) { e.textContent = text; }
    return e;
  }
  function svg(tag, attrs) {
    var e = document.createElementNS(NS, tag);
    Object.keys(attrs || {}).forEach(function (k) { e.setAttribute(k, attrs[k]); });
    return e;
  }
  function money(n) {
    var a = Math.abs(n);
    if (a >= 1e6) { return '$' + (n / 1e6).toFixed(2) + 'M'; }
    if (a >= 1e3) { return '$' + (n / 1e3).toFixed(1) + 'K'; }
    return '$' + n.toFixed(0);
  }
  function pct(n) { return (n * 100).toFixed(1) + '%'; }
  function uniqSorted(key, numeric) {
    var seen = {};
    rows.forEach(function (r) { seen[r[key]] = true; });
    var out = Object.keys(seen);
    if (numeric) { return out.map(Number).sort(function (a, b) { return a - b; }); }
    return out.sort();
  }
  function sumBy(list, keyFn) {
    var m = {};
    list.forEach(function (r) {
      var k = keyFn(r);
      if (!m[k]) { m[k] = { key: k, sales: 0, profit: 0, qty: 0 }; }
      m[k].sales += r.sales; m[k].profit += r.profit; m[k].qty += r.qty;
    });
    return Object.keys(m).map(function (k) { return m[k]; });
  }
  function countCust(list) {
    var seen = {}, n = 0;
    list.forEach(function (r) { if (!seen[r.cust]) { seen[r.cust] = true; n++; } });
    return n;
  }
  function total(list) {
    var t = { sales: 0, profit: 0, qty: 0 };
    list.forEach(function (r) { t.sales += r.sales; t.profit += r.profit; t.qty += r.qty; });
    return t;
  }
  function anyFilter() {
    return FILTER_KEYS.some(function (k) { return state[k] !== null; }) || state.category || state.subCategory || state.item;
  }
  function clearAll() {
    FILTER_KEYS.forEach(function (k) { state[k] = null; });
    state.category = state.subCategory = state.item = null;
    state.grain = 'year';
  }

  // Picks which time pills are offered. Leaving a grain drops its selection so no hidden filter lingers.
  function setGrain(g) {
    state.grain = g;
    if (g !== 'quarter') { state.quarter = null; }
    if (g !== 'month') { state.month = null; }
  }

  // Segmented control: values is [{value, label}]; onPick receives the chosen value.
  function segmented(label, current, values, onPick) {
    var g = el('div', 'fgroup');
    g.appendChild(el('label', '', label));
    var p = el('div', 'seg');
    values.forEach(function (v) {
      var b = el('span', 'segbtn' + (current === v.value ? ' on' : ''), v.label);
      b.addEventListener('click', function () { onPick(v.value); render(); });
      p.appendChild(b);
    });
    g.appendChild(p);
    return g;
  }

  // ---- filtering ----
  // opts.skip: list of state keys to ignore (used so a chart can show all of its own members).
  function filtered(opts) {
    opts = opts || {};
    var skip = opts.skip || [];
    return rows.filter(function (r) {
      for (var i = 0; i < FILTER_KEYS.length; i++) {
        var k = FILTER_KEYS[i];
        if (skip.indexOf(k) >= 0) { continue; }
        if (state[k] !== null && r[k === 'customer' ? 'cust' : k] !== state[k]) { return false; }
      }
      if (!opts.ignoreDrill) {
        if (state.category && r.dept !== state.category) { return false; }
        if (state.subCategory && r.sub !== state.subCategory) { return false; }
        if (state.item && r.item !== state.item) { return false; }
      }
      return true;
    });
  }

  // Splits a label into at most two lines of roughly `max` characters, breaking at spaces
  // so long names stay fully readable.
  function wrapLabel(text, max) {
    if (text.length <= max) { return [text]; }
    var words = text.split(' '), line1 = '', i = 0;
    while (i < words.length && (line1 + ' ' + words[i]).trim().length <= max) {
      line1 = (line1 + ' ' + words[i]).trim();
      i++;
    }
    if (!line1) { line1 = text.slice(0, max); i = 0; words = [text.slice(max)]; }
    var line2 = words.slice(i).join(' ');
    if (line2.length > max + 4) { line2 = line2.slice(0, max + 1) + '...'; }
    return line2 ? [line1, line2] : [line1];
  }

  // ---- charts ----
  // opts.wrap: wrap long labels onto two lines (rows get a little taller) instead of truncating.
  function barChart(host, data, opts) {
    host.textContent = '';
    var w = host.clientWidth || 300, h = host.clientHeight || 200;
    var s = svg('svg', { viewBox: '0 0 ' + w + ' ' + h, preserveAspectRatio: 'none' });
    var padR = 64;
    // Gutter = widest label (after wrapping) plus a little breathing room, so labels hug the card's left edge.
    var CHAR_W = 7;
    var padL;
    if (opts.fit) {
      var longest = 0;
      data.forEach(function (d) {
        var ls = opts.wrap ? wrapLabel(d.key, opts.wrapAt || 16) : [d.key];
        ls.forEach(function (ln) { if (ln.length > longest) { longest = ln.length; } });
      });
      padL = Math.min(opts.labelWidth || 170, Math.round(longest * CHAR_W) + 18);
    } else {
      padL = opts.labelWidth || 110;
    }
    var minRow = opts.wrap ? 24 : 18;
    var rowH = Math.max(minRow, Math.min(opts.wrap ? 40 : 34, (h - 4) / Math.max(data.length, 1)));
    var maxChars = opts.wrap ? (opts.wrapAt || Math.max(8, Math.floor((padL - 12) / 6.6))) : 16;
    var max = opts.scaleMax || Math.max.apply(null, data.map(function (d) { return Math.abs(d.value); }).concat([1]));
    data.forEach(function (d, i) {
      var y = i * rowH + 2;
      var bw = Math.max(2, (Math.abs(d.value) / max) * (w - padL - padR));
      var t = svg('text', { x: padL - 8, y: y + rowH / 2 + 4, 'text-anchor': 'end', class: d.active ? 'strong' : '' });
      if (opts.wrap) {
        var lines = wrapLabel(d.key, maxChars);
        t.setAttribute('y', y + rowH / 2 + (lines.length > 1 ? -2 : 4));
        lines.forEach(function (ln, li) {
          var ts = svg('tspan', { x: padL - 8, dy: li ? 10 : 0 });
          ts.textContent = ln;
          t.appendChild(ts);
        });
      } else {
        t.textContent = d.key.length > 16 ? d.key.slice(0, 15) + '...' : d.key;
      }
      s.appendChild(t);
      var r = svg('rect', {
        x: padL, y: y + 3, width: bw, height: rowH - 8, rx: 5,
        fill: d.color, class: 'bar', opacity: d.dim ? 0.35 : 1
      });
      if (opts.onClick) { r.addEventListener('click', function () { opts.onClick(d); }); }
      var title = svg('title'); title.textContent = d.key + ': ' + opts.fmt(d.value);
      r.appendChild(title);
      s.appendChild(r);
      var v = svg('text', { x: padL + bw + 6, y: y + rowH / 2 + 4, class: 'strong' });
      v.textContent = opts.fmt(d.value);
      s.appendChild(v);
    });
    host.appendChild(s);
  }

  function lineChart(host, series) {
    host.textContent = '';
    var w = host.clientWidth || 400, h = host.clientHeight || 200;
    var s = svg('svg', { viewBox: '0 0 ' + w + ' ' + h, preserveAspectRatio: 'none' });
    var padL = 46, padR = 12, padT = 8, padB = 22;
    var maxV = Math.max.apply(null, series.map(function (d) { return d.sales; }).concat([1]));
    var n = series.length;
    function x(i) { return padL + (n <= 1 ? 0 : (i / (n - 1)) * (w - padL - padR)); }
    function y(v) { return padT + (1 - v / maxV) * (h - padT - padB); }
    for (var g = 0; g <= 3; g++) {
      var gv = (maxV / 3) * g, gy = y(gv);
      s.appendChild(svg('line', { x1: padL, x2: w - padR, y1: gy, y2: gy, stroke: 'var(--grid)' }));
      var gt = svg('text', { x: padL - 6, y: gy + 4, 'text-anchor': 'end' });
      gt.textContent = money(gv);
      s.appendChild(gt);
    }
    if (n) {
      var area = 'M' + x(0) + ',' + y(0);
      series.forEach(function (d, i) { area += ' L' + x(i) + ',' + y(d.sales); });
      area += ' L' + x(n - 1) + ',' + y(0) + ' Z';
      s.appendChild(svg('path', { d: area, fill: 'var(--accent-soft)' }));
      var line = series.map(function (d, i) { return (i ? 'L' : 'M') + x(i) + ',' + y(d.sales); }).join(' ');
      s.appendChild(svg('path', { d: line, fill: 'none', stroke: 'var(--accent)', 'stroke-width': 2.5, 'stroke-linejoin': 'round' }));
      var pl = series.map(function (d, i) { return (i ? 'L' : 'M') + x(i) + ',' + y(Math.max(d.profit, 0)); }).join(' ');
      s.appendChild(svg('path', { d: pl, fill: 'none', stroke: 'var(--pos)', 'stroke-width': 1.8, 'stroke-dasharray': '4 3' }));
      var every = n > 36 ? 6 : (n > 14 ? 3 : 1);
      series.forEach(function (d, i) {
        if (i % every) { return; }
        var t = svg('text', { x: x(i), y: h - 6, 'text-anchor': 'middle' });
        t.textContent = d.label;
        s.appendChild(t);
      });
      var pk = 0;
      series.forEach(function (d, i) { if (d.sales > series[pk].sales) { pk = i; } });
      s.appendChild(svg('circle', { cx: x(pk), cy: y(series[pk].sales), r: 5, fill: 'var(--accent)', stroke: '#fff', 'stroke-width': 2 }));
      var pt = svg('text', { x: x(pk), y: y(series[pk].sales) - 10, 'text-anchor': 'middle', class: 'strong' });
      pt.textContent = money(series[pk].sales);
      s.appendChild(pt);
    }
    host.appendChild(s);
  }

  // ---- UI builders ----
  // The thin line across the top follows the comparison: green up, red down, blue when there is no comparison.
  function kpi(label, value, delta) {
    var line = delta && delta.cls === 'up' ? ' up-line' : (delta && delta.cls === 'down' ? ' down-line' : '');
    var k = el('div', 'kpi glass' + line);
    k.appendChild(el('div', 'label', label));
    k.appendChild(el('div', 'value', value));
    var d = el('div', 'delta' + (delta && delta.cls ? ' ' + delta.cls : ''), delta ? delta.text : '');
    k.appendChild(d);
    return k;
  }

  // Period index = year*12 + (month-1), so "the period before" is simply one step back at the chosen grain.
  function periodOf(r) { return r.year * 12 + (r.month - 1); }

  // Names a period index for the comparison caption ("2025", "Q3 '25", "Mar '25").
  function periodName(p, grain) {
    var y = Math.floor(p / 12), m = p % 12;
    if (grain === 'year') { return String(y); }
    var yy = "'" + String(y).slice(2);
    return grain === 'quarter' ? 'Q' + (Math.floor(m / 3) + 1) + ' ' + yy : MONTHS[m] + ' ' + yy;
  }

  // Compares the current period with the one before it, at the "Show by" grain:
  //   Year    -> selected (or latest) year vs the year before
  //   Quarter -> selected quarter vs the same quarter a year earlier; with none selected,
  //              the latest quarter vs the quarter before it
  //   Month   -> same idea by month
  // The year/quarter/month filters are ignored here so both sides are always available;
  // every other filter applies to both sides.
  function periodDelta(metric) {
    var grain = state.grain;
    var base = filtered({ skip: ['year', 'quarter', 'month'] });
    var inScope = base.filter(function (r) {
      return state.year === null || r.year === state.year;
    });
    var cur, prev;
    if (grain === 'year') {
      var years = uniqSorted('year', true);
      var yc = state.year !== null ? state.year : years[years.length - 1];
      cur = { key: yc, match: function (r) { return r.year === yc; } };
      prev = { key: yc - 1, match: function (r) { return r.year === yc - 1; } };
    } else {
      var step = grain === 'quarter' ? 3 : 1;
      var unitOf = function (r) { return grain === 'quarter' ? r.quarter : r.month; };
      var sel = grain === 'quarter' ? state.quarter : state.month;
      var cp;
      if (sel !== null) {
        // A specific quarter/month is chosen: compare it with the same one a year earlier.
        var yr = state.year !== null ? state.year : uniqSorted('year', true).slice(-1)[0];
        var startM = grain === 'quarter' ? (sel - 1) * 3 : sel - 1;
        cp = yr * 12 + startM;
        cur = { key: cp, match: function (r) { return r.year === yr && unitOf(r) === sel; } };
        prev = { key: cp - 12, match: function (r) { return r.year === yr - 1 && unitOf(r) === sel; } };
      } else {
        // Nothing chosen: latest period with data vs the period before it.
        var latest = -1;
        inScope.forEach(function (r) {
          var p = periodOf(r);
          var start = grain === 'quarter' ? Math.floor(p / 3) * 3 : p;
          if (start > latest) { latest = start; }
        });
        if (latest < 0) { return { text: 'no data', cls: '' }; }
        var inRange = function (r, start) { var p = periodOf(r); return p >= start && p < start + step; };
        cp = latest;
        cur = { key: cp, match: function (r) { return inRange(r, cp); } };
        prev = { key: cp - step, match: function (r) { return inRange(r, cp - step); } };
      }
    }
    var a = total(base.filter(cur.match));
    var b = total(base.filter(prev.match));
    var capCur = grain === 'year' ? String(cur.key) : periodName(cur.key, grain);
    var capPrev = grain === 'year' ? String(prev.key) : periodName(prev.key, grain);
    var av = metric === 'margin' ? (a.sales ? a.profit / a.sales : 0) : a[metric];
    var bv = metric === 'margin' ? (b.sales ? b.profit / b.sales : 0) : b[metric];
    var hasPrev = base.some(prev.match);
    if (!hasPrev) { return { text: 'no prior ' + grain, cls: '' }; }
    if (!bv) { return { text: 'vs ' + capPrev + ': n/a', cls: '' }; }
    var ch = metric === 'margin' ? (av - bv) * 100 : ((av - bv) / Math.abs(bv)) * 100;
    var unit = metric === 'margin' ? ' pts' : '%';
    return {
      text: (ch >= 0 ? '+' : '-') + Math.abs(ch).toFixed(1) + unit + ' ' + capCur + ' vs ' + capPrev,
      cls: ch >= 0 ? 'up' : 'down',
      cur: a
    };
  }

  // values: array of {value, label}
  function pillGroup(label, key, values) {
    var g = el('div', 'fgroup');
    g.appendChild(el('label', '', label));
    var p = el('div', 'pills');
    var all = el('span', 'pill' + (state[key] === null ? ' on' : ''), 'All');
    all.addEventListener('click', function () { state[key] = null; render(); });
    p.appendChild(all);
    values.forEach(function (v) {
      var b = el('span', 'pill' + (state[key] === v.value ? ' on' : ''), v.label);
      b.addEventListener('click', function () { state[key] = state[key] === v.value ? null : v.value; render(); });
      p.appendChild(b);
    });
    g.appendChild(p);
    return g;
  }
  function plain(list) { return list.map(function (v) { return { value: v, label: String(v) }; }); }

  // hint is plain text, or a list of strings and {text, cls} pieces so a word can carry a color class.
  function card(title, hint, extra) {
    var c = el('div', 'card glass' + (extra ? ' ' + extra : ''));
    c.appendChild(el('h3', '', title));
    var h = el('div', 'hint');
    [].concat(hint).forEach(function (p) {
      if (typeof p === 'string') { h.appendChild(document.createTextNode(p)); }
      else { h.appendChild(el('span', p.cls, p.text)); }
    });
    c.appendChild(h);
    var b = el('div', 'body');
    c.appendChild(b);
    return { card: c, body: b };
  }

  // Brand mark: three rising bars with a trend line and end dot, drawn on a glass tile.
  function logoMark() {
    var wrap = el('div', 'logo');
    var s = svg('svg', { viewBox: '0 0 32 32', width: 32, height: 32 });
    s.appendChild(svg('rect', { x: 5, y: 17, width: 5, height: 9, rx: 1.5, fill: 'var(--accent)', opacity: 0.55 }));
    s.appendChild(svg('rect', { x: 13.5, y: 12, width: 5, height: 14, rx: 1.5, fill: 'var(--accent)', opacity: 0.8 }));
    s.appendChild(svg('rect', { x: 22, y: 7, width: 5, height: 19, rx: 1.5, fill: 'var(--accent)' }));
    s.appendChild(svg('path', {
      d: 'M5 14 L13 9.5 L19 12 L27.5 4.5', fill: 'none', stroke: 'var(--text)',
      'stroke-width': 1.8, 'stroke-linecap': 'round', 'stroke-linejoin': 'round'
    }));
    s.appendChild(svg('circle', { cx: 27.5, cy: 4.5, r: 2.2, fill: 'var(--text)' }));
    wrap.appendChild(s);
    return wrap;
  }

  function render() {
    document.body.setAttribute('data-theme', state.theme);
    root.textContent = '';

    var data = filtered();
    var t = total(data);

    // top bar
    var top = el('div', 'topbar glass');
    var brand = el('div', 'brand');
    brand.appendChild(logoMark());
    var tt = el('div');
    tt.appendChild(el('div', 'title', 'Superstore Command Center'));
    var sub = el('div', 'subtitle');
    sub.appendChild(document.createTextNode('Sales & profit performance | '));
    sub.appendChild(el('em', '', 'click any bar to drill down'));
    tt.appendChild(sub);
    brand.appendChild(tt);
    top.appendChild(brand);

    var chips = el('div', 'chips');
    FILTER_KEYS.forEach(function (k) {
      if (state[k] !== null) {
        var shown = k === 'month' ? MONTHS[state[k] - 1] : (k === 'quarter' ? 'Q' + state[k] : state[k]);
        var c = el('span', 'chip', FILTER_LABELS[k] + ': ' + shown + '  x');
        c.addEventListener('click', function () { state[k] = null; render(); });
        chips.appendChild(c);
      }
    });
    top.appendChild(chips);

    if (anyFilter()) {
      var rb = el('button', 'btn reset', 'Reset');
      rb.addEventListener('click', function () { clearAll(); render(); });
      top.appendChild(rb);
    }

    var fb = el('button', 'btn' + (state.drawer ? ' on' : ''), 'Filters');
    fb.addEventListener('click', function () { state.drawer = !state.drawer; render(); });
    top.appendChild(fb);

    var sw = el('div', 'switch');
    sw.appendChild(el('span', '', state.theme === 'dark' ? 'Dark' : 'Light'));
    var track = el('div', 'track');
    var knob = el('div', 'knob');
    track.appendChild(knob);
    track.addEventListener('click', function () { state.theme = state.theme === 'dark' ? 'light' : 'dark'; render(); });
    sw.appendChild(track);
    top.appendChild(sw);
    root.appendChild(top);

    var main = el('div', 'main');

    // filter drawer
    var drawer = el('div', 'drawer' + (state.drawer ? ' open' : ''));
    var dg = el('div', 'drawer-inner glass');
    dg.appendChild(el('h4', '', 'Time'));
    dg.appendChild(pillGroup('Year', 'year', plain(uniqSorted('year', true))));
    dg.appendChild(segmented('Show by', state.grain, [
      { value: 'year', label: 'Year' }, { value: 'quarter', label: 'Quarter' }, { value: 'month', label: 'Month' }
    ], setGrain));
    if (state.grain === 'quarter') {
      dg.appendChild(pillGroup('Quarter', 'quarter', [1, 2, 3, 4].map(function (q) { return { value: q, label: 'Q' + q }; })));
    } else if (state.grain === 'month') {
      dg.appendChild(pillGroup('Month', 'month', MONTHS.map(function (m, i) { return { value: i + 1, label: m }; })));
    }
    dg.appendChild(el('h4', '', 'Filters'));
    dg.appendChild(pillGroup('Department', 'dept', plain(uniqSorted('dept'))));
    dg.appendChild(pillGroup('Order priority', 'priority', plain(uniqSorted('priority'))));
    dg.appendChild(pillGroup('Ship mode', 'shipMode', plain(uniqSorted('shipMode'))));
    dg.appendChild(pillGroup('Container', 'container', plain(uniqSorted('container'))));
    dg.appendChild(pillGroup('Region', 'region', plain(uniqSorted('region'))));
    dg.appendChild(pillGroup('Segment', 'segment', plain(uniqSorted('segment'))));
    var reset = el('button', 'btn', 'Reset all');
    reset.addEventListener('click', function () { clearAll(); render(); });
    dg.appendChild(reset);
    drawer.appendChild(dg);
    main.appendChild(drawer);

    var content = el('div', 'content');

    // KPIs
    var kp = el('div', 'kpis');
    kp.appendChild(kpi('Sales', money(t.sales), periodDelta('sales')));
    kp.appendChild(kpi('Profit', money(t.profit), periodDelta('profit')));
    kp.appendChild(kpi('Profit margin', t.sales ? pct(t.profit / t.sales) : '-', periodDelta('margin')));
    kp.appendChild(kpi('Units sold', t.qty.toLocaleString(), periodDelta('qty')));
    kp.appendChild(kpi('Customers', countCust(data).toLocaleString(), null));
    content.appendChild(kp);

    var grid = el('div', 'grid has-cust');

    // Region (shows every region; the selected one is highlighted)
    var cReg = card('Sales by region', [{ text: 'Click to filter', cls: 'tip' }, ' | selected region highlighted']);
    var regs = sumBy(filtered({ skip: ['region'] }), function (r) { return r.region; })
      .sort(function (a, b) { return b.sales - a.sales; });
    barChart(cReg.body, regs.map(function (d) {
      var on = !state.region || state.region === d.key;
      return { key: d.key, value: d.sales, color: on ? 'var(--accent)' : 'var(--muted-mark)', active: state.region === d.key };
    }), { fmt: money, labelWidth: 70, fit: true, onClick: function (d) { state.region = state.region === d.key ? null : d.key; render(); } });
    grid.appendChild(cReg.card);

    // Trend follows the "Show by" grain: one point per year, quarter or month.
    // A single selected year keeps the axis inside that year; otherwise it spans all years.
    var oneYear = state.year !== null;
    var grainName = state.grain === 'year' ? 'Yearly' : (state.grain === 'quarter' ? 'Quarterly' : 'Monthly');
    var cTr = card('Sales & profit over time',
      [{ text: grainName + ' | ' + (oneYear ? state.year : 'all years') + ' (dashed = profit)' }]);
    function periodKey(r) {
      if (state.grain === 'year') { return r.year; }
      var sub = state.grain === 'quarter' ? r.quarter : r.month;
      return oneYear ? sub : r.year * 100 + sub;
    }
    var byPeriod = sumBy(data, periodKey)
      .sort(function (a, b) { return Number(a.key) - Number(b.key); })
      .map(function (d) {
        var k = Number(d.key);
        if (state.grain === 'year') { d.label = String(k); return d; }
        var sub = oneYear ? k : k % 100;
        var name = state.grain === 'quarter' ? 'Q' + sub : MONTHS[sub - 1];
        d.label = oneYear ? name : name + " '" + String(Math.floor(k / 100)).slice(2);
        return d;
      });
    lineChart(cTr.body, byPeriod);
    grid.appendChild(cTr.card);

    // Drill panel (spans all rows on the right): Department > Category > Item > Customers
    var level = state.category ? (state.subCategory ? (state.item ? 4 : 3) : 2) : 1;
    var cDr = card('Sales By Department', 'Department > Category > Item > Customers', 'span-row');
    var crumbs = el('div', 'crumbs');
    var c0 = el('span', 'crumb' + (level === 1 ? ' cur' : ''), 'All departments');
    c0.addEventListener('click', function () { state.category = state.subCategory = state.item = null; render(); });
    crumbs.appendChild(c0);
    if (state.category) {
      crumbs.appendChild(el('span', 'sep', '>'));
      var c1 = el('span', 'crumb' + (level === 2 ? ' cur' : ''), state.category);
      c1.addEventListener('click', function () { state.subCategory = state.item = null; render(); });
      crumbs.appendChild(c1);
    }
    if (state.subCategory) {
      crumbs.appendChild(el('span', 'sep', '>'));
      var c2 = el('span', 'crumb' + (level === 3 ? ' cur' : ''), state.subCategory);
      c2.addEventListener('click', function () { state.item = null; render(); });
      crumbs.appendChild(c2);
    }
    if (state.item) {
      crumbs.appendChild(el('span', 'sep', '>'));
      crumbs.appendChild(el('span', 'crumb cur', state.item.length > 24 ? state.item.slice(0, 23) + '...' : state.item));
    }
    cDr.card.insertBefore(crumbs, cDr.body);

    var dgroups;
    if (level === 1) {
      dgroups = sumBy(data, function (r) { return r.dept; });
    } else if (level === 2) {
      dgroups = sumBy(data, function (r) { return r.sub; });
    } else if (level === 3) {
      dgroups = sumBy(data, function (r) { return r.item; });
    } else {
      dgroups = sumBy(data, function (r) { return r.cust; });
    }
    // Customer count per group (distinct customers among the rows in that group).
    var custSets = {};
    data.forEach(function (r) {
      var k = level === 1 ? r.dept : (level === 2 ? r.sub : (level === 3 ? r.item : r.cust));
      (custSets[k] = custSets[k] || {})[r.cust] = true;
    });
    dgroups.forEach(function (d) { d.custs = Object.keys(custSets[d.key] || {}).length; });
    dgroups.sort(function (a, b) { return b.sales - a.sales; });
    if (level >= 3) { dgroups = dgroups.slice(0, 25); }

    cDr.body.className = 'body scroll';
    var tb = el('table');
    var head = el('tr');
    var heads = level === 4 ? ['', 'Sales', 'Profit', 'Margin'] : ['', 'Customers', 'Sales', 'Profit', 'Margin'];
    heads.forEach(function (h) { head.appendChild(el('th', '', h)); });
    tb.appendChild(head);
    var maxS = Math.max.apply(null, dgroups.map(function (d) { return d.sales; }).concat([1]));
    dgroups.forEach(function (d) {
      var tr = el('tr', level < 4 ? 'row' : '');
      var nameTd = el('td');
      nameTd.appendChild(el('div', '', d.key.length > 28 ? d.key.slice(0, 27) + '...' : d.key));
      var bar = el('div');
      bar.style.cssText = 'height:4px;border-radius:3px;margin-top:3px;background:var(--accent);opacity:.8;width:' + (Math.max(d.sales, 0) / maxS * 100) + '%';
      nameTd.appendChild(bar);
      tr.appendChild(nameTd);
      if (level < 4) { tr.appendChild(el('td', '', d.custs.toLocaleString())); }
      tr.appendChild(el('td', '', money(d.sales)));
      tr.appendChild(el('td', d.profit < 0 ? 'down' : '', money(d.profit)));
      var mg = d.sales ? d.profit / d.sales : 0;
      tr.appendChild(el('td', mg < 0 ? 'down' : (mg > 0.15 ? 'up' : ''), pct(mg)));
      if (level < 4) {
        tr.addEventListener('click', function () {
          if (level === 1) { state.category = d.key; } else if (level === 2) { state.subCategory = d.key; } else { state.item = d.key; }
          render();
        });
      }
      tb.appendChild(tr);
    });
    cDr.body.appendChild(tb);
    var hintEl = cDr.card.querySelector('.hint');
    hintEl.textContent = '';
    hintEl.appendChild(el('em', '', level === 4 ? 'Top 25 customers of this item by sales' :
      (level === 3 ? 'Top 25 items by sales | click an item to see its customers' : 'Click a row to drill deeper')));

    // Segment
    var cSeg = card('Profit by segment', [{ text: 'Click to filter', cls: 'tip' }, ' | ', { text: 'Red', cls: 'down hint-key' }, ' = loss-making']);
    var segs = sumBy(filtered({ skip: ['segment'] }), function (r) { return r.segment; })
      .sort(function (a, b) { return b.profit - a.profit; });
    barChart(cSeg.body, segs.map(function (d) {
      var on = !state.segment || state.segment === d.key;
      var col = d.profit < 0 ? 'var(--neg)' : (on ? 'var(--accent)' : 'var(--muted-mark)');
      return { key: d.key, value: d.profit, color: col, active: state.segment === d.key };
    }), { fmt: money, labelWidth: 90, fit: true, onClick: function (d) { state.segment = state.segment === d.key ? null : d.key; render(); } });
    grid.appendChild(cSeg.card);

    // Margin by category (worst performers pop out in red)
    var cMg = card('Margin by category', [
      { text: 'Green', cls: 'up hint-key' }, ' = profitable | ', { text: 'red', cls: 'down hint-key' }, ' = negative'
    ]);
    var subs = sumBy(data, function (r) { return r.sub; }).map(function (d) {
      d.margin = d.sales ? d.profit / d.sales : 0; return d;
    }).sort(function (a, b) { return a.margin - b.margin; }).slice(0, 8);
    barChart(cMg.body, subs.map(function (d) {
      return { key: d.key, value: d.margin, color: d.margin < 0 ? 'var(--neg)' : 'var(--pos)' };
    }), { fmt: pct, labelWidth: 170, wrap: true, wrapAt: 22, fit: true });
    grid.appendChild(cMg.card);

    // Top 10 customers by sales, shown as two columns of five (click a bar to filter to that customer)
    var cCu = card('Top 10 customers', [{ text: 'Click to filter', cls: 'tip' }, ' | by sales'], 'cust-card');
    var custs = sumBy(filtered({ skip: [] }), function (r) { return r.cust; })
      .sort(function (a, b) { return b.sales - a.sales; }).slice(0, 10);
    var custBars = custs.map(function (d) {
      var on = !state.customer || state.customer === d.key;
      return { key: d.key, value: d.sales, color: on ? 'var(--accent)' : 'var(--muted-mark)', active: state.customer === d.key };
    });
    var custOpts = { fmt: money, labelWidth: 150, fit: true, onClick: function (d) { state.customer = state.customer === d.key ? null : d.key; render(); } };
    cCu.body.className = 'body cols2';
    var colA = el('div', 'half'), colB = el('div', 'half');
    cCu.body.appendChild(colA);
    cCu.body.appendChild(colB);
    grid.appendChild(cCu.card);
    // Both halves share one scale so bar lengths stay comparable across the columns.
    var custMax = custBars.length ? Math.abs(custBars[0].value) : 1;
    barChart(colA, custBars.slice(0, 5), Object.assign({ scaleMax: custMax }, custOpts));
    barChart(colB, custBars.slice(5, 10), Object.assign({ scaleMax: custMax }, custOpts));

    grid.insertBefore(cDr.card, null);
    content.appendChild(grid);
    main.appendChild(content);
    root.appendChild(main);
    root.appendChild(el('div', 'credit', 'Designed by Ann Stolzman | Using Tableau Studio | Data: Enriched Superstore Dataset'));

    if (!render.pending) {
      render.pending = true;
      requestAnimationFrame(function () { render.pending = false; redrawCharts(); });
    }
  }

  function redrawCharts() { /* sizes are read at render; a second pass fixes first-paint zero sizes */
    if (!redrawCharts.done) { redrawCharts.done = true; render(); }
  }

  window.addEventListener('resize', function () { render(); });

  // Turns the compact export ({columns, rows}) into the fact rows the charts use,
  // shifting every order year forward so the earliest year becomes BASE_YEAR.
  function loadRows(payload) {
    if (!payload || !Array.isArray(payload.columns) || !Array.isArray(payload.rows)) {
      throw new Error('data.json does not have the expected "columns" and "rows" lists.');
    }
    var idx = {};
    payload.columns.forEach(function (c, i) { idx[c] = i; });
    var missing = REQUIRED_COLUMNS.filter(function (c) { return !(c in idx); });
    if (missing.length) { throw new Error('data.json is missing these columns: ' + missing.join(', ')); }
    if (!payload.rows.length) { throw new Error('data.json contains 0 rows.'); }

    var minYear = Infinity;
    payload.rows.forEach(function (r) {
      var y = Number(r[idx['YEAR(Order Date)']]);
      if (y < minYear) { minYear = y; }
    });
    yearShift = BASE_YEAR - minYear;

    rows = payload.rows.map(function (r) {
      var m = Number(r[idx['MONTH(Order Date)']]);
      return {
        region: r[idx['Region']], segment: r[idx['Customer Segment']], cust: r[idx['Customer Name']], dept: r[idx['Department']],
        sub: r[idx['Category']], item: r[idx['Item']], priority: r[idx['Order Priority']],
        shipMode: r[idx['Ship Mode']], container: r[idx['Container']],
        year: Number(r[idx['YEAR(Order Date)']]) + yearShift, month: m, quarter: Math.ceil(m / 3),
        sales: Number(r[idx['SUM(Sales)']]) || 0, profit: Number(r[idx['SUM(Profit)']]) || 0,
        qty: Number(r[idx['SUM(Order Quantity)']]) || 0
      };
    });
  }

  function boot() {
    if (!root) { return; }
    root.textContent = 'Loading data...';
    fetch('data.json', { cache: 'no-cache' }).then(function (res) {
      if (!res.ok) { throw new Error('Could not load data.json (HTTP ' + res.status + '). Keep it in the same folder as index.html.'); }
      return res.json();
    }).then(function (payload) {
      loadRows(payload);
      render();
    }).catch(function (err) {
      renderError('Could not start the dashboard: ' + ((err && err.message) || String(err)));
    });
  }

  window.addEventListener('error', function (e) {
    if (root) { renderError('Script error: ' + e.message + ' (line ' + e.lineno + ')'); }
  });

  boot();
})();
