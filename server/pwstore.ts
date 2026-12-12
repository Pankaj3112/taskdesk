// Taskdesk's own password manager (docs/passwords.md): vaults of logins, cards and notes that live on this server.
// The default way to keep website logins; 1Password, Bitwarden and KeePassXC stay as connected managers
// (pwmanagers.ts), and their vaults can be copied in once or kept in sync.
//
// Every vault has a P-256 key pair. Each secret field of an item (username, password, one-time-code secret, notes, a
// card) is sealed on its own to the vault's PUBLIC key (sealed.ts, ECIES), with an AAD that names the person, the
// vault, the item and the field. So anyone with the public key can write (an import, a new item, a change of one
// field) without being able to read; reading needs the vault's PRIVATE key, which is the vault's "token"
// (`tdv_…`, pwmanagers.ts) and is kept by the vault's level:
//
//   free      the token is in the service-only store (tokenstore.ts), like a free 1Password vault: agents fill at once.
//   approval  the token is only sealed to the person's devices (the phone, the computer, or both) for "release", like
//             an on-request vault: every use needs Face ID / Touch ID, and the server holds it only for the seconds
//             of an approval.
//   never     the token is only sealed to the devices for "keep": agents can never use it; only the person's own
//             devices read it.
//
// Each device is a key holder of its own: a phone alone, a computer alone (Settings › Passwords › This computer), or
// both. Linking them (the pairing) gives each device the other's vaults: the phone seals its copies to the computer
// (setMacKey + `setKeepMac`), the computer seals its copies to the phone (`macShareNeeds` + `setKeepPhone`).
//
// Free and approval vaults are website-login vaults of sitelogins.ts (manager "taskdesk"), so login_fill,
// login_otp, login_list, card_fill and every approval work for them exactly as for the other managers; a never vault
// is not one. The phone also gets a "keep" copy of every vault's token, so its own app can read all of them.
//
// Moving down (approval → free, never → anything) needs the token, so only a device can do it; moving up and every
// write work here. Item titles, websites, folders and a card's last 4 digits are stored in the clear (the server
// needs them to match a site and to list them); everything else is sealed.
import fs from 'node:fs';
import path from 'node:path';
import { createECDH, createHash, randomBytes, randomInt } from 'node:crypto';
import { DATA_DIR } from './store.ts';
import { type Sealed, aadFor, isSealed, open, seal } from './sealed.ts';
import { type Manager, decodeToken, encodeToken, managerFor } from './pwmanagers.ts';
import { type CardMeta, type CardSecrets, type ItemMeta, type ItemSecrets, hostOf, parseTotp, slugOf, totpCode, totpLeft } from './onepass.ts';
import { byName, macKeyOf, phoneKeyOf, putVault, setPhoneRelease, removeVault as removeLoginVault, renameVault as renameLoginVault, setIndex, tokenHashOf, vaultsOf as loginVaultsOf } from './sitelogins.ts';
import { readLoginToken as readVaultToken } from './tokenstore.ts';
import type { ImportedItem } from './pwimport.ts';
import { suggestProtected, type SplitSuggestion } from './pwsplit.ts';

export type Level = 'free' | 'approval' | 'never';
export const LEVELS: Level[] = ['free', 'approval', 'never'];
const RANK: Record<Level, number> = { free: 0, approval: 1, never: 2 };
/** `secret`: a key that programs and agents use (an API key, a token, an OAuth client secret), not typed into a
 *  website: Settings › Secrets, `taskdesk secret`, server/secrets.ts. Its one sealed field is `value`. */
export type Kind = 'login' | 'card' | 'note' | 'passkey' | 'secret';
export type Field = 'username' | 'password' | 'otp' | 'notes' | 'card' | 'passkey' | 'value';
const FIELDS: Field[] = ['username', 'password', 'otp', 'notes', 'card', 'passkey', 'value'];
const KINDS: Kind[] = ['login', 'card', 'note', 'passkey', 'secret'];
/** The fields a change keeps in the history. */
const SECRET_FIELDS = ['username', 'password', 'otp', 'notes', 'card', 'passkey', 'value'] as const;
/** A secret's name for scripts (`taskdesk secret get NAME`, an env name) and its Keychain-style service. */
export const SECRET_NAME = /^[A-Za-z0-9][A-Za-z0-9._@-]{0,199}$/;
export const SECRET_SERVICE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/;
/** What the server keeps in the clear about a secret (never its value). */
export type SecretMeta = {
  /** The name scripts and agents use: `taskdesk secret get LINEAR_API_KEY`. */
  name: string;
  /** Keychain-style service of the kit (`taskdesk` for every key of the kit itself). */
  service: string;
  /** The last check (one cheap request to the service, kit/lib/secretcheck.mjs). */
  check?: { ok: boolean | null; at: number; detail?: string };
  /** The last read by an agent or a program: when, by whom (kit, a task), never the value. */
  lastUse?: { at: number; by: string; task?: string; taskTitle?: string };
  /** Moved in from an older store (server/secretmigrate.ts): which one. */
  from?: string;
  /** When a new value replaced the one it had: an old copy on the kit's computer is stale (never read, deleted). */
  replaced?: number;
  /** The move found another value for this name in an older store (`from`) than the vaults keep: the person picks
   *  (Settings › Secrets shows it as needing them); a new value settles it. */
  conflict?: { at: number; from: string };
};

export type StoredItem = {
  id: string;
  kind: Kind;
  title: string;
  /** The websites as given (https://…), and their hosts for the site match. */
  urls: string[];
  hosts: string[];
  folder?: string;
  /** Cards: the last 4 digits and MM/YYYY (not secret; the approval shows them). */
  last4?: string;
  exp?: string;
  /** Where it came from (an import or a connected vault): updating the same item again instead of adding a copy. */
  source?: string;
  createdAt: number;
  updatedAt: number;
  fields: Partial<Record<Field, Sealed>>;
  /** The values before each change (newest first, at most 10): a change never loses a password, so agents may make one. */
  history?: { at: number; fields: Partial<Record<Field, Sealed>>; /** an agent set these values (login_change) */ agent?: true }[];
  /** An agent set the current values (login_change): when they go into the history, they are the first to drop out. */
  agentSet?: true;
  /** Deleted into the archive (restorable); left out of every list and of the website logins. */
  archivedAt?: number;
  /** A secret's name, service, check and last use (kind `secret`). */
  secret?: SecretMeta;
};
/** A connected vault (1Password, Bitwarden, KeePassXC) copied in; `sync`: copied again every few hours. */
export type SyncFrom = { vault: string; sync: boolean; at?: number; error?: string; count?: number };
export type StoredVault = {
  v: 1;
  slug: string;
  name: string;
  level: Level;
  /** x9.63, base64. */
  publicKey: string;
  createdAt: number;
  /** The token sealed to the phone for "keep" (the phone's own reading; never handed back to the server). */
  keep?: Sealed;
  /** The same, sealed to the computer's logins key (sitelogins.ts MacKey): the computer's own reading, and what it
   *  seals to a newly linked phone. */
  keepMac?: Sealed;
  from?: SyncFrom;
  /** Source keys of items moved out to a protected vault: re-imports and syncs skip them without keeping any secrets here. */
  movedSources?: string[];
  items: StoredItem[];
};

const ID = /^[a-z0-9]{26}$/;
const SLUG = /^[a-z0-9][a-z0-9-]{0,62}$/;
const MAX_ITEMS = 20_000;

// ---------- devices ----------

