import type { AsyncQuestionContributor } from '../native-chat-ask'

export type SeenAsyncQuestions = { sourceKey: string; ids: Set<string> }

/** The words of questions asked since the last look, to be read out once. The first look at a chat
 *  only records what already waits, so opening or reloading it reads nothing out. */
export function takeNewAsyncQuestions(
  seen: { current: SeenAsyncQuestions | null },
  sourceKey: string,
  contributors: readonly AsyncQuestionContributor[]
): string {
  const before = seen.current?.sourceKey === sourceKey ? seen.current.ids : null
  const ids = before ?? new Set<string>()
  seen.current = { sourceKey, ids }
  const words: string[] = []
  for (const { sourceRowId, callSlot, questions } of contributors) {
    const id = `${callSlot}:${sourceRowId}`
    if (before && !ids.has(id)) {
      words.push(...questions.map((question) => question.question))
    }
    ids.add(id)
  }
  return words.join('\n')
}
