// The phone apps' push stream (GET /api/stream on the phone listener, mobile.ts): Server-Sent Events that tell the app
// when to load again, so it no longer polls every few seconds. The events carry no task data, only what changed:
//   event: hello     data: {"hb":<heartbeat ms>}   once, right after the stream opens
//   event: tasks     data: {}                      the task list changed (the app loads the list with its ETag)
//   event: task      data: {"id":"<task id>"}      a task's chat changed (an open chat loads it)
//   event: replaced  data: {}                      a newer stream of the same person took this one's place; it ends
//   : hb                                           a comment every HEARTBEAT_MS, so a dead path shows
// Only about tasks the stream's person may read (authz.ts `can(ctx, task, 'read')`; the WhatsApp chat is its owner's
// alone, as in the events route), and `tasks` only for tasks the phone's list shows or showed (store.ts isHiddenTask).
// No server-wide counter goes out (it would tell of other people's work).
// Changes are batched per stream: `task` at most once per GAP_MS, `tasks` at most once per LIST_GAP_MS. At every
// heartbeat each stream's token is checked again (`still`, mobile.ts: the same check as a request): a revoked token or
// a removed person ends it. At most MAX_PER_PERSON streams per person (single-user: all phones share one cap): a new
// one ends the oldest, which first gets `replaced` (a live phone then polls for a while instead of coming straight
// back and pushing out another one; a phone that changed networks left its old one dead, and that one just goes).
// `?task=<id>` names the open chat (a readable task only). Nothing uses it yet: a later change streams the agent's text
// (`delta` messages, runner.ts) of that one task here as `event: delta`.
import type http from 'node:http';
import { can } from './authz.ts';
import type { Ctx } from './ctx.ts';
import { getTask, isHiddenTask, listTasks, onChange, type Task } from './store.ts';

const num = (v: string | undefined, d: number) => (v && Number(v) > 0 ? Number(v) : d);
export const HEARTBEAT_MS = num(process.env.TASKDESK_STREAM_HEARTBEAT_MS, 20_000);
/** The least time between two `task` writes of one stream (an agent at work adds events many times a second). */
export const GAP_MS = num(process.env.TASKDESK_STREAM_GAP_MS, 1000);
/** The least time between two `tasks` writes: each one makes the phone load the list. */
export const LIST_GAP_MS = num(process.env.TASKDESK_STREAM_LIST_GAP_MS, 3000);
/** A first change after a quiet while waits this long for the ones that come with it. */
const BATCH_MS = 100;
export const MAX_PER_PERSON = 6;
/** The app tries again this long after the stream broke (SSE `retry:`; the iPhone app has its own backoff). */
const RETRY_MS = 2000;
/** A client that does not read (a dead path the kernel still buffers for): its stream ends. */
const MAX_BUFFERED = 64 * 1024;

type Seen = Pick<Task, 'owner' | 'channel' | 'listed'>;
/** Is the stream's token still good (the person still there)? Asked at every heartbeat. */
export type StillValid = () => Promise<boolean>;

type Lane = { due: boolean; timer: NodeJS.Timeout | null; last: number };
type Stream = {
  ctx: Ctx;
  res: http.ServerResponse;
  at: number;
  still: StillValid;
  /** The open chat (`?task=`), for `event: delta` later. */
  watch: string | null;
  list: Lane;
  chats: Lane;
  ids: Set<string>;
};

const streams = new Set<Stream>();
/** Who may see each task, also after it is deleted or hidden (`task-deleted` has only the id). */
const known = new Map<string, Seen>();
let listening = false;
let beat: NodeJS.Timeout | null = null;

const seen = (t: Seen): Seen => ({ owner: t.owner, channel: t.channel, listed: t.listed });
const lane = (): Lane => ({ due: false, timer: null, last: 0 });
/** The person's phone list shows (or showed) this task. */
const inList = (s: Stream, t: Seen | undefined) => !!t && !isHiddenTask(t) && can(s.ctx, t, 'read');

/** Open streams (tests). */
export const streamCount = () => streams.size;