const NO_DEVICE = 'A vault that needs your approval opens on your devices: set up the phone app (Settings › Protected › Website logins) or this computer (Settings › Passwords › This computer) first.';
/** The computer's logins key, once it is set up (by itself or added by the phone). */
const computerKey = (person: string) => {
  const m = macKeyOf(person);
  return m?.at ? m : undefined;
};
/** Whether the person has a device that can hold a vault's key (the phone, the computer). */
export const hasDevice = (person: string) => !!phoneKeyOf(person) || !!computerKey(person);
/** The computer's keep copy, only while it is sealed to the computer key the server has now. */
const keepMacOf = (person: string, v: StoredVault): Sealed | undefined => {
  const m = computerKey(person);
  return m && v.keepMac && isSealed(v.keepMac, m.publicKey) ? v.keepMac : undefined;
};
const keepPhoneOf = (person: string, v: StoredVault): Sealed | undefined => {
  const p = phoneKeyOf(person);
  return p && v.keep && isSealed(v.keep, p.publicKey) ? v.keep : undefined;
};

/** For linking, on the phone's side: the phone's keep copies of the vaults the computer has none of (the phone opens
 *  them with Face ID and seals them to the computer key itself, then sends them with `setKeepMac`). */
export function macKeepNeeds(person: string): Record<string, Sealed> {
  const out: Record<string, Sealed> = {};
  if (!computerKey(person)) return out;
  for (const v of storedVaults(person)) {
    const k = keepPhoneOf(person, v);
    if (k && !keepMacOf(person, v)) out[v.slug] = k;
  }
  return out;
}

/** The phone sealed its copies to the computer key (linking): each must be sealed to that key for "keep". */
export function setKeepMac(person: string, given: unknown): number {
  const m = computerKey(person);
  if (!m || !given || typeof given !== 'object') return 0;
  let n = 0;
  for (const [slug, box] of Object.entries(given as Record<string, unknown>)) {
    const v = SLUG.test(slug) ? read(person, slug) : null;
    if (!v) continue;
    if (!isSealed(box, m.publicKey)) throw new Error(`The copy of ${v.name} is not sealed to the computer key.`);
    v.keepMac = box as Sealed;
    write(person, v);
    n++;
  }
  return n;
}

/** For linking, on the computer's side: the vaults the phone has no copy of, with the computer's keep copy (the
 *  computer opens them with Touch ID and seals them to the phone key it trusts, then they come back to `setKeepPhone`).
 *  Only when a phone key is there. */
export function macShareNeeds(person: string): { slug: string; name: string; level: Level; keepMac: Sealed }[] {
  if (!phoneKeyOf(person)) return [];
  return storedVaults(person).flatMap((v) => {
    const k = keepMacOf(person, v);
    return k && !keepPhoneOf(person, v) ? [{ slug: v.slug, name: v.name, level: v.level, keepMac: k }] : [];
  });
}

/** The computer sealed its copies to the phone key (linking): the keep copy, and for an approval vault the release
 *  copy the phone approves with. */
export function setKeepPhone(person: string, given: unknown): number {
  const p = phoneKeyOf(person);
  if (!p || !given || typeof given !== 'object') return 0;
  let n = 0;
  for (const [slug, raw] of Object.entries(given as Record<string, unknown>)) {
    const v = SLUG.test(slug) ? read(person, slug) : null;
    const b = raw as { keep?: unknown; release?: unknown } | null;
    if (!v || !b) continue;
    if (!isSealed(b.keep, p.publicKey)) throw new Error(`The copy of ${v.name} is not sealed to the phone key.`);
    v.keep = b.keep as Sealed;
    write(person, v);
    if (v.level === 'approval' && b.release !== undefined && b.release !== null) {
      if (!isSealed(b.release, p.publicKey)) throw new Error(`The approval copy of ${v.name} is not sealed to the phone key.`);
      setPhoneRelease(person, v.slug, b.release as Sealed);
    }
    n++;
  }
  return n;
}

// ---------- files ----------

let rootOverride: string | null = null;
const root = () => rootOverride ?? path.join(DATA_DIR, 'passwords');
const dirOf = (person: string) => path.join(root(), person || '_single');
const fileOf = (person: string, slug: string) => {
  if (!SLUG.test(slug)) throw new Error('Bad vault id.');
  return path.join(dirOf(person), `${slug}.json`);
};

