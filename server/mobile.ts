// The iPhone app's door into Taskdesk: a second listener on this Mac's Tailscale address only (never 0.0.0.0),
// with a bearer token from ~/.taskdesk/mobile-token. It opens a small part of the API: read tasks and chats,
// a push stream of what changed (/api/stream, mobilestream.ts), reply, answer questions, pick a next step or tick a to-do of a done card, start, stop, resume, archive and remind tasks, dictation, and the media files of the chat,
// who the phone acts as (/api/me), the people on a shared server (/api/people), its push token (/api/push, push.ts)
// and the server browser's status and live view (a ticket from /api/browser/ticket, then the WebSocket /browser/<profile>, mobileUpgrade).
// Multiplayer (people.json): one token per person (<DATA_DIR>/mobile-tokens/<person>), so a request acts as that
// person and goes through the same rules as the app (authz.ts). The shared token is not accepted there. When
// `tailscale whois` works, the phone's Tailscale login must also be the token's person.
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { execFile, execFileSync } from 'node:child_process';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import type { Duplex } from 'node:stream';
import { isPlanTool } from '../web/plan.ts';
import { DATA_DIR, getEvents, getTask, listTasks, shownTasks, tasksVersion, type ChatEvent, type Task } from './store.ts';
import { archivePage, archiveQuery, listOf, slimTask } from './tasklist.ts';
import { can } from './authz.ts';
import { LOCAL_CTX, type Ctx } from './ctx.ts';
import { getPerson, isMultiplayer, listPeople, personByLogin } from './people.ts';
import { PREVIEW_PREFIX, servePreview } from './preview.ts';
import { AVATAR_PATH, serveAvatar } from './avatars.ts';
import { isServer } from './mode.ts';
import { meshConfig } from './mesh.ts';
import { jsonCached, jsonCachedBy, requestUrl } from './routes/router.ts';
import { toWire } from './publictask.ts';
import { openStream } from './mobilestream.ts';
import { idempotent, IDEMPOTENT_SERVER_HEADER, tapBody } from './idempotency.ts';
import { forgetPhoneSeen, notePhoneSeen, notifyTest, previewOf, registerPhone, removeDevice } from './push.ts';
import { quietAway, viewOf } from '../web/view.ts';
import { accountsOf, addAccount, approve, deny, end, fail as failGrant, grantsOf, providers, removeAccount, retry as retryGrant } from './vault.ts';
import { readableConnectorError } from './vaulterrors.ts';
import { kitJson, kitText } from './kit.ts';
import { isSealed } from './sealed.ts';
import { deleteItem, isOwnVault, itemView, phoneVaultsOf, putSealedItem, resealForPhone, restoreItem, setLevel, setKeepMac, macKeepNeeds } from './pwstore.ts';
import { macSignedKey, failLogin, retryLogin, approveLogin, checkFreeToken, checkOneVault, phoneKeyOf, slugOf, vaultsOf, denyLogin, endLogin, macKeyOf, notePairing, phoneView, putVault, removeMacKey, removeVault, setMacKey, setPhoneKey, setPhoneList, setPhoneToken, vaultInfo } from './sitelogins.ts';
import { dismissAllOnMac } from './loginsonmac.ts';
import { shareToPhone } from './computerkey.ts';
import { approveSms, denySms, smsView } from './smscode.ts';
import { approveOnPhone, forgetOnMac } from './itemsonmac.ts';
import { macGuardShown, macHasCap, macStatus } from './macchannel.ts';
import { approveMacGrant, denyMacGrant, endMacGrant, macGrantsOf, pairBegin, pairMac, unpairMac, unpairQueued } from './macguard.ts';

type Handler = (req: http.IncomingMessage, res: http.ServerResponse, url: URL, ctx: Ctx) => unknown;
type ApiHandler = (ctx: Ctx, req: http.IncomingMessage, res: http.ServerResponse, url: URL) => unknown;

export const MOBILE_PORT = Number(process.env.TASKDESK_MOBILE_PORT ?? 5272);
const TOKEN_FILE = path.join(DATA_DIR, 'mobile-token');
const TOKENS_DIR = path.join(DATA_DIR, 'mobile-tokens');
const PERSON_ID = /^[a-z0-9][a-z0-9-]{0,62}$/;
const BODY_LIMIT = 1024 * 1024;
/** Dictation sends a WAV (16 kHz mono: about 2 MB per minute); the dictate handler stops at 30 MB itself. */
const AUDIO_LIMIT = 30 * 1024 * 1024;
/** Attachments (photos, files): the upload route's own limit (routes/media.ts). */
const UPLOAD_LIMIT = 50 * 1024 * 1024;
const TAILSCALE_V4 = /^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.\d+\.\d+$/;

/** Single-user: the shared pairing token; made when the listener starts (or on first use), only readable by this user. */
export function mobileToken(): string {
  try {
    const t = fs.readFileSync(TOKEN_FILE, 'utf8').trim();
    if (t.length >= 32) {
      fs.chmodSync(TOKEN_FILE, 0o600);
      return t;
    }
  } catch {
    // make one below
  }
  const t = randomBytes(32).toString('base64url');
  fs.writeFileSync(TOKEN_FILE, `${t}\n`, { mode: 0o600 });
  fs.chmodSync(TOKEN_FILE, 0o600);
  return t;
}

/** Multiplayer: the pairing token of one person (<DATA_DIR>/mobile-tokens/<person>, 0600); an existing one is kept.
 *  The service makes one for everyone in people.json when the listener starts (ensureMobileTokens); the pairing
 *  script shows it as a QR code for that person's phone. */
export function mobileTokenFor(personId: string): string {
  if (!PERSON_ID.test(personId) || !getPerson(personId)) throw new Error(`No person "${personId}" in people.json.`);
  const file = path.join(TOKENS_DIR, personId);
  const have = readToken(file);
  if (have) {
    fs.chmodSync(file, 0o600);
    return have;
  }
  fs.mkdirSync(TOKENS_DIR, { recursive: true, mode: 0o700 });
  const t = randomBytes(32).toString('base64url');
  fs.writeFileSync(file, `${t}\n`, { mode: 0o600 });
  fs.chmodSync(file, 0o600);
  return t;
}