function listen() {
  if (listening) return;
  listening = true;
  for (const t of listTasks()) known.set(t.id, seen(t));
  onChange((msg) => {
    const m = msg as { type?: string; task?: Task; id?: string; taskId?: string };
    if (m.type === 'task' && m.task?.id) {
      const before = known.get(m.task.id);
      const now = seen(m.task);
      known.set(m.task.id, now);
      // Also when it just left the list (hidden now): who saw it there must load the list without it.
      for (const s of streams) if (inList(s, now) || inList(s, before)) markList(s);
    } else if (m.type === 'task-deleted' && m.id) {
      const t = known.get(m.id);
      known.delete(m.id);
      for (const s of streams) if (inList(s, t)) markList(s);
    } else if (m.type === 'event' && m.taskId) {
      const t = getTask(m.taskId);
      if (t) for (const s of streams) if (can(s.ctx, t, 'read')) markChat(s, m.taskId);
    }
    // Later: `delta` (streamed agent text, runner.ts) goes to the streams whose `watch` is its task, at once (no batching).
  });
}

function schedule(s: Stream, l: Lane, gap: number, send: () => string) {
  l.due = true;
  if (l.timer) return;
  const wait = Math.max(BATCH_MS, l.last + gap - Date.now());
  l.timer = setTimeout(() => {
    l.timer = null;
    l.last = Date.now();
    l.due = false;
    const out = send();
    if (out) write(s, out);
  }, wait);
  l.timer.unref();
}

function markList(s: Stream) {
  schedule(s, s.list, LIST_GAP_MS, () => 'event: tasks\ndata: {}\n\n');
}

function markChat(s: Stream, id: string) {
  s.ids.add(id);
  schedule(s, s.chats, GAP_MS, () => {
    let out = '';
    for (const i of s.ids) out += `event: task\ndata: ${JSON.stringify({ id: i })}\n\n`;
    s.ids.clear();
    return out;
  });
}

function write(s: Stream, text: string) {
  if (s.res.writableEnded || s.res.destroyed) return close(s);
  if (s.res.writableLength > MAX_BUFFERED) return void s.res.destroy();
  s.res.write(text);
}

function close(s: Stream, last?: string) {
  if (!streams.delete(s)) return;
  for (const l of [s.list, s.chats]) if (l.timer) clearTimeout(l.timer);
  s.list.timer = s.chats.timer = null;
  if (!streams.size && beat) {
    clearInterval(beat);
    beat = null;
  }
  if (!s.res.writableEnded && !s.res.destroyed) s.res.end(last);
}

let beating = false;
async function heartbeat() {
  // A slow check (whois) never runs twice at once.
  if (beating) return;
  beating = true;
  try {
    await beatAll();
  } finally {
    beating = false;
  }
}
async function beatAll() {
  for (const s of [...streams]) {
    let ok = false;
    try {
      ok = await s.still();
    } catch {
      ok = false;
    }
    if (!streams.has(s)) continue;
    if (!ok) close(s);
    else write(s, ': hb\n\n');
  }
}

/** GET /api/stream for an authenticated phone request (mobile.ts has checked the bearer token and made `ctx`; `still`
 *  checks it again the same way). */
export function openStream(ctx: Ctx, req: http.IncomingMessage, res: http.ServerResponse, url: URL, still: StillValid) {
  listen();
  const asked = url.searchParams.get('task');
  const watched = asked ? getTask(asked) : undefined;
  const s: Stream = { ctx, res, at: Date.now(), still, watch: watched && can(ctx, watched, 'read') ? watched.id : null, list: lane(), chats: lane(), ids: new Set() };
  // The person's oldest streams end (one phone that came back on a new network, or many phones of one person).
  const mine = [...streams].filter((o) => o.ctx.person === ctx.person).sort((a, b) => a.at - b.at);
  for (const o of mine.slice(0, Math.max(0, mine.length - MAX_PER_PERSON + 1))) close(o, 'event: replaced\ndata: {}\n\n');
  streams.add(s);
  const sock = req.socket;
  sock.setTimeout(0);
  sock.setNoDelay(true);
  sock.setKeepAlive(true, HEARTBEAT_MS);
  res.writeHead(200, {
    'content-type': 'text/event-stream; charset=utf-8',
    // No proxy on the way (the Taskdesk network's node, `tailscale serve`) may keep it or hold it back.
    'cache-control': 'no-cache, no-store, no-transform',
    'x-accel-buffering': 'no',
    connection: 'keep-alive',
  });
  res.write(`retry: ${RETRY_MS}\nevent: hello\ndata: ${JSON.stringify({ hb: HEARTBEAT_MS })}\n\n`);
  res.on('close', () => close(s));
  res.on('error', () => close(s));
  beat ??= setInterval(() => void heartbeat(), HEARTBEAT_MS);
  beat.unref();
}
