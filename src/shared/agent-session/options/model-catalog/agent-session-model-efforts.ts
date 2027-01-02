import { knownContextWindows } from './agent-session-model-context-windows'
import { discoveredModel } from './structured-agent-session-discovered-model'
import type { StructuredAgentSessionOptionState } from '../structured-agent-session-options'
import type { AgentSessionModelCatalogResult } from '../../agent-session-wire'
import type { AgentSessionModelOption } from './agent-session-model-option'
import type { CatalogModel } from '../catalog-providers/agent-session-option-catalog-types'

/** An unobserved menu cannot erase capabilities learned for the same model. */
export function withKnownContextWindows(
  models: AgentSessionModelOption[],
  known: readonly AgentSessionModelOption[]
): AgentSessionModelOption[] {
  const byId = new Map(known.map((row) => [row.id, row]))
  return models.map((row) => ({ ...row, ...knownContextWindows(row, byId.get(row.id)) }))
}

/** The same for effort menus. */
export function fillUnknownModelEfforts(
  models: AgentSessionModelOption[],
  known: readonly AgentSessionModelOption[]
): AgentSessionModelOption[] {
  const byId = new Map(known.map((row) => [row.id, row]))
  return models.map((row) => {
    const discovered = byId.get(row.id)
    if (row.effortsKnown !== false || !discovered || discovered.effortsKnown === false) {
      return row
    }
    const {
      effortsKnown: _unknown,
      defaultEffort: _default,
      declaredDefaultEffort: _declared,
      chatEfforts: _unconfirmed,
      ultracodeAtAnyLevel: _unconfirmedUltracode,
      ...rest
    } = row
    return {
      ...rest,
      efforts: discovered.efforts,
      ...(discovered.chatEfforts ? { chatEfforts: discovered.chatEfforts } : {}),
      ...(discovered.ultracodeAtAnyLevel ? { ultracodeAtAnyLevel: true as const } : {}),
      ...(discovered.defaultEffort !== undefined
        ? { defaultEffort: discovered.defaultEffort }
        : {}),
      ...(discovered.declaredDefaultEffort !== undefined
        ? { declaredDefaultEffort: discovered.declaredDefaultEffort }
        : {}),
      ...(rest.supportsFastMode === undefined && discovered.supportsFastMode !== undefined
        ? { supportsFastMode: discovered.supportsFastMode }
        : {}),
      ...(rest.defaultFastMode === undefined && discovered.defaultFastMode !== undefined
        ? { defaultFastMode: discovered.defaultFastMode }
        : {})
    }
  })
}

/** An open chat's rows, with the effort menus and context sizes a listing has learned since. */
export function fillUnknownCatalogMenus(
  models: CatalogModel[],
  known: readonly CatalogModel[]
): CatalogModel[] {
  const byId = new Map(known.map((row) => [row.id, row]))
  return models.map((row) => {
    const discovered = byId.get(row.id)
    const effort = row.effortsKnown === false && discovered?.effortsKnown !== false
    const sizes = row.contextWindowsKnown === false && discovered?.contextWindowsKnown !== false
    if (!discovered || (!effort && !sizes)) {
      return row
    }
    const learned = (id: string) => (effort && id === 'effort') || (sizes && id === 'contextWindow')
    const { effortsKnown, contextWindowsKnown, declaredDefaultEffort, ...rest } = row
    const declared = effort ? discovered.declaredDefaultEffort : declaredDefaultEffort
    return {
      ...rest,
      ...(effort || effortsKnown === undefined ? {} : { effortsKnown }),
      ...(sizes || contextWindowsKnown === undefined ? {} : { contextWindowsKnown }),
      ...(declared === undefined ? {} : { declaredDefaultEffort: declared }),
      options: [
        ...row.options.filter((option) => !learned(option.id)),
        ...discovered.options.filter((option) => learned(option.id))
      ]
    }
  })
}

export function enrichStructuredAgentEfforts(
  state: StructuredAgentSessionOptionState,
  catalog: AgentSessionModelCatalogResult
): StructuredAgentSessionOptionState {
  const shown = state.catalog
  if (!shown || catalog.origin === 'unknown') {
    return state
  }
  const models = fillUnknownCatalogMenus(
    shown.models,
    catalog.models.map((row) => discoveredModel(row, false, state.record.agent))
  )
  return models.every((row, index) => row === shown.models[index])
    ? state
    : { ...state, catalog: { ...shown, models } }
}
