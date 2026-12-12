// The one-time move of every key into the person's vaults (docs/secrets.md "The move"), run by the service itself at
// its start, for each person, without any list of exceptions: what was a key is a secret afterwards, under the same
// name, at "Fills at once" (agents used all of them at once before).
//
//   1. The kit gets its link to the vaults (kitlink.ts): the person's key into their kit's own store.
//   2. The kit's store (the Keychain on a Mac, secrets.json elsewhere; connector keys, "Other keys", provider keys
//      kept there, OAuth client ids and secrets): on a computer read here (the same user), on a shared server by the
//      person's own kit (`taskdesk secret migrate`, which sends them over its link).
//   3. On a shared server, the provider keys the server kept per person (tokenstore.ts providers/<person>/); on a
//      one-person server, the keys of its env file (TASKDESK_SECRET_<NAME>).
//   (Messenger bot tokens move when they are read first, channels.ts.)
//
// Every key on its own: one that fails never stops the rest, and the next start tries the failed ones again. A key
// the vaults have already stays as it is there; one deleted there stays deleted. Where a name is in two stores, the
// server's copy (provider key files, the env file) goes in first; another value for it later is a `conflict` the
// person settles (Settings › Secrets), never silently dropped. The old copies stay, read only (secrets.ts oldSecret,
// the kit's readValue) until OLD_STORES_UNTIL, except a copy whose key changed in the vaults (another level, a new
// value, deleted): that one goes (forgetOldCopy).
import fs from 'node:fs';
import path from 'node:path';
import { DATA_DIR } from './store.ts';
import { isMultiplayer, listPeople, type Person } from './people.ts';
import { type ImportResult, LINK_NAME, importSecrets, kitKeyHash, kitLinkHash, linkValue, linksAllowed, newKitKey } from './kitlink.ts';
import { kitJson, kitText } from './kit.ts';
import { caps } from './mode.ts';
import { OWN_SERVICES, envSecrets } from './secrets.ts';
import { purgeSecretsOf } from './pwstore.ts';
import { getPerson } from './people.ts';
import { providerKeyNames, readProviderKey } from './tokenstore.ts';
import { dropLocalCopy, keychainRead, keychainWrite, localValues, secretBackend } from '../kit/lib/secrets.mjs';
import { parseLink } from '../kit/lib/vaultlink.mjs';

export type MoveState = { at: number; done: boolean; added: number; kept: number; conflicts?: string[]; failed: { name: string; error: string }[]; error?: string };
const FILE = () => path.join(DATA_DIR, 'secrets-migration.json');
export function moveStates(): Record<string, MoveState> {
  try {
    const j = JSON.parse(fs.readFileSync(FILE(), 'utf8'));
    return j && typeof j === 'object' ? j : {};
  } catch {
    return {};
  }
}
function saveState(person: string, st: MoveState) {
  const all = moveStates();
  all[person || '_single'] = st;
  fs.mkdirSync(DATA_DIR, { recursive: true });
  fs.writeFileSync(FILE(), JSON.stringify(all), { mode: 0o600 });
}
export const moveStateOf = (person: string): MoveState | undefined => moveStates()[person || '_single'];

/** The kit's link on a computer or a one-person server (the kit's store is this user's): kept when it still holds
 *  the key whose hash is here, else a new key. */
export function ensureLocalLink(port: number): 'ok' | 'new' {
  const have = parseLink(keychainRead('taskdesk', LINK_NAME));
  if (have && kitKeyHash('') === kitLinkHash(have.key) && have.url === `http://127.0.0.1:${port}`) return 'ok';
  keychainWrite('taskdesk', LINK_NAME, linkValue(port, newKitKey('')));
  return 'new';
}

/** The same for a person of a shared server: their kit says its key's hash and address, and gets a new link when
 *  either differs. */
export async function ensurePersonLink(p: Pick<Person, 'id' | 'linuxUser'>, port: number, run = { text: kitText }): Promise<'ok' | 'new'> {
  const [hash, url] = (await run.text(p, ['secret', 'link', '--hash'])).trim().split(/\s+/);
  if (hash && hash === kitKeyHash(p.id) && url === `http://127.0.0.1:${port}`) return 'ok';
  const key = newKitKey(p.id);
  await run.text(p, ['secret', 'link', '--stdin'], { stdin: linkValue(port, key) });
  return 'new';
}

const label = (r: { service: string; name: string }) => (r.service === 'taskdesk' ? r.name : `${r.service}/${r.name}`);
const tally = (results: ImportResult[], prev?: MoveState): MoveState => ({
  at: Date.now(),
  done: !results.some((r) => r.status === 'error'),
  // The total moved so far; this run's own count is what the log says.
  added: (prev?.added ?? 0) + results.filter((r) => r.status === 'added').length,
  kept: results.filter((r) => r.status === 'kept' || r.status === 'conflict').length,
  conflicts: results.filter((r) => r.status === 'conflict').map(label),
  failed: results.filter((r) => r.status === 'error').map((r) => ({ name: label(r), error: r.error ?? 'failed' })),
});

