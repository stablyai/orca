import { parseDshModelTuple } from './dsh-model-id'

// Keep renderer session-option labels independent of the commit-message agent registry.
export function labelFromModelId(id: string): string {
  const dshModel = parseDshModelTuple(id)?.[1]
  if (dshModel) {
    return labelFromModelId(dshModel)
  }
  return (
    id
      // Ids spell a dotted version with dashes after the name (claude-opus-5-5, grok-4-1-fast);
      // a run after a number (2024-08-06), with a zero-led part (preview-05-20) or of only
      // two-digit parts (preview-10-20) is a date.
      .replace(
        /(^|[/-])([a-z]+-)((?:[1-9]\d|\d)(?:-(?:[1-9]\d|\d))+)(?=$|[-/[])/gi,
        (match: string, start: string, name: string, version: string) =>
          /^\d\d(?:-\d\d)+$/.test(version) ? match : `${start}${name}${version.replace(/-/g, '.')}`
      )
      .replace(/\[(\d+[km])\]$/i, (_, size: string) => ` (${size.toUpperCase()} context)`)
      .split(/[/-]/)
      .filter(Boolean)
      .map((part) => {
        if (/^gpt$/i.test(part)) {
          return 'GPT'
        }
        if (/^deepseek$/i.test(part)) {
          return 'DeepSeek'
        }
        return part.length <= 3 && /^\d/.test(part)
          ? part.toUpperCase()
          : part.charAt(0).toUpperCase() + part.slice(1)
      })
      .join(' ')
  )
}

/** Names a model the agent did not list (a chat's own or saved model) like that agent's listed rows, keeping its date so a pinned snapshot stays distinct from the listed model. */
export function unlistedModelLabel(agent: string, modelId: string): string {
  const label = labelFromModelId(modelId)
  return agent === 'claude' ? withoutClaudeVendor(label) : label
}

/** Drops a leading `Claude ` vendor only before a model name: version-first legacy names keep it (`Claude 3.5 Sonnet`, not `3.5 Sonnet`). */
export function withoutClaudeVendor(label: string): string {
  return label.replace(/^Claude (?=[a-z])/i, '')
}

const MODEL_WINDOW_SUFFIX = /\[[^\]]*\]$/u

export function hasWindowSuffix(model: string): boolean {
  return MODEL_WINDOW_SUFFIX.test(model)
}

/** A model id without its window suffix (`claude-opus-5-5[1m]` -> `claude-opus-5-5`). */
export function withoutWindowSuffix(model: string): string {
  return model.replace(MODEL_WINDOW_SUFFIX, '')
}

/** Window suffixes (`[1m]`) and casing do not change model identity. */
export function baseModelId(model: string): string {
  return withoutWindowSuffix(model).trim().toLowerCase()
}

const MODEL_SIZE_WINDOW_SUFFIX = /\[\d+[km]\]$/iu

export function modelWindowSuffix(model: string): string | null {
  return MODEL_SIZE_WINDOW_SUFFIX.exec(model.trim())?.[0] ?? null
}

/** Keeps the configured selector's window suffix on a resolved model of the same id or family. */
export function claudeModelWithWindowSuffix(
  resolvedModel: string,
  selector: string | null | undefined
): string {
  if (!selector || hasWindowSuffix(resolvedModel)) {
    return resolvedModel
  }
  const suffix = modelWindowSuffix(selector)
  if (!suffix) {
    return resolvedModel
  }
  const selectorBase = baseModelId(selector)
  const resolvedBase = baseModelId(resolvedModel)
  const sameFamily =
    /^[a-z]+$/u.test(selectorBase) &&
    /^claude-([a-z]+)-\d/u.exec(resolvedBase)?.[1] === selectorBase
  return selectorBase === resolvedBase || sameFamily ? `${resolvedModel}${suffix}` : resolvedModel
}
