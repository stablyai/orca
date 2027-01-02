import type { AgentJournalMessageItem } from '../journal/agent-session-journal-types'

// oxlint-disable-next-line no-control-regex -- Python str.strip() also consumes U+001C through U+001F.
const COMMAND_SPACE = /[\p{White_Space}\u0085\u001C-\u001F\uFEFF]/u
const LEADING_SPACE = new RegExp(`^${COMMAND_SPACE.source}+`, 'u')

function acpCommandText(body: AgentJournalMessageItem): string {
  const [block] = body.blocks
  return block?.type === 'text' && body.blocks.length === 1
    ? block.text.replace(LEADING_SPACE, '')
    : ''
}

export function acpCommandName(body: AgentJournalMessageItem): string | undefined {
  const text = acpCommandText(body)
  return text.startsWith('/') ? text.slice(1).split(COMMAND_SPACE, 1)[0] : undefined
}

export function acpSteerCommandText(body: AgentJournalMessageItem): string | undefined {
  const text = acpCommandText(body)
  return body.from === undefined && text && !text.startsWith('/') ? text : undefined
}
