import { describe, expect, it } from 'vitest'
import { englishTranslate } from '../../i18n/english-translate'
import { botGroupRemoteAskLines } from './bot-group-remote-ask-lines'
import type { BotGroupRemoteAsk } from '../bot-group-schema'

const JAPANESE = {
  'bots.failures.groupRemoteUnreachableRetry':
    '{{host}} に接続できませんでした。{{detail}} もう一度投稿すると再試行します。',
  'bots.groups.remoteMayAnswer': '{{computer}} 上でまだ回答する可能性があります。'
}

const CHINESE = {
  'bots.failures.groupRemoteUnreachableRetry': '无法连接 {{host}}。{{detail}} 重新发布即可重试',
  'bots.groups.remoteMayAnswer': '可能仍会在 {{computer}} 上回答'
}

function translator(catalog: Record<string, string>) {
  return (key: string, fallback: string, values?: Record<string, unknown>): string =>
    englishTranslate(key, catalog[key] ?? fallback, values)
}

function remoteAsk(state: BotGroupRemoteAsk['state']): BotGroupRemoteAsk {
  return {
    environmentId: 'environment',
    botId: 'bot',
    chatSessionId: 'chat',
    computer: 'Studio',
    joinedAfter: 0,
    name: 'Scout',
    avatar: null,
    agent: 'claude',
    requestId: 'request',
    state,
    error: "Couldn't reach Studio. It is asleep. Post again to retry.",
    failure: {
      code: 'groupRemoteUnreachableRetry',
      params: { host: 'Studio', detail: 'It is asleep.' }
    }
  }
}

describe('botGroupRemoteAskLines', () => {
  it('adds no period after a Chinese reason, whose copy drops the final stop', () => {
    expect(botGroupRemoteAskLines(remoteAsk('failed'), translator(CHINESE)).detail).toBe(
      '无法连接 Studio。It is asleep. 重新发布即可重试'
    )
    expect(botGroupRemoteAskLines(remoteAsk('unknown'), translator(CHINESE)).detail).toBe(
      '可能仍会在 Studio 上回答。无法连接 Studio。It is asleep. 重新发布即可重试'
    )
  })

  it('runs a Japanese reason on after the line that says the bot may still answer', () => {
    expect(botGroupRemoteAskLines(remoteAsk('unknown'), translator(JAPANESE)).detail).toBe(
      'Studio 上でまだ回答する可能性があります。Studio に接続できませんでした。It is asleep. もう一度投稿すると再試行します。'
    )
  })

  it('adds no ASCII period after a Japanese reason ending in an iteration mark', () => {
    const catalog = { 'bots.failures.groupRemoteUnreachableRetry': '{{host}} は参加者の人々' }
    expect(botGroupRemoteAskLines(remoteAsk('failed'), translator(catalog)).detail).toBe(
      'Studio は参加者の人々'
    )
  })
})
