import { ProviderEmailForm } from './ProviderEmail.tsx';
import { useAntigravitySignIn } from './AntigravitySignIn.tsx';
import { keyText, modKey } from './keys.ts';
import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Logo } from './Logo.tsx';
import { ProviderWizard } from './ProviderWizard.tsx';
import { mergeProvider } from './providerwizard.ts';
import { I } from './icons.tsx';
import { Badge, Button, Empty, InfoTip, Notice, Progress, Shimmer, Skeleton, Kbd } from './ui.tsx';
import { api, logoKey, signsIn, type Account, type Fallback, type Model, type ProviderKind, type ProviderStatus, type ProviderStub, type ServerAccount, type Task, type Use, type UsageWindow } from './api.ts';
import { record, recordCant } from './undo.ts';
import { ModelPicker } from './ModelPicker.tsx';
import { AUTO_PICK, modelName, refreshModels, setCachedUse, useModels } from './Models.tsx';
import { here, isServerMode, linkTarget } from './mode.ts';
import { amAdmin, isMultiplayer } from './team.ts';
import type { ReactNode } from 'react';
import { at, DAY, nextWeekday, suggestWhen, tomorrowAt } from './when.ts';
import { CloseButton, Surface, keyAway } from './surface.tsx';
import { Input } from './components/ui/input.tsx';
import { Checkbox } from './components/ui/checkbox.tsx';
import { Label } from './components/ui/label.tsx';
import { has, helpRowShown, serverCaps, type Caps } from './caps.ts';
import { NO_PROVIDER, VENDORS, byVendor, providerLimit, providerWins, vendorOf, vendorOrder, type Win } from './vendors.ts';
import { rowMenuOpen, type Item } from './RowMenu.tsx';
import { SecretLink } from './secretlink.tsx';
import { ProviderCard, type KeyHint } from './ProviderCard.tsx';
import { SetTitle } from './Settings.tsx';
import { SubscriptionOrder, type OrderHandle } from './SubscriptionOrder.tsx';
import { englishOf, serverText, uiLocale, t, useT, whenAt } from './i18n.ts';

const inElectron = navigator.userAgent.includes('Electron');

