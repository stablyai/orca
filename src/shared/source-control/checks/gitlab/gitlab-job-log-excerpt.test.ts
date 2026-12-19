import { describe, expect, it } from 'vitest'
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

  it('does not join a continuation onto a line from another stream', () => {
    const trace = [
      '2026-12-03T06:32:22.100000Z 01O section_start:1796279542:build\r\x1b[0K\n',
      '2026-12-03T06:32:22.200000Z 01E ERROR: failed\n',
      '2026-12-03T06:32:22.300000Z 01O+\x1b[32;1mBuild header\x1b[0;m\n'
    ].join('')

    expect(gitLabJobTraceToLogExcerpt(trace)).toBe('ERROR: failed\nBuild header')
  })

  it('strips runner timestamps from a clipped trace that starts with the omitted-output marker', () => {
    const line = '2026-12-03T06:32:23.200000Z 01O build step\n'
    const trace = [
      '[Earlier log output omitted: this job log is too large to load in full.]\n',
      line.repeat(Math.ceil((1024 * 1024) / line.length)),
      '2026-12-03T06:32:24.100000Z 01E ERROR: tests \n',
      '2026-12-03T06:32:24.200000Z 01E+failed\n'
    ].join('')

    expect(gitLabJobTraceToLogExcerpt(trace).split('\n').slice(-2)).toEqual([
      'build step',
      'ERROR: tests failed'
    ])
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
})
