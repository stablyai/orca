import type { NativeChatTaskList, NativeChatTaskStatus } from './native-chat-task-list'

const CHECKLIST_LINE = /^- \[([ xX~])\] (.+)$/
const LINE_BREAK = /\r?\n/
const MARK_STATUS: Record<string, NativeChatTaskStatus> = {
  ' ': 'pending',
  x: 'completed',
  X: 'completed',
  '~': 'in_progress'
}
const ORDERED_LIST_START = /^(\d{1,9})([.)](?:\s|$))/
// Chat math reads `\[` as display math, so a definition escapes its closing bracket instead.
const LINK_DEFINITION_START = /^(\[[^\]]+)(\]:)/
const BLOCK_STARTS = [
  /^#{1,6}(?:\s|$)/,
  /^>/,
  /^[-+*](?:\s|$)/,
  /^([-*_])(?:\s*\1){2,}\s*$/,
  /^(?:`{3,}|~{3,})/,
  /^\$\$(?!.*\$\$)/
]

/** A plan document of checklist lines only, as ACP plans are written, read as a task list; any prose keeps it markdown. */
export function planDocumentChecklist(text: string): NativeChatTaskList | null {
  const tasks: NativeChatTaskList['tasks'] = []
  for (const line of text.split(LINE_BREAK)) {
    if (!line.trim()) {
      continue
    }
    const match = CHECKLIST_LINE.exec(line)
    if (!match) {
      return null
    }
    tasks.push({ content: match[2]!, status: MARK_STATUS[match[1]!]! })
  }
  return tasks.length > 0 ? { tasks } : null
}

/** A step label is paragraph text inside its task item; parsed alone, a leading block marker is escaped so it stays text. */
export function planStepLabelMarkdown(label: string): string {
  const text = label.trimStart()
  for (const pattern of [ORDERED_LIST_START, LINK_DEFINITION_START]) {
    if (pattern.test(text)) {
      return text.replace(pattern, '$1\\$2')
    }
  }
  return BLOCK_STARTS.some((pattern) => pattern.test(text)) ? `\\${text}` : text
}