/** A key column text ("⇧1 – ⇧9, then ⇧↵") with its keys as keycaps; words between them stay text. */
const KEY = /^(?:[⌘⇧⌥⌃]*(?:[A-Z0-9↵↑↓\\`?]|Tab)|[⌘⇧⌥⌃]+,|esc)$/;
export function keycaps(text: string): ReactNode {
  if (text === '/') return <Kbd>/</Kbd>;
  return text.split(/\s+/).filter(Boolean).map((part, i) => {
    const comma = part.endsWith(',') && part.length > 1 && !/^[⌘⇧⌥⌃]+,$/.test(part); // "⌘," is the settings key
    const word = comma ? part.slice(0, -1) : part;
    return (
      <span key={i} className="keys-part">
        {KEY.test(word) ? <Kbd>{word}</Kbd> : word === 'or' ? t('or') : word === 'then' ? t('then') : keyText(word)}
        {comma ? ',' : ''}
      </span>
    );
  });
}

export function Help({ onClose, server = false, caps: given, whatsapp = false }: { onClose: () => void; server?: boolean; caps?: Caps; whatsapp?: boolean }) {
  // What is set up here (caps.ts): a row shows only when its key works. Without caps: everything as before.
  const tr = useT();
  const caps: Caps = given ?? { ...serverCaps(null), incognito: server, multiplayer: isMultiplayer(), server, electron: inElectron, updater: true };
  const rows = ([
    ['#Tasks', ''],
    ['C   or   ⌘N', 'New task'],
    ['/', 'Search'],
    ['G T', 'To-dos: board and list'],
    ['⇧T', 'New to-do'], ['⇧J', 'To-dos beside the task (again: hide)'],
    ['G M', 'Inbox: mail and chats'],
    ['⌘K', 'All commands'],
    ['G I   or   ⌘1', 'Needs you'],
    ['G W   or   ⌘2', 'Working'],
    ['G A   or   ⌘3', 'Archive'],
    ['G R   or   ⌘4', 'Later'],
    ['G F   or   ⌘5', 'Scheduled: tasks that repeat'],
    ['G D', 'Design system: tokens and shared parts'],
    ['G L', 'Load: is this machine big enough?'],
    ['G P', 'Passwords: website logins of your vaults'],
    ['G K', 'Secrets: keys and tokens for agents, connectors and models'],
    ['⇧⌘E', 'New scheduled task (on New task: Repeat)'],
    ['J / K   or   ↓ / ↑', 'Next / previous task'],
    ['#Inbox', ''],
    ['J / K', 'Next / previous conversation'],
    ['Tab / ⇧Tab', 'Next / previous split (the tabs: Important, Other, …)'],
    ['/', 'Search every conversation and your mailbox (Esc closes)'],
    ['↵', 'Open the conversation'],
    ['⌘↵', 'Send the draft'],
    ['R', 'Reply to the sender (in a mail)'],
    ['↵  or  ⇧R', 'Reply all (in a mail)'],
    ['F', 'Forward (in a mail)'],
    ['U', 'Mark unread and back to the list'],
    ['S', 'Star or unstar (in a mail)'],
    ['L', 'Labels (in a mail)'],
    ['#', 'Move to trash (in a mail)'],
    ['A', 'Ask this conversation’s agent about it'],
    ['E', 'Archive (with its session)'],
    ['H', 'Later (with its session)'],
    ['C', 'New mail: ⌘↵ sends, Esc closes and keeps the draft'],
    ['⌘;  or  ;name', 'Insert a snippet in a reply or new mail; Tab moves to its next field'],
    ['⌘K › Manage snippets', 'Make, change and delete snippets (N new, ↵ edit, ⌫ delete)'],
    ['⌘⇧↵', 'Send later: tomorrow 8:00, Monday 8:00, in 1 hour or a time you type'],
    ['⇧H   or   ⌘⇧H  (in a reply or New mail)', 'Remind me if no reply: 1 day, 3 days, 1 week or a time'],
    ['Z  (after Send)', 'Undo send: the text goes back into the compose'],
    ['U', 'Mark read or unread (in the list)'],
    ['⇧O', 'Open in Gmail or Slack'],
    ['0', 'Calendar: show or hide the day’s agenda (in the list)'],
    ['← / →   T', 'Calendar: previous / next day, today'],
    ['⌘K', 'Inbox commands for the selected conversation'],
    ['#Scheduled page', ''],
    ['J / K, ↵', 'Move, open its task'],
    ['R', 'Run now'],
    ['P', 'Pause or resume'],
    ['S', 'Edit schedule'],
    ['⌫, then ⌫', 'Delete the schedule'],
    ['#To-dos page', ''],
    ['C', 'New to-do: ↵ to the list (Mine: to me), ⇧↵ I do it, ⌘↵ an agent does it'],
    ['J / K, ↵', 'Move, open the details'],
    ['S / P', 'Next status / priority'],
    ['A / M / X', 'Start with an agent / I do it / done'],
    ['F', 'Mine, all or the agents’ to-dos'],
    ['D', 'Display options: layout, grouping, ordering, properties'],
    ['G / O / R / 0  (in Display)', 'Next grouping / ordering, reverse the order, back to the defaults'],
    ['⌫, then Z', 'Delete, undo'],
    ['V', 'List or board'],
    ...(caps.bots ? ([['#Bots', ''], ['G B', 'All Bots'], ['⇧N', 'Hire a Bot'], ['⇧G  (on a Bot)', 'Bot settings: name, job, budget, level'], ['⇧E  (on a Bot)', 'Add work to its work list']] as [string, string][]) : []),
    ['#New task', ''],
    ['↵', 'Start##verb'],
    ['⇧↵', 'New line'],
    ['⌘O', 'Folder'],
    ['⇧⌘M', 'Model'],
    ['⇧⌘P', 'Place'],
    ['⇧⌘E', 'Repeat: every day, weekday, week or month (the first run is now)'],
    ['R   or   ↵  (focus outside the text)', 'Back into the text field'],
    ...(inElectron && server ? [['⇧⌘I', 'Private: only on this computer'] as [string, string]] : []),
    ...(has('incognito', caps) ? [['⇧⌘U', 'Incognito: the agent knows nothing of you'] as [string, string]] : []),
    ['#Reply', ''],
    ['↵', 'Write a reply'],
    ['↵  (in reply)', 'Send'],
    ['Q', 'Ask a question: the agent only answers, the task stays'],
    ['/ in the reply box', 'Slash commands, like Claude Code: /model, /clear, /compact, your own commands and skills'],
    ['A', 'Reply to the agent\'s last message (quote it, like WhatsApp)'],
    ['⌘L', 'Reply quoting only the text selected in a message'],
    ['⌥↑ / ⌥↓  (in reply)', 'Quote an older / newer message; esc drops the quote'],
    ['@  (in reply)', 'Reference a folder: pick it, ↵ puts @path/ into the text'],
    ['⌃⌥R', 'Voice message: ↵ sends, esc deletes'],
    ['⌃⌥T', 'Transcribe a failed voice message again'],
    ['⌃⌥X', 'Cancel the transcription of a voice message'],
    ['#Cards', ''],
    ['1 – 9', 'Pick an option, next step or command'],
    ['⇧1 – ⇧9, then ⇧↵', 'Tick several, then send them'],
    ['⌥1 – ⌥9', 'Ask the agent to explain an option'],
    ['→  (Next task)', 'After a decision: open the next task that needs you'],
    ['#This task', ''],
    ['⌘F', 'Find in this task: ↵ older match, ⇧↵ newer'],
    ['E', 'Archive / unarchive'],
    ['Z', 'Undo archive or reminder'],
    ['H', 'Remind: hide until a time'],
    ['X', 'Stop the agent, or resume it when it stopped'],
    ['S', 'Start now on this server (a task waiting for room)'],
    ['⇧R', 'Rewind: code, conversation or both'],
    ['⌃T', 'Show or hide the agent\'s steps above the reply box'],
    ['⌘⇧M', 'Model of this task: the model picker'],
    ['⌘⇧E', 'Reasoning of this task: how hard the model thinks'],
    ['⇧K', 'Context window of this task: 400k or 1M'],
    ['⇧X', 'Priority on or off: pinned at the top, its questions pop up over other tasks'],
    ['I', 'Pin or unpin the task: pinned tasks stay on top of the list'],
    ['N', 'New side chat: another chat in this task, as a tab (the sidebar keeps one row)'],
    ['⇧← / ⇧→', 'Previous / next side chat of this task'],
    ['⌘J', 'Open the priority task that needs you (the pop-up); ⌘⇧J later, ⌘⌥J quick answer'],
    ['⇧C', 'Compact the session: the agent summarizes and goes on from the summary'],
    ['⇧F', 'Workflow: run the next scheduled run now (without its gate)'],
    ['⇧Z', 'Workflow: pause or resume the scheduled runs'],
    ['D', 'Side pane: Changes (the folder\'s uncommitted diff)'],
    ['F', 'Side pane: Files of the task folder (markdown rendered, edit saves by itself)'],
    ['T   or   ⌃`', 'Terminal'],
    ['L, then 1 – 9', tr('Open a link in {where}', { where: tr(linkTarget()) })],
    ...(isServerMode() ? [['L, then ⌥↵', 'Choose again where the link opens'] as [string, string]] : []),
    ...(isServerMode() ? [['Click a link', 'Choose where it opens; ⌥-click asks again, ⌘-click opens it on this device'] as [string, string]] : []),
    ['V', 'Preview'],
    ['⇧V', 'Preview: full screen (Esc goes back)'],
    ['Drag a divider', 'Column width; double-click resets; ← → when focused'],
    ['P', 'Pick an element in the preview (desktop app)'],
    ['⌥⇧R', 'Preview: restart its dev server'],
    ['⌘[ / ⌘]   or   ⌘← / ⌘→', 'Preview: back / forward'],
    ['⌘↑', 'Preview: back to the page the agent opened'],
    ['Click an image', 'Full size: ← / → move, + / − / 0 zoom'],
    ['⌘K → Model', 'Model of this task'],
    ['⌘\\', 'Details panel'],
    ['⌘B', 'Hide or show the sidebar'],
    ['⌘[ ⌘]', 'Back and forward between tasks and pages'],
    ['↵   ⌥↑ ⌥↓', 'Details panel, on a section heading: fold it, move it up or down'],
    ['#Taskdesk', ''],
    ['?', 'Keyboard shortcuts (this list)'],
    ['⌘,', 'Settings'],
    ['⇧⌘,', 'Settings beside the chat, or full screen'],
    ['⌘F', 'Search all settings (in Settings; / too)'],
    ...(isMultiplayer()
      ? ([
          ['O', 'Mine / Everyone'],
          ['⇧O', 'Only my tasks'],
          ['⇧A', 'AI models and providers'],
          ['⇧M   or   ⇧L', 'Connectors'],
        ] as [string, string][])
      : ([
          ['⇧A', 'AI models and providers'],
          ['⇧M', 'Connectors per folder'],
        ] as [string, string][])),
    ['⇧P', tr('Places: {here} or another machine', { here: tr(here()) })],
    ['⇧Y', 'Usage: where the limits go'],
    ['⇧J  (Memory, on a phone)', 'Memory: what agents remember about you'],
    ['⇧D', 'Your computer'],
    ['⇧D, C', "I'm closing my computer: its tasks push their work and go on on this server"],
    ['⇧D, A', 'Run on my computer without asking (or ask again)'],
    ['⇧D, U', 'Use my computer for tasks: Off, When the server is busy, Prefer my computer'],
    ['⇧D, − + 0', 'Tasks on my computer at once: fewer, more, or no limit'],
    ['⇧D, W', 'Show or hide what ran on my computer'],
    ...(server ? ([['⇧D, I', 'Import from your computer: connectors, keys, memory and rules']] as [string, string][]) : []),
    ['⇧I', 'Connect phone'],
    ...(whatsapp ? ([['⇧H', 'WhatsApp: talk to your agent from WhatsApp']] as [string, string][]) : []),
    ['⇧B', server ? 'Server browser' : 'Taskdesk Chrome'],
    ...(server ? ([['⇧V', 'Server browser: docked / full screen']] as [string, string][]) : []),
    ['⇧Q', 'Report a bug or share an idea with the Taskdesk team'],
    ['⇧S', 'Setup session'],
    ['⇧U', 'Update Taskdesk'],
    ['⇧W', 'Keep awake'],
    ['⌥⌘P', 'Private sessions'],
    ['#Settings pages', ''],
    ['J / K   or   ↑ / ↓  (AI models)', 'Next or previous provider'],
    ['D  (Usage)', 'Last 7 / 14 / 30 days'],
    ['M  (Usage)', 'One calendar month'],
    ['← / →  (Usage, month)', 'Month before / after'],
    ['T  (Usage, month)', 'Back to this month'],
    ...(server ? ([['I  (Behavior, on a server)', 'Install local speech to text (admins)']] as [string, string][]) : []),
    ['A  (AI models)', 'Add a provider or coding agent: step by step, then sign in'],
    ['/  (Add a provider)', 'Search providers and agents'],
    ['M  (Add a provider)', 'Show more: every coding agent (ACP)'],
    ['1 – 9  (Add a provider)', 'Pick a provider; on Sign in: a sign-in method'],
    ['↵  (Add a provider)', 'Next step, start the sign-in, save the key'],
    ['D  (Add a provider, Sign in)', 'Open the provider\'s docs'],
    ['R  (Add a provider, Sign in)', 'Check the status again'],
    ['T  (Add a provider, Sign in)', 'Show or hide the sign-in terminal'],
    ['N  (Passwords)', 'New vault'],
    ['I  (Passwords)', 'Import passwords from another password manager'],
    ['R  (Passwords, a vault open)', 'Rename the vault'],
    ['C  (Passwords)', 'Set up this computer for your vaults (or give the linked phone its vaults)'],
    ['C  (Taskdesk network)', 'A join code for the desktop app on another computer'],
    ['P  (Taskdesk network)', 'A join code for the iPhone app'],
    ['esc', 'Leave a field, close dialogs'],
  ] as [string, string][]).filter(([k]) => helpRowShown(k, caps));
  const [q, setQ] = useState('');
  const words = q.toLowerCase().split(/\s+/).filter(Boolean);
  const hit = ([k, v]: [string, string]) => words.every((w) => `${k} ${keyText(k)} ${englishOf(v)} ${tr(v)}`.toLowerCase().includes(w)); // "ctrl" finds ⌘ keys outside the computer
  // A group heading shows only when one of its rows matches.
  const shown = rows.filter((r, i) => {
    if (!r[0].startsWith('#')) return hit(r);
    for (let j = i + 1; j < rows.length && !rows[j][0].startsWith('#'); j++) if (hit(rows[j])) return true;
    return false;
  });
  return (
    <Surface className="help" onClose={onClose}>
        <div className="help-head">
          <h2>{tr('Keyboard shortcuts')}</h2>
          <Input bare className="help-filter" autoFocus value={q} onChange={(e) => setQ(e.target.value)} placeholder={tr('Filter')} aria-label={tr('Filter the keys')} spellCheck={false} />
          <CloseButton onClose={onClose} />
        </div>
        <div className="help-body" role="region" tabIndex={0} aria-label={tr("All keys")}>
          {shown.length === 0 && <p className="dialog-lede">{tr('No key matches “{q}”.', { q })}</p>}
          <table>
            <tbody>
              {shown.map(([k, v], i) =>
                k.startsWith('#') ? (
                  <tr key={k} className="help-group">
                    <th colSpan={2}>{tr(k.slice(1))}</th>
                  </tr>
                ) : (
                  <tr key={`${k}-${i}`}>
                    <td className="keys">{keycaps(tr(k))}</td>
                    <td>{keyText(tr(v))}</td>
                  </tr>
                ),
              )}
            </tbody>
          </table>
        </div>
    </Surface>
  );
}

// ⇧A, or by itself when a task hits the usage limit: pick the Claude account, see its usage, go on.

