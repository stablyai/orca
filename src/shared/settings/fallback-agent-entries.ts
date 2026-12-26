// A fallback list entry: an agent, optionally on a model and effort of its own.
import { BotLaunchSchema, optionsModelOffers } from '../bots/chats/bot-launch'
import {
  findCatalogModel,
  getAgentSessionOptionLaunchCatalog
} from '../agent-session/options/agent-session-option-catalog'
import { optionCatalogAgent } from '../agent-session/options/option-catalog-agent'
import { piModelOptionIdRefusal } from '../agent-session/options/catalog-providers/agent-session-option-catalog-pi'
import type { AgentType } from '../agent-status/contracts/agent-status-types'
import {
  FALLBACK_AGENT_CHOICES,
  FALLBACK_AGENTS_MAX,
  type FallbackAgentId,
  type SharedFallbackAgentsSettings
} from './shared-fallback-agents'

/** No model is the agent's default; an effort only goes with a model that offers it. */
export type FallbackAgentEntry<A extends string = FallbackAgentId> = {
  agent: A
  model?: string
  effort?: string
}

export const fallbackEntryKey = (entry: FallbackAgentEntry<string>): string =>
  JSON.stringify([entry.agent, entry.model ?? '', entry.effort ?? ''])

const catalogOf = (agent: AgentType) =>
  getAgentSessionOptionLaunchCatalog(optionCatalogAgent(agent))

export type FallbackModelRefusalReason = 'invalid' | 'provider-id' | 'unlisted'

/** Why `model` cannot run on `agent`: malformed, not Pi's provider/id form, or missing from a
 *  catalog that lists every model. */
export function fallbackModelRefusalReason(
  agent: string,
  model: string
): FallbackModelRefusalReason | undefined {
  if (!BotLaunchSchema.safeParse({ model }).success) {
    return 'invalid'
  }
  if (agent === 'pi' && piModelOptionIdRefusal(model)) {
    return 'provider-id'
  }
  const catalog = catalogOf(agent)
  // A catalog with unknown-model options also runs models it discovers at run time.
  if (catalog?.models.length && !catalog.unknownModelOptions && !findCatalogModel(catalog, model)) {
    return 'unlisted'
  }
  return undefined
}

/** `fallbackModelRefusalReason` as the CLI and host print it. */
export function fallbackModelRefusal(agent: string, model: string): string | undefined {
  switch (fallbackModelRefusalReason(agent, model)) {
    case 'invalid':
      return `"${model}" is not a valid model id.`
    case 'provider-id':
      return piModelOptionIdRefusal(model)
    case 'unlisted':
      return `${agent} has no model "${model}"; its models are ${(catalogOf(agent)?.models ?? [])
        .map((row) => row.id)
        .join(', ')}.`
    case undefined:
      return undefined
  }
}

/** Whether `model` (on `agent`) offers `effort`, as a bot's launch keeps only offered efforts. */
export function fallbackEffortOffered(agent: string, model: string, effort: string): boolean {
  const catalog = catalogOf(agent)
  // An agent with no catalog here (a worker's configured alias) is checked once it resolves.
  if (!catalog) {
    return true
  }
  if (optionsModelOffers(optionCatalogAgent(agent), model, { effort }).effort === effort) {
    return true
  }
  // An unlisted model also launches with the catalog's launch-only efforts (OpenCode's variants).
  return (
    !findCatalogModel(catalog, model) &&
    catalog.unknownModelLaunchOnlyEfforts?.includes(effort) === true
  )
}

/** The models Orca's launch catalog lists for `agent`, for the Settings picker. */
export function fallbackModelChoices(agent: string): { id: string; label: string }[] {
  return (catalogOf(agent)?.models ?? [])
    .filter((row) => !fallbackModelRefusal(agent, row.id))
    .map((row) => ({ id: row.id, label: row.label }))
}

/** The efforts the launch catalog offers `model` on `agent`, for the Settings picker. */
export function fallbackEffortChoices(
  agent: string,
  model: string
): { value: string; label: string }[] {
  const catalog = catalogOf(agent)
  const options = catalog
    ? (findCatalogModel(catalog, model)?.options ?? catalog.unknownModelOptions ?? [])
    : []
  const kind = options.find((option) => option.id === 'effort')?.kind
  const choices = kind && kind.type !== 'boolean' ? [...kind.choices] : []
  // An unlisted model also offers the catalog's launch-only efforts (OpenCode's variants).
  if (catalog && !findCatalogModel(catalog, model)) {
    for (const value of catalog.unknownModelLaunchOnlyEfforts ?? []) {
      if (!choices.some((choice) => choice.value === value)) {
        choices.push({ value, label: value })
      }
    }
  }
  return choices
    .filter((choice) => fallbackEffortOffered(agent, model, choice.value))
    .map((choice) => ({ value: choice.value, label: choice.label }))
}

