import { quotePosixDoubleQuotedUnlessPlain } from '../../shell/launch/shell-argument-quoting'

/** What to do with mail `reply` would refuse: a finished worker's report, or a bot's mail sent to someone
 *  else; or, for status a bot got from another or a bot's answer to a request, that no reply is due.
 *  The runtime decides, every renderer prints it. */
export type ReportFollowUpAction =
  // `active`: the report's task already has a follow-up running, which the send steers.
  | { kind: 'send'; dispatchId: string; active: boolean }
  | { kind: 'worker_start_on'; server: string }
  | { kind: 'worker_start' }
  // New mail to the sender: `chat` names the bot chat that sent it, when `to` is `bot:<name>`.
  | { kind: 'mail_sender'; to: string; chat?: string }
  // `answer`: the message id of a bot's answer to a request; optional so an older CLI still reads it.
  | { kind: 'information'; answer?: string }

type FollowUpCommandAction = Exclude<ReportFollowUpAction, { kind: 'information' }>

export function formatReportFollowUpCommand(action: FollowUpCommandAction, cli = 'orca'): string {
  switch (action.kind) {
    case 'send':
      return `${cli} orchestration send --to dispatch:${action.dispatchId} --subject '...' --body '...'`
    case 'worker_start_on':
      return `${cli} orchestration worker-start --on ${quotePosixDoubleQuotedUnlessPlain(action.server)} --spec '...'`
    case 'worker_start':
      return `${cli} orchestration worker-start --spec '...'`
    case 'mail_sender':
      // Mail to a bot's chat is a request, so it names one of the request types.
      return action.chat
        ? `${cli} orchestration send --to ${quotePosixDoubleQuotedUnlessPlain(action.to)} --chat ${action.chat} --type question --subject '...' --body '...'`
        : `${cli} orchestration send --to ${quotePosixDoubleQuotedUnlessPlain(action.to)} --subject '...' --body '...'`
  }
}

const LOCAL_BOT_MCP_RECIPIENT_RE =
  /^(?:bot:[^\r\n\0]+|orca_session_id:[0-9a-f-]+|dispatch:[A-Za-z0-9._-]+)$/i

function formatNativeBotFollowUpCommand(action: FollowUpCommandAction): string | null {
  if (action.kind === 'send') {
    return `orca_bot_send_message({ to: "dispatch:${action.dispatchId}", type: "handoff", subject: "...", body: "..." })`
  }
  if (action.kind === 'mail_sender' && LOCAL_BOT_MCP_RECIPIENT_RE.test(action.to)) {
    const chatPart = action.chat ? `, chat: "${action.chat}"` : ''
    return `orca_bot_send_message({ to: "${action.to}"${chatPart}, type: "question", subject: "...", body: "..." })`
  }
  return null
}

/** The action line every view prints under a finished task's report, and the refusal repeats. */
export function formatReportFollowUpLine(
  action: ReportFollowUpAction,
  cli = 'orca',
  options?: { nativeBotMcp?: boolean }
): string {
  if (action.kind === 'information') {
    return action.answer
      ? `This answers your request, so don't acknowledge it; reply to ${action.answer} only if it asks you something`
      : 'For your information: there is nothing to answer'
  }
  const command =
    (options?.nativeBotMcp ? formatNativeBotFollowUpCommand(action) : null) ??
    formatReportFollowUpCommand(action, cli)
  switch (action.kind) {
    case 'send':
      return action.active
        ? `Its follow-up ${action.dispatchId} is running; to message it: ${command}`
        : `To give this worker more work: ${command}`
    case 'worker_start_on':
      return `To start more work on ${action.server}: ${command}`
    case 'worker_start':
      return `To start a new worker: ${command}`
    case 'mail_sender':
      return `To answer its sender: ${command}`
  }
}

export function formatReportFollowUpNext(action: ReportFollowUpAction): string {
  return `${formatReportFollowUpLine(action)}.`
}

export function formatFinishedReportReplyRefusal(
  reportDispatchId: string,
  action: ReportFollowUpAction
): string {
  return `The task behind this report (Dispatch ${reportDispatchId}) finished, so a reply would never reach its worker; nothing was sent. ${formatReportFollowUpNext(action)} To just acknowledge the report, do nothing.`
}

export function formatFinishedSenderReplyRefusal(
  senderDispatchId: string,
  action: ReportFollowUpAction
): string {
  return `The worker that sent this message (Dispatch ${senderDispatchId}) has ended and its terminal is gone, so a reply would never reach it; nothing was sent. ${formatReportFollowUpNext(action)}`
}

export function formatNotYoursReplyRefusal(action: ReportFollowUpAction | undefined): string {
  return `That message wasn't sent to you, so a reply to it was refused and nothing was sent.${action ? ` ${formatReportFollowUpNext(action)}` : ''}`
}