export function resetText(ms: number | null): string {
  if (!ms) return '';
  const left = ms - Date.now();
  if (left <= 0) return t('resets now');
  if (left < 24 * 3600_000) {
    const mins = Math.round(left / 60_000);
    if (mins <= 0) return t('resets now');
    const h = Math.floor(mins / 60);
    const m = mins % 60;
    const at = new Intl.DateTimeFormat(uiLocale(), { hour: 'numeric', minute: '2-digit' }).format(ms);
    return t('resets in {time} · {at}', { time: `${h ? `${h}h` : ''}${h && m ? ' ' : ''}${m || !h ? `${m}m` : ''}`, at });
  }
  return t('resets {when}', { when: new Intl.DateTimeFormat(uiLocale(), { weekday: 'short', hour: 'numeric', minute: '2-digit' }).format(ms) });
}

export function Bar({ label, w, tip }: { label: string; w: UsageWindow | null; /** The tooltip instead of the reset time (OneBar: every window). */ tip?: string }) {
  const tr = useT();
  if (!w)
    return (
      <div className="ubar none" title={tr('Claude did not report this limit')}>
        <div className="ubar-top">
          <span>
            {label} <b>—</b>
          </span>
          <span>{tr('not reported')}</span>
        </div>
        <Progress value={0} />
      </div>
    );
  const used = Math.max(0, Math.min(100, Math.round(w.pct)));
  return (
    // The same as the iPhone: the bar fills with what is used, the number says the same, red from 90 %.
    <div className={`ubar ${used >= 90 ? 'full' : ''}`} title={tip ?? (w.resetsAt ? `${label}: ${resetText(w.resetsAt)}` : undefined)}>
      <div className="ubar-top">
        <span>
          {label} <b>{tr('{n}% used', { n: used })}</b>
        </span>
        <span>{w.resetsAt ? resetText(w.resetsAt) : ''}</span>
      </div>
      <Progress value={used} tone={used >= 90 ? 'bad' : 'accent'} />
    </div>
  );
}

/** The 5-hour and weekly bars of an account; an account with only a weekly limit (Claude Ultra) shows no 5-hour bar. */
export function UsageBars({ usage }: { usage: NonNullable<Account['usage']> }) {
  const tr = useT();
  return (
    <span className="acct-bars">
      {usage.noFiveHour ? (
        <span className="ubar-nolimit" title={tr('Claude reports only a weekly limit for this account')}>
          {tr('No 5-hour limit reported')}
        </span>
      ) : (
        <Bar label="5 h" w={usage.fiveHour} />
      )}
      <Bar label={tr('Week')} w={usage.sevenDay} />
      {usage.scoped?.map((s) => <Bar key={s.label} label={tr('{model} · week', { model: s.label })} w={s} />)}
    </span>
  );
}

/** One bar for an account or provider: the window that limits now (the fullest: 5 h, week or a model group), every
 *  window with its reset time in the tooltip. Nothing when it reports none. */
export function OneBar({ wins }: { wins: Win[] }) {
  const tr = useT();
  const w = wins.reduce<Win | null>((best, x) => (!best || x.pct > best.pct ? x : best), null);
  if (!w) return null;
  const cap = (n: string) => n[0].toUpperCase() + n.slice(1);
  const tip = wins.map((x) => `${cap(x.name)}: ${tr('{n}% used', { n: Math.round(x.pct) })}${x.resetsAt ? ` · ${resetText(x.resetsAt)}` : ''}`).join('\n');
  return (
    <span className="acct-bars">
      <Bar label={cap(w.name)} w={{ pct: w.pct, resetsAt: w.resetsAt }} tip={tip} />
    </span>
  );
}

/** A Claude account's windows for OneBar: 5 h (none when Claude reports only a weekly limit), week, per-model weeks. */
export function claudeWins(usage: NonNullable<Account['usage']>): Win[] {
  return [
    !usage.noFiveHour && usage.fiveHour ? { name: '5 h', pct: usage.fiveHour.pct, resetsAt: usage.fiveHour.resetsAt ?? null } : null,
    usage.sevenDay ? { name: t('Week'), pct: usage.sevenDay.pct, resetsAt: usage.sevenDay.resetsAt ?? null } : null,
    ...(usage.scoped ?? []).map((x) => ({ name: t('{model} · week', { model: x.label }), pct: x.pct, resetsAt: x.resetsAt ?? null })),
  ].filter((x): x is Win => !!x);
}

/** A provider's usage windows as bars (Antigravity per model group, Codex 5 h and week); nothing when it reports none. */
export function WinBars({ wins }: { wins: Win[] }) {
  if (!wins.length) return null;
  return (
    <span className="acct-bars">
      {wins.map((w) => (
        <Bar key={w.name} label={w.name[0].toUpperCase() + w.name.slice(1)} w={{ pct: w.pct, resetsAt: w.resetsAt }} />
      ))}
    </span>
  );
}

const minutesAgo = (at: number) => {
  const m = Math.round((Date.now() - at) / 60_000);
  return m < 1 ? t('just now') : m < 60 ? t('{n} min ago', { n: m }) : m < 48 * 60 ? t('{n} h ago', { n: Math.round(m / 60) }) : t('{n} days ago', { n: Math.round(m / 1440) });
};

export const KIND_INFO: { kind: ProviderKind; label: string; hint: string; baseUrl?: string; key?: string; keyOptional?: boolean }[] = [
  { kind: 'openrouter', label: 'OpenRouter', hint: 'Any model on OpenRouter, also open-source models (Qwen, Kimi, GLM, DeepSeek). Pay per token with an API key.', key: 'OPENROUTER_API_KEY' }, // i18n-ignore: tr() at render
  { kind: 'codex', label: 'OpenAI Codex', hint: 'The Codex agent: sign in with your ChatGPT plan, or use an OpenAI API key.', key: 'OPENAI_API_KEY', keyOptional: true }, // i18n-ignore: tr() at render
  { kind: 'antigravity', label: 'Google Antigravity', hint: 'The Antigravity agent (Gemini): sign in with your Google account. Google AI Pro or Ultra gives Gemini 4 Neon.', keyOptional: true }, // i18n-ignore: tr() at render
  { kind: 'ollama', label: 'Ollama', hint: 'Models on this machine. Ollama 0.14 or newer must run (ollama serve).', baseUrl: 'http://127.0.0.1:11434', keyOptional: true }, // i18n-ignore: tr() at render
  { kind: 'lmstudio', label: 'LM Studio', hint: 'Models on this machine. LM Studio 0.4.1 or newer with the server on.', baseUrl: 'http://127.0.0.1:1234', keyOptional: true }, // i18n-ignore: tr() at render
  { kind: 'anthropic', label: 'Custom endpoint', hint: 'Any Anthropic-compatible API: a LiteLLM proxy, a gateway, the Anthropic API.', baseUrl: '', keyOptional: true }, // i18n-ignore: tr() at render
];

type Row = { type: 'acct'; a: Account } | { type: 'prov'; p: ProviderStatus };

