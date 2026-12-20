import { expect, it } from 'vitest'
import {
  describeWindowsExitCode,
  formatCrashReportExitCode,
  isWindowsCommitLimitExitCode
} from './crash-report-exit-code'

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

it('decodes Windows commit-limit, logoff, access/privilege, and Crashpad termination codes', () => {
  expect(describeWindowsExitCode(-1073741523)).toBe('0xc000012d STATUS_COMMITMENT_LIMIT')
  expect(describeWindowsExitCode(-1073741205)).toBe('0xc000026b STATUS_DLL_INIT_FAILED_LOGOFF')
  expect(describeWindowsExitCode(-1073741790)).toBe('0xc0000022 STATUS_ACCESS_DENIED')
  expect(describeWindowsExitCode(-1073741674)).toBe('0xc0000096 STATUS_PRIVILEGED_INSTRUCTION')
  expect(describeWindowsExitCode(-36863)).toBe('0xffff7001 CRASHPAD_NO_DUMP_TIMEOUT')
  expect(describeWindowsExitCode(-36862)).toBe('0xffff7002 CRASHPAD_SNAPSHOT_FAILED')
  expect(describeWindowsExitCode(-36861)).toBe('0xffff7003 CRASHPAD_NOT_CONNECTED')
  expect(isWindowsCommitLimitExitCode(-1073741523)).toBe(true)
  expect(isWindowsCommitLimitExitCode(0xc000012d)).toBe(true)
  expect(isWindowsCommitLimitExitCode(-1073741819)).toBe(false)
  expect(isWindowsCommitLimitExitCode(null)).toBe(false)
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
