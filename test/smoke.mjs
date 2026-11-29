import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, readdirSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildDossier } from '../vendor/makefun-board.ts';

const root = fileURLToPath(new URL('../', import.meta.url));
const kitInput = join(root, '..', 'kit-token-radar-fresh', 'token-radar-01-kit', 'input', 'snapshot.json');
const input = resolve(process.argv[2] ?? kitInput);
const snapshot = JSON.parse(readFileSync(input, 'utf8'));
const temp = mkdtempSync(join(tmpdir(), 'token-radar-smoke-'));

function run(args, outputDirectory) {
  execFileSync(process.execPath, ['main.ts', ...args], {
    cwd: root,
    env: { ...process.env, MAKEFUN_OUTPUT_DIR: outputDirectory },
    stdio: 'inherit',
  });
}

function checkBoard(out) {
  const json = readFileSync(join(out, 'board.json'));
  assert.ok(json.length <= 8 * 1024 * 1024, 'board byte cap');
  const { rows } = JSON.parse(json);
  assert.equal(rows.length, 198, 'ranked universe size');
  assert.equal(snapshot.watchlist.length, 40, 'sealed watchlist size');

  const bySlug = new Map(rows.map((row) => [row.slug, row]));
  assert.equal(bySlug.size, rows.length, 'distinct slugs');
  for (const slug of snapshot.watchlist) assert.equal(bySlug.get(slug)?.watchlist, true, slug);

  const protocols = new Map(snapshot.protocols.map((protocol) => [protocol.slug, protocol]));
  const watchlist = new Set(snapshot.watchlist);
  for (const [index, row] of rows.entries()) {
    const protocol = protocols.get(row.slug);
    assert.ok(protocol && row.name.trim() && /^\S{1,128}$/.test(row.slug), row.slug);
    assert.ok([protocol.mcap_usd, protocol.gecko_id, protocol.symbol].every((field) => field === null), row.slug);
    assert.equal(row.watchlist, watchlist.has(row.slug), row.slug);
    assert.equal(row.rank, index + 1, row.slug);
    assert.ok(Number.isSafeInteger(row.implied_value_usd) && row.implied_value_usd >= 1 && row.implied_value_usd <= 1e14, row.slug);
    const previous = rows[index - 1];
    if (previous) {
      assert.ok(previous.implied_value_usd >= row.implied_value_usd, row.slug);
      if (previous.implied_value_usd === row.implied_value_usd) assert.ok(previous.slug < row.slug, row.slug);
    }

    const model = row.model;
    assert.ok(model.category_multiple >= 0.03 && model.category_multiple <= 1.5, row.slug);
    assert.equal(model.base_value_usd, protocol.tvl_usd * model.category_multiple, row.slug);
    const value = Math.round(model.base_value_usd * model.growth_multiplier * model.maturity_multiplier * model.breadth_multiplier);
    assert.equal(row.implied_value_usd, Math.max(1, value), row.slug);

    assert.equal(row.farm_steps.length, 6, row.slug);
    assert.ok(row.farm_steps.every((step) => (
      typeof step === 'string' && step.trim().length >= 20 && step.trim().length <= 600
      && step.includes('Cost: ') && step.includes('Time: ')
    )), row.slug);
    assert.ok(row.farm_steps.some((step) => /\bCost: [^.]*\$\d+(?:\.\d{2})?\b/.test(step)), `${row.slug} has a USD cost estimate`);
    assert.ok(row.farm_steps.some((step) => /\bTime: \d+ (?:minutes per week|weeks)\b/.test(step)), `${row.slug} has a recurring time estimate`);
  }
  assert.ok(rows[0].implied_value_usd > rows.at(-1).implied_value_usd, 'implied values vary');
  console.log(`PASS  Board: ${rows.length} ranked rows, ${watchlist.size}/${watchlist.size} watchlist coverage, ordered integer values, six farm steps per row with cost and time estimates`);
  return rows;
}

