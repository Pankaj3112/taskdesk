# The Taskdesk network

Taskdesk's own replacement for a Tailscale account. A Taskdesk server can run its own private network for its people's computers and phones: nobody needs a Tailscale account, the Tailscale app or a VPN profile. The desktop app and the phone apps carry the network inside them, and a device joins with a one-time code from Settings › Places › Taskdesk network.

It is an option next to Tailscale, not instead of it. A server can run both; a person's devices can be on either.

## How it works

```
 desktop app / phone app                         Taskdesk server
 ┌──────────────────────────┐                    ┌─────────────────────────────────────────────────────┐
 │ page / native calls      │                    │ taskdesk-headscale  (public 443/tcp, 3478/udp)      │
 │   → http://127.0.0.1:N   │   WireGuard        │   coordination + relay (DERP), Let's Encrypt cert   │
 │ taskdesk-net (mesh/, Go) │ ═════════════════► │ taskdesk-mesh  (tailscaled, userspace, tag:taskdesk)│
 │   userspace node + proxy │   direct or relay  │   serve :80   → /run/taskdesk/http.sock (web + API) │
 │   + loopback SSH forward │                    │   serve :5272 → 127.0.0.1:5272 (phone listener)     │
 └──────────────────────────┘                    │   serve :22   → 127.0.0.1:22 (sshd, key-only)       │
                                                 └─────────────────────────────────────────────────────┘
```