const isFields = (raw: unknown): raw is Record<string, unknown> =>
  typeof raw === 'object' && raw !== null

const isKnownAgent = (agent: string): boolean =>
  FALLBACK_AGENT_CHOICES.some((known) => known === agent)

/** Bots and chats take known agents; a worker list (`null`) any agent id, checked where it is set. */
type AllowedAgents<A extends string> = readonly A[] | null

function readEntry<A extends string>(
  raw: unknown,
  allowed: AllowedAgents<A>
): FallbackAgentEntry<A> | null {
  const fields = typeof raw === 'string' ? { agent: raw } : isFields(raw) ? raw : null
  const named = fields?.agent
  const agent =
    allowed === null
      ? typeof named === 'string' && named
        ? // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: with no allowed list A is string.
          (named as A)
        : undefined
      : allowed.find((entry) => entry === named)
  if (!fields || agent === undefined) {
    return null
  }
  const model = typeof fields.model === 'string' && fields.model ? fields.model : undefined
  if (model === undefined) {
    return { agent }
  }
  if (fallbackModelRefusal(agent, model)) {
    return null
  }
  const effort = typeof fields.effort === 'string' && fields.effort ? fields.effort : undefined
  // An effort the model does not offer is cleared, as a bot's launch clears it; a newer host's
  // agent this build has no catalog for keeps the effort it was written with.
  return effort &&
    ((allowed !== null && !isKnownAgent(agent)) || fallbackEffortOffered(agent, model, effort))
    ? { agent, model, effort }
    : { agent, model }
}

const UNKNOWN_AGENT_ID = /^[a-z0-9][a-z0-9._-]{0,63}$/

/** Agent ids in `list` this build does not know, such as a newer host's agent. */
function unknownFallbackAgents(list: unknown): string[] {
  return (Array.isArray(list) ? list : [])
    .map((raw) => (typeof raw === 'string' ? raw : isFields(raw) ? raw.agent : undefined))
    .filter(
      (agent): agent is string =>
        typeof agent === 'string' && UNKNOWN_AGENT_ID.test(agent) && !isKnownAgent(agent)
    )
}

/** `list` as saved: agent names (older lists) or entries, known agents and valid models only,
 *  first of each agent+model+effort kept, at most five. */
export function normalizeFallbackEntryList(list: unknown): FallbackAgentEntry[]
export function normalizeFallbackEntryList<A extends string>(
  list: unknown,
  allowed: AllowedAgents<A>,
  max?: number
): FallbackAgentEntry<A>[]
export function normalizeFallbackEntryList(
  list: unknown,
  allowed: AllowedAgents<string> = FALLBACK_AGENT_CHOICES,
  max = FALLBACK_AGENTS_MAX
): FallbackAgentEntry<string>[] {
  const kept: FallbackAgentEntry<string>[] = []
  const keys = new Set<string>()
  for (const raw of Array.isArray(list) ? list : []) {
    const entry = kept.length < max ? readEntry(raw, allowed) : null
    if (entry && !keys.has(fallbackEntryKey(entry))) {
      keys.add(fallbackEntryKey(entry))
      kept.push(entry)
    }
  }
  return kept
}

/** The agent names an older host reads beside the entries: each agent once, in first order. */
export function fallbackAgentsOfEntries<A extends string>(
  entries: readonly FallbackAgentEntry<A>[]
): A[] {
  return [...new Set(entries.map((entry) => entry.agent))]
}

/** The entries a saved pair stands for. Entries count only while their agents still match the
 *  agent list, so a list an older client rewrote wins over entries it did not know about. */
export function readFallbackEntries<A extends string>(
  agents: unknown,
  entries: unknown,
  allowed: AllowedAgents<A>,
  max?: number
): FallbackAgentEntry<A>[] {
  const named = normalizeFallbackEntryList(agents, allowed, max)
  const full = normalizeFallbackEntryList(entries, allowed, max)
  const same =
    full.length > 0 &&
    fallbackAgentsOfEntries(full).join(',') === fallbackAgentsOfEntries(named).join(',')
  return same ? full : named
}

type SharedFallbackEntriesSettings = SharedFallbackAgentsSettings

