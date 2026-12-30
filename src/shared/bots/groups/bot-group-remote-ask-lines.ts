// What a group post's question to a bot on a paired computer says: a short status beside the bot's
// name, a sentence under it while no answer came, and the shortened note; desktop and phone say it here.
import type { BotGroupRemoteAsk } from './bot-group-schema'
import { botCodedText } from '../core/bot-failure-copy'
import { endsInCjkText, joinSentences } from '../../text/sentence-joining'

type Translate = (key: string, fallback: string, values?: Record<string, unknown>) => string

// Why: ja/zh-Hant reasons end in 。 and zh ones drop it; a CJK name inside an English reason still gets the ".".
/** A reason as a sentence, so the line under it can follow. */
function sentence(text: string): string {
  const trimmed = text.trim()
  return trimmed === '' || /[.!?…]$/.test(trimmed) || endsInCjkText(trimmed)
    ? trimmed
    : `${trimmed}.`
}

export function botGroupRemoteAskLines(
  ask: BotGroupRemoteAsk,
  t: Translate
): {
  /** Its answer once that computer sent one. */
  answer: string | null
  status: string
  /** The status is a problem: not sent, or delivery unknown. */
  problem: boolean
  detail: string | null
  /** Said under an answer this computer shortened. */
  shortened: string | null
} {
  const values = { bot: ask.name, computer: ask.computer }
  const error = ask.error ? botCodedText(ask.error, ask.failure, t) : ''
  const answer = ask.reply?.kind === 'answer' ? ask.reply.text : null
  const status =
    answer !== null
      ? t('bots.groups.remoteReplied', 'Replied on {{computer}}', values)
      : ask.reply?.kind === 'notice'
        ? t('bots.groups.remoteNotice', "Didn't answer on {{computer}}", values)
        : ask.state === 'failed'
          ? t('bots.groups.remoteNotSent', 'Not sent to {{computer}}', values)
          : ask.state === 'unknown'
            ? t('bots.groups.remoteUnknown', 'Delivery unknown')
            : ask.stopped
              ? t('bots.groups.remoteStopped', 'Stopped here')
              : ask.state === 'sending'
                ? t('bots.groups.remoteSending', 'Asking on {{computer}}…', values)
                : t('bots.groups.remoteAsked', 'Asked on {{computer}}', values)
  const mayAnswer = t('bots.groups.remoteMayAnswer', 'May still answer on {{computer}}.', values)
  const detail =
    answer !== null || ask.reply?.kind === 'notice'
      ? null
      : ask.state === 'failed'
        ? sentence(error)
        : ask.state === 'unknown'
          ? joinSentences([mayAnswer, sentence(error)])
          : ask.stopped
            ? mayAnswer
            : null
  const imageWarning =
    ask.imageDelivery === 'omitted'
      ? t(
          'bots.groups.remoteImagesOmitted',
          'Images not sent. This connection does not support group images. Update Orca or attach them in the bot’s own chat.'
        )
      : ask.imageDelivery === 'unconfirmed' &&
          (ask.state === 'unknown' || ask.state === 'sent') &&
          !(detail && ask.error && ask.failure?.code === 'groupRemoteImageReceiptMissing')
        ? t('bots.groups.remoteImagesUnknown', 'Image delivery unconfirmed.')
        : null
  return {
    answer,
    status,
    problem:
      imageWarning !== null ||
      (answer === null && (ask.state === 'failed' || ask.state === 'unknown')),
    detail: imageWarning ? [detail, imageWarning].filter(Boolean).join(' ') : detail,
    shortened:
      ask.reply?.kind === 'answer' && ask.reply.truncated
        ? t('bots.groups.remoteShortened', 'Shortened. Full answer is on {{computer}}.', values)
        : null
  }
}
