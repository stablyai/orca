import { parseClaudeModelList } from '../../../agent-session/options/model-catalog/claude-model-list-probe'
import { labelFromModelId } from '../../../agent-session/options/model-catalog/model-id-label'
import type { CommitMessageModel, ThinkingLevel } from './commit-message-agent-spec'
import { isWhitespaceCode } from '../../../text/whitespace-code'
import { iterateLines } from '../../../text/line-iteration'
import { stripAnsiControlSequences } from './commit-message-agent-output'

export const BASIC_THINKING_LEVELS: ThinkingLevel[] = [
  { id: 'low', label: 'Low' },
  { id: 'medium', label: 'Medium' },
  { id: 'high', label: 'High' }
]

export const OPENAI_THINKING_LEVELS: ThinkingLevel[] = [
  { id: 'low', label: 'Low' },
  { id: 'medium', label: 'Medium' },
  { id: 'high', label: 'High' },
  { id: 'xhigh', label: 'Extra High' }
]

export const CLAUDE_THINKING_LEVELS: ThinkingLevel[] = [
  { id: 'low', label: 'Low' },
  { id: 'medium', label: 'Medium' },
  { id: 'high', label: 'High' },
  { id: 'xhigh', label: 'Extra High' },
  { id: 'max', label: 'Max' }
]

function uniqueModels(models: CommitMessageModel[]): CommitMessageModel[] {
  const seen = new Set<string>()
  return models.filter((model) => {
    if (!model.id || seen.has(model.id)) {
      return false
    }
    seen.add(model.id)
    return true
  })
}

export function withOpenAiThinking(
  id: string
): Pick<CommitMessageModel, 'thinkingLevels' | 'defaultThinkingLevel'> {
  if (/(?:gpt-5|codex)/i.test(id)) {
    return { thinkingLevels: OPENAI_THINKING_LEVELS, defaultThinkingLevel: 'low' }
  }
  // No default: some providers list these without levels, and OpenCode refuses one they lack.
  return /gpt-[6-9]/i.test(id) ? { thinkingLevels: OPENAI_THINKING_LEVELS } : {}
}

export function parseClaudeModels(stdout: string): CommitMessageModel[] {
  return uniqueModels(
    parseClaudeModelList(stdout).map((model) => {
      const thinkingLevels = CLAUDE_THINKING_LEVELS.filter((level) =>
        model.effortLevels.includes(level.id)
      )
      return {
        id: model.id,
        label: model.label,
        ...(model.description ? { description: model.description } : {}),
        ...(thinkingLevels.length > 0
          ? {
              thinkingLevels,
              defaultThinkingLevel: thinkingLevels.some((level) => level.id === 'low')
                ? 'low'
                : thinkingLevels[0].id
            }
          : {}),
        ...(model.supportsFastMode ? { supportsFastMode: true } : {}),
        ...(model.supportsAutoMode !== undefined
          ? { supportsAutoMode: model.supportsAutoMode }
          : {}),
        ...(model.resolvedModel ? { resolvedModel: model.resolvedModel } : {}),
        ...(model.isDefault ? { isDefault: true } : {})
      }
    })
  )
}

export function parseLineModels(stdout: string): CommitMessageModel[] {
  const models: CommitMessageModel[] = []
  for (const rawLine of iterateLines(stdout)) {
    const id = rawLine.trim()
    if (id.length === 0 || id.includes(' ')) {
      continue
    }
    models.push({
      id,
      label: labelFromModelId(id),
      ...withOpenAiThinking(id)
    })
  }
  return uniqueModels(models)
}

