import type { Bot } from '../../bot-types'
import { botHomeOfSession } from './bot-home-of'

type RecoveryBot = Pick<Bot, 'chatSessionId' | 'shares'> & Partial<Pick<Bot, 'shareViewer'>>

/** A provider safety stop in a Home Chat is the one failure where starting a fresh Home is the recovery. */
export function isBotHomeSafetyStop(
  bot: RecoveryBot | null,
  sessionId: string | null,
  failureKind: string | undefined
): boolean {
  return (
    failureKind === 'providerSafetyStopped' &&
    bot !== null &&
    sessionId !== null &&
    botHomeOfSession(bot, sessionId) !== null
  )
}
