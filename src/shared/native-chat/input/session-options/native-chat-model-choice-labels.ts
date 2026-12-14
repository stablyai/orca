import type { CatalogModel } from '../../../agent-session/options/catalog-providers/agent-session-option-catalog-types'

function normalizedLabelKey(label: string): string {
  return label.trim().toLowerCase()
}

function duplicatedLabelKeys(labels: readonly string[]): Set<string> {
  const counts = new Map<string, number>()
  for (const label of labels) {
    const key = normalizedLabelKey(label)
    counts.set(key, (counts.get(key) ?? 0) + 1)
  }
  const duplicated = new Set<string>()
  for (const [key, count] of counts) {
    if (count > 1) {
      duplicated.add(key)
    }
  }
  return duplicated
}

function labelContainsToken(label: string, token: string): boolean {
  const lower = label.toLowerCase()
  const needle = token.toLowerCase()
  return lower === needle || lower.includes(`(${needle})`)
}

// Why weak and per list: native chat rebuilds descriptors on streamed renders; catalogs are replaced, never mutated.
const disambiguatedByModels = new WeakMap<
  readonly Pick<CatalogModel, 'id' | 'label'>[],
  readonly string[]
>()

/** Qualify colliding model labels with their provider route or full id, keeping choice values intact. */
export function disambiguateModelChoiceLabels(
  models: readonly Pick<CatalogModel, 'id' | 'label'>[]
): readonly string[] {
  const cached = disambiguatedByModels.get(models)
  if (cached) {
    return cached
  }
  const baseLabels = models.map((model) => model.label)
  const duplicated = duplicatedLabelKeys(baseLabels)
  if (duplicated.size === 0) {
    disambiguatedByModels.set(models, baseLabels)
    return baseLabels
  }
  let result = models.map((model) => {
    if (!duplicated.has(normalizedLabelKey(model.label))) {
      return model.label
    }
    const slash = model.id.indexOf('/')
    const provider = slash > 0 ? model.id.slice(0, slash) : ''
    if (provider && !labelContainsToken(model.label, provider)) {
      return `${model.label} (${provider})`
    }
    return labelContainsToken(model.label, model.id) ? model.label : `${model.label} (${model.id})`
  })
  for (;;) {
    const remaining = duplicatedLabelKeys(result)
    if (remaining.size === 0) {
      break
    }
    let changed = false
    result = result.map((label, index) => {
      const model = models[index]
      if (
        !model ||
        !remaining.has(normalizedLabelKey(label)) ||
        labelContainsToken(label, model.id)
      ) {
        return label
      }
      changed = true
      const base = label !== model.label ? model.label : label
      return `${base} (${model.id})`
    })
    if (!changed) {
      break
    }
  }
  disambiguatedByModels.set(models, result)
  return result
}
