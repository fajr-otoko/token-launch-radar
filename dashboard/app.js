// Token Launch Radar dashboard — renders window.RADAR (written by main.ts
// from the sealed snapshot). No network, no framework.
//
// What the reader is looking at, and how each number is earned:
//   implied value  TVL x peer multiple x momentum x maturity x breadth
//                  x ownership. The peer multiple is the median mcap/TVL
//                  of live-token protocols in the same category, each peer
//                  ratio winsorised to [0.02, 3] and the median shrunk
//                  toward the global median by sample size, so a category
//                  with one live peer cannot price a board on its own.
//   bear / bull    the same row priced at its peer sample's 25th / 75th
//                  percentile multiple — the band widens where evidence
//                  is thin, and the confidence grade (A/B/C) says so.
//   signal         0-100 farmability (scale, momentum, age recording no
//                  token, chain breadth), not money.
//   farm plan      concrete steps per row with capital, gas, cadence and
//                  hold length priced in farm_budget before step one.
// Protocols that already trade are never ranked: they are the calibration
// set, rendered in their own panel. Board rows, detail numbers and farm
// steps all come from the same rows board.json carries.
(function () {
  'use strict';
  var D = window.RADAR;
  var $ = function (id) { return document.getElementById(id); };
  var esc = function (s) {
    return String(s == null ? '' : s).replace(/[&<>\"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  };
  function money(n) {
    if (n >= 1e9) return '$' + (n / 1e9).toFixed(2) + 'B';
    if (n >= 1e6) return '$' + (n / 1e6).toFixed(1) + 'M';
    if (n >= 1e3) return '$' + (n / 1e3).toFixed(1) + 'K';
    return '$' + Math.round(n);
  }
  function pctCell(n) {
    if (n === null || n === undefined) return '<span class="flat">n/a</span>';
    var cls = n > 0.05 ? 'pos' : n < -0.05 ? 'neg' : 'flat';
    return '<span class="' + cls + '">' + (n > 0 ? '+' : '') + n.toFixed(1) + '%</span>';
  }
  var params = new URLSearchParams(location.search);
  var state = {
    q: params.get('q') || '', cat: params.get('category') || '',
    chain: params.get('chain') || '', sort: params.get('sort') || 'rank',
    watch: params.get('watchlist') === '1',
    minSignal: Number(params.get('minsignal') || 0),
    shown: 50, selected: params.get('slug') || (D.rows[0] && D.rows[0].slug),
  };
  var maxImplied = Math.max.apply(null, D.rows.map(function (r) { return r.implied_value_usd; }));

  // ---- Header, headline stats, formula -----------------------------------
  $('asof').innerHTML = '<strong>Snapshot ' + esc(D.as_of) + '</strong>' +
    esc(D.protocol_count) + ' protocols sealed · DefiLlama' +
    '<br><span class="pill">watchlist ' + D.watchlist_size + ' / ' + D.watchlist_size +
    ' covered</span> <span class="pill">' + D.calibration.live_peers + ' live peers separated</span>';
  var totalImplied = D.rows.reduce(function (a, r) { return a + r.implied_value_usd; }, 0);
  var medianRow = D.rows[Math.floor(D.rows.length / 2)];
  var stats = [
    [D.board_size, 'pre-token rows ranked'],
    [D.early_size, 'early rows below the $' + Math.round(D.floor_usd / 1e6) + 'M floor'],
    [money(totalImplied), 'combined implied value'],
    [money(medianRow.implied_value_usd), 'median row implied value'],
    [D.calibration.global_multiple.toFixed(3) + '×', 'global peer mcap/TVL'],
  ];
  $('stats').innerHTML = stats.map(function (s) {
    return '<div class="stat"><b>' + esc(s[0]) + '</b><span>' + esc(s[1]) + '</span></div>';
  }).join('');
  var topCats = Object.keys(D.calibration.by_category)
    .sort(function (a, b) {
      return D.calibration.by_category[b].peers - D.calibration.by_category[a].peers;
    }).slice(0, 5);
  $('livestrip').innerHTML = '<b>Peer calibration, live tokens only — never ranked:</b> ' +
    topCats.map(function (c) {
      var k = D.calibration.by_category[c];
      return esc(c) + ' ' + k.multiple.toFixed(3) + '× (' + k.peers + ' peers)';
    }).join(' · ') + ' · global ' + D.calibration.global_multiple.toFixed(3) + '×';
  $('formula').textContent =
    'implied = TVL × peer multiple (category median mcap/TVL, ' +
    D.calibration.live_peers + ' live peers, winsorised + shrunk) × momentum × maturity × breadth × ownership';

  // ---- Controls ------------------------------------------------------------
  function fillSelect(id, values, allLabel, current) {
    $(id).innerHTML = '<option value="">' + esc(allLabel) + '</option>' + values.map(function (v) {
      return '<option' + (v === current ? ' selected' : '') + '>' + esc(v) + '</option>';
    }).join('');
  }
  fillSelect('cat', [...new Set(D.rows.map(function (r) { return r.category || 'Uncategorised'; }))].sort(),
    'All categories', state.cat);
  fillSelect('chain', [...new Set(D.rows.flatMap(function (r) { return r.chains; }))].sort(),
    'All chains', state.chain);
  $('q').value = state.q; $('sort').value = state.sort;
  $('watch').checked = state.watch; $('minsignal').value = String(state.minSignal);

  function visibleRows() {
    var q = state.q.toLowerCase();
    var rows = D.rows.filter(function (r) {
      if (state.watch && !r.watchlist) return false;
      if (r.signal_score < state.minSignal) return false;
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
      budget: function (r) { return r.farm_budget.total_usd; },
    }[state.sort];
    return rows.sort(function (a, b) { return key(a) - key(b) || a.rank - b.rank; });
  }

  // ---- Board ---------------------------------------------------------------
  function renderBoard() {
    var rows = visibleRows();
    $('count').textContent = rows.length + ' of ' + D.board_size + ' rows';
    $('rows').innerHTML = rows.slice(0, state.shown).map(function (r) {
      var barW = Math.max(2, Math.round(100 * Math.log10(r.implied_value_usd) / Math.log10(maxImplied)));
      return '<tr data-slug="' + esc(r.slug) + '" tabindex="0"' +
        (r.slug === state.selected ? ' class="sel"' : '') + '>' +
        '<td class="rank">' + r.rank + '</td>' +
        '<td><span class="pname">' + esc(r.name) + '</span>' +
        (r.watchlist ? '<span class="tag">watchlist</span>' : '<span class="tag early">early</span>') +
        '<div class="psub">' + esc(r.chains.slice(0, 3).join(' · ') || 'chain unlisted') +
        (r.age_days == null ? '' : ' · ' + r.age_days + 'd no token') + '</div></td>' +
        '<td>' + esc(r.category || 'Uncategorised') + '</td>' +
        '<td class="num">' + money(r.tvl_usd) + '</td>' +
        '<td class="num">' + pctCell(r.change_7d) + '</td>' +
        '<td class="num">' + r.model.peer_multiple.toFixed(3) + '×</td>' +
        '<td class="num"><span class="value">' + money(r.implied_value_usd) + '</span>' +
        '<span class="vbar"><i style="width:' + barW + '%"></i></span></td>' +
        '<td class="num"><span class="signal' + (r.signal_score < 45 ? ' low' : '') + '">' +
        r.signal_score + '</span><span class="conf">conf ' + r.confidence + '</span></td></tr>';
    }).join('') || '<tr><td colspan="8">No protocol matches these filters.</td></tr>';
    $('more').style.display = rows.length > state.shown ? '' : 'none';
    [...$('rows').querySelectorAll('tr[data-slug]')].forEach(function (tr) {
      tr.addEventListener('click', function () { selectRow(tr.dataset.slug); });
      tr.addEventListener('keydown', function (e) {
        if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); selectRow(tr.dataset.slug); }
      });
    });
  }

  // ---- Detail: decomposition, scenarios, priced farm plan ------------------
  function factorBar(label, value, max) {
    var w = Math.max(3, Math.min(100, (value / max) * 100));
    return '<div class="factor"><span>' + esc(label) + '</span>' +
      '<span class="bar"><span class="fill" style="width:' + w + '%"></span></span>' +
      '<output>' + value.toFixed(3) + '×</output></div>';
  }
  function renderDetail() {
    var r = D.rows.find(function (x) { return x.slug === state.selected; }) || D.rows[0];
    if (!r) { $('detail').innerHTML = '<p>No row selected.</p>'; return; }
    var m = r.model, b = r.farm_budget;
    var bandAt = r.bull_usd > r.bear_usd
      ? Math.round(100 * (Math.log(r.implied_value_usd) - Math.log(r.bear_usd)) /
          (Math.log(r.bull_usd) - Math.log(r.bear_usd))) : 50;
    $('detail').innerHTML =
      '<div class="kicker">Rank #' + r.rank + ' · ' + (r.watchlist ? 'watchlist' : 'early radar') +
      ' · signal ' + r.signal_score + '/100 · conf ' + r.confidence + '</div>' +
      '<h2>' + esc(r.name) + '</h2>' +
      '<div class="sub">' + esc(r.category || 'Uncategorised') + ' · ' +
      esc(r.chains.slice(0, 5).join(', ') + (r.chains.length > 5 ? ' +' + (r.chains.length - 5) + ' more' : '') || 'chain unlisted') +
      ' · records no token in the snapshot</div>' +
      '<div class="bigvalue">' + money(r.implied_value_usd) +
      ' <span class="eff">' + r.effective_multiple.toFixed(3) + '× TVL</span></div>' +
      '<div class="sub tight">implied value if it launched into today’s peer market</div>' +
      '<div class="scenarios">' +
      '<div><span>Bear p25</span><b>' + money(r.bear_usd) + '</b></div>' +
      '<div><span>Base median</span><b>' + money(r.implied_value_usd) + '</b></div>' +
      '<div><span>Bull p75</span><b>' + money(r.bull_usd) + '</b></div></div>' +
      '<div class="band"><i style="left:' + bandAt + '%"></i></div>' +
      '<h3>Why this number</h3>' +
      factorBar('Peer multiple', m.peer_multiple, 0.6) +
      factorBar('Momentum (7d)', m.momentum, 1.35) +
      factorBar('Maturity (age)', m.maturity, 1.15) +
      factorBar('Chain breadth', m.breadth, 1.02) +
      factorBar('Ownership', m.ownership, 1.02) +
      '<div class="facts">' +
      '<span>TVL <b>' + money(r.tvl_usd) + '</b></span>' +
      '<span>7d change <b>' + (r.change_7d == null ? 'unreported' : r.change_7d.toFixed(1) + '%') + '</b></span>' +
      '<span>Listed <b>' + esc(r.listed_at || 'unknown') + '</b></span>' +
      '<span>Age <b>' + (r.age_days == null ? 'unknown' : r.age_days + 'd no token') + '</b></span>' +
      '<span>Peers <b>' + m.peer_count + ' live</b></span>' +
      '<span>Chains <b>' + r.chains.length + '</b></span></div>' +
      '<h3>Farm plan — priced before step one</h3>' +
      '<div class="budget">' +
      '<div><span>Capital</span><b>$' + b.capital_usd + '</b></div>' +
      '<div><span>Gas total</span><b>~$' + b.gas_usd + '</b></div>' +
      '<div><span>Hold</span><b>' + b.hold_days + ' days</b></div>' +
      '<div><span>Time</span><b>~' + b.minutes + ' min</b></div></div>' +
      '<ol class="farm">' +
      r.farm_steps.map(function (s) { return '<li>' + esc(s) + '</li>'; }).join('') + '</ol>' +
      '<p class="risk">Risk: no token may ever launch; capital can be lost to exploits, ' +
      'depegs or lock-ups. $' + b.total_usd + ' all-in experiment, not an airdrop promise.' +
      (m.peer_count < 3
        ? ' Confidence ' + r.confidence + ': only ' + m.peer_count + ' live peer(s) in this ' +
          'category, so the multiple leans on the global median — trust the band, not the point.'
        : '') + '</p>';
  }

  // ---- Calibration table + live-token panel --------------------------------
  function renderCalibration() {
    var boardByCat = {};
    D.rows.forEach(function (r) {
      var c = r.category || 'Uncategorised';
      boardByCat[c] = (boardByCat[c] || 0) + 1;
    });
    var cats = Object.keys(D.calibration.by_category)
      .filter(function (c) { return boardByCat[c]; })
      .sort(function (a, b) { return boardByCat[b] - boardByCat[a]; })
      .slice(0, 10);
    $('calibration').innerHTML = cats.map(function (c) {
      var k = D.calibration.by_category[c];
      return '<tr><td>' + esc(c) + '</td><td class="num">' + k.peers + '</td>' +
        '<td class="num">' + k.raw_median.toFixed(3) + '×</td>' +
        '<td class="num"><b>' + k.multiple.toFixed(3) + '×</b></td>' +
        '<td class="num">' + k.p25_multiple.toFixed(3) + '–' + k.p75_multiple.toFixed(3) + '×</td>' +
        '<td>' + boardByCat[c] + ' rows</td></tr>';
    }).join('');
    $('live').innerHTML = D.live.map(function (r) {
      return '<div class="livecard"><b>' + esc(r.name) + '</b>' +
        '<span>' + esc(r.category || 'Uncategorised') + '</span>' +
        '<span>mcap ' + money(r.mcap_usd) + ' · TVL ' + money(r.tvl_usd) + '</span>' +
        '<span class="mult">' + Math.min(r.multiple, 3).toFixed(3) + '× mcap/TVL' +
      (r.multiple > 3 ? ' †winsorised' : '') + '</span></div>';
    }).join('');
  }

  function selectRow(slug) { state.selected = slug; renderBoard(); renderDetail(); }
  function refresh() { state.shown = 50; renderBoard(); }
  $('q').addEventListener('input', function (e) { state.q = e.target.value; refresh(); });
  $('cat').addEventListener('change', function (e) { state.cat = e.target.value; refresh(); });
  $('chain').addEventListener('change', function (e) { state.chain = e.target.value; refresh(); });
  $('sort').addEventListener('change', function (e) { state.sort = e.target.value; refresh(); });
  $('minsignal').addEventListener('change', function (e) { state.minSignal = Number(e.target.value); refresh(); });
  $('watch').addEventListener('change', function (e) { state.watch = e.target.checked; refresh(); });
  $('more').addEventListener('click', function () { state.shown += 50; renderBoard(); });

  renderBoard();
  renderDetail();
  renderCalibration();
  // Deep links: ?view=detail|calibration scrolls that section into view.
  // Deep-link focus views: ?view=detail shows board + full detail;
  // ?view=filtered keeps the filter controls in frame; ?view=calibration
  // scrolls to the calibration and live-token panels.
  var view = params.get('view');
  if (view === 'detail' || view === 'filtered') document.body.classList.add('focus-' + view);
  if (view === 'calibration') {
    requestAnimationFrame(function () {
      window.scrollTo(0, document.querySelector('.panels').offsetTop - 10);
    });
  }
})();
