// One ```orca-ui block's A2UI messages, read while the reply streams (complete parts only) or once
// it's finished (everything, with A2UI VALIDATION_FAILED issues for what's wrong).

import type { z } from 'zod'
import { OrcaUiMessageSchema, type OrcaUiComponent, type OrcaUiMessage } from './orca-ui-catalog'
import { parseOrcaUiPartialJson } from './orca-ui-partial-json'
import { orcaUiPointer } from './orca-ui-data-model'

/** Largest inline block, in UTF-16 units; a bigger card belongs in a file (`::orca-ui{file=…}`). */
export const ORCA_UI_BLOCK_MAX_LENGTH = 128 * 1024
/** Largest card file, as the host reads it (the visual read cap). */
export const ORCA_UI_FILE_MAX_LENGTH = 512 * 1024

/** An A2UI renderer-to-agent `error` (VALIDATION_FAILED), plus which message of the block it's in. */
export type OrcaUiIssue = {
  code: 'VALIDATION_FAILED'
  surfaceId: string
  /** JSON Pointer inside the message (e.g. /updateComponents/components/2/text); "/" for the block. */
  path: string
  message: string
  /** Index of the message in the block, or null for a problem with the block as a whole. */
  messageIndex: number | null
}

export type OrcaUiBlock = {
  messages: OrcaUiMessage[]
  issues: OrcaUiIssue[]
}

const MESSAGE_KINDS = ['createSurface', 'updateComponents', 'updateDataModel', 'deleteSurface']

export function orcaUiIssue(
  message: string,
  path = '/',
  messageIndex: number | null = null,
  surfaceId = ''
): OrcaUiIssue {
  return { code: 'VALIDATION_FAILED', surfaceId, path, message, messageIndex }
}

function lineAndColumn(text: string, offset: number): string {
  const before = text.slice(0, offset)
  const line = before.split('\n').length
  return `line ${line}, column ${offset - before.lastIndexOf('\n')}`
}

function surfaceIdOf(raw: Record<string, unknown>): string {
  for (const kind of MESSAGE_KINDS) {
    const body = raw[kind] as Record<string, unknown> | undefined
    if (body && typeof body.surfaceId === 'string') {
      return body.surfaceId
    }
  }
  return ''
}

function zodIssues(error: z.ZodError, index: number, surfaceId: string): OrcaUiIssue[] {
  return error.issues.map((entry) => {
    const path = orcaUiPointer(entry.path.map(String))
    // A union reports one "invalid input" for its own path; name the deepest branch's reason instead.
    const nested = 'errors' in entry && Array.isArray(entry.errors) ? entry.errors.flat() : []
    const deepest = nested.toSorted((a, b) => b.path.length - a.path.length)[0]
    return deepest
      ? orcaUiIssue(
          deepest.message,
          orcaUiPointer([...entry.path, ...deepest.path].map(String)),
          index,
          surfaceId
        )
      : orcaUiIssue(entry.message, path, index, surfaceId)
  })
}

/** Checks one message against the spec; picks the schema by its kind so errors point inside it. */
export function validateOrcaUiMessage(
  raw: unknown,
  index: number
): { message: OrcaUiMessage } | { issues: OrcaUiIssue[] } {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    return { issues: [orcaUiIssue('A message must be a JSON object', '/', index)] }
  }
  const record = raw as Record<string, unknown>
  const surfaceId = surfaceIdOf(record)
  const kinds = Object.keys(record).filter((key) => key !== 'version')
  if (kinds.length !== 1 || !MESSAGE_KINDS.includes(kinds[0])) {
    const kindsList = MESSAGE_KINDS.join(', ')
    return {
      issues: [
        orcaUiIssue(
          `A message holds "version" and exactly one of ${kindsList}`,
          '/',
          index,
          surfaceId
        )
      ]
    }
  }
  if (kinds[0] === 'updateDataModel') {
    const body = record.updateDataModel
    if (typeof body === 'object' && body !== null && !('value' in body)) {
      return { issues: [orcaUiIssue('Required', '/updateDataModel/value', index, surfaceId)] }
    }
  }
  const parsed = OrcaUiMessageSchema.safeParse(raw)
  return parsed.success
    ? { message: raw as OrcaUiMessage }
    : { issues: zodIssues(parsed.error, index, surfaceId) }
}

function isComponentLike(value: unknown): value is OrcaUiComponent {
  return (
    typeof value === 'object' &&
    value !== null &&
    typeof (value as OrcaUiComponent).id === 'string' &&
    typeof (value as OrcaUiComponent).component === 'string'
  )
}

// A streamed card's finished components are checked again on every delta: remember the verdicts.
const componentVerdicts = new Map<string, boolean>()

