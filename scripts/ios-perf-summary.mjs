// The iPhone app's scroll measurement (ios/TaskdeskUITests/ScrollPerfTests.swift) as a table for the CI run's summary.
// Usage: node scripts/ios-perf-summary.mjs <xcodebuild log> [exit code] >> "$GITHUB_STEP_SUMMARY"
// It reads XCTest's `measured [Metric, unit] average: …` lines; it never fails on a number (there are no limits).
import fs from 'node:fs'
import { fileURLToPath } from 'node:url'

const LINE = /Test Case '-\[\S+\.(\w+) (\w+)\]' measured \[([^\]]+)\] average: ([-\d.]+), relative standard deviation: ([-\d.]+)%(?:, values: \[([^\]]*)\])?/

/** The measured lines of an xcodebuild log: [{test, metric, average, rsd, values}]. */
export function parse(log) {
  const out = []
  for (const line of log.split('\n')) {
    const m = LINE.exec(line)
    if (!m) continue
    out.push({ test: m[2], metric: m[3], average: Number(m[4]), rsd: Number(m[5]), values: (m[6] ?? '').split(',').map((v) => v.trim()).filter(Boolean).map(Number) })
  }
  return out
}

const num = (v) => (Math.abs(v) >= 100 ? v.toFixed(0) : Math.abs(v) >= 1 ? v.toFixed(2) : v.toFixed(3))

/** The summary in Markdown. `code`: xcodebuild's exit code (not 0: the measurement broke, said above the table). */
export function summary(rows, code = 0) {
  const out = ['### iPhone scroll measurement', '', 'The long demo (`-demoLong`) in the simulator, Debug build, 5 runs each. No limits: compare runs, not devices.', '']
  if (code !== 0) out.push(`**The measurement did not finish (xcodebuild exit ${code}).** See the step's log.`, '')
  if (!rows.length) {
    out.push('No numbers in the log.')
    return out.join('\n') + '\n'
  }
  out.push('| Test | Metric | Average | Spread | Runs |', '| --- | --- | ---: | ---: | --- |')
  for (const r of rows) out.push(`| ${r.test} | ${r.metric} | ${num(r.average)} | ${r.rsd.toFixed(1)}% | ${r.values.map(num).join(', ')} |`)
  return out.join('\n') + '\n'
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [file, code] = process.argv.slice(2)
  const log = file && fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : ''
  process.stdout.write(summary(parse(log), Number(code ?? 0) || 0))
}