/** Multiplayer: a token for every person in people.json (existing ones stay as they are). Never logs a token. */
export function ensureMobileTokens(): void {
  if (!isMultiplayer()) return;
  for (const p of listPeople()) {
    try {
      mobileTokenFor(p.id);
    } catch (e) {
      console.error(`Mobile token for ${p.id} failed: ${(e as Error).message}`);
    }
  }
  try {
    if (fs.existsSync(TOKENS_DIR)) fs.chmodSync(TOKENS_DIR, 0o700);
  } catch {
    // not ours to change
  }
}

function readToken(file: string): string | null {
  try {
    const t = fs.readFileSync(file, 'utf8').trim();
    return t.length >= 32 ? t : null;
  } catch {
    return null;
  }
}

// TASKDESK_TAILSCALE_BIN first: on a server with the Taskdesk network, scripts/server/mesh.sh points it at its shim
// (taskdesk-tailscale), which asks both the Taskdesk network's node and the system Tailscale.
const TAILSCALE_BINS = [...(process.env.TASKDESK_TAILSCALE_BIN ? [process.env.TASKDESK_TAILSCALE_BIN] : []), '/usr/local/bin/tailscale', '/opt/homebrew/bin/tailscale', '/Applications/Tailscale.app/Contents/MacOS/Tailscale', '/usr/bin/tailscale', '/usr/sbin/tailscale'];

/** The Tailscale login of a peer address, or null when whois does not know it; undefined when whois cannot be asked
 *  (no tailscale binary here). */
export type Whois = (ip: string) => Promise<string | null | undefined>;

const whoisCache = new Map<string, { login: string | null; until: number }>();
export const tailscaleWhois: Whois = async (ip) => {
  const bin = TAILSCALE_BINS.find((b) => fs.existsSync(b));
  if (!bin) return undefined;
  const hit = whoisCache.get(ip);
  if (hit && hit.until > Date.now()) return hit.login;
  const login = await new Promise<string | null>((resolve) => {
    execFile(bin, ['whois', '--json', ip], { timeout: 5000 }, (err, out) => {
      if (err) return resolve(null);
      try {
        const v = (JSON.parse(String(out)) as { UserProfile?: { LoginName?: unknown } }).UserProfile?.LoginName;
        resolve(typeof v === 'string' && v ? v : null);
      } catch {
        resolve(null);
      }
    });
  });
  // A known peer for 5 minutes; an unknown one is asked again after 30 s.
  whoisCache.set(ip, { login, until: Date.now() + (login ? 300_000 : 30_000) });
  return login;
};

const sameToken = (given: string, want: string) => {
  const a = Buffer.from(given);
  const b = Buffer.from(want);
  return a.length === b.length && timingSafeEqual(a, b);
};

/**
 * Who a phone request acts as, or null (401). Single-user: the shared token, as the local person. Multiplayer: the
 * person whose own token it carries; when whois knows the peer, its login must be that person too. A request from
 * this machine itself (loopback) has no Tailscale login: the token alone counts.
 */
export async function mobileCtxFor(req: http.IncomingMessage, whois: Whois = tailscaleWhois): Promise<Ctx | null> {
  const m = /^Bearer (.+)$/.exec(req.headers.authorization ?? '');
  if (!m) return null;
  if (!isMultiplayer()) return sameToken(m[1], mobileToken()) ? LOCAL_CTX : null;
  const person = listPeople().find((p) => {
    const t = readToken(path.join(TOKENS_DIR, p.id));
    return t !== null && sameToken(m[1], t);
  });
  if (!person) return null;
  const ip = (req.socket.remoteAddress ?? '').replace(/^::ffff:/, '');
  if (ip !== '127.0.0.1' && ip !== '::1') {
    const login = await whois(ip);
    // whois answered: the phone's login must be this person's. No whois here (undefined): the token alone.
    if (login !== undefined && (login === null || personByLogin(login)?.id !== person.id)) return null;
  }
  return { person: person.id, actor: { kind: 'person', person: person.id } };
}

/** This Mac's Tailscale IPv4 address (100.64.0.0/10), or null when Tailscale is not running. */
export function tailscaleIp(): string | null {
  const forced = process.env.TASKDESK_MOBILE_HOST;
  if (forced) return TAILSCALE_V4.test(forced) ? forced : null;
  for (const bin of TAILSCALE_BINS) {
    if (!fs.existsSync(bin)) continue;
    try {
      const ip = execFileSync(bin, ['ip', '-4'], { encoding: 'utf8', timeout: 5000 }).trim().split('\n')[0];
      if (TAILSCALE_V4.test(ip)) return ip;
    } catch {
      // try the next binary
    }
  }
  return null;
}

/** The pairing link for the person of a web UI request (GET /api/mobile/pair, routes/mobile.ts): their own token
 *  (multiplayer) or the shared one (single-user), with this machine's Tailscale address. Refused for a request that
 *  is not a person in multiplayer (an agent, nobody). Never logs the token. */
export type PairResult = { ok: true; url: string; host: string; port: number } | { ok: false; status: number; error: string };
export function pairLink(ctx: Ctx, host: string | null = tailscaleIp()): PairResult {
  if (process.env.TASKDESK_MOBILE === '0') return { ok: false, status: 409, error: 'The phone listener is off on this server (TASKDESK_MOBILE=0).' };
  let token: string;
  if (isMultiplayer()) {
    if (!ctx.person || ctx.actor.kind !== 'person' || ctx.actor.person !== ctx.person || !getPerson(ctx.person)) return { ok: false, status: 403, error: 'Forbidden' };
    token = mobileTokenFor(ctx.person);
  } else {
    if (ctx.person !== null || ctx.via) return { ok: false, status: 403, error: 'Forbidden' };
    token = mobileToken();
  }
  if (!host || !TAILSCALE_V4.test(host)) return { ok: false, status: 503, error: 'Tailscale is not running on this machine, so the phone cannot reach it.' };
  return { ok: true, url: `taskdesk://pair?host=${host}&port=${MOBILE_PORT}&token=${token}`, host, port: MOBILE_PORT };
}

