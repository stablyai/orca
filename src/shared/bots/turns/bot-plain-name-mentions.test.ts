import { describe, expect, it } from 'vitest'
import {
  botPlainNameMentions,
  isEligiblePlainBotName,
  resolveClickableBotMention,
  type ClickableBotCandidate
} from './bot-plain-name-mentions'

describe('isEligiblePlainBotName', () => {
  it('accepts specific multi-word and capitalized single-word bot names while rejecting short or generic ones', () => {
    expect(isEligiblePlainBotName('Billing Bot')).toBe(true)
    expect(isEligiblePlainBotName("Maya's CoS")).toBe(true)
    expect(isEligiblePlainBotName('Triage')).toBe(true)
    expect(isEligiblePlainBotName('請求ボット')).toBe(true)

    expect(isEligiblePlainBotName('AI')).toBe(false)
    expect(isEligiblePlainBotName('Ops')).toBe(false)
    expect(isEligiblePlainBotName('bot')).toBe(false)
    expect(isEligiblePlainBotName('Agent')).toBe(false)
    expect(isEligiblePlainBotName('new bot')).toBe(false)
    expect(isEligiblePlainBotName('billing')).toBe(false)
  })
})

describe('botPlainNameMentions', () => {
  it('matches whole bot names in prose, prefers longest names, and respects possessives and punctuation', () => {
    const segments = botPlainNameMentions(
      "Billing Bot hit a blocker and escalated it; check Billing Bot's summary and Security Bot.",
      ['Billing', 'Billing Bot', 'Security Bot']
    )

    expect(segments).toEqual([
      { text: 'Billing Bot', mention: true, name: 'Billing Bot' },
      { text: ' hit a blocker and escalated it; check ', mention: false },
      { text: 'Billing Bot', mention: true, name: 'Billing Bot' },
      { text: "'s summary and ", mention: false },
      { text: 'Security Bot', mention: true, name: 'Security Bot' },
      { text: '.', mention: false }
    ])
  })

  it('skips generic URL schemes, file paths, file extensions, email-like handles, and hyphenated tokens', () => {
    const text =
      'See https://example.com/Billing-Bot, ftp://example.org/a?owner=Triage, and orca://bot/Triage or src/Triage/index.ts, Triage.ts, my-Triage, user@Triage, and Triage.'
    const segments = botPlainNameMentions(text, ['Billing Bot', 'Triage'])

    expect(segments).toEqual([
      {
        text: 'See https://example.com/Billing-Bot, ftp://example.org/a?owner=Triage, and orca://bot/Triage or src/Triage/index.ts, Triage.ts, my-Triage, user@Triage, and ',
        mention: false
      },
      { text: 'Triage', mention: true, name: 'Triage' },
      { text: '.', mention: false }
    ])
  })

  it('requires exact case for single-word names so ordinary lowercase prose stays plain', () => {
    const segments = botPlainNameMentions(
      'We should triage this before Triage escalates it to billing bot.',
      ['Triage', 'Billing Bot']
    )

    expect(segments).toEqual([
      { text: 'We should triage this before ', mention: false },
      { text: 'Triage', mention: true, name: 'Triage' },
      { text: ' escalates it to ', mention: false },
      { text: 'billing bot', mention: true, name: 'Billing Bot' },
      { text: '.', mention: false }
    ])
  })

  it('keeps accurate source end offsets when search folding drops combining dots and never splits combining marks', () => {
    const roster = ['Billing Bot', 'Triage', '請求ボット']

    expect(botPlainNameMentions('I\u0307 Billing Bot.', roster)).toEqual([
      { text: 'I\u0307 ', mention: false },
      { text: 'Billing Bot', mention: true, name: 'Billing Bot' },
      { text: '.', mention: false }
    ])

    expect(botPlainNameMentions('I\u0307 Billing Bot!!', roster)).toEqual([
      { text: 'I\u0307 ', mention: false },
      { text: 'Billing Bot', mention: true, name: 'Billing Bot' },
      { text: '!!', mention: false }
    ])

    expect(botPlainNameMentions('I\u0307 met Billing Bot', roster)).toEqual([
      { text: 'I\u0307 met ', mention: false },
      { text: 'Billing Bot', mention: true, name: 'Billing Bot' }
    ])

    expect(botPlainNameMentions('I\u0307 met Billing Bot next', roster)).toEqual([
      { text: 'I\u0307 met ', mention: false },
      { text: 'Billing Bot', mention: true, name: 'Billing Bot' },
      { text: ' next', mention: false }
    ])

    expect(botPlainNameMentions('Triage\u0301 handles this', roster)).toEqual([
      { text: 'Triage\u0301 handles this', mention: false }
    ])

    expect(botPlainNameMentions('x\u0301Triage handles this', roster)).toEqual([
      { text: 'x\u0301Triage handles this', mention: false }
    ])

    expect(botPlainNameMentions('𐐀Triage handles this', roster)).toEqual([
      { text: '𐐀Triage handles this', mention: false }
    ])

    // Intentional CJK behavior: CJK bot names match inside unspaced CJK text.
    expect(botPlainNameMentions('請求ボット管理', roster)).toEqual([
      { text: '請求ボット', mention: true, name: '請求ボット' },
      { text: '管理', mention: false }
    ])
  })
})

