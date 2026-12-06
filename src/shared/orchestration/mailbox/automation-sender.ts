/** A sender for a process with no terminal or chat (an automation's precheck, a systemd unit, a detached job).
 *  It is a label, not a login: it names no terminal, chat or mailbox, so it cannot speak as another pane,
 *  and it can only post a status to a bot. */
export const AUTOMATION_SENDER_PREFIX = 'automation:'

const AUTOMATION_SENDER_PATTERN = /^automation:[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/

export function isAutomationSender(from: string | undefined): from is string {
  return from !== undefined && from.toLowerCase().startsWith(AUTOMATION_SENDER_PREFIX)
}

/** Why `automation:<id>` may not send this mail; undefined when it may. Shared by the CLI and the host. */
export function automationSenderRefusal(mail: {
  from: string
  to?: string
  type?: string
  interrupt?: boolean
  on?: string
  onClient?: string
  senderPaneKey?: string
}): string | undefined {
  if (!AUTOMATION_SENDER_PATTERN.test(mail.from)) {
    return (
      `--from ${mail.from} is not a valid automation sender. Use automation:<id> with 1-64 letters, ` +
      'digits, ".", "_" or "-", starting with a letter or digit.'
    )
  }
  if (!mail.to || !mail.to.toLowerCase().startsWith('bot:')) {
    return `--from ${mail.from} has no terminal, so it can only mail a bot: pass --to bot:<name>. Nothing was sent.`
  }
  if ((mail.type ?? 'status') !== 'status') {
    return `--from ${mail.from} has no terminal, so it can only send --type status, not ${mail.type}. Nothing was sent.`
  }
  if (mail.interrupt || mail.on !== undefined || mail.onClient !== undefined) {
    return `--from ${mail.from} has no terminal, so it cannot be combined with --interrupt, --on or --on-client. Nothing was sent.`
  }
  if (mail.senderPaneKey !== undefined) {
    return `--from ${mail.from} names no pane, so it cannot carry a sender pane key. Nothing was sent.`
  }
  return undefined
}