/** ⇧A: the Claude accounts with their usage, the other providers (OpenRouter, Codex, local models), and adding one. */
export function AccountSwitch({
  waiting,
  loginExpired = 0,
  noModel = 0,
  onClose,
  onSwitched,
  onTerminal,
  onStartTerminal,
  server = false,
  providersOnly = false,
  privateSide = false,
}: {
  server?: boolean;
  /** The private window: the Taskdesk server's Claude accounts come first (shown, not picked); this computer's own after them. */
  privateSide?: boolean;
  /** Shared server: the Claude accounts have their own page (Team.tsx); this one shows only the other providers. */
  providersOnly?: boolean;
  waiting: number;
  /** Of the waiting tasks, those that stopped because the Claude login expired. */
  loginExpired?: number;
  /** Of the waiting tasks, those that stopped because no model was ever connected (a fresh install or server). */
  noModel?: number;
  onClose: () => void;
  onSwitched: (message: string) => void;
  onTerminal: (terminalId: string, label: string) => void;
  /** Instant: the terminal opens at once ("Starting…") and connects when the call has started it. */
  onStartTerminal?: (label: string, call: () => Promise<{ terminalId: string }>) => void;
}) {
  const tr = useT();
  const [accounts, setAccounts] = useState<Account[] | null>(null);
  const [fromServer, setFromServer] = useState<{ on: boolean; reachable: boolean; accounts: ServerAccount[] } | null>(null);
  const [stubs, setStubs] = useState<ProviderStub[] | null>(null);
  const [providers, setProviders] = useState<ProviderStatus[]>([]);
  const [loadedIds, setLoadedIds] = useState<Set<string>>(() => new Set());
  const [fastSubs, setFastSubs] = useState<string[] | undefined>(undefined);
  const [fastFallback, setFastFallback] = useState<Fallback | undefined>(undefined);
  const [providersLoading, setProvidersLoading] = useState(true);
  const loadSeq = useRef(0);
  const [use, setUse] = useState<Use>(null);
  const [models, setModels] = useState<Model[]>([]);
  const [error, setError] = useState<string | null>(null);
  const orderRef = useRef<OrderHandle>(null);
  const [chrome, setChrome] = useState(true);
  const [busy, setBusy] = useState<string | null>(null);
  const [active, setActive] = useState(0);
  const [choose, setChoose] = useState<ProviderStatus | null>(null);
  const [adding, setAdding] = useState(false);
  const [removing, setRemoving] = useState<string | null>(null);
  const [accountsLoading, setAccountsLoading] = useState(true);
  const loading = accountsLoading || providersLoading;
  // Shared server: each person types their own provider key here (no terminal, no env file).
  const [emailFor, setEmailFor] = useState<string | null>(null);
  const [keyFor, setKeyFor] = useState<ProviderStatus | null>(null);
  const [keyValue, setKeyValue] = useState('');
  // Mac only: the email of a Claude account to add (taskdesk signs it in, in a terminal). null = the form is closed.
  const [newEmail, setNewEmail] = useState<string | null>(null);

  // In vendor sections (Google, OpenAI, open source), the order the keys and the numbers follow too.
  // Vendors in the one order of vendors.ts: Claude first (its own block), then ready ones, then by name.
  const otherStubs = (stubs ?? providers).filter((p) => p.id !== 'claude');
  const providerById = new Map(providers.map((p) => [p.id, p]));
  const vendorSections = vendorOrder(
    byVendor(otherStubs).map(({ vendor, providers: vStubs }) => {
      const secLoading = vStubs.some((s) => !loadedIds.has(s.id));
      const list = vStubs.map((s) => providerById.get(s.id)).filter((p): p is ProviderStatus => !!p);
      return { id: vendor.id, label: vendor.label, ready: secLoading ? true : list.some((p) => p.ready), list, stubs: vStubs, loading: secLoading };
    }),
  );
  const others = vendorSections.flatMap((s) => (s.loading ? [] : s.list));
  const shownAccounts = providersOnly ? [] : (accounts ?? []);
  const claudeRows: Row[] = shownAccounts.map((a) => ({ type: 'acct' as const, a }));
  const provRows: Row[] = others.map((p) => ({ type: 'prov' as const, p }));
  // The cards in the order they show; 1–9 and ↑ ↓ follow it. Adding is the head's button (A) and the Claude head's (N).
  // Claude first (vendors.ts `vendorOrder`), then the other vendors.
  const rows: Row[] = [...claudeRows, ...provRows];
  const canAddAccount = !!accounts && !server && !providersOnly;

  const providersReq = useRef(0);
  const [checkingIds, setCheckingIds] = useState<string[]>([]);
  const loadProviders = useCallback(() => {
    const seq = ++loadSeq.current;
    setProvidersLoading(true);
    api.models().then((m) => seq === loadSeq.current && setModels(m)).catch(() => undefined);
    api
      .providersFast()
      .then(async (fast) => {
        if (seq !== loadSeq.current) return;
        setStubs(fast.providers);
        setUse(fast.use);
        setFastSubs(fast.subscriptions ?? []);
        setFastFallback(fast.fallback);
        const validIds = new Set(fast.providers.map((p) => p.id));
        setProviders((prev) => prev.filter((p) => validIds.has(p.id)));
        const claudeStub = fast.providers.find((p) => p.id === 'claude');
        const vendorGroups = byVendor(fast.providers.filter((p) => p.id !== 'claude'));
        const claudeTask = claudeStub
          ? api
              .providerStatus(claudeStub.id)
              .then((st) => {
                if (seq !== loadSeq.current) return;
                setProviders((prev) => [...prev.filter((x) => x.id !== st.id), st]);
                setLoadedIds((prev) => new Set(prev).add(st.id));
              })
              .catch(() => {})
          : Promise.resolve();
        const vendorTasks = vendorGroups.map(({ providers: groupStubs }) =>
          Promise.all(groupStubs.map((p) => api.providerStatus(p.id)))
            .then((statuses) => {
              if (seq !== loadSeq.current) return;
              const ids = new Set(statuses.map((s) => s.id));
              setProviders((prev) => [...prev.filter((x) => !ids.has(x.id)), ...statuses]);
              setLoadedIds((prev) => {
                const next = new Set(prev);
                for (const s of statuses) next.add(s.id);
                return next;
              });
              setCheckingIds((prev) => prev.filter((id) => !ids.has(id)));
            })
            .catch((e) => seq === loadSeq.current && setError((e as Error).message)),
        );
        await Promise.all([claudeTask, ...vendorTasks]);
        if (seq === loadSeq.current) setCheckingIds([]);
      })
      .catch(() =>
        api
          .providers()
          .then((r) => {
            if (seq !== loadSeq.current) return;
            setStubs(r.providers.map((p) => ({ id: p.id, kind: p.kind, name: p.name, ...(p.agent ? { agent: p.agent } : {}) })));
            setProviders(r.providers);
            setLoadedIds(new Set(r.providers.map((p) => p.id)));
            setCheckingIds([]);
            setFastSubs(r.subscriptions ?? []);
            setFastFallback(r.fallback);
            setUse(r.use);
          })
          .catch((e) => {
            if (seq !== loadSeq.current) return;
            setCheckingIds([]);
            setError((e as Error).message);
          }),
      )
      .finally(() => {
        if (seq === loadSeq.current) setProvidersLoading(false);
      });
  }, []);
  const load = useCallback(() => {
    setError(null);
    setAccountsLoading(true);
    loadProviders();
    if (privateSide) api.serverAccounts().then(setFromServer).catch(() => setFromServer(null));
    api
      .accounts()
      .finally(() => setAccountsLoading(false))
      .then((a) => {
        setAccounts(a);
        // Start on the usable account with the most 5-hour room (weekly room for an account without a 5-hour limit).
        const best = a
          .map((x, i) => ({ i, ok: !x.active && !x.expired, left: 100 - ((x.usage?.noFiveHour ? x.usage.sevenDay?.pct : x.usage?.fiveHour?.pct) ?? 50) }))
          .filter((x) => x.ok)
          .sort((p, q) => q.left - p.left)[0];
        setActive(best?.i ?? 0);
      })
      .catch((e) => setError((e as Error).message));
  }, [loadProviders]);
  useEffect(load, [load]);

  // The active Claude account is clickable while another provider is the default: it makes Claude the default again.
  // Switching to another Claude account keeps the default provider.
  const acctUsable = (a: Account) => !a.expired && (!a.active || !!use);

  // Instant: the dialog closes at once; the result (or the error) is flashed when the switch is done.
  const pickAccount = (a: Account) => {
    if (busy) return;
    if (a.expired && !server) return a.token ? undefined : signIn(a.email, false);
    if (!acctUsable(a)) return;
    if (a.active) setCachedUse(AUTO_PICK);
    // Z switches back: to the account that was active, or to the provider that was the default.
    const was = accounts?.find((x) => x.active && x.email !== a.email);
    const wasUse = use;
    if (a.active ? wasUse : was)
      record(a.active ? tr('New tasks back on Claude') : tr('Switched to {email}', { email: a.email }), () =>
        a.active && wasUse ? api.use(wasUse.provider, wasUse.model) : was ? api.switchAccount(was.email, chrome && !server) : undefined,
      );
    else recordCant(a.active ? tr('New tasks back on Claude') : tr('Switched to {email}', { email: a.email }), tr('The account before it is not known here; switch with ⇧A.'));
    const req = a.active ? api.use('auto', 'auto').then((r) => ({ message: tr('New tasks run on Claude again, Automatic ({email}).', { email: a.email }), resumed: r.resumed })) : api.switchAccount(a.email, chrome && !server);
    onSwitched(a.active ? tr('Switching new tasks back to Claude…') : tr('Switching to {email}…', { email: a.email }));
    onClose();
    req
      .then((r) => (void refreshModels(), onSwitched(r.resumed ? `${r.message} ${tr(r.resumed > 1 ? '{n} tasks go on.' : '{n} task goes on.', { n: r.resumed })}` : r.message)))
      .catch((e) => (void refreshModels(), onSwitched(tr('Could not switch: {error}', { error: (e as Error).message }))));
  };

  /** A terminal for a key or a sign-in: opens at once where the app can (onStartTerminal), else when the call answers. */
  const openTerminal = (label: string, call: () => Promise<{ terminalId: string }>) => {
    if (onStartTerminal) {
      onClose();
      return onStartTerminal(label, call);
    }
    call()
      .then((r) => {
        onClose();
        onTerminal(r.terminalId, label);
      })
      .catch((e) => setError((e as Error).message));
  };

  const googleLogin = useAntigravitySignIn((provider) => {
    setCheckingIds((ids) => (ids.includes(provider.id) ? ids : [...ids, provider.id]));
    load();
  });
  const terminal = (p: ProviderStatus, what: 'key' | 'login') => {
    if (what === 'login' && p.kind === 'antigravity') return void googleLogin.start(p);
    if (what === 'key' && server && isMultiplayer()) {
      setKeyFor(p);
      setKeyValue('');
      setError(null);
      return;
    }
    openTerminal(what === 'key' ? tr('{name}: enter the key {key}', { name: p.name, key: p.key ?? '' }) : tr('{name}: sign in', { name: p.name }), () => (what === 'key' ? api.providerKey(p.id) : api.providerLogin(p.id)));
  };

  // Add a Claude account or sign a saved one in again: taskdesk runs the browser sign-in in a terminal.
  const signIn = (email: string, isNew: boolean) => {
    openTerminal(isNew ? tr('Add {email}: sign in in the browser, then ⇧A again', { email: email.trim() }) : tr('{email}: sign in again', { email }), () => api.loginAccount(email.trim()));
  };

  // An account added with setup-token (the phone's Add account): ⌫ twice forgets it and its token. Instant: the row goes
  // at once; a failure brings it back with the error. Was it the active one, new tasks use the computer's own login again.
  const removeAccount = (a: Account) => {
    const key = `acct:${a.email}`;
    if (removing !== key) return setRemoving(key);
    removeAccountNow(a);
  };
  const removeAccountNow = (a: Account) => {
    setRemoving(null);
    setActive((i) => Math.max(0, i - 1));
    setAccounts((l) => l?.filter((x) => x.email !== a.email) ?? l);
    api
      .removeAccount(a.email)
      .then(() => onSwitched(tr('Removed {email}.', { email: a.email })))
      .catch((err) => setError((err as Error).message))
      .finally(load);
  };
  // Instant: the card goes at once; a failure brings it back with the error.
  const removeProviderNow = (p: ProviderStatus) => {
    setRemoving(null);
    setActive((i) => Math.max(0, i - 1));
    setProviders((l) => l.filter((x) => x.id !== p.id));
    api
      .removeProvider(p.id)
      .catch((err) => setError((err as Error).message))
      .finally(loadProviders);
  };

  const saveKey = () => {
    const p = keyFor;
    if (!p || !keyValue.trim() || busy) return;
    setBusy(`key:${p.id}`);
    api
      .setProviderKey(p.id, keyValue.trim())
      .then((st) => {
        setKeyFor(null);
        setKeyValue('');
        setError(st.ready ? null : `${st.name}: ${serverText(st.status)}`);
        loadProviders();
      })
      .catch((e) => setError((e as Error).message))
      .finally(() => setBusy(null));
  };

  const pickProvider = (p: ProviderStatus) => {
    if (busy) return;
    if (!p.ready) {
      // Not ready: the one step that fixes it.
      if (p.loginCommand && signsIn(p)) return terminal(p, 'login');
      if (p.key && /key/i.test(p.status)) return terminal(p, 'key');
      setError(`${p.name}: ${serverText(p.status)}`);
      return;
    }
    setChoose(p);
  };

  // Instant: the dialog closes and says so at once; a failure is flashed.
  const pickModel = (p: ProviderStatus, model: string) => {
    setChoose(null);
    setCachedUse({ provider: p.id, model });
    const message = tr('New tasks run on {model}.', { model: modelName(models, providers, { provider: p.id, model }) });
    onSwitched(message);
    onClose();
    api
      .use(p.id, model)
      .then((r) => (void refreshModels(), r.resumed && onSwitched(`${message} ${tr(r.resumed > 1 ? '{n} tasks go on.' : '{n} task goes on.', { n: r.resumed })}`)))
      .catch((e) => (void refreshModels(), onSwitched(tr('Could not switch: {error}', { error: (e as Error).message }))));
  };

  const pick = (r: Row | undefined) => {
    if (!r) return;
    if (r.type === 'acct') pickAccount(r.a);
    else pickProvider(r.p);
  };

  useEffect(() => {
    if (googleLogin.dialog || emailFor || choose || adding || keyFor || newEmail !== null) return;
    const onKey = (e: KeyboardEvent) => {
      if (keyAway() || rowMenuOpen()) return;
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      const cur = rows[active];
      const prov = cur?.type === 'prov' ? cur.p : null;
      const acct = cur?.type === 'acct' && !server ? cur.a : null;
      const tokenAcct = acct?.token ? acct : null;
      if (e.key !== 'Backspace') setRemoving(null);
      if (/^[1-9]$/.test(e.key)) pick(rows[Number(e.key) - 1]);
      else if (e.key === 'ArrowDown' || e.key === 'j') setActive((i) => Math.min(rows.length - 1, i + 1));
      else if (e.key === 'ArrowUp' || e.key === 'k') setActive((i) => Math.max(0, i - 1));
      else if (e.key === 'Enter') pick(cur);
      else if (e.key === 'c' && !server) setChrome((c) => !c);
      else if (e.key === 'o' && !providersOnly) orderRef.current?.toggle();
      else if (e.key === 'a') setAdding(true);
      else if (e.key === 'n' && canAddAccount) setNewEmail('');
      else if (e.key === 'y' && prov?.key) terminal(prov, 'key');
      else if (e.key === 's' && prov?.loginCommand) terminal(prov, 'login');
      else if (e.key === 's' && acct && !acct.token) signIn(acct.email, false);
      else if (e.key === 'Backspace' && tokenAcct) removeAccount(tokenAcct);
      else if (e.key === 'Backspace' && prov && amAdmin()) {
        if (removing !== prov.id) setRemoving(prov.id);
        else removeProviderNow(prov);
      } else if (e.key === 'r' && !busy) load();
      else if (e.key === 'Escape' && !busy) onClose();
      else return;
      e.preventDefault();
      e.stopImmediatePropagation();
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  });

  if (googleLogin.dialog) return googleLogin.dialog;
  if (adding)
    return (
      <ProviderWizard
        onClose={(result) => {
          setAdding(false);
          if (result?.provider) {
            const updated = result.provider;
            setProviders((l) => mergeProvider(l, updated));
            if (result.checking && !updated.ready) {
              setCheckingIds((ids) => (ids.includes(updated.id) ? ids : [...ids, updated.id]));
            }
          }
          loadProviders();
        }}
      />
    );

  let n = 0;
  const num = () => ++n;
  const admin = amAdmin();
  /** A card's status badge (T3 Code's provider cards: every card says whether it works). */
  const accountBadge = (a: Account) =>
    a.expired ? (
      <Badge tone="bad">{server ? tr('Token rejected') : tr('Login expired')}</Badge>
    ) : a.limitedUntil ? (
      <Badge tone="bad">
        {tr('Limited')} · {resetText(a.limitedUntil)}
      </Badge>
    ) : a.active ? (
      <Badge tone={use ? undefined : 'now'}>{use ? tr('Signed in') : tr('In use')}</Badge>
    ) : (
      <Badge tone="ok">{tr('Ready')}</Badge>
    );
  // The Claude accounts and the other providers as equals (vendors.ts): the providers come first while one of them is
  // ready and no Claude account is; `rows` follows the same order.
  const claudeBlock = () => (
    <>
      {(shownAccounts.length > 0 || newEmail !== null) && (
        <div className="acct-section pcards-vendor">
          <span>{privateSide && fromServer?.on ? tr('On this computer') : 'Claude'}</span>
          {canAddAccount && newEmail === null && (
            <Button variant="ghost" size="sm" icon={<I.plus />} kbd="N" onClick={() => setNewEmail('')} tip={tr('Sign in in the browser · N')}>
              {tr('Add a Claude account')}
            </Button>
          )}
        </div>
      )}
      {shownAccounts.map((a) => {
        const i = num() - 1;
        const items: Item[] = server
          ? []
          : a.token
            ? [{ label: tr('Remove'), keys: '⌫', danger: true, confirm: tr('Click again to remove'), run: () => removeAccountNow(a) }]
            : [{ label: tr('Sign in again'), keys: 'S', run: () => signIn(a.email, false) }];
        return (
          <ProviderCard
            key={a.email}
            num={i}
            on={i === active}
            current={a.active}
            disabled={!(acctUsable(a) || (a.expired && !server && !a.token)) || !!busy}
            onHover={() => setActive(i)}
            onPick={() => pickAccount(a)}
            logo={<Logo kind="claude" />}
            name={a.email}
            badges={
              <>
                {accountBadge(a)}
                {busy === a.email && <Badge>{tr('Switching…')}</Badge>}
              </>
            }
            aside={a.usage && a.source === 'cached' ? tr('checked {when}', { when: minutesAgo(a.usage.at) }) : undefined}
            sub={[a.org, a.plan, a.token ? tr('added in the app, for tasks only') : ''].filter(Boolean).join(' · ')}
            note={
              removing === `acct:${a.email}`
                ? `${tr('Press ⌫ again to remove this account and its token.')}${a.active ? ` ${tr("New tasks then use this computer's own login.")}` : ''}`
                : a.usage
                  ? undefined
                  : a.expired
                    ? server
                      ? tr('New token: claude setup-token, then /etc/taskdesk/env')
                      : a.token
                        ? tr('No token: remove it and add it again')
                        : tr('↵ sign in again in the browser')
                    : server
                      ? tr('Usage shows after its first session')
                      : tr('Usage not known yet')
            }
            noteBad={removing === `acct:${a.email}`}
            bars={removing !== `acct:${a.email}` && a.usage ? <UsageBars usage={a.usage} /> : undefined}
            keys={server ? [] : a.token ? [['⌫', tr('remove')]] : [['S', tr('sign in again')]]}
            items={items}
          />
        );
      })}
      {canAddAccount && newEmail !== null && (
        <form
          className="pcard pcard-form on"
          onSubmit={(e) => {
            e.preventDefault();
            // Read the field itself: computer use can set it without an input event (React state stays old).
            const field = (e.currentTarget as HTMLFormElement).querySelector('input');
            const value = (field?.value ?? newEmail).trim();
            if (/^[^\s@'"]+@[^\s@'"]+\.[^\s@'"]{2,}$/.test(value)) signIn(value, true);
          }}
        >
          <Logo kind="claude" />
          <Input
            bare
            autoFocus
            type="email"
            aria-label={tr('Email of the Claude account')}
            placeholder={tr('Email of the Claude account')}
            value={newEmail}
            onChange={(e) => setNewEmail(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Escape') {
                e.preventDefault();
                e.stopPropagation();
                setNewEmail(null);
              }
            }}
          />
          <Button variant="ghost" size="sm" kbd="esc" onClick={() => setNewEmail(null)}>
            {tr('Cancel')}
          </Button>
          <Button type="submit" variant="primary" size="sm" aria-label={tr('Sign in to the new Claude account')}>
            {tr('Sign in')}
          </Button>
        </form>
      )}
      {!providersOnly && accounts && accounts.length === 1 && others.length === 0 && (
        <p className="acct-note">
          {tr('Several Claude accounts')}
          <InfoTip>
            {server
              ? tr('To use several Claude accounts on this server, add one token per account as TASKDESK_ACCOUNT_<LABEL>_TOKEN in /etc/taskdesk/env (claude setup-token) and restart the service. At a usage limit new tasks then move to the next account.')
              : tr('To switch between several Claude accounts, add each one here (N); they then show here with their usage.')}
          </InfoTip>
        </p>
      )}
    </>
  );
  const providerBlock = () => (
    <>
      {vendorSections.map((sec) => (
        <Fragment key={sec.id}>
          <div className="acct-section pcards-vendor">{tr(sec.label)}</div>
          {sec.loading ? (
            <div role="status" aria-busy="true" aria-label={tr('Loading…')}>
              {sec.stubs.map((s, k) => (
                <div key={s.id} className="pcard pcard-skel" aria-hidden="true">
                  <span className="pcard-pick static">
                    <span className="acct-head">
                      <Skeleton shape="circle" className="pcard-skel-logo" />
                      <Skeleton className={k % 2 ? 'pcard-skel-name short' : 'pcard-skel-name'} />
                      <Skeleton className="pcard-skel-badge" />
                    </span>
                    <Skeleton className={k % 2 ? 'pcard-skel-sub wide' : 'pcard-skel-sub'} />
                    <Skeleton className="pcard-skel-bar" />
                  </span>
                </div>
              ))}
            </div>
          ) : (
            sec.list.map((p) => {
              const i = num() - 1;
              const isUse = use?.provider === p.id;
              const wins = p.ready ? providerWins(p.usage) : [];
              const limit = p.ready ? providerLimit(p) : null;
              const kindLabel = KIND_INFO.find((k) => k.kind === p.kind)?.label;
              const sub = p.name !== kindLabel && kindLabel ? tr(kindLabel) : '';
              const keyLabel = p.ready && !/sign|ChatGPT/i.test(p.status) ? tr('new key') : tr('enter key');
              const loginLabel = p.signIn ? tr('sign in with {how}', { how: p.signIn }) : tr('sign in');
              const items: Item[] = [
                ...(!p.emailReported ? [{ label: tr('Account email'), run: () => setEmailFor(p.id) }] : []),
                ...(p.ready ? [{ label: tr('Choose a model'), keys: '↵', run: () => pickProvider(p) }] : []),
                ...(p.loginCommand ? [{ label: p.signIn ? tr('Sign in with {with}', { with: p.signIn }) : tr('Sign in'), keys: 'S', run: () => terminal(p, 'login') }] : []),
                ...(p.key ? [{ label: p.ready && !/sign|ChatGPT/i.test(p.status) ? tr('Replace key') : tr('Enter key'), keys: 'Y', run: () => terminal(p, 'key') }] : []),
                ...(admin ? [{ label: tr('Remove'), keys: '⌫', danger: true, confirm: tr('Click again to remove'), run: () => removeProviderNow(p) }] : []),
              ];
              return (
                <ProviderCard
                  key={p.id}
                  className="td-enter"
                  num={i}
                  on={i === active}
                  current={isUse}
                  disabled={!!busy}
                  onHover={() => setActive(i)}
                  onPick={() => pickProvider(p)}
                  logo={<Logo kind={logoKey(p)} />}
                  name={p.name}
                  badges={
                    <>
                      {!p.ready && checkingIds.includes(p.id) ? <Badge>{tr('Checking…')}</Badge> : !p.ready ? <Badge tone="bad">{tr('Not ready')}</Badge> : limit ? <Badge tone="bad">{tr('Limited')}{limit.resetsAt ? ` · ${resetText(limit.resetsAt)}` : ''}</Badge> : <Badge tone="ok">{tr('Ready')}</Badge>}
                      {isUse && <Badge tone="now">{tr('New tasks')} · {modelName(models, providers, use!).split(' · ')[0]}</Badge>}
                      {busy === p.id && <Badge>{tr('Switching…')}</Badge>}
                    </>
                  }
                  sub={[p.email, sub].filter(Boolean).join(' · ')}
                  note={removing === p.id ? tr('Press ⌫ again to remove this provider (its key stays on Settings › Secrets).') : !p.ready && checkingIds.includes(p.id) ? <Shimmer>{tr('Sign-in complete. Checking your connection…')}</Shimmer> : !p.ready ? serverText(p.status) : undefined}
                  noteBad={!p.ready && !checkingIds.includes(p.id)}
                  bars={removing !== p.id && <WinBars wins={wins} />}
                  keys={[
                    ...(p.ready ? [['↵', tr('choose a model')] as KeyHint] : []),
                    ...(p.loginCommand ? [['S', loginLabel] as KeyHint] : []),
                    ...(p.key ? [['Y', keyLabel] as KeyHint] : []),
                    ...(admin ? [['⌫', tr('remove')] as KeyHint] : []),
                  ]}
                  items={items}
                >
                  {p.key && p.kind !== 'claude' && (
                    <div className="pcard-secret">
                      <SecretLink name={p.key} />
                    </div>
                  )}
                  {emailFor === p.id && <ProviderEmailForm provider={p} onClose={() => setEmailFor(null)} onSaved={loadProviders} />}
                </ProviderCard>
              );
            })
          )}
        </Fragment>
      ))}
    </>
  );
  return (
    <Surface onClose={() => !busy && onClose()} className="acct-dialog pcards-page">
      {/* The head like T3 Code's provider settings: title and what the page does on the left, Refresh and the one
          primary action, Add provider (A), on the right. It wraps under the text on a narrow window. */}
      <SetTitle
        title={providersOnly ? 'AI providers' : 'AI models and providers'} // i18n-ignore: SetTitle translates it
        sub={
          noModel && noModel === waiting
            ? waiting > 1
              ? tr('No AI model is connected yet, so {n} tasks wait. Connect one below (a Claude account, Codex, OpenRouter or a local model), then reply to go on.', { n: waiting })
              : tr('No AI model is connected yet, so 1 task waits. Connect one below (a Claude account, Codex, OpenRouter or a local model), then reply to go on.')
            : loginExpired && loginExpired === waiting
              ? waiting > 1
                ? tr('The Claude login expired, so {n} tasks wait. Sign in again (S on the account) or pick another account, then reply to go on.', { n: waiting })
                : tr('The Claude login expired, so 1 task waits. Sign in again (S on the account) or pick another account, then reply to go on.')
              : waiting
                ? waiting > 1
                  ? tr('{n} tasks wait for a usage limit. Pick an account or a model and they go on.', { n: waiting })
                  : tr('{n} task waits for a usage limit. Pick an account or a model and it goes on.', { n: waiting })
                : providersOnly
                  ? tr('Google Antigravity, OpenAI Codex, OpenRouter, local models or any Anthropic-compatible endpoint. Pick one and new tasks run on it.')
                  : tr('New tasks run on the account or provider you pick.')
        }
      >
        <span className="pcards-head-acts">
          <Button variant="ghost" size="sm" className="acct-refresh" busy={loading} icon={<I.refresh />} onClick={() => !busy && load()} tip={tr('Check the usage again · R')} aria-label={tr('Refresh')}>
            <span>{loading ? tr('Checking usage…') : tr('Refresh')}</span>
          </Button>
          <Button variant="primary" size="sm" icon={<I.plus />} kbd="A" onClick={() => setAdding(true)} tip={tr('Google Antigravity, OpenAI Codex, OpenRouter, Ollama, LM Studio, any endpoint · A')}>
            {tr('Add provider')}
          </Button>
        </span>
      </SetTitle>
      <div className="pcards-title">{tr('Providers')}</div>
      <div className={`pick-list pcards ${loading && accounts ? 'refreshing' : ''}`}>
        {!accounts && !error && !providersOnly && (
          <div role="status" aria-busy="true" aria-label={tr('Loading…')}>
            {[0, 1].map((k) => (
              <div key={k} className="pcard pcard-skel" aria-hidden="true">
                <span className="pcard-pick static">
                  <span className="acct-head">
                    <Skeleton shape="circle" className="pcard-skel-logo" />
                    <Skeleton className={k % 2 ? 'pcard-skel-name short' : 'pcard-skel-name'} />
                    <Skeleton className="pcard-skel-badge" />
                  </span>
                  <Skeleton className={k % 2 ? 'pcard-skel-sub wide' : 'pcard-skel-sub'} />
                  <Skeleton className="pcard-skel-bar" />
                </span>
              </div>
            ))}
          </div>
        )}
        {privateSide && fromServer?.on && !providersOnly && (
          <>
            <div className="acct-section pcards-vendor">{tr('From your Taskdesk server')}</div>
            {!fromServer.reachable ? (
              <p className="acct-note acct-server-note">{tr("The server is not reachable right now. Private sessions use this computer's accounts below until it is back.")}</p>
            ) : !fromServer.accounts.length ? (
              <p className="acct-note acct-server-note">{tr("The server has no Claude account for you. Private sessions use this computer's accounts below.")}</p>
            ) : (
              fromServer.accounts.map((a) => (
                <ProviderCard
                  key={a.id}
                  className="server-acct"
                  logo={<Logo kind="claude" />}
                  name={a.name}
                  badges={
                    <>
                      {a.state === 'problem' && <Badge tone="bad" tip={a.problem ?? undefined}>{tr('Not usable')}</Badge>}
                      {a.state === 'limited' && <Badge tone="bad">{tr('Limited')}{a.until ? ` · ${resetText(a.until)}` : ''}</Badge>}
                    </>
                  }
                  sub={a.plan}
                  note={a.usage ? undefined : tr('Usage shows after its first session')}
                  bars={a.usage ? <UsageBars usage={a.usage} /> : undefined}
                />
              ))
            )}
          </>
        )}
        {claudeBlock()}
        {providerBlock()}
        {accounts && !providersLoading && !rows.length && !vendorSections.length && newEmail === null && (
          <div className="pcard pcard-empty">
            <span className="acct-note">{tr(NO_PROVIDER)}</span>
            <Button variant="primary" size="sm" icon={<I.plus />} kbd="A" onClick={() => setAdding(true)}>
              {tr('Add provider')}
            </Button>
          </div>
        )}
      </div>
      {keyFor && (
        <div className="team-keyform acct-keyform">
          <Input
            className="plain"
            type="password"
            value={keyValue}
            autoFocus
            onChange={(e) => setKeyValue(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') (e.preventDefault(), saveKey());
              else if (e.key === 'Escape') (e.preventDefault(), e.stopPropagation(), setKeyFor(null));
            }}
            placeholder={tr('Your {name} key ({key})', { name: keyFor.name, key: keyFor.key ?? '' })}
            autoComplete="off"
            aria-label={tr('Your key for {name}', { name: keyFor.name })}
          />
          <Button variant="primary" size="sm" kbd="↵" busy={busy === `key:${keyFor.id}`} disabled={!keyValue.trim() || !!busy} onClick={saveKey}>
            {busy === `key:${keyFor.id}` ? tr('Checking…') : tr('Save')}
          </Button>
          <Button variant="ghost" size="sm" kbd="esc" onClick={() => setKeyFor(null)}>
            {tr('Cancel')}
          </Button>
        </div>
      )}
      {error && <Notice tone="danger">{error}</Notice>}
      {!providersOnly && accounts && accounts.length > 1 && server && <p className="acct-note">{tr('New tasks use the account in use; running tasks keep theirs. At a usage limit Taskdesk moves on to the next account by itself.')}</p>}
      {accounts && accounts.length > 1 && !server && (
        <div className="acct-opts">
          <span className="acct-opt">
            <Checkbox id="acct-chrome" checked={chrome} onCheckedChange={(v) => setChrome(v === true)} />
            <Label htmlFor="acct-chrome">{tr('Also switch Claude in Chrome (restarts Chrome)')}</Label> <Kbd>C</Kbd>
          </span>
        </div>
      )}
      {!providersOnly && !privateSide && (
        <SubscriptionOrder section ref={orderRef} providers={providers} claudeReady={!!accounts?.some((a) => !a.expired)} rev={providers} initialSubs={fastSubs} initialFallback={fastFallback} onSaved={onSwitched} onError={(e) => setError((e as Error).message)} />
      )}
      <div className="dialog-bar">
        <span className="composer-hint">
          <span className="hint-item"><Kbd>1</Kbd>–<Kbd>9</Kbd> {tr('pick')}</span>
          <span className="hint-item"><Kbd>↑</Kbd><Kbd>↓</Kbd><Kbd>↵</Kbd> {tr('choose')}</span>
          <span className="hint-item"><Kbd>A</Kbd> {tr('add a provider')}</span>
          {!server && (<><span className="hint-item"><Kbd>S</Kbd> {tr('sign in again')}</span><span className="hint-item"><Kbd>N</Kbd> {tr('new account')}</span></>)}
          <span className="hint-item"><Kbd>R</Kbd> {tr('refresh')}</span>
          {!providersOnly && !privateSide && <span className="hint-item"><Kbd>O</Kbd> {tr('next subscription')}</span>}
        </span>
        <span style={{ flex: 1 }} />
        <CloseButton onClose={() => !busy && onClose()} />
      </div>
        {choose && (
          <div className="acct-models">
            <ModelPicker
              className="pick"
              models={models}
              providers={providers}
              only={choose.id}
              current={use?.provider === choose.id ? use : { provider: choose.id, model: choose.models[0] ?? '' }}
              onClose={() => setChoose(null)}
              onPick={(m) => pickModel(choose, m.model)}
            />
          </div>
        )}
    </Surface>
  );
}