describe('resolveClickableBotMention', () => {
  const localBilling: ClickableBotCandidate = {
    id: 'b-billing-local',
    name: 'Billing Bot',
    hostId: 'local'
  }
  const remoteBilling: ClickableBotCandidate = {
    id: 'b-billing-remote',
    name: 'Billing Bot',
    hostId: 'runtime:env-build'
  }
  const remoteSecurity: ClickableBotCandidate = {
    id: 'b-security-remote',
    name: 'Security Bot',
    hostId: 'runtime:env-build'
  }
  const clientDeploy: ClickableBotCandidate = {
    id: 'b-deploy-client',
    name: 'Deploy Bot',
    hostId: 'runtime:env-laptop'
  }

  it('resolves bound tokens strictly within their target host without cross-host leaking', () => {
    expect(
      resolveClickableBotMention(
        { kind: 'bound', botId: 'b-billing-local' },
        [localBilling, remoteBilling],
        { activeHostId: 'local' }
      )
    ).toEqual({ kind: 'resolved', bot: localBilling })

    expect(
      resolveClickableBotMention(
        { kind: 'bound', botId: 'b-billing-local' },
        [localBilling, remoteBilling],
        { activeHostId: 'runtime:env-build' }
      )
    ).toEqual({ kind: 'unresolved' })

    expect(
      resolveClickableBotMention(
        { kind: 'bound', botId: 'b-billing-remote', server: 'env-build', chatId: 'chat-42' },
        [localBilling, remoteBilling],
        { activeHostId: 'local' }
      )
    ).toEqual({ kind: 'resolved', bot: remoteBilling, chatId: 'chat-42' })

    expect(
      resolveClickableBotMention(
        { kind: 'bound', botId: 'b-deploy-client', client: 'inst-laptop' },
        [localBilling, clientDeploy],
        {
          activeHostId: 'runtime:env-build',
          clientHosts: new Map([['runtime:env-laptop', 'inst-laptop']])
        }
      )
    ).toEqual({ kind: 'resolved', bot: clientDeploy })
  })

  it('returns ambiguous candidates with the active host ordered first when display names collide', () => {
    expect(
      resolveClickableBotMention(
        { kind: 'plain', name: 'Billing Bot' },
        [remoteBilling, localBilling],
        { activeHostId: 'local' }
      )
    ).toEqual({ kind: 'ambiguous', bots: [localBilling, remoteBilling] })

    expect(
      resolveClickableBotMention(
        { kind: 'at', name: 'billing bot' },
        [localBilling, remoteBilling],
        { activeHostId: 'runtime:env-build' }
      )
    ).toEqual({ kind: 'ambiguous', bots: [remoteBilling, localBilling] })
  })

  it('skips plain self-mentions in a bot own chat while still resolving distinct peers', () => {
    expect(
      resolveClickableBotMention({ kind: 'plain', name: 'Security Bot' }, [remoteSecurity], {
        activeHostId: 'runtime:env-build',
        selfBotKey: 'runtime:env-build:b-security-remote'
      })
    ).toEqual({ kind: 'unresolved' })

    expect(
      resolveClickableBotMention(
        { kind: 'plain', name: 'Security Bot' },
        [localBilling, remoteSecurity],
        { activeHostId: 'local', selfBotKey: 'local:b-billing-local' }
      )
    ).toEqual({ kind: 'resolved', bot: remoteSecurity })
  })
})
