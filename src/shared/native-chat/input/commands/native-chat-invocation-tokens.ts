// Finds the `/command` and skill tokens in a sent message, for desktop and phone to chip.
// Imports nothing: every phone page that draws Markdown loads it, and the agent catalogs must not follow.

/** A parsed markdown node, as much of mdast as this reads. */
type MarkdownNode = { type: string; value?: string; data?: unknown; children?: MarkdownNode[] }

export type NativeChatInvocations = {
  skillPrefix: '/' | '$'
  /** Skill tokens the chat knows, prefix included. */
  skillTokens: ReadonlySet<string>
}

/** Before a chat's skills are known, only a leading `/name` counts. */
export const LEADING_COMMANDS_ONLY: NativeChatInvocations = {
  skillPrefix: '/',
  skillTokens: new Set()
}

// CJK text needs no space around a name. The same set as MID_PROMPT_SLASH_TRIGGER.
const CJK_WORD = String.raw`\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\u30fc`
const CJK_MARK = String.raw`\uff0c\u3002\uff01\uff1f\u3001\uff1a\uff1b\uff08\uff09\u3010\u3011\u300a\u300b\u300c\u300d\u300e\u300f\u201c\u201d\u2018\u2019\u2026\u2014`
const MID_WORD = String.raw`[^\s${CJK_WORD}${CJK_MARK}]`
const ENDS_MID_WORD = new RegExp(`${MID_WORD}$`, 'u')
// Bounded, so a long pasted run can't make the scan backtrack far.
const TOKEN = new RegExp(String.raw`(?<!${MID_WORD})[/$][\p{L}\p{N}_][\p{L}\p{N}_:.-]{0,199}`, 'gu')
const NAME_END = new RegExp(String.raw`^$|[\s,;!?)${CJK_MARK}]`, 'u')
const GLUED_WORD = new RegExp(String.raw`^[.:]*[${CJK_WORD}]`, 'u')
const COMMAND_NAME = /^\/\p{L}/u
// Lowercase, so a message opening with `$PATH` stays plain.
const DOLLAR_SKILL_NAME = /^\$\p{Ll}/u
const SKIPPED = new Set(['link', 'linkReference'])
const TEXT_BLOCKS = new Set(['paragraph', 'heading', 'tableCell'])
// Desktop wraps a text run in this once it links a file path inside.
const FILE_TEXT = 'nativeChatFileText'

function leadingText(tree: MarkdownNode): MarkdownNode | undefined {
  const first = tree.children?.[0]
  let leading = first?.type === 'paragraph' ? first.children?.[0] : undefined
  while (leading?.type === FILE_TEXT) {
    leading = leading.children?.[0]
  }
  return leading
}

function isInvocation(token: string, leads: boolean, known: NativeChatInvocations): boolean {
  return (
    known.skillTokens.has(token) ||
    (leads &&
      (COMMAND_NAME.test(token) || (known.skillPrefix === '$' && DOLLAR_SKILL_NAME.test(token))))
  )
}

/** The known skill a run starts with when CJK words follow it unspaced; the longest, if several. */
function skillBeforeCjk(run: string, known: NativeChatInvocations): string | undefined {
  for (let end = run.length - 1; end > 1; end--) {
    const token = run.slice(0, end)
    if (known.skillTokens.has(token) && GLUED_WORD.test(run.slice(end))) {
      return token
    }
  }
  return undefined
}

function invocationNodes(
  value: string,
  { leads, joined }: { leads: boolean; joined: boolean },
  known: NativeChatInvocations,
  chip: (text: string) => MarkdownNode
): MarkdownNode[] | null {
  const nodes: MarkdownNode[] = []
  let last = 0
  for (const match of value.matchAll(TOKEN)) {
    const start = match.index
    const [run] = match
    const next = value.charAt(start + run.length)
    // A sentence's own full stop or colon is not part of the name.
    const name = NAME_END.test(next) ? run.replace(/[.:]+$/, '') : ''
    const token = known.skillTokens.has(name) ? name : (skillBeforeCjk(run, known) ?? name)
    if ((joined && start === 0) || !isInvocation(token, leads && start === 0, known)) {
      continue
    }
    if (start > last) {
      nodes.push({ type: 'text', value: value.slice(last, start) })
    }
    nodes.push(chip(token))
    last = start + token.length
  }
  if (last === 0) {
    return null
  }
  if (last < value.length) {
    nodes.push({ type: 'text', value: value.slice(last) })
  }
  return nodes
}

/** Chips a message's leading command and its known skills. Runs on the parsed tree, so code, links
 *  and math keep theirs as written. */
export function showNativeChatInvocations(
  tree: MarkdownNode,
  known: NativeChatInvocations,
  chip: (text: string) => MarkdownNode
): void {
  const leading = leadingText(tree)
  // Whether the inline content so far ends mid-word, as in `**src**/name`.
  let joined = false
  const visit = (node: MarkdownNode): void => {
    if (TEXT_BLOCKS.has(node.type)) {
      joined = false
    }
    node.children = node.children?.flatMap((child) => {
      if (child.type === 'text' && child.value !== undefined && !child.data) {
        const at = { leads: child === leading, joined }
        joined = ENDS_MID_WORD.test(child.value)
        return invocationNodes(child.value, at, known, chip) ?? [child]
      }
      if (child.children && !SKIPPED.has(child.type)) {
        visit(child)
      } else {
        joined = child.type !== 'break'
      }
      return [child]
    })
  }
  visit(tree)
}