/** ⌘K → "Change the model of this task": another model or provider for one task. */
export function TaskModel({ task, onClose, onDone }: { task: Task; onClose: () => void; onDone: (message: string) => void }) {
  const tr = useT();
  const { models, providers } = useModels();
  return (
    <Surface className="acct-dialog" onClose={onClose}>
        <h2>{tr('Model of this task')}</h2>
        <p className="dialog-lede">{tr('Now: {model}.', { model: task.route && !task.provider ? (task.route.pick === 'pending' ? tr('Automatic') : tr('Automatic ({model})', { model: modelName(models, providers, { provider: 'claude', model: task.model }) })) : modelName(models, providers, { provider: task.provider ?? 'claude', model: task.model }) })} {task.incognito ? tr('An incognito task stays in its box: only agents that have one are listed.') : tr('Another provider starts a new session with a handover of the chat.')}</p>
        <div className="acct-models static">
          <ModelPicker
            className="pick"
            models={models}
            providers={providers}
            incognito={task.incognito}
            auto
            current={task.route && !task.provider ? AUTO_PICK : { provider: task.provider ?? 'claude', model: task.model }}
            onClose={onClose}
            onPick={(m) => {
              // Instant: closes and says so at once; a failure is flashed.
              onDone(tr('Model: {model}.', { model: modelName(models, providers, m) }));
              const was = task.route && !task.provider ? { provider: 'auto', model: 'auto' } : { provider: task.provider ?? 'claude', model: task.model };
              record(tr('Model {model} for “{title}”', { model: modelName(models, providers, m), title: task.title.slice(0, 40) }), () => api.setModel(task.id, was.provider, was.model));
              api.setModel(task.id, m.provider, m.model).catch((e) => onDone(tr('Could not change the model: {error}', { error: (e as Error).message })));
            }}
          />
        </div>
        <div className="dialog-bar">
          <span className="composer-hint">
            <span className="hint-item"><Kbd>↑</Kbd><Kbd>↓</Kbd> {tr('choose')}</span>
            <span className="hint-item"><Kbd>↵</Kbd> {tr('set')}</span>
          </span>
          <span style={{ flex: 1 }} />
          <CloseButton onClose={onClose} />
        </div>
    </Surface>
  );
}

