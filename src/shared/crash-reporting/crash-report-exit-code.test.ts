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

it('retains unknown Windows statuses as hexadecimal and leaves launch-failed and zero undecoded', () => {
  expect(describeWindowsExitCode(-1)).toBe('0xffffffff')
  expect(
    formatCrashReportExitCode({
      exitCode: 18,
      platform: 'win32',
      reason: 'launch-failed'
    })
  ).toBe('18')
  expect(
    formatCrashReportExitCode({
      exitCode: 0,
      platform: 'win32',
      reason: 'abnormal-exit'
    })
  ).toBe('0')
})
