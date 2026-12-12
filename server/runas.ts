// Multiplayer: runs code as a person's Linux user (td-<name>) through the root wrapper `taskdesk-as`, one transient
// systemd unit per task. The service (user taskdesk) cannot signal another user's processes, so stopping goes through
// the wrapper too (`stop <unit>` ends every process of the unit, also ones that left the process group).
//
//   sudo -n /usr/local/libexec/taskdesk-as start <user> <mode> <unit> --cwd DIR [--env K=V]... [--secrets N] -- <argv...>
//   sudo -n /usr/local/libexec/taskdesk-as stop <unit> [--signal TERM|KILL]
//   sudo -n /usr/local/libexec/taskdesk-as attach <unit> <offset>
//   sudo -n /usr/local/libexec/taskdesk-as tmp-purge <user> <key>  |  tmp-sweep <user> [<key to keep>...]
//
// A task's units share one /tmp (`--tmp <key>`, the task's unit name without "td-"): it lives as long as the task, so
// a file an agent left in /tmp is still there in the next turn (issue #1141); no other person or task sees it.
//
// Claude Code sessions start with --relay where the wrapper has it: the relay in the unit holds the session's stdin and
// stdout, so a restart of the service does not end it; the next service attaches again (relaychild.ts).
//
// Secrets (Claude token, API key, GitHub token) go in as the first N lines of stdin (K=V), never in argv (command
// lines are readable by every user) and never in the environment of sudo. TASKDESK_RUNAS_SUDO and
// TASKDESK_RUNAS_WRAPPER override the two paths (tests use a fake wrapper without sudo).
import { type ChildProcess, execFile, spawn } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import type { SpawnedProcess } from '@anthropic-ai/claude-agent-sdk';
import { RelayChild } from './relaychild.ts';
import { WRAPPER_MODES } from './acpagents.ts';
import { agentEnvOk } from './loginmethods.ts';

/** What runAs needs of a person (people.ts `Person` fits). */
export type RunAsPerson = { linuxUser: string };
/** `acp-<id>`: one mode per pinned ACP agent (acpagents.ts AGENTS); the wrapper starts its fixed root-owned file. */
export type RunAsMode = 'claude' | 'agy' | 'codex' | 'pty' | 'dev' | 'kit' | 'git' | 'incognito' | 'incognito-put' | `acp-${string}`;
/** `box`: the incognito box (incognito.ts), only with the incognito modes; `cwd` is then a path inside the box. */
/** `relay`: mode claude under the relay (the session outlives the service; attach with attachCommand). */
/** `tmp`: the task whose /tmp the unit gets (a key of tmpKeyForTask); default: the task of a task unit (tmpKeyOfUnit), null: a
 *  fresh private /tmp. `account`: another sign-in of the person for Codex or Antigravity (modes codex, agy, pty; the
 *  wrapper's --account). */
/** `engine`: the agent in an incognito box (mode incognito; the wrapper's --engine, wrapperHasIncognitoEngines): claude
 *  (default), agy, codex or acp-<id>; `account` there only with agy. */
export type RunAsOpts = { cwd: string; env?: Record<string, string>; secrets?: Record<string, string>; unit?: string; box?: string; relay?: boolean; tmp?: string | null; account?: string; sharedFrom?: string; engine?: IncognitoEngine };
/** An agent an incognito box can run. */
export type IncognitoEngine = 'claude' | 'agy' | 'codex' | `acp-${string}`;
/** An account id the wrapper takes (`--account`). */
export const ACCOUNT_ID = /^(?=.{1,40}$)[a-z0-9]+(-[a-z0-9]+)*$/;
/** The sudo process; `unit` is the systemd unit the command runs in (generated when opts.unit was not given). */
export type RunAsChild = ChildProcess & { unit: string };

const sudoPath = () => process.env.TASKDESK_RUNAS_SUDO || '/usr/bin/sudo';
const wrapperPath = () => process.env.TASKDESK_RUNAS_WRAPPER || '/usr/local/libexec/taskdesk-as';
const relayPath = () => process.env.TASKDESK_RUNAS_RELAY || '/usr/local/libexec/taskdesk-relay.mjs';