function isValidComponent(component: OrcaUiComponent): boolean {
  const key = JSON.stringify(component)
  let valid = componentVerdicts.get(key)
  if (valid === undefined) {
    valid =
      'message' in
      validateOrcaUiMessage(
        { version: '1.0', updateComponents: { surfaceId: 'x', components: [component] } },
        0
      )
    if (componentVerdicts.size >= 2048) {
      componentVerdicts.delete(componentVerdicts.keys().next().value as string)
    }
    componentVerdicts.set(key, valid)
  }
  return valid
}

/** The complete, valid parts of a message the stream cut off, so a card grows as it streams. */
function salvage(raw: unknown, done: (value: object) => boolean): OrcaUiMessage | null {
  if (typeof raw !== 'object' || raw === null) {
    return null
  }
  const record = raw as Record<string, Record<string, unknown> | undefined>
  const body = record.createSurface ?? record.updateComponents
  if (!body || typeof body.surfaceId !== 'string') {
    return null
  }
  const components = (Array.isArray(body.components) ? body.components : []).filter(
    (entry: unknown) => isComponentLike(entry) && done(entry) && isValidComponent(entry)
  ) as OrcaUiComponent[]
  if (record.createSurface) {
    const dataModel = body.dataModel
    return {
      version: '1.0',
      createSurface: {
        surfaceId: body.surfaceId,
        ...(typeof body.catalogId === 'string' ? { catalogId: body.catalogId } : {}),
        components,
        ...(typeof dataModel === 'object' && dataModel !== null && done(dataModel)
          ? { dataModel: dataModel as Record<string, unknown> }
          : {})
      }
    }
  }
  return components.length > 0
    ? { version: '1.0', updateComponents: { surfaceId: body.surfaceId, components } }
    : null
}

// The same text is parsed by the chat's fold and by the block drawing it, and again on every redraw
// while a reply streams: recent results are kept by a hash of their text, which isn't retained.
const recent = new Map<string, OrcaUiBlock>()
const RECENT_LIMIT = 32

function textKey(text: string): string {
  let a = 0x811c9dc5
  let b = 0x01000193
  for (let index = 0; index < text.length; index += 1) {
    const code = text.charCodeAt(index)
    a = Math.imul(a ^ code, 0x01000193)
    b = Math.imul(b ^ code, 0x5bd1e995) + index
  }
  return `${text.length}:${(a >>> 0).toString(36)}:${(b >>> 0).toString(36)}`
}

/** Reads a block. Streaming shows only what's complete and never reports problems yet. */
export function parseOrcaUiBlock(
  source: string,
  final: boolean,
  maxLength = ORCA_UI_BLOCK_MAX_LENGTH
): OrcaUiBlock {
  // Renderers may hand over the fence with a trailing newline the fold's own scan drops.
  const text = source.trimEnd()
  if (text.length > maxLength) {
    // Why: rejected without hashing a block that may be megabytes long.
    return parseUncached(text, final, maxLength)
  }
  const key = `${final ? 1 : 0}${maxLength}:${textKey(text)}`
  const hit = recent.get(key)
  if (hit) {
    return hit
  }
  const block = parseUncached(text, final, maxLength)
  if (recent.size >= RECENT_LIMIT) {
    recent.delete(recent.keys().next().value as string)
  }
  recent.set(key, block)
  return block
}

function parseUncached(source: string, final: boolean, maxLength: number): OrcaUiBlock {
  const fail = (message: string): OrcaUiBlock => ({
    messages: [],
    issues: final ? [orcaUiIssue(message)] : []
  })
  if (source.length > maxLength) {
    return fail(
      maxLength === ORCA_UI_BLOCK_MAX_LENGTH
        ? 'The block is over 128 KB; write the card to a file and use ::orca-ui{file="…"}'
        : 'The card file is over 512 KB'
    )
  }
  const parsed = parseOrcaUiPartialJson(source)
  if (parsed.kind === 'empty') {
    return fail('The block is empty')
  }
  if (parsed.kind === 'error') {
    return fail(
      `The JSON doesn't parse: ${parsed.message} at ${lineAndColumn(source, parsed.offset)}`
    )
  }
  if (parsed.kind === 'partial' && final) {
    return fail('The JSON ends early: a bracket or quote is never closed')
  }
  const done = (value: object): boolean =>
    parsed.kind === 'complete' || !parsed.incomplete.has(value)
  const list = Array.isArray(parsed.value) ? parsed.value : [parsed.value]
  const messages: OrcaUiMessage[] = []
  const issues: OrcaUiIssue[] = []
  list.forEach((raw, index) => {
    if (typeof raw === 'object' && raw !== null && !done(raw)) {
      const partial = salvage(raw, done)
      if (partial) {
        messages.push(partial)
      }
      return
    }
    const result = validateOrcaUiMessage(raw, index)
    if ('message' in result) {
      messages.push(result.message)
    } else if (final) {
      issues.push(...result.issues)
    }
  })
  return { messages, issues }
}