/** Only Tailscale peers (and this Mac) may talk to the listener, also if a packet for the address arrives on another interface. */
function fromTailnet(req: http.IncomingMessage): boolean {
  const a = (req.socket.remoteAddress ?? '').replace(/^::ffff:/, '');
  return TAILSCALE_V4.test(a) || a.startsWith('fd7a:115c:a1e0:') || a === '127.0.0.1' || a === '::1';
}

/** The address is still on one of this Mac's interfaces. */
function isLocal(ip: string): boolean {
  return Object.values(os.networkInterfaces()).some((list) => list?.some((i) => i.address === ip));
}

function json(res: http.ServerResponse, status: number, body: unknown) {
  res.writeHead(status, { 'content-type': 'application/json' });
  res.end(toWire(body));
}

/** Chat events for the phone: tool calls without their (large) input and output. The step list's tools keep theirs
 *  (small) as `args` and `result`, so the phone apps build the same steps (web/plan.ts, web/plan.cases.json). */
export function slimEvents(list: ChatEvent[]) {
  // Rewound events (`hidden`) are gone from the conversation: the web hides them too.
  return list.filter((e) => !(e as { hidden?: boolean }).hidden).map((e) => {
    if (e.kind !== 'tool') return e;
    const slim = { id: e.id, at: e.at, kind: e.kind, name: e.name, summary: e.summary, isError: e.isError };
    if (!isPlanTool(e.name)) return slim;
    return { ...slim, args: e.input.slice(0, 4000), ...(typeof e.result === 'string' ? { result: e.result.slice(0, 300) } : {}) };
  });
}

const TASK_ACTIONS = new Set(['reply', 'react', 'send-now', 'cancel-queued', 'explain', 'next', 'todo', 'archive', 'unarchive', 'stop', 'resume', 'start-now', 'compact', 'clear', 'remind', 'unremind', 'place', 'card-command',
  // A Bot from the phone (docs/bots.md): its settings and End Bot, a rename, and its routines (pause, resume, run now).
  'bot', 'rename', 'pause-job', 'resume-job', 'run-job',
  // Take a Bot over that its owner offered to the person, or say no (handover.ts checks it is their own click; the
  // phone's bearer token is the person's, never an agent's).
  'take-bot',
  // The model of a task (the Android app's model picker; the route checks the provider, as on the web).
  'model',
  // Priority on or off (pinned at the top, a pop-up and a time-sensitive push for its cards).
  'priority',
  // Pinned on or off (a Pinned group on top of the lists).
  'pin',
  // Mark a task read or unread (bold title in the list).
  'seen',
  // A voice bubble: Cancel while it transcribes, Transcribe again once it failed or heard nothing (#1254, as on the web).
  'voice-cancel', 'voice-retry']);

