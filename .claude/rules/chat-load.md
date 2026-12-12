---
paths:
  - "web/chatload.ts"
  - "web/chatload.test.ts"
  - "ios/Taskdesk/ChatCache.swift"
  - "ios/Taskdesk/ChatModel.swift"
  - "android/app/src/main/java/dev/taskdesk/mobile/ChatCache.kt"
  - "web/css/chat-load-failed.css"
---

Loading a task's chat must never end in endless placeholders (#1322).

Web (`App.tsx` `loadEvents`, at most two loads at a time): `api.events` ends after `EVENTS_TIMEOUT_MS` (20 s), so a load that hangs on a dead connection cannot block the queue. A failed load is tried again up to 5 times (2, 4, 8, 16, 32 s), a first load too. A chat that has no events yet then shows the error with Try again (`Chat` `loadError`, `web/css/chat-load-failed.css`) instead of the skeleton, and the error goes to the client error log (`reportError`, `chatLoadError`). After a reconnect, `reloadOnReconnect` loads the loaded chats, the open one and the failed ones again (a chat that never loaded is not among the loaded ones). Tests `web/chatload.test.ts`.

iPhone (`TaskDetailView`, `ChatModel`): the chat polls every 2.5 s (`ChatModel.startPoll`, one loop, never two loads of the poll at once; an older answer never replaces a newer one); while the push stream is connected (`LiveStream.swift`) it loads when the server says the chat changed and polls only every 15 s. When the app comes back to the front (`scenePhase` `.active`) and after a network change (`MeshNet.changed`), the poll starts again and the chat loads at once. A failed first load with nothing from `ChatCache` shows `ChatLoadFailed` (reason and Try again) in place of `ChatSkeleton`; the poll keeps trying. A failed load goes into the bug report's `ErrorLog` once per failure (`ChatLoad.logLine`, tested in `BugReportTests`).

Android (`Store`, `ChatScreen`, `ChatCache.kt`; #1417): an uncached chat shows `ChatSkeleton` until its first load finishes. If the first load fails with nothing from `ChatCache`, `ChatScreen` shows `ChatLoadFailed` (reason and Try again, `store.reloadChat()`) instead of placeholders; the poll and `MeshNode.changed` keep trying and replace it once the chat loads. Failed chat loads go into the bug report's `ErrorLog` once per failure (`ChatLoad.logLine`, tested in `BugReportTest`).
