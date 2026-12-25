// A fallback list entry: an agent, optionally on a model and effort of its own.
import { BotLaunchSchema, optionsModelOffers } from '../chats/bot-launch'
import {
  findCatalogModel,
  getAgentSessionOptionLaunchCatalog
} from '../../agent-session/options/agent-session-option-catalog'
import { optionCatalogAgent } from '../../agent-session/options/option-catalog-agent'
import { piModelOptionIdRefusal } from '../../agent-session/options/catalog-providers/agent-session-option-catalog-pi'
import type { AgentType } from '../../agent-status/contracts/agent-status-types'
import { isRecord } from '../../validation/record'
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

/** Whether `agent` runs a model its catalog does not list, so a typed model can make a new row. */
export function fallbackTakesUnlistedModels(agent: string): boolean {
  const catalog = catalogOf(agent)
  return !catalog?.models.length || !!catalog.unknownModelOptions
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

const isKnownAgent = (agent: string): boolean =>
  FALLBACK_AGENT_CHOICES.some((known) => known === agent)

/** Bots and chats take known agents; a worker list (`null`) any agent id, checked where it is set. */
type AllowedAgents<A extends string> = readonly A[] | null

function readEntry<A extends string>(
  raw: unknown,
  allowed: AllowedAgents<A>
): FallbackAgentEntry<A> | null {
  const fields = typeof raw === 'string' ? { agent: raw } : isRecord(raw) ? raw : null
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
    .map((raw) => (typeof raw === 'string' ? raw : isRecord(raw) ? raw.agent : undefined))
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

/** The agents a saved list names, each once in first order, whatever models it lists. */
function savedFallbackAgents(list: unknown, allowed: AllowedAgents<string>): string[] {
  const named = (Array.isArray(list) ? list : []).map((raw) => (isRecord(raw) ? raw.agent : raw))
  return [
    ...new Set(
      named.filter(
        (agent): agent is string =>
          typeof agent === 'string' && (allowed === null || allowed.includes(agent))
      )
    )
  ]
}

/** The entries a saved pair stands for. Entries count only while their agents still match the
 *  agent list, so a list an older client rewrote wins over entries it did not know about. The agents
 *  are compared as saved: a model this build refuses drops its own entry, never the others' models. */
export function readFallbackEntries<A extends string>(
  agents: unknown,
  entries: unknown,
  allowed: AllowedAgents<A>,
  max?: number
): FallbackAgentEntry<A>[] {
  const saved = savedFallbackAgents(entries, allowed)
  return saved.length > 0 && saved.join(',') === savedFallbackAgents(agents, allowed).join(',')
    ? normalizeFallbackEntryList(entries, allowed, max)
    : normalizeFallbackEntryList(agents, allowed, max)
}

type SharedFallbackEntriesSettings = SharedFallbackAgentsSettings

/** The shared bot-chat list a host acts on, with each entry's model and effort; empty means no
 *  fallback. */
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

/** Whether workers have their own saved list; until then they read the bot-chat list. */
export function hasSavedWorkerFallbackList(
  settings: SharedFallbackEntriesSettings | null | undefined
): boolean {
  return Array.isArray(settings?.sharedWorkerFallbackAgents)
}

/** The shared worker list a host acts on. A host that never saved one reads the bot-chat list, so
 *  workers keep the order they had when both used one list. */
export function readSharedWorkerFallbackEntries(
  settings: SharedFallbackEntriesSettings | null | undefined
): FallbackAgentEntry[]
export function readSharedWorkerFallbackEntries<A extends string>(
  settings: SharedFallbackEntriesSettings | null | undefined,
  allowed: readonly A[]
): FallbackAgentEntry<A>[]
export function readSharedWorkerFallbackEntries(
  settings: SharedFallbackEntriesSettings | null | undefined,
  allowed: readonly string[] = FALLBACK_AGENT_CHOICES
): FallbackAgentEntry<string>[] {
  if (!hasSavedWorkerFallbackList(settings)) {
    return readSharedFallbackEntries(settings, allowed)
  }
  return readFallbackEntries(
    settings?.sharedWorkerFallbackAgents,
    settings?.sharedWorkerFallbackEntries,
    allowed
  )
}

/** `next` from the Settings editor, which lists known agents only, with the saved entries of agents
 *  this build does not know kept after it, so editing a list never drops a newer host's agent. */
function withUnknownFallbackEntries(
  agents: unknown,
  entries: unknown,
  next: readonly FallbackAgentEntry<string>[]
): FallbackAgentEntry<string>[] {
  const unknown = [
    ...new Set([...unknownFallbackAgents(agents), ...unknownFallbackAgents(entries)])
  ]
  const kept = unknown.length
    ? readFallbackEntries(agents, entries, [...FALLBACK_AGENT_CHOICES, ...unknown]).filter(
        (entry) => !isKnownAgent(entry.agent)
      )
    : []
  return [...next, ...kept]
}

/** The bot-chat list's edit with its unknown agents kept; see withUnknownFallbackEntries. */
export function withUnknownSharedFallbackEntries(
  saved: SharedFallbackEntriesSettings,
  next: readonly FallbackAgentEntry<string>[]
): FallbackAgentEntry<string>[] {
  return withUnknownFallbackEntries(saved.sharedFallbackAgents, saved.sharedFallbackEntries, next)
}

/** The worker list's edit with its unknown agents kept; a list never saved keeps those of the
 *  bot-chat list it reads as. */
export function withUnknownSharedWorkerFallbackEntries(
  saved: SharedFallbackEntriesSettings,
  next: readonly FallbackAgentEntry<string>[]
): FallbackAgentEntry<string>[] {
  return hasSavedWorkerFallbackList(saved)
    ? withUnknownFallbackEntries(
        saved.sharedWorkerFallbackAgents,
        saved.sharedWorkerFallbackEntries,
        next
      )
    : withUnknownSharedFallbackEntries(saved, next)
}

/** One list's write: entries win and name their agents for older hosts; agent names alone (an
 *  older client) clear the entries, so the names it wrote are what runs. Agent ids this build does
 *  not know are kept as written, so a newer host's list survives; readers drop them. */
function fallbackListWrite(
  agents: unknown,
  entries: unknown
): { agents: string[]; entries: FallbackAgentEntry<string>[] } {
  const list = entries ?? agents
  const normalized = normalizeFallbackEntryList(list, [
    ...FALLBACK_AGENT_CHOICES,
    ...unknownFallbackAgents(list)
  ])
  return {
    agents: fallbackAgentsOfEntries(normalized),
    entries: entries && needsFallbackEntries(normalized) ? normalized : []
  }
}

/** What a bot-chat list write saves; see fallbackListWrite. */
export function sharedFallbackSettingWrite(updates: SharedFallbackEntriesSettings): {
  sharedFallbackAgents: string[]
  sharedFallbackEntries: FallbackAgentEntry<string>[]
} {
  const { agents, entries } = fallbackListWrite(
    updates.sharedFallbackAgents,
    updates.sharedFallbackEntries
  )
  return { sharedFallbackAgents: agents, sharedFallbackEntries: entries }
}

/** What a worker list write saves; see fallbackListWrite. */
export function sharedWorkerFallbackSettingWrite(updates: SharedFallbackEntriesSettings): {
  sharedWorkerFallbackAgents: string[]
  sharedWorkerFallbackEntries: FallbackAgentEntry<string>[]
} {
  const { agents, entries } = fallbackListWrite(
    updates.sharedWorkerFallbackAgents ?? undefined,
    updates.sharedWorkerFallbackEntries
  )
  return { sharedWorkerFallbackAgents: agents, sharedWorkerFallbackEntries: entries }
}

type SharedFallbackSettingsUpdate = {
  sharedFallbackAgents?: string[]
  sharedFallbackEntries?: FallbackAgentEntry<string>[]
  sharedWorkerFallbackAgents?: string[]
  sharedWorkerFallbackEntries?: unknown[]
}

/** What a host saves for a settings update touching either list. The first bot-chat write on a
 *  host whose workers still read that list saves the old list as theirs, so the lists diverge
 *  from there and neither write changes the other list. */
export function sharedFallbackSettingsUpdate(
  updates: SharedFallbackEntriesSettings,
  current: SharedFallbackEntriesSettings
): SharedFallbackSettingsUpdate {
  const chat = 'sharedFallbackEntries' in updates || 'sharedFallbackAgents' in updates
  const worker = 'sharedWorkerFallbackEntries' in updates || 'sharedWorkerFallbackAgents' in updates
  const saved: SharedFallbackSettingsUpdate = {}
  if (chat) {
    Object.assign(saved, sharedFallbackSettingWrite(updates))
  }
  if (worker) {
    Object.assign(saved, sharedWorkerFallbackSettingWrite(updates))
  } else if (chat && !hasSavedWorkerFallbackList(current)) {
    // A profile can hold anything here; a malformed list copies as empty.
    const { sharedFallbackAgents: agents, sharedFallbackEntries: entries } = current
    saved.sharedWorkerFallbackAgents = Array.isArray(agents) ? [...agents] : []
    saved.sharedWorkerFallbackEntries = Array.isArray(entries) ? [...entries] : []
  }
  return saved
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

/** Where `current` sits in `order`: its agent, model and effort, else its agent and model, else the
 *  entry for its agent's default model (which was written out since), else its agent's first entry.
 *  -1 when its agent is not in the order. */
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
  if (model !== -1) {
    return model
  }
  const onDefault = order.findIndex((entry) => entry.agent === current.agent && !entry.model)
  return onDefault !== -1 ? onDefault : order.findIndex((entry) => entry.agent === current.agent)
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