/** Which API calls the phone may make. Everything else (terminals, commands, sharing or removing accounts, editing providers, settings, place setup) stays on the computer. */
export function allowed(method: string, parts: string[]): boolean {
  if (parts[0] !== 'api') return false;
  if (parts[1] === 'folders' && parts.length === 2) return method === 'GET';
  // Who the phone acts as and the people on a shared server (owners and authors in the list and chat).
  if ((parts[1] === 'me' || parts[1] === 'people') && parts.length === 2) return method === 'GET';
  // The Bots section and a Bot's stat tiles (hiring stays on the web; a Bot's settings are task actions below).
  if (parts[1] === 'bots' && parts.length === 2) return method === 'GET';
  // Places: the list (for the new task, a move and Settings › Devices and places), and as on the web adding an SSH
  // place, removing one and the default (routes/places.ts lets only an admin change them).
  if (parts[1] === 'places') return parts.length === 2 ? method === 'GET' || method === 'POST' : method === 'POST' && ((parts.length === 3 && parts[2] === 'default') || (parts.length === 4 && parts[3] === 'remove'));
  // The Taskdesk network (routes/mesh.ts): the person's devices, a one-time join code for a new one, and removing one.
  // The phone is the person's own (its bearer token), never an agent: mesh.ts refuses agents for both.
  if (parts[1] === 'mesh') return (parts.length === 2 && method === 'GET') || (parts.length === 3 && parts[2] === 'join' && method === 'POST') || (parts.length === 4 && parts[2] === 'devices' && method === 'DELETE');
  // The Claude accounts and other providers with their usage limits (read only; never a token or key): the usage overview.
  if (parts[1] === 'accounts' && parts.length === 2) return method === 'GET';
  // POST: add a provider from the phone (below).
  if (parts[1] === 'providers' && parts.length === 2) return method === 'GET' || method === 'POST';
  // Settings › Usage: list price, actually paid, subscriptions and the breakdowns (read only; the route scopes it: admins
  // see everyone, others their own tasks). Picking an account's plan (POST /api/usage/plan) stays on the web.
  if (parts[1] === 'usage' && parts.length === 2) return method === 'GET';
  // The models of every provider (ids and labels only): the model picker of a new task and of a task.
  if (parts[1] === 'models' && parts.length === 2) return method === 'GET';
  // The limit row of a task (pending 'limit'): put an account first ("Switch account") and, for a login Claude
  // rejected, start the automatic re-login (relogin.ts). The routes check who may use or manage the account.
  if (parts[1] === 'accounts' && parts.length === 3 && parts[2] === 'switch') return method === 'POST';
  if (parts[1] === 'accounts' && parts.length === 4 && parts[3] === 'relogin') return method === 'POST' && parts[2] !== 'add';
  // Adding a Claude account (or signing one in again) from the phone, as on the web's Team page: start the sign-in,
  // ask for its state, send the code Claude's page shows, cancel. On a shared server and on a single computer
  // (accounts.ts startAddAccount, startAddAccountLocal); the routes check who may add or manage.
  if (parts[1] === 'accounts' && parts[2] === 'add') return method === 'POST' && (parts.length === 3 || parts.length === 4 || (parts.length === 5 && (parts[4] === 'code' || parts[4] === 'cancel')));
  // Providers from the phone: add one of a fixed kind with its own address and key name (the route lets only an admin
  // add anything else), and on a shared server the person's own key for it (kept in the token store, never sent back).
  // A single computer takes the key the same way (its Keychain, providers.ts setLocalKey); a single-user server only in
  // its env file, so there the call stays off the phone.
  if (parts[1] === 'providers' && parts.length === 4 && parts[3] === 'key') return method === 'POST' && (!isServer() || isMultiplayer());
  // Dictation: the same whisper.cpp transcription and AI clean-up as on the Mac.
  // Voice messages: the recording, transcribed after it was sent (voice.ts); its text for the reply box (dictation).
  if (parts[1] === 'voice') return (method === 'POST' && parts.length === 2) || (method === 'GET' && parts.length === 4 && parts[3] === 'text');
  // GET: the person's dictation status with their languages (Apple Speech on the phone needs one).
  if (parts[1] === 'dictate') return (method === 'POST' || (method === 'GET' && parts.length === 2)) && (parts.length === 2 || (parts.length === 3 && parts[2] === 'cleanup'));
  if (parts[1] === 'tasks' && parts.length === 2) return method === 'POST';
  // The phone can write specific personal settings through their dedicated routes.
  if (parts[1] === 'settings' && parts.length === 3 && (parts[2] === 'working-chip' || parts[2] === 'voice' || parts[2] === 'bug-offers' || parts[2] === 'language' || parts[2] === 'time-zone')) return method === 'POST';
  // Settings › Care (routes/care.ts, docs/care.md): the status and the person's own care settings.
  if (parts[1] === 'care') return (parts.length === 2 && method === 'GET') || (parts.length === 3 && parts[2] === 'settings' && method === 'POST');
  // Bug reports to the Taskdesk team (routes/reports.ts): the list, a preview, sending, an offered report.
  if (parts[1] === 'bug-reports') return (parts.length === 2 && (method === 'GET' || method === 'POST')) || (parts.length === 3 && (parts[2] === 'preview' || parts[2] === 'github' ? method === 'POST' : parts[2] !== 'offer' && method === 'GET'));
  // The Mac channel: the paired computer, the log, "Run on my computer without asking" and "I'm closing my computer"
  // (pairing and unpairing stay on the web).
  // The phone is the person's own: it may also allow or refuse a computer that waits, and undo a refusal.
  if (parts[1] === 'mac') return (parts.length === 2 && method === 'GET') || (parts.length === 3 && (parts[2] === 'auto' || parts[2] === 'closing' || parts[2] === 'pairing') && method === 'POST') || (parts.length === 4 && parts[2] === 'refused' && parts[3] === 'forget' && method === 'POST');
  // Logins: the person's connector logins and keys (names only), log in again, replace or check a key.
  if (parts[1] === 'logins') return (parts.length === 2 && method === 'GET') || (parts.length === 3 && (parts[2] === 'summary' ? method === 'GET' : ['login', 'check', 'secret'].includes(parts[2]) && method === 'POST'));
  // Attachments for a new task or a reply (photos, files): saved like the Mac's, the message names their paths.
  if (parts[1] === 'upload' && parts.length === 2) return method === 'POST';
  if (parts[1] === 'tasks' && parts.length === 4 && method === 'POST') return TASK_ACTIONS.has(parts[3]);
  // The to-do list: the person's own to-dos and groups (todos.ts), all of it, as on the web.
  if (parts[1] === 'todos') return parts.length <= 4 && (method === 'GET' ? parts.length === 2 : ['POST', 'DELETE'].includes(method));
  // Issues (routes/issues.ts): the list, one issue, a new one and changes to one; groups, labels, delete and the
  // Linear import stay on the web.
  if (parts[1] === 'issues') return parts.length === 2 ? method === 'GET' || method === 'POST' : parts.length === 3 && !['groups', 'labels', 'restore', 'import'].includes(parts[2]) && (method === 'GET' || method === 'POST');
  // Settings › Server on the phone: the version this server runs and how far it is behind (both modes), and on a
  // server its updates: the state, Update now (everyone of the server), channel and automatic updates (the route lets
  // only an admin change those two; routes/update.ts).
  if ((parts[1] === 'version' || parts[1] === 'track') && parts.length === 2) return method === 'GET';
  if (parts[1] === 'server-update' && parts.length === 2) return method === 'GET' || method === 'POST';
  // The server browser: its status (is there one, which profiles) and a live view ticket. The route itself allows only
  // the person's own profile (ownedProfile), like on the web.
  if (parts[1] === 'browser') return (parts.length === 2 && method === 'GET') || (parts.length === 3 && parts[2] === 'ticket' && method === 'POST');
  return false;
}

function readJson(req: http.IncomingMessage): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => {
      size += c.length;
      if (size > 16 * 1024) return reject(new Error('Too large'));
      chunks.push(c);
    });
    req.on('end', () => {
      try {
        const v = chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {};
        resolve(v && typeof v === 'object' ? (v as Record<string, unknown>) : {});
      } catch {
        reject(new Error('Bad JSON'));
      }
    });
    req.on('error', reject);
  });
}

/** Push notifications (push.ts): register this phone's device token, forget it (unpair), send a test. */
async function pushRoute(ctx: Ctx, req: http.IncomingMessage, res: http.ServerResponse, action: string | undefined) {
  const body = await readJson(req);
  if (action === undefined) {
    try {
      const r = await registerPhone(body, ctx.person);
      return json(res, 200, { ok: true, configured: r.configured, ...(r.device.relay ? { relay: true } : {}), ...(r.problem ? { problem: r.problem } : {}) });
    } catch (e) {
      return json(res, 400, { error: (e as Error).message });
    }
  }
  if (action === 'remove') {
    if (typeof body.token === 'string') removeDevice(body.token);
    forgetPhoneSeen(ctx.person);
    return json(res, 200, { ok: true });
  }
  if (action === 'test') return json(res, 200, await notifyTest(ctx.person));
  return json(res, 404, { error: 'Not found' });
}

