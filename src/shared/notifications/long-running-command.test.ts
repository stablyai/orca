import { describe, expect, it } from 'vitest'
import {
  isLongRunningCommandNotice,
  measureCommandRun,
  normalizeLongRunningCommandSeconds,
  scanAlternateScreenEnter
} from './long-running-command'
import { normalizeNotificationSettings } from '../../main/persistence/applying-settings/onboarding-normalization'

describe('long-running command notice', () => {
  const notice = (
    run: ReturnType<typeof measureCommandRun>,
    ranAgent = false,
    exitCode: number | null = 0
  ): boolean => isLongRunningCommandNotice({ run, exitCode, thresholdSeconds: 30, ranAgent })

  it('announces only shell commands that ran at least the threshold', () => {
    expect(notice(measureCommandRun(0, false, 30_000))).toBe(true)
    expect(notice(measureCommandRun(0, false, 29_999))).toBe(false)
    // No OSC 133;C seen: the duration is unknown.
    expect(notice(measureCommandRun(undefined, false, 60_000))).toBe(false)
    expect(notice(measureCommandRun(0, true, 60_000))).toBe(false)
    expect(notice(measureCommandRun(0, false, 60_000), true)).toBe(false)
    // Main stamps run.agent when it saw an agent in the pane.
    expect(notice({ startedAt: 0, durationMs: 60_000, agent: true })).toBe(false)
    // Exit 130 is the person's Ctrl+C.
    expect(notice(measureCommandRun(0, false, 60_000), false, 130)).toBe(false)
    expect(notice(measureCommandRun(0, false, 60_000), false, 1)).toBe(true)
  })

  it('recognizes alternate-screen enables, alone or among other modes', () => {
    const entersAlternateScreen = (data: string): boolean => scanAlternateScreenEnter(data).entered
    expect(entersAlternateScreen('\x1b[?25;1049h')).toBe(true)
    expect(entersAlternateScreen('\x1b[?1049h\x1b[22;0;0t')).toBe(true)
    expect(entersAlternateScreen('out\x1b[?1;1047;25h')).toBe(true)
    expect(entersAlternateScreen('\x1b[?47h')).toBe(true)
    expect(entersAlternateScreen('\x1b[?1049l')).toBe(false)
    expect(entersAlternateScreen('\x1b[?2004h\x1b[?25h')).toBe(false)
    expect(entersAlternateScreen('\x1b[?10490h')).toBe(false)
  })

  it('reads a very long parameter run once, whether it ends in an enable or not', () => {
    const modes = '47;'.repeat(6000)
    expect(scanAlternateScreenEnter(`\x1b[?${modes}25l`)).toEqual({ entered: false, carry: '' })
    expect(scanAlternateScreenEnter(`\x1b[?${modes}25h`).entered).toBe(true)
  })

  it('detects an enable split across chunks and drops a carry that never completes', () => {
    const first = scanAlternateScreenEnter('out\x1b[?10')
    expect(first).toEqual({ entered: false, carry: '\x1b[?10' })
    expect(scanAlternateScreenEnter('49h', first.carry).entered).toBe(true)
    expect(scanAlternateScreenEnter('\x1b', '').carry).toBe('\x1b')
    expect(scanAlternateScreenEnter('[?1049h', '\x1b').entered).toBe(true)
    expect(scanAlternateScreenEnter('25l', '\x1b[?').carry).toBe('')
    expect(scanAlternateScreenEnter('1;'.repeat(40)).carry).toBe('')
    expect(scanAlternateScreenEnter(`\x1b[?${'1;'.repeat(40)}`).carry).toBe('')
  })

  it('keeps persisted thresholds whole seconds within range, defaulting when missing', () => {
    expect(normalizeLongRunningCommandSeconds(undefined)).toBe(30)
    expect(normalizeLongRunningCommandSeconds('45')).toBe(30)
    expect(normalizeLongRunningCommandSeconds(0)).toBe(1)
    expect(normalizeLongRunningCommandSeconds(12.6)).toBe(13)
    expect(normalizeLongRunningCommandSeconds(10 ** 9)).toBe(86_400)
    // Settings saved before this option existed stay opted out.
    expect(normalizeNotificationSettings({ terminalBell: true })).toMatchObject({
      longRunningCommand: false,
      longRunningCommandSeconds: 30
    })
  })
})
