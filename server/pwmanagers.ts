// Password managers for website logins (sitelogins.ts, docs/logins.md "Other password managers"). Taskdesk itself does
// not care where a login comes from: a vault is read by one of these managers with one credential ("token") and gives
// login items (title, hosts, username hint), their secrets (username, password, TOTP secret) and credit cards. The
// tiers, approvals, sealing to the iPhone, the fill and every check stay the same for every manager.
//
//   onepassword  1Password, a service-account token (`ops_…`) per vault, through the `op` CLI (onepass.ts). The only
//                manager with item vaults (one item per approval) and changes, which run on the Mac and the iPhone
//                through 1Password's SDK.
//   bitwarden    Bitwarden (bitwarden.com, bitwarden.eu) or a self-hosted Vaultwarden, an account's API key and master
//                password, through the `bw` CLI (bitwarden.ts). A "vault" is a folder, collection or organization.
//   keepassxc    A KeePass database file (.kdbx) the server can read, its password (and key file), through
//                `keepassxc-cli` (keepassxc.ts). A "vault" is a group.
//   taskdesk     Taskdesk's own vaults (pwstore.ts, docs/passwords.md): the items live on this server, each field
//                sealed to the vault's public key; the token (`tdv_…`) is the vault's private key. The default way.
//
// A token says its manager: 1Password's start with `ops_`, the others are `<prefix>_` + base64url of a small JSON
// object (`bw_…`, `kpx_…`), one line without spaces like 1Password's, so the token store, the sealing and the iPhone
// treat every token alike (the phone only opens a sealed box and hands its text back).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { type CardMeta, type CardSecrets, type ItemMeta, type ItemSecrets, type OpRunner, getCard as opGetCard, getItem as opGetItem, listCards as opListCards, listItems as opListItems, runOp } from './onepass.ts';

export type ManagerId = 'onepassword' | 'bitwarden' | 'keepassxc' | 'taskdesk';
export const MANAGER_IDS: ManagerId[] = ['onepassword', 'bitwarden', 'keepassxc', 'taskdesk'];

/** What every manager does. `scope` is the vault as the person named it at the setup (a 1Password vault, a Bitwarden
 *  folder/collection/organization, a KeePass group); a manager never returns an item outside it. */
export type Manager = {
  id: ManagerId;
  label: string;
  listItems(token: string, scope: string): Promise<ItemMeta[]>;
  getItem(token: string, scope: string, id: string): Promise<{ meta: ItemMeta | null; secrets: ItemSecrets }>;
  listCards(token: string, scope: string): Promise<CardMeta[]>;
  getCard(token: string, scope: string, id: string): Promise<{ meta: CardMeta | null; secrets: CardSecrets | null }>;
  /** Taskdesk's own vaults only: the values of these secrets (kind `secret`, pwstore.ts), for an approved key. */
  getSecrets?(token: string, ids: string[]): Promise<Map<string, { name: string; value: string }>>;
};

export const LABELS: Record<ManagerId, string> = { onepassword: '1Password', bitwarden: 'Bitwarden', keepassxc: 'KeePassXC', taskdesk: 'Taskdesk' };
const PREFIX: Record<Exclude<ManagerId, 'onepassword'>, string> = { bitwarden: 'bw', keepassxc: 'kpx', taskdesk: 'tdv' };

export const isManagerId = (v: unknown): v is ManagerId => typeof v === 'string' && (MANAGER_IDS as string[]).includes(v);
/** The manager a vault's config names (older configs have none: 1Password). */
export const managerIdOf = (v: { manager?: ManagerId }): ManagerId => v.manager ?? 'onepassword';
export const labelOf = (id: ManagerId | undefined) => LABELS[id ?? 'onepassword'];

/** Which manager a token belongs to, or null when it is none of theirs. */
export function managerOfToken(t: string): ManagerId | null {
  const s = t.trim();
  if (/^ops_[A-Za-z0-9_\-+/=.]{40,4000}$/.test(s)) return 'onepassword';
  for (const [id, p] of Object.entries(PREFIX) as [ManagerId, string][]) if (new RegExp(`^${p}_[A-Za-z0-9_-]{16,6000}$`).test(s) && decodeToken(s, id)) return id;
  return null;
}
export const isLoginToken = (t: string) => managerOfToken(t) !== null;