const MODES = new Set<RunAsMode>(['claude', 'agy', 'codex', 'pty', 'dev', 'kit', 'git', 'incognito', 'incognito-put', ...WRAPPER_MODES]);
/** Modes that may run under the relay (the wrapper's --relay); the acp-* modes too (wrapperHasAcpRelay). */
const RELAY_MODES = new Set<RunAsMode>(['claude', 'codex', 'agy']);
const BOX = /^[a-z0-9][a-z0-9-]{0,59}$/;
const UNIT = /^td-[a-z0-9-]{1,60}$/;
const USER = /^td-[a-z0-9-]{1,30}$/;
/** A task's /tmp key: the wrapper's valid_tmp. */
const TMP_KEY = /^task-[a-z0-9-]{1,55}$/;
/** Env keys the wrapper lets through (it sets HOME, USER, PATH, TMPDIR, LANG itself; TERM, COLUMNS, LINES for terminals). */
export const ENV_KEY = /^(ANTHROPIC_MODEL|CLAUDE_CODE_[A-Z_]+|TASKDESK_[A-Z_]+|FORCE_COLOR|NO_COLOR|TERM|COLUMNS|LINES)$/;
/** Keys that only travel as secrets on stdin. */
export const SECRET_KEYS = ['CLAUDE_CODE_OAUTH_TOKEN', 'ANTHROPIC_API_KEY', 'GH_TOKEN', 'CODEX_API_KEY', 'TASKDESK_MCP_TOKEN'] as const;
const SECRET_KEY = new Set<string>(SECRET_KEYS);
/** Never as plain env, even when the key would pass ENV_KEY (CLAUDE_CODE_OAUTH_TOKEN, TASKDESK_SECRET_*, …). */
const SECRET_LIKE = /(^TASKDESK_(SECRET|ACCOUNT)_)|(_(TOKEN|KEY|SECRET|PASSWORD)$)/;
/** An agent mode (Antigravity, an ACP agent): it may also get its own API key as a secret (KIRO_API_KEY, GEMINI_API_KEY;
 *  loginmethods.ts agentEnvOk, the same rule as the wrapper's SECRET_SHIM). */
const agentMode = (mode: RunAsMode) => mode === 'agy' || mode.startsWith('acp-');
export const secretAllowed = (mode: RunAsMode, k: string) => SECRET_KEY.has(k) || (agentMode(mode) && agentEnvOk(k));

/** systemd unit for a task: "td-task-<id>", lower case, only [a-z0-9-]; long or changed ids get a hash so they stay unique. */
export function unitForTask(taskId: string): string {
  const clean = taskId.toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/-+/g, '-').replace(/^-|-$/g, '');
  const max = 60 - 'task-'.length;
  if (clean && clean === taskId && clean.length <= max) return `td-task-${clean}`;
  const hash = createHash('sha256').update(taskId).digest('hex').slice(0, 10);
  return `td-task-${`${clean.slice(0, max - hash.length - 1)}-${hash}`.replace(/^-/, '')}`;
}

/** The key of a task's own /tmp on a shared server: its unit name without "td-" (the wrapper's `--tmp`). */
export const tmpKeyForTask = (taskId: string) => unitForTask(taskId).slice('td-'.length);

/** The task /tmp of a unit: the task's unit (`td-task-<id>`) and its rewind unit (`…-ctl`) share it; other units have
 *  none (a fresh private /tmp each). */
export function tmpKeyOfUnit(unit: string): string | null {
  const m = /^td-(task-[a-z0-9-]+?)(-ctl)?$/.exec(unit);
  return m && TMP_KEY.test(m[1]) ? m[1] : null;
}

/** The wrapper on this server knows `--tmp` (an older one refuses it: then every unit keeps a fresh private /tmp). */
let tmpProbe: { file: string; mtime: number; has: boolean } | null = null;
export function wrapperHasTaskTmp(file = wrapperPath()): boolean {
  try {
    const mtime = fs.statSync(file).mtimeMs;
    if (tmpProbe?.file !== file || tmpProbe.mtime !== mtime) tmpProbe = { file, mtime, has: fs.readFileSync(file, 'utf8').includes('--tmp)') };
    return tmpProbe.has;
  } catch {
    return false;
  }
}

