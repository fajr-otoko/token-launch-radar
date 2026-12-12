// Token Launch Radar dashboard: renders window.RADAR (written by main.ts).
// No network, no framework. Board, filters, sorting and a detail view whose
// numbers come from the same rows board.json carries, farm steps included.
(function () {
  'use strict';
  var D = window.RADAR;
  var $ = function (id) { return document.getElementById(id); };
  var esc = function (s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  };
  var money = function (n) {
    if (n >= 1e9) return '$' + (n / 1e9).toFixed(2) + 'B';
    if (n >= 1e6) return '$' + (n / 1e6).toFixed(1) + 'M';
    if (n >= 1e3) return '$' + (n / 1e3).toFixed(1) + 'K';
    return '$' + Math.round(n);
  };
  var pct = function (n) {
    if (n === null || n === undefined) return '<span class="flat">n/a</span>';
    var cls = n > 0.05 ? 'pos' : n < -0.05 ? 'neg' : 'flat';
    return '<span class="' + cls + '">' + (n > 0 ? '+' : '') + n.toFixed(1) + '%</span>';
  };
  var params = new URLSearchParams(location.search);
  var state = {
    q: params.get('q') || '', cat: params.get('category') || '',
    chain: params.get('chain') || '', sort: params.get('sort') || 'rank',
    watch: params.get('watchlist') === '1', shown: 50,
    selected: params.get('slug') || (D.rows[0] && D.rows[0].slug),
  };

  $('asof').innerHTML = '<strong>Snapshot ' + esc(D.as_of) + '</strong>' +
    esc(D.protocol_count) + ' protocols sealed in the snapshot';
  var totalImplied = D.rows.reduce(function (a, r) { return a + r.implied_value_usd; }, 0);
  var stats = [
    [D.board_size, 'pre-token rows ranked'],
    [D.watchlist_size + ' / ' + D.watchlist_size, 'watchlist covered'],
    [D.early_size, 'early rows below the floor'],
    [money(totalImplied), 'combined implied value'],
    [D.calibration.global_multiple.toFixed(3) + '×', 'global peer mcap/TVL'],
  ];
  $('stats').innerHTML = stats.map(function (s) {
    return '<div class="stat"><b>' + esc(s[0]) + '</b><span>' + esc(s[1]) + '</span></div>';
  }).join('');
  $('formula').textContent =
    'implied = TVL × peer multiple (category median mcap/TVL, ' + D.calibration.live_peers +
    ' live peers, shrunk) × momentum × maturity × breadth × role';

  function fillSelect(id, values, allLabel, current) {
    var el = $(id);
    el.innerHTML = '<option value="">' + esc(allLabel) + '</option>' + values.map(function (v) {
      return '<option' + (v === current ? ' selected' : '') + '>' + esc(v) + '</option>';
    }).join('');
  }
  var cats = [...new Set(D.rows.map(function (r) { return r.category || 'Uncategorised'; }))].sort();
  var chains = [...new Set(D.rows.flatMap(function (r) { return r.chains; }))].sort();
  fillSelect('cat', cats, 'All categories', state.cat);
  fillSelect('chain', chains, 'All chains', state.chain);
  $('q').value = state.q; $('sort').value = state.sort; $('watch').checked = state.watch;

  function visible() {
    var q = state.q.toLowerCase();
    var rows = D.rows.filter(function (r) {
      if (state.watch && !r.watchlist) return false;
      if (state.cat && (r.category || 'Uncategorised') !== state.cat) return false;
      if (state.chain && r.chains.indexOf(state.chain) < 0) return false;
      if (q && (r.name + ' ' + r.slug + ' ' + (r.category || '')).toLowerCase().indexOf(q) < 0) return false;
      return true;
    });
    var key = {
      rank: function (r) { return r.rank; },
      tvl: function (r) { return -r.tvl_usd; },
      growth: function (r) { return -(r.change_7d == null ? -999 : r.change_7d); },
      signal: function (r) { return -r.signal_score; },
      age: function (r) { return -(r.age_days == null ? -1 : r.age_days); },
    }[state.sort];
    return rows.sort(function (a, b) { return key(a) - key(b) || a.rank - b.rank; });
  }

  function renderBoard() {
    var rows = visible();
    $('count').textContent = rows.length + ' of ' + D.board_size + ' rows';
    $('rows').innerHTML = rows.slice(0, state.shown).map(function (r) {
      return '<tr data-slug="' + esc(r.slug) + '"' + (r.slug === state.selected ? ' class="sel"' : '') + '>' +
        '<td class="rank">' + r.rank + '</td>' +
        '<td><span class="pname">' + esc(r.name) + '</span>' +
        (r.watchlist ? '<span class="tag">watchlist</span>' : '<span class="tag early">early</span>') +
        '<div class="psub">' + esc(r.chains.slice(0, 3).join(' · ') || 'chain unlisted') + '</div></td>' +
        '<td>' + esc(r.category || 'Uncategorised') + '</td>' +
        '<td class="num">' + money(r.tvl_usd) + '</td>' +
        '<td class="num">' + pct(r.change_7d) + '</td>' +
        '<td class="num">' + r.model.peer_multiple.toFixed(3) + '×</td>' +
        '<td class="num value">' + money(r.implied_value_usd) + '</td>' +
        '<td class="num"><span class="signal">' + r.signal_score + '</span></td></tr>';
    }).join('') || '<tr><td colspan="8">No protocol matches these filters.</td></tr>';
    $('more').style.display = rows.length > state.shown ? '' : 'none';
    [...$('rows').querySelectorAll('tr[data-slug]')].forEach(function (tr) {
      tr.addEventListener('click', function () { select(tr.dataset.slug); });
    });
  }

  function factor(label, value, max) {
    var w = Math.max(3, Math.min(100, (value / max) * 100));
    return '<div class="factor"><span>' + esc(label) + '</span>' +
      '<span class="bar"><span class="fill" style="display:block;width:' + w + '%"></span></span>' +
      '<output>' + value.toFixed(3) + '×</output></div>';
  }

  function renderDetail() {
    var r = D.rows.find(function (x) { return x.slug === state.selected; }) || D.rows[0];
    if (!r) { $('detail').innerHTML = '<p>No row selected.</p>'; return; }
    var m = r.model;
    $('detail').innerHTML =
      '<div class="kicker">Rank #' + r.rank + ' · ' + (r.watchlist ? 'watchlist' : 'early radar') +
      ' · signal ' + r.signal_score + '/100</div>' +
      '<h2>' + esc(r.name) + '</h2>' +
      '<div class="sub">' + esc(r.category || 'Uncategorised') + ' · ' +
      esc(r.chains.join(', ') || 'chain unlisted') + ' · records no token in the snapshot</div>' +
      '<div class="bigvalue">' + money(r.implied_value_usd) + '</div>' +
      '<div class="sub">implied value if it launched into today’s peer market</div>' +
      '<div class="scenarios">' +
      '<div><span>Bear 0.45×</span><b>' + money(r.bear_usd) + '</b></div>' +
      '<div><span>Base case</span><b>' + money(r.implied_value_usd) + '</b></div>' +
      '<div><span>Bull 1.9×</span><b>' + money(r.bull_usd) + '</b></div></div>' +
      '<h3>Why this number</h3>' +
      factor('Peer multiple', m.peer_multiple, 1) +
      factor('Momentum (7d)', m.momentum, 1.4) +
      factor('Maturity', m.maturity, 1.2) +
      factor('Chain breadth', m.breadth, 1.05) +
      factor('Role factor', m.role, 1.05) +
      '<div class="facts">' +
      '<span>TVL <b>' + money(r.tvl_usd) + '</b></span>' +
      '<span>7-day change <b>' + (r.change_7d == null ? 'unreported' : r.change_7d.toFixed(1) + '%') + '</b></span>' +
      '<span>Listed <b>' + esc(r.listed_at || 'unknown') + '</b></span>' +
      '<span>Age <b>' + (r.age_days == null ? 'unknown' : r.age_days + ' days') + '</b></span>' +
      '<span>Peer sample <b>' + m.peer_count + ' live protocols</b></span>' +
      '<span>Chains <b>' + r.chains.length + '</b></span></div>' +
      '<h3>Farm plan — cost and time included</h3><ol class="farm">' +
      r.farm_steps.map(function (s) { return '<li>' + esc(s) + '</li>'; }).join('') + '</ol>' +
      '<p class="risk">Risk note: a token may never launch, points may be worth nothing, and ' +
      'capital in a farm can be lost to exploits, depegs or lock-ups. This plan is an experiment ' +
      'budget, not a promise of an airdrop.' +
      (m.peer_count < 3
        ? ' Treat this value with extra care: its category has only ' + m.peer_count +
          ' live peer(s), so the multiple is mostly the global median, not category evidence.'
        : '') + '</p>';
  }

  function select(slug) { state.selected = slug; renderBoard(); renderDetail(); }
  function refresh() { state.shown = 50; renderBoard(); }

  $('q').addEventListener('input', function (e) { state.q = e.target.value; refresh(); });
  $('cat').addEventListener('change', function (e) { state.cat = e.target.value; refresh(); });
  $('chain').addEventListener('change', function (e) { state.chain = e.target.value; refresh(); });
  $('sort').addEventListener('change', function (e) { state.sort = e.target.value; refresh(); });
  $('watch').addEventListener('change', function (e) { state.watch = e.target.checked; refresh(); });
  $('more').addEventListener('click', function () { state.shown += 50; renderBoard(); });

  $('live').innerHTML = D.live.map(function (r) {
    return '<div class="livecard"><b>' + esc(r.name) + '</b>' +
      '<span>' + esc(r.category || 'Uncategorised') + '</span>' +
      '<span>mcap ' + money(r.mcap_usd) + ' · TVL ' + money(r.tvl_usd) + '</span>' +
      '<span class="mult">' + r.multiple.toFixed(3) + '× mcap/TVL</span></div>';
  }).join('');

  renderBoard();
  renderDetail();
})();
