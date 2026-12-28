import type { CatalogModel } from '../../../agent-session/options/catalog-providers/agent-session-option-catalog-types'
import { parseDshModelTuple } from '../../../agent-session/options/model-catalog/dsh-model-id'

const labelKey = (label: string): string => label.trim().toLowerCase()

/** A model id as a person reads it: DSH's JSON route tuple becomes `provider/model`. */
const readableModelId = (id: string): string => parseDshModelTuple(id)?.join('/') ?? id

function duplicatedLabelKeys(labels: readonly string[]): Set<string> {
  const seen = new Set<string>()
  const duplicated = new Set<string>()
  for (const label of labels) {
    const key = labelKey(label)
    if (seen.has(key)) {
      duplicated.add(key)
    } else {
      seen.add(key)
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
    if (!duplicated.has(labelKey(model.label))) {
      return model.label
    }
    const id = readableModelId(model.id)
    const slash = id.indexOf('/')
    const provider = slash > 0 ? id.slice(0, slash) : ''
    if (provider && !labelContainsToken(model.label, provider)) {
      return `${model.label} (${provider})`
    }
    return labelContainsToken(model.label, id) ? model.label : `${model.label} (${id})`
  })
  for (let pass = 0; pass <= models.length; pass += 1) {
    const remaining = duplicatedLabelKeys(result)
    if (remaining.size === 0) {
      break
    }
    let changed = false
    result = result.map((label, index) => {
      const model = models[index]
      const id = model ? readableModelId(model.id) : ''
      if (!model || !remaining.has(labelKey(label)) || labelContainsToken(label, id)) {
        return label
      }
      changed = true
      return `${model.label} (${id})`
    })
    if (!changed) {
      break
    }
  }
  disambiguatedByModels.set(models, result)
  return result
}
