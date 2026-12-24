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

it('emits deterministic Signature lines across Windows minidump, non-minidump, and POSIX crashes', () => {
  const winAv = formatCrashReportText({
    ...report,
    exitCode: -1073741819,
    details: {
      minidumpExceptionCode: '0xc0000005',
      minidumpFaultingModule: 'Orca.exe',
      minidumpFaultingModuleOffset: '0x2b2f0ea'
    }
  })
  expect(winAv).toContain(
    'Signature: crashed | 0xc0000005 STATUS_ACCESS_VIOLATION | Orca.exe+0x2b2f0ea'
  )

  const winCheck = formatCrashReportText({
    ...report,
    exitCode: -2147483645,
    details: {
      minidumpCheckFile: 'node.cc',
      minidumpCheckLine: 123,
      minidumpFaultingModule: 'Orca.exe',
      minidumpFaultingModuleOffset: '0x100'
    }
  })
  expect(winCheck).toContain('Signature: crashed | 0x80000003 STATUS_BREAKPOINT | node.cc:123')

  const winCrashpadTimeout = formatCrashReportText({
    ...report,
    exitCode: -36863,
    details: { minidumpStatus: 'absent' }
  })
  expect(winCrashpadTimeout).toContain('Signature: crashed | 0xffff7001 CRASHPAD_NO_DUMP_TIMEOUT')

  const winConcurrentGpu = formatCrashReportText({
    ...report,
    exitCode: -1,
    details: { crashAttribution: 'concurrent-process-deaths' }
  })
  expect(winConcurrentGpu).toContain('Signature: crashed | 0xffffffff | concurrent-process-deaths')

  const winMaskedExit = formatCrashReportText({
    ...report,
    exitCode: -1,
    details: {
      minidumpExceptionCode: '0xc0000005',
      minidumpFaultingModule: 'Orca.exe',
      minidumpFaultingModuleOffset: '0x42'
    }
  })
  expect(winMaskedExit).toContain(
    'Signature: crashed | 0xffffffff | exception=0xc0000005 STATUS_ACCESS_VIOLATION | Orca.exe+0x42'
  )

  const winNullExitWithDump = formatCrashReportText({
    ...report,
    exitCode: null,
    details: { minidumpExceptionCode: '0xc000012d' }
  })
  expect(winNullExitWithDump).toContain('Signature: crashed | 0xc000012d STATUS_COMMITMENT_LIMIT')

  const macSigsegv = formatCrashReportText({
    ...report,
    platform: 'darwin',
    exitCode: 11,
    details: {
      minidumpFaultingModule: 'Electron Framework',
      minidumpFaultingModuleOffset: '0x1a2b'
    }
  })
  expect(macSigsegv).toContain('Signature: crashed | SIGSEGV | Electron Framework+0x1a2b')

  const launchFailed = formatCrashReportText({
    ...report,
    reason: 'launch-failed',
    exitCode: 18
  })
  expect(launchFailed).toContain('Signature: launch-failed | exit=18')
})
