---
paths:
  - "ios/Taskdesk/NewTaskView.swift"
  - "ios/Taskdesk/InAppBrowser.swift"
---

iPhone settings: every switch of how Taskdesk acts (next task after a decision, Working chip, Haptics, Open links, Quick link) lives on one page, Settings › Behavior (`BehaviorView` in `NewTaskView.swift`); new switches of that kind go there, not into the Settings list. Links (`ios/Taskdesk/InAppBrowser.swift`): one `openURL` action at the root (`TaskdeskApp`) opens every web link of cards and messages in the default browser (Safari, Chrome, …; default) or, with Open links › In the app (this device, `LinkOpening.key`), in Safari's in-app view (SFSafariViewController, X to close); a link chip's long press opens it the other way once.
