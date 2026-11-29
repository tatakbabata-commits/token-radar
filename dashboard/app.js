(() => {
  'use strict';

  const get = (id) => document.getElementById(id);
  const radar = window.RADAR;
  if (!radar) {
    get('unavailable').hidden = false;
    return;
  }

  const escapeHtml = (text) => String(text).replace(/[&<>"']/g, (char) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  })[char]);
  const wholeDollars = new Intl.NumberFormat('en-US', {
    style: 'currency', currency: 'USD', maximumFractionDigits: 0,
  });

  function dollars(value) {
    if (value == null) return '—';
    if (value >= 1e9) return `$${(value / 1e9).toFixed(2)}B`;
    if (value >= 1e6) return `$${(value / 1e6).toFixed(1)}M`;
    if (value >= 1e3) return `$${(value / 1e3).toFixed(1)}K`;
    return wholeDollars.format(value);
  }

  function change(value) {
    if (value == null) return '—';
    const sign = value > 0 ? '+' : '';
    const color = value > 0 ? 'gain' : value < 0 ? 'loss' : '';
    return `<span class="${color}">${sign}${value.toFixed(2)}%</span>`;
  }

  const categoryOf = (row) => row.category ?? '(uncategorised)';
  const watchBadge = (row) => row.watchlist ? '<span class="watch">Watchlist</span>' : '';
  const rowsBySlug = new Map(radar.rows.map((row) => [row.slug, row]));
  const rowsBody = get('rows');
  const drawer = get('detail');
  const controls = {
    q: get('search'), cat: get('category'), chain: get('chain'),
    sort: get('sort'), wl: get('watchlist'),
  };
  const sorters = {
    rank: (a, b) => a.rank - b.rank,
    tvl: (a, b) => b.tvl_usd - a.tvl_usd,
    growth: (a, b) => (b.change_7d ?? -Infinity) - (a.change_7d ?? -Infinity),
    age: (a, b) => (b.age_days ?? -1) - (a.age_days ?? -1),
    name: (a, b) => a.name.localeCompare(b.name, 'en', { sensitivity: 'base' }),
  };

  function setOptions(select, values, label) {
    select.add(new Option(label, ''));
    for (const value of values) select.add(new Option(value, value));
  }

  function applyUrl() {
    const params = new URLSearchParams(location.search);
    controls.q.value = params.get('q') ?? '';
    const category = params.get('cat');
    controls.cat.value = radar.categories.includes(category) ? category : '';
    const chain = params.get('chain');
    controls.chain.value = radar.chains.includes(chain) ? chain : '';
    const sort = params.get('sort');
    controls.sort.value = Object.hasOwn(sorters, sort) ? sort : 'rank';
    controls.wl.checked = params.get('wl') === '1';
    renderRows();

    const slug = params.get('slug');
    if (rowsBySlug.has(slug)) openDetail(slug);
    else if (drawer.open) drawer.close();
  }

  function updateUrl() {
    const url = new URL(location.href);
    const active = {
      q: controls.q.value.trim(),
      cat: controls.cat.value,
      chain: controls.chain.value,
      sort: controls.sort.value === 'rank' ? '' : controls.sort.value,
      wl: controls.wl.checked ? '1' : '',
      slug: drawer.open ? drawer.dataset.slug : '',
    };
    for (const [key, value] of Object.entries(active)) {
      if (value) url.searchParams.set(key, value);
      else url.searchParams.delete(key);
    }
    if (url.href === location.href) return;
    try {
      history.replaceState(null, '', url);
    } catch (error) {
      // Some browsers restrict history changes on a local file URL.
      if (error.name !== 'SecurityError') throw error;
    }
  }

  function renderStats() {
    const tracked = radar.rows.filter((row) => row.watchlist).length;
    const stats = [
      ['Protocols ranked', radar.board_size],
      ['Watchlist covered', `${tracked} / ${radar.watchlist_size}`],
      [`At or above ${dollars(radar.floor_usd)} TVL`, radar.above_floor_size],
      ['Market median multiple', `×${radar.global_multiple.toFixed(3)}`],
      ['Snapshot date', radar.as_of],
    ];
    get('stats').innerHTML = stats.map(([label, value]) => `
      <div class="stat"><dt>${escapeHtml(label)}</dt><dd>${escapeHtml(value)}</dd></div>
    `).join('');
    const source = radar.source.split(' ')[0];
    get('provenance').textContent = `${source} sealed snapshot · ${radar.model_version}`;

    const model = radar.model;
    get('method').textContent =
      `Implied value equals TVL × peer multiple × momentum × maturity × chain breadth. ` +
      `Categories with at least ${model.category_min_sample} trading peers use their median market-cap/TVL ratio. ` +
      `Other categories use the median of all ${radar.live_count} peers with a positive market cap and TVL. ` +
      `Multiples range from ×${model.multiple_min} to ×${model.multiple_max}. ` +
      `Momentum applies ${model.growth_weight * 100}% of 7-day TVL change after bounding it to ${model.growth_floor}% through ${model.growth_cap}%. ` +
      `Maturity rises from ×${model.maturity_floor} at first tracking to ×1 at ${model.maturity_days} days, using ${model.unknown_age_days} days when age is unknown. ` +
      `Breadth adds ${model.breadth_per_chain * 100}% per extra chain, up to ${model.breadth_max_chains} extra chains. ` +
      'Each estimate describes a hypothetical launch on the snapshot date.';
  }

  function renderRows() {
    const query = controls.q.value.trim().toLowerCase();
    const category = controls.cat.value;
    const chain = controls.chain.value;
    const watchlistOnly = controls.wl.checked;
    const compare = sorters[controls.sort.value];
    const visible = radar.rows.filter((row) => (
      (!watchlistOnly || row.watchlist)
      && (!category || categoryOf(row) === category)
      && (!chain || row.chains.includes(chain))
      && (!query || row.name.toLowerCase().includes(query) || row.slug.toLowerCase().includes(query))
    )).sort((a, b) => compare(a, b) || a.rank - b.rank);

    get('count').textContent = `${visible.length} of ${radar.board_size} shown`;
    rowsBody.innerHTML = visible.map(boardRow).join('')
      || '<tr><td class="empty" colspan="9">No protocols match these filters.</td></tr>';
  }

  function factorPreview(model) {
    const factors = [
      ['Peers', model.category_multiple, 3],
      ['7d', model.growth_multiplier, 2],
      ['Age', model.maturity_multiplier, 2],
      ['Chains', model.breadth_multiplier, 2],
    ];
    return factors.map(([label, value, digits]) => `<span>${label} ×${value.toFixed(digits)}</span>`).join(' ');
  }

  function boardRow(row) {
    const chains = row.chains.slice(0, 3).join(', ') || '—';
    const more = row.chains.length > 3 ? ` +${row.chains.length - 3}` : '';
    const age = row.age_days === null ? '—' : `${row.age_days}d`;
    return `<tr data-slug="${escapeHtml(row.slug)}">
      <td class="number">${row.rank}</td>
      <td><button type="button" class="protocol-name" aria-haspopup="dialog">${escapeHtml(row.name)}</button>${watchBadge(row)}
        <span class="slug">${escapeHtml(row.slug)}</span></td>
      <td>${escapeHtml(row.category ?? '—')}</td>
      <td class="chains">${escapeHtml(chains)}${more}</td>
      <td class="number">${dollars(row.tvl_usd)}</td>
      <td class="number">${change(row.change_7d)}</td>
      <td class="number">${age}</td>
      <td class="number value">${dollars(row.implied_value_usd)}</td>
      <td class="factors">${factorPreview(row.model)}</td>
    </tr>`;
  }

  function openDetail(slug) {
    const row = rowsBySlug.get(slug);
    if (!row) return;
    const model = row.model;
    const peers = model.multiple_own_category
      ? `Median of ${model.multiple_sample} category peers`
      : `Market median · ${model.multiple_sample} category peers`;
    const age = row.age_days === null ? `${radar.model.unknown_age_days}d assumed` : `${row.age_days}d`;
    const factors = [
      ['Snapshot TVL', wholeDollars.format(row.tvl_usd)],
      ['Peer multiple', `×${model.category_multiple.toFixed(4)} · ${peers}`],
      ['Base value', wholeDollars.format(model.base_value_usd)],
      ['Momentum', `${model.growth_pct.toFixed(2)}% used · ×${model.growth_multiplier.toFixed(4)}`],
      ['Maturity', `${age} · ×${model.maturity_multiplier.toFixed(4)}`],
      ['Breadth', `${row.chains.length} chains · ×${model.breadth_multiplier.toFixed(4)}`],
      ['Implied token value', wholeDollars.format(row.implied_value_usd)],
      ['Observed 7-day TVL change', row.change_7d === null ? 'Unreported' : `${row.change_7d.toFixed(2)}%`],
      ['First tracked', row.listed_at ?? 'Unreported'],
      ['Snapshot token status', 'No token recorded'],
    ];
    get('detail-heading').innerHTML = `
      <h2 id="detail-title">#${row.rank} ${escapeHtml(row.name)}${watchBadge(row)}</h2>
      <p>${escapeHtml(row.slug)} · ${escapeHtml(categoryOf(row))}</p>
      <p>${escapeHtml(row.chains.join(', ') || 'No chain recorded')}</p>`;
    get('detail-content').innerHTML = `
      <section aria-labelledby="value-heading">
        <h3 id="value-heading">Valuation breakdown</h3>
        <dl class="detail-factors">${factors.map(([name, value]) =>
          `<div><dt>${escapeHtml(name)}</dt><dd>${escapeHtml(value)}</dd></div>`).join('')}</dl>
      </section>
      <section aria-labelledby="farm-heading">
        <h3 id="farm-heading">Farm plan</h3>
        <ol>${row.farm_steps.map((step) => `<li>${escapeHtml(step)}</li>`).join('')}</ol>
      </section>`;

    drawer.dataset.slug = row.slug;
    drawer.scrollTop = 0;
    if (!drawer.open) drawer.showModal();
    get('close-detail').focus();
  }

  function renderLive() {
    get('live-rows').innerHTML = radar.live.map((row) => `<tr>
      <td><span class="protocol-name">${escapeHtml(row.name)}</span><span class="slug">${escapeHtml(row.slug)}</span></td>
      <td>${escapeHtml(row.symbol ?? '—')}</td>
      <td>${escapeHtml(row.category ?? '—')}</td>
      <td class="number">${dollars(row.mcap_usd)}</td>
      <td class="number">${dollars(row.tvl_usd)}</td>
      <td class="number">${change(row.change_7d)}</td>
    </tr>`).join('') || '<tr><td class="empty" colspan="6">No trading protocols in this snapshot.</td></tr>';
  }

  setOptions(controls.cat, radar.categories, 'All categories');
  setOptions(controls.chain, radar.chains, 'All chains');
  renderStats();
  renderLive();
  get('dashboard').hidden = false;
  applyUrl();

  function onFilter() {
    renderRows();
    updateUrl();
  }

  controls.q.addEventListener('input', onFilter);
  for (const control of [controls.cat, controls.chain, controls.sort, controls.wl]) {
    control.addEventListener('change', onFilter);
  }
  rowsBody.addEventListener('click', (event) => {
    const row = event.target.closest('tr[data-slug]');
    if (!row) return;
    row.querySelector('button').focus({ preventScroll: true });
    openDetail(row.dataset.slug);
    updateUrl();
  });
  drawer.addEventListener('close', updateUrl);
  window.addEventListener('popstate', applyUrl);
})();
