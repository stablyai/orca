import { isClipboardTextWriteTooLargeError } from './clipboard-text'

export const TERMINAL_CLIPBOARD_WRITE_FAILURE_REASONS = [
  'unconfirmed',
  'busy',
  'native',
  'wayland',
  'too-large'
] as const

export type TerminalClipboardWriteFailureReason =
  | (typeof TERMINAL_CLIPBOARD_WRITE_FAILURE_REASONS)[number]
  | 'unknown'

const TERMINAL_CLIPBOARD_WRITE_FAILED_PREFIX = 'Terminal clipboard write failed'
const REASON_TOKEN = /\[reason=([a-z-]+)\]/

/** Only the bounded token crosses IPC; native details stay in the main-process log. */
export function formatTerminalClipboardWriteFailure(
  reason: Exclude<TerminalClipboardWriteFailureReason, 'too-large'>
): string {
  return `${TERMINAL_CLIPBOARD_WRITE_FAILED_PREFIX} [reason=${reason}]`
}

/** Tolerates Electron's "Error invoking remote method …: Error: " wrapper around the main-process message. */
export function readTerminalClipboardWriteFailureReason(
  error: unknown
): TerminalClipboardWriteFailureReason {
  if (isClipboardTextWriteTooLargeError(error)) {
    return 'too-large'
  }
  const message = error instanceof Error ? error.message : typeof error === 'string' ? error : ''
  if (!message.includes(TERMINAL_CLIPBOARD_WRITE_FAILED_PREFIX)) {
    return 'unknown'
  }
  const token = REASON_TOKEN.exec(message)?.[1]
  return TERMINAL_CLIPBOARD_WRITE_FAILURE_REASONS.find((reason) => reason === token) ?? 'unknown'
}