/**
 * Protected accounts (vault.ts), only here on the phone's listener: not in the app's API router, so the web app and
 * an agent's `api` tool cannot approve anything. GET /api/vault (providers to sign in with, the accounts, the
 * requests and accesses with their call log; never a token), POST /api/vault/accounts (add one after the sign-in on
 * the phone: provider + email only), /api/vault/accounts/remove, /api/vault/grants/<id>/approve (the access token the
 * phone minted after Face ID), /deny, /end.
 */
export async function vaultRoute(ctx: Ctx, req: http.IncomingMessage, res: http.ServerResponse, method: string, parts: string[]) {
  const person = ctx.person ?? '';
  try {
    if (parts.length === 2 && method === 'GET') {
      // Live from the Mac, else what it said last (offline): a paired iPhone stays paired while the Mac sleeps. Display only.
      const g = macGuardShown(ctx.person);
      const queued = unpairQueued(ctx.person);
      const platform = new URL(req.url ?? '/', 'http://x').searchParams.get('platform') === 'android' ? 'android' : 'ios';
      return json(res, 200, { providers: providers(process.env, platform), accounts: accountsOf(person), grants: grantsOf(person), logins: isServer() ? { ...phoneView(person), macKeep: macKeepNeeds(person) } : null, sms: isServer() ? smsView(person) : [], mac: { connected: macStatus(ctx.person).online, paired: (g?.paired ?? false) && !(queued && !g?.live), on: g?.on ?? false, phone: g?.phone ?? null, unpairQueued: queued, setOnMac: macHasCap(ctx.person, 'guard-set'), id: g?.mac ?? null, grants: macGrantsOf(ctx.person), pair2: macHasCap(ctx.person, 'guard-pair2'), loginsMac: isServer() ? macSignedKey(person) : null } });
    }
    // Taskdesk's own vaults (pwstore.ts): the phone reads them itself (its keep copy of each vault's key, Face ID).
    if (parts.length === 3 && parts[2] === 'passwords' && method === 'GET') return json(res, 200, { person, vaults: phoneVaultsOf(person) });
    if (method !== 'POST') return json(res, 404, { error: 'Not found' });
    const body = await readJson(req);
    // Changes from the phone: the secret fields come sealed to the vault's key; a lower level needs the vault's key,
    // which only the phone can open (its keep copy), handed over for this one change.
    if (parts[2] === 'passwords' && parts.length === 4) {
      if (parts[3] === 'item') return json(res, 200, { item: itemView(putSealedItem(person, body.vault, body)) });
      if (parts[3] === 'delete') return json(res, 200, { ok: deleteItem(person, body.vault, body.id, body.archive !== false) });
      if (parts[3] === 'restore') return json(res, 200, { ok: restoreItem(person, body.vault, body.id) });
      if (parts[3] === 'level') {
        const v = setLevel(person, body.vault, body.level, typeof body.token === 'string' ? body.token : undefined);
        return json(res, 200, { vault: { slug: v.slug, level: v.level } });
      }
      return json(res, 404, { error: 'Not found' });
    }
    // Mac guard (macguard.ts): pairing (confirmed on the Mac itself) and the grants the phone signed.
    if (parts[2] === 'mac' && parts[3] === 'pair') console.log(`[mac guard] ${person || 'single'}: the phone sent ${parts[4] === 'begin' ? 'pairing step 1' : 'pairing step 2'}`);
    if (parts[2] === 'mac') {
      // Begin (the phone's commitment; the Mac's logins key and nonce back), then pair: one code covers both keys
      // (macguardsig.ts pairCode).
      if (parts.length === 5 && parts[3] === 'pair' && parts[4] === 'begin') return json(res, 200, await pairBegin(ctx.person, body.commit));
      if (parts.length === 4 && parts[3] === 'pair') {
        const r = await pairMac(ctx.person, body.publicKey, body.nonce);
        // Which logins key the Mac's code covered (the phone adds it next, with its signature): only for a v2 pairing.
        if (r.ok && isServer()) {
          notePairing(person, { phoneKey: body.publicKey as string, loginsKey: typeof r.loginsKey === 'string' ? r.loginsKey : null, host: macStatus(ctx.person).host ?? 'Mac' });
          dismissAllOnMac(person);
        }
        return json(res, 200, r);
      }
      if (parts.length === 4 && parts[3] === 'unpair') {
        // queue: the phone's "Unpair this iPhone" works also while the Mac is away (it goes over at its next connection).
        const r = await unpairMac(ctx.person, body.text, body.signature, body.queue === true);
        // Unpaired (or waiting for the Mac): the server's copy of the iPhone's pairing goes now, the Mac's logins key
        // and its sealed copies with it (the iPhone forgot that key too).
        if (r.ok && isServer()) {
          removeMacKey(person, { pairing: true });
          dismissAllOnMac(person);
        }
        return json(res, 200, r);
      }
      if (parts.length === 5 && parts[4] === 'approve') return json(res, 200, { grant: await approveMacGrant(ctx.person, parts[3], body.text, body.signature) });
      if (parts.length === 5 && parts[4] === 'deny') return json(res, 200, { grant: denyMacGrant(ctx.person, parts[3]) });
      if (parts.length === 5 && parts[4] === 'end') return json(res, 200, { grant: await endMacGrant(ctx.person, parts[3], body.text, body.signature) });
      return json(res, 404, { error: 'Not found' });
    }
    // SMS codes (smscode.ts): the person approved with Face ID on the phone and sends the code of the SMS (from the
    // Shortcuts automation, or picked from iOS's suggestion above the keyboard); only here, never in the app's API.
    if (parts[2] === 'sms' && parts.length === 5) {
      if (parts[4] === 'approve') return json(res, 200, { request: approveSms(person, parts[3], { code: body.code, sender: body.sender, via: body.via }) });
      if (parts[4] === 'deny') return json(res, 200, { request: denySms(person, parts[3]) });
      return json(res, 404, { error: 'Not found' });
    }
    // Website logins (sitelogins.ts): the phone's key for the sealed tokens, and the decisions on login requests (the
    // approval carries the tokens the phone opened after Face ID; they are used for that request's items only).
    if (parts[2] === 'logins') {
      if (parts.length === 4 && parts[3] === 'key') {
        const key = setPhoneKey(person, body.publicKey, { text: body.text, signature: body.signature }, body.replace === true);
        // The free Taskdesk vaults' keep copies follow the new key (the others need the old phone's copy).
        resealForPhone(person);
        return json(res, 200, { key });
      }
      // The paired Mac's logins key (right after the pairing): the phone signed it (Face ID) and sealed the on-request
      // tokens to it itself.
      if (parts.length === 5 && parts[3] === 'mac' && parts[4] === 'approve') {
        const mac = setMacKey(person, { publicKey: body.publicKey, text: body.text, signature: body.signature, sealed: body.sealed });
        // Linking: the phone's own vault copies, sealed to the computer key on the phone (newer phone apps), and the
        // computer's vaults the phone has no copy of yet (one Touch ID on the computer).
        const kept = setKeepMac(person, body.keep);
        void shareToPhone(person, true);
        return json(res, 200, { mac, kept });
      }
      if (parts.length === 5 && parts[3] === 'mac' && parts[4] === 'remove') {
        const ok = removeMacKey(person);
        dismissAllOnMac(person);
        return json(res, 200, { ok });
      }
      // The iPhone's own list of a vault it holds a token for (it read it with the SDK; no secrets).
      if (parts.length === 4 && parts[3] === 'list') return json(res, 200, { vault: vaultInfo(setPhoneList(person, { vault: body.vault, title: body.title, index: body.index, cards: body.cards })) });
      // A vault set up on the iPhone itself (no Mac): its read+write token sealed to this phone's key; for a free vault
      // also the token in the clear, which the server keeps to fill at once (it checks that it reads the vault).
      if (parts.length === 4 && parts[3] === 'vault') {
        if (body.tier !== 'free' && body.tier !== 'item') throw new Error('tier must be "free" or "item".');
        // An add, never a replacement: a vault of that name goes first (swipe to remove).
        if (vaultsOf(person).some((v) => v.slug === slugOf(String(body.name ?? '')))) throw new Error(`${String(body.name)} is set up already: remove it first.`);
        if (isOwnVault(person, slugOf(String(body.name ?? '').trim()))) return json(res, 409, { error: 'A Taskdesk vault already has that name. Pick another name.' });
        // The phone's copy first (it must fit this phone's key), so a refused copy leaves nothing behind.
        const k = phoneKeyOf(person);
        if (!k || !isSealed(body.sealed, k.publicKey)) throw new Error('The sealed token does not fit this phone\'s key.');
        if (body.tier === 'free') {
          // Fills at once: the server keeps this token in the clear, so it must only read, and only this vault
          // (the iPhone's copy for changes is another token, `sealed`, that the server cannot open).
          if (typeof body.token !== 'string') throw new Error('A vault that fills at once needs a read-only token for the server.');
          await checkOneVault(body.token.trim());
          const index = JSON.parse(JSON.stringify(await checkFreeToken(body.token.trim(), String(body.name ?? '')))) as unknown[];
          putVault(person, { name: body.name, account: body.account, tier: 'free', token: body.token.trim(), index });
        }
        return json(res, 200, { vault: vaultInfo(setPhoneToken(person, { name: body.name, account: body.account, sealed: body.sealed })) });
      }
      // A Taskdesk vault goes with the vault itself (Settings › Passwords), never as a website-logins entry.
      if (parts.length === 4 && parts[3] === 'remove') {
        if (isOwnVault(person, body.vault)) return json(res, 400, { error: 'Delete this vault in Settings › Passwords.' });
        const ok = removeVault(person, body.vault);
        // The computer forgets its token for it too (now, or when it connects next).
        if (ok && typeof body.vault === 'string') forgetOnMac(person, [body.vault]);
        return json(res, 200, { ok });
      }
      if (parts.length === 5 && parts[4] === 'approve') return json(res, 200, { grant: await approveOnPhone(person, parts[3], body as Record<string, unknown>) });
      if (parts.length === 5 && parts[4] === 'deny') return json(res, 200, { grant: denyLogin(person, parts[3]) });
      // Face ID passed but the phone could not do it (1Password, the network, the app): ended with why, never denied.
      if (parts.length === 5 && parts[4] === 'fail') {
        const g = failLogin(person, parts[3], body.error, 'phone');
        return json(res, 200, { grant: { id: g.id, state: g.state, error: g.error ?? g.result?.error ?? null }, retry: g.retry !== false && g.kind !== 'change' });
      }
      // The person's "Try again" after a failure: the same request once more (a new id the phone then shows).
      if (parts.length === 5 && parts[4] === 'retry') return json(res, 200, { grant: { id: retryLogin(person, parts[3]).id } });
      if (parts.length === 5 && parts[4] === 'end') return json(res, 200, { grant: endLogin(person, parts[3]) });
      return json(res, 404, { error: 'Not found' });
    }
    if (parts.length === 3 && parts[2] === 'accounts') {
      // The sign-in happened on the phone; here only the account and its connector in the person's kit (no token).
      const p = getPerson(person);
      if (!p) return json(res, 400, { error: 'Protected connectors need a shared Taskdesk server (a person with their own kit).' });
      const taken = await kitJson(p, ['list']).then((j) => ((j as { connectors?: { name: string; protected?: unknown }[] }).connectors ?? []).filter((c) => !c.protected).map((c) => c.name)).catch(() => [] as string[]);
      const account = addAccount(person, body.provider, body.email, { write: body.write, label: body.label, taken });
      await kitText(p, ['protect', 'add', account.provider, '--name', account.connector!, '--email', account.email]);
      return json(res, 200, { account });
    }
    if (parts.length === 4 && parts[2] === 'accounts' && parts[3] === 'remove') {
      const a = removeAccount(person, body.id);
      const p = getPerson(person);
      if (a?.connector && p) await kitText(p, ['remove', a.connector]).catch(() => '');
      return json(res, 200, { ok: true });
    }
    if (parts.length === 5 && parts[2] === 'grants') {
      const id = parts[3];
      if (parts[4] === 'approve') return json(res, 200, { grant: approve(person, id, body.accessToken, body.expiresIn, body.scope) });
      if (parts[4] === 'deny') return json(res, 200, { grant: deny(person, id) });
      if (parts[4] === 'fail') {
        const g = failGrant(person, id, body.error);
        return json(res, 200, { grant: { id: g.id, state: g.state, error: g.error ?? null }, retry: readableConnectorError(body.error).retry });
      }
      if (parts[4] === 'retry') return json(res, 200, { grant: { id: retryGrant(person, id).id } });
      if (parts[4] === 'end') return json(res, 200, { grant: end(person, id) });
    }
    return json(res, 404, { error: 'Not found' });
  } catch (e) {
    return json(res, 400, { error: (e as Error).message });
  }
}

