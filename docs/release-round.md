# A release round (how 0.4.0 went out, and how the next ones go)

[RELEASING.md](RELEASING.md) says what a release is: the channels, the version names, `promote.yml`. This page is the
way a minor release (0.4.0, 0.5.0, …) is driven from the cut-off to stable, written down after 0.4.0 (December 2026).
The release agent (the Taskdesk OSS Manager) owns this process. The owner's OK is needed for the stable promotion.

## Roles

| Who | Does | Never does |
| --- | --- | --- |
| **Release agent** (one task) | Freeze, triage, fixes (itself or by sub-agents in worktrees), merges, betas, the stable promotion, the store submissions, telling the team | Tests by hand what a test run can test |
| **Test coordinator** (one task) | Test plan, starts one task per test run, merges results, files issues, sends each new issue number to the release agent at once | Merges, tags, promotes, fixes |
| **Test runs** (one task each) | One device each (Linux VM, Windows VM, Mac VM, Android emulator, server install), the plan's cases, a results file | Fixes, merges; deletes nothing without listing it first |
| **People** | Only what needs a real device or a sign-in: a real iPhone, a real Mac in a LAN, App Store Connect's sign-in | |

Test runs are cut by device, not by topic: every run needs its own client (desktop or phone app), and the server only
has room for one VM at a time next to one emulator.

## The phases

1. **Cut-off and freeze.** Decide what goes in. Then tell every agent and teammate that `master` is frozen, and name
   what breaks a release round: merging to `master` (moves the beta commit), running `promote.yml` (also the nightly
   beta), a manual Play release (restarts the store review), changing the release holds. Set the holds
   `STABLE_PROMOTE=off` / `PLAY_PROMOTE=off` while nothing should go out on its own.
2. **Beta.1.** All fix PRs merged, `promote.yml -f to=beta -f commit=<sha>`. A beta needs the commit's own complete
   desktop build; when only server code changed after the last desktop build, `-f older_desktop=true`.
3. **Test runs in parallel.** Each finding becomes a GitHub issue at once (steps, expected, seen, platform, version,
   screenshot; label `regression`, milestone of the release). Not saved up for the end: the release agent fixes while
   the runs go on.
4. **Fix loop.** Every `regression` issue is fixed, or moved to the next milestone on purpose (a sentence why, the label
   removed). Only open `regression` issues block stable (`promote.yml` refuses). Each fix gets its re-check step in a
   re-test file, and a fix in a risky path gets a new test case in the plan (0.4.0: C9, the first Mac start after an
   app update) plus a `test-gap` issue for the automatic test.
5. **Beta.N** on the final commit, the re-checks on it.
6. **Chrome extension.** When the extension changed, its `manifest.json` version is raised before the beta, and the
   beta submits it to the Chrome Web Store's review as staged. Before the stable, check that the dashboard shows it
   "Staged" (approved); the stable then makes it live (RELEASING.md, "The Chrome extension").
7. **Mobile first when it helps.** Store reviews take a day or more. When the phone builds are tested and only the
   server or desktop still waits, submit the phones already (below).
8. **Stable dry run, then the owner's OK, then stable**: `promote.yml -f to=stable -f commit=<beta commit>`. A stable
   needs a commit that was a beta; the 3-day age rule is the owner's call.
9. **Right after stable**: open the `changelog-vX.Y.Z` branch as a pull request with `queue:hotfix` and get it merged
   (no beta until then, and Apple refuses uploads of X.Y.Z once it approved X.Y.Z); set the holds back to `off`;
   tell the team; check downloads (`desktop-stable` points at the build, the files answer), the apt/dnf job, a stable
   server's update; comment on the release issue. Then the clean-up list (worktrees, probe branches, test servers, VMs)
   goes to the owner before anything is deleted.

## Lessons from 0.4.0

- **Fixes need a real-device check when they touch the service's start or update.** The launchd swap after a desktop
  update (#1422) passed every unit test with a fake `launchctl`; only the Mac VM showed EIO on `bootstrap` right after
  `bootout`. Plan such a case before the fix, not after.
- **Server changes do not start a desktop build** (`desktop-release.yml` watches `electron/`, `mesh/`, `package.json`).
  The Mac app carries its own service, so a server fix that matters on a fresh Mac needs
  `gh workflow run desktop-release.yml --ref master -f force=true`. Mac signing and notarization take longest.
- **Repository variables** can only be changed by an account with admin rights on them; an agent's GitHub App token
  gets 403. An organization-level `PLAY_PROMOTE` also skips the Android job when the repository's is gone.
- **The merge queue takes no fork PRs**: move a contributor's PR to a branch in this repository, keeping their
  authorship. It does not label conflicts: check `mergeStateStatus` (`DIRTY`).
- **Flaky tests** under load (rerun the failed job, then requeue): real-Chrome idle tab frozen, live-view drag,
  `server/strays.test.ts` timing, browser host start.
- **Google Play**: every new release or `promote.yml` run makes a new submission and cancels a running review. One
  submission per release, not one per beta.
- **App Store (first release)**: a "Guideline 2.1 Information Needed" asks for a screen recording from a physical
  device that starts at app launch, plus purpose, how to review, external services, regions, regulated content, in-app
  purchases. Put all of it into the version's App Review notes and the recording as its attachment (API:
  `appStoreReviewAttachments`), reply in the submission's thread, then "Resubmit to App Review". The API refuses the
  resubmission of a submission with unresolved issues ("not ready to be submitted"); the web page does it, and its
  sign-in needs the owner (2FA).
- **A guided check for a person** works well: a task that waits until the build is installed, then one card per step
  with "works / does not work / skip", and sends the result back.
- **Agents can stop in the middle** (usage limits, context). Keep the state in files (plan, results, re-test steps,
  the stable steps with commit, builds and IDs), so any session can pick it up.
- **Status without time estimates**: say what is still open and in which order.

## To automate next

- `promote.yml` opens the `changelog-vX.Y.Z` pull request itself, with `queue:hotfix`.
- `desktop-release.yml`: retry the `spctl` check after notarization and `fail-fast: false` on the Mac matrix.
- `appstore-release.mjs`: the reply and resubmission after an App Review question.
- The password fill reaches sign-in forms in frames of another origin (#1432).

## Select the release platforms

Nightly beta and regular promotions ship server and desktop. After Janik approves a phone release, run a manual
beta with `platforms=ios`, `platforms=android`, or `platforms=all`. Before promoting that beta to stable, check
the selected builds are live on their public test tracks and that a new submission will not interrupt a store
review. Promote the approved beta by commit when needed. See [Channels and promotion](RELEASING.md#channels-and-promotion).
