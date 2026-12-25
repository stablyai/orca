import { describe, expect, it } from 'vitest'
import { getAutomationPrecheckSkipDetail } from './automation-precheck'

function skipped(stderr: string, exitCode: number | null = 1) {
  return { status: 'skipped_precheck', precheckResult: { exitCode, stderr } }
}

describe('getAutomationPrecheckSkipDetail', () => {
  it('adds nothing for an ordinary skip with empty stderr', () => {
    expect(getAutomationPrecheckSkipDetail(skipped(''))).toBeNull()
    expect(getAutomationPrecheckSkipDetail(skipped(' \n\r\n'))).toBeNull()
  })

  it('shows the exit code and only the last stderr line, ignoring a trailing newline', () => {
    expect(
      getAutomationPrecheckSkipDetail(
        skipped('Traceback (most recent call last):\r\n  File "x.py"\nValueError: bad\n', 1)
      )
    ).toEqual({ exitCode: 1, stderrLine: 'ValueError: bad' })
  })

  it('treats bare carriage returns from progress output as line breaks', () => {
    expect(
      getAutomationPrecheckSkipDetail(skipped('progress 10%\rprogress 90%\rError: boom\r', 2))
    ).toEqual({ exitCode: 2, stderrLine: 'Error: boom' })
  })

  it('keeps an unknown exit code as null', () => {
    expect(getAutomationPrecheckSkipDetail(skipped('killed', null))).toEqual({
      exitCode: null,
      stderrLine: 'killed'
    })
  })

  it('adds nothing for other statuses or a missing result', () => {
    expect(
      getAutomationPrecheckSkipDetail({ ...skipped('warning'), status: 'completed' })
    ).toBeNull()
    expect(
      getAutomationPrecheckSkipDetail({ status: 'skipped_precheck', precheckResult: null })
    ).toBeNull()
  })
})
