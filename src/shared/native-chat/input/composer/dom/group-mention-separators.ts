import { Extension } from '@tiptap/core'
import type { Node } from '@tiptap/pm/model'
import { isHistoryTransaction } from '@tiptap/pm/history'
import { Plugin, TextSelection } from '@tiptap/pm/state'
import { ReplaceStep } from '@tiptap/pm/transform'
import { Decoration, DecorationSet } from '@tiptap/pm/view'
import type { FindCodeBlocks } from '../../../../bots/groups/bot-group-mention-prose'
import {
  changesParagraphBreak,
  groupAddresses,
  type GroupMentionMembers,
  removedGroupMentionSpaces
} from '../../../../bots/groups/bot-group-mention-spaces'
import type { createPromptTextMapping } from './prompt-text'

const COMPACT = { style: 'tab-size: 1' }
const LEADING_TAB = /^ {0,3}\t/

// A pill is nonblank even when the paragraph has no text node.
const lineStart = (line: Node) => line.firstChild?.text ?? (line.childCount ? '\ufffc' : '')

// Restore the space in the same undo step as its name, never while loading a draft.
export function groupMentionSeparators(
  {
    promptText,
    promptTextPositions
  }: Pick<ReturnType<typeof createPromptTextMapping>, 'promptText' | 'promptTextPositions'>,
  syncMeta: string,
  findCodeBlocks: FindCodeBlocks,
  members?: () => GroupMentionMembers | undefined
) {
  const restore = (doc: Node) => {
    const text = promptText(doc)
    if (!text.includes('\t') || !text.includes('@')) {
      return DecorationSet.empty
    }
    const tabs: number[] = []
    for (const { end } of groupAddresses(text, findCodeBlocks, members?.())) {
      if (end !== undefined && text[end] === '\t') {
        tabs.push(end)
      }
    }
    const positions = promptTextPositions(doc, tabs, 'after')
    return DecorationSet.create(
      doc,
      positions.map((at) => Decoration.inline(at, at + 1, COMPACT))
    )
  }

  return Extension.create({
    name: 'groupMentionSeparators',
    addProseMirrorPlugins() {
      return [
        new Plugin<DecorationSet>({
          state: {
            init: (_, state) => restore(state.doc),
            apply(tr, picks) {
              if (!tr.docChanged) {
                return picks
              }
              if (
                tr.getMeta(syncMeta) ||
                tr.getMeta('uiEvent') === 'paste' ||
                isHistoryTransaction(tr)
              ) {
                return restore(tr.doc)
              }
              const mapped = picks.map(tr.mapping, tr.doc)
              const { $from } = tr.selection
              // Compact a newly inserted pick, leaving pasted code and tables alone.
              const text = $from.nodeBefore?.text
              if (
                tr.getMeta('uiEvent') ||
                !text?.endsWith('\t') ||
                !/(?:^|\s)@[^\t\n`]{1,64}\t$/u.test(text.slice(-67)) ||
                !tr.mapping.invert().mapResult($from.pos, -1).deleted
              ) {
                return mapped
              }
              return mapped.add(tr.doc, [Decoration.inline($from.pos - 1, $from.pos, COMPACT)])
            }
          },
          props: {
            decorations(state) {
              return this.getState(state)
            }
          },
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
              const point = doc.resolve(end)
              const adjacent =
                point.parentOffset <= 3 && LEADING_TAB.test(point.nodeAfter?.text ?? '')
              if (!adjacent && point.nodeBefore?.type.name !== 'hardBreak') {
                const below = doc.maybeChild(point.index(0) + 1)
                if (!below) {
                  continue
                }
                const prior = edit.docs[i].resolve(step.to).parent
                const adjacentLine = !below.childCount || LEADING_TAB.test(lineStart(below))
                if (
                  !changesParagraphBreak(lineStart(prior), lineStart(point.parent), adjacentLine)
                ) {
                  continue
                }
              }
              const caret = promptText(doc, 0, end).length
              const change = removedGroupMentionSpaces(
                promptText(edit.docs[i]),
                promptText(doc),
                caret,
                findCodeBlocks,
                members?.()
              )
              if (!change) {
                continue
              }
              const { spaces, caretOffset } = change
              const positions = promptTextPositions(
                doc,
                spaces.map((s) => s.from),
                'after'
              )
              const mapping = edit.mapping.slice(i + 1)
              const tr = state.tr
              for (let j = spaces.length - 1; j >= 0; j--) {
                const start = mapping.map(positions[j])
                const size = spaces[j].to - spaces[j].from
                const marker = state.doc.resolve(start).nodeAfter?.text
                if (marker?.startsWith(size === 1 ? '\t' : ' \t')) {
                  tr.insertText(' ', start, start + size)
                }
              }
              if (tr.docChanged) {
                const mappedEnd = mapping.map(end)
                return state.selection.empty && state.selection.from === mappedEnd
                  ? tr.setSelection(TextSelection.create(tr.doc, mappedEnd + caretOffset))
                  : tr
              }
            }
            return null
          }
        })
      ]
    }
  })
}
