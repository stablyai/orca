import type { NativeChatMessage } from '../../native-chat-types'
import type { AsyncQuestionContributor } from '../native-chat-ask'

export type SeenAsyncQuestions = { sourceKey: string; ids: Set<string>; oldestRowId?: string }

/** The words of questions asked since the last look, to be read out once. The first look at a chat
 *  only records what already waits, and so does an older page, so opening, reloading or scrolling
 *  back reads nothing out. */
export function takeNewAsyncQuestions(
  seen: { current: SeenAsyncQuestions | null },
  sourceKey: string,
  contributors: readonly AsyncQuestionContributor[],
  messages: readonly Pick<NativeChatMessage, 'id'>[]
): string {
  const before = seen.current?.sourceKey === sourceKey ? seen.current : null
  const ids = before?.ids ?? new Set<string>()
  const olderRowCount = before ? messages.findIndex(({ id }) => id === before.oldestRowId) : -1
  const olderRowIds = new Set(messages.slice(0, Math.max(olderRowCount, 0)).map(({ id }) => id))
  seen.current = { sourceKey, ids, oldestRowId: messages[0]?.id }
  const words: string[] = []
  for (const { sourceRowId, callSlot, questions } of contributors) {
    const id = `${callSlot}:${sourceRowId}`
    if (before && !ids.has(id) && !olderRowIds.has(sourceRowId)) {
      words.push(...questions.map((question) => question.question))
    }
    ids.add(id)
  }
  return words.join('\n')
}