// ⌘K: every command in one list.

export type PaletteCommand = { id: string; label: string; group: string; keys?: string; hint?: string };

const norm = (s: string) => s.toLowerCase().normalize('NFKD');
function score(cmd: PaletteCommand, q: string): number {
  if (!q) return 1;
  const label = norm(cmd.label);
  const words = norm(q).split(/\s+/).filter(Boolean);
  if (!words.every((w) => label.includes(w) || norm(cmd.group).includes(w) || norm(cmd.hint ?? '').includes(w))) return 0;
  return label.startsWith(words[0]) ? 3 : label.split(/\s+/).some((w) => w.startsWith(words[0])) ? 2 : 1;
}

export function CommandPalette({ commands, extra, onRun, onClose }: { commands: PaletteCommand[]; extra?: (q: string) => PaletteCommand[]; onRun: (id: string) => void; onClose: () => void }) {
  const tr = useT();
  const [q, setQ] = useState('');
  const [active, setActive] = useState(0);
  const listRef = useRef<HTMLDivElement>(null);
  const shown = useMemo(() => {
    const hits = commands.map((c, i) => ({ c, i, s: score(c, q.trim()) })).filter((x) => x.s > 0);
    // Typed: best match first. Empty: one block per group, in the order the groups first appear.
    const order = [...new Set(commands.map((c) => c.group))];
    if (q.trim()) hits.sort((a, b) => b.s - a.s || a.i - b.i);
    else hits.sort((a, b) => order.indexOf(a.c.group) - order.indexOf(b.c.group) || a.i - b.i);
    // Typed: the settings that fit come after the commands (Settings › … in the hint), never twice the same label.
    const more = q.trim() && extra ? extra(q.trim()).filter((m) => !hits.some((x) => norm(x.c.label) === norm(m.label))) : [];
    return [...hits.map((x) => x.c), ...more];
  }, [commands, extra, q]);
  useEffect(() => setActive(0), [q]);
  useEffect(() => {
    listRef.current?.querySelector('.pal-row.on')?.scrollIntoView({ block: 'nearest' });
  }, [active]);

  const run = (c: PaletteCommand | undefined) => {
    if (!c) return;
    onClose();
    onRun(c.id);
  };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (keyAway()) return;
      const down = e.key === 'ArrowDown' || (e.ctrlKey && e.key === 'n');
      const up = e.key === 'ArrowUp' || (e.ctrlKey && e.key === 'p');
      if (down) setActive((i) => Math.min(shown.length - 1, i + 1));
      else if (up) setActive((i) => Math.max(0, i - 1));
      else if (e.key === 'Enter') run(shown[active]);
      else if (e.key === 'Escape' || (modKey(e) && e.key.toLowerCase() === 'k')) onClose();
      else return;
      e.preventDefault();
      e.stopImmediatePropagation();
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  });

  let lastGroup = '';
  return (
    <Surface className="palette" onClose={onClose} aria-label={tr('Command palette')}>
        <Input bare autoFocus className="pal-input" value={q} onChange={(e) => setQ(e.target.value)} placeholder={tr('Search commands')} aria-label={tr('Search commands')} spellCheck={false} />
        <div className="pick-list pal-list" ref={listRef}>
          {shown.length === 0 && <Empty center>{tr('No command matches.')}</Empty>}
          {shown.map((c, i) => {
            // Typed: one head above the tasks found by a PR and the settings found (they follow the commands).
            const head = c.group !== lastGroup && (!q.trim() || c.id.startsWith('setting:') || c.id.startsWith('pr-task:')) ? c.group : null;
            lastGroup = c.group;
            return (
              <div key={c.id}>
                {head && <div className="pal-group">{head}</div>}
                <button type="button" className={`pal-row ${i === active ? 'on' : ''}`} onMouseMove={() => setActive(i)} onClick={() => run(c)}>
                  <span className="pal-label">{c.label}</span>
                  {c.hint && (i === active || c.id.startsWith('setting:')) && <span className="pal-hint">{keyText(c.hint)}</span>}
                  {c.keys && (
                    <span className="pal-keys">
                      {c.keys.split(', ').map((group, g) => (
                        <span key={g} className="pal-keygroup">
                          {g > 0 && <span className="pal-then">{tr('then')}</span>}
                          {group.split(' ').filter(Boolean).map((k, j) => (
                            <Kbd key={j}>{k}</Kbd>
                          ))}
                        </span>
                      ))}
                    </span>
                  )}
                </button>
              </div>
            );
          })}
        </div>
    </Surface>
  );
}

