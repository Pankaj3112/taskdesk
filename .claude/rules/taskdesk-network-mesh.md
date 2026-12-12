---
paths:
  - "scripts/server/mesh.sh"
  - "scripts/install-headscale.sh"
  - "deploy/taskdesk-headscale.service"
  - "deploy/taskdesk-mesh.service"
  - "server/identity.ts"
  - "server/mesh.ts"
  - "server/meshshare.ts"
  - "server/meshshare.test.ts"
  - "server/routes/mesh.ts"
  - "web/Network.tsx"
  - "ios/Taskdesk/DevicesView.swift"
  - "server/mobilemesh.test.ts"
  - "mesh/**"
  - "scripts/mesh-ios.sh"
  - "ios/Taskdesk/MeshNet.swift"
  - "ios/Taskdesk/Connection.swift"
  - "web/connection.cases.json"
  - "server/idempotency.ts"
  - "server/mesh.test.ts"
  - "mesh/meshclient/e2e_test.go"
  - "mesh/cmd/taskdesk-net/build-tags"
  - ".github/workflows/mesh.yml"
---

The Taskdesk network (docs/mesh.md is the spec): a server's own network instead of a Tailscale account. `scripts/server/mesh.sh` runs Headscale (`scripts/install-headscale.sh`, pinned; `deploy/taskdesk-headscale.service`, public 443/tcp + 3478/udp, its own relay, Let's Encrypt for `TASKDESK_MESH_HOST`, default `<ip>.sslip.io`; no certificate: `le_kind`/`le_problem` in `scripts/server/lib.sh` name the reason from Headscale's log without the handshake noise of mesh.sh's own check (`le_lines`): rate limit per name with another name and the retry date; a connection error ("Timeout during connect (likely firewall problem)", acme:error:connection/tls) or too many failed tries say "443/tcp is blocked from outside" with the setup page's steps for the provider (`fw_fix` → `setup-report.mjs fix` → `electron/setupclaim.cjs` PROVIDERS; a cloud firewall leaves only "No such authorization" in the log, so passing/none end with the same hint after the wait, #1198); another clear ACME error (caa…) is named; step 1 says "ufw allows 443/tcp", never "open", and a default name whose limit is used up moves to `<ip>.nip.io` by itself (`le_fallback`, kept in mesh.conf, never a chosen name, never once the node joined); `le_wait` waits for the certificate: 90 s, then on at once only while Let's Encrypt gives passing errors (`passing`: accountDoesNotExist, "No such authorization", badNonce, 5xx) or none, up to `TASKDESK_CERT_WAIT` (600 s), with a status line every 30 s and `current=Waiting for …` on the setup page (#1327), tests `scripts/mesh-cert.test.mjs`) and the server's own node (`deploy/taskdesk-mesh.service`: a second tailscaled, userspace, whose `serve` forwards port 80 to the web UI's unix socket, 5272 to the phone listener on 127.0.0.1, and 22 TCP to sshd on 127.0.0.1, with the person in `Tailscale-User-Login` on HTTP, so `identity.ts` is unchanged); `TASKDESK_TAILSCALE_BIN` points at the shim `scripts/server/taskdesk-tailscale` (whois on both networks, fail closed). `server/mesh.ts` + `routes/mesh.ts`: one Headscale user `<person>@taskdesk.invalid` per person (`personByLogin` maps it), join codes `taskdesk://join?control&target&key` (+`token` for the phone; person only, never an agent), the person's devices; web Settings › Taskdesk network (`web/Network.tsx`, `caps.mesh`, C/P, plus the ready-to-copy SSH command from `window.taskdeskApp.meshSsh()` in the desktop app); the phone apps' Settings › Devices and places has the same list, add and remove, plus the places read only (`ios/Taskdesk/DevicesView.swift`, `android/…/ui/DevicesScreen.kt`; the phone listener allows `/api/mesh`, tests `server/mobilemesh.test.ts`). The client is `mesh/` (Go, `tsnet`): a userspace node and a loopback proxy that needs the per-start secret (`X-Taskdesk-Net`), `cmd/taskdesk-net` for the desktop app (built with `cmd/taskdesk-net/build-tags` everywhere it is built: `build-desktop.mjs`, `install.sh`, `mesh.yml`; relay only, nothing listens beyond loopback, so Windows' firewall never asks, #1165; `TestListensOnLoopbackOnly`; also `--ssh-listen` loopback TCP forward to `:22` and `taskdesk-net nc` for SSH `ProxyCommand`), `mobile` for gomobile (the iPhone app: `scripts/mesh-ios.sh` builds `ios/TaskdeskNet.xcframework` with the pinned Go, `ios/Taskdesk/MeshNet.swift` runs the node and every request goes to its proxy; tsnet's log upload to Tailscale is off). Tests `server/mesh.test.ts`, `mesh/meshclient/e2e_test.go` (CI "Taskdesk network (Go)", `.github/workflows/mesh.yml`). The phone apps' requests follow one model (docs/mesh.md "Requests and the connection"): one shared node start and readiness state (`MeshNet.ensure`/`state`, Android `MeshNode`), the retry rule of `web/connection.cases.json` (iOS `ios/Taskdesk/Connection.swift`, Android `api/ConnectionRules.kt`: change them together), Idempotency-Keys on every send deduped by the phone listener (`server/idempotency.ts`, tests `server/idempotency.test.ts`), the proxy's `X-Taskdesk-Net-Error` on a 502 and its listener that comes back on the same address (`mesh/meshclient/proxy_test.go`). The phone's push stream (`/api/stream`, Server-Sent Events) goes through the same proxy: it must keep flushing at once and never time out a long response (docs/mesh.md rule 7).

See also (notes that name the same files; read them before you change shared rules): `http-server-routes`, `server-mode-install`, `multiplayer`.