/** The sudo command line and the stdin prefix for runAs (also for callers that spawn through node-pty). */
export function runAsCommand(person: RunAsPerson, mode: RunAsMode, argv: string[], opts: RunAsOpts) {
  if (!USER.test(person.linuxUser)) throw new Error(`runAs: not an agent user: ${person.linuxUser}`);
  if (!MODES.has(mode)) throw new Error(`runAs: unknown mode ${mode}`);
  const unit = opts.unit ?? `td-run-${randomUUID().slice(0, 12)}`;
  if (!UNIT.test(unit)) throw new Error(`runAs: bad unit name ${unit}`);
  if (!opts.cwd.startsWith('/')) throw new Error('runAs: cwd must be an absolute path');
  const boxed = mode === 'incognito' || mode === 'incognito-put';
  if (boxed !== !!opts.box) throw new Error(boxed ? `runAs: ${mode} needs a box` : 'runAs: a box is only for the incognito modes');
  if (opts.box && !BOX.test(opts.box)) throw new Error(`runAs: bad box name ${opts.box}`);
  if (opts.relay && !RELAY_MODES.has(mode) && !mode.startsWith('acp-')) throw new Error(`runAs: no relay for mode ${mode}`);
  // An incognito box has a /tmp of its own: never the task's.
  const tmp = boxed ? null : opts.tmp === undefined ? tmpKeyOfUnit(unit) : opts.tmp;
  if (tmp && !TMP_KEY.test(tmp)) throw new Error(`runAs: bad tmp key ${tmp}`);
  const engine = opts.engine ?? 'claude';
  if (opts.engine !== undefined && (mode !== 'incognito' || !(['claude', 'agy', 'codex'].includes(engine) || (WRAPPER_MODES as string[]).includes(engine)))) throw new Error(`runAs: bad engine ${opts.engine} for mode ${mode}`);
  const accountOk = ['codex', 'agy', 'pty'].includes(mode) || (mode === 'incognito' && engine === 'agy');
  if (opts.account !== undefined && (!accountOk || !ACCOUNT_ID.test(opts.account))) throw new Error(`runAs: bad account ${opts.account} for mode ${mode}`);
  if (opts.sharedFrom !== undefined && (!['codex', 'agy'].includes(mode) || !USER.test(opts.sharedFrom))) throw new Error(`runAs: bad sharedFrom ${opts.sharedFrom} for mode ${mode}`);
  const envArgs: string[] = [];
  for (const [k, v] of Object.entries(opts.env ?? {})) {
    if (SECRET_KEY.has(k) || SECRET_LIKE.test(k)) throw new Error(`runAs: ${k} is a secret: pass it in opts.secrets`);
    if (!ENV_KEY.test(k)) throw new Error(`runAs: env key not allowed: ${k}`);
    if (/[\0\n]/.test(v)) throw new Error(`runAs: env value of ${k} has a newline`);
    envArgs.push('--env', `${k}=${v}`);
  }
  const lines: string[] = [];
  for (const [k, v] of Object.entries(opts.secrets ?? {})) {
    if (!secretAllowed(mode === 'incognito' && engine !== 'claude' ? (engine as RunAsMode) : mode, k)) throw new Error(`runAs: secret key not allowed: ${k}`);
    if (!v || /[\0\r\n]/.test(v)) throw new Error(`runAs: secret ${k} is empty or has a newline`);
    lines.push(`${k}=${v}\n`);
  }
  const args = ['-n', wrapperPath(), 'start', person.linuxUser, mode, unit, '--cwd', opts.cwd, ...(opts.box ? ['--box', opts.box] : []), ...(engine !== 'claude' ? ['--engine', engine] : []), ...envArgs];
  if (lines.length) args.push('--secrets', String(lines.length));
  if (opts.relay) args.push('--relay');
  if (tmp && wrapperHasTaskTmp()) args.push('--tmp', tmp);
  if (opts.account) args.push('--account', opts.account);
  if (opts.sharedFrom) args.push('--shared-from', opts.sharedFrom);
  args.push('--', ...argv);
  return { file: sudoPath(), args, unit, stdinPrefix: lines.join('') };
}

/** sudo's own environment: nothing of the service (its keys stay out of every process it starts). */
function sudoEnv(): NodeJS.ProcessEnv {
  return { PATH: '/usr/sbin:/usr/bin:/sbin:/bin', LANG: process.env.LANG || 'C.UTF-8' };
}

/**
 * Runs argv as the person (the wrapper picks the executable by mode). stdout/stderr are the command's, the exit code
 * is the command's (the wrapper exits 2 when it refuses). kill() on the returned process stops the whole unit.
 */
