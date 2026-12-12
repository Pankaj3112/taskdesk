---
paths:
  - "ios/Taskdesk/Store.swift"
  - "ios/Taskdesk/Theme.swift"
  - "ios/Taskdesk/MediaViewer.swift"
  - "ios/Taskdesk/TaskDetailView.swift"
  - "ios/Taskdesk/Markdown.swift"
  - "ios/Taskdesk/Dock.swift"
  - "ios/Taskdesk/VoiceOutbox.swift"
  - "ios/Taskdesk/TaskListView.swift"
  - "ios/Taskdesk/TaskdeskApp.swift"
  - "ios/Taskdesk/Issues.swift"
  - "ios/Taskdesk/Todos.swift"
  - "ios/Taskdesk/API.swift"
  - "server/mobile.ts"
  - "ios/Taskdesk/ChatCache.swift"
  - "ios/Taskdesk/Optimistic.swift"
  - "ios/Taskdesk/ApprovalPrompt.swift"
  - "ios/Taskdesk/ApprovalsCard.swift"
  - "ios/Taskdesk/MacView.swift"
  - "ios/Taskdesk/VaultView.swift"
  - "android/app/src/main/java/dev/taskdesk/mobile/ui/Markdown.kt"
  - "ios/Taskdesk/Perf.swift"
  - "ios/TaskdeskUITests/ScrollPerfTests.swift"
  - "scripts/ios-perf-summary.mjs"
---

Smooth scrolling and typing in the phone apps. The iPhone chat is a plain `VStack` (not lazy, see the comment in `TaskDetailView.body`), so every redraw of `TaskDetailView` reaches up to 60 messages. Rules that keep it smooth:

- A `@Published` value fires `objectWillChange` on every set, also with the same value, and every screen that observes the `Store` (the open chat too) redraws. The polls (`Store.refresh` every 4 s, the chat's `load` every 2.5 s, `VoiceOutbox.settle`) set a value only when it changed (`if error != nil { error = nil }`). `Store.listAt` is not `@Published`: it changes on every poll and what the views show from it changes only with `updating` or `offline`.
- Shadows go on a shape, never on a view with content: `raisedCard` puts its shadow on the background's rounded rectangle. A `.shadow` on the whole card is drawn from every line of text inside, in an extra pass on each frame of a scroll.
- Images are decoded before they show (`MediaCache.image`: `byPreparingForDisplay()`): a `UIImage(data:)` decodes on the main thread when first drawn, a hitch in the middle of a scroll.
- Nothing that changes on every scroll frame goes into `@State` of the chat: the open card's place is kept as the Bool `cardInSight` (`onGeometryChange` gives a Bool), not its y.
- The chat's rows are `.equatable()` (`EventView`, `FoldedCard`, their `==` beside them): typing into the reply box, a poll or a card's change redraws only the rows that changed. Their closures are new on every redraw but act the same for the same message, so `==` compares only whether there is one. A new field that changes what a row shows goes into its `==`.
- `Markdown.blocks` and `Markdown.inline` cache by text (NSCache), so a redraw never parses a message again. Android does the same with `remember(text)` in `Markdown` (its chat is a `LazyColumn` and its `StateFlow`s skip equal values, so the rest does not apply there).
- `WorkWave` (the working dots) is a Core Animation animation per dot (`.repeatForever`, `WaveDot`), so no view body runs while it waves; each dot starts at its next moment on the wall clock (`RowWave.wait`), so every wave on screen is in step (1.6 s, a dot every 0.2 s). Reduce Motion: still dots. `RunTime` ticks on whole seconds of the clock, so all rows step together.
- The task list (iPhone): the Store's derived lists (`needsInput`, `working`, `workflows`, `reminders`, `archived`, `pinnedTasks`, `listed`, `todos`, `doneTodos`, `todoEntries`, `task(id)`) are cached in `Store.Lists`, cleared when `tasks`, `me`, `who`, `people` or `ownTodos` change and made again when older than `listsFresh` (30 s: priorities and a Bot's wake-up depend on the clock). `publish()` sets `tasks` only when the list really changed. `TaskRow` and `IssueRow` are `.equatable()` (IssueRow gets its values from the Store when it is made and does not observe it); `TodoRules.label` keeps its `DateFormatter`s. A new field a row shows goes into its `==`.
- No jumps in the list: Needs you is one section in one place whether or not something works, the Tasks section under Pinned has an optional head instead of two forms, and the status (old copy, offline, error, "Updating…" after 1 s) is a bar above the tab bar (`statusBar`, a bottom safe area inset), not a row. Animations sit on the overlay they belong to (the heads-up banner, the flash bar, the columns for `beside`), not on the whole app.
- The app's root (`TaskdeskApp`) holds the Store without observing it; `RootView` follows only whether the app is paired, and the link action is made once (`RootLinks`). The tab tick plays only for taps in the tab bar.
- The reply box's text is a `DraftBox` (a class held in `@State`, not observed by the chat); only `DraftObserving` around `composerContent` observes it, so a keystroke redraws the reply box, not the chat. Nothing outside `composerContent` may read `draft` in the body.
- The chat's poll sends its ETag (`API.events(_:etag:)`, `eventsEtag`); the events route (web `routes/tasks.ts` and the phone listener `mobile.ts`) answers through `jsonCached` (gzip, 304 when unchanged), so an unchanged chat is neither downloaded nor decoded. A local change to `events` the server does not have yet (Cancel of a queued reply) clears `eventsEtag`, so the next load brings the whole chat.