function checkDashboard(out, rows) {
  const dashboard = join(out, 'dashboard');
  const files = readdirSync(dashboard);
  const size = files.reduce((total, name) => total + statSync(join(dashboard, name)).size, 0);
  assert.deepEqual(files, ['app.css', 'app.js', 'index.html']);
  assert.ok(size <= 60_000, 'dashboard source byte cap');
  for (const name of files) {
    const source = readFileSync(join(dashboard, name), 'utf8');
    assert.doesNotMatch(source, /https?:\/\//i, name);
    assert.deepEqual(source, readFileSync(join(root, 'dashboard', name), 'utf8'), name);
  }

  const html = readFileSync(join(dashboard, 'index.html'), 'utf8');
  assert.match(html, /href="app\.css"/);
  assert.match(html, /src="\.\.\/data\.js"[\s\S]*src="app\.js"/);
  const data = readFileSync(join(out, 'data.js'), 'utf8').match(/^window\.RADAR=(.*);\n$/);
  assert.ok(data, 'data.js assigns the radar dataset');
  const radar = JSON.parse(data[1]);
  assert.deepEqual(radar.rows, rows, 'the dashboard shows the board and its farm plans');
  assert.equal(radar.live.length, 24);
  const ranked = new Set(rows.map((row) => row.slug));
  assert.ok(radar.live.every((row, index) => !ranked.has(row.slug) && (
    index === 0 || (radar.live[index - 1].mcap_usd ?? 0) >= (row.mcap_usd ?? 0)
  )), 'trading protocols are separate and ordered by market cap');
  console.log(`PASS  Dashboard: ${size} bytes, local assets, matching data and trading comparisons`);
}

function checkDossier(out) {
  const screenshots = join(out, 'screenshots');
  const names = readdirSync(screenshots).filter((name) => !name.startsWith('.'));
  assert.ok(names.length >= 3 && names.length <= 4, 'screenshot count');
  const pngSignature = Buffer.from('89504e470d0a1a0a', 'hex');
  for (const name of names) {
    const image = readFileSync(join(screenshots, name));
    assert.deepEqual(image, readFileSync(join(root, 'screenshots', name)), name);
    assert.ok(image.length <= 512 * 1024, name);
    if (image.subarray(0, 8).equals(pngSignature)) {
      assert.equal(image.toString('ascii', 12, 16), 'IHDR', name);
      const width = image.readUInt32BE(16);
      const height = image.readUInt32BE(20);
      assert.ok(Math.min(width, height) >= 800 && Math.max(width, height) <= 1440, name);
      assert.equal(image.toString('ascii', image.length - 8, image.length - 4), 'IEND', name);
    } else {
      assert.equal(image.readUInt16BE(0), 0xffd8, name);
      assert.equal(image.readUInt16BE(image.length - 2), 0xffd9, name);
    }
  }

  const dossier = readFileSync(join(out, 'dossier.json'));
  assert.ok(dossier.length <= 1_500_000, 'dossier byte cap');
  assert.deepEqual(dossier, Buffer.from(buildDossier(out, { text_max_bytes: 65_536 })));
  const vendor = readFileSync(join(root, 'vendor', 'makefun-board.ts'));
  const checksum = createHash('sha256').update(vendor).digest('hex');
  assert.equal(checksum, '9ca51b6e5cd84fe46cb0efa61e2ea99365a1fb0e21f2b75e6007f977f0dc326e');
  console.log(`PASS  Dossier: ${dossier.length} bytes, rebuild matches, ${names.length} screenshots, kit vendor checksum matches`);
}

try {
  const first = join(temp, 'first');
  const second = join(temp, 'second');
  run(['--input', input], first);
  const alternateInput = basename(input) === 'snapshot.json' ? dirname(input) : input;
  run([`--input=${alternateInput}`, '--output', second], join(temp, 'unused'));

  for (const name of ['board.json', 'data.js', 'dossier.json']) {
    assert.deepEqual(readFileSync(join(first, name)), readFileSync(join(second, name)), name);
  }
  console.log('PASS  Determinism: board.json, data.js and dossier.json match across both runs');

  checkDashboard(first, checkBoard(first));
  checkDossier(first);
} finally {
  rmSync(temp, { recursive: true, force: true });
}
