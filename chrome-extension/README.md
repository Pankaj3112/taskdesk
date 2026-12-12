# Taskdesk for Chrome

Lets agents on a Taskdesk server work in the person's own Chrome: in the tabs they open themselves, and in a tab of
the person's only when the agent shares that one tab for its task (see "Your own tabs"), in the background, with **several agents at once** and **per-tab claims** so two agents never drive or close the same tab.
Chrome stays in the background; new tabs open inactive; nothing steals focus.

```
agent (browser_mac) -> chrome-devtools-mcp -> Taskdesk server (/chromebridge, WSS) <- extension (chrome.debugger) -> tabs
```

## Install from the Chrome Web Store (recommended)

1. Open Taskdesk **Settings › Your computer (`⇧D`)** and click **Add to Chrome** in the **Your Chrome** row (or install
   "Taskdesk" from the Chrome Web Store).
2. Click **Connect** in the same row. Chrome opens the extension's confirm page: "Allow agents on <your Taskdesk> to see
   and control your Chrome tabs?". Click **Connect** there.
   - No tab opened (another browser, another computer)? Click the Taskdesk button in Chrome's toolbar and paste the
     connect code from the row's menu (**Copy connect code**).
3. Done: the toolbar button shows "Connected to <host>", how many tabs agents can see and which tasks use one.
   **Disconnect** there removes the server address and token from Chrome.

Connect codes are single use, valid 10 minutes and bound to your Taskdesk person. The extension trades the code at
`POST /chromebridge/pair` (only `chrome-extension://` origins) for your bridge token and keeps it in
`chrome.storage.local`. The paste code is `tdc1.` + base64url of `{"s": <wss server url>, "c": <code>}`.

The confirm page works only in a tab of its own, never in a frame (CSP `frame-ancestors 'none'` and a check in the
page), shows the server as host:port, keeps Connect off for a second after it becomes visible, and asks a second time
before it replaces a connection to another server. An older Windows or Linux desktop app (without the `chrome-extra`
cap) gets an "update the desktop app" error instead of a partial extension.

The extension needs no host permissions: `debugger`, `tabs`, `alarms` and `storage` only. It talks only to `wss://`
servers (`ws://` only on localhost). Store listing text, permission justifications and screenshots: [`store/`](store/).

## Developer install

For a local build or a fork, without the store:

1. Open Taskdesk **Settings › Your computer (`⇧D`)**, open the row's menu (**⋯**) and click **Developer install on your
   computer**.
   - Taskdesk writes the extension with a preconfigured `config.js` (your server and a per-person `0600` token) to
     `~/.taskdesk/chrome-extension/` on your computer, opens `chrome://extensions` and reveals the folder in Finder.
   - Switch on **Developer mode** (top right) and drag `chrome-extension` onto the page (or click **Load unpacked**).
   - Without a paired computer online (or on Windows/Linux), use **Download extension (.zip, developer install)**.
2. Every agent session gets `browser_mac` automatically over Taskdesk's existing HTTPS/WSS endpoint (`/chromebridge`,
   behind `tailscale serve`; no extra port or daemon). On a server on the Taskdesk network (no Tailscale) Chrome cannot
   resolve the server's name: the desktop app relays only `/chromebridge/v2` and `/chromebridge/v2/pair` on a loopback
   port of its own (`electron/chromerelay.cjs`, only for Origin `chrome-extension://…`), and the extension's server is
   `ws://127.0.0.1:<port>/chromebridge/v2`. There the token never goes on the wire: the server sends a challenge and the
   extension answers with an HMAC of it, the token and the relay's port (`bridgeProof` in `shared.js`). This needs
   extension 1.2.0 or later (older ones refuse the address); Tailscale keeps the token address, so older extensions
   keep working there. Connect Chrome from the desktop app on the computer with that Chrome; it works while the app
   runs.
3. Updates: **Update & reload extension** (or `scripts/install.sh`), with no clicks in Chrome.

A stored connection (from Connect) wins over `config.js`; after Disconnect the extension ignores `config.js` until you
connect again.

## Build the store package

`pnpm chrome-extension:build` writes `dist/chrome-extension-<version>.zip` with all files at the root and an empty
`config.js`. It fails when the manifest asks for host permissions or the code uses `eval`, `new Function` or remote
scripts. Nobody uploads it by hand: the release train sends it (docs/RELEASING.md, "The Chrome extension"). Raise
`version` in `extension/manifest.json` in the same pull request as any change to `extension/`; a beta then submits it
for review and the next stable makes it live.

After the first publish, set the store id (`CHROME_STORE_ID` in `server/chromebridge.ts`, or
`TASKDESK_CHROME_EXTENSION_ID` on a server): Taskdesk then shows **Add to Chrome** and Connect opens the confirm page
directly.

## Per-tab claims

- **Read-only discovery** (`Target.getTargets`, `Target.setDiscoverTargets`, `Target.getTargetInfo`) is open to every agent.
- **Exclusive claim** happens when an agent creates a tab (`Target.createTarget`), attaches (`Target.attachToTarget`),
  sends a tab command, or closes a tab (`Target.closeTarget`). If another live agent holds the tab, the call is refused
  with a clear error naming the claiming task.
- Claims release automatically on `Target.detachFromTarget`, client disconnect, tab close, debugger detach, or 5 minutes idle.

## Your own tabs (opt-in per tab)

An agent sees only the tabs it opened (and their popups); no debugger touches the person's other tabs. When a task
needs one of them, its agent asks through Taskdesk's API (agents may call it; only the task's owner's Chrome):

- `GET /api/chromebridge/tabs` lists the open tabs (`id`, `title`, `url`, `active`, `asleep`, `shared`, `claimedBy`), with no debugger. A tab Chrome put to
  sleep (`asleep`, Memory or Energy Saver) runs no page script; sharing it reloads it first.
- `POST /api/chromebridge/tabs/<id>/share` shares that one tab with the task's `browser_mac`, also with its clients that
  connect later. A tab another agent uses is refused.
- `DELETE /api/chromebridge/tabs/<id>/share` takes it back: the session detaches and the claim ends.

`?task=<id>` names another task of the same person (default: the asking agent's own). A tab is shared with one task
at a time: another task gets 409 when it shares it and 403 when it unshares it. A tab another task's agent opened
cannot be shared (409, also once its claim ran out); the person's own tabs can. A popup of a shared tab (a sign-in
or payment window) goes with the share: after the unshare the agent loses it too.

Enforced in both places, so an agent that opens its own connection gets no further: the extension and the server's
bridge let a client list, see events of, attach to, close or send commands to only its own tabs (and their popups)
and the tabs shared with its task; after an unshare its sessions end and attaching again is refused. The server sends
`shareTab` / `unshareTab` / `listTabs` as control requests (`{ctl}` ... `{ctlReply}`); a client can never send them.
A task's connection proves its task with the service's signature (`&sig=`, HMAC with a key agents cannot read), so
no agent can connect as another task. Needs extension 1.1.0 or newer.

## Standalone bridge (manual / testing)

`bridge.mjs` is kept for standalone testing outside Taskdesk: `pnpm add ws`, run `node bridge.mjs`, expose `5710` on the
tailnet, copy `extension/` with a `config.js`, then Chrome › Extensions › Developer mode › Load unpacked.
