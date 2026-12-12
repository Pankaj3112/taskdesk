// The phone apps' push stream (GET /api/stream on the phone listener, mobile.ts): Server-Sent Events that tell the app
// when to load again, so it no longer polls every few seconds. The events carry no task data, only what changed:
//   event: hello  data: {"v":<list version>,"hb":<heartbeat ms>}   once, right after the stream opens
//   event: tasks  data: {"v":<list version>}                       the task list changed (the app loads it with its ETag)
//   event: task   data: {"id":"<task id>"}                         a task's chat changed (an open chat loads it)
//   : hb                                                           a comment every HEARTBEAT_MS, so a dead path shows
// Only about tasks the stream's person may read (authz.ts `can(ctx, task, 'read')`; the WhatsApp chat is its owner's
// alone, as in the events route), and `tasks` only for tasks the phone's list shows (store.ts isHiddenTask).
// Changes are batched per stream: at most one write per GAP_MS. At most MAX_PER_PERSON streams per person: a new one
// ends the oldest (a phone that changed networks leaves its old one half open until the heartbeat finds it).
// `?task=<id>` names the open chat (a readable task only). Nothing uses it yet: a later change streams the agent's text
// (`delta` messages, runner.ts) of that one task here as `event: delta`.
import type http from 'node:http';
import { can } from './authz.ts';
import type { Ctx } from './ctx.ts';
import { getTask, isHiddenTask, listTasks, onChange, tasksVersion, type Task } from './store.ts';

const num = (v: string | undefined, d: number) => (v && Number(v) > 0 ? Number(v) : d);
export const HEARTBEAT_MS = num(process.env.TASKDESK_STREAM_HEARTBEAT_MS, 20_000);
/** The least time between two writes of one stream (an agent at work changes its task many times a second). */
export const GAP_MS = num(process.env.TASKDESK_STREAM_GAP_MS, 1000);
/** A first change after a quiet while waits this long for the ones that come with it. */
const BATCH_MS = 100;
export const MAX_PER_PERSON = 3;
/** The app tries again this long after the stream broke (SSE `retry:`; the iPhone app has its own backoff). */
const RETRY_MS = 2000;
/** A client that does not read (a dead path the kernel still buffers for): its stream ends. */
const MAX_BUFFERED = 64 * 1024;

type Seen = Pick<Task, 'owner' | 'channel' | 'listed'>;

type Stream = {
  ctx: Ctx;
  res: http.ServerResponse;
  at: number;
  /** The open chat (`?task=`), for `event: delta` later. */
  watch: string | null;
  list: boolean;
  ids: Set<string>;
  timer: NodeJS.Timeout | null;
  last: number;
};

const streams = new Set<Stream>();
/** Who may see each task, also after it is deleted (its `task-deleted` message has only the id). */
const known = new Map<string, Seen>();
let listening = false;
let beat: NodeJS.Timeout | null = null;

const seen = (t: Seen): Seen => ({ owner: t.owner, channel: t.channel, listed: t.listed });

/** Open streams (tests). */
export const streamCount = () => streams.size;

function listen() {
  if (listening) return;
  listening = true;
  for (const t of listTasks()) known.set(t.id, seen(t));
  onChange((msg) => {
    const m = msg as { type?: string; task?: Task; id?: string; taskId?: string };
    if (m.type === 'task' && m.task?.id) {
      const t = seen(m.task);
      known.set(m.task.id, t);
      if (!isHiddenTask(t)) for (const s of streams) if (can(s.ctx, t, 'read')) mark(s, true);
    } else if (m.type === 'task-deleted' && m.id) {
      const t = known.get(m.id);
      known.delete(m.id);
      if (t && !isHiddenTask(t)) for (const s of streams) if (can(s.ctx, t, 'read')) mark(s, true);
    } else if (m.type === 'event' && m.taskId) {
      const t = getTask(m.taskId);
      if (t) for (const s of streams) if (can(s.ctx, t, 'read')) mark(s, false, m.taskId);
    }
    // Later: `delta` (streamed agent text, runner.ts) goes to the streams whose `watch` is its task, at once (no batching).
  });
}

function mark(s: Stream, list: boolean, id?: string) {
  if (list) s.list = true;
  if (id) s.ids.add(id);
  if (s.timer) return;
  const wait = Math.max(BATCH_MS, s.last + GAP_MS - Date.now());
  s.timer = setTimeout(() => flush(s), wait);
  s.timer.unref();
}

function flush(s: Stream) {
  s.timer = null;
  s.last = Date.now();
  let out = '';
  if (s.list) out += `event: tasks\ndata: ${JSON.stringify({ v: tasksVersion() })}\n\n`;
  for (const id of s.ids) out += `event: task\ndata: ${JSON.stringify({ id })}\n\n`;
  s.list = false;
  s.ids.clear();
  if (out) write(s, out);
}

function write(s: Stream, text: string) {
  if (s.res.writableEnded || s.res.destroyed) return close(s);
  if (s.res.writableLength > MAX_BUFFERED) return void s.res.destroy();
  s.res.write(text);
}

function close(s: Stream) {
  if (!streams.delete(s)) return;
  if (s.timer) clearTimeout(s.timer);
  s.timer = null;
  if (!streams.size && beat) {
    clearInterval(beat);
    beat = null;
  }
  if (!s.res.writableEnded && !s.res.destroyed) s.res.end();
}

/** GET /api/stream for an authenticated phone request (mobile.ts has checked the bearer token and made `ctx`). */
export function openStream(ctx: Ctx, req: http.IncomingMessage, res: http.ServerResponse, url: URL) {
  listen();
  const asked = url.searchParams.get('task');
  const watched = asked ? getTask(asked) : undefined;
  const s: Stream = { ctx, res, at: Date.now(), watch: watched && can(ctx, watched, 'read') ? watched.id : null, list: false, ids: new Set(), timer: null, last: 0 };
  // The person's oldest streams end (one phone that came back on a new network, or a few phones of one person).
  const mine = [...streams].filter((o) => o.ctx.person === ctx.person).sort((a, b) => a.at - b.at);
  for (const o of mine.slice(0, Math.max(0, mine.length - MAX_PER_PERSON + 1))) close(o);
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
  res.write(`retry: ${RETRY_MS}\nevent: hello\ndata: ${JSON.stringify({ v: tasksVersion(), hb: HEARTBEAT_MS })}\n\n`);
  res.on('close', () => close(s));
  res.on('error', () => close(s));
  beat ??= setInterval(() => {
    for (const o of streams) write(o, ': hb\n\n');
  }, HEARTBEAT_MS);
  beat.unref();
}