/** Who opens this /preview/ address on the phone listener (the person whose task's files these are, or a person who
 *  may read that task, like the web: `can(ctx, task, 'read')` in index.ts).
 *  - With the bearer token (the app's own requests: its web view's scheme handler on iOS, `shouldInterceptRequest` on
 *    Android, also over the Taskdesk network's proxy): that person, the same check as the API.
 *  - Without it (a web view that loads the tailnet address straight): single-user the local person; multiplayer the
 *    person whois names. No whois here (no Tailscale): `'token'`, the preview's own token alone, as before.
 *  null: refused (a wrong bearer token, a login that is no person of this server). */
export async function previewCtx(req: http.IncomingMessage, whois: Whois): Promise<Ctx | 'token' | null> {
  if (req.headers.authorization) return mobileCtxFor(req, whois);
  if (!isMultiplayer()) return LOCAL_CTX;
  const ip = (req.socket.remoteAddress ?? '').replace(/^::ffff:/, '');
  if (ip === '127.0.0.1' || ip === '::1') return 'token';
  const login = await whois(ip);
  if (login === undefined) return 'token';
  const person = login ? personByLogin(login) : undefined;
  return person ? { person: person.id, actor: { kind: 'person', person: person.id } } : null;
}

/** The listener's request handler (exported for tests). */
export function mobileHandler(api: ApiHandler, media: Handler, whois: Whois = tailscaleWhois): http.RequestListener {
  return (req, res) => {
    if (!fromTailnet(req)) return void req.socket.destroy();
    // Before anything awaits: the body's hash, so a repeated send with another body is told apart (idempotency.ts).
    if (req.headers['idempotency-key']) tapBody(req);
    const url = requestUrl(req);
    if (!url) return void res.writeHead(400).end();
    // A task's files in the phone's web view (preview.ts): a web view cannot send the bearer token with a page's
    // pictures and scripts, so the preview's own token is the key here, as on the web. On a shared server the phone's
    // Tailscale login must be a person of this server, when whois knows it.
    if (url.pathname.startsWith(PREVIEW_PREFIX)) {
      void previewCtx(req, whois).then((ctx) => {
        if (!ctx) return json(res, 404, { error: 'Not found' });
        // Another person's task (or their WhatsApp chat) answers like a missing token: nothing to probe.
        servePreview(req, res, url, (root) => {
          if (ctx === 'token' || ctx.person === null) return true;
          const t = getTask(root.task);
          return !!t && can(ctx, t, 'read');
        });
      });
      return;
    }
    mobileCtxFor(req, whois)
      .then((ctx) => {
        if (!ctx) return json(res, 401, { error: 'Unauthorized' });
        // Tells the phone this server dedups repeated sends (idempotency.ts), so it may send a lost one again.
        res.setHeader(IDEMPOTENT_SERVER_HEADER, '1');
        if (!(url.pathname.startsWith('/api/push/remove'))) notePhoneSeen(ctx.person);
        const limit = url.pathname === '/api/dictate' || url.pathname === '/api/voice' ? AUDIO_LIMIT : url.pathname === '/api/upload' ? UPLOAD_LIMIT : BODY_LIMIT;
        if (Number(req.headers['content-length'] ?? 0) > limit) return json(res, 413, { error: 'Too large' });
        const method = req.method ?? 'GET';
        const parts = url.pathname.split('/').filter(Boolean);
        if (url.pathname === '/media' && method === 'GET') return void media(req, res, url, ctx);
        // A person's profile picture (avatars.ts): with the phone's bearer token, for the people of a shared server.
        if (url.pathname.startsWith(AVATAR_PATH) && method === 'GET') {
          if (!isMultiplayer()) return json(res, 404, { error: 'Not found' });
          return void serveAvatar(res, url.pathname);
        }
        // The list (tasklist.ts): slim, gzipped, with an ETag (an unchanged list is a 304 without a body);
        // `?archived=none` without the archive, which comes in pages from /api/tasks/archive.
        const listed = (t: Task) => { const s = slimTask(t); const preview = previewOf(t); return preview ? { ...s, preview } : s; };
        // Built once per change of a task (store.ts tasksVersion) for all phones: they poll every 4 s each. The
        // previews follow the task's changes too (push.ts previewOf, cached by updatedAt).
        if (url.pathname === '/api/tasks' && method === 'GET') return void jsonCachedBy(req, res, `phone|${url.searchParams.get('archived') ?? ''}`, tasksVersion(), () => listOf(shownTasks().filter((t) => !quietAway(t, viewOf(t))), url).map(listed));
        if (url.pathname === '/api/tasks/archive' && method === 'GET') {
          const page = archivePage(shownTasks(), archiveQuery(url));
          return void jsonCached(req, res, { tasks: page.tasks.map(listed), next: page.next });
        }
        // One task (a push or a link to a task the list has not loaded, e.g. an archived one).
        if (parts[0] === 'api' && parts[1] === 'tasks' && parts.length === 3 && method === 'GET') {
          const task = getTask(parts[2]);
          if (!task || !can(ctx, task, 'read')) return json(res, 404, { error: 'No such task' });
          return json(res, 200, listed(task));
        }
        if (parts[0] === 'api' && parts[1] === 'tasks' && parts[3] === 'events' && parts.length === 4 && method === 'GET') {
          const task = getTask(parts[2]);
          // Same rule as the web's events route: the WhatsApp chat is its owner's alone (authz.ts `can`).
          if (!task || !can(ctx, task, 'read')) return json(res, 404, { error: 'No such task' });
          // gzipped with an ETag: the open chat polls every 2.5 s and mostly gets a 304 without a body.
          return void jsonCached(req, res, slimEvents(getEvents(task.id)));
        }
        // The push stream (mobilestream.ts): Server-Sent Events that say when the list or a chat changed, so the app
        // loads them then instead of polling; only about tasks this person may read.
        if (url.pathname === '/api/stream' && method === 'GET') {
          // At every heartbeat the token is checked again like a new request: a revoked one or a removed person ends it.
          return void openStream(ctx, req, res, url, async () => (await mobileCtxFor(req, whois))?.person === ctx.person);
        }
        // A send the app repeats after it lost the answer (same Idempotency-Key) gets the first answer again instead of
        // running twice (idempotency.ts; docs/mesh.md "Requests and the connection").
        return idempotent(ctx.person ?? '', req, res, () => {
          if (parts[0] === 'api' && parts[1] === 'push' && parts.length <= 3 && method === 'POST') return pushRoute(ctx, req, res, parts[2]);
          if (parts[0] === 'api' && parts[1] === 'vault' && parts.length <= 5) return vaultRoute(ctx, req, res, method, parts);
          if (!allowed(method, parts)) return json(res, 404, { error: 'Not found' });
          return api(ctx, req, res, url);
        });
      })
      .catch((err) => json(res, 500, { error: err instanceof Error ? err.message : String(err) }));
  };
}