export function parsePiModels(stdout: string): CommitMessageModel[] {
  const models: CommitMessageModel[] = []
  for (const rawLine of iterateLines(stdout)) {
    const parts = getPiModelTableFields(rawLine, 6)
    if (parts.length < 6 || parts[0] === 'provider') {
      continue
    }

    const [provider, model, , , thinking] = parts
    const id = `${provider}/${model}`
    models.push({
      id,
      label: `${labelFromModelId(provider)} ${labelFromModelId(model)}`,
      ...(thinking === 'yes'
        ? {
            thinkingLevels: [
              { id: 'off', label: 'Off' },
              { id: 'low', label: 'Low' },
              { id: 'medium', label: 'Medium' },
              { id: 'high', label: 'High' },
              { id: 'xhigh', label: 'Extra High' }
            ],
            defaultThinkingLevel: 'low'
          }
        : {})
    })
  }
  return uniqueModels(models)
}

// Why: model discovery output can include paste-sized noisy lines; only the first fields matter.
function getPiModelTableFields(line: string, maxFields: number): string[] {
  const fields: string[] = []
  let tokenStart = -1

  for (let index = 0; index <= line.length; index += 1) {
    const isEnd = index === line.length
    if (!isEnd && !isWhitespaceCode(line.charCodeAt(index))) {
      if (tokenStart === -1) {
        tokenStart = index
      }
      continue
    }
    if (tokenStart !== -1) {
      fields.push(line.slice(tokenStart, index))
      tokenStart = -1
      if (fields.length >= maxFields) {
        break
      }
    }
  }

  return fields
}

export function parseCursorModels(stdout: string): CommitMessageModel[] {
  const models: CommitMessageModel[] = []
  for (const rawLine of iterateLines(stdout)) {
    // Rows read `id - Name`, or a bare `id` when the model has no name, optionally ending in
    // `(current)`, `(default)` or `(current, default)`.
    const match =
      /^(\S+)(?:\s+-\s+(.+?))?(?:\s+\(((?:current|default)(?:,\s*(?:current|default))?)\))?$/i.exec(
        rawLine.trim()
      )
    if (!match || (!match[2] && !/^[a-z0-9](?:[a-z0-9._-]*[a-z0-9])?$/i.test(match[1]))) {
      continue
    }
    models.push({
      id: match[1],
      label: match[2] ?? match[1],
      ...(/default/i.test(match[3] ?? '') ? { isDefault: true } : {})
    })
  }
  return uniqueModels(models)
}

export function parseAntigravityModels(stdout: string): CommitMessageModel[] {
  const models: CommitMessageModel[] = []
  for (const rawLine of iterateLines(stdout)) {
    const line = rawLine.trim()
    const separator = line.indexOf('\t')
    const id = (separator === -1 ? line : line.slice(0, separator)).trim()
    const label = separator === -1 ? id : line.slice(separator + 1).trim()
    // Older agy versions list display names; current versions emit id<TAB>label.
    if (
      !id ||
      !label ||
      (separator === -1 && !/^.+ \((?:low|medium|high|thinking)\)$/i.test(id)) ||
      (separator !== -1 && (/\s/.test(id) || /^(?:id|model)$/i.test(id)))
    ) {
      continue
    }
    models.push({
      id,
      label
    })
  }
  return uniqueModels(models)
}

const OLLAMA_MODEL_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9._:/-]*$/

/** Parses `ollama list` tabular output (`NAME  ID  SIZE  MODIFIED`) into live local model entries. */
export function parseOllamaModels(stdout: string): CommitMessageModel[] {
  const models: CommitMessageModel[] = []
  for (const rawLine of iterateLines(stdout)) {
    const line = stripAnsiControlSequences(rawLine).trim()
    if (!line || /^NAME\s+ID\b/i.test(line)) {
      continue
    }
    const cols = line.split(/\s{2,}|\t+/)
    const id = cols[0]?.trim() ?? ''
    if (!OLLAMA_MODEL_NAME_RE.test(id)) {
      continue
    }
    const size = cols[2]?.trim()
    models.push({
      id,
      label: id,
      ...(size ? { description: size } : {}),
      ...(models.length === 0 ? { isDefault: true } : {})
    })
  }
  return uniqueModels(models)
}