export function runAs(person: RunAsPerson, mode: RunAsMode, argv: string[], opts: RunAsOpts): RunAsChild {
  const cmd = runAsCommand(person, mode, argv, opts);
  const child = spawn(cmd.file, cmd.args, { stdio: ['pipe', 'pipe', 'pipe'], env: sudoEnv() }) as RunAsChild;
  child.unit = cmd.unit;
  // The secrets go first, before anything the caller writes (same pipe, so they keep their place).
  if (cmd.stdinPrefix) child.stdin!.write(cmd.stdinPrefix);
  // The caller may not read stdin errors (EPIPE when the wrapper refuses before reading): not a crash of the service.
  child.stdin!.on('error', () => {});
  const kill = child.kill.bind(child);
  child.kill = (signal?: NodeJS.Signals | number) => {
    if (child.exitCode === null && child.signalCode === null) {
      stopRunAs(cmd.unit, signal === 'SIGKILL' || signal === 9 ? 'KILL' : 'TERM').catch(() => {});
    }
    return kill(signal);
  };
  return child;
}

/** Stops the unit and every process in it (TERM, then KILL after systemd's timeout; or just this signal). */
export function stopRunAs(unit: string, signal?: 'TERM' | 'KILL'): Promise<void> {
  if (!UNIT.test(unit)) return Promise.reject(new Error(`stopRunAs: bad unit name ${unit}`));
  const args = ['-n', wrapperPath(), 'stop', unit, ...(signal ? ['--signal', signal] : [])];
  return new Promise((resolve, reject) => {
    execFile(sudoPath(), args, { env: sudoEnv(), timeout: 30_000 }, (err, _out, stderr) => {
      if (err) reject(new Error(`stopRunAs ${unit}: ${String(stderr).trim() || err.message}`));
      else resolve();
    });
  });
}

/** Deletes an incognito box with everything in it (its home, its session files). Stop its units first. */
export function purgeBox(box: string): Promise<void> {
  if (!BOX.test(box)) return Promise.reject(new Error(`purgeBox: bad box name ${box}`));
  return new Promise((resolve, reject) => {
    execFile(sudoPath(), ['-n', wrapperPath(), 'purge', box], { env: sudoEnv(), timeout: 60_000 }, (err, _out, stderr) => {
      if (err) reject(new Error(`purgeBox ${box}: ${String(stderr).trim() || err.message}`));
      else resolve();
    });
  });
}

/** Deletes a task's /tmp (the task was deleted). Stop its units first. */
export function purgeTaskTmp(person: RunAsPerson, key: string): Promise<void> {
  if (!USER.test(person.linuxUser) || !TMP_KEY.test(key)) return Promise.reject(new Error(`purgeTaskTmp: bad person or key ${person.linuxUser} ${key}`));
  return wrapperCall(['tmp-purge', person.linuxUser, key], 'purgeTaskTmp');
}

/** Deletes the person's task /tmp folders not in `keep` (their tasks that are not archived), unused for a day, without
 *  a running unit. */
export function sweepTaskTmp(person: RunAsPerson, keep: string[]): Promise<void> {
  if (!USER.test(person.linuxUser)) return Promise.reject(new Error(`sweepTaskTmp: bad person ${person.linuxUser}`));
  const bad = keep.find((k) => !TMP_KEY.test(k));
  if (bad) return Promise.reject(new Error(`sweepTaskTmp: bad key ${bad}`));
  return wrapperCall(['tmp-sweep', person.linuxUser, ...keep], 'sweepTaskTmp');
}

function wrapperCall(args: string[], what: string): Promise<void> {
  return new Promise((resolve, reject) => {
    execFile(sudoPath(), ['-n', wrapperPath(), ...args], { env: sudoEnv(), timeout: 120_000 }, (err, _out, stderr) => {
      if (err) reject(new Error(`${what}: ${String(stderr).trim() || err.message}`));
      else resolve();
    });
  });
}

/** The wrapper on this server runs dev servers (mode dev, `logs`; server/devservers.ts). */
export function wrapperHasDev(file = wrapperPath()): boolean {
  try {
    return fs.readFileSync(file, 'utf8').includes('valid_dev_unit');
  } catch {
    return false;
  }
}

