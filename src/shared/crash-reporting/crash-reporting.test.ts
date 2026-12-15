import { expect, it } from 'vitest'
import { formatCrashReportText, type CrashReportRecord } from './crash-reporting'

const report: CrashReportRecord = {
  id: 'report-1',
  createdAt: '2026-01-01T00:00:00.000Z',
  status: 'pending',
  source: 'renderer',
  processType: 'renderer',
  reason: 'crashed',
  exitCode: null,
  appVersion: '0.0.0',
  platform: 'win32',
  osRelease: '10.0.0',
  arch: 'x64',
  electronVersion: '0.0.0',
  chromeVersion: '0.0.0',
  details: {}
}

it('caps user notes without splitting an emoji that straddles the limit', () => {
  const text = formatCrashReportText(report, `${'a'.repeat(7_996)}\u{1F600}tail`)

  expect(text).toContain(`${'a'.repeat(7_996)}...`)
})

it('clamps oversized user notes without splitting an emoji when redaction shortens them', () => {
  const redactedPath = `/x/${'a'.repeat(12_000)} `
  const kept = 'b'.repeat(15_999 - redactedPath.length)
  const text = formatCrashReportText(report, `${redactedPath}${kept}\u{1F600}tail`)

  expect(text).toContain(`${kept}...`)
})
