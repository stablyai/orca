import { describe, expect, it } from 'vitest'
import { createOsc133CommandOutputCapture } from './terminal-osc133-command-output-capture'

const C = '\x1b]133;C\x07'
const prompt = (exitCode: number): string => `\x1b]133;D;${exitCode}\x07\x1b]133;A\x07$ `

describe('OSC 133 command output capture', () => {
  it('keeps only what the command printed, without colors, and its exit code', () => {
    const capture = createOsc133CommandOutputCapture()
    expect(capture.push('$ ls --color\r\n')).toBeNull()
    expect(capture.push(`${C}\x1b[34msrc\x1b[0m\r\nREADME.md\r\n${prompt(0)}`)).toEqual({
      output: 'src\nREADME.md',
      exitCode: 0,
      truncated: false
    })
  })

  it('finds markers split across chunks, with ST terminators', () => {
    const capture = createOsc133CommandOutputCapture()
    const stream = '\x1b]133;C\x1b\\boom\r\n\x1b]133;D;2\x1b\\'
    const results = [...stream].map((char) => capture.push(char))
    expect(results.filter((result) => result !== null)).toEqual([
      { output: 'boom', exitCode: 2, truncated: false }
    ])
  })

  it('shows the last frame of a line a progress bar redrew', () => {
    const capture = createOsc133CommandOutputCapture()
    expect(capture.push(`${C}10%\r50%\r100%\r\ndone\r\n${prompt(0)}`)?.output).toBe('100%\ndone')
  })

  it('keeps the tail of long output and says it was cut', () => {
    const capture = createOsc133CommandOutputCapture({ maxChars: 20 })
    const lines = Array.from({ length: 50 }, (_, index) => `line ${index}`).join('\r\n')
    const result = capture.push(`${C}${lines}\r\n${prompt(1)}`)
    expect(result?.truncated).toBe(true)
    expect(result?.exitCode).toBe(1)
    expect(result?.output.endsWith('line 49')).toBe(true)
    expect(result?.output.length).toBeLessThanOrEqual(20)
  })

  it('reports only the first command it sees finish', () => {
    const capture = createOsc133CommandOutputCapture()
    expect(capture.push(`${C}one\r\n${prompt(0)}`)?.output).toBe('one')
    expect(capture.push(`${C}two\r\n${prompt(0)}`)).toBeNull()
  })
})
