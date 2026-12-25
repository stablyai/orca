import { Extension } from '@tiptap/core'
import { isHistoryTransaction } from '@tiptap/pm/history'
import { Plugin, TextSelection } from '@tiptap/pm/state'
import { ReplaceStep } from '@tiptap/pm/transform'
import { removedGroupMentionSpace } from '../../../../bots/groups/bot-group-mention-prose'
import type { createPromptTextMapping } from './prompt-text'

// Restore the space in the same undo step as its name, never while loading a draft.
export function groupMentionSeparators(
  {
    promptText,
    promptTextPosition
  }: Pick<ReturnType<typeof createPromptTextMapping>, 'promptText' | 'promptTextPosition'>,
  syncMeta: string
) {
  return Extension.create({
    name: 'groupMentionSeparators',
    addProseMirrorPlugins() {
      return [
        new Plugin({
          appendTransaction: (changes, _previous, state) => {
            const edit = changes.findLast((change) => change.docChanged)
            if (
              !edit ||
              (edit.getMeta('uiEvent') === 'drop' && edit.before.eq(edit.doc)) ||
              changes.some((change) => change.getMeta(syncMeta) || isHistoryTransaction(change))
            ) {
              return null
            }
            // A drag leaves the caret at the drop, away from the deletion.
            for (const [i, step] of edit.steps.entries()) {
              if (!(step instanceof ReplaceStep)) {
                continue
              }
              const doc = edit.docs[i + 1] ?? edit.doc
              const end = step.from + step.slice.size
              const next = doc.resolve(end).nodeAfter
              if (!next || (next.isText && !next.text?.slice(0, 66).includes('\t'))) {
                continue
              }
              const caret = promptText(doc, 0, end).length
              const space = removedGroupMentionSpace(
                promptText(edit.docs[i]),
                promptText(doc),
                caret
              )
              if (!space) {
                continue
              }
              const at = promptTextPosition(doc, caret + space.offset, 'after')
              const start = edit.mapping.slice(i + 1).map(at)
              const marker = state.doc.resolve(start).nodeAfter?.text
              if (!marker?.startsWith(space.size === 1 ? '\t' : ' \t')) {
                continue
              }
              const tr = state.tr.insertText(' ', start, start + space.size)
              return state.selection.empty && state.selection.from === end
                ? tr.setSelection(TextSelection.create(tr.doc, Math.min(start, end)))
                : tr
            }
            return null
          }
        })
      ]
    }
  })
}
