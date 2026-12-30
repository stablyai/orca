// Apart from the notices' looks: the journal reader needs only this.
import { AGENT_SESSION_RESTART_CONTINUATION_NOTE } from '../../../agent-session/lifecycle/stopping/agent-session-restart-continuation'
import type { NativeChatBlock, NativeChatTextBlock } from '../../native-chat-types'

/** An agent's advisor card (OMP): an aside about the work that ends the reply it directly follows. */
export const NATIVE_CHAT_ADVISOR_PRESENTATION = 'advisor'

/** The block a system row draws as its notice. A system row without one, or an advisor card, reads as a faint aside. */
export function nativeChatNoticeBlock(
  blocks: readonly NativeChatBlock[]
): NativeChatTextBlock | undefined {
  return blocks.find(
    (block): block is NativeChatTextBlock =>
      block.type === 'text' &&
      ((block.presentation !== undefined &&
        block.presentation !== NATIVE_CHAT_ADVISOR_PRESENTATION) ||
        block.tone !== undefined ||
        (block.presentation === undefined &&
          block.text === AGENT_SESSION_RESTART_CONTINUATION_NOTE))
  )
}
