// Token Radar dashboard (radar-3). Reads window.RADAR (written beside dashboard/ by main.ts):
// the ranked board, the 758-protocol accounting funnel, the held-out validation the model was
// chosen by, and a detail drawer per protocol with its uncertainty band, nearest tokenised
// comps, maturity-odds index and costed farm plan. The drawer recomputes implied value with
// the same size-curve arithmetic lib/model.ts runs, so page and board.json cannot drift.
(function () {
  'use strict';

  var DATA = window.RADAR;
  if (!DATA) return;
  var app = document.getElementById('board');
  var state = { q: '', category: 'all', chain: 'all', wl: false, tab: 'pre-token', sort: 'implied', dir: -1, selected: null };

  var usd = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 0 });
  function fmtUsd(n) {
    if (n === null || n === undefined || !isFinite(n)) return 'n/a';
    if (Math.abs(n) >= 1e9) return '$' + (n / 1e9).toFixed(2) + 'B';
    if (Math.abs(n) >= 1e6) return '$' + (n / 1e6).toFixed(1) + 'M';
    if (Math.abs(n) >= 1e3) return '$' + Math.round(n / 1e3) + 'K';
    return usd.format(n);
  }
  function fmtPct(n) {
    if (n === null || n === undefined || !isFinite(n)) return 'n/a';
    return (n > 0 ? '+' : '') + n.toFixed(2) + '%';
  }
  function fmtAge(days) {
    if (days === null || days === undefined) return 'unknown';
    if (days >= 365) return (days / 365).toFixed(1) + 'y';
    return Math.max(0, Math.round(days)) + 'd';
  }
  // The radar-3 size curve, recomputed in the page from the coefficients data.js carries:
  // log10(implied) = intercept + slope*log10(TVL) + growth_coef*clamped 7d growth + category offset.
  function impliedOf(row) {
    var c = DATA.coefficients;
    var growth = Math.min(120, Math.max(-60, row.change_7d === null || row.change_7d === undefined ? 0 : row.change_7d)) / 100;
    var logImplied = c.intercept + c.size_slope * Math.log10(Math.max(1, row.tvl_usd)) + c.growth_coef * growth + row.category_offset;
    return Math.max(1, Math.round(Math.pow(10, logImplied)));
  }
  function fmtOdds(n) { return Math.round(n * 100) + '%'; }

  function el(tag, attrs) {
    var node = document.createElement(tag);
    if (attrs) {
      Object.keys(attrs).forEach(function (k) {
        if (k === 'class') node.className = attrs[k];
        else if (k === 'text') node.textContent = attrs[k];
        else if (k.slice(0, 2) === 'on') node.addEventListener(k.slice(2), attrs[k]);
        else if (attrs[k] !== null && attrs[k] !== undefined) node.setAttribute(k, attrs[k]);
      });
    }
    for (var i = 2; i < arguments.length; i++) {
      var child = arguments[i];
      if (child === null || child === undefined) continue;
      if (Array.isArray(child)) child.forEach(function (c) { if (c) node.appendChild(c); });
      else if (typeof child === 'string') node.appendChild(document.createTextNode(child));
      else node.appendChild(child);
    }
    return node;
  }

  function readHash() {
    var hash = window.location.hash.replace(/^#/, '');
    if (!hash) return;
    var params = new URLSearchParams(hash);
    if (params.get('q')) state.q = params.get('q');
    if (params.get('p')) state.selected = params.get('p');
    if (params.get('category')) state.category = params.get('category');
    if (params.get('chain')) state.chain = params.get('chain');
    if (params.get('wl') === '1') state.wl = true;
  }
  function writeHash() {
    var params = new URLSearchParams();
    if (state.q) params.set('q', state.q);
    if (state.category !== 'all') params.set('category', state.category);
    if (state.chain !== 'all') params.set('chain', state.chain);
    if (state.wl) params.set('wl', '1');
    if (state.selected) params.set('p', state.selected);
    var next = params.toString();
    if (next) window.history.replaceState(null, '', '#' + next);
    else window.history.replaceState(null, '', window.location.pathname + window.location.search);
  }

  function rows() {
    var q = state.q.trim().toLowerCase();
    return DATA.rows.filter(function (r) {
      if (state.wl && !r.watchlist) return false;
      if (state.category !== 'all' && (r.category || 'Other') !== state.category) return false;
      if (state.chain !== 'all' && (r.chains || []).indexOf(state.chain) < 0) return false;
      if (!q) return true;
      var hay = [r.name, r.slug, r.category, (r.chains || []).join(' ')].join(' ').toLowerCase();
      return hay.indexOf(q) >= 0;
    });
  }
  function sortedRows(list) {
    var key = state.sort;
    return list.slice().sort(function (a, b) {
      var av, bv;
      if (key === 'name') { av = a.name.toLowerCase(); bv = b.name.toLowerCase(); }
      else if (key === 'tvl') { av = a.tvl_usd; bv = b.tvl_usd; }
      else if (key === 'growth') { av = a.change_7d === null ? -Infinity : a.change_7d; bv = b.change_7d === null ? -Infinity : b.change_7d; }
      else if (key === 'age') { av = a.age_days === null ? Infinity : a.age_days; bv = b.age_days === null ? Infinity : b.age_days; }
      else if (key === 'multiple') { av = a.implied_multiple; bv = b.implied_multiple; }
      else if (key === 'odds') { av = a.maturity_odds; bv = b.maturity_odds; }
      else if (key === 'cost') { av = a.farm_budget.total_cost_usd; bv = b.farm_budget.total_cost_usd; }
      else { av = a.implied_value_usd; bv = b.implied_value_usd; }
      if (av < bv) return -state.dir;
      if (av > bv) return state.dir;
      return a.slug < b.slug ? -1 : a.slug > b.slug ? 1 : 0;
    });
  }

  function header() {
    return el('header', { class: 'top' },
      el('div', { class: 'brand' },
        el('span', { class: 'rings', 'aria-hidden': 'true' }, el('i'), el('i'), el('i')),
        el('span', { class: 'brand-name', text: 'Token Radar' })
      ),
      el('div', { class: 'top-meta' },
        el('span', null, 'Snapshot ', el('b', { text: DATA.as_of })),
        el('span', null, 'Source ', el('b', { text: 'DefiLlama protocol index' })),
        el('span', null, 'Model ', el('b', { text: DATA.model_version }))
      )
    );
  }

  function lede() {
    var a = DATA.accounting;
    var v = DATA.validation;
    return el('section', { class: 'lede' },
      el('div', null,
        el('h1', { text: 'Pre-token protocols priced by a size curve the market itself fitted' }),
        el('p', null,
          'All ', el('b', { text: a.total + ' snapshot protocols' }), ' are accounted for below. ',
          'Each pre-token row is priced by a Huber-robust log-log curve of market cap on TVL, fit on the ',
          el('b', { text: v.peers + ' tokenised peers' }),
          ' in the same snapshot, with seven-day growth and a heavily shrunk category offset. ',
          'Held out in 5 folds, this model predicts real market caps at log-RMSE ',
          el('b', { text: v.radar3_log_rmse.toFixed(4) }),
          ' against ', el('b', { text: v.radar2_log_rmse.toFixed(4) }),
          ' for the flat category-median model it replaced. Implied value is a median-style claim with a stated band, not a prediction that a token will come.'
        ),
        el('div', { class: 'funnel', 'aria-label': 'Accounting for every snapshot protocol' },
          el('span', null, el('b', { text: String(a.total) }), ' in snapshot'),
          el('span', null, el('b', { text: String(a.token_recorded) }), ' record a token'),
          el('span', null, el('b', { text: String(a.pre_token) }), ' record none'),
          el('span', null, el('b', { text: String(a.excluded_products) }), ' wrapped / staked / bridged / CEX products set aside'),
          el('span', { class: 'hot' }, el('b', { text: String(a.board) }), ' ranked: ' + a.watchlist + ' watchlist + ' + a.early + ' early')
        )
      ),
      el('div', { class: 'facts' },
        el('div', { class: 'fact' }, el('span', { text: 'Watchlist covered' }), el('b', null, el('em', { text: String(DATA.watchlist_size) }), ' / ' + DATA.watchlist_size)),
        el('div', { class: 'fact' }, el('span', { text: 'Pre-token rows ranked' }), el('b', { text: String(DATA.board_size) })),
        el('div', { class: 'fact' }, el('span', { text: 'Held-out log-RMSE, radar-3 vs radar-2' }), el('b', { text: v.radar3_log_rmse.toFixed(3) + ' vs ' + v.radar2_log_rmse.toFixed(3) })),
        el('div', { class: 'fact' }, el('span', { text: 'Maturity-odds AUC (held out)' }), el('b', { text: v.odds_auc.toFixed(3) }))
      )
    );
  }

  function controls() {
    var categories = Array.from(new Set(DATA.rows.map(function (r) { return r.category || 'Other'; }))).sort();
    var chainCounts = {};
    DATA.rows.forEach(function (r) { (r.chains || []).forEach(function (c) { chainCounts[c] = (chainCounts[c] || 0) + 1; }); });
    var chains = Object.keys(chainCounts).sort(function (a, b) { return chainCounts[b] - chainCounts[a] || (a < b ? -1 : 1); });
    var search = el('input', { type: 'search', id: 'q', placeholder: 'Search name, category or chain', value: state.q, 'aria-label': 'Search the board' });
    search.addEventListener('input', function () { state.q = search.value; writeHash(); render(); });
    var catSelect = el('select', { id: 'category', 'aria-label': 'Filter by category' },
      el('option', { value: 'all', text: 'All categories' }),
      categories.map(function (c) { return el('option', { value: c, text: c, selected: c === state.category ? 'selected' : null }); })
    );
    catSelect.addEventListener('change', function () { state.category = catSelect.value; writeHash(); render(); });
    var chainSelect = el('select', { id: 'chain', 'aria-label': 'Filter by chain' },
      el('option', { value: 'all', text: 'All chains' }),
      chains.map(function (c) { return el('option', { value: c, text: c + ' (' + chainCounts[c] + ')', selected: c === state.chain ? 'selected' : null }); })
    );
    chainSelect.addEventListener('change', function () { state.chain = chainSelect.value; writeHash(); render(); });
    var wl = el('button', {
      type: 'button', class: 'toggle', 'aria-pressed': state.wl ? 'true' : 'false', text: 'Watchlist only',
      onclick: function () { state.wl = !state.wl; writeHash(); render(); }
    });
    var pre = el('button', { type: 'button', 'aria-pressed': state.tab === 'pre-token' ? 'true' : 'false', text: 'Pre-token', onclick: function () { state.tab = 'pre-token'; render(); } });
    var live = el('button', { type: 'button', 'aria-pressed': state.tab === 'live' ? 'true' : 'false', text: 'Live token', onclick: function () { state.tab = 'live'; render(); } });
    return el('div', { class: 'controls' },
      el('div', { class: 'field' }, el('label', { for: 'q', text: 'Search' }), search),
      el('div', { class: 'field' }, el('label', { for: 'category', text: 'Category' }), catSelect),
      el('div', { class: 'field' }, el('label', { for: 'chain', text: 'Chain' }), chainSelect),
      el('div', { class: 'field' }, el('span', { class: 'sub', text: 'Coverage' }), wl),
      el('div', { class: 'field' }, el('span', { class: 'sub', text: 'Token status' }), el('div', { class: 'tabs' }, pre, live)),
      el('span', { class: 'count', text: state.tab === 'pre-token' ? rows().length + ' of ' + DATA.board_size + ' rows' : DATA.live.length + ' live-token protocols' })
    );
  }

  function sortHeader(key, label) {
    return el('th', { scope: 'col' },
      el('button', { type: 'button', onclick: function () { if (state.sort === key) state.dir = -state.dir; else { state.sort = key; state.dir = -1; } render(); } },
        label,
        state.sort === key ? el('span', { 'aria-hidden': 'true', text: state.dir < 0 ? ' \u25bc' : ' \u25b2' }) : null
      )
    );
  }

  function boardTable() {
    var list = sortedRows(rows());
    if (list.length === 0) {
      return el('div', { class: 'panel' }, el('div', { class: 'empty' },
        el('h2', { text: 'Nothing on the radar matches that filter' }),
        el('p', { text: 'Clear the search or widen the category, chain and coverage filters to see the board again.' }),
        el('button', { class: 'button primary', type: 'button', text: 'Clear filters', onclick: function () { state.q = ''; state.category = 'all'; state.chain = 'all'; state.wl = false; writeHash(); render(); } })
      ));
    }
    var max = 0;
    list.forEach(function (r) { if (r.implied_value_usd > max) max = r.implied_value_usd; });
    max = max || 1;
    var tbody = el('tbody');
    list.forEach(function (r) {
      var growthClass = r.change_7d === null ? '' : r.change_7d >= 0 ? 'pos' : 'neg';
      var tr = el('tr', {
        'data-selected': state.selected === r.slug ? 'true' : 'false',
        tabindex: '0',
        onclick: function () { openDetail(r.slug); },
        onkeydown: function (e) { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); openDetail(r.slug); } }
      },
        el('td', null, el('span', { class: 'rank' + (r.rank <= 3 ? ' top' : ''), text: String(r.rank) })),
        el('td', null, el('div', { class: 'name' },
          el('b', { text: r.name }),
          el('span', { class: 'sub', text: (r.category || 'Other') + ' \u00b7 ' + (r.chains && r.chains.length ? r.chains.slice(0, 3).join(', ') : 'an unnamed chain') })
        )),
        el('td', { class: 'num', text: fmtUsd(r.tvl_usd) }),
        el('td', { class: 'num ' + growthClass, text: fmtPct(r.change_7d) }),
        el('td', { class: 'num', text: fmtAge(r.age_days) }),
        el('td', { class: 'num mult', text: r.implied_multiple.toFixed(2) + '\u00d7' }),
        el('td', null, el('div', { class: 'implied' },
          el('div', { class: 'bar', 'aria-hidden': 'true' }, el('i', { style: 'width:' + Math.max(3, Math.round((r.implied_value_usd / max) * 100)) + '%' })),
          el('span', null, el('span', { class: 'num', text: fmtUsd(r.implied_value_usd) }),
            el('span', { class: 'sub band', text: fmtUsd(r.implied_low_usd) + '\u2013' + fmtUsd(r.implied_high_usd) }))
        )),
        el('td', { class: 'num', text: fmtOdds(r.maturity_odds) }),
        el('td', { class: 'num mult', text: '$' + r.farm_budget.total_cost_usd }),
        el('td', null, r.watchlist
          ? el('span', { class: 'tag wl', text: 'watchlist \u00b7 no token' })
          : el('span', { class: 'tag', text: 'early \u00b7 no token' }))
      );
      tbody.appendChild(tr);
    });
    return el('div', { class: 'panel' },
      el('div', { class: 'table-wrap' },
        el('table', null,
          el('caption', { text: 'Pre-token protocols ranked by implied value. Select any row for its model breakdown and farm plan.' }),
          el('thead', null, el('tr', null,
            sortHeader('implied', 'Rank'),
            sortHeader('name', 'Protocol'),
            sortHeader('tvl', 'TVL'),
            sortHeader('growth', '7d'),
            sortHeader('age', 'Age'),
            sortHeader('multiple', 'Impl. \u00d7'),
            sortHeader('implied', 'Implied value (band)'),
            sortHeader('odds', 'Maturity odds'),
            sortHeader('cost', 'Farm cost'),
            el('th', { scope: 'col', text: 'Status' })
          )),
          tbody
        )
      )
    );
  }

  function liveTable() {
    var tbody = el('tbody');
    DATA.live.forEach(function (r) {
      tbody.appendChild(el('tr', null,
        el('td', null, el('span', { class: 'tag', text: 'live' })),
        el('td', null, el('div', { class: 'name' }, el('b', { text: r.name }), el('span', { class: 'sub', text: (r.category || 'Other') + ' \u00b7 ' + (r.chains && r.chains.length ? r.chains.slice(0, 3).join(', ') : 'an unnamed chain') }))),
        el('td', { class: 'num', text: fmtUsd(r.tvl_usd) }),
        el('td', { class: 'num ' + (r.change_7d !== null && r.change_7d >= 0 ? 'pos' : 'neg'), text: fmtPct(r.change_7d) }),
        el('td', { class: 'num', text: fmtUsd(r.mcap_usd) }),
        el('td', { class: 'num mult', text: r.tvl_usd > 0 && r.mcap_usd ? (r.mcap_usd / r.tvl_usd).toFixed(2) + '\u00d7' : 'n/a' })
      ));
    });
    return el('div', { class: 'panel' },
      el('div', { class: 'table-wrap' },
        el('table', null,
          el('caption', { text: 'Already trading: these protocols are the radar\u2019s evidence, not its subjects. Their real market caps are what the category multiples are read from.' }),
          el('thead', null, el('tr', null, el('th', { scope: 'col', text: 'Status' }), el('th', { scope: 'col', text: 'Protocol' }), el('th', { scope: 'col', text: 'TVL' }), el('th', { scope: 'col', text: '7d' }), el('th', { scope: 'col', text: 'Market cap' }), el('th', { scope: 'col', text: 'Mcap \u00d7 TVL' }))),
          tbody
        )
      )
    );
  }

  function modelPanel() {
    var c = DATA.coefficients;
    var v = DATA.validation;
    return el('section', { class: 'panel model' },
      el('h2', { text: 'How an implied value is priced — and how we know it beats the old model' }),
      el('div', { class: 'formula', text: 'log10(implied) = ' + c.intercept.toFixed(4) + ' + ' + c.size_slope.toFixed(4) + ' \u00d7 log10(TVL) ' + (c.growth_coef < 0 ? '\u2212 ' : '+ ') + Math.abs(c.growth_coef).toFixed(4) + ' \u00d7 clamp(7d growth, \u221260, 120)/100 + category offset (shrunk, k=' + c.category_shrink_k + ')' }),
      el('p', null,
        el('b', { text: 'Size curve, not a flat multiple. ' }),
        'Market-cap-to-TVL falls as TVL grows, so a flat category multiple overprices the giants and underprices the small. The curve is fit by Huber-robust regression on the ' + v.peers + ' tokenised peers in this snapshot; growth enters with its fitted sign (a fresh TVL spike trades at a lower multiple here, not a higher one), and category speaks only through a heavily shrunk residual offset.'
      ),
      el('div', { class: 'valid' },
        el('div', null, el('span', { text: 'Held-out log-RMSE (5 folds, real mcaps)' }), el('b', { text: 'radar-3 ' + v.radar3_log_rmse.toFixed(4) + '  vs  radar-2 ' + v.radar2_log_rmse.toFixed(4) })),
        el('div', null, el('span', { text: 'Held-out log-MAE' }), el('b', { text: 'radar-3 ' + v.radar3_log_mae.toFixed(4) + '  vs  radar-2 ' + v.radar2_log_mae.toFixed(4) })),
        el('div', null, el('span', { text: 'Maturity-odds index, held out' }), el('b', { text: 'AUC ' + v.odds_auc.toFixed(3) + ' \u00b7 Brier ' + v.odds_brier.toFixed(3) + ' over ' + v.odds_universe + ' rankable protocols' })),
        el('div', null, el('span', { text: 'Implied band' }), el('b', { text: 'peer residual quartiles ' + v.residual_q25.toFixed(2) + ' to +' + v.residual_q75.toFixed(2) + ' in log10' }))
      ),
      el('p', null,
        el('b', { text: 'Maturity odds, honestly labelled. ' }),
        'A logistic index over size, growth, age and chain count: how tokenised protocols that look like this one already are. It is peer prevalence, never a claim about whether or when this protocol issues a token. Age lives here, where held-out evidence says it belongs, instead of being forced into the price.'
      ),
      el('p', null,
        el('b', { text: 'Costed farm plans. ' }),
        'Every row totals its own plan: capital sized by TVL band, gas priced by chain class (Ethereum mainnet apart from L2s), a weekly cadence, three budget tiers and an exit rule. The Farm cost column is capital plus all gas over the hold.'
      )
    );
  }

  var dialog = el('dialog', { class: 'detail', id: 'detail', 'aria-labelledby': 'detail-title' });
  dialog.addEventListener('close', function () { state.selected = null; writeHash(); });

  function openDetail(slug) {
    var row = DATA.rows.filter(function (r) { return r.slug === slug; })[0];
    if (!row) return;
    state.selected = slug;
    writeHash();
    dialog.textContent = '';
    dialog.appendChild(el('div', { class: 'detail-head' },
      el('div', null,
        el('span', { class: 'brand-name', text: 'Rank ' + row.rank + ' of ' + DATA.board_size + (row.watchlist ? ' \u00b7 watchlist' : ' \u00b7 early find') }),
        el('h2', { id: 'detail-title', text: row.name }),
        el('p', { class: 'sub', text: (row.category || 'Other') + ' on ' + (row.chains && row.chains.length ? row.chains.join(', ') : 'an unnamed chain') + ' \u00b7 first tracked ' + (row.listed_at || 'on an unrecorded date') })
      ),
      el('button', { class: 'close', type: 'button', 'aria-label': 'Close details', text: 'Close', onclick: function () { dialog.close(); } })
    ));
    var recomputed = impliedOf(row);
    var c = DATA.coefficients;
    dialog.appendChild(el('section', { class: 'detail-section' },
      el('h3', { text: 'Implied value, step by step' }),
      el('div', { class: 'equation' },
        el('div', null, el('span', { text: 'TVL' }), el('b', { text: fmtUsd(row.tvl_usd) })),
        el('div', null, el('span', { text: 'Size curve ' + c.intercept.toFixed(3) + ' + ' + c.size_slope.toFixed(3) + ' \u00d7 log10(TVL)' }), el('b', { text: fmtUsd(Math.pow(10, c.intercept + c.size_slope * Math.log10(Math.max(1, row.tvl_usd)))) })),
        el('div', null, el('span', { text: 'Seven-day growth ' + fmtPct(row.change_7d) + ' (coef ' + c.growth_coef.toFixed(3) + ')' }), el('b', { text: (row.category_offset >= 0 ? '+' : '') + row.category_offset.toFixed(3) + ' cat. offset' })),
        el('div', null, el('span', { text: 'Category ' + (row.category || 'uncategorised') + ', ' + row.category_peers + ' tokenised peers, median ' + row.category_median_multiple.toFixed(2) + '\u00d7' }), el('b', { text: row.implied_multiple.toFixed(2) + '\u00d7 implied' })),
        el('div', { class: 'total' }, el('span', { text: 'Implied value (median claim)' }), el('b', { text: fmtUsd(row.implied_value_usd) })),
        el('div', null, el('span', { text: 'Band, peer residual quartiles' }), el('b', { text: fmtUsd(row.implied_low_usd) + ' \u2013 ' + fmtUsd(row.implied_high_usd) })),
        el('div', null, el('span', { text: 'Maturity odds (peer prevalence, age ' + fmtAge(row.age_days) + ')' }), el('b', { text: fmtOdds(row.maturity_odds) })),
        el('div', null, el('span', { text: 'Farm budget: $' + row.farm_budget.capital_usd + ' capital + $' + row.farm_budget.gas_usd + ' gas / ' + row.farm_budget.weeks + ' weeks' }), el('b', { text: '$' + row.farm_budget.total_cost_usd + ' total' }))
      ),
      el('p', { class: 'sub', text: 'Model ' + DATA.model_version + '. This page recomputes the row as ' + fmtUsd(recomputed) + (Math.abs(recomputed - row.implied_value_usd) <= 1 ? ' \u2014 the same number board.json carries.' : ' \u2014 which differs from the board, so the data would be stale.') + ' A median claim about what a token would be worth at this record, with the spread the market itself shows; not a promise that one is issued.' })
    ));
    dialog.appendChild(el('section', { class: 'detail-section' },
      el('h3', { text: 'Nearest tokenised comps' }),
      el('div', { class: 'equation' }, row.peer_comps.map(function (q) {
        return el('div', null,
          el('span', { text: q.name + ' (' + (q.category || 'Other') + ', TVL ' + fmtUsd(q.tvl_usd) + ')' }),
          el('b', { text: fmtUsd(q.mcap_usd) + ' \u00b7 ' + q.ratio.toFixed(2) + '\u00d7' }));
      }))
    ));
    dialog.appendChild(el('section', { class: 'detail-section' },
      el('h3', { text: 'Farm plan' }),
      el('ol', { class: 'steps' }, row.farm_steps.map(function (s) {
        var at = s.indexOf(' Cost: ');
        var action = at >= 0 ? s.slice(0, at) : s;
        var tail = at >= 0 ? s.slice(at + 1) : '';
        return el('li', null, el('b', { text: action }), el('span', { class: 'cost', text: tail }));
      }))
    ));
    if (typeof dialog.showModal === 'function') {
      if (!dialog.open) dialog.showModal();
    } else {
      dialog.setAttribute('open', '');
    }
  }

  function render() {
    app.textContent = '';
    var shell = el('div', { class: 'shell' });
    shell.appendChild(header());
    shell.appendChild(lede());
    shell.appendChild(controls());
    shell.appendChild(state.tab === 'pre-token' ? boardTable() : liveTable());
    if (state.tab === 'pre-token') shell.appendChild(modelPanel());
    app.appendChild(shell);
    app.setAttribute('aria-busy', 'false');
    if (!dialog.isConnected) app.appendChild(dialog);
    if (state.selected) openDetail(state.selected);
  }

  readHash();
  render();
  window.addEventListener('keydown', function (e) {
    if (e.key === 'Escape' && dialog.open) dialog.close();
  });
})();
