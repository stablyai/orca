import type { SessionOptionValue } from '../../../native-chat/input/native-chat-session-options'
import type {
  AgentSessionOptionCatalog,
  CatalogModel,
  CatalogOption
} from '../catalog-providers/agent-session-option-catalog-types'
import { decodeCatalogOptionValue } from '../selection/structured-agent-session-option-codec'
import {
  supportedEffortChoices,
  supportedEffortDefault
} from '../model-catalog/structured-agent-session-discovered-model'

/** Unlisted models also accept the catalog's launch-only efforts, which their picker menu never offers.
 *  The host's own listing, when read, decides their efforts instead. */
export function launchAcceptsChoice(
  catalog: AgentSessionOptionCatalog,
  model: CatalogModel | null | undefined,
  option: CatalogOption,
  value: SessionOptionValue,
  listedEfforts?: readonly string[]
): boolean {
  if (!model && option.id === 'effort' && listedEfforts) {
    return typeof value === 'string' && listedEfforts.includes(value)
  }
  return (
    option.kind.type === 'select' &&
    (option.kind.choices.some((choice) => choice.value === value) ||
      (!model &&
        option.id === 'effort' &&
        typeof value === 'string' &&
        catalog.unknownModelLaunchOnlyEfforts?.includes(value) === true))
  )
}

export function launchModelValues(
  catalog: AgentSessionOptionCatalog,
  model: CatalogModel | null,
  options: readonly CatalogOption[],
  values: Readonly<Record<string, unknown>>,
  includeCatalogDefaults: boolean,
  listedEfforts?: readonly string[]
): Record<string, SessionOptionValue> {
  return Object.fromEntries(
    options.flatMap((option) => {
      const raw = values[option.id]
      const explicitValue = decodeCatalogOptionValue(
        option.kind,
        typeof raw === 'string' || typeof raw === 'boolean' ? raw : undefined
      )
      if (explicitValue !== undefined) {
        const effectiveModelId = model?.id ?? catalog.models.find((row) => row.isDefault)?.id
        const unsupportedGrokEffort =
          effectiveModelId === 'grok-4.7' &&
          option.id === 'effort' &&
          typeof explicitValue === 'string' &&
          supportedEffortChoices('grok', effectiveModelId, [
            { value: explicitValue, label: explicitValue }
          ]).length === 0
        if (unsupportedGrokEffort && option.kind.type === 'select') {
          const fallback = supportedEffortDefault(
            'grok',
            effectiveModelId,
            option.kind.choices,
            option.kind.defaultValue
          )
          return fallback === undefined ? [] : [[option.id, fallback]]
        }
        if (
          !model &&
          option.kind.type === 'select' &&
          option.kind.choices.length > 0 &&
          !launchAcceptsChoice(catalog, model, option, explicitValue, listedEfforts)
        ) {
          return []
        }
        return [[option.id, explicitValue]]
      }
      const launchDefault =
        !option.apply.cli?.some((form) => form.kind === 'settings') &&
        !(option.kind.type === 'select' && option.kind.choices.length === 0)
      return model && includeCatalogDefaults && launchDefault
        ? [[option.id, option.kind.defaultValue]]
        : []
    })
  )
}
