// Heavy-job slots (heavy.ts + kit/bin/heavy-slot): which commands count as heavy, how the hook wraps them, and the
// slot script itself with real flocks (a second command waits, gives up after its time, gets the slot when it frees).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'td-heavy-'));
process.env.TASKDESK_HEAVY_DIR = path.join(dir, 'slots');
const { HEAVY_TIMEOUT_MS, heavyInput, heavyMarks, heavySlots, heavyText, heavyWaits, isHeavy, wrapHeavy } = await import('./heavy.ts');
const SCRIPT = path.join(import.meta.dirname, '..', 'kit', 'bin', 'heavy-slot');
const hasFlock = spawnSync('sh', ['-c', 'command -v flock']).status === 0;

test('heavy commands: type checks, linters, test runners, builds, browser tests', () => {
  for (const c of [
    'tsc --noEmit',
    'npx tsc -p web',
    'cd web && npx tsc --noEmit 2>&1 | tail -20',
    'node_modules/.bin/eslint .',
    'pnpm exec eslint src --fix',
    'vitest run',
    'pnpm vitest run src/a.test.ts',
    'npx jest',
    'npx playwright test e2e/login.spec.ts',
    'next build',
    'pnpm typecheck',
    'pnpm -s typecheck 2>&1 | tail',
    'npm run lint',
    'npm test',
    'yarn test',
    'pnpm --filter web build',
    'pnpm run test:unit',
    'bun run build',
    'git pull && pnpm build',
    'scripts/check.sh; pnpm lint',
  ])
    assert.equal(isHeavy(c), true, c);
});

test('light commands stay as they are', () => {
  for (const c of [
    'ls',
    'git status',
    'git commit -m "fix tsc errors in the build"',
    'echo pnpm test',
    'grep -rn eslint package.json',
    'tsc --version',
    'npx eslint --help',
    'vitest --watch',
    'pnpm install',
    'pnpm dev',
    'npm run dev',
    'cat tsconfig.json',
    'node server/index.ts',
    'pnpm add -D eslint@9.1.0',
    "bash -c '. /opt/taskdesk/kit/bin/heavy-slot 2 300 x && tsc'",
    'npm run testing-docs',
  ])
    assert.equal(isHeavy(c), false, c);
});

test('slots: a quarter of the cores by default, the env sets or turns it off', () => {
  assert.equal(heavySlots({}, 8), 2);
  assert.equal(heavySlots({}, 2), 1);
  assert.equal(heavySlots({ TASKDESK_HEAVY_SLOTS: '3' }, 8), 3);
  assert.equal(heavySlots({ TASKDESK_HEAVY_SLOTS: '0' }, 8), 0);
  assert.equal(heavySlots({ TASKDESK_HEAVY_SLOTS: 'off' }, 8), 0);
  assert.equal(heavySlots({ TASKDESK_HEAVY_SLOTS: '99' }, 8), 32, 'as many as install-server.sh makes');
  assert.equal(heavySlots({}, 256), 32);
});

test('the hook wraps a heavy command, keeps the rest of the input and lifts the foreground time limit', () => {
  assert.equal(heavyInput({ command: 'git status' }, 2, '/s'), null);
  assert.equal(heavyInput({ command: 'tsc' }, 0, '/s'), null);
  const fg = heavyInput({ command: 'pnpm typecheck', description: 'Type check' }, 2, '/s')!;
  assert.match(String(fg.command), /^\. '\/s' 2 120 'pnpm typecheck' && \{ pnpm typecheck\n\}; __td_rc=\$\?; td_heavy_release/);
  assert.equal(fg.description, 'Type check');
  assert.equal(fg.timeout, HEAVY_TIMEOUT_MS);
  const bg = heavyInput({ command: 'pnpm test', run_in_background: true }, 2, '/s')!;
  assert.match(String(bg.command), / 2 1800 /);
  assert.equal(bg.timeout, undefined);
  assert.equal(heavyInput({ command: 'tsc', timeout: 900_000 }, 2, '/s')!.timeout, 900_000);
});

const sh = (cmd: string, env: Record<string, string> = {}) =>
  new Promise<{ code: number | null; out: string; err: string; ms: number }>((resolve) => {
    const t = Date.now();
    const c = spawn('bash', ['-c', cmd], { env: { ...process.env, ...env } });
    let out = '';
    let err = '';
    c.stdout.on('data', (d) => (out += d));
    c.stderr.on('data', (d) => (err += d));
    c.on('close', (code) => resolve({ code, out, err, ms: Date.now() - t }));
  });

