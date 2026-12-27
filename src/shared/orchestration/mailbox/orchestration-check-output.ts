import {
  formatReportFollowUpLine,
  type ReportFollowUpAction
} from './orchestration-report-follow-up'
import { offersReplyHint } from './background-wake-sender'
import { isSenderUnverified, onOneLine, SENDER_NOT_VERIFIED } from './sender-verification'
import {
  formatBotItemReportHint,
  type BotItemReportFact
} from '../../bots/items/bot-item-report-hint'
import { ORCHESTRATION_LEGACY_RUN_ID } from '../orchestration-rpc-contract'
import { escapeTerminalControlCharacters } from '../../terminal/output/terminal-control-character-escape'

export type OrchestrationMessageSummary = {
  id: string
  run_id?: string
  delivery_contract?: 'legacy_direct' | 'current_delivery' | 'audit_only'
  from_handle: string
  to_handle?: string
  subject?: string
  type?: string
  body?: string
  payload?: string | null
  priority?: string
  read?: number
  /** Absent from an older host, which then reads as not verified. */
  sender_unverified?: number
  /** `inbox` only, on a worker's question; `question_told` is why its worker was told to go on. */
  question_status?: 'pending' | 'answered' | 'closed'
  question_told?: 'unanswered' | 'dropped' | null
  follow_up?: ReportFollowUpAction
  /** The open item a finished worker was started for, as the host read it for this check. */
  for_item?: BotItemReportFact
}

export type LegacyCompatibilityResult = {
  recovery?: boolean
  readOnly?: boolean
  ackMessageIds?: string[]
  answerAcknowledgement?: {
    questionId: string
    answerMessageId: string
  }
  currentDelivery?: {
    runId: string
    checkCommand: string
    ackCommand: string
  }
  resumeRequired?: boolean
  resumeCommand?: string
}

export type OrchestrationCheckOutput = {
  messages: OrchestrationMessageSummary[]
  count: number
  formatted?: string
  deliveryId?: string | null
  // Older runtimes omit it and replay the batch until an explicit --ack.
  deliveryAcknowledged?: boolean
  acknowledged?: string | null
  timedOut?: boolean
  cancelled?: boolean
  connectionLost?: boolean
  legacyCompatibility?: LegacyCompatibilityResult
}

export function formatMessageReadOnlyTag(
  message: OrchestrationMessageSummary,
  legacyCompatibilityActive = false
): string {
  return isLegacyReadOnlyMessage(message, legacyCompatibilityActive) ? ' [legacy, read-only]' : ''
}

export function isLegacyReadOnlyMessage(
  message: OrchestrationMessageSummary,
  legacyCompatibilityActive = false
): boolean {
  return (
    message.run_id === ORCHESTRATION_LEGACY_RUN_ID ||
    (message.delivery_contract === 'legacy_direct' && !legacyCompatibilityActive) ||
    message.delivery_contract === 'audit_only'
  )
}

/** Raw rows for JSON output, each unverified one saying so in words. */
export function withSenderCheck<T extends { sender_unverified?: number }>(
  messages: T[]
): (T & { senderCheck?: string })[] {
  return messages.map((message) =>
    isSenderUnverified(message) ? { ...message, senderCheck: SENDER_NOT_VERIFIED } : message
  )
}

export function formatOrchestrationCheckText(
  result: OrchestrationCheckOutput,
  checkedTerminal: string
): string {
  const prepared = prepareOrchestrationCheckOutput(
    result,
    checkedTerminal,
    result.formatted !== undefined
  )
  const compatibilityActive = Boolean(
    prepared.legacyCompatibility && !prepared.legacyCompatibility.readOnly
  )
  const legacyHeader = prepared.legacyCompatibility
    ? prepared.legacyCompatibility.readOnly
      ? '[LEGACY READ-ONLY]\n'
      : prepared.legacyCompatibility.recovery
        ? '[LEGACY RECOVERY REPLAY — MAY HAVE BEEN SEEN]\n'
        : '[LEGACY COMPATIBILITY]\n'
    : ''
  const deliveryNotice =
    formatCurrentDeliveryNotice(prepared.legacyCompatibility?.currentDelivery) +
    (prepared.deliveryAcknowledged !== true
      ? formatUnacknowledgedDeliveryNotice(prepared.deliveryId)
      : '')
  if (prepared.formatted) {
    return `${legacyHeader}${prepared.deliveryId ? `Delivery ${prepared.deliveryId}\n` : ''}${prepared.formatted}${deliveryNotice}`
  }
  if (prepared.count === 0) {
    if (prepared.timedOut) {
      return `${legacyHeader}Wait timed out; no messages were consumed.${deliveryNotice}`
    }
    if (prepared.cancelled) {
      const cancelled = prepared.connectionLost
        ? 'Wait cancelled because the connection closed; no messages were consumed.'
        : 'Wait cancelled; no messages were consumed.'
      return `${legacyHeader}${cancelled}${deliveryNotice}`
    }
    const empty = prepared.acknowledged ? `Acknowledged ${prepared.acknowledged}.` : 'No messages.'
    return `${legacyHeader}${empty}${deliveryNotice}`
  }
  // Current hosts acknowledge the batch on read, so plain text must carry every body and payload.
  const rendered = formatLegacyAwareCheckMessages(
    prepared.messages,
    checkedTerminal,
    compatibilityActive
  )
  const output = prepared.deliveryId ? `Delivery ${prepared.deliveryId}\n${rendered}` : rendered
  return `${legacyHeader}${output}${deliveryNotice}`
}

