import {
  BLANK_LINE,
  HEADING_OR_BREAK_LINE,
  INDENTED_CODE
} from '../../markdown/markdown-code-span-scanner'
import { INDENTED_CONTENT_OWNER } from '../../markdown/markdown-indented-code-cursor'
import {
  blankMentionCodeBlocks,
  maskGroupMentionData,
  type FindCodeBlocks
} from './bot-group-mention-prose'
import { mentionStarts } from './bot-group-mention-starts'
import { botGroupMentions } from './bot-group-mentions'

export type GroupMentionMembers = readonly { name: string }[]

export function* groupAddresses(
  text: string,
  findCodeBlocks: FindCodeBlocks,
  members?: GroupMentionMembers,
  removedAt?: number
): Generator<{ start: number; end?: number }> {
  const visible = maskGroupMentionData(text, false, findCodeBlocks)
  // While the roster is loading, prefer an extra space to accidentally addressing the whole room.
  if (!members?.some(({ name }) => name !== 'everyone')) {
    for (const { start, inLink } of mentionStarts(visible)) {
      if (!inLink) {
        yield { start }
      }
    }
    return
  }
  const named = members.map(({ name }) => ({ id: name, name }))
  for (const mention of botGroupMentions(visible, named, [])) {
    // Deleting the name and then the @ can leave a bare separator.
    if (
      mention.match !== 'none' ||
      (mention.start === removedAt && mention.end === mention.start + 1)
    ) {
      yield mention
    }
  }
}

export function changesParagraphBreak(before: string, after: string, adjacent: boolean): boolean {
  // A list can own indented lines past a continuation paragraph.
  return (
    (INDENTED_CONTENT_OWNER.test(before) && !INDENTED_CONTENT_OWNER.test(after)) ||
    (adjacent &&
      (BLANK_LINE.test(before) !== BLANK_LINE.test(after) ||
        INDENTED_CODE.test(before) !== INDENTED_CODE.test(after) ||
        /^ {0,3}(?:`{3,}|~{3,})[ \t]*$/.test(after) ||
        HEADING_OR_BREAK_LINE.test(before) !== HEADING_OR_BREAK_LINE.test(after)))
  )
}

function followingTab(before: string, after: string, caret: number): number {
  const end = after.indexOf('\n', caret)
  if (end === -1) {
    return -1
  }
  const line = (text: string) => {
    const prefix = text.slice(0, end + text.length - after.length)
    return prefix.slice(prefix.lastIndexOf('\n') + 1)
  }
  const next = /^\n(?: *\n)* {0,3}\t/.exec(after.slice(end))
  if (!changesParagraphBreak(line(before), line(after), !!next)) {
    return -1
  }
  const tab = next ?? /\n {0,3}\t/.exec(after.slice(end))
  return tab ? end + tab.index + tab[0].length - 1 : -1
}

// An orphan tab can turn an address into indented code and broadcast the post.
export function removedGroupMentionSpaces(
  before: string,
  after: string,
  caret: number,
  findCodeBlocks: FindCodeBlocks,
  members?: GroupMentionMembers
) {
  const near = /^ {0,3}\t/.exec(after.slice(caret, caret + 4))
  const at = near ? caret + near[0].length - 1 : followingTab(before, after, caret)
  if (at === -1) {
    return null
  }
  const prefix = after.slice(Math.max(0, at - 4), at)
  const removedName = at === caret && prefix.includes('\n') && before[at] === '@'
  if (
    !/(?:^|\n) {0,3}$/u.test(prefix) ||
    (!removedName && !after.includes('@', at + 1)) ||
    !before.endsWith(after.slice(at))
  ) {
    return null
  }
  // Blank indented code blocks only so tabs inside newly opened code fences are never rewritten.
  const indented = blankMentionCodeBlocks(after, findCodeBlocks, true)
  if (!removedName && indented === after) {
    return null
  }
  const shift = before.length - after.length
  const spaces: { from: number; to: number }[] = []
  let caretOffset = 0
  // A single list marker can own several paragraphs. Restore one separator per affected paragraph.
  const lines = /\n(?:([ \t]*)(?=\n)| {0,3}\t)/g
  lines.lastIndex = at + 1
  let next = lines.exec(after)
  let target = at
  let fixed = false
  for (const { start, end } of groupAddresses(
    before,
    findCodeBlocks,
    members,
    removedName ? caret : undefined
  )) {
    const position = start - shift
    const removed = removedName && start === caret && end === at + shift
    if (!removed && (position <= at || indented[position] === '@')) {
      continue
    }
    while (next && next.index < position) {
      if (next[1] !== undefined) {
        fixed = false
        target = -1
      } else if (!near || target < 0) {
        target = lines.lastIndex - 1
      }
      next = lines.exec(after)
    }
    if (target < 0 || fixed) {
      continue
    }
    // Never add a fourth space. Keep a gap before the next address when typing resumes.
    const from = after.endsWith('   ', target) ? target - 1 : target
    if (from < caret && after[target + 1] === '@') {
      caretOffset = -1
    }
    spaces.push({ from, to: target + 1 })
    fixed = true
  }
  return spaces.length ? { spaces, caretOffset } : null
}
