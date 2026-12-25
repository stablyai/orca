import { describe, expect, it } from 'vitest'
import { isCodemHeadlessOneShotCommand } from './codem-headless-command'

describe('isCodemHeadlessOneShotCommand', () => {
  it('treats the SSE one-shot and the print flags as headless, and a bare launch as the TUI', () => {
    expect(isCodemHeadlessOneShotCommand(['codem'])).toBe(false)
    expect(isCodemHeadlessOneShotCommand(['codem', 'say ok'])).toBe(false)
    expect(isCodemHeadlessOneShotCommand(['codem', '--sse'])).toBe(true)
    expect(isCodemHeadlessOneShotCommand(['codem', '-p', 'say ok', '--sse'])).toBe(true)
    expect(isCodemHeadlessOneShotCommand(['codem', '-p', 'say ok'])).toBe(true)
    expect(isCodemHeadlessOneShotCommand(['codem', '--print', 'say ok'])).toBe(true)
  })

  // `--` ends option parsing: a prompt that reads like a flag stays a prompt.
  it('stops recognising flags after the argument terminator', () => {
    expect(isCodemHeadlessOneShotCommand(['codem', '--', '--sse'])).toBe(false)
    expect(isCodemHeadlessOneShotCommand(['codem', '--', '-p'])).toBe(false)
  })
})
