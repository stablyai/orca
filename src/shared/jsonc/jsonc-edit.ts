// Adapted from jsonc-parser (MIT), Copyright (c) Microsoft Corporation. See ./LICENSE.

import { formatWithKeepLines, isEOL } from './jsonc-format'
import { parseTree } from './jsonc-tree-parser'
import { findNodeAtLocation } from './jsonc-tree-queries'
import type { Edit, JSONPath, ModificationOptions, Node, ParseError, Segment } from './jsonc-types'

function applyEdit(text: string, edit: Edit): string {
  return text.slice(0, edit.offset) + edit.content + text.slice(edit.offset + edit.length)
}

function stringifyJsonValue(value: unknown): string {
  const serialized = JSON.stringify(value)
  if (serialized === undefined) {
    throw new Error('Value cannot be serialized to JSON')
  }
  return serialized
}

function withFormatting(text: string, edit: Edit, options: ModificationOptions): Edit[] {
  if (!options.formattingOptions) {
    return [edit]
  }
  let newText = applyEdit(text, edit)
  let begin = edit.offset
  let end = edit.offset + edit.content.length
  if (edit.length === 0 || edit.content.length === 0) {
    while (begin > 0 && !isEOL(newText, begin - 1)) {
      begin--
    }
    while (end < newText.length && !isEOL(newText, end)) {
      end++
    }
  }
  const edits = formatWithKeepLines(
    newText,
    { offset: begin, length: end - begin },
    options.formattingOptions,
    false
  )
  for (let i = edits.length - 1; i >= 0; i--) {
    const fmtEdit = edits[i]!
    begin = Math.min(begin, fmtEdit.offset)
    end = Math.max(end, fmtEdit.offset + fmtEdit.length)
    end += fmtEdit.content.length - fmtEdit.length
  }
  newText = applyEdits(newText, edits)
  const editLength = text.length - (newText.length - end) - begin
  return [{ offset: begin, length: editLength, content: newText.slice(begin, end) }]
}