function read(person: string, slug: string): StoredVault | null {
  try {
    const v = JSON.parse(fs.readFileSync(fileOf(person, slug), 'utf8')) as StoredVault;
    return v && v.v === 1 && Array.isArray(v.items) ? v : null;
  } catch {
    return null;
  }
}
function write(person: string, v: StoredVault) {
  fs.mkdirSync(dirOf(person), { recursive: true, mode: 0o700 });
  const f = fileOf(person, v.slug);
  const tmp = `${f}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(v), { mode: 0o600 });
  fs.renameSync(tmp, f);
}
function mustRead(person: string, slug: unknown): StoredVault {
  const v = typeof slug === 'string' && SLUG.test(slug) ? read(person, slug) : null;
  if (!v) throw new Error('No such vault.');
  return v;
}
export function storedVaults(person: string): StoredVault[] {
  let names: string[] = [];
  try {
    names = fs.readdirSync(dirOf(person)).filter((n) => n.endsWith('.json'));
  } catch {
    return [];
  }
  return names.map((n) => read(person, n.slice(0, -5))).filter((v): v is StoredVault => !!v).sort((a, b) => a.createdAt - b.createdAt);
}

// ---------- keys and fields ----------

const newId = () => {
  const abc = 'abcdefghijklmnopqrstuvwxyz0123456789';
  let s = '';
  for (let i = 0; i < 26; i++) s += abc[randomInt(abc.length)];
  return s;
};
const publicOf = (priv: Buffer) => {
  const e = createECDH('prime256v1');
  e.setPrivateKey(priv);
  return e.getPublicKey().toString('base64');
};
/** A P-256 private key as 32 bytes: node's getPrivateKey() drops leading zero bytes (about 1 key in 256 has 31). */
const key32 = (priv: Buffer) => (priv.length >= 28 && priv.length < 32 ? Buffer.concat([Buffer.alloc(32 - priv.length), priv]) : priv);
const tokenOf = (person: string, slug: string, priv: Buffer) => encodeToken('taskdesk', { p: person, v: slug, k: key32(priv).toString('base64url') });

/** The person, vault and private key in a vault token, checked against the vault's public key. */
function keyOfToken(token: string): { person: string; vault: StoredVault; priv: Buffer } {
  const c = decodeToken(token.trim(), 'taskdesk');
  if (!c || typeof c.p !== 'string' || typeof c.v !== 'string' || typeof c.k !== 'string') throw new Error('Not a Taskdesk vault token.');
  // Tokens made before the padding may hold 31 bytes.
  const priv = key32(Buffer.from(c.k, 'base64url'));
  const vault = c.p && !/^[a-z0-9][a-z0-9-]{0,62}$/.test(c.p) ? null : SLUG.test(c.v) ? read(c.p, c.v) : null;
  if (!vault || priv.length !== 32) throw new Error('No such vault.');
  let pub = '';
  try {
    pub = publicOf(priv);
  } catch {
    /* not a key */
  }
  if (pub !== vault.publicKey) throw new Error('This key does not open the vault.');
  return { person: c.p, vault, priv };
}

/** The AAD of one sealed field: no field may hold a line break (two different tuples could give the same text). */
export function fieldAad(person: string, vault: string, item: string, field: Field): Buffer {
  for (const f of [person, vault, item]) if (/[\r\n]/.test(f)) throw new Error('A line break in a field name.');
  return Buffer.from(`taskdesk-pw/v1\n${person}\n${vault}\n${item}\n${field}`, 'utf8');
}
const sealField = (person: string, v: StoredVault, id: string, f: Field, plain: string) => seal(v.publicKey, plain, fieldAad(person, v.slug, id, f));
function openField(person: string, v: StoredVault, priv: Buffer, it: StoredItem, f: Field): string | undefined {
  const s = it.fields[f];
  if (!s) return undefined;
  return open(priv, v.publicKey, s, fieldAad(person, v.slug, it.id, f));
}

// ---------- items ----------

export type ItemInput = { /** the change is an agent's (login_change), set only by agentChange */ agent?: boolean; kind?: unknown; title?: unknown; urls?: unknown; folder?: unknown; username?: unknown; password?: unknown; otp?: unknown; notes?: unknown; card?: unknown; passkey?: unknown; value?: unknown; secret?: unknown };
const str = (v: unknown, max: number) => (typeof v === 'string' ? v.slice(0, max) : undefined);
/** An Android app's login (`androidapp://<package>`, how Bitwarden, 1Password, Google and the phone app store them):
 *  kept in `urls` so the phone fills that app, never a host (agents and login_fill match hosts only). */
export const appUrl = (u: string): string | null => {
  const m = /^androidapp:\/\/([A-Za-z][A-Za-z0-9_]*(?:\.[A-Za-z0-9_]+)+)\/?$/i.exec(u.trim());
  return m ? `androidapp://${m[1]}` : null;
};
const cleanUrls = (v: unknown): string[] => [...new Set((Array.isArray(v) ? v : typeof v === 'string' ? v.split(/[\s,]+/) : []).filter((u): u is string => typeof u === 'string').map((u) => appUrl(u) ?? u.trim()).filter((u) => u && (hostOf(u) || appUrl(u))))].slice(0, 10).map((u) => u.slice(0, 500));
const digits = (s: unknown) => (typeof s === 'string' ? s.replace(/\D/g, '') : '');

type Card = { name?: string; number: string; expMonth?: string; expYear?: string; cvc?: string; zip?: string };
function cleanCard(v: unknown): Card | null {
  if (!v || typeof v !== 'object') return null;
  const c = v as Record<string, unknown>;
  const number = digits(c.number);
  if (number.length < 12 || number.length > 19) throw new Error('A card number has 12 to 19 digits.');
  const m = digits(c.expMonth).padStart(2, '0');
  let y = digits(c.expYear);
  if (y.length === 2) y = `20${y}`;
  return { number, ...(str(c.name, 100) ? { name: str(c.name, 100) } : {}), ...(m !== '00' && +m <= 12 ? { expMonth: m } : {}), ...(y.length === 4 ? { expYear: y } : {}), ...(digits(c.cvc) ? { cvc: digits(c.cvc).slice(0, 4) } : {}), ...(str(c.zip, 20) ? { zip: str(c.zip, 20) } : {}) };
}

/**
 * A passkey (WebAuthn, docs/passwords.md "Passkeys"): one sealed `passkey` field with this JSON, made on a phone
 * (ios Passkeys.swift, android vault/Passkeys.kt) and never opened by the server or an agent. ES256 only; the sign
 * count stays 0 (like iCloud Keychain and Google Password Manager: a synced passkey has no counter a site could use).
 * The item's website is the relying party (`https://<rpId>`), its `username` field the account's name.
 */
export type Passkey = { v: 1; rpId: string; credentialId: string; userHandle: string; userName: string; userDisplayName?: string; key: string; alg: -7; createdAt: number };
const B64URL = /^[A-Za-z0-9_-]+$/;
const RPID = /^(?=.{1,253}$)([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*$/;
/** A passkey's JSON checked (the plain one; what the phones seal looks the same). */
export function cleanPasskey(v: unknown): Passkey {
  const o = (typeof v === 'string' ? JSON.parse(v) : v) as Record<string, unknown> | null;
  if (!o || typeof o !== 'object') throw new Error('A passkey is a JSON object.');
  const b = (k: string, min: number, max: number) => {
    const x = o[k];
    if (typeof x !== 'string' || !B64URL.test(x) || x.length < min || x.length > max) throw new Error(`passkey.${k} must be base64url.`);
    return x;
  };
  const rpId = typeof o.rpId === 'string' ? o.rpId.toLowerCase() : '';
  if (!RPID.test(rpId)) throw new Error('passkey.rpId must be a domain.');
  if (o.alg !== -7) throw new Error('Only ES256 passkeys (alg -7).');
  const key = b('key', 43, 43);
  if (Buffer.from(key, 'base64url').length !== 32) throw new Error('passkey.key must be a 32-byte P-256 key.');
  const userName = typeof o.userName === 'string' ? o.userName.slice(0, 200) : '';
  const display = typeof o.userDisplayName === 'string' && o.userDisplayName ? o.userDisplayName.slice(0, 200) : undefined;
  return { v: 1, rpId, credentialId: b('credentialId', 16, 1366), userHandle: b('userHandle', 1, 86), userName, ...(display ? { userDisplayName: display } : {}), key, alg: -7, createdAt: typeof o.createdAt === 'number' ? o.createdAt : Date.now() };
}

/** A secret's metadata as given (name, service; a check or a use only from Taskdesk itself), merged into what it had. */
function cleanSecretMeta(v: unknown, had?: SecretMeta): SecretMeta {
  const o = (v && typeof v === 'object' ? v : {}) as Record<string, unknown>;
  const name = typeof o.name === 'string' ? o.name.trim() : had?.name;
  const service = typeof o.service === 'string' && o.service.trim() ? o.service.trim() : (had?.service ?? 'taskdesk');
  if (!name || !SECRET_NAME.test(name)) throw new Error('A secret\'s name has letters, digits and . _ @ - only (like LINEAR_API_KEY).');
  if (!SECRET_SERVICE.test(service)) throw new Error('Not a service name.');
  const out: SecretMeta = { ...had, name, service };
  if (typeof o.from === 'string') out.from = o.from.slice(0, 60);
  return out;
}

/** Adds an item, or changes the given parts of one (`id`). A secret field set to "" is removed; one left out stays. */
export function putItem(person: string, slug: unknown, input: ItemInput & { id?: unknown }, source?: string, now = Date.now()): StoredItem {
  const v = mustRead(person, slug);
  const it = applyItem(person, v, input, source, now);
  write(person, v);
  publishIndex(person, v);
  return it;
}

/** At most 10 versions, newest first. Values an agent set drop out first (oldest first), so any number of agent
 *  changes never push out a value the person set, nor the original. Pure, for tests. */
export function trimHistory<T extends { agent?: true }>(all: T[], max = 10): T[] {
  const out = [...all];
  for (let i = out.length - 1; out.length > max && i >= 0; i--) if (out[i].agent) out.splice(i, 1);
  return out.slice(0, max);
}

function applyItem(person: string, v: StoredVault, input: ItemInput & { id?: unknown }, source: string | undefined, now: number, newIdGiven?: string): StoredItem {
  const had = typeof input.id === 'string' ? v.items.find((i) => i.id === input.id) : source ? v.items.find((i) => i.source === source) : undefined;
  if (typeof input.id === 'string' && !had) throw new Error('No such item.');
  if (!had && v.items.length >= MAX_ITEMS) throw new Error(`A vault holds at most ${MAX_ITEMS} items.`);
  const kind: Kind = KINDS.includes(input.kind as Kind) ? (input.kind as Kind) : had ? had.kind : 'login';
  const it: StoredItem = had ?? { id: newIdGiven ?? newId(), kind, title: '', urls: [], hosts: [], createdAt: now, updatedAt: now, fields: {} };
  it.kind = kind;
  if (input.urls !== undefined) {
    it.urls = cleanUrls(input.urls);
    it.hosts = [...new Set(it.urls.map((u) => hostOf(u)).filter((h): h is string => !!h))];
  }
  if (input.folder !== undefined) {
    const f = str(input.folder, 100)?.trim();
    if (f) it.folder = f;
    else delete it.folder;
  }
  const title = str(input.title, 120)?.trim();
  if (title) it.title = title;
  // The old values go into the history before a secret changes.
  if (had && Object.keys(had.fields).length && SECRET_FIELDS.some((f) => input[f] !== undefined && input[f] !== null)) {
    const all = [{ at: now, fields: { ...had.fields }, ...(had.agentSet ? { agent: true as const } : {}) }, ...(it.history ?? [])];
    it.history = trimHistory(all);
  }
  const secret = SECRET_FIELDS.some((f) => input[f] !== undefined && input[f] !== null);
  if (secret) {
    if (input.agent === true) it.agentSet = true;
    else delete it.agentSet;
  }
  for (const f of ['username', 'password', 'otp', 'notes'] as const) {
    const val = input[f];
    if (val === undefined || val === null) continue;
    if (typeof val !== 'string') throw new Error(`${f} must be text.`);
    const max = f === 'notes' ? 10_000 : 2_000;
    if (val === '') delete it.fields[f];
    else it.fields[f] = sealField(person, v, it.id, f, val.slice(0, max));
  }
  if (input.card !== undefined) {
    const c = input.card === null || input.card === '' ? null : cleanCard(input.card);
    if (c) {
      it.fields.card = sealField(person, v, it.id, 'card', JSON.stringify(c));
      it.last4 = c.number.slice(-4);
      if (c.expMonth && c.expYear) it.exp = `${c.expMonth}/${c.expYear}`;
      else delete it.exp;
    } else {
      delete it.fields.card;
      delete it.last4;
      delete it.exp;
    }
  }
  if (input.value !== undefined && input.value !== null) {
    if (typeof input.value !== 'string') throw new Error('value must be text.');
    if (input.value.length > 64 * 1024 || input.value.includes('\0')) throw new Error('That is not a key.');
    if (input.value === '') delete it.fields.value;
    else it.fields.value = sealField(person, v, it.id, 'value', input.value);
  }
  if (input.secret !== undefined && input.secret !== null) it.secret = cleanSecretMeta(input.secret, it.secret);
  if (it.kind === 'secret' && !it.secret) throw new Error('A secret needs a name (like LINEAR_API_KEY).');
  if (input.passkey !== undefined && input.passkey !== null) {
    if (input.passkey === '') delete it.fields.passkey;
    else {
      const pk = cleanPasskey(input.passkey);
      it.fields.passkey = sealField(person, v, it.id, 'passkey', JSON.stringify(pk));
      if (!it.urls.length) {
        it.urls = [`https://${pk.rpId}`];
        it.hosts = [pk.rpId];
      }
    }
  }
  if (!it.title && it.secret) it.title = it.secret.name;
  if (!it.title) it.title = it.hosts[0] ?? (typeof input.username === 'string' && input.username.trim() ? input.username.trim().slice(0, 120) : 'Untitled');
  if (source) it.source = source;
  it.updatedAt = now;
  if (!had) v.items.push(it);
  return it;
}

/** The phone's own change (ios PasswordVaults.swift): it sealed the secret fields itself to the vault's public key
 *  (`fieldAad`), so a vault's secrets never pass the server in the clear, also for "never" vaults. `fields`: a sealed
 *  box sets a field, null removes it, a field left out stays. The rest (title, websites, folder) as in `putItem`. */
export function putSealedItem(person: string, slug: unknown, input: { id?: unknown; kind?: unknown; title?: unknown; urls?: unknown; folder?: unknown; last4?: unknown; exp?: unknown; fields?: unknown }, now = Date.now()): StoredItem {
  const v = mustRead(person, slug);
  const fields = (input.fields && typeof input.fields === 'object' ? input.fields : {}) as Record<string, unknown>;
  for (const [f, s] of Object.entries(fields)) {
    if (!FIELDS.includes(f as Field)) throw new Error(`Unknown field ${f}.`);
    if (s !== null && !isSealed(s, v.publicKey)) throw new Error(`${f} is not sealed to this vault.`);
  }
  // The item's id is in every field's AAD: a new item's id comes from the phone, which sealed with it.
  if (typeof input.id === 'string' && !ID.test(input.id)) throw new Error('Bad item id.');
  const known = typeof input.id === 'string' && v.items.some((i) => i.id === input.id);
  const it = applyItem(person, v, { kind: input.kind, title: input.title, urls: input.urls, folder: input.folder, ...(known ? { id: input.id } : {}) }, undefined, now, typeof input.id === 'string' && !known ? input.id : undefined);
  const changes = Object.keys(fields).length > 0;
  if (known && changes && Object.keys(it.fields).length) it.history = [{ at: now, fields: { ...it.fields } }, ...(it.history ?? [])].slice(0, 10);
  for (const [f, s] of Object.entries(fields)) {
    if (s === null) delete it.fields[f as Field];
    else it.fields[f as Field] = s as Sealed;
  }
  if (it.kind === 'card') {
    const l4 = digits(input.last4);
    if (l4.length === 4) it.last4 = l4;
    if (typeof input.exp === 'string' && /^\d{2}\/\d{4}$/.test(input.exp)) it.exp = input.exp;
    if (fields.card === null) {
      delete it.last4;
      delete it.exp;
    }
  }
  write(person, v);
  publishIndex(person, v);
  return it;
}

/** Everything the phone needs to read and change the vaults itself: the sealed fields and its own "keep" copy of each
 *  vault's key (never the key itself). The history stays on the server. */
export function phoneVaultsOf(person: string) {
  return storedVaults(person).map((v) => ({
    slug: v.slug,
    name: v.name,
    level: v.level,
    publicKey: v.publicKey,
    keep: v.keep ?? null,
    from: v.from ?? null,
    // Secrets (kind `secret`) stay off the phones for now: their apps list and edit website items only, and a phone
    // that does not know the kind must never turn one into a login. Settings › Secrets on the web has them.
    items: v.items.filter((i) => i.kind !== 'secret').map((i) => ({ id: i.id, kind: i.kind, title: i.title, urls: i.urls, hosts: i.hosts, folder: i.folder ?? null, last4: i.last4 ?? null, exp: i.exp ?? null, updatedAt: i.updatedAt, archived: !!i.archivedAt, versions: i.history?.length ?? 0, fields: i.fields })),
  }));
}

/** Deletes an item: into the archive (restorable), or for good with `archive: false`. */
export function deleteItem(person: string, slug: unknown, id: unknown, archive = true): boolean {
  const v = mustRead(person, slug);
  const it = v.items.find((i) => i.id === id);
  if (!it) return false;
  if (archive) it.archivedAt = Date.now();
  else v.items = v.items.filter((i) => i !== it);
  write(person, v);
  publishIndex(person, v);
  return true;
}

/** What the person sees of an item without opening it (no secrets). `user`: a free vault's username. */
export function restoreItem(person: string, slug: unknown, id: unknown): boolean {
  const v = mustRead(person, slug);
  const it = v.items.find((i) => i.id === id && i.archivedAt);
  if (!it) return false;
  delete it.archivedAt;
  write(person, v);
  publishIndex(person, v);
  return true;
}

export function itemView(it: StoredItem, user?: string) {
  return { id: it.id, archived: !!it.archivedAt, versions: it.history?.length ?? 0, kind: it.kind, title: it.title, urls: it.urls, hosts: it.hosts, folder: it.folder ?? null, last4: it.last4 ?? null, exp: it.exp ?? null, has: FIELDS.filter((f) => it.fields[f]), updatedAt: it.updatedAt, ...(user !== undefined ? { user } : {}) };
}

/** An item's secrets: only for the person themself, only with the vault's token (a free vault, or one handed over). */
export function revealItem(person: string, slug: unknown, id: unknown, token?: string): { username?: string; password?: string; otp?: string; notes?: string; card?: Card; passkey?: Passkey; value?: string } {
  const v = mustRead(person, slug);
  const priv = privOf(person, v, token);
  const it = v.items.find((i) => i.id === id);
  if (!it) throw new Error('No such item.');
  const out: Record<string, unknown> = {};
  for (const f of FIELDS) {
    const s = openField(person, v, priv, it, f);
    if (s !== undefined) out[f] = f === 'card' || f === 'passkey' ? JSON.parse(s) : s;
  }
  return out as ReturnType<typeof revealItem>;
}

/** The current one-time code of a login with a code secret (never the secret itself): the code, the seconds it is still
 *  valid and the period, so the app counts down and asks again when it runs out. Same rules as revealItem. */
export function itemCode(person: string, slug: unknown, id: unknown, now = Date.now(), token?: string): { code: string; left: number; period: number } {
  const otp = revealItem(person, slug, id, token).otp;
  if (!otp) throw new Error('This item has no one-time code.');
  const t = parseTotp(otp);
  return { code: totpCode(t, now), left: totpLeft(t, now), period: t.period };
}

/** The private key of a vault: from the token given, else (free vaults) the service-only store. */
function privOf(person: string, v: StoredVault, token?: string): Buffer {
  const t = token ?? (v.level === 'free' ? readVaultToken(person, v.slug) : null);
  if (!t) throw new Error(v.level === 'free' ? 'The key of this vault is missing on the server.' : `${v.name} only opens on your phone or computer (Face ID / Touch ID).`);
  const k = keyOfToken(t);
  if (k.person !== person || k.vault.slug !== v.slug) throw new Error('This key belongs to another vault.');
  return k.priv;
}

/** Moves (or copies) an item into another vault: it is read with the source's key, so only out of a free vault here. */
export function moveItem(person: string, from: unknown, id: unknown, to: unknown, copy = false): StoredItem {
  const src = mustRead(person, from);
  const dst = mustRead(person, to);
  if (src.slug === dst.slug) throw new Error('That is the same vault.');
  const it = src.items.find((i) => i.id === id);
  if (!it) throw new Error('No such item.');
  const s = revealItem(person, src.slug, it.id);
  const made = putItem(person, dst.slug, { kind: it.kind, title: it.title, urls: it.urls, folder: it.folder ?? '', ...s, card: s.card ?? undefined, passkey: s.passkey ?? undefined, ...(it.secret ? { secret: it.secret } : {}) });
  if (!copy) deleteItem(person, src.slug, it.id);
  return made;
}

function parseMoveIds(ids: unknown): string[] {
  if (!Array.isArray(ids) || ids.length === 0) throw new Error('Pick at least one item to move.');
  const unique = [...new Set(ids.filter((x): x is string => typeof x === 'string' && x.length > 0))].slice(0, 5000);
  if (unique.length === 0) throw new Error('Pick at least one item to move.');
  return unique;
}

/** Checks that a batch move out of `from` with `ids` is valid before any destination vault is created. */
export function checkMoveItems(person: string, from: unknown, ids: unknown): void {
  const src = mustRead(person, from);
  parseMoveIds(ids);
  privOf(person, src);
}

/** Moves many items out of a free vault into another vault in one write per vault (guided split after import, #927).
 *  Writes destination first, then removes the moved items from the source vault (leaving no server-readable copy) and
 *  records only their opaque source keys in `movedSources`, so re-importing the same export or syncing a connected
 *  vault skips them instead of adding them back to the free vault. */
export function moveItems(person: string, from: unknown, ids: unknown, to: unknown): { moved: number; missing: number } {
  const src = mustRead(person, from);
  const dst = mustRead(person, to);
  if (src.slug === dst.slug) throw new Error('That is the same vault.');
  const unique = parseMoveIds(ids);
  const priv = privOf(person, src);
  const movedIds = new Set<string>();
  const movedSrc = new Set(src.movedSources ?? []);
  let missing = 0;
  const now = Date.now();
  for (const id of unique) {
    const it = src.items.find((i) => i.id === id && !i.archivedAt);
    if (!it) {
      missing++;
      continue;
    }
    const s: Record<string, unknown> = {};
    for (const f of FIELDS) {
      const val = openField(person, src, priv, it, f);
      if (val !== undefined) s[f] = f === 'card' || f === 'passkey' ? JSON.parse(val) : val;
    }
    const made = applyItem(
      person,
      dst,
      {
        kind: it.kind,
        title: it.title,
        urls: it.urls,
        folder: it.folder ?? '',
        username: (s.username as string | undefined) ?? '',
        password: (s.password as string | undefined) ?? '',
        otp: (s.otp as string | undefined) ?? '',
        notes: (s.notes as string | undefined) ?? '',
        card: (s.card as Card | undefined) ?? null,
        passkey: (s.passkey as Passkey | undefined) ?? null,
      },
      it.source,
      now,
    );
    if (it.history?.length) {
      const history: NonNullable<StoredItem['history']> = [];
      for (const h of it.history) {
        const fields: Partial<Record<Field, Sealed>> = {};
        for (const f of FIELDS) {
          const box = h.fields[f];
          if (!box) continue;
          const plain = open(priv, src.publicKey, box, fieldAad(person, src.slug, it.id, f));
          fields[f] = sealField(person, dst, made.id, f, plain);
        }
        if (Object.keys(fields).length) history.push({ at: h.at, fields, ...(h.agent ? { agent: true as const } : {}) });
      }
      if (history.length) made.history = trimHistory([...(made.history ?? []), ...history]);
    }
    if (it.agentSet) made.agentSet = true;
    if (it.source) movedSrc.add(it.source);
    movedIds.add(it.id);
  }
  if (movedIds.size > 0) {
    write(person, dst);
    publishIndex(person, dst);
    src.items = src.items.filter((it) => !movedIds.has(it.id));
    if (movedSrc.size > 0) src.movedSources = [...movedSrc].slice(-10_000);
    write(person, src);
    // Both vaults are already durably updated: a derived site-logins index write failure must not abort the move
    // or trigger caller rollback (which would delete a newly created destination vault after src lost the items).
    try {
      publishIndex(person, src);
    } catch (e) {
      console.error(`[passwords] ${person}: could not refresh source vault index after move: ${String(e)}`);
    }
  }
  return { moved: movedIds.size, missing };
}

/** Banking, shopping, and card items currently in a free vault that could be moved to a protected vault (#927). */
export function splitSuggestionsOf(person: string, slug: unknown): SplitSuggestion[] {
  const v = mustRead(person, slug);
  if (v.level !== 'free') return [];
  return suggestProtected(v.items.filter((i) => !i.archivedAt));
}

// ---------- vaults ----------

export function createVault(person: string, input: { name: unknown; level: unknown }, now = Date.now()): StoredVault {
  const name = String(input.name ?? '').trim();
  if (!name || name.length > 100) throw new Error('A vault name is needed.');
  if (!LEVELS.includes(input.level as Level)) throw new Error('level must be "free", "approval" or "never".');
  const level = input.level as Level;
  const base = slugOf(name);
  if (!SLUG.test(base)) throw new Error('Bad vault name.');
  const named = storedVaults(person).find((x) => x.name.toLowerCase() === name.toLowerCase());
  if (named) throw new Error(`There is a vault called ${named.name} already.`);
  // One name space with the connected vaults: a website-login vault of another manager may not be overwritten.
  const other = loginVaultsOf(person).find((x) => x.slug === base || x.name.toLowerCase() === name.toLowerCase());
  if (other && other.manager !== 'taskdesk') throw new Error(`${other.name} is a connected vault already: pick another name.`);
  // A renamed vault keeps its slug (renameVault): a new vault with that old name gets the next free one.
  let slug = base;
  for (let i = 2; read(person, slug) || loginVaultsOf(person).some((x) => x.slug === slug); i++) slug = `${base.slice(0, 36)}-${i}`;
  if (level !== 'free' && !hasDevice(person)) throw new Error(NO_DEVICE);
  const e = createECDH('prime256v1');
  e.generateKeys();
  const priv = e.getPrivateKey();
  const v: StoredVault = { v: 1, slug, name, level, publicKey: e.getPublicKey().toString('base64'), createdAt: now, items: [] };
  write(person, v);
  try {
    publish(person, v, tokenOf(person, slug, priv));
  } catch (err) {
    fs.rmSync(fileOf(person, slug), { force: true });
    throw err;
  }
  return read(person, slug)!;
}

/** Puts a vault's token where its level says (see the top) and its list into the website logins. */
function publish(person: string, v: StoredVault, token: string) {
  const had = loginVaultsOf(person).find((x) => x.slug === v.slug);
  // Never remove a vault of another password manager that has the same slug (it would lose its setup and token).
  // Checked before anything is written.
  if (had && had.manager !== 'taskdesk') throw new Error(`A vault "${had.name}" from another password manager uses the same name; rename one of them.`);
  const phone = phoneKeyOf(person);
  const mac = computerKey(person);
  v.keep = phone ? seal(phone.publicKey, token, aadFor('keep', person, v.slug)) : undefined;
  v.keepMac = mac ? seal(mac.publicKey, token, aadFor('keep', person, v.slug)) : undefined;
  write(person, v);
  const tier = v.level === 'free' ? 'free' : v.level === 'approval' ? 'request' : null;
  if (had && had.tier !== tier) removeLoginVault(person, v.slug);
  if (!tier) return;
  const index = indexOf(person, v, v.level === 'free' ? keyOfToken(token).priv : null);
  // The slug stays the vault's id after a rename (renameVault): never the slug of its name now.
  if (tier === 'free') putVault(person, { slug: v.slug, name: v.name, account: 'Taskdesk', tier, manager: 'taskdesk', token, index });
  else {
    putVault(person, {
      slug: v.slug,
      name: v.name,
      account: 'Taskdesk',
      tier,
      manager: 'taskdesk',
      ...(phone ? { sealed: seal(phone.publicKey, token, aadFor('release', person, v.slug)) } : {}),
      ...(mac ? { sealedMac: seal(mac.publicKey, token, aadFor('release', person, v.slug)) } : {}),
      tokenHash: tokenHashOf(token),
      index,
    });
  }
}

/** The website-login list of a vault (no secrets; a free vault's usernames as a hint). */
function indexOf(person: string, v: StoredVault, priv: Buffer | null): ItemMeta[] {
  return live(v)
    .filter((i) => i.kind === 'login' && i.hosts.length)
    .map((i) => {
      const user = priv ? openField(person, v, priv, i, 'username') : undefined;
      const fill = i.fields.username || i.fields.password || i.fields.otp;
      return { id: i.id, title: i.title, hosts: i.hosts, ...(user ? { user } : {}), ...(fill ? {} : { fill: false as const }) };
    });
}
const live = (v: StoredVault) => v.items.filter((i) => !i.archivedAt);
const cardsOf = (v: StoredVault): CardMeta[] => live(v).filter((i) => i.kind === 'card' && i.last4).map((i) => ({ id: i.id, title: i.title, last4: i.last4!, ...(i.exp ? { exp: i.exp } : {}) }));

/** The website logins learn the new list (after every write). */
function publishIndex(person: string, v: StoredVault) {
  if (v.level === 'never' || !loginVaultsOf(person).some((x) => x.slug === v.slug && x.manager === 'taskdesk')) return;
  const priv = v.level === 'free' ? (() => {
    const t = readVaultToken(person, v.slug);
    return t ? keyOfToken(t).priv : null;
  })() : null;
  setIndex(person, { slug: v.slug, name: v.name, index: indexOf(person, v, priv), cards: cardsOf(v) });
}

/** A new level. Up (free → approval → never) works here; down needs the vault's key, so only with a token the phone
 *  handed over (`token`). */
export function setLevel(person: string, slug: unknown, level: unknown, token?: string): StoredVault {
  const v = mustRead(person, slug);
  if (!LEVELS.includes(level as Level)) throw new Error('level must be "free", "approval" or "never".');
  const to = level as Level;
  if (to === v.level) return v;
  if (to !== 'free' && !hasDevice(person)) throw new Error(NO_DEVICE);
  const t = token ?? (v.level === 'free' ? readVaultToken(person, v.slug) : null);
  if (!t) {
    if (RANK[to] < RANK[v.level]) throw new Error(`Only your phone can make ${v.name} less protected (your devices hold the key).`);
    // approval → never: the key is not on the server; dropping the release boxes is all it takes.
    v.level = to;
    write(person, v);
    if (loginVaultsOf(person).some((x) => x.slug === v.slug && x.manager === 'taskdesk')) removeLoginVault(person, v.slug);
    return v;
  }
  const k = keyOfToken(t);
  if (k.person !== person || k.vault.slug !== v.slug) throw new Error('This key belongs to another vault.');
  v.level = to;
  publish(person, v, t);
  return read(person, v.slug)!;
}

/** A new name. The slug stays: it is the vault's id everywhere (the sealed fields' AAD, the tokens, the website
 *  logins, login_fill/login_change, the phones), so nothing has to be sealed again and agents keep using it. */
export function renameVault(person: string, slug: unknown, name: unknown): StoredVault {
  const v = mustRead(person, slug);
  const n = String(name ?? '').trim().replace(/\s+/g, ' ');
  if (!n || n.length > 100) throw new Error('A vault name is needed (at most 100 characters).');
  if (n === v.name) return v;
  const same = (x: { slug: string; name: string }) => x.slug !== v.slug && x.name.toLowerCase() === n.toLowerCase();
  const clash = storedVaults(person).find(same) ?? loginVaultsOf(person).find(same);
  if (clash) throw new Error(`There is a vault called ${clash.name} already.`);
  v.name = n;
  write(person, v);
  renameLoginVault(person, v.slug, n);
  return v;
}

export function deleteVault(person: string, slug: unknown): boolean {
  const v = mustRead(person, slug);
  if (loginVaultsOf(person).some((x) => x.slug === v.slug && x.manager === 'taskdesk')) removeLoginVault(person, v.slug);
  fs.rmSync(fileOf(person, v.slug), { force: true });
  return true;
}

/** The phone got a new key (a new phone, a reinstall): the keep copies of the free vaults follow (others need the old
 *  phone or stay unreadable there; the server cannot open them). */
export function resealForPhone(person: string): number {
  let n = 0;
  for (const v of storedVaults(person)) {
    if (v.level !== 'free') continue;
    const t = readVaultToken(person, v.slug);
    if (!t) continue;
    try {
      publish(person, v, t);
      n++;
    } catch (e) {
      console.error(`[passwords] ${person || 'single'}: ${v.slug} not resealed: ${(e as Error).message}`);
    }
  }
  return n;
}

// ---------- overview ----------

export function overviewOf(person: string) {
  return storedVaults(person).map((v) => ({
    slug: v.slug,
    name: v.name,
    level: v.level,
    logins: live(v).filter((i) => i.kind === 'login').length,
    cards: live(v).filter((i) => i.kind === 'card').length,
    notes: live(v).filter((i) => i.kind === 'note').length,
    passkeys: live(v).filter((i) => i.kind === 'passkey').length,
    secrets: live(v).filter((i) => i.kind === 'secret').length,
    archived: v.items.length - live(v).length,
    onPhone: !!v.keep,
    onComputer: !!keepMacOf(person, v),
    from: v.from ?? null,
    createdAt: v.createdAt,
  }));
}

export function itemsOf(person: string, slug: unknown) {
  const v = mustRead(person, slug);
  let priv: Buffer | null = null;
  if (v.level === 'free') {
    const t = readVaultToken(person, v.slug);
    priv = t ? keyOfToken(t).priv : null;
  }
  // Secrets have a page of their own (Settings › Secrets, server/secrets.ts).
  return v.items.filter((i) => i.kind !== 'secret').map((i) => itemView(i, priv ? (openField(person, v, priv, i, 'username') ?? '') : undefined)).sort((a, b) => a.title.localeCompare(b.title));
}

// ---------- import ----------

const sourceKey = (kind: string, parts: string[]) => `${kind}:${createHash('sha256').update(parts.join('\u0000')).digest('hex').slice(0, 24)}`;

/** Imported items (pwimport.ts) into a vault. The same item imported again (same source id, or the same title,
 *  websites and username) is updated, not added twice. */
/** `addOnly` (an agent's import): items already in the vault stay as they are (counted as skipped), only new ones go in. */
export function importItems(person: string, slug: unknown, items: ImportedItem[], origin: string, addOnly = false): { added: number; updated: number; failed: number; kept?: number } {
  const v = mustRead(person, slug);
  let added = 0;
  let updated = 0;
  let failed = 0;
  let kept = 0;
  const moved = new Set(v.movedSources ?? []);
  for (const it of items) {
    const key = it.sourceId ? sourceKey(origin, [it.sourceId]) : sourceKey('file', [it.kind, it.title, ...it.urls, it.username ?? '', it.card?.number.slice(-4) ?? '']);
    if (moved.has(key)) {
      kept++;
      continue;
    }
    const had = v.items.some((x) => x.source === key);
    if (had && addOnly) {
      kept++;
      continue;
    }
    try {
      applyItem(person, v, { kind: it.kind, title: it.title, urls: it.urls, folder: it.folder ?? '', username: it.username ?? '', password: it.password ?? '', otp: it.totp ?? '', notes: it.notes ?? '', card: it.card ?? null }, key, Date.now());
      if (had) updated++;
      else added++;
    } catch {
      failed++;
    }
  }
  write(person, v);
  publishIndex(person, v);
  return { added, updated, failed, ...(addOnly ? { kept } : {}) };
}

// ---------- copying in a connected vault ----------

/** Copies every login of a connected free vault (1Password, Bitwarden, KeePassXC on this server) into a Taskdesk
 *  vault; `sync` copies it again every few hours. Only free connected vaults: an on-request or item vault has no
 *  token here, so it is imported from a file instead. */
export async function copyConnected(person: string, from: unknown, to: unknown, sync: boolean): Promise<{ added: number; updated: number; failed: number }> {
  const src = loginVaultsOf(person).find((x) => x.slug === from);
  if (!src || src.manager === 'taskdesk') throw new Error('No such connected vault.');
  if (src.tier !== 'free') throw new Error(`${src.name} asks you for each use, so the server cannot read it: export it from the app and import the file.`);
  const v = mustRead(person, to);
  const token = readVaultToken(person, src.slug);
  if (!token) throw new Error(`The token of ${src.name} is missing on the server.`);
  const m = await managerFor(src.manager);
  // A vault renamed in its password manager: the read finds it by its new name (and keeps it).
  const list = await byName(person, src, token, undefined, (name) => m.listItems(token, name));
  const items: ImportedItem[] = [];
  let failed = 0;
  for (const meta of list.slice(0, 5000)) {
    try {
      const { meta: full, secrets: s } = await m.getItem(token, src.name, meta.id);
      if (!full) continue;
      items.push({ kind: 'login', title: full.title, urls: full.hosts.map((h) => `https://${h}`), username: s.username, password: s.password, totp: s.otp, sourceId: `${src.slug}/${full.id}`, folder: src.name });
    } catch {
      failed++;
    }
  }
  const r = importItems(person, v.slug, items, `connected:${src.manager}`);
  const after = mustRead(person, v.slug);
  after.from = { vault: src.slug, sync, at: Date.now(), count: items.length, ...(failed ? { error: `${failed} items could not be read` } : {}) };
  write(person, after);
  return { ...r, failed: r.failed + failed };
}

export function stopSync(person: string, slug: unknown) {
  const v = mustRead(person, slug);
  if (v.from) v.from.sync = false;
  write(person, v);
}

const SYNC_MS = 6 * 3600_000;
/** Every vault that keeps a connected one in sync, copied again when due (a timer of the service). */
export async function syncDue(now = Date.now()): Promise<number> {
  let n = 0;
  let people: string[] = [];
  try {
    people = fs.readdirSync(root());
  } catch {
    return 0;
  }
  for (const dir of people) {
    const person = dir === '_single' ? '' : dir;
    for (const v of storedVaults(person)) {
      if (!v.from?.sync || now - (v.from.at ?? 0) < SYNC_MS) continue;
      try {
        await copyConnected(person, v.from.vault, v.slug, true);
        n++;
      } catch (e) {
        const again = read(person, v.slug);
        if (again?.from) {
          again.from = { ...again.from, at: now, error: (e as Error).message.slice(0, 200) };
          write(person, again);
        }
      }
    }
  }
  return n;
}

// ---------- passwords ----------

/** A strong password: letters, digits and a few symbols, at least one of each kind. */
export function generatePassword(length = 24, symbols = true): string {
  const n = Math.min(Math.max(length, 12), 128);
  const sets = ['abcdefghijkmnopqrstuvwxyz', 'ABCDEFGHJKLMNPQRSTUVWXYZ', '23456789', ...(symbols ? ['-_.!@#%+='] : [])];
  const all = sets.join('');
  for (;;) {
    let s = '';
    for (let i = 0; i < n; i++) s += all[randomInt(all.length)];
    if (sets.every((set) => [...s].some((c) => set.includes(c)))) return s;
  }
}

// ---------- the manager (pwmanagers.ts) ----------

function itemOf(token: string, id: string) {
  const { person, vault, priv } = keyOfToken(token);
  const it = ID.test(id) ? live(vault).find((i) => i.id === id) : undefined;
  return { person, vault, priv, it };
}

/** Taskdesk's own vaults as a password manager: the token is the vault's key, the scope its name. */
export const taskdeskManager: Manager = {
  id: 'taskdesk',
  label: 'Taskdesk',
  async listItems(token) {
    const { person, vault, priv } = keyOfToken(token);
    return indexOf(person, vault, priv);
  },
  async getItem(token, _scope, id) {
    const { person, vault, priv, it } = itemOf(token, id);
    if (!it || it.kind !== 'login') return { meta: null, secrets: {} };
    const s: ItemSecrets = {};
    for (const f of ['username', 'password', 'otp'] as const) {
      const val = openField(person, vault, priv, it, f);
      if (val) s[f] = val;
    }
    return { meta: { id: it.id, title: it.title, hosts: it.hosts }, secrets: s };
  },
  async listCards(token) {
    return cardsOf(keyOfToken(token).vault);
  },
  async getSecrets(token, ids) {
    return secretValuesWithToken(token, ids);
  },
  async getCard(token, _scope, id) {
    const { person, vault, priv, it } = itemOf(token, id);
    if (!it || it.kind !== 'card' || !it.last4) return { meta: null, secrets: null };
    const raw = openField(person, vault, priv, it, 'card');
    if (!raw) return { meta: null, secrets: null };
    const c = JSON.parse(raw) as Card;
    const s: CardSecrets = { number: c.number, ...(c.name ? { name: c.name } : {}), ...(c.expMonth ? { expMonth: c.expMonth } : {}), ...(c.expYear ? { expYear: c.expYear } : {}), ...(c.cvc ? { cvc: c.cvc } : {}), ...(c.zip ? { zip: c.zip } : {}), changedAt: new Date(it.updatedAt).toISOString() };
    return { meta: { id: it.id, title: it.title, last4: it.last4, ...(it.exp ? { exp: it.exp } : {}) }, secrets: s };
  },
};

/** For tests: keep the vaults in another folder. */
export function _setRoot(dir: string | null) {
  rootOverride = dir;
}
export const _tokenOf = tokenOf;
export const _keyOfToken = keyOfToken;
export { isSealed };

// ---------- secrets (server/secrets.ts is the one place that uses these) ----------

/** Every live secret of the person, with its vault (no values). */
export function secretItemsOf(person: string): { vault: StoredVault; item: StoredItem }[] {
  return storedVaults(person).flatMap((vault) => live(vault).filter((i) => i.kind === 'secret' && i.secret).map((item) => ({ vault, item })));
}
/** An archived secret by name (a deleted one stays deleted: the kit's old copy must not come back through it). */
export function archivedSecretOf(person: string, service: string, name: string): boolean {
  return storedVaults(person).some((v) => v.items.some((i) => i.kind === 'secret' && i.archivedAt && i.secret?.name === name && i.secret.service === service));
}
/** `service/name` of every archived secret that has no live one of the same name. */
export function archivedSecretKeys(person: string): string[] {
  const live = new Set(secretItemsOf(person).map(({ item }) => `${item.secret!.service}/${item.secret!.name}`));
  const out = new Set<string>();
  for (const v of storedVaults(person)) for (const i of v.items) if (i.kind === 'secret' && i.archivedAt && i.secret && !live.has(`${i.secret.service}/${i.secret.name}`)) out.add(`${i.secret.service}/${i.secret.name}`);
  return [...out];
}
/** A secret's value: with the vault's token given (an approval), else a free vault's own. */
export function openSecretValue(person: string, slug: string, id: string, token?: string): string | null {
  const v = mustRead(person, slug);
  const it = v.items.find((i) => i.id === id && i.kind === 'secret');
  if (!it) throw new Error('No such secret.');
  return openField(person, v, privOf(person, v, token), it, 'value') ?? null;
}
/** The values of these secrets with a vault token an approval handed over (sitelogins.ts approveLogin). */
export function secretValuesWithToken(token: string, ids: string[]): Map<string, { name: string; value: string }> {
  const { person, vault, priv } = keyOfToken(token);
  const out = new Map<string, { name: string; value: string }>();
  for (const it of live(vault)) {
    if (it.kind !== 'secret' || !it.secret || !ids.includes(it.id)) continue;
    const value = openField(person, vault, priv, it, 'value');
    if (value) out.set(it.id, { name: it.secret.name, value });
  }
  return out;
}
/** Deletes for good (no archive) every secret of these services: items that must never be in a vault. Returns how many. */
export function purgeSecretsOf(person: string, services: Set<string>): number {
  let n = 0;
  for (const v of storedVaults(person)) {
    const keep = v.items.filter((i) => !(i.kind === 'secret' && i.secret && services.has(i.secret.service)));
    if (keep.length === v.items.length) continue;
    n += v.items.length - keep.length;
    const raw = read(person, v.slug);
    if (!raw) continue;
    raw.items = raw.items.filter((i) => !(i.kind === 'secret' && i.secret && services.has(i.secret.service)));
    write(person, raw);
    publishIndex(person, raw);
  }
  return n;
}

/** Notes a use or a check of a secret (metadata only). */
export function noteSecret(person: string, slug: string, id: string, patch: { lastUse?: SecretMeta['lastUse']; check?: SecretMeta['check']; replaced?: number; conflict?: SecretMeta['conflict'] | null }) {
  const v = read(person, slug);
  const it = v?.items.find((i) => i.id === id && i.kind === 'secret' && i.secret);
  if (!v || !it) return;
  const { conflict, ...rest } = patch;
  it.secret = { ...it.secret!, ...rest };
  if (conflict === null) delete it.secret.conflict;
  else if (conflict) it.secret.conflict = conflict;
  write(person, v);
}

// ---------- agents (login_change on a Taskdesk vault) ----------

export const isOwnVault = (person: string, slug: unknown) => typeof slug === 'string' && SLUG.test(slug) && !!read(person, slug);

/** An agent's change in a Taskdesk vault, made at once: nothing is lost (a change keeps the old values in the
 *  history, a delete goes to the archive) and nothing is shown (the agent gets the item id, never a secret). So it
 *  needs no approval; the task's activity row tells the person. A move goes only out of a free vault (the server can
 *  read only those) and never into a less protected one. */
export function agentChange(person: string, a: { op?: string; vault?: string; item_id?: string; to?: string; archive?: boolean; fields?: Record<string, unknown> }): { text: string; item?: string; line: string } {
  const v = mustRead(person, a.vault);
  const f = a.fields ?? {};
  const pick = (k: string) => (typeof f[k] === 'string' ? (f[k] as string) : undefined);
  const generated = f.generate === true && !pick('password') ? generatePassword() : undefined;
  const input: ItemInput = { title: pick('title'), username: pick('username'), password: pick('password') ?? generated, otp: pick('otp'), notes: pick('notes'), ...(pick('url') !== undefined ? { urls: [pick('url')!] } : {}) };
  if (a.op === 'create') {
    if (!pick('url') && !pick('title')) throw new Error('create needs at least fields.url or fields.title.');
    const it = putItem(person, v.slug, { kind: 'login', ...input });
    const can = v.level === 'never' ? ` ${v.name} is never used by agents, so you cannot fill it.` : ' Fill it with login_fill.';
    return { item: it.id, text: `Created "${it.title}" in ${v.name} (item_id ${it.id})${generated ? ' with a new strong password' : ''}.${can}`, line: `Saved the login "${it.title}" in ${v.name}${generated ? ' (new password)' : ''}` };
  }
  const it = v.items.find((i) => i.id === a.item_id && !i.archivedAt);
  if (!it) throw new Error('No such item in that vault (item_id from login_list).');
  if (it.kind === 'secret') throw new Error(`"${it.title}" is a secret: use \`taskdesk secret set|rm ${it.secret?.name ?? ''}\`, or the person changes it in Settings › Secrets.`);
  if (it.kind !== 'login' && a.op !== 'delete') throw new Error(`"${it.title}" is a ${it.kind}, not a login: only the person changes it (Settings › Passwords).`);
  if (a.op === 'edit') {
    // Where a login is filled and what it is called stay the person's: an agent that moves "Bank" to another site
    // could then fill the password there. And an agent never empties a field (the history would be all that is left).
    if (input.urls !== undefined || input.title !== undefined) throw new Error(`Only the person changes the website or the title of a saved login (Settings › Passwords). Create a new login for another site.`);
    const empty = (['username', 'password', 'otp', 'notes'] as const).filter((k) => input[k] === '');
    if (empty.length) throw new Error(`Only the person empties a field (${empty.join(', ')}) in Settings › Passwords.`);
    putItem(person, v.slug, { id: it.id, ...input, agent: true });
    const what = Object.entries(input).filter(([, x]) => x !== undefined).map(([k]) => (k === 'urls' ? 'url' : k));
    return { item: it.id, text: `Changed ${what.join(', ') || 'nothing'} of "${it.title}" in ${v.name}${generated ? ' (a new strong password)' : ''}. The old values stay in its history.`, line: `Changed ${what.join(', ')} of the login "${it.title}" in ${v.name}` };
  }
  if (a.op === 'delete') {
    if (a.archive === false) throw new Error(`Only the person deletes an item for good (Settings › Passwords). Without archive: false it goes to the archive.`);
    deleteItem(person, v.slug, it.id, true);
    return { item: it.id, text: `"${it.title}" is in the archive of ${v.name} now (restorable in Settings › Passwords).`, line: `Moved the login "${it.title}" of ${v.name} to the archive` };
  }
  if (a.op === 'move') {
    const to = mustRead(person, a.to);
    if (v.level !== 'free') throw new Error(`Only the person moves an item out of ${v.name} (it is protected; the server cannot read it).`);
    if (RANK[to.level] < RANK[v.level]) throw new Error(`${to.name} is less protected than ${v.name}.`);
    const made = moveItem(person, v.slug, it.id, to.slug);
    return { item: made.id, text: `Moved "${it.title}" to ${to.name} (item_id ${made.id}).`, line: `Moved the login "${it.title}" from ${v.name} to ${to.name}` };
  }
  throw new Error('op must be create, edit, delete or move.');
}
