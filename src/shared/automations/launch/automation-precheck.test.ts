import { describe, expect, it } from 'vitest'
import type { AutomationPrecheckResult } from '../history/automation-run'
import {
  automationPrecheckStopStatus,
  createPrecheckUncaughtExceptionScanner,
  formatAutomationPrecheckFailure,
  MAX_AUTOMATION_PRECHECK_OUTPUT_CHARS
} from './automation-precheck'

function result(overrides: Partial<AutomationPrecheckResult>): AutomationPrecheckResult {
  return {
    command: 'python3 check.py',
    exitCode: 1,
    timedOut: false,
    durationMs: 120,
    stdout: '',
    stderr: '',
    stdoutTruncated: false,
    stderrTruncated: false,
    error: null,
    startedAt: 1_000,
    completedAt: 1_120,
    ...overrides
  }
}

const PYTHON_TRACEBACK =
  'Traceback (most recent call last):\r\n  File "<string>", line 1, in <module>\r\nZeroDivisionError: division by zero\r\n'
const NODE_UNCAUGHT =
  "/repo/check.js:1\nthrow new Error('boom')\n^\n\nError: boom\n    at Object.<anonymous> (/repo/check.js:1:7)\n\nNode.js v22.12.0\n"

describe('automationPrecheckStopStatus', () => {
  it('fails a precheck that crashed instead of choosing to skip', () => {
    expect(automationPrecheckStopStatus(result({ stderr: PYTHON_TRACEBACK }))).toBe(
      'precheck_failed'
    )
    expect(automationPrecheckStopStatus(result({ stderr: NODE_UNCAUGHT }))).toBe('precheck_failed')
    expect(
      automationPrecheckStopStatus(result({ exitCode: 127, stderr: 'sh: 1: python3: not found' }))
    ).toBe('precheck_failed')
    expect(automationPrecheckStopStatus(result({ exitCode: null }))).toBe('precheck_failed')
    expect(formatAutomationPrecheckFailure(result({ stderr: PYTHON_TRACEBACK }))).toBe(
      'Precheck crashed with code 1: ZeroDivisionError: division by zero'
    )
    expect(formatAutomationPrecheckFailure(result({ stderr: NODE_UNCAUGHT }))).toBe(
      'Precheck crashed with code 1: Error: boom'
    )
  })

  it('keeps a deliberate non-zero exit, a timeout and a launch error as skips', () => {
    expect(automationPrecheckStopStatus(result({ stderr: 'No open pull requests.\n' }))).toBe(
      'skipped_precheck'
    )
    expect(automationPrecheckStopStatus(result({ exitCode: 2 }))).toBe('skipped_precheck')
    expect(
      automationPrecheckStopStatus(
        result({ exitCode: null, timedOut: true, stderr: NODE_UNCAUGHT })
      )
    ).toBe('skipped_precheck')
    expect(
      automationPrecheckStopStatus(
        result({ exitCode: null, error: 'SSH target is not connected.' })
      )
    ).toBe('skipped_precheck')
  })
})

describe('createPrecheckUncaughtExceptionScanner', () => {
  it('keeps a crash whose traceback header the kept stderr tail cut', () => {
    const stderr = `${PYTHON_TRACEBACK.slice(0, 40)}ValueError: ${'a'.repeat(5000)}\n`
    const scanner = createPrecheckUncaughtExceptionScanner()
    // The header arrives split across chunks, as a pipe may deliver it.
    for (let at = 0; at < stderr.length; at += 7) {
      scanner.write(stderr.slice(at, at + 7))
    }
    const tail = stderr.slice(-MAX_AUTOMATION_PRECHECK_OUTPUT_CHARS)
    expect(automationPrecheckStopStatus(result({ stderr: tail, stderrTruncated: true }))).toBe(
      'skipped_precheck'
    )
    expect(scanner.seen()).toBe(true)
    expect(
      automationPrecheckStopStatus(
        result({ stderr: tail, stderrTruncated: true, uncaughtException: true })
      )
    ).toBe('precheck_failed')

    const quiet = createPrecheckUncaughtExceptionScanner()
    quiet.write(`No open pull requests.\n${'x'.repeat(5000)}`)
    expect(quiet.seen()).toBe(false)
  })
})
