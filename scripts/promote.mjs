#!/usr/bin/env node
// The steps of .github/workflows/promote.yml that are not a phone store (docs/RELEASING.md, "Channels and promotion").
//   plan --to beta|stable [--branch release/X.Y] [--commit <sha>] [--older-desktop] [--platforms server,desktop|ios|android|all] [--nightly] [--dry-run]   the plan: JSON into $RUNNER_TEMP/plan.json (or --out), the
//                                                         text into the log and the job summary, outputs for the jobs
//                                                         --nightly (beta, promote.yml on schedule): the commit pickNightly
//                                                         chooses, or a plan with `skip` (a green run, nothing tagged)
//   release                                              the tag and the GitHub release of the plan
//   changelog                                            stable only: a branch with CHANGELOG "Unreleased" moved into
//                                                         the release's section and package.json at the next minor (with
//                                                         its copies ios/project.yml MARKETING_VERSION and android/VERSION)
// Needs gh (GH_TOKEN); `changelog` runs in a checkout of the branch.
import { execFileSync } from 'node:child_process'
import { appendFileSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { planBeta, planNightly, planStable, planText, REPO, BRANCH } from './release-gh.mjs'
import { betaDownloadNotes, compareVersions, nightlyPaused, platformLine, releaseBuildLine, nextMinor, releaseChangelog, setMarketingVersion, setPackageVersion } from './release-lib.mjs'

const argv = process.argv.slice(2)
const cmd = argv[0]
const opt = (name) => { const i = argv.indexOf(`--${name}`); return i > 0 ? argv[i + 1] : undefined }
const planFile = opt('out') || opt('plan') || join(process.env.RUNNER_TEMP || '/tmp', 'plan.json')
const summary = (text) => { if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${text}\n`) }
const output = (k, v) => { if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `${k}=${v ?? ''}\n`) }
const run = (bin, args, input) => execFileSync(bin, args, { encoding: 'utf8', input, stdio: [input ? 'pipe' : 'ignore', 'pipe', 'inherit'] }).trim()

async function plan() {
  const to = opt('to')
  if (to !== 'beta' && to !== 'stable') throw new Error('--to beta or --to stable')
  const commit = opt('commit') || undefined
  const branch = opt('branch') || undefined
  const olderDesktop = argv.includes('--older-desktop')
  const nightly = argv.includes('--nightly')
  const platforms = opt('platforms') || 'server,desktop'
  if ((nightly || to === 'stable') && platforms !== 'server,desktop') throw new Error('Choose mobile platforms only on a manual beta.')
  if (nightly && (to !== 'beta' || commit || (branch && branch !== BRANCH))) throw new Error(`--nightly is for --to beta on ${BRANCH} without --commit.`)
  const p = nightly ? await planNightly({ releaseToken: process.env.HAS_RELEASE_TOKEN !== 'false' })
    : to === 'beta' ? await planBeta({ commit, branch, olderDesktop, platforms }) : await planStable({ commit, branch, olderDesktop })
  if (p.android && nightlyPaused(process.env.PLAY_PROMOTE)) throw new Error('PLAY_PROMOTE blocks this Android promotion. Wait for the hold to lift or select a beta without Android.')
  writeFileSync(planFile, JSON.stringify(p, null, 2))
  const text = planText(p, argv.includes('--dry-run'))
  console.log(text)
  summary(p.skip ? `## No beta tonight\n\n${text}` : `## Plan\n\n\`\`\`\n${text}\n\`\`\``)
  output('to', p.to)
  output('skip', p.skip ? 'true' : '')
  output('sha', p.sha)
  output('tag', p.tag)
  output('version', p.version)
  output('ios_build', p.ios?.build)
  output('android_name', p.android?.versionName)
  output('android_code', p.android?.versionCode)
  output('desktop_tag', p.desktop?.tag)
  output('chrome_version', p.chrome?.version)
}

/** A tag with its GitHub release on a commit; skips one that exists already (a re-run is safe). */
function publish(p) {
  const notesFile = join(process.env.RUNNER_TEMP || '/tmp', `notes-${p.tag}.md`)
  writeFileSync(notesFile, p.notes)
  const existing = (() => { try { return JSON.parse(run('gh', ['release', 'view', p.tag, '--repo', REPO, '--json', 'tagName'])) } catch { return null } })()
  if (existing) {
    const line = `${p.tag} exists already: https://github.com/${REPO}/releases/tag/${p.tag}`
    console.log(line)
    summary(`## Service\n\n${line}`)
    return
  }
  // gh makes the tag on the commit with the release; a tag pushed with GITHUB_TOKEN starts no workflow.
  try {
    execFileSync('gh', ['release', 'create', p.tag, '--repo', REPO, '--target', p.sha, '--title', p.tag, '--notes-file', notesFile,
      ...(p.prerelease ? ['--prerelease', '--latest=false'] : ['--latest'])], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
  } catch (e) {
    const err = String(e.stderr || e.message).trim()
    // GITHUB_TOKEN never has the Workflows permission, and GitHub refuses a ref it makes on a commit whose
    // .github/workflows differ from the default branch's: a commit behind master after a workflow change (#524).
    if (/HTTP 403|not accessible by integration/i.test(err) && process.env.GITHUB_RUN_ID) {
      const local = `gh run download ${process.env.GITHUB_RUN_ID} --repo ${REPO} --name plan --dir /tmp/promote-${process.env.GITHUB_RUN_ID} && node scripts/promote.mjs release --plan /tmp/promote-${process.env.GITHUB_RUN_ID}/plan.json`
      throw new Error(`GitHub refused the tag ${p.tag} on ${p.sha.slice(0, 8)} (403): the workflow token may not make a tag on a commit whose workflow files differ from ${BRANCH}'s. Set up the release app (docs/RELEASING.md, "Release token"; until then the secret RELEASE_TOKEN, a token with Contents and Workflows write), or make the tag with your own gh login, in a checkout of ${BRANCH}:\n${local}\n(${err})`)
    }
    throw new Error(err)
  }
  const line = `Tagged ${p.tag} on ${p.sha.slice(0, 8)} with its GitHub ${p.prerelease ? 'pre-release' : 'release'}: https://github.com/${REPO}/releases/tag/${p.tag}`
  console.log(line)
  summary(`## Service\n\n${line}`)
}

function release() {
  const p = JSON.parse(readFileSync(planFile, 'utf8'))
  if (p.skip) { console.log(`No beta tonight: ${p.skip}.`); return }
  const notes = `${p.notes}\n\n${p.to === 'beta' ? `Beta of ${p.version}` : `Stable from ${p.beta}`}. ${releaseBuildLine(p)}\n${platformLine(p.platforms)}${p.to === 'beta' ? `\n\n${betaDownloadNotes(REPO)}` : ''}`
  publish({ tag: p.tag, sha: p.sha, notes, prerelease: p.prerelease })
  // Stable from an older beta: the newest beta again as the next minor's first beta, right after the stable, so the
  // beta channel (which sorts a release after all its betas) keeps the newest code (release-lib retagAfterStable).
  if (p.retag) {
    const version = p.retag.tag.replace(/^v/, '').replace(/-beta\.\d+$/, '')
    publish({
      tag: p.retag.tag, sha: p.retag.sha, prerelease: true,
      notes: `The same build as ${p.retag.from}, tagged again after the stable ${p.tag} so the beta channel keeps the newest code.\n\nBeta of ${version}. ${releaseBuildLine(p.retag)}\n${platformLine(p.retag.platforms)}\n\n${betaDownloadNotes(REPO)}`,
    })
  }
}

/** Stable: the branch that moves CHANGELOG "Unreleased" into the release and raises package.json, for a pull request. */
function changelog() {
  const p = JSON.parse(readFileSync(planFile, 'utf8'))
  if (p.to !== 'stable') throw new Error('changelog is for a stable release.')
  const date = new Date().toISOString().slice(0, 10)
  const pkg = readFileSync('package.json', 'utf8')
  const current = JSON.parse(pkg).version
  // The next minor (release-lib nextMinor); never back: after a hotfix X.Y.1 master is already on X.(Y+1).0 or later.
  const next = compareVersions(nextMinor(p.version), current) > 0 ? nextMinor(p.version) : current
  const bump = current !== next
  writeFileSync('CHANGELOG.md', releaseChangelog(readFileSync('CHANGELOG.md', 'utf8'), p.changelog, p.version, date))
  const files = ['CHANGELOG.md']
  if (bump) {
    writeFileSync('package.json', setPackageVersion(pkg, next))
    // The phone builds' copies of the version (docs/RELEASING.md, "Version names"): the change to ios/ and android/
    // starts an iPhone and an Android build of the new version once the pull request is merged.
    writeFileSync('ios/project.yml', setMarketingVersion(readFileSync('ios/project.yml', 'utf8'), next))
    writeFileSync('android/VERSION', `${next}\n`)
    files.push('package.json', 'ios/project.yml', 'android/VERSION')
  }
  const branch = `changelog-v${p.version}`
  const title = bump ? `Release ${p.version}: CHANGELOG and version ${next}` : `Release ${p.version}: CHANGELOG`
  run('git', ['checkout', '-b', branch])
  run('git', ['add', ...files])
  run('git', ['-c', 'user.name=github-actions[bot]', '-c', 'user.email=41898282+github-actions[bot]@users.noreply.github.com', 'commit', '-m', title])
  run('git', ['push', 'origin', branch])
  // The pull request is opened by a maintainer or the promotion agent: one opened with GITHUB_TOKEN would get no CI runs
  // (and this repository does not let workflows open pull requests).
  const body = bump
    ? `Moves the CHANGELOG entries of ${p.tag} into their section and sets package.json (and its copies ios/project.yml and android/VERSION) to ${next}, the next version on ${BRANCH}. Merge it right away (label queue:hotfix): no beta can be made until it is in.`
    : `Adds the CHANGELOG section of the hotfix ${p.tag} on ${BRANCH} (leaving ${BRANCH} at ${current}).`
  const open = `gh pr create --repo ${REPO} --base ${BRANCH} --head ${branch} --title '${title}' --body '${body}'${bump ? ' --label queue:hotfix' : ''}`
  console.log(`Pushed ${branch}. Open the pull request:\n${open}`)
  summary(bump
    ? `## CHANGELOG and version ${next}\n\nPushed the branch \`${branch}\`. Open its pull request (CI runs only on one a person or agent opens) and merge it right away with the label queue:hotfix: until it is in, no beta can be made, and once Apple approves ${p.version} it refuses iPhone uploads of ${p.version}.\n\n\`\`\`\n${open}\n\`\`\``
    : `## CHANGELOG (${p.version})\n\nPushed the branch \`${branch}\`. Open its pull request to record the hotfix in ${BRANCH}'s CHANGELOG (${BRANCH} stays on ${current}).\n\n\`\`\`\n${open}\n\`\`\``)
}

const steps = { plan, release, changelog }
if (!steps[cmd]) { console.error('Usage: promote.mjs plan|release|changelog …'); process.exit(2) }
try { await steps[cmd]() } catch (e) {
  console.error(`::error::${e.message}`)
  summary(`**Failed:** ${e.message}`)
  process.exit(1)
}
