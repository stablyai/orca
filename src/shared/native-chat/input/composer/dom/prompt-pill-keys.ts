import { Extension } from '@tiptap/core'
import { TextSelection } from '@tiptap/pm/state'
import type { EditorView } from '@tiptap/pm/view'

const RIGHT_TO_LEFT = /[\u0590-\u08ff\ufb1d-\ufdff\ufe70-\ufefc]/u

function isRightToLeft(view: EditorView): boolean {
  return (
    RIGHT_TO_LEFT.test(view.state.selection.$from.parent.textContent) ||
    getComputedStyle(view.dom).direction === 'rtl'
  )
}

/** Cross or delete a selectable inline atom in one press. */
export function nativeChatPromptPillKey(
  view: EditorView,
  key: 'Backspace' | 'Delete' | 'ArrowLeft' | 'ArrowRight'
): boolean {
  const { state } = view
  const { selection } = state
  if (view.composing || !selection.empty) {
    return false
  }
  const arrow = key === 'ArrowLeft' || key === 'ArrowRight'
  // Left is forward in right-to-left text; leave arrows there to ProseMirror, which knows that.
  if (arrow && isRightToLeft(view)) {
    return false
  }
  const side = key === 'Backspace' || key === 'ArrowLeft' ? 'before' : 'after'
  const pill = side === 'before' ? selection.$from.nodeBefore : selection.$from.nodeAfter
  if (!pill?.isInline || !pill.isAtom || pill.isText || !pill.type.spec.selectable) {
    return false
  }
  const at = selection.from
  const [from, to] = side === 'before' ? [at - pill.nodeSize, at] : [at, at + pill.nodeSize]
  if (!arrow) {
    view.dispatch(state.tr.delete(from, to).scrollIntoView())
  } else {
    const caret = side === 'before' ? from : to
    view.dispatch(state.tr.setSelection(TextSelection.create(state.doc, caret)).scrollIntoView())
  }
  return true
}

export const NativeChatPromptPillKeys = Extension.create({
  name: 'nativeChatPromptPillKeys',
  // Ahead of the default keymap, whose Backspace and arrows would otherwise run first.
  priority: 1000,
  addKeyboardShortcuts() {
    const run = (key: Parameters<typeof nativeChatPromptPillKey>[1]) => () =>
      nativeChatPromptPillKey(this.editor.view, key)
    return {
      Backspace: run('Backspace'),
      Delete: run('Delete'),
      ArrowLeft: run('ArrowLeft'),
      ArrowRight: run('ArrowRight')
    }
  }
})
