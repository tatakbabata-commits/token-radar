import { copyFileSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { boardIssue, buildRadar, dataScript, parseSnapshot } from './lib/model.ts';
import { buildDossier } from './vendor/makefun-board.ts';

const root = fileURLToPath(new URL('.', import.meta.url));
const DOSSIER_CAPS = {
  text_max_bytes: 65_536,
  screenshots: { max: 4, max_bytes: 524_288 },
  dashboard: { max_files: 400, max_bytes: 4_194_304 },
};
const IMAGE_NAME = /^[A-Za-z0-9_][A-Za-z0-9._-]{0,127}$/;

function option(name: string, fallback: string): string {
  const flag = `--${name}`;
  const args = process.argv.slice(2);
  const index = args.indexOf(flag);
  if (index !== -1 && args[index + 1] && !args[index + 1].startsWith('--')) {
    return args[index + 1];
  }
  const inline = args.find((arg) => arg.startsWith(`${flag}=`));
  return inline === undefined ? fallback : inline.slice(flag.length + 1);
}

function assetNames(directory: string): string[] {
  const source = join(root, directory);
  return readdirSync(source).filter((name) => !name.startsWith('.') && statSync(join(source, name)).isFile()).sort();
}

function copyAssets(out: string, directory: string, names: string[]) {
  const target = join(out, directory);
  mkdirSync(target, { recursive: true });
  for (const name of names) {
    copyFileSync(join(root, directory, name), join(target, name));
  }
}

function run() {
  // The sealed container mounts /input and /output. Local runs can override either.
  const input = option('input', '/input');
  const inputFile = input.endsWith('.json') ? input : join(input, 'snapshot.json');
  const out = option('output', process.env.MAKEFUN_OUTPUT_DIR ?? '/output');
  let snapshotText: string;
  try {
    snapshotText = readFileSync(inputFile, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    process.stderr.write(`token radar: no snapshot at ${inputFile}. Pass --input <snapshot.json|directory> or mount /input.\n`);
    process.exitCode = 2;
    return;
  }

  const snapshot = parseSnapshot(snapshotText);
  const { board, radar } = buildRadar(snapshot);
  const issue = boardIssue(board, snapshot);
  if (issue) throw new Error(issue);

  const pages = assetNames('dashboard');
  const shots = assetNames('screenshots');
  if (shots.length < 3 || shots.length > DOSSIER_CAPS.screenshots.max) {
    throw new Error(`screenshots/ must contain 3 or 4 images (found ${shots.length})`);
  }
  for (const name of shots) {
    if (!IMAGE_NAME.test(name)) throw new Error(`invalid screenshot filename: ${name}`);
  }

  mkdirSync(out, { recursive: true });
  writeFileSync(join(out, 'board.json'), `${JSON.stringify({ rows: board })}\n`);
  writeFileSync(join(out, 'data.js'), dataScript(radar));
  copyAssets(out, 'dashboard', pages);
  copyAssets(out, 'screenshots', shots);
  // The scorer rebuilds the dossier from these output files and compares bytes.
  writeFileSync(join(out, 'dossier.json'), buildDossier(out, DOSSIER_CAPS));

  console.log(`token radar: ${board.length} ranked, ${radar.watchlist_size} on the watchlist, ${radar.live.length} trading comparisons`);
  console.log(`token radar: wrote board.json, data.js, dashboard/, screenshots/ and dossier.json in ${out}`);
}

try {
  run();
} catch (error) {
  process.stderr.write(`token radar: ${(error as Error).message}\n`);
  process.exitCode = 1;
}