/** A dev server unit's output from the journal (wrapper `logs`); '' when it cannot be read. */
export function devLogs(unit: string, lines = 200): Promise<string> {
  if (!/^td-dev-[a-z0-9-]{1,53}$/.test(unit)) return Promise.reject(new Error(`devLogs: bad unit name ${unit}`));
  const n = Math.max(1, Math.min(500, Math.trunc(lines) || 200));
  return new Promise((resolve) => {
    execFile(sudoPath(), ['-n', wrapperPath(), 'logs', unit, String(n)], { env: sudoEnv(), timeout: 15_000, maxBuffer: 4 << 20 }, (err, out) => resolve(err ? '' : String(out)));
  });
}

/** Whether a unit runs (wrapper `status`). */
export function unitActive(unit: string): Promise<boolean> {
  if (!UNIT.test(unit)) return Promise.resolve(false);
  return new Promise((resolve) => {
    execFile(sudoPath(), ['-n', wrapperPath(), 'status', unit], { env: sudoEnv(), timeout: 15_000 }, (err, out) => resolve(!err && String(out).trim() === 'active'));
  });
}

/** The wrapper on this server knows the incognito modes (an older one refuses them). */
export function wrapperHasIncognito(file = wrapperPath()): boolean {
  try {
    return fs.readFileSync(file, 'utf8').includes('incognito-put');
  } catch {
    return false;
  }
}

/** The wrapper's incognito box runs other agents too (`--engine`; an older one only Claude Code). */
export function wrapperHasIncognitoEngines(file = wrapperPath()): boolean {
  try {
    return fs.readFileSync(file, 'utf8').includes('(incognito-engines)');
  } catch {
    return false;
  }
}

/** The wrapper also runs Codex and agy under the relay (an older one has --relay only for mode claude). */
/** The wrapper also runs ACP agents (modes acp-*) under the relay: their turns outlive a restart of the service. */
export function wrapperHasAcpRelay(file = wrapperPath(), relay = relayPath()): boolean {
  try {
    return fs.readFileSync(file, 'utf8').includes('(relay-acp)') && fs.existsSync(relay);
  } catch {
    return false;
  }
}

export function wrapperHasEngineRelay(file = wrapperPath(), relay = relayPath()): boolean {
  try {
    return fs.readFileSync(file, 'utf8').includes('(relay-modes)') && fs.existsSync(relay);
  } catch {
    return false;
  }
}

/** The wrapper takes an agent's own API key as a secret in the modes agy and acp-* (an older one refuses it, and the
 *  agent would not start at all): only then does a shared server offer and pass agent keys. */
export function wrapperHasAgentKeys(file = wrapperPath()): boolean {
  try {
    return fs.readFileSync(file, 'utf8').includes('agent=$2');
  } catch {
    return false;
  }
}

/** The wrapper runs another sign-in of Codex or Antigravity (`--account`; an older one refuses the option). */
export function wrapperHasAccounts(file = wrapperPath()): boolean {
  try {
    return fs.readFileSync(file, 'utf8').includes('--account)');
  } catch {
    return false;
  }
}

/** The wrapper can copy a shared provider auth token into a member's own unit (`--shared-from`). */
export function wrapperHasSharedFrom(file = wrapperPath()): boolean {
  try {
    return fs.readFileSync(file, 'utf8').includes('--shared-from)');
  } catch {
    return false;
  }
}

/** The wrapper and the relay on this server can keep sessions across a restart (an older wrapper has no --relay). */
export function wrapperHasRelay(file = wrapperPath(), relay = relayPath()): boolean {
  try {
    return fs.readFileSync(file, 'utf8').includes('--relay)') && fs.existsSync(relay);
  } catch {
    return false;
  }
}

/** The sudo command line that attaches to a running session's relay from `offset` on. */
export function attachCommand(unit: string, offset: number) {
  if (!UNIT.test(unit)) throw new Error(`attach: bad unit name ${unit}`);
  if (!Number.isSafeInteger(offset) || offset < 0) throw new Error(`attach: bad offset ${offset}`);
  return { file: sudoPath(), args: ['-n', wrapperPath(), 'attach', unit, String(offset)] };
}

/** How a relay session starts: new (`attach` false) or again on a running one from `from` on (after a restart). */
export type RelayStart = { attach: boolean; from: number; replay?: string[]; initResponse?: unknown; onChild?: (c: RelayChild) => void };

