export type ThreadTitleMessage = {
  readonly role: 'user' | 'assistant' | 'system' | 'reasoning'
  readonly text: string
}

const MAX_CONTEXT = 8_000
const MAX_MESSAGE = 2_000
const MIN_LATER_USER_MESSAGE = 160
const OMITTED = '[Earlier content truncated]\n\n'
const TRUNCATED = '\n[Content truncated]\n'

/** Keep head and tail of an oversized message without splitting a surrogate pair. */
export function limitTitleMessage(text: string, budget: number): string {
  if (text.length <= budget) {
    return text
  }
  if (budget <= TRUNCATED.length) {
    return ''
  }
  const available = budget - TRUNCATED.length
  let head = Math.ceil(available / 2)
  let tail = available - head
  const last = text.charCodeAt(head - 1)
  if (last >= 0xd800 && last <= 0xdbff) {
    head -= 1
  }
  const first = text.charCodeAt(text.length - tail)
  if (tail > 0 && first >= 0xdc00 && first <= 0xdfff) {
    tail -= 1
  }
  return `${text.slice(0, head)}${TRUNCATED}${tail > 0 ? text.slice(-tail) : ''}`
}

/**
 * Ported from t3code's formatThreadTitleContext: prioritizes the first user message,
 * splits remaining user budget across later user messages from newest backward so
 * older requests survive, then fills remaining space with recent assistant replies.
 */
export function formatThreadTitleContext(messages: readonly ThreadTitleMessage[]): string {
  const sections = messages.flatMap((message, index) => {
    // Thinking traces dwarf answers without identifying the thread subject.
    if (message.role === 'system' || message.role === 'reasoning') {
      return []
    }
    const text = message.text.trim()
    if (!text) {
      return []
    }
    return [{ index, role: message.role, text, prefix: `${message.role.toUpperCase()}:\n` }]
  })
  if (sections.length === 0) {
    return ''
  }

  const selected = new Map<number, string>()
  let remaining = MAX_CONTEXT - OMITTED.length
  const add = (section: (typeof sections)[number], budget: number): void => {
    if (selected.has(section.index)) {
      return
    }
    const limit = Math.min(budget, remaining) - section.prefix.length - 2
    if (limit <= TRUNCATED.length) {
      return
    }
    const contents = limitTitleMessage(section.text, limit)
    if (!contents) {
      return
    }
    const formatted = section.prefix + contents
    selected.set(section.index, formatted)
    remaining -= formatted.length + 2
  }

  const firstUser = sections.find((section) => section.role === 'user')
  if (firstUser) {
    add(firstUser, MAX_MESSAGE)
  }
  const laterUsers = sections.filter((section) => section.role === 'user' && section !== firstUser)
  // Split the user budget evenly so a long run of detailed requests keeps its oldest ones.
  const share = Math.max(
    MIN_LATER_USER_MESSAGE,
    Math.floor((remaining - 2_000) / Math.max(1, laterUsers.length))
  )
  for (const section of laterUsers.toReversed()) {
    add(section, Math.min(MAX_MESSAGE, share, remaining - 2_000))
  }
  for (const section of sections.toReversed()) {
    if (section.role === 'assistant') {
      add(section, MAX_MESSAGE)
    }
  }
  for (const role of ['user', 'assistant'] as const) {
    for (const section of sections.toReversed()) {
      const previous = selected.get(section.index)
      if (section.role !== role || previous === undefined) {
        continue
      }
      const expanded =
        section.prefix +
        limitTitleMessage(section.text, previous.length + remaining - section.prefix.length)
      remaining -= expanded.length - previous.length
      selected.set(section.index, expanded)
    }
  }

  const retained = sections.filter((section) => selected.has(section.index))
  const truncated = retained.some(
    (section) => selected.get(section.index) !== section.prefix + section.text
  )
  const prefix = truncated || retained.length < sections.length ? OMITTED : ''
  return `${prefix}${retained.map((section) => selected.get(section.index)).join('\n\n')}`
}
