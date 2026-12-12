---
paths:
  - "server/heavy.ts"
  - "server/heavy.test.ts"
---

`server/heavy.ts` (server mode on Linux): heavy-job slots. At most `TASKDESK_HEAVY_SLOTS` heavy commands (type checks, linters, test runners, production builds, Playwright; default a quarter of the cores, `0`/`off` turns it off) run at once on the server, across all tasks and people. A `PreToolUse` hook of every session that runs on the server (not on the person's Mac, SSH places or incognito; `sessionHooks` in `runner.ts`) puts `kit/bin/heavy-slot` (sourced; flocks in `/run/lock/taskdesk-heavy`, made by `install-server.sh` through tmpfiles.d: a sticky folder whose slot files root makes, opened only for reading; markers only as new files, so nobody can plant a symlink another person's shell writes through) around such a Bash command and lifts Bash's foreground limit to 10 min; the command waits for a slot (2 min in the foreground, 30 in the background, then exit 75 with a note) and the agent sees who holds the slots. `td_heavy_release` unlocks the slot before closing the descriptor. A background process that inherited the descriptor can then keep running without holding the slot (#1770). The script's `wait.<pid>` markers become `Task.heavyWait`, shown instead of the Now line (`nowLine` in `web/api.ts`): "Waiting for a heavy-job slot (2 of 2 in use)". Tests `server/heavy.test.ts` (also real flocks).
