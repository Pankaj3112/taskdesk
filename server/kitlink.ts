// The kit's way to the person's secrets (docs/secrets.md "How the kit reaches the vault"). The kit (`taskdesk`, plain
// Node without dependencies) runs as the person: on a computer as the same user as the service, on a shared server as
// the person's own Linux user, which can read none of the service's files. So it asks the service over loopback:
//
//   POST http://127.0.0.1:<port>/kitapi/secret/<get|set|rm|list|import|checked>   Authorization: Bearer tdk_…
//
// The key (`tdk_` + 32 random bytes) is the person's: the service keeps only its SHA-256 (<data>/kit-links.json), the
// kit keeps the key and the address in its own local store as TASKDESK_KIT_VAULT (the Keychain on a Mac, the 0600
// secrets.json elsewhere), where only that person's processes read it, exactly like their keys before. Nothing goes
// through any central Taskdesk service; the request never leaves the machine (loopback only, never the serve socket).
//
// What a read gets is the secret's level (secrets.ts readSecretFor): Fills at once at once, Asks you after the
// person's approval for that task (TASKDESK_TASK), Never for agents never.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type http from 'node:http';
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { DATA_DIR } from './store.ts';
import { isMultiplayer } from './people.ts';
import { json, readBody } from './routes/router.ts';
import { viaUnixSocket } from './identity.ts';
import { DEFAULT_SERVICE, allSecrets, checkableSecret, checkName, pw, putSecret, readSecretFor, removeSecret, findSecret } from './secrets.ts';
import { archivedSecretKeys, archivedSecretOf as archivedOnce, noteSecret } from './pwstore.ts';

export const LINK_NAME = 'TASKDESK_KIT_VAULT';
const FILE = () => path.join(DATA_DIR, 'kit-links.json');
type Links = Record<string, { hash: string; at: number }>;
const keyOf = (person: string) => person || '_single';
const hashOf = (key: string) => createHash('sha256').update(key, 'utf8').digest('hex');