/** A credential (a small JSON object) as one token line: `bw_…`, `kpx_…`. */
export function encodeToken(id: Exclude<ManagerId, 'onepassword'>, cred: Record<string, string>): string {
  return `${PREFIX[id]}_${Buffer.from(JSON.stringify(cred), 'utf8').toString('base64url')}`;
}
/** The credential in a token of that manager, or null. */
export function decodeToken(t: string, id: ManagerId): Record<string, string> | null {
  if (id === 'onepassword') return null;
  const p = `${PREFIX[id]}_`;
  if (!t.startsWith(p)) return null;
  try {
    const v = JSON.parse(Buffer.from(t.slice(p.length), 'base64url').toString('utf8')) as unknown;
    if (!v || typeof v !== 'object' || Array.isArray(v)) return null;
    const out: Record<string, string> = {};
    for (const [k, x] of Object.entries(v)) if (typeof x === 'string') out[k] = x;
    return out;
  } catch {
    return null;
  }
}

// ---------- running a CLI ----------

/** A throwaway private folder in memory (/dev/shm) for a CLI's own state; the caller removes it. */
export function scratchDir(prefix: string): string {
  const shm = fs.existsSync('/dev/shm') ? '/dev/shm' : os.tmpdir();
  const d = fs.mkdtempSync(path.join(shm, prefix));
  fs.chmodSync(d, 0o700);
  return d;
}

export type CliResult = { code: number | null; out: string; err: string };
/** Runs a CLI with exactly `env` (secrets only there or on stdin, never in argv), stdin closed after `input`. */
export function runCli(bin: string, args: string[], env: NodeJS.ProcessEnv, input?: string, timeoutMs = 60_000): Promise<CliResult> {
  return new Promise((resolve, reject) => {
    const p = spawn(bin, args, { env, stdio: ['pipe', 'pipe', 'pipe'] });
    let out = '';
    let err = '';
    const t = setTimeout(() => p.kill('SIGKILL'), timeoutMs);
    p.stdout.on('data', (d: Buffer) => (out.length < 20_000_000 ? (out += d.toString('utf8')) : undefined));
    p.stderr.on('data', (d: Buffer) => (err.length < 20_000 ? (err += d.toString('utf8')) : undefined));
    p.stdin.on('error', () => undefined);
    p.stdin?.on('error', () => {}); // EPIPE when it exited first: never crash the service
    p.stdin.end(input ?? '');
    p.on('error', (e) => {
      clearTimeout(t);
      reject(e);
    });
    p.on('close', (code) => {
      clearTimeout(t);
      resolve({ code, out, err });
    });
  });
}

/** The first line of a CLI's error output worth showing (never its environment). */
export function firstErrorLine(err: string, fallback: string): string {
  const lines = err.split('\n').map((l) => l.trim()).filter((l) => l && !/^at /.test(l) && !/could not find (dir|data file)/i.test(l));
  return (lines[0] ?? fallback).slice(0, 200);
}

/** The binary of a CLI: an override from the environment, else the first one that exists. */
export const findBin = (envVar: string, candidates: string[]): string | null => process.env[envVar] || candidates.find((b) => fs.existsSync(b)) || null;

// ---------- the registry ----------

const overrides = new Map<ManagerId, Manager>();
let loaded: Partial<Record<ManagerId, Manager>> | null = null;

async function others(): Promise<Partial<Record<ManagerId, Manager>>> {
  if (!loaded) {
    const [bw, kpx, own] = await Promise.all([import('./bitwarden.ts'), import('./keepassxc.ts'), import('./pwstore.ts')]);
    loaded = { bitwarden: bw.bitwarden, keepassxc: kpx.keepassxc, taskdesk: own.taskdeskManager };
  }
  return loaded;
}

/** 1Password over a given `op` runner (the tests pass a fake one). */
export const onePassword = (run: OpRunner = runOp): Manager => ({
  id: 'onepassword',
  label: LABELS.onepassword,
  listItems: (token, scope) => opListItems(run, token, scope),
  getItem: (token, scope, id) => opGetItem(run, token, scope, id),
  listCards: (token, scope) => opListCards(run, token, scope),
  getCard: (token, scope, id) => opGetCard(run, token, scope, id),
});

/** The manager of a vault. `run`: the `op` runner for 1Password (tests). */
export async function managerFor(id: ManagerId | undefined, run: OpRunner = runOp): Promise<Manager> {
  const m = id ?? 'onepassword';
  const o = overrides.get(m);
  if (o) return o;
  if (m === 'onepassword') return onePassword(run);
  const got = (await others())[m];
  if (!got) throw new Error(`Unknown password manager ${m}.`);
  return got;
}

/** For tests: replace a manager (null puts the real one back). */
export function _setManager(id: ManagerId, m: Manager | null) {
  if (m) overrides.set(id, m);
  else overrides.delete(id);
}

/** An item id as a manager makes them (1Password: 26 letters and digits; Bitwarden: a UUID; KeePassXC: 32 hex). */
export const ITEM_ID = /^[a-z0-9][a-z0-9-]{9,40}$/i;