/** Hands an upgrade for /browser/<profile> on to the live view (index.ts: browserWss + handleLiveView with the ticket). */
export type LiveViewUpgrade = (req: http.IncomingMessage, socket: Duplex, head: Buffer, url: URL, ctx: Ctx) => void;

const refuse = (socket: Duplex, status: string) => socket.end(`HTTP/1.1 ${status}\r\nconnection: close\r\ncontent-length: 0\r\n\r\n`);

/**
 * The listener's WebSocket upgrades (exported for tests): only the server browser's live view, /browser/<profile>?ticket=…
 * Same rules as the web: the phone's bearer token (its person), in multiplayer only the person's own profile, and the
 * one-time ticket from /api/browser/ticket (checked by handleLiveView). A browser page cannot set the Authorization
 * header on a WebSocket; one with an Origin is refused anyway. Everything else (the app's /ws, terminals) stays off.
 */
export function mobileUpgrade(liveView: LiveViewUpgrade, whois: Whois = tailscaleWhois) {
  return (req: http.IncomingMessage, socket: Duplex, head: Buffer) => {
    if (!fromTailnet(req)) return void socket.destroy();
    const url = requestUrl(req);
    if (!url) return void socket.destroy();
    const parts = url.pathname.split('/').filter(Boolean);
    if (parts[0] !== 'browser' || parts.length !== 2 || req.headers.origin || !isServer()) return void refuse(socket, '404 Not Found');
    mobileCtxFor(req, whois)
      .then((ctx) => {
        if (!ctx) return refuse(socket, '401 Unauthorized');
        let profile = '';
        try {
          profile = decodeURIComponent(parts[1]);
        } catch {
          return refuse(socket, '400 Bad Request');
        }
        if (ctx.person !== null && profile !== ctx.person) return refuse(socket, '403 Forbidden');
        liveView(req, socket, head, url, ctx);
      })
      .catch(() => socket.destroy());
  };
}

