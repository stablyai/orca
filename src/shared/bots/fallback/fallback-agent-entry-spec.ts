// The CLI's fallback entry syntax: agent[:model[@effort]], comma-separated.
import { AGENT_EFFORT_LEVEL } from '../../agent-launch/choices/agent-effort-level'
import { FALLBACK_AGENTS_MAX } from './shared-fallback-agents'
import {
  fallbackEffortOffered,
  fallbackEntryKey,
  fallbackModelRefusal,
  type FallbackAgentEntry
} from './fallback-agent-entries'

export const FALLBACK_ENTRY_SYNTAX = 'agent[:model[@effort]]'

export type ParsedFallbackEntries<A extends string> =
  | { entries: FallbackAgentEntry<A>[] }
  | { error: string; unknownAgent?: string }

/** Agent ids hold no ":", so the model is everything after the first one. Model ids may hold ":"
 *  and "@" (`qwen3:8b`, `model@20250514`), so only a last "@" followed by an effort word (a letter,
 *  then letters, digits or dashes) splits off an effort. A trailing "@" ends a model with no
 *  effort, so a model that itself ends in "@latest" reads back as `vertex/model@latest@`. */
export function parseFallbackEntrySpec<A extends string>(
  word: string,
  allowed: readonly A[]
): FallbackAgentEntry<A> | { error: string; unknownAgent?: string } {
  const colon = word.indexOf(':')
  const raw = (colon === -1 ? word : word.slice(0, colon)).trim()
  const name = raw.toLowerCase()
  const agent = allowed.find((entry) => entry === raw) ?? allowed.find((entry) => entry === name)
  if (agent === undefined) {
    return { error: `Unknown agent "${name}".`, unknownAgent: name }
  }
  if (colon === -1) {
    return { agent }
  }
  // Not trimmed: a space left in a word was escaped, so it is part of the model id.
  const rest = word.slice(colon + 1)
  const at = rest.lastIndexOf('@')
  const bare = rest.endsWith('@')
  const effort =
    !bare && at > 0 && AGENT_EFFORT_LEVEL.test(rest.slice(at + 1)) ? rest.slice(at + 1) : ''
  const model = bare ? rest.slice(0, -1) : effort ? rest.slice(0, at) : rest
  if (!model) {
    return { error: `"${word}" names no model; use ${FALLBACK_ENTRY_SYNTAX}.` }
  }
  const refusal = fallbackModelRefusal(agent, model)
  if (refusal) {
    return { error: refusal }
  }
  if (effort && !fallbackEffortOffered(agent, model, effort)) {
    return { error: `${agent} model "${model}" does not offer effort "${effort}".` }
  }
  return effort ? { agent, model, effort } : { agent, model }
}

// A model id may hold the list's own separators; a backslash keeps one inside its entry.
const ENTRY_WORD = /(?:\\[\\,\s]|[^\s,])+/g
const escapeModel = (model: string): string => model.replace(/[\\,\s]/g, '\\$&')
const unescapeWord = (word: string): string => word.replace(/\\([\\,\s])/g, '$1')

/** The entry words of a comma- or space-separated list, with escaped separators read back. */
export const splitFallbackEntryWords = (raw: string): string[] =>
  (raw.match(ENTRY_WORD) ?? []).map(unescapeWord)

/** An ordered, comma- or space-separated list of entries: no repeats, at most five. */
export function parseFallbackEntryList<A extends string>(
  raw: string,
  allowed: readonly A[]
): ParsedFallbackEntries<A> {
  const entries: FallbackAgentEntry<A>[] = []
  for (const word of splitFallbackEntryWords(raw)) {
    const entry = parseFallbackEntrySpec(word, allowed)
    if ('error' in entry) {
      return entry
    }
    entries.push(entry)
  }
  if (new Set(entries.map(fallbackEntryKey)).size !== entries.length) {
    return { error: 'List each agent and model once.' }
  }
  if (entries.length > FALLBACK_AGENTS_MAX) {
    return { error: `List at most ${FALLBACK_AGENTS_MAX} fallback agents.` }
  }
  return { entries }
}

/** The entry as `parseFallbackEntryList` reads it back: a separator in its model is escaped,
 *  and a model whose own tail would read as an effort (or as the no-effort mark) gets that mark. */
export function formatFallbackEntry(entry: FallbackAgentEntry<string>): string {
  if (!entry.model) {
    return entry.agent
  }
  const at = entry.model.lastIndexOf('@')
  const ambiguous =
    entry.model.endsWith('@') || (at > 0 && AGENT_EFFORT_LEVEL.test(entry.model.slice(at + 1)))
  const tail = entry.effort ? `@${entry.effort}` : ambiguous ? '@' : ''
  return `${entry.agent}:${escapeModel(entry.model)}${tail}`
}
