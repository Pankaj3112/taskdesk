---
paths:
  - "server/mobile.ts"
  - "server/mobilestream.ts"
  - "server/mobilestream.test.ts"
  - "ios/Taskdesk/LiveStream.swift"
  - "ios/TaskdeskTests/LiveStreamTests.swift"
  - "ios/**"
  - "ios/project.yml"
  - "ios/Taskdesk/KeychainNames.swift"
  - "web/PairPhone.tsx"
  - "server/routes/mobile.ts"
  - "server/push.ts"
  - "scripts/push-key.sh"
  - "push-relay/**"
  - "server/pushrelay.ts"
  - "ios/Taskdesk/PushSeal.swift"
  - "ios/TaskdeskNotify/**"
  - "push-relay/relay.test.mjs"
  - "server/pushrelay.test.ts"
  - "server/pushseal.cases.json"
  - "server/pushseal.fcm.cases.json"
---

`server/mobile.ts`: the iPhone app's listener (Tailscale address only, bearer token, an allowlist of API calls). `ios/`: the SwiftUI app (XcodeGen `project.yml`); `pnpm mobile:install` builds, installs and pairs it (with the person's own Apple ID, push optional: `TASKDESK_PUSH`, docs/iphone.md is the guide; a build without the push entitlement says so in Settings › Notifications, `Push.buildHasNoPush`). The app's own Keychain items are named in `ios/Taskdesk/KeychainNames.swift` (`dev.taskdesk.*`; older names are renamed once at start, `migrate`). Pairing from the web UI (no Mac, no SSH): `⇧I` (`web/PairPhone.tsx`) shows a QR code of the person's own link from `GET /api/mobile/pair` (`routes/mobile.ts`, `pairLink`; web UI identity only, not on the iPhone listener). `server/push.ts`: push notifications to the app (APNs) when a task lands in Needs you (the phone's own Notifications switch registers with `muted: true` and then gets nothing; below it one switch per kind, sent as `off`: questions, approvals, done, errors and limits, back from Later, to-do reminders, logins and handovers; `NOTIFY_KINDS`, `kindOf`, `wants`, iOS `Push.kinds`); `scripts/push-key.sh` sets the key on a server. Without the app's key here, the public app (TestFlight) is reached through the push relay (`push-relay/`, a Cloudflare Worker of the Taskdesk team at push-relay.taskdesk.dev/api/taskdesk-push, its README is the spec; `server/pushrelay.ts`, `registerPhone`/`sendViaRelay` in `push.ts`): end-to-end sealed with an AES key the phone gives only its server (`ios/Taskdesk/PushSeal.swift`, opened on the phone by the notification service extension `ios/TaskdeskNotify`, Keychain group from the XcodeGen variable `TASKDESK_PUSH_GROUP` in `ios/project.yml`); the relay and Apple see only "A task needs you", a blob, the badge and an opaque collapse id; the Play Android app the same without the Firebase key of its project (the phone sends `project` and `key`; the sealed FCM data map goes as a data message with only `e`, opened by `android/…/push/PushSeal.kt`; the relay's `FCM_KEY` secret, its GET says `fcm`: the project it serves); `TASKDESK_PUSH_RELAY=off` turns it off; the website's privacy.html `#push-relay` (repository taskdeskdev/website) says what it keeps (change them together). Tests `push-relay/relay.test.mjs`, `server/pushrelay.test.ts` (writes `server/pushseal.cases.json`, opened by iOS `PushSealTests`, and `server/pushseal.fcm.cases.json`, opened by Android `PushSealTest`).

Push stream (TAS-267): `GET /api/stream` on the phone listener (`server/mobilestream.ts`, routed in `mobileHandler` before the idempotency wrapper, the same bearer token and `mobileCtxFor` as every phone call). Server-Sent Events with no task data: `hello` (`{v, hb}`, once), `tasks` (`{v}`: the list changed, only for tasks the list shows, `isHiddenTask`, and the person may read), `task` (`{id}`: that task's events changed, `can(ctx, task, 'read')`, so another person's WhatsApp chat never), a `: hb` comment every 20 s (`TASKDESK_STREAM_HEARTBEAT_MS`), `retry: 2000`. One `onChange` listener for all streams; changes are batched per stream (first after 100 ms, then at most one write per second, `TASKDESK_STREAM_GAP_MS`); a stream whose client does not read (64 KB buffered) is destroyed; at most 3 per person, a new one ends the oldest. `task-deleted` uses the visibility it saw last (`known`). `?task=<id>` (a readable task) is kept as the stream's `watch`: the hook for streaming the agent's text (`delta`) of the open chat later, not sent yet. The iPhone app (`ios/Taskdesk/LiveStream.swift`, owned by the Store): `URLSession.bytes` through `API.request`/`ready`/`fresh` (Tailscale or the Taskdesk network's node), its own session with a 45 s idle wait, parsed by hand (`SSEParser`; `bytes.lines` drops the empty lines). `tasks` and `hello` → `Store.refresh()` (one at a time, as before); `task` → `LiveStream.taskChanged` with the id (nil on `hello`: every open chat) → the open `ChatModel` loads now. Reconnects after 1, 2, 5, 10 s; stops with `Store.stop()` (the app leaves the front), starts with `start()`, restarts on `MeshNet.changed` and a new pairing; a 404 (older server) means no stream for that pairing until the app starts again. While connected the list polls every 30 s (`Store.listFallback`) and the chat every 15 s (`ChatModel.chatFallback`) instead of 4 s and 2.5 s. Tests `server/mobilestream.test.ts`, iOS `LiveStreamTests`. Android does not use it yet (same route; its `Store` polls).

See also (notes that name the same files; read them before you change shared rules): `setup-without-ssh`.