/** Moves one person's keys (single user: person ''). Safe to run any number of times. */
export async function moveKeys(person: string, opts: { port: number; kit?: { json: typeof kitJson; text: typeof kitText }; who?: Pick<Person, 'id' | 'linuxUser'> } = { port: 5270 }): Promise<MoveState> {
  const prev = moveStateOf(person);
  try {
    let results: ImportResult[] = [];
    // The server's own copies first: for a provider key in both places the one Taskdesk used wins.
    if (!isMultiplayer()) {
      ensureLocalLink(opts.port);
      // A one-person server kept provider keys in its env file: they move too (the file is read only).
      if (!caps.keychain) results = importSecrets('', envSecrets(), 'server');
      results = [...results, ...importSecrets('', localValues(), secretBackend() === 'keychain' ? 'keychain' : 'kit')];
    } else {
      const who = opts.who!;
      const kit = opts.kit ?? { json: kitJson, text: kitText };
      const files = providerKeyNames(person).map((name) => ({ service: 'taskdesk', name, value: readProviderKey(person, name) })).filter((x) => x.value);
      results = importSecrets(person, files, 'server');
      await ensurePersonLink(who, opts.port, { text: kit.text });
      const j = (await kit.json(who, ['secret', 'migrate'], { timeoutMs: 120_000 })) as { results?: ImportResult[] };
      results = [...results, ...(Array.isArray(j?.results) ? j.results : [])];
    }
    const st = tally(results, prev);
    saveState(person, st);
    // Moved keys change what the connectors' state says (a key that was missing): read it again (the shared count).
    const added = results.filter((r) => r.status === 'added').length;
    if (added && opts.who && !opts.kit) void import('./logins.ts').then((m) => m.refreshLogins(opts.who!, { notify: false })).catch(() => null);
    const failedNow = JSON.stringify(st.failed) !== JSON.stringify(prev?.failed ?? []);
    if (added || (st.failed.length && failedNow)) console.log(`[secrets] ${person || 'single'}: moved ${added} key(s) into the vaults${st.failed.length ? `, ${st.failed.length} failed (next start tries again)` : ''}`);
    if (st.conflicts?.length && JSON.stringify(st.conflicts) !== JSON.stringify(prev?.conflicts ?? [])) console.log(`[secrets] ${person || 'single'}: ${st.conflicts.join(', ')} had another value in an older store; kept the vaults' value, the person picks in Settings › Secrets`);
    return st;
  } catch (e) {
    const st: MoveState = { at: Date.now(), done: false, added: prev?.added ?? 0, kept: prev?.kept ?? 0, failed: prev?.failed ?? [], error: (e as Error).message.slice(0, 300) };
    saveState(person, st);
    console.log(`[secrets] ${person || 'single'}: the move did not run (${st.error}); next start tries again`);
    return st;
  }
}

/**
 * At the start: every kit link is checked at once (the address may have changed: another port, a new key), items of
 * Taskdesk's own services that an earlier move put into the vaults go, and after `delayMs` every person whose move
 * is not done yet moves.
 */
export function startSecretMoves(port: number, delayMs = 20_000) {
  for (const p of isMultiplayer() ? listPeople().map((x) => x.id) : ['']) {
    const n = purgeSecretsOf(p, new Set(OWN_SERVICES));
    if (n) console.log(`[secrets] ${p || 'single'}: removed ${n} item(s) of Taskdesk's own services from the vaults`);
  }
  if (!linksAllowed(port)) return;
  if (!isMultiplayer()) {
    try {
      ensureLocalLink(port);
    } catch (e) {
      console.log(`[secrets] kit link: ${(e as Error).message}`);
    }
  } else {
    void (async () => {
      for (const p of listPeople()) await ensurePersonLink(p, port).catch((e) => console.log(`[secrets] ${p.id}: kit link: ${(e as Error).message}`));
    })();
  }
  if (process.env.TASKDESK_SECRETS_MOVE === 'off') return;
  const t = setTimeout(() => {
    void (async () => {
      if (!isMultiplayer()) {
        if (!moveStateOf('')?.done) await moveKeys('', { port });
        return;
      }
      for (const p of listPeople()) if (!moveStateOf(p.id)?.done) await moveKeys(p.id, { port, who: p });
    })();
  }, delayMs);
  t.unref?.();
}

const tidyTimers = new Map<string, ReturnType<typeof setTimeout>>();
/**
 * A key changed in the vaults (secrets.ts oldCopyChanged): its old copy in the kit's store goes. Only when this
 * service linked the kit (its key's hash is here and in the kit's link), so a test instance never touches a real store.
 * A computer or a one-person server: this user's store, here. A shared server: the person's kit, `taskdesk secret tidy`.
 */
export function forgetOldCopy(person: string, service: string, name: string, why: string, run = { text: kitText }) {
  if (!isMultiplayer()) {
    const have = parseLink(keychainRead('taskdesk', LINK_NAME));
    if (!have || kitKeyHash('') !== kitLinkHash(have.key)) return;
    try {
      dropLocalCopy(service, name, why);
    } catch (e) {
      console.log(`[secrets] old copy of ${name}: ${(e as Error).message}`);
    }
    return;
  }
  const p = getPerson(person);
  if (!p || !kitKeyHash(person)) return;
  // Several changes at once (a level change of many keys): one tidy.
  clearTimeout(tidyTimers.get(person));
  const t = setTimeout(() => {
    tidyTimers.delete(person);
    void run.text(p, ['secret', 'tidy']).catch((e) => console.log(`[secrets] ${person}: tidy: ${(e as Error).message}`));
  }, 500);
  t.unref?.();
  tidyTimers.set(person, t);
}
