import type { AskAnswerKeyGroup, AskAnswerSelection } from './native-chat-ask-answer'
import type { AskPrompt } from './native-chat-ask-types'

const ENTER = '\r'
const NOTE = '\t'

/** Muse digits only move focus: Enter picks a single-select row or toggles a multi-select one, and
 *  Enter on a note commits its question. Muse adds a "None of the above" row after the options, then
 *  a Submit row on multi-select. Verified against Muse Code 1.5.5. */
export function buildMuseAskAnswerKeys(
  prompt: AskPrompt,
  selections: AskAnswerSelection[]
): AskAnswerKeyGroup[] {
  const groups: AskAnswerKeyGroup[] = []
  let opensReview = prompt.questions.length > 1

  prompt.questions.forEach((question, questionIndex) => {
    const noneOfTheAbove = question.options.length
    const selection = selections[questionIndex]
    const note = (selection?.other ?? '').trim()
    const picked = selection?.indices ?? []
    // Why: Muse answers a skipped question with its first option, so decline it explicitly.
    const rows = picked.length > 0 ? picked : [noneOfTheAbove]
    if (question.multiSelect) {
      opensReview = true
      // A note on its own row selects that row, so only noteless rows need the toggle.
      if (picked.length > 0 || !note) {
        for (const row of rows) {
          groups.push({ raw: String(row + 1) }, { raw: ENTER })
        }
      }
      if (!note) {
        groups.push({ raw: String(noneOfTheAbove + 2) }, { raw: ENTER })
        return
      }
    }
    if (note) {
      opensReview = true
      groups.push({ raw: String(rows.at(-1)! + 1) }, { raw: NOTE }, { text: note }, { raw: ENTER })
      return
    }
    groups.push({ raw: String(rows[0]! + 1) }, { raw: ENTER })
  })

  if (opensReview) {
    groups.push({ raw: ENTER })
  }
  return groups
}
