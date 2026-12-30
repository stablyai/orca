// What a subagent roster entry says under its name, shared by desktop and mobile.

import { englishTranslate, type CopyTranslate } from '../../../i18n/english-translate'
import { formatAgentToolPreviewLine } from '../../../agent-status/presentation/agent-tool-preview'
import { createMarkdownCodeSpanScanner } from '../../../markdown/markdown-code-span-scanner'
import { createMarkdownFenceTracker } from '../../../markdown/markdown-fence-scanner'
import { stripInlineMarkdown } from '../../../markdown/markdown-plain-inline'
import { claudeListedModelLabel } from '../../../agent-session/options/model-catalog/claude-model-list-probe'
import {
  nativeChatSessionChoiceShortLabel,
  type NativeChatSessionOptionSay
} from '../../input/session-options/native-chat-session-option-labels'
import type { NativeChatSubagentEntry } from '../../native-chat-types'
import { MAX_TOOL_PREVIEW_LENGTH } from '../../tools/native-chat-tool-preview-prefix'
import { normalizeSubagentState } from './native-chat-subagent-summary'

/** While it works: the tool it runs, else what it last said. Once settled: what it said last, its result. */
export function subagentEntryDetail(entry: NativeChatSubagentEntry): string | null {
  const working = normalizeSubagentState(entry.state) === 'working'
  const operation =
    working && entry.operation
      ? formatAgentToolPreviewLine(
          { toolName: entry.operation.toolName, toolInput: entry.operation.input },
          false,
          true
        )
      : ''
  // Lines become separate clauses, so list items don't run together on one row.
  const text =
    operation ||
    subagentMessageText(entry.lastMessage ?? '')
      .replace(/:\s*\n\s*/g, ': ')
      .replace(/\s*\n\s*/g, ' · ')
      .replace(/\s+/g, ' ')
  return text || null
}

/** What the subagent said, without the markdown marks a plain row or preview can't render. */
export function subagentMessageText(
  markdown: string,
  firstSentence?: (text: string, restore?: (value: string) => string) => string
): string {
  const { masked, restore } = maskCode(markdown)
  const unmarked = masked
    // An address with no spaces may hold escaped parentheses or one balanced level, as in
    // app/(marketing)/page.tsx; any other ends at its first `)`.
    .replace(/!?\[([^[\]]*)\]\((?:(?:[^()\\\s]|\\.|\((?:[^()\\\s]|\\.)*\))*|[^)]*)\)/g, '$1')
    .replace(/^\s{0,3}(?:#{1,6}\s+|>\s?|[-*+]\s+)/gm, '')
    // Line separators keep the breaks, which stripInlineMarkdown would turn into spaces.
    .replace(/\n/g, '\u2028')
  const plain = stripInlineMarkdown(unmarked).replace(/\u2028/g, '\n')
  if (!firstSentence) {
    return restore(plain).trim()
  }
  const report = restore(plain, true)
  const cut = firstSentence(report, restore)
  const preview = restore(cut).trim()
  // Do not hide the only sentence end in a long report or one made entirely of code.
  return cut !== preview && (preview.length > MAX_TOOL_PREVIEW_LENGTH || !/\p{L}/u.test(report))
    ? firstSentence(preview)
    : preview
}

// Code is literal, so each fenced line and span becomes an opaque token the stripping passes cannot touch.
function maskCode(markdown: string): {
  masked: string
  restore: (value: string, keepInline?: boolean) => string
} {
  let sentinelCode = 0xe000
  while (markdown.includes(String.fromCharCode(sentinelCode))) {
    sentinelCode += 1
  }
  const sentinel = String.fromCharCode(sentinelCode)
  const contents: string[] = []
  const mask = (code: string): string => `${sentinel}${contents.push(code) - 1}${sentinel}`
  const fences = createMarkdownFenceTracker()
  let fenceIndent = 0
  const text = markdown
    .split('\n')
    .map((line) => {
      const indent = line.length - line.trimStart().length
      if (!fences.insideFence) {
        fenceIndent = indent
      }
      // Only indent past the opener's makes a delimiter code: a list indents its whole fence.
      const unindented = line.slice(Math.min(indent, fenceIndent)).trimEnd()
      return fences.consume(unindented) ? '' : fences.insideFence ? mask(line) : line
    })
    .join('\n')
  const fencedLines = contents.length
  const spans = createMarkdownCodeSpanScanner(text)
  const backtickRuns = /`+/g
  let masked = ''
  let cursor = 0
  for (let run = backtickRuns.exec(text); run; run = backtickRuns.exec(text)) {
    const end = spans.findSpanEnd(run.index)
    if (end === null) {
      continue
    }
    let closerStart = end
    while (text[closerStart - 1] === '`') {
      closerStart -= 1
    }
    masked += text.slice(cursor, run.index) + mask(text.slice(backtickRuns.lastIndex, closerStart))
    cursor = end
    backtickRuns.lastIndex = end
  }
  if (!contents.length) {
    return { masked: text, restore: (value) => value }
  }
  const token = new RegExp(`${sentinel}(\\d+)${sentinel}`, 'g')
  return {
    masked: masked + text.slice(cursor),
    restore: (value, keepInline) =>
      value.replace(token, (part, at: string) => {
        const index = Number(at)
        const code = contents[index]
        const inline = keepInline && index >= fencedLines
        return inline && code.length <= MAX_TOOL_PREVIEW_LENGTH && !code.includes('\n')
          ? part
          : code
      })
  }
}

/** The task's own name: empty when the host had none and wrote its `subagent` placeholder, whose ordinal stays. */
export function subagentGivenName(label: string): string {
  return label
    .trim()
    .replace(/^subagent(?=\s+\d+$|$)/i, '')
    .trim()
}

/** `claude-opus-5-5` reads as `Opus 5.5`, `gpt-5.5` as `GPT-5.5`: the chat already names the provider. */
export function subagentModelLabel(model: string): string {
  return claudeListedModelLabel(model.trim()).replace(/^GPT (\d)/, 'GPT-$1')
}

/** `general-purpose` reads as `General purpose`; Codex's bare `default` role says nothing. */
export function subagentRoleLabel(
  agentType: string | undefined,
  t: CopyTranslate = englishTranslate
): string | null {
  const words = agentType?.replace(/[-_]+/g, ' ').trim()
  if (!words || words === 'default') {
    return null
  }
  if (words === 'general purpose' || words === 'General purpose') {
    return t('components.native-chat.subagents.role.generalPurpose', 'General purpose')
  }
  return words.charAt(0).toUpperCase() + words.slice(1)
}

/** `Opus 5.5 · High`, from whichever the provider reported. */
export function subagentEntryRunsOn(
  entry: Pick<NativeChatSubagentEntry, 'model' | 'effort'>,
  say: NativeChatSessionOptionSay
): string | null {
  const model = entry.model?.trim() ? subagentModelLabel(entry.model) : null
  const effort = entry.effort?.trim()
    ? nativeChatSessionChoiceShortLabel({ value: entry.effort, label: entry.effort }, say, 'effort')
    : null
  const parts = [model, effort].filter((part): part is string => part !== null)
  return parts.length > 0 ? parts.join(' · ') : null
}