export function formatUnacknowledgedDeliveryNotice(deliveryId: string | null | undefined): string {
  return deliveryId
    ? `\nThis Orca version does not acknowledge batches automatically. After handling every message, rerun this check with --ack ${deliveryId}.`
    : ''
}

export function prepareOrchestrationCheckOutput<T extends OrchestrationCheckOutput>(
  result: T,
  checkedTerminal: string,
  formattedRequested: boolean
): T {
  const compatibilityActive = Boolean(
    result.legacyCompatibility && !result.legacyCompatibility.readOnly
  )
  if (
    !formattedRequested ||
    // An older host's own text carries no mark, so it is written again here.
    !result.messages.some(
      (message) =>
        message.sender_unverified === undefined ||
        isLegacyReadOnlyMessage(message, compatibilityActive)
    )
  ) {
    return result
  }
  return {
    ...result,
    formatted: formatLegacyAwareCheckMessages(
      result.messages,
      checkedTerminal,
      compatibilityActive,
      result.formatted
    )
  }
}

function formatMessagePriorityTag(message: OrchestrationMessageSummary): string {
  return message.priority === 'urgent' ? ' [URGENT]' : message.priority === 'high' ? ' [HIGH]' : ''
}

export function formatSenderTag(message: { sender_unverified?: number }): string {
  return isSenderUnverified(message) ? ` [${SENDER_NOT_VERIFIED}]` : ''
}

function formatQuotedMessageField(label: string, value?: string): string {
  return `[${label}]\n${escapeTerminalControlCharacters(value ?? '')
    .split('\n')
    .map((line) => `  ${line}`)
    .join('\n')}`
}

/** The reply action an older host offers for a question, written from the message's own fields. The
 *  host's text also holds what senders wrote, so only the command name, one of three, is read there. */
function hostSupportedAction(
  message: OrchestrationMessageSummary,
  checkedTerminal: string,
  hostText: string | undefined
): string | undefined {
  if (message.type !== 'question' && message.type !== 'decision_gate') {
    return undefined
  }
  const cliName = hostText
    ?.split('\n')
    .filter((line) => line.includes(` reply --id ${message.id} --from `))
    .map(
      (line) => /^\[Supported action: `(orca(?:-ide|-dev)?) orchestration reply /.exec(line)?.[1]
    )
    .find((name) => name !== undefined)
  if (cliName === undefined) {
    return undefined
  }
  const from = escapeTerminalControlCharacters(onOneLine(message.to_handle ?? checkedTerminal))
  return `[Supported action: \`${cliName} orchestration reply --id ${message.id} --from ${from} --body '...'\`]`
}

function formatLegacyAwareCheckMessages(
  messages: OrchestrationMessageSummary[],
  checkedTerminal: string,
  legacyCompatibilityActive = false,
  hostText?: string
): string {
  return messages
    .map((message) => {
      const legacyReadOnly = isLegacyReadOnlyMessage(message, legacyCompatibilityActive)
      const lines = [
        `${message.id}${formatMessageReadOnlyTag(message, legacyCompatibilityActive)}${formatMessagePriorityTag(message)}${formatSenderTag(message)} [${message.type ?? 'status'}] from=${escapeTerminalControlCharacters(onOneLine(message.from_handle))}`,
        formatQuotedMessageField('subject', message.subject)
      ]
      if (legacyReadOnly) {
        lines.push('[Inspection only: reply and acknowledgment are unavailable.]')
      }
      if (message.body) {
        lines.push(formatQuotedMessageField('body', message.body))
      }
      if (message.payload) {
        lines.push(formatQuotedMessageField('payload', message.payload))
      }
      const hostAction = legacyReadOnly
        ? undefined
        : hostSupportedAction(message, checkedTerminal, hostText)
      if (hostAction) {
        lines.push(hostAction)
      } else if (!legacyReadOnly && message.follow_up) {
        lines.push(`[${formatReportFollowUpLine(message.follow_up)}]`)
      } else if (!legacyReadOnly && offersReplyHint(message.from_handle, message.type)) {
        const replyTarget = message.to_handle ?? checkedTerminal
        const replyFrom =
          replyTarget.startsWith('run:') || replyTarget.startsWith('dispatch:')
            ? ''
            : ` --from ${escapeTerminalControlCharacters(onOneLine(replyTarget))}`
        lines.push(`[Reply: orca orchestration reply --id ${message.id}${replyFrom} --body '...']`)
      }
      if (!legacyReadOnly && message.for_item) {
        lines.push(
          `[${escapeTerminalControlCharacters(formatBotItemReportHint(message.for_item))}]`
        )
      }
      return lines.join('\n')
    })
    .join('\n\n')
}

function formatCurrentDeliveryNotice(
  delivery: LegacyCompatibilityResult['currentDelivery']
): string {
  if (!delivery) {
    return ''
  }
  return (
    `\n[CURRENT RUN MAIL WAITING]\n` +
    `Read: ${delivery.checkCommand}\n` +
    `Then acknowledge the delivery ID it prints: ${delivery.ackCommand}`
  )
}
