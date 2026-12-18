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
 *  Exact IDs stay matched by ID; ambiguous labels on either side stay unmapped. */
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
  const discoveredIds = new Set(discovered.map((entry) => entry.id))
  const liveIds = new Set(live.map((entry) => entry.id))

  const liveByLabel = new Map<string, TLive | null>()
  for (const entry of live) {
    const key = normalizeQoderCnModelLabel(entry.label)
    liveByLabel.set(key, liveByLabel.has(key) ? null : entry)
  }

  const discoveredByLabel = new Map<string, TDiscovered | null>()
  for (const entry of discovered) {
    if (entry.id !== entry.label) {
      continue
    }
    const key = normalizeQoderCnModelLabel(entry.label)
    discoveredByLabel.set(key, discoveredByLabel.has(key) ? null : entry)
  }

  for (const [key, disc] of discoveredByLabel) {
    if (!disc || liveIds.has(disc.id)) {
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

/** Replaces bare `qoder-cn` display-name rows with uniquely matched live options in place. */
export function aliasQoderCnModels<
  TModel extends { readonly id: string; readonly label: string; readonly isDefault: boolean },
  TChoice extends { readonly value: string; readonly label: string }
>(
  agent: string,
  catalogModels: readonly TModel[],
  liveChoices: readonly TChoice[],
  buildOption: (choice: TChoice) => TModel
): readonly TModel[] {
  if (agent !== 'qoder-cn') {
    return catalogModels
  }
  const { liveByDiscoveredId } = matchQoderCnDisplayNameModels(
    catalogModels,
    liveChoices
      .filter((choice) => choice.value.length > 0)
      .map((choice) => ({ id: choice.value, label: choice.label, choice }))
  )
  if (liveByDiscoveredId.size === 0) {
    return catalogModels
  }
  return catalogModels.map((row) => {
    const matched = liveByDiscoveredId.get(row.id)
    if (!matched) {
      return row
    }
    const option = buildOption(matched.choice)
    return row.isDefault ? { ...option, isDefault: true } : option
  })
}
