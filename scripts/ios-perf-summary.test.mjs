// scripts/ios-perf-summary.mjs: XCTest's measured lines into the CI summary's table.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { parse, summary } from './ios-perf-summary.mjs'

const LOG = `Test Case '-[TaskdeskUITests.ScrollPerfTests testListScroll]' started.
/ios/TaskdeskUITests/ScrollPerfTests.swift:47: Test Case '-[TaskdeskUITests.ScrollPerfTests testListScroll]' measured [Hitch Time Ratio (Scrolling), ms per s] average: 12.345, relative standard deviation: 20.500%, values: [10.1, 14.59], performanceMetricID:com.apple.dt.XCTMetric_OSSignpost-Scrolling.hitchTimeRatio, baselineName: "", baselineAverage: , polarity: prefers smaller
/ios/TaskdeskUITests/ScrollPerfTests.swift:72: Test Case '-[TaskdeskUITests.ScrollPerfTests testChatOpen]' measured [Clock Monotonic Time, s] average: 0.812, relative standard deviation: 3.100%, values: [0.9, 0.78], performanceMetricID:com.apple.dt.XCTMetric_Clock.time.monotonic
Test Case '-[TaskdeskUITests.ScrollPerfTests testChatOpen]' passed (40.2 seconds).`

test('parse: the measured lines with test, metric, average, spread and runs', () => {
  const rows = parse(LOG)
  assert.equal(rows.length, 2)
  assert.deepEqual(rows[0], { test: 'testListScroll', metric: 'Hitch Time Ratio (Scrolling), ms per s', average: 12.345, rsd: 20.5, values: [10.1, 14.59] })
  assert.equal(rows[1].metric, 'Clock Monotonic Time, s')
})

test('summary: a table; a broken run and an empty log say so', () => {
  const s = summary(parse(LOG))
  assert.match(s, /\| testListScroll \| Hitch Time Ratio \(Scrolling\), ms per s \| 12\.35 \| 20\.5% \| 10\.10, 14\.59 \|/)
  assert.match(s, /\| testChatOpen \| Clock Monotonic Time, s \| 0\.812 \|/)
  assert.doesNotMatch(s, /did not finish/)
  assert.match(summary([], 65), /did not finish \(xcodebuild exit 65\)[\s\S]*No numbers in the log/)
})