- **Coordination server:** [Headscale](https://github.com/juanfont/headscale) (BSD-3), one pinned version (`scripts/install-headscale.sh`, SHA-256 checked), run as `taskdesk-headscale.service`. Its own relay (DERP) and STUN; no outside relay map, so no traffic or metadata goes to Tailscale's servers. Public on 443/tcp of the public address (control and relay over HTTPS, the certificate from Let's Encrypt by TLS-ALPN-01; a `tailscale serve` on 443 of the tailnet address keeps working) and 3478/udp; the server's node takes direct connections on 41642/udp. The name is `TASKDESK_MESH_HOST`, by default `<public IPv4 with dashes>.sslip.io` (no domain needed). Let's Encrypt gives at most 5 certificates per name in 7 days, and every install on one IP asks for the same default name: when that limit is used up, `mesh.sh` takes `<public IPv4>.nip.io` by itself (kept in `/etc/taskdesk/mesh.conf`; a name you set is never replaced). When no certificate comes, `mesh.sh` names the reason from Headscale's log: the rate limit (with another name and the date Let's Encrypt gives), 443/tcp blocked from outside (a connection error, too many failed tries, or no clear reason after the wait: a cloud firewall in front of the server, which ufw cannot see, leaves no connection error in the log), with the setup page's steps to open it at the server's provider, or Let's Encrypt's own error (caa…).
- **The server's node:** a second `tailscaled` in userspace (`taskdesk-mesh.service`, socket `/run/taskdesk-mesh/tailscaled.sock`). It has no network interface, so the system's own Tailscale (if any) is untouched. `tailscale serve` there forwards port 80 to Taskdesk's unix socket and names the caller's person in `Tailscale-User-Login`, exactly as `tailscale serve` on a tailnet does: `identity.ts` needs no change.
- **People:** each person is one Headscale user `<person id>@taskdesk.invalid`. Only Taskdesk makes these users (through Headscale's CLI socket, root and group `headscale` only), so the name is the person: `personByLogin` (`people.ts`) maps it while `TASKDESK_MESH_CONTROL` is set. `.invalid` can never be a real email domain, so no Tailscale login can look like one.
- **Access rule:** every person's devices may reach only the server (`tag:taskdesk`), never each other's devices (`/etc/headscale/policy.hujson`).
- **Devices:** `mesh/` (Go module, `tailscale.com/tsnet`): a userspace node and a local proxy on `127.0.0.1`. No system VPN, no VPN entitlement on iOS, no root: it carries only the app's own traffic.

## Joining

Settings › Places › Taskdesk network (server only, `caps.mesh`) lists the person's devices and makes join codes: **C** a computer, **P** a phone (`POST /api/mesh/join`, the person's own click only, never an agent). The phone apps have the same on Settings › Places, with the places themselves (list, Add a computer as text to copy or send, Add a phone as a QR code, Remove; the phone listener allows `GET /api/mesh`, `POST /api/mesh/join` and `DELETE /api/mesh/devices/:id`, the phone being the person's own; for places also adding an SSH place, removing one and the default, which `routes/places.ts` lets only an admin do). A code is good for one device for 30 minutes:

```
taskdesk://join?control=https%3A%2F%2Fmesh.example.com&target=taskdesk.mesh.internal%3A80&key=hskey-auth-…
```

The phone's code also carries the person's phone-listener token (`&token=…`), so one scan does both. The very first device of a server without any other way in: `sudo scripts/server/mesh.sh --join <person id>` prints a code (and a QR code with `qrencode`). That one is a computer code (no `token`): the phone apps do not join with it and answer it with a hint to Add a phone on a computer that is in already (`Pairing.isComputerJoin`, Android and iPhone).

A device leaves with Remove on that page (`DELETE /api/mesh/devices/:id`, own devices only).

**A computer that joins is paired at once.** The channel to the person's computer (`server/macchannel.ts`, "Run on my computer") asks for the person's OK the first time a device connects. A computer that joined with a desktop code the person made needs no second OK: the code was it. `joinCode` keeps the id of each key it made (`<data>/mesh-keys.json`: key id, user, kind, time; never the key), and `joinedWithOwnCode` checks that the node's Headscale user is the person's and that it registered with one of their desktop keys; then the channel pairs it without a question. The codes root makes for a person (`scripts/server/mesh.sh --join`: the first code on a new server's setup page, taskdesk-claim's fresh ones, `sudo taskdesk-join`) count the same: mesh.sh notes each key id in `<data>/mesh-join-keys.json` (`note_join_key`, same format, never the key), so the first computer of a new server is paired by its join too. A phone code, another person's key or a key made outside Taskdesk never counts. When the computer was paired before on Tailscale under its host name, the two are linked (`sameAs`): the old pairing stays, so going back to Tailscale works without a new OK, and whichever of the two is online is the default computer. Any other computer still asks: the request shows in the sidebar, ⇧D and the phone apps' Your computer page (with a push), and a refused computer is listed there with Allow and Forget.

## The client contract (desktop and phone apps)

All apps use the same Go code (`mesh/meshclient`):

1. Keep one state folder per server (the node's keys; the join key is needed only the first time). A new join code (another person, or the same one again) always starts a new node in an empty folder: tsnet ignores a join key while its folder holds a node, and Headscale then had two nodes of one machine key, the new one never online (#1112). The running connection stays up while the new node joins (on a proxy port of its own) and ends only once the join worked: a used or expired code, or no network, leaves the person connected as before. The node it replaces then leaves the network where it can (`taskdesk-net --logout`, `meshclient.Logout`: Headscale expires it); the phone apps delete the old folder on a new pairing.
2. Start the node: the desktop app runs `taskdesk-net --control <control> --state <dir> --target <target> --hostname <device> --authkey-stdin` and writes the key as the first line of its stdin; the phone apps call `mobile.Start(control, key, stateDir, hostname, target)` (gomobile). Both answer `{"listen":"127.0.0.1:<port>","secret":"<hex>","ip":"100.x.y.z"}`.
3. Talk to `http://127.0.0.1:<port>`. Every request carries the secret: the header `X-Taskdesk-Net`, or for the desktop app's page a cookie the proxy sets once the app opens `/?taskdesk-net=<secret>`. Without it the proxy answers 403, with another `Host` 421: another program on the device or a web page in the browser cannot use the person's identity. `http://127.0.0.1` is a secure context, so passkeys, the microphone and notifications work in the desktop app without a certificate.
4. The proxy rewrites `Host`, an `Origin`/`Referer` of its own address and `Location` headers to the server's name, drops any `Tailscale-*` header and the secret, and streams (server-sent events, WebSockets).

What each app still needs (separate pieces of work):

- **Desktop app (done, `electron/mesh.cjs`):** the helper is built into the app on every platform (`scripts/build-desktop.mjs --require-net` for Windows and Linux, `install.sh` on a Mac with Go; signed with the app; on Windows with its own version info, so it shows as "Taskdesk network" by Taskdesk). It is built with the tags of `mesh/cmd/taskdesk-net/build-tags` and opens no socket beyond loopback: no UDP of its own (its traffic to the server always goes through the server's relay, which runs on the server itself), no port mapping, no peer API listener. So Windows' firewall never asks about it; it asked before, and again after every update, since the rule is per path and every version lives in its own `app-<version>` folder (#1165). A build without the tags refuses to start; `TestListensOnLoopbackOnly` (CI "Taskdesk network (Go)") joins a network and fails on any listener beyond loopback. A join code goes in on the start page (paste; File › Change Server… on every computer, also the welcome tour's first screen, Self-hosted › "I already have a Taskdesk server", or a link pasted anywhere in the tour), as a `taskdesk://join` link (asks once before it switches the server; on a Mac `TASKDESK_JOIN='taskdesk://join?…' ./scripts/install.sh` opens it after the install), or as `TASKDESK_JOIN` in the app's environment (scripted installs, the CI check). It is the link the server's setup ends with (docs/deploy.md), so no device asks for an SSH login, host name or Tailscale address. The app joins once with the key (never saved), keeps the node's state in `<user data>/mesh/<control host>/` (a join comes up in `<control host>.join/`, and only once it worked the old node logs out and the new folder takes the old one's place; a failed join leaves the old node as it was) and saves `{url, mesh: {control, target, port}}` in `server.json`: the proxy's port stays the same per server, so the page's own storage (drafts, this device's settings) survives a restart. On every start it runs the helper, loads `/?taskdesk-net=<secret>` and adds `X-Taskdesk-Net` to its own requests to the proxy (window, dictation, the computer channel of Windows and Linux, `computeragent.cjs`); the helper ends with the app. On a Mac the local service's computer channel (`server/macagent.ts`) goes through the app's proxy too: the app writes `mesh-live.json` (address and secret, 0600) next to `server.json` while it runs (`meshHeaders` in `server/private.ts`). The check: `scripts/mesh-desktop-check.sh` (CI "Desktop app (Linux)": a whole network on the runner, `mesh/internal/desktopcheck`, the packaged app joins, opens the server as the person who joined, refuses a used code, and joins again as a second person: the old node logs out and the server sees the new person).
- **iPhone app (done):** `scripts/mesh-ios.sh` builds `mesh/mobile` with gomobile into `ios/TaskdeskNet.xcframework` (Go of `mesh/go.mod`, downloaded and checked by SHA-256; gomobile and gobind are tool dependencies of `mesh/go.mod`; run before xcodegen in CI, Xcode Cloud and `mobile-install.sh`). The pairing screen and the `taskdesk://` handler take `taskdesk://join?control&target&key&token` (Settings › Places › Taskdesk network › Add a phone); the key stays in the Keychain only until the first start. `ios/Taskdesk/MeshNet.swift` runs the node (state in Application Support, not backed up): every API call, picture and the live view's WebSocket go to `http://127.0.0.1:<port>` with `X-Taskdesk-Net` (ATS exception for 127.0.0.1); it stops in the background and the next request starts it again (also a notification button's). Push goes through the relay as before. A change of the phone's network (`NWPathMonitor`: Wi-Fi to mobile data, another Wi-Fi, lost and back) is told to the running node (`mobile.NetworkChanged` with the interface that now carries the traffic, as the Tailscale app tells its own): it binds anew and finds its paths again while it keeps its proxy, port and secret, and the list and the open chat load at once (`MeshNet.changed`). A request that got no answer through it waits and goes out again by the rule of "Requests and the connection" (below), which also says when the node starts again (`MeshNet.restart`). `scripts/mesh-netswitch.sh` measures it in network namespaces (CI "Taskdesk network (Go)"): back about 2 s after a 2 s gap when told, 4 to 6 s untold, 5 s plus the gap for a stop and start.
- **Android app (done):** the `.aar` (`scripts/mesh-android.sh`), the pairing screen takes the join code, `Api` goes to the proxy with the header, the node runs while the app is in front (docs/android.md, "The Taskdesk network"). A change of the default network (`registerDefaultNetworkCallback`) is told to the running node with its interface and gateway (the Go node sees nothing of Android's network by itself and would look again only after 10 minutes); requests wait and go out again by the same rule as the iPhone's ("Requests and the connection", below; `MeshNode.networkChanged`, `MeshNode.restart`, `Api.sendRaw`).

## Requests and the connection (phone apps)

One model for every request of the iPhone and Android apps, on the Taskdesk network and on Tailscale. Before it, the
apps failed fast and differently in each place: a send while the node started again after a return to the app or a
network change showed "Cannot reach the server over the Taskdesk network", a new task whose answer was lost showed
"Not started" and, sent again with a new id, started twice (#984), one failed list load made the app view only, and
each waiting request ran a failed node start again, each up to a minute.

1. **One readiness state.** The node is stopped, starting, ready or recovering (requests got no answer a moment ago,
   or the phone's network just changed; `MeshNet.state`, `MeshNode.state()`). There is one start at a time, shared by
   every request that waits for it (`MeshNet.ensure`, `MeshNode.ensure`): a start that failed fails its waiters once
   and the next request starts it again. A request waits for the start at most the time it has left.
2. **Every request waits, then tries again by one rule.** `web/connection.cases.json` is the rule (iPhone
   `ConnectionRules` in `ios/Taskdesk/Connection.swift`, Android `api/ConnectionRules.kt`; both run every case). A
   request has a budget (a read 20 s, a send 30 s, longer when its own timeout is longer). A failure is one of:
   `refused` (nothing took the connection, e.g. the node's proxy is gone), `unreachable` (the proxy found no path to
   the server: its 502 says `X-Taskdesk-Net-Error: unreachable`), `noNetwork`, `start` (the node did not start) or
   `noAnswer` (it went out, no answer came: a timeout, a lost connection, a 502 `broken`). Each tells the wait (0,
   0.5, 1, 2, then 3 s; 1.5 s while the network settles; 1 s while the node starts) and whether the node starts again
   (`now` after `refused`, `ifDue` after no answer: at most every 15 s and not while the network settles, unless the
   node is stuck for 20 s). Only `noAnswer` can mean the server already has the request: a read goes out again, a
   send only with an Idempotency-Key the server honours. Everything else never left the phone and goes out again.
3. **Idempotent sends.** Every send carries `Idempotency-Key`. A new task's key is `new-task:<id>` (the app picks the
   id), a voice recording's `voice:<recording id>`, a reply keeps its key while it has no answer (10 min, so the
   person's "send again" of the same text is the same request), every other send gets a new key. The phone listener
   (`server/idempotency.ts`, in `server/mobile.ts`) keeps the answer of each keyed send per person, method, path and
   key for 15 minutes and answers a repeat with it (`Idempotent-Replay: true`), also when the phone left before the
   answer came; a repeat that comes while the first still runs waits for it, and of several waiting repeats of a first
   that kept nothing only one runs. Only answers that would be the same again are kept (2xx, and 4xx but 408, 409 and
   429; never 5xx or a send whose handler threw), at most 2000 of them and 32 MB. The body's hash is kept too: the
   same key with another body gets 422. After the 15 minutes a repeat runs again: a new task is still the same task
   (its id), a voice recording from the outbox is saved a second time (an unused copy). Its answers say `X-Taskdesk-Idempotent: 1`, so an
   app knows it may send a lost send again (an older server: only sends with the app's own key, whose route dedups by
   id anyway: `POST /api/tasks` with the same id and prompt answers the same task).
4. **Calm errors, only after the budget.** "Taskdesk is not reachable right now. Check your phone's connection." (or
   "Is Tailscale on?"), with the detail in the error log. A list load that waited its whole budget makes the app view
   only; coming back to the app clears that (sends wait for the connection instead of being refused on old state). A
   new task whose send failed asks the server whether its id exists (`GET /api/tasks/<id>`) before it says "Not
   started"; the text keeps its id, so Open New task sends the same task again, never a second one.
5. **Coming back and network changes, one path.** Back in front: a node that kept running is told to look at the
   phone's network again (as after a network change), else the shared start begins; the first request joins it. A
   network change is told to the running node (below), which keeps its port and secret. The background stop waits
   for sends on their way (`began`/`ended`; the iPhone also asks the system for time to finish them) and a start that
   ends in the background stops again. The iPhone's Tailscale pairings still renew their connections on return
   (`API.resetConnections`, the session swap of #1003); the Taskdesk network needs no reset (its connections go to
   127.0.0.1), so in-flight requests are no longer cancelled on every return.
6. **The proxy itself** (`mesh/meshclient`): a dial to the server gives up after 8 s (`DialTimeout`), a 502 names
   whether anything went out (`X-Taskdesk-Net-Error`), and when the system takes the listener away (iOS reclaims an
   app's sockets in the background) it listens again on the same address, so the app's port and secret stay.
7. **The push stream** (`GET /api/stream`, `server/mobilestream.ts`; the iPhone's `LiveStream.swift`): a long
   response of Server-Sent Events through the same path. Nothing on it buffers: the node's proxy flushes at once
   (`FlushInterval: -1`) and has no response timeout (`ResponseHeaderTimeout: 0`, no `WriteTimeout`); the server's
   node (`tailscale serve --http`) is Go's reverse proxy, which flushes `text/event-stream` at once. A heartbeat
   comment every 20 s keeps NAT and proxies from closing it as idle and lets the app see a dead path (2.5 heartbeats
   without a byte, at least 45 s: it connects again). It is not a request of rule 2: it has no budget and backs off by itself
   (1, 2, 5, 10 s); while it is down the polls run as before. The server's side cannot see a phone that vanished: it
   writes to its own node on 127.0.0.1, so the heartbeats succeed until that node gives up the connection. At most 6
   streams per person bound these, and a phone's new stream ends its oldest one (`event: replaced`).

What only a real phone shows: Wi-Fi to mobile data and back while a task starts, a return after minutes in the
background, a send right before leaving the app, airplane mode for 10 s then a send.

## Server setup

```bash
sudo ./scripts/server/mesh.sh                       # public name <ip>.sslip.io
sudo TASKDESK_MESH_HOST=mesh.example.com ./scripts/server/mesh.sh
sudo ./scripts/server/mesh.sh --join alice          # first device of a person
```

It also writes `TASKDESK_MESH_CONTROL`, `TASKDESK_MESH_NAME`, the mesh name in `TASKDESK_PUBLIC_HOSTS`, and `TASKDESK_TAILSCALE_BIN=/usr/local/bin/taskdesk-tailscale` (a shim: `whois` asks both networks and refuses an address both know, since both pick from 100.64.0.0/10; `ip`/`status` prefer the system Tailscale) into `/etc/taskdesk/env`, adds the service to group `headscale` (a drop-in) and opens the ports in ufw.

## Security

- The server is no longer tailnet-only: Headscale listens publicly. It serves only the control protocol (Noise, inside TLS), the relay (WireGuard packets it cannot read) and STUN; its admin API is only on its unix socket. The web UI and the API stay behind the mesh node (`serve`), never public.
- A join key is one device, 30 minutes, made only by the person's own click or by root. The key is never logged or put into a task event.
- Devices see only the server. Another person's device cannot reach yours.
- On the device, the proxy listens on loopback only and requires the per-start secret on every request.
- What changes against Tailscale: you trust this server's Headscale instead of Tailscale's coordination server. Whoever is root on the server can add nodes; they can already read everything Taskdesk has.

Tests: `server/mesh.test.ts` (join codes, devices, logins), `mesh/meshclient/e2e_test.go` (a real Headscale, a server node, a client: identity, the secret, Host, forged headers, the access rule; CI job "Taskdesk network (Go)").
