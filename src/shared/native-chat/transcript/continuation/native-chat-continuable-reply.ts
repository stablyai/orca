import { readAgentSessionFailureFact } from '../../../agent-session/failures/agent-session-failure'
import { latestNativeChatTurnSinceRequest } from './native-chat-orca-stop-cut'

type Scan = Parameters<typeof latestNativeChatTurnSinceRequest>

/** The newest reply, when it ended early in a way the agent can go on from and nothing was sent
 *  since. The host checks the same turn again before it takes the message. */
export function continuableReply(
  items: Scan[0],
  submissions: Scan[1],
  latestTurn: NonNullable<Scan[4]>['latestTurn']
): { turnItemId: string; rowId: string } | null {
  const rows = new Map<string, string>()
  const latest = latestNativeChatTurnSinceRequest(
    items,
    submissions,
    undefined,
    ({ body, itemId, turnScope }) => {
      if (body.kind === 'status' && turnScope?.kind === 'turn') {
        const end = readAgentSessionFailureFact(body.failure)?.replyEnd
        if (end && end !== 'declined') {
          rows.set(turnScope.turnItemId, itemId)
        }
      }
    },
    { latestTurn }
  )
  const turnItemId = latest?.verdict === 'failure' ? latest.turnItem.itemId : undefined
  const rowId = turnItemId && rows.get(turnItemId)
  return turnItemId && rowId ? { turnItemId, rowId } : null
}