test('slot script: one slot, the second command waits, gets it when the first ends, and keeps its exit code', { skip: !hasFlock }, async () => {
  const first = sh(wrapHeavy('sleep 1.5; echo first', 1, 10, SCRIPT), { TASKDESK_TASK: 'aaaaaaaa' });
  await new Promise((r) => setTimeout(r, 300));
  const marks = heavyMarks();
  assert.deepEqual(marks.map((m) => [m.kind, m.task]), [['run', 'aaaaaaaa']]);
  const second = sh(wrapHeavy('echo second; exit 3', 1, 10, SCRIPT), { TASKDESK_TASK: 'bbbbbbbb' });
  await new Promise((r) => setTimeout(r, 400));
  const waits = heavyWaits(heavyMarks(), 1);
  assert.equal(waits.get('bbbbbbbb')?.inUse, 1);
  assert.equal(heavyText(waits.get('bbbbbbbb')!), 'Waiting for a heavy-job slot (1 of 1 in use)');
  const [a, b] = await Promise.all([first, second]);
  assert.equal(a.out.trim(), 'first');
  assert.equal(b.out.trim(), 'second');
  assert.equal(b.code, 3);
  assert.match(b.err, /waits for one/);
  assert.match(b.err, /got a heavy-job slot/);
  assert.deepEqual(heavyMarks(), [], 'markers are gone afterwards');
});

test('slot script: gives up with 75 after its wait and never runs the command', { skip: !hasFlock }, async () => {
  const first = sh(wrapHeavy('sleep 3', 1, 10, SCRIPT));
  await new Promise((r) => setTimeout(r, 300));
  const r = await sh(wrapHeavy('echo ran', 1, 1, SCRIPT));
  assert.equal(r.code, 75);
  assert.equal(r.out, '');
  assert.match(r.err, /did not run/);
  await first;
});

test('slot script: two slots run two at once; a killed holder frees its slot', { skip: !hasFlock }, async () => {
  const a = sh(wrapHeavy('sleep 1', 2, 10, SCRIPT));
  const b = sh(wrapHeavy('sleep 1', 2, 10, SCRIPT));
  const [ra, rb] = await Promise.all([a, b]);
  assert.ok(ra.ms < 2500 && rb.ms < 2500, `both ran at once (${ra.ms}, ${rb.ms} ms)`);
  // Its children hold the slot too (a command it started in the background); Bash's own kill ends the whole group.
  const c = spawn('bash', ['-c', wrapHeavy('sleep 30', 1, 10, SCRIPT)], { detached: true });
  await new Promise((r) => setTimeout(r, 300));
  process.kill(-c.pid!, 'SIGKILL');
  await new Promise((r) => setTimeout(r, 100));
  const d = await sh(wrapHeavy('echo free', 1, 5, SCRIPT));
  assert.equal(d.out.trim(), 'free');
});

test('slot script: a background child does not keep a released slot (#1770)', { skip: !hasFlock }, async () => {
  const a = await sh(wrapHeavy('(sleep 30 >/dev/null 2>&1 & echo $!)', 1, 5, SCRIPT));
  const bg = Number(a.out.trim());
  assert.ok(Number.isInteger(bg) && bg > 1, a.err || a.out);
  try {
    assert.equal(a.code, 0, a.err);
    process.kill(bg, 0);
    assert.deepEqual(heavyMarks(), []);
    const b = await sh(wrapHeavy('echo next', 1, 0, SCRIPT));
    assert.equal(b.code, 0, b.err);
    assert.equal(b.out.trim(), 'next');
    assert.doesNotMatch(b.err, /waits for one/);
  } finally {
    try {
      process.kill(bg);
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'ESRCH') throw e;
    }
  }
});

test('slot script: cd and variables of the command stay in the shell (Bash keeps its folder)', { skip: !hasFlock }, async () => {
  const r = await sh(`cd /; ${wrapHeavy('cd /tmp && X=1', 1, 5, SCRIPT)}; pwd; echo "x=$X"`);
  assert.equal(r.out.trim(), '/tmp\nx=1');
});

test('slot script without a usable folder runs the command at once', async () => {
  const r = await sh(wrapHeavy('echo ok', 1, 5, SCRIPT), { TASKDESK_HEAVY_DIR: '/proc/no-such/slots' });
  assert.equal(r.out.trim(), 'ok');
});

test('slot script follows no file another user planted: a symlinked slot is skipped, a symlinked marker is not written through', { skip: !hasFlock }, async () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'td-heavy-link-'));
  const slots = path.join(d, 'slots');
  fs.mkdirSync(slots);
  const victim = path.join(d, 'victim');
  fs.writeFileSync(victim, 'keep me\n');
  fs.symlinkSync(victim, path.join(slots, 'slot.1'));
  // The shell plants a symlink at its own marker name first (the name another user would guess from the pid).
  const r = await sh(`ln -s ${victim} ${slots}/run.$$; ${wrapHeavy('echo ran', 2, 5, SCRIPT)}`, { TASKDESK_HEAVY_DIR: slots });
  assert.equal(r.out.trim(), 'ran', 'slot.2 was used');
  assert.equal(fs.readFileSync(victim, 'utf8'), 'keep me\n');
  assert.ok(fs.lstatSync(path.join(slots, 'slot.1')).isSymbolicLink());
});

test('slot script in a folder of another owner (like the server one, made by root): makes no slot files', { skip: !hasFlock || process.getuid?.() === 0 }, async () => {
  // / is not ours to write: nothing gets made, the command runs at once.
  const r = await sh(wrapHeavy('echo ok', 1, 5, SCRIPT), { TASKDESK_HEAVY_DIR: '/' });
  assert.equal(r.out.trim(), 'ok');
});
