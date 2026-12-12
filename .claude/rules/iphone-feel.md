---
paths:
  - "ios/Taskdesk/Haptics.swift"
  - "ios/Taskdesk/LastOpen.swift"
  - "ios/Taskdesk/Theme.swift"
  - "ios/TaskdeskTests/FeelTests.swift"
  - "ios/project.yml"
  - "ios/Taskdesk/ChatModel.swift"
  - "ios/Taskdesk/TaskListView.swift"
---

How the iPhone app feels under the finger (TAS-265).

- Haptics: every tap goes through `Haptics` (Haptics.swift; no `UIImpactFeedbackGenerator` elsewhere): `send` (light) for a sent message, `decide` (medium) for a card answered, an option or next step picked, Archive, a reminder, an approval that went through (`decided(ok:)`: `error` when it failed), `error` for a send or decision that failed, `selection` for swipe actions, Pin, Priority, the view chips, the tab bar and segmented pickers (`Haptics.ticking(binding)`: only a pick by the person ticks, not a value set in code), `success` once when the open chat's task stops working and needs the person or is done (`Haptics.turnEnded`, called in `ChatModel.storeWillChange`: only after the chat's first load and while it is on screen, so a poll that changes nothing else never taps), `warning` for the priority heads-up. Settings › Behavior › Haptics (`Haptics.key`, this device only, default on) turns them off; the system's own switch still wins. Tests: `FeelTests`.
- Pressed look: `PressableStyle` (Theme.swift) on cards, card buttons, dock lines, chips and tiles: scale 0.97 and a dim while pressed, `Motion.tap` (`.spring(duration: 0.25, bounce: 0)`); Reduce Motion: the dim only. New tappable cards use it instead of `.plain`. Rows with buttons inside them (a to-do row's tick) keep `.plain`.
- Motion: what follows a tap (the composer's mic and send swap, the folded card opening again) uses `Motion.tap`; the Store's own changes keep `.snappy`.
- 120 Hz: `CADisableMinimumFrameDurationOnPhone` in project.yml's Info.plist properties (xcodegen writes Info.plist from them).
- Where the person was: `LastOpen` saves the open task and tab on every change (`LastOpenTracking` in TaskListView.swift) and the time the app went to the background; a cold start within an hour opens that chat again over the saved list (once the list knows the task still exists), or that tab. Never when a tapped notification, the to-dos push or a link opened something first, and never with `-demo…` launch arguments (screenshots, UI tests).
