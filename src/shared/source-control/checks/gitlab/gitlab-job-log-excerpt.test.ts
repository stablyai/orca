import { describe, expect, it } from 'vitest'
import { truncateLogTailForPrompt } from '../pr-checks-fix-prompt'
import { gitLabJobTraceToLogExcerpt } from './gitlab-job-log-excerpt'

describe('gitLabJobTraceToLogExcerpt', () => {
  it('strips runner timestamps and section markers from timestamped traces', () => {
    const trace = [
      '2026-12-03T06:32:22.100000Z 00O section_start:1796279542:step_script\r\x1b[0K\x1b[32;1mExecuting step\x1b[0;m\n',
      '2026-12-03T06:32:23.200000Z 01O hel\n',
      '2026-12-03T06:32:23.300000Z 01O+lo\n',
      '2026-12-03T06:32:23.394754Z 00O section_end:1796279543:step_script\r\x1b[0K\n'
    ].join('')

    expect(gitLabJobTraceToLogExcerpt(trace)).toBe('Executing step\nhello')
  })

  it('leaves untimestamped traces unchanged, including timestamp-like output lines', () => {
    const trace = [
      'section_start:1796279542:step_script\r\x1b[0K\x1b[32;1mExecuting step\x1b[0;m\n',
      '2026-12-03T06:32:23.200000Z 01O hello\n',
      'section_end:1796279543:step_script\r\x1b[0K\n'
    ].join('')

    expect(gitLabJobTraceToLogExcerpt(trace)).toBe(
      'Executing step\n2026-12-03T06:32:23.200000Z 01O hello'
    )
  })

  it('adds failures from before the tail, without totals or a shorter tail', () => {
    const steps = Array.from({ length: 300 }, (_, index) => `step ${index}`)
    const trace = [
      'PASS: 9 FAIL: 0',
      '# FAIL:  0',
      'FAIL_FAST=1',
      'a',
      'b',
      '--- FAIL: TestLogin (0.00s)',
      'error[E0308]: mismatched types',
      ...steps
    ].join('\n')

    const excerpt = gitLabJobTraceToLogExcerpt(trace)
    expect(excerpt.split('\n')).toEqual([
      'a',
      'b',
      '--- FAIL: TestLogin (0.00s)',
      'error[E0308]: mismatched types',
      'step 0',
      'step 1',
      '… earlier errors …',
      ...steps.slice(100)
    ])
    // The fix prompt trims the excerpt again.
    expect(truncateLogTailForPrompt(excerpt)).toContain('--- FAIL: TestLogin (0.00s)')
  })
})