/** The Tailscale address the iPhone listener is bound to now (null: off, no Tailscale, or failed). */
let bound: string | null = null;
/** The Tailscale listener is up: the pairing QR code (`pairLink`) needs its address, so the UI shows Pair phone (⇧I) only
 *  then (caps.ts). A server only on the Taskdesk network pairs phones with the network's phone join code instead
 *  (Settings › Places; the setup checklist's phone item points there, `phoneItemFor`). */
export const mobileListening = () => bound !== null;

export function startMobile(api: ApiHandler, media: Handler, liveView?: LiveViewUpgrade) {
  if (process.env.TASKDESK_MOBILE === '0') return;
  // Make the tokens now, the pairing script reads them. Single-user: the shared one. Multiplayer: one per person
  // (people.json is read once at startup, so a new person gets theirs on the next restart).
  if (isMultiplayer()) ensureMobileTokens();
  else mobileToken();
  const server = http.createServer(mobileHandler(api, media));
  if (liveView) server.on('upgrade', mobileUpgrade(liveView));

  server.on('error', (err) => {
    console.error(`Mobile listener on port ${MOBILE_PORT} failed: ${err.message}`);
    bound = null;
  });
  const bind = () => {
    const ip = tailscaleIp();
    if (!ip || ip === bound || !isLocal(ip)) return;
    if (bound) {
      server.close();
      server.closeAllConnections();
    }
    server.listen(MOBILE_PORT, ip, () => {
      bound = ip;
      console.log(`Taskdesk for the phone app (iPhone, Android) on http://${ip}:${MOBILE_PORT} (Tailscale only)`);
    });
  };
  bind();
  // Tailscale may start after the service, or the address may change: check again every minute.
  setInterval(bind, 60_000).unref();
  // The Taskdesk network (mesh.ts): its node is userspace (no address on this machine), and `tailscale serve` there
  // forwards the phone port to 127.0.0.1. A loopback request needs the person's token, as before.
  if (meshConfig()) {
    const loop = http.createServer(mobileHandler(api, media));
    if (liveView) loop.on('upgrade', mobileUpgrade(liveView));
    loop.on('error', (err) => console.error(`Mobile listener on 127.0.0.1:${MOBILE_PORT} failed: ${err.message}`));
    loop.listen(MOBILE_PORT, '127.0.0.1', () => console.log(`Taskdesk for the phone app on the Taskdesk network (127.0.0.1:${MOBILE_PORT} behind its node)`));
  }
}