/** The shared list a host acts on, with each entry's model and effort; empty means no fallback. */
export function readSharedFallbackEntries(
  settings: SharedFallbackEntriesSettings | null | undefined
): FallbackAgentEntry[]
export function readSharedFallbackEntries<A extends string>(
  settings: SharedFallbackEntriesSettings | null | undefined,
  allowed: readonly A[]
): FallbackAgentEntry<A>[]
export function readSharedFallbackEntries(
  settings: SharedFallbackEntriesSettings | null | undefined,
  allowed: readonly string[] = FALLBACK_AGENT_CHOICES
): FallbackAgentEntry<string>[] {
  return readFallbackEntries(
    settings?.sharedFallbackAgents,
    settings?.sharedFallbackEntries,
    allowed
  )
}

/** `next` from the Settings editor, which lists known agents only, with the saved entries of agents
 *  this build does not know kept after it, so editing the list never drops a newer host's agent. */
export function withUnknownSharedFallbackEntries(
  saved: SharedFallbackEntriesSettings,
  next: readonly FallbackAgentEntry<string>[]
): FallbackAgentEntry<string>[] {
  const unknown = [
    ...new Set([
      ...unknownFallbackAgents(saved.sharedFallbackAgents),
      ...unknownFallbackAgents(saved.sharedFallbackEntries)
    ])
  ]
  const kept = unknown.length
    ? readSharedFallbackEntries(saved, [...FALLBACK_AGENT_CHOICES, ...unknown]).filter(
        (entry) => !isKnownAgent(entry.agent)
      )
    : []
  return [...next, ...kept]
}

/** What a settings write saves: entries win and name their agents for older hosts; agent names
 *  alone (an older client) clear the entries, so the names it wrote are what runs. Agent ids this
 *  build does not know are kept as written, so a newer host's list survives; readers drop them. */
export function sharedFallbackSettingWrite(updates: SharedFallbackEntriesSettings): {
  sharedFallbackAgents: string[]
  sharedFallbackEntries: FallbackAgentEntry<string>[]
} {
  const list = updates.sharedFallbackEntries ?? updates.sharedFallbackAgents
  const entries = normalizeFallbackEntryList(list, [
    ...FALLBACK_AGENT_CHOICES,
    ...unknownFallbackAgents(list)
  ])
  return {
    sharedFallbackAgents: fallbackAgentsOfEntries(entries),
    sharedFallbackEntries:
      updates.sharedFallbackEntries && needsFallbackEntries(entries) ? entries : []
  }
}

/** Whether any entry needs the entries field: a model, an effort or an agent listed twice. */
export function needsFallbackEntries(entries: readonly FallbackAgentEntry<string>[]): boolean {
  return (
    entries.some((entry) => entry.model !== undefined) ||
    fallbackAgentsOfEntries(entries).length !== entries.length
  )
}

type CurrentTarget = { agent: string; model?: string | undefined; effort?: string | undefined }

/** Whether a move to `entry` would leave a chat on `current` where it is: same agent and model,
 *  as another effort of one model runs into the same limit. An entry without a model names the
 *  agent itself, as lists saved before models did. */
export function isCurrentFallbackEntry(
  entry: FallbackAgentEntry<string>,
  current: CurrentTarget
): boolean {
  return (
    entry.agent === current.agent && (entry.model === undefined || entry.model === current.model)
  )
}

/** Where `current` sits in `order`: its agent, model and effort, else its agent and model, else its
 *  agent alone (a chat whose default model was written out). -1 when its agent is not in the order. */
export function fallbackOrderIndex(
  order: readonly FallbackAgentEntry<string>[],
  current: CurrentTarget
): number {
  const sameModel = (entry: FallbackAgentEntry<string>) =>
    entry.agent === current.agent && (entry.model ?? '') === (current.model ?? '')
  const exact = order.findIndex(
    (entry) => sameModel(entry) && (entry.effort ?? '') === (current.effort ?? '')
  )
  const model = exact !== -1 ? exact : order.findIndex(sameModel)
  return model !== -1 ? model : order.findIndex((entry) => entry.agent === current.agent)
}

/** The send target a move to `entry` carries: its agent, and its model and effort when set. */
export function fallbackEntryTarget<A extends string>(
  entry: FallbackAgentEntry<A>
): { agent: A; options?: Record<string, string> } {
  const options = {
    ...(entry.model ? { model: entry.model } : {}),
    ...(entry.model && entry.effort ? { effort: entry.effort } : {})
  }
  return Object.keys(options).length ? { agent: entry.agent, options } : { agent: entry.agent }
}
