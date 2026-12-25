import type { Node as ProseMirrorNode } from '@tiptap/pm/model'

export function createPromptTextMapping(promptLeafText: (node: ProseMirrorNode) => string) {
  // Documents are immutable, so a caret move reuses the text read at the last edit.
  const wholeTexts = new WeakMap<ProseMirrorNode, string>()

  function promptText(doc: ProseMirrorNode, from = 0, to = doc.content.size): string {
    const whole = from === 0 && to === doc.content.size
    const known = whole ? wholeTexts.get(doc) : undefined
    if (known !== undefined) {
      return known
    }
    const text = doc.textBetween(from, to, '\n', promptLeafText)
    if (whole) {
      wholeTexts.set(doc, text)
    }
    return text
  }

  function promptTextOffset(doc: ProseMirrorNode, position: number): number {
    const resolved = doc.resolve(position)
    // Paragraph node selections start outside the block; include its preceding newline.
    const to = resolved.parent === doc && resolved.nodeAfter?.isTextblock ? position + 1 : position
    return promptText(doc, 0, to).length
  }

  /** Map carets inside pill tokens to the chosen edge; clamp offsets beyond the document end. */
  function promptTextPosition(
    doc: ProseMirrorNode,
    offset: number,
    side: 'before' | 'after' = 'before'
  ): number {
    let remaining = offset
    let blockStart = 0
    let end = 1
    for (let index = 0; index < doc.childCount; index++) {
      const block = doc.child(index)
      if (index > 0) {
        if (remaining === 0) {
          return end
        }
        remaining--
      }
      let start = blockStart + 1
      for (let child = 0; child < block.childCount; child++) {
        if (remaining === 0) {
          return start
        }
        const node = block.child(child)
        const length = (node.text ?? promptLeafText(node)).length
        if (remaining < length) {
          return node.isText ? start + remaining : side === 'before' ? start : start + node.nodeSize
        }
        remaining -= length
        start += node.nodeSize
      }
      end = start
      blockStart += block.nodeSize
    }
    return end
  }

  return { promptText, promptTextOffset, promptTextPosition }
}