function load(): Links {
  try {
    const j = JSON.parse(fs.readFileSync(FILE(), 'utf8'));
    return j && typeof j === 'object' ? j : {};
  } catch {
    return {};
  }
}
function save(l: Links) {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  const tmp = `${FILE()}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(l), { mode: 0o600 });
  fs.renameSync(tmp, FILE());
}

/** A new key for the person (the old one stops working). Returns the key; only its hash is kept here. */
export function newKitKey(person: string, now = Date.now()): string {
  const key = `tdk_${randomBytes(32).toString('base64url')}`;
  const l = load();
  l[keyOf(person)] = { hash: hashOf(key), at: now };
  save(l);
  return key;
}
/** Whose key this is, or null. */
export function personOfKitKey(key: string): string | null {
  if (!/^tdk_[A-Za-z0-9_-]{40,60}$/.test(key)) return null;
  const h = Buffer.from(hashOf(key), 'hex');
  for (const [k, v] of Object.entries(load())) {
    const mine = Buffer.from(v.hash, 'hex');
    if (mine.length === h.length && timingSafeEqual(mine, h)) return k === '_single' ? '' : k;
  }
  return null;
}
export const kitKeyHash = (person: string) => load()[keyOf(person)]?.hash ?? null;
export const kitLinkHash = hashOf;

/** The link the kit keeps (JSON in its store): where this service listens and the person's key. */
export const linkValue = (port: number, key: string) => JSON.stringify({ v: 1, url: `http://127.0.0.1:${port}`, key });

/**
 * Whether this instance may hand out kit links: every real install. A test instance (another TASKDESK_PORT, its data
 * under the tmp dir) must never point the person's kit at itself; TASKDESK_KIT_LINK=on|off overrides (tests use on
 * with a HOME of their own).
 */
export function linksAllowed(port: number, env = process.env): boolean {
  if (env.TASKDESK_KIT_LINK === 'off') return false;
  if (env.TASKDESK_KIT_LINK === 'on') return true;
  // A test instance (CLAUDE.md: its data under the tmp dir, another port) never takes over the kit's link; every
  // real install does, on any port (the kit would not reach keys stored in the app otherwise).
  if (port === 5270) return true;
  const data = env.TASKDESK_DATA ? path.resolve(env.TASKDESK_DATA) : '';
  return !(data && (data.startsWith(path.resolve(os.tmpdir()) + path.sep) || data.startsWith('/tmp/')));
}

const isLoopback = (req: http.IncomingMessage) => ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(req.socket.remoteAddress ?? '');
const bearer = (req: http.IncomingMessage) => {
  const h = req.headers.authorization;
  return typeof h === 'string' && h.startsWith('Bearer ') ? h.slice(7).trim() : '';
};

/** How long a read of an "Asks you" key waits for the approval (the kit waits a bit longer). */
export const ASK_WAIT_MS = 40_000;

/** /kitapi/…: only on loopback, never through the serve socket, only with a person's kit key. */
export async function handleKitApi(req: http.IncomingMessage, res: http.ServerResponse, url: URL): Promise<true> {
  if (viaUnixSocket(req) || !isLoopback(req)) return json(res, 403, { error: 'The kit API answers on this machine only.' });
  const who = personOfKitKey(bearer(req));
  if (who === null) return json(res, 401, { error: 'Not a kit key of this Taskdesk (run `taskdesk secret link` again, or restart Taskdesk).' });
  const person = pw(who);
  const what = url.pathname.replace(/^\/kitapi\//, '');
  try {
    if (what === 'ping') return json(res, 200, { ok: true, multiplayer: isMultiplayer() });
    if (what === 'secret/list' && req.method === 'GET') {
      return json(res, 200, {
        items: allSecrets(person).map(({ vault, item }) => ({
          service: item.secret!.service,
          name: item.secret!.name,
          level: vault.level,
          vault: vault.name,
          updatedAt: new Date(item.updatedAt).toISOString(),
          checkable: checkableSecret(person, vault, item),
          ...(item.secret!.check ? { check: { ...item.secret!.check, at: new Date(item.secret!.check.at).toISOString() } } : {}),
        })),
        archived: archivedSecretKeys(person),
      });
    }
    if (req.method !== 'POST') return json(res, 405, { error: 'POST' });
    const body = await readBody(req, 4 * 1024 * 1024);
    if (what === 'secret/get') {
      const { name, service } = checkName(body.name, body.service);
      const task = typeof body.task === 'string' && /^[A-Za-z0-9_-]{1,80}$/.test(body.task) ? body.task : undefined;
      const r = await readSecretFor(person, name, service, { by: typeof body.by === 'string' ? body.by : 'kit', task, reason: typeof body.reason === 'string' ? body.reason : undefined, wait: body.wait === false ? 0 : ASK_WAIT_MS });
      if (r.ok) return json(res, 200, { value: r.value, level: r.level });
      const status = r.why === 'missing' ? 404 : r.why === 'asks' ? 202 : 403;
      return json(res, status, { why: r.why, error: r.message, ...(r.migrated ? { migrated: true } : {}) });
    }
    if (what === 'secret/set') {
      const { name, service } = checkName(body.name, body.service);
      const f = putSecret(person, { name, service, value: body.value });
      return json(res, 200, { ok: true, created: f.created, vault: f.vault.name, level: f.vault.level });
    }
    if (what === 'secret/rm') {
      const { name, service } = checkName(body.name, body.service);
      return json(res, 200, { ok: true, removed: removeSecret(person, name, service) });
    }
    if (what === 'secret/import') return json(res, 200, { results: importSecrets(person, body.items, typeof body.from === 'string' ? body.from : 'kit') });
    if (what === 'secret/checked') {
      const { name, service } = checkName(body.name, body.service);
      const f = findSecret(person, name, service);
      if (!f) return json(res, 404, { error: `No secret ${name}.` });
      noteSecret(person, f.vault.slug, f.item.id, { check: { ok: body.ok === true ? true : body.ok === false ? false : null, at: Date.now(), ...(typeof body.detail === 'string' ? { detail: body.detail.slice(0, 200) } : {}) } });
      return json(res, 200, { ok: true });
    }
    return json(res, 404, { error: 'No such kit call.' });
  } catch (e) {
    return json(res, 400, { error: (e as Error).message });
  }
}

export type ImportResult = { service: string; name: string; status: 'added' | 'kept' | 'error'; error?: string };

/**
 * The move of older keys into the vaults (secretmigrate.ts, `taskdesk secret migrate`): each one on its own, so one
 * that fails never stops the rest, and a second run changes nothing. A name the vaults have already keeps the vault's
 * value (`kept`); a name that was deleted in the vaults stays deleted.
 */
export function importSecrets(person: string, items: unknown, from: string): ImportResult[] {
  const list = Array.isArray(items) ? items.slice(0, 2000) : [];
  return list.map((raw): ImportResult => {
    const o = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
    const service = typeof o.service === 'string' && o.service ? o.service : DEFAULT_SERVICE;
    const name = typeof o.name === 'string' ? o.name : '';
    try {
      const n = checkName(name, service);
      const had = findSecret(person, n.name, n.service);
      if (had) return { ...n, status: 'kept' };
      if (archivedOnce(person, n.service, n.name)) return { ...n, status: 'kept' };
      putSecret(person, { name: n.name, service: n.service, value: o.value, from });
      return { ...n, status: 'added' };
    } catch (e) {
      return { service, name, status: 'error', error: (e as Error).message.slice(0, 200) };
    }
  });
}