export function modify(
  text: string,
  originalPath: JSONPath,
  value: unknown,
  options: ModificationOptions
): Edit[] {
  const path = originalPath.slice()
  const errors: ParseError[] = []
  const root = parseTree(text, errors)
  let parent: Node | undefined
  let lastSegment: Segment | undefined
  let nextValue = value

  while (path.length > 0) {
    lastSegment = path.pop()
    parent = findNodeAtLocation(root, path)
    if (parent === undefined && nextValue !== undefined) {
      nextValue = typeof lastSegment === 'string' ? { [lastSegment]: nextValue } : [nextValue]
    } else {
      break
    }
  }

  if (!parent) {
    if (nextValue === undefined) {
      throw new Error('Can not delete in empty document')
    }
    return withFormatting(
      text,
      {
        offset: root ? root.offset : 0,
        length: root ? root.length : 0,
        content: stringifyJsonValue(nextValue)
      },
      options
    )
  }

  if (
    parent.type === 'object' &&
    typeof lastSegment === 'string' &&
    Array.isArray(parent.children)
  ) {
    const existing = findNodeAtLocation(parent, [lastSegment])
    if (existing !== undefined) {
      if (nextValue === undefined) {
        if (!existing.parent) {
          throw new Error('Malformed AST')
        }
        const propertyIndex = parent.children.indexOf(existing.parent)
        let removeBegin: number
        let removeEnd = existing.parent.offset + existing.parent.length
        if (propertyIndex > 0) {
          const previous = parent.children[propertyIndex - 1]!
          removeBegin = previous.offset + previous.length
        } else {
          removeBegin = parent.offset + 1
          if (parent.children.length > 1) {
            removeEnd = parent.children[1]!.offset
          }
        }
        return withFormatting(
          text,
          { offset: removeBegin, length: removeEnd - removeBegin, content: '' },
          options
        )
      }
      return withFormatting(
        text,
        {
          offset: existing.offset,
          length: existing.length,
          content: stringifyJsonValue(nextValue)
        },
        options
      )
    }
    if (nextValue === undefined) {
      return []
    }
    const newProperty = `${JSON.stringify(lastSegment)}: ${stringifyJsonValue(nextValue)}`
    const index = options.getInsertionIndex
      ? options.getInsertionIndex(
          parent.children.map((prop) => String(prop.children?.[0]?.value ?? ''))
        )
      : parent.children.length
    let edit: Edit
    if (index > 0) {
      const previous = parent.children[index - 1]!
      edit = { offset: previous.offset + previous.length, length: 0, content: `,${newProperty}` }
    } else if (parent.children.length === 0) {
      edit = { offset: parent.offset + 1, length: 0, content: newProperty }
    } else {
      edit = { offset: parent.offset + 1, length: 0, content: `${newProperty},` }
    }
    return withFormatting(text, edit, options)
  }

  if (
    parent.type === 'array' &&
    typeof lastSegment === 'number' &&
    Array.isArray(parent.children)
  ) {
    const insertIndex = Math.trunc(lastSegment)
    if (insertIndex !== lastSegment) {
      throw new Error(
        `Can not ${nextValue === undefined ? 'remove' : options.isArrayInsertion ? 'insert' : 'modify'} Array index ${lastSegment} as length is not sufficient`
      )
    }
    if (insertIndex === -1 && nextValue !== undefined) {
      const newProperty = stringifyJsonValue(nextValue)
      const last = parent.children.at(-1)
      const edit: Edit =
        last === undefined
          ? { offset: parent.offset + 1, length: 0, content: newProperty }
          : { offset: last.offset + last.length, length: 0, content: `,${newProperty}` }
      return withFormatting(text, edit, options)
    }
    if (nextValue === undefined && insertIndex >= 0 && insertIndex < parent.children.length) {
      const toRemove = parent.children[insertIndex]!
      let edit: Edit
      if (parent.children.length === 1) {
        edit = { offset: parent.offset + 1, length: parent.length - 2, content: '' }
      } else if (parent.children.length - 1 === insertIndex) {
        const previous = parent.children[insertIndex - 1]!
        const offset = previous.offset + previous.length
        edit = { offset, length: toRemove.offset + toRemove.length - offset, content: '' }
      } else {
        edit = {
          offset: toRemove.offset,
          length: parent.children[insertIndex + 1]!.offset - toRemove.offset,
          content: ''
        }
      }
      return withFormatting(text, edit, options)
    }
    if (nextValue !== undefined && insertIndex >= 0) {
      const newProperty = stringifyJsonValue(nextValue)
      let edit: Edit
      if (!options.isArrayInsertion && parent.children.length > insertIndex) {
        const toModify = parent.children[insertIndex]!
        edit = { offset: toModify.offset, length: toModify.length, content: newProperty }
      } else if (parent.children.length === 0 || insertIndex === 0) {
        edit = {
          offset: parent.offset + 1,
          length: 0,
          content: parent.children.length === 0 ? newProperty : `${newProperty},`
        }
      } else {
        const index = insertIndex > parent.children.length ? parent.children.length : insertIndex
        const previous = parent.children[index - 1]!
        edit = { offset: previous.offset + previous.length, length: 0, content: `,${newProperty}` }
      }
      return withFormatting(text, edit, options)
    }
    throw new Error(
      `Can not ${nextValue === undefined ? 'remove' : options.isArrayInsertion ? 'insert' : 'modify'} Array index ${insertIndex} as length is not sufficient`
    )
  }

  throw new Error(
    `Can not add ${typeof lastSegment !== 'number' ? 'index' : 'property'} to parent of type ${parent.type}`
  )
}

export function applyEdits(text: string, edits: Edit[]): string {
  const count = edits.length
  if (count === 0) {
    return text
  }
  const textLen = text.length
  if (count === 1) {
    const e = edits[0]!
    if (!(e.offset >= 0 && e.length >= 0 && e.offset + e.length <= textLen)) {
      throw new Error('Overlapping edit')
    }
    return applyEdit(text, e)
  }
  const sortedEdits = edits.slice(0).sort((a, b) => {
    const diff = a.offset - b.offset
    return diff === 0 ? a.length - b.length : diff
  })
  const parts: string[] = []
  let cursor = 0
  for (let i = 0; i < count; i++) {
    const e = sortedEdits[i]!
    if (!(e.offset >= cursor && e.length >= 0 && e.offset + e.length <= textLen)) {
      throw new Error('Overlapping edit')
    }
    if (e.offset > cursor) {
      parts.push(text.slice(cursor, e.offset))
    }
    if (e.content.length > 0) {
      parts.push(e.content)
    }
    cursor = e.offset + e.length
  }
  if (cursor < textLen) {
    parts.push(text.slice(cursor))
  }
  return parts.join('')
}
