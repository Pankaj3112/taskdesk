# Bug reports to the Taskdesk team

People report bugs and ideas to the Taskdesk team from every client, in a few seconds, and Taskdesk offers it by itself
when it hits an error. Same feature on the web, the desktop app (Mac, Windows, Linux), the iPhone and Android.

**GitHub is the preferred way.** Taskdesk is open source and built by agents, so a report works best as an issue in
`taskdeskdev/taskdesk` (`TASKDESK_REPORT_REPO`) and, when the cause is in reach, a pull request with the fix: the
project then improves itself. "Take it to GitHub" (the report sheet's main button) and "Report it" (the first
option of an offer card, `bug-github`) start a new task of the person (`startGithubReport` in `routes/tasks.ts`,
prompt `githubReportPrompt` in `prompts.ts`) with the masked report (no screenshot) and the person's words. Its agent
signs the person in to GitHub when needed (a command card), follows CONTRIBUTING.md ("Report with your agent"):
searches for the same issue, shows the issue text on a card before it posts, opens it with the template, and when it
can, makes the fix in a fork or a worktree with a test and opens a pull request (`Fixes #…`); it never merges.
The setup checklist's GitHub step says so too. Sending privately to the team (below) stays for what should not be public.

**Nothing leaves without the person's click (on the sheet, an offer card or an agent's draft card), with one exception: care.** Everything on this page waits for the
person. The nightly care run ([care.md](care.md)) reports failures whose cause is in Taskdesk itself on its own, as an
issue in the same repo (a duplicate gets a comment instead), with the same masked report and no screenshot, or through
the private endpoint without a GitHub login. That is on by default and switched in Settings › Care ("Report problems in
Taskdesk": Issue, Issue and fix, Off); only the person changes it. The manual flows below do not change.

## What a person sees

- **Report a bug** everywhere: ⌘K "Report a bug" and the key ⇧Q on the web and the desktop app (also its Help menu, "Report a Bug…"),
  the `?` help, a task's menu (the report is then about that task), and the error screen of a crashed window. On the
  phones: Settings › Report a bug, and a task's menu (…) › Report a bug.
- The report sheet: Bug or Idea, a text field ("What happened?"), an optional email for a reply, and switches for what
  goes along, all on at first: Screenshot (taken when the sheet opened, the sheet itself not in it), Versions and system,
  Errors and logs, This task's steps (only when opened from a task). "See what is sent" shows the exact JSON
  (`POST /api/bug-reports/preview`). Send. A toast says "Sent to the Taskdesk team" or "Kept: Taskdesk sends it when
  the team's server answers".
- **Offers** (a card in the task): when a turn ends in an error (not limits, sign-ins, an offline computer), or the
  orchestrator sees Taskdesk itself misbehave (its JSON field `bug`), the task gets the card "Report this error to the
  Taskdesk team?" with Report it / See it first / Not now, and Send privately (only while sending is on) and Never ask in its ⋯ menu
  (`more: true`; their keys 2 and 5 still work). It is an `ask` card with
  `proposal: {kind: 'bug', report: <id>}`, so every client already shows it. Text typed in the reply box goes into the
  report as the person's note (option + note). "See it first" (`bug-look`) leaves the card open and answers
  `{open: 'report', report, task}`: the client opens its report sheet for that offered report (prefilled from
  `GET /api/bug-reports/<id>`), and Send there passes `offer: <id>`, which also answers the card.
  At most one offer per error and day; none while another card is open; "Never ask" (or ⌘K / Settings, the phones'
  Behavior page) turns offers off (`bugOffers`, `POST /api/settings/bug-offers {on}`).
- **The agent's draft** (bugs and ideas, issue #963): when the person tells an agent about a bug in Taskdesk or a
  feature they want, the agent writes the issue with them and calls `POST /api/bug-reports/offer` with
  `{task: 'self', kind: 'bug'|'idea', title, text}` (`offerDraft` in `bugreport.ts`). The card shows the exact title and
  text, masked as it will be posted, with Send and Not now. It is a plain question card (`report: <id>`, no
  `proposal`), so the web, the desktop app and both phone apps show the whole text with no change of their own, and it
  replaces the agent's earlier open card. **The person's click on Send is the approval**: the reply route
  (`answerDraft` in `routes/tasks.ts`) starts the task that posts exactly that text (`githubReportPrompt` with
  `approved`: no second card; a duplicate gets it as a comment), and the agent gets a note. Only the task's owner
  presses Send; an agent's own `report-send` is refused (403), and `POST /api/bug-reports/github` stays the person's
  own. A message typed instead closes the card like any card: the agent changes the text and puts it up again.
  "Never ask" (offers on errors) does not stop these: the person asked for them.
- Settings › Care › Bug reports (web, desktop app and phones): the page keeps Report a bug and GitHub; one row
  "Show all reported bugs" opens the person's sent reports with their state on their own view.

## API (server/routes/reports.ts; the phone listener allows all but `offer`)

| Call | Body / answer |
| --- | --- |
| `GET /api/bug-reports` | `{sending, offers, repo, github (the person's GitHub login or null), reports: [{id, at, kind, source, status ('github' when taken there), text, summary, task, githubTask}]}` |
| `POST /api/bug-reports/preview` | input below → `{report, sending}` (screenshot as `[image, N KB]`) |
| `POST /api/bug-reports` | input below + `contact?`, `offer?` → `{id, status, error}`; the person only, 10 an hour |
| `POST /api/bug-reports/github` | input below + `offer?` → `{ok, task}`: the new task that takes it to GitHub; the person only |
| `GET /api/bug-reports/<id>` | an offered report of the person: `{id, status, task, report}` |
| `POST /api/bug-reports/offer` | `{task ('self' for an agent), summary}`: puts the offer card up; with `{kind, title, text}` the agent's draft card with Send |
| `POST /api/settings/bug-offers` | `{on: boolean}` |
| `POST /api/tasks/<id>/reply` | a draft card: `{askId, text: 'report-send'|'report-no'}` (the owner only; Send answers `{ok, newTaskId}`). An offer card: `{askId, text: 'bug-github'|'bug-send'|'bug-look'|'bug-no'|'bug-never', note?, client?}`; `bug-github` answers `{ok, newTaskId}` |

Input: `{kind: 'bug'|'idea', text, task?, include?: {system, errors, steps, screenshot}, client?: {platform, version,
device, screen, userAgent}, clientErrors?: string[], screenshot?: <data:image/png|jpeg;base64,…> or the path an
`/api/upload` answered}`. `client.platform` is one of `web`, `mac`, `windows`, `linux`, `ios`, `android`. The phones keep
their own last errors (at most 10, each one line plus a short stack) and send them as `clientErrors`; the web's go to
`/api/client-error` already and the server adds them. The iPhone app also sends `clientPerf?: string[]` with "Errors and
logs": MetricKit's last day (scroll hitches, hang times, launch and resume) and its last hangs with the main thread's
stack as `Binary +0xoffset` frames (ios/Taskdesk/Perf.swift); they go after its errors in `errors.client`, each marked
`perf:`, at most 6. A screenshot is at most 1.5 MB (JPEG, longest side ≤ 2000 px).

## What leaves, and masking

Schema `taskdesk.bug-report/1` (server/bugreport.ts, `Report`): report id, a random install id (no machine or person in
it), kind, source (`manual`, `error`, `orchestrator`, `crash`), the person's text, the summary of the error, the
optional contact address, versions (Taskdesk version and commit, mode, Claude Code, Node, OS, memory, the client),
the task's engine, model, place kind, state, the last error and its technical steps (tool names, failed steps with
their message, errors, statuses, the orchestrator's reasons; never what the person or the agent wrote), the client's
and the service's last error lines about the task (with stacks), and the screenshot. Every text is masked before it is
stored or sent: keys and tokens, `key=value` secrets, email addresses, phone numbers, IP addresses, home folders, the
people's names, logins and Linux users, this machine's host name and tailnet names.

## Where it goes

`TASKDESK_REPORT_URL` (default `https://reports.taskdesk.dev/api/taskdesk-reports`, the Taskdesk team's receiver; `off`: reports
stay here and no offers are made; a fork sets its own). POST JSON, 15 s, no redirects. 200/201 with `{ok: true}` is
sent; 400 is refused for good; anything else is kept and tried again every hour for 7 days. Kept in
`<data>/bug-reports/<id>.json` (0600) for 90 days. The receiver keeps the reports, mails the team a digest and shows them
in a read view behind the team's sign-in.