The iPhone's data layer (less work per poll, fast taps):

- `Store.refresh` (every 4 s) loads the list first and says so at once (`updating`, `listAt`, `offline`, `error`); then the to-dos, issues and Bots in parallel (`loadAlongside`, `async let`). Every read sends the ETag of the copy the Store has (`API.tasks(etag:)`, `todos(etag:)`, `issues(etag:)`, `bots(etag:)` through `API.polled`); the server answers through `jsonCached`/`jsonCachedBy` (`routes/router.ts`), so an unchanged one is a 304: nothing decoded, nothing set. `loadIssues` (after an edit) always reads the whole list, as a local change may be on screen. The badge and `Push.prune` run only when the list changed (or once after the app came to the front), `ListCache.touch` at most every 30 s. A local change (`Optimistic.swift`) runs out after 15 s also when the list stays the same; one that moves a task into another list sets its `viewAt` to now (as the server does), so the row moves once; `TaskPatch.then` keeps pins and read marks.
- `Store.run` returns once the server took the action: the refresh after it is not awaited (the local change shows the result already).
- The saved list (`ListCache`) is read and decoded off the main thread at start (`loadSaved`/`takeSaved`); a list from the server that came first wins. `ChatCache.load(_:)` does the same for a chat (use it instead of `get` where a view can wait). At most 20 chats stay in memory (`ChatCache.memoryCap`; the rest on disk).
- `ChatCache.prefetch` (after a list change) skips tasks at work (the open chat's own poll loads those), asks for each chat at most every 60 s and with its ETag (`API.events(_:etag:)`; the events routes, web `routes/tasks.ts` and the phone listener `mobile.ts`, answer through `jsonCached`).
- Scene phase (`TaskdeskApp`): the polls stop only in the background; `.inactive` (Control Center, Face ID, the app switcher) stops and restarts nothing. Back after less than 30 s in the background (`Store.quickReturn`), `start(quick:)` skips the connection reset, the offline reset, `loadMe` and `Push.checkVault`.
- `/api/vault`: `ApprovalCenter` is the one reader (its poll every 6 s, with ETag; `loading` set before the request). `ApprovalsCard` reads `ApprovalCenter.vault` and asks it to read again only when its copy is older than 3 s; `Push.checkVault` uses the same answer. Settings pages that poll (`MacView`, `VaultView`) use a `.task` loop that skips a turn while a load is under way, never a `Timer.publish` kept in the view.
- The URLSession has no cache (`urlCache = nil`): the app keeps its own copies and sends its own ETags.

Measuring it (`Perf.swift`):

- Signposts (`OSSignposter`, subsystem = the bundle id, category `perf`; Instruments' os_signpost and Points of Interest show them): `list decode` (`API.tasks`), `list publish` (`Store.publish`), `lists` (a derived list made again, `Store.memo`/`listed`), `markdown` and `markdown inline` (a parse on a cache miss only), `image decode` (`MediaCache.image`). While nobody traces, `Perf.interval` is one `isEnabled` check; nothing is logged. The chat's own load and derive get theirs once the chat's rework (#1752) is in (`ChatModel.derive`/`load`, follow-up).
- MetricKit (`PerfMetrics`, registered in `TaskdeskApp.init`): the last day's scroll hitch ratio (ms/s), hang time histogram, mean launch (first draw) and resume time, and the last 3 hangs with the main thread's stack (`Binary +0xoffset`, at most 30 frames, the frame with the most samples at each level), kept in Application Support/`perf.json` (`PerfStore`). Nothing is sent by itself: the bug report sheet shows them under Performance and sends them as `clientPerf` with "Errors and logs" (docs/bug-reports.md). MetricKit delivers at most daily and only on a real device (TestFlight), never in the simulator; the past payloads are read at start too.
- CI (`.github/workflows/ios.yml`, "Scroll measurement"): `ScrollPerfTests` launches the demo with `-demoLong 1` (Demo.swift: the task "Write the v2.5 release notes" with 82 rows of markdown, code, tables and tool steps, and 40 more tasks), measures `XCTOSSignpostMetric.scrollingAndDecelerationMetric` for the list and the chat (5 flings each way) and `XCTClockMetric` for opening the chat, and `scripts/ios-perf-summary.mjs` puts the numbers into the run's summary. No limits, never red (`continue-on-error`); Debug build in the simulator, so compare runs with each other, not with a phone.

See also (notes that name the same files; read them before you change shared rules): `chat-load`, `phone-listener-ios-push`, `mac-guard`, `connectors-logins`, `protected-connectors`, `task-list-sync`.