/** Env of a Claude Code session that may go along as plain env; everything else of the SDK's env stays here. */
const CLAUDE_ENV = /^(ANTHROPIC_MODEL|CLAUDE_CODE_[A-Z_]+|TASKDESK_SESSION|TASKDESK_TASK|TASKDESK_TASK_KEY|TASKDESK_BOT_LEVEL|FORCE_COLOR|NO_COLOR)$/;

type SdkSpawnOptions = { command: string; args: string[]; cwd?: string; env: Record<string, string | undefined>; signal: AbortSignal };

/**
 * spawnClaudeCodeProcess for the Claude Agent SDK: Claude Code runs as the person in its own unit. The SDK's command is
 * ignored (the wrapper runs the person's ~/.local/bin/claude); its args go through. A Claude token or API key in the
 * SDK's env moves to the secrets. When the SDK aborts or kills the process, the whole unit stops.
 */
export function claudeSpawnerFor(
  person: RunAsPerson,
  opts: { cwd: string; unit: string; secrets: Record<string, string>; onStderr?: (d: string) => void; box?: string; relay?: RelayStart | null },
) {
  return (o: SdkSpawnOptions): RunAsChild & SpawnedProcess => {
    if (opts.relay && !opts.box) return relaySpawn(person, opts as typeof opts & { relay: RelayStart }, o) as unknown as RunAsChild & SpawnedProcess;
    const { env, secrets } = splitEnv(o, opts.secrets);
    // An incognito box gets nothing of the service's env but the Claude Code switches, and no GitHub token.
    if (opts.box) {
      delete secrets.GH_TOKEN;
      delete env.TASKDESK_SESSION;
    }
    const child = runAs(person, opts.box ? 'incognito' : 'claude', o.args, { cwd: opts.cwd, env, secrets, unit: opts.unit, box: opts.box });
    // The SDK only reads stdout: stderr must be read too or the pipe fills and Claude Code blocks.
    child.stderr!.on('data', (d: Buffer) => opts.onStderr?.(d.toString()));
    const onAbort = () => {
      stopRunAs(opts.unit).catch((e) => console.error(String(e)));
    };
    if (o.signal.aborted) onAbort();
    else {
      o.signal.addEventListener('abort', onAbort, { once: true });
      child.once('exit', () => o.signal.removeEventListener('abort', onAbort));
    }
    return child as RunAsChild & SpawnedProcess;
  };
}

/** Session env and secrets from the SDK's env (only what the wrapper lets through; tokens become secrets). */
function splitEnv(o: SdkSpawnOptions, extra: Record<string, string>) {
  const env: Record<string, string> = {};
  const secrets: Record<string, string> = {};
  for (const [k, v] of Object.entries(o.env)) {
    if (v == null) continue;
    if (SECRET_KEY.has(k)) secrets[k] = v;
    else if (CLAUDE_ENV.test(k) && !SECRET_LIKE.test(k) && !/[\0\n]/.test(v)) env[k] = v;
  }
  Object.assign(secrets, extra);
  for (const [k, v] of Object.entries(secrets)) if (!v) delete secrets[k];
  return { env, secrets };
}

/**
 * Claude Code under the relay: a new session (`start … --relay`, the secrets first on stdin) or an attach to a running
 * one. The SDK gets a RelayChild; kill() and an abort end the unit, a detach only the attach process.
 */
function relaySpawn(person: RunAsPerson, opts: { cwd: string; unit: string; secrets: Record<string, string>; onStderr?: (d: string) => void; relay: RelayStart }, o: SdkSpawnOptions): RelayChild {
  const { relay } = opts;
  let proc: ChildProcess;
  if (relay.attach) {
    const cmd = attachCommand(opts.unit, relay.from);
    proc = spawn(cmd.file, cmd.args, { stdio: ['pipe', 'pipe', 'pipe'], env: sudoEnv() });
  } else {
    const { env, secrets } = splitEnv(o, opts.secrets);
    const cmd = runAsCommand(person, 'claude', o.args, { cwd: opts.cwd, env, secrets, unit: opts.unit, relay: true });
    proc = spawn(cmd.file, cmd.args, { stdio: ['pipe', 'pipe', 'pipe'], env: sudoEnv() });
    if (cmd.stdinPrefix) proc.stdin!.write(cmd.stdinPrefix);
  }
  const stop = () => stopRunAs(opts.unit).catch((e) => console.error(String(e)));
  const child = new RelayChild(proc, { from: relay.attach ? relay.from : 0, replay: relay.replay, initResponse: relay.attach ? relay.initResponse : undefined, onStderr: opts.onStderr, stopUnit: stop });
  relay.onChild?.(child);
  const onAbort = () => {
    if (!child.detached) stop();
  };
  if (o.signal.aborted) onAbort();
  else {
    o.signal.addEventListener('abort', onAbort, { once: true });
    child.once('exit', () => o.signal.removeEventListener('abort', onAbort));
  }
  return child;
}

