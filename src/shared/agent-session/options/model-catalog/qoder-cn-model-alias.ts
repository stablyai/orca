const DEFAULT_LABEL_SUFFIX = / \(default\)$/

/** Qoder CLI CN's `--list-models` emits bare display names (`id === label`), while ACP lists
 *  models by short key with `<name>[ (default)]` labels. */
function normalizeQoderCnModelLabel(label: string): string {
  return label.replace(DEFAULT_LABEL_SUFFIX, '')
}

type NamedModel = {
  readonly id: string
  readonly label: string
}

/** One-to-one mapping between bare `qoder-cn` display-name rows and live ACP-keyed rows.
 *  Exact IDs stay matched by ID; empty IDs and ambiguous labels on either side stay unmapped. */
export function matchQoderCnDisplayNameModels<
  TDiscovered extends NamedModel,
  TLive extends NamedModel
>(
  discovered: readonly TDiscovered[],
  live: readonly TLive[]
): {
  liveByDiscoveredId: Map<string, TLive>
  discoveredByLiveId: Map<string, TDiscovered>
} {
  const liveByDiscoveredId = new Map<string, TLive>()
  const discoveredByLiveId = new Map<string, TDiscovered>()
  const discoveredIds = new Set<string>()
  const liveIds = new Set<string>()

  const liveByLabel = new Map<string, TLive | null>()
  for (const entry of live) {
    if (entry.id.length === 0) {
      continue
    }
    liveIds.add(entry.id)
    const key = normalizeQoderCnModelLabel(entry.label)
    liveByLabel.set(key, liveByLabel.has(key) ? null : entry)
  }

  // Index every non-empty row before restricting to bare names so keyed rows like `Auto (custom)`
  // still mark a shared normalized label ambiguous.
  const discoveredByLabel = new Map<string, TDiscovered | null>()
  for (const entry of discovered) {
    if (entry.id.length === 0) {
      continue
    }
    discoveredIds.add(entry.id)
    const key = normalizeQoderCnModelLabel(entry.label)
    discoveredByLabel.set(key, discoveredByLabel.has(key) ? null : entry)
  }

  for (const [key, disc] of discoveredByLabel) {
    if (!disc || disc.id !== disc.label || liveIds.has(disc.id)) {
      continue
    }
    const matchedLive = liveByLabel.get(key)
    if (!matchedLive || discoveredIds.has(matchedLive.id)) {
      continue
    }
    liveByDiscoveredId.set(disc.id, matchedLive)
    discoveredByLiveId.set(matchedLive.id, disc)
  }

  return { liveByDiscoveredId, discoveredByLiveId }
}

/** Maps a saved bare `qoder-cn` display name to its unique catalog model ID when absent by ID. */
export function resolveQoderCnModelId(
  agent: string,
  models: readonly NamedModel[],
  id: string | null
): string | null {
  if (agent !== 'qoder-cn' || !id) {
    return id
  }
  return (
    matchQoderCnDisplayNameModels([{ id, label: id }], models).liveByDiscoveredId.get(id)?.id ?? id
  )
}

/** Replaces bare `qoder-cn` display-name rows with uniquely matched live options and skips bare
 *  live duplicates of rows already in the catalog. Returns `null` when the list is unchanged. */
export function mergeQoderCnLiveModels<
  TModel extends { readonly id: string; readonly label: string; readonly isDefault: boolean },
  TChoice extends { readonly value: string; readonly label: string }
>(
  agent: string,
  catalogModels: readonly TModel[],
  liveChoices: readonly TChoice[],
  rawCurrent: string | undefined,
  buildOption: (choice: TChoice, isCurrent: boolean) => TModel
): readonly TModel[] | null {
  const isQoderCn = agent === 'qoder-cn'
  const liveNamed = liveChoices.map((choice) => ({ id: choice.value, label: choice.label, choice }))
  const currentValue = rawCurrent
    ? resolveQoderCnModelId(
        agent,
        catalogModels,
        resolveQoderCnModelId(agent, liveNamed, rawCurrent)
      )
    : rawCurrent
  const makeOption = (choice: TChoice): TModel => buildOption(choice, choice.value === currentValue)
  let base = catalogModels
  if (isQoderCn) {
    const { liveByDiscoveredId } = matchQoderCnDisplayNameModels(catalogModels, liveNamed)
    if (liveByDiscoveredId.size > 0) {
      base = catalogModels.map((row) => {
        const matched = liveByDiscoveredId.get(row.id)
        if (!matched) {
          return row
        }
        const option = makeOption(matched.choice)
        return row.isDefault ? { ...option, isDefault: true } : option
      })
    }
  }
  const existingIds = new Set(base.map((row) => row.id))
  const unseen = liveNamed.filter((entry) => entry.id.length > 0 && !existingIds.has(entry.id))
  const dupLive = isQoderCn ? matchQoderCnDisplayNameModels(unseen, base).liveByDiscoveredId : null
  const extras = unseen
    .filter((entry) => !dupLive?.has(entry.id))
    .map((entry) => makeOption(entry.choice))
  return base === catalogModels && extras.length === 0 ? null : [...base, ...extras]
}