// H: hide the task until a time; then it comes back to Needs you.

export { parseWhen, whenText } from './when.ts';

function presets(nowMs: number): { label: string; at: number }[] {
  const now = new Date(nowMs);
  const evening = at(now, 18);
  const late = evening.getTime() - nowMs < 3600_000;
  return [
    { label: 'In 1 hour', at: nowMs + 3600_000 }, // i18n-ignore: tr() at render
    { label: 'In 3 hours', at: nowMs + 3 * 3600_000 }, // i18n-ignore: tr() at render
    late ? { label: 'Tomorrow evening', at: tomorrowAt(now, 18).getTime() } : { label: 'This evening', at: evening.getTime() }, // i18n-ignore: tr() at render
    { label: 'Tomorrow morning', at: tomorrowAt(now, 9).getTime() }, // i18n-ignore: tr() at render
    { label: 'Monday morning', at: at(nextWeekday(now, 1), 9).getTime() }, // i18n-ignore: tr() at render
    { label: 'In one week', at: nowMs + 7 * DAY }, // i18n-ignore: tr() at render
  ];
}

/** H everywhere: a task's reminder, and the Inbox's snooze (InboxPage.tsx) with its own `heading`, `lede` and clear row. */
export function RemindDialog({ title, current, onPick, onClear, onClose, heading, lede, clear }: {
  title: string;
  current: number | null;
  onPick: (at: number) => void;
  onClear: () => void;
  onClose: () => void;
  /** English keys, translated here; default: the task's reminder. */
  heading?: string;
  lede?: string;
  clear?: { label: string; hint: string };
}) {
  // Like Superhuman: the field has the focus from the start. Type "2 days", "fri 3pm", "next week"; the presets filter
  // as you type; ↑ ↓ choose, ↵ sets.
  const tr = useT();
  const [now] = useState(() => Date.now());
  const [custom, setCustom] = useState('');
  const [active, setActive] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const q = custom.trim().toLowerCase();
  // Autocomplete: "2d" → In 2 days; an unclear "2" or "fri 3" lists every reading, each with its time.
  const typed = useMemo(() => (q ? suggestWhen(q, now) : []), [q, now]);
  type Row = { key: string; label: string; hint: string; run: () => void };
  const rows = useMemo(() => {
    const out: Row[] = typed.map((t, i) => ({ key: `typed-${i}`, label: t.label, hint: whenAt(t.at, now), run: () => onPick(t.at) }));
    const words = q.split(' ').filter(Boolean);
    for (const p of presets(now))
      if (words.every((w) => `${p.label} ${tr(p.label)}`.toLowerCase().split(' ').some((l) => l.startsWith(w))) && !typed.some((t) => t.at === p.at))
        out.push({ key: p.label, label: tr(p.label), hint: whenAt(p.at, now), run: () => onPick(p.at) });
    const off = clear ?? { label: 'Remove the reminder', hint: 'back to its tab now' }; // i18n-ignore: tr() below
    if (current && (!q || `${off.label} ${tr(off.label)}`.toLowerCase().split(' ').some((l) => l.startsWith(q))))
      out.push({ key: 'remove', label: tr(off.label), hint: tr(off.hint), run: onClear });
    return out;
  }, [q, typed, now, current, tr]); // eslint-disable-line react-hooks/exhaustive-deps
  const sel = Math.min(active, Math.max(0, rows.length - 1));

  useEffect(() => setActive(0), [q]);
  useEffect(() => inputRef.current?.focus(), []);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (keyAway()) return;
      // ⌘ (Ctrl outside the Mac) keys belong to the app; Ctrl+N/P/J/K move the pick only on the Mac, where Ctrl is free.
      if (modKey(e) || e.altKey) return;
      if (e.key === 'Escape') {
        if (custom) setCustom('');
        else onClose();
      } else if (e.key === 'ArrowDown' || (e.ctrlKey && (e.key === 'n' || e.key === 'j')) || (e.key === 'Tab' && !e.shiftKey))
        setActive(rows.length ? (sel + 1) % rows.length : 0);
      else if (e.key === 'ArrowUp' || (e.ctrlKey && (e.key === 'p' || e.key === 'k')) || (e.key === 'Tab' && e.shiftKey))
        setActive(rows.length ? (sel - 1 + rows.length) % rows.length : 0);
      else if (e.key === 'Enter') rows[sel]?.run();
      else {
        // Any other key types into the field, also when the focus left it (a click on the list).
        if (document.activeElement !== inputRef.current && !e.ctrlKey) inputRef.current?.focus();
        return;
      }
      e.preventDefault();
      e.stopImmediatePropagation();
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  });

  return (
    <Surface className="remind-dialog" onClose={onClose}>
        <h2>{tr(heading ?? 'Remind me')}</h2>
        <p className="dialog-lede">
          {tr(lede ?? '“{title}” comes back to Needs you at this time.', { title })}{current ? ` ${tr('Now set for {when}.', { when: whenAt(current) })}` : ''}
        </p>
        <div className="remind-custom">
          <Input
            bare
            ref={inputRef}
            aria-label={tr('Type a time')}
            value={custom}
            onChange={(e) => setCustom(e.target.value)}
            placeholder={tr('Type a time: 2 days, 3h, tomorrow evening, fri 3pm, next week, 24.12.')}
            spellCheck={false}
            autoFocus
          />
          {q && rows.length === 0 && <span className="remind-preview bad">{tr('Not a time')}</span>}
        </div>
        <div className="pick-list remind-list">
          {rows.map((r, i) => (
            <button type="button" key={r.key} className={`pal-row ${i === sel ? 'on' : ''}`} onMouseMove={() => setActive(i)} onClick={r.run}>
              <span className="pal-label">{r.label}</span>
              <span className="pal-hint">{keyText(r.hint)}</span>
            </button>
          ))}
        </div>
        <div className="dialog-bar">
          <span className="composer-hint">
            <span className="hint-item"><Kbd>↑</Kbd><Kbd>↓</Kbd> {tr('choose')}</span>
            <span className="hint-item"><Kbd>↵</Kbd> {tr('set')}</span>
          </span>
          <span style={{ flex: 1 }} />
          <CloseButton onClose={onClose} />
        </div>
    </Surface>
  );
}