/**
 * Codex, agy or an ACP agent under the relay (the session outlives a restart of the service, like Claude Code's): a new session
 * (`start … --relay`, the secrets first on stdin; `attach` unset) or an attach to the running one from `attach.from`
 * on. kill() ends the unit, detach() only the attach process.
 */
export function engineRelay(
  person: RunAsPerson,
  mode: 'codex' | 'agy' | `acp-${string}`,
  argv: string[],
  opts: { cwd: string; unit: string; secrets?: Record<string, string>; account?: string; sharedFrom?: string; onStderr?: (d: string) => void; attach?: { from: number; replay?: string[] } },
): RelayChild {
  let proc: ChildProcess;
  if (opts.attach) {
    const cmd = attachCommand(opts.unit, opts.attach.from);
    proc = spawn(cmd.file, cmd.args, { stdio: ['pipe', 'pipe', 'pipe'], env: sudoEnv() });
  } else {
    const cmd = runAsCommand(person, mode, argv, { cwd: opts.cwd, secrets: opts.secrets, unit: opts.unit, relay: true, ...(opts.account ? { account: opts.account } : {}), ...(opts.sharedFrom ? { sharedFrom: opts.sharedFrom } : {}) });
    proc = spawn(cmd.file, cmd.args, { stdio: ['pipe', 'pipe', 'pipe'], env: sudoEnv() });
    if (cmd.stdinPrefix) proc.stdin!.write(cmd.stdinPrefix);
  }
  return new RelayChild(proc, {
    proto: mode === 'codex' ? 'lines' : 'jsonrpc',
    from: opts.attach?.from ?? 0,
    replay: opts.attach?.replay,
    onStderr: opts.onStderr,
    stopUnit: () => void stopRunAs(opts.unit).catch((e) => console.error(String(e))),
  });
}

/**
 * The reason the run-as wrapper gave when it refused to start a command: its last "taskdesk-as: …" line on stderr
 * (it exits 2 then, before Claude Code ever ran). null when stderr has none.
 */
export function wrapperRefusal(stderr: string): string | null {
  const lines = stderr.split('\n').map((l) => l.trim()).filter((l) => l.startsWith('taskdesk-as: '));
  const last = lines.pop();
  return last ? last.slice('taskdesk-as: '.length).slice(0, 300) || null : null;
}

/**
 * A turn's error with the wrapper's reason in it. The Agent SDK only says "Claude Code process exited with code 2":
 * without the reason the person sees a bare crash, Taskdesk retries it (the same refusal again) and offers a bug
 * report that says nothing. With it the error names the cause and is not retried (crashRetryDelay).
 */
export const wrapperExit = (error: string) => /^Claude Code process exited with code 2\.?$/.test(error.trim());
export function withRefusal(error: string, refusal: string | null): string {
  if (!refusal || !wrapperExit(error)) return error;
  return `${error.trim().replace(/\.$/, '')}: the server's run-as wrapper refused to start it (${refusal}).`;
}

/**
 * Before a new session starts in a unit: waits up to `ms` for the unit's last process to end (`before`, null when none
 * is known). Still running after that, the unit is stopped and waited for once more: the run that started it is over,
 * but Claude Code can keep its session alive after its input closed (a background shell still runs), and a new start
 * in the same unit name then fails at once ("already loaded", a bare "exited with code 1"). True when it had to stop it.
 */
export async function freeUnit(before: Promise<void> | null | undefined, stopUnit: () => Promise<void>, ms = 15_000): Promise<boolean> {
  if (!before) return false;
  const timeout = () => new Promise<false>((r) => setTimeout(() => r(false), ms).unref());
  if (await Promise.race([before.then(() => true), timeout()])) return false;
  await stopUnit().catch((e) => console.error(String(e)));
  await Promise.race([before, timeout()]);
  return true;
}
