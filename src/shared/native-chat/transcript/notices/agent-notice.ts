import { asPlainRecord } from '../../../validation/plain-record'
import { sliceAtCodeUnitLimit } from '../../../text/surrogate-safe-text-slice'
import type { NativeChatTextBlock } from '../../native-chat-types'

export const AGENT_NOTICE_PRESENTATION = 'agent-notice'
export const AGENT_NOTICE_FRAME_KIND = 'notice'

const MAX_TITLE_CHARS = 1_024
const MAX_DESCRIPTION_CHARS = 4_096

/** Something an agent tells the person that is no part of its reply. */
export type AgentNotice = { title: string; description?: string; problem: boolean }

function text(value: unknown, max: number): string {
  return typeof value === 'string' ? sliceAtCodeUnitLimit(value.trim(), max) : ''
}

export function readAgentNotice(value: unknown): AgentNotice | null {
  const notice = asPlainRecord(value)
  const title = text(notice?.title, MAX_TITLE_CHARS)
  if (!title) {
    return null
  }
  const description = text(notice?.description, MAX_DESCRIPTION_CHARS)
  return {
    title,
    ...(description ? { description } : {}),
    problem: notice?.severity === 'warning' || notice?.severity === 'error'
  }
}

/** The notice a saved row carries; its text alone where the frame was cut. */
export function readAgentNoticeBlock(block: NativeChatTextBlock): AgentNotice {
  try {
    const notice = readAgentNotice(JSON.parse(block.providerFrame?.payload.head ?? 'null'))
    if (notice) {
      return notice
    }
  } catch {
    // A cut frame is no JSON.
  }
  return { title: block.text, problem: false }
}
