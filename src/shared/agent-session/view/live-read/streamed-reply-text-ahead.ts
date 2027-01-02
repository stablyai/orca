import type { AgentJournalRenderItem } from '../../journal/agent-session-journal-types'
import type { NativeChatMessage } from '../../../native-chat/native-chat-types'
import { sameNativeChatRowPlacement } from '../../../native-chat/transcript/native-chat-transcript-projection'
import { rowsBesideStreamedText } from '../structured-agent-session-streamed-text-rows'
import type {
  StructuredAgentHostClock,
  StructuredAgentSessionState
} from './structured-agent-session-reducer'

type ProjectRows = (items: readonly AgentJournalRenderItem[]) => readonly NativeChatMessage[]

/** Clock drift the running clocks show; anything less is delivery jitter. */
const HELD_CLOCK_DRIFT_MS = 1000

export function sameFields<T extends object>(
  held: T,
  next: T,
  except: ReadonlySet<string>
): boolean {
  const same = (key: string): boolean =>
    except.has(key) || Object.is(Reflect.get(held, key), Reflect.get(next, key))
  return Object.keys(next).every(same) && Object.keys(held).every(same)
}

function sameClock(
  held: StructuredAgentHostClock | undefined,
  next: StructuredAgentHostClock | undefined
): boolean {
  if (!held || !next) {
    return held === next
  }
  const drift = next.receivedAt - next.hostNow - (held.receivedAt - held.hostNow)
  return Math.abs(drift) < HELD_CLOCK_DRIFT_MS
}

function hasWords(row: NativeChatMessage): boolean {
  return row.blocks.some((block) => block.type === 'text' && block.text.trim() !== '')
}

/** A reply's first words, or a card it turns into, change more than its own text. */
function drawsSameRow(
  held: AgentJournalRenderItem,
  next: AgentJournalRenderItem,
  project: ProjectRows
): boolean {
  const [before] = project([held])
  const [after] = project([next])
  if (!before || !after) {
    return before === after
  }
  return (
    (after.role === 'assistant' || after.role === 'reasoning') &&
    before.blocks.length === after.blocks.length &&
    hasWords(before) === hasWords(after) &&
    sameNativeChatRowPlacement(before, after)
  )
}

const STREAMED_FIELDS = new Set(['items', 'cursor', 'hostClock'])

/** Whether `next` is `held` with only reply text grown, so a view that leaves that text to its
 *  transcript has nothing to redraw. `project` turns rows into what that transcript draws. */
export function onlyReplyTextAhead(
  held: StructuredAgentSessionState,
  next: StructuredAgentSessionState,
  project: ProjectRows
): boolean {
  return (
    rowsBesideStreamedText(held.items) === rowsBesideStreamedText(next.items) &&
    held.cursor?.epoch === next.cursor?.epoch &&
    sameClock(held.hostClock, next.hostClock) &&
    sameFields(held, next, STREAMED_FIELDS) &&
    next.items.every((item, index) => {
      const before = held.items[index]
      return item === before || (before !== undefined && drawsSameRow(before, item, project))
    })
  )
}
