import { expect, it } from 'vitest'
import { describeWindowsExitCode, formatCrashReportExitCode } from './crash-report-exit-code'

it('decodes signed Windows exception statuses without losing the raw code', () => {
  expect(describeWindowsExitCode(-1073741819)).toBe('0xc0000005 STATUS_ACCESS_VIOLATION')
  expect(
    formatCrashReportExitCode({
      exitCode: -1073741819,
      platform: 'win32',
      reason: 'crashed'
    })
  ).toBe('-1073741819 (0xc0000005 STATUS_ACCESS_VIOLATION)')
})

it('retains unknown Windows statuses as hexadecimal', () => {
  expect(describeWindowsExitCode(-1)).toBe('0xffffffff')
})
