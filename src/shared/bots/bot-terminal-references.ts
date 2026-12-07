// A terminal link an agent writes in Bot Chat or an Item: `[words](terminal:<handle>)` or
// `[words](terminal:<environment>:<handle>)`. Handles are scoped to the host that issued them.

const TERMINAL_LINK_PREFIX = 'terminal:'
const TERMINAL_HANDLE_PATTERN = /^term_[A-Za-z0-9_-]{1,128}$/
const MAX_ENVIRONMENT_SELECTOR_LENGTH = 256

function hasControlChar(value: string): boolean {
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index)
    if (code <= 0x1f || code === 0x7f) {
      return true
    }
  }
  return false
}

export type BotTerminalReference = {
  /** Target host/environment name or id; null means the current chat or item's host. */
  environment: string | null
  handle: string
}

export type TerminalEnvironmentMatchResult<T> =
  | { kind: 'matched'; item: T }
  | { kind: 'ambiguous'; items: T[] }
  | { kind: 'missing' }

function decodeEnvironmentSelector(raw: string): string | null {
  if (!raw || raw.includes('//') || /\s/.test(raw)) {
    return null
  }
  let decoded = raw
  try {
    decoded = decodeURIComponent(raw)
  } catch {
    return null
  }
  const trimmed = decoded.trim()
  if (!trimmed || trimmed.length > MAX_ENVIRONMENT_SELECTOR_LENGTH || hasControlChar(trimmed)) {
    return null
  }
  return trimmed
}

/** Parses `terminal:<handle>` or `terminal:<environment>:<handle>`, else null. */
export function parseBotTerminalReference(
  target: string | null | undefined
): BotTerminalReference | null {
  if (!target || !target.startsWith(TERMINAL_LINK_PREFIX)) {
    return null
  }
  const rest = target.slice(TERMINAL_LINK_PREFIX.length)
  if (!rest || /\s/.test(rest) || hasControlChar(rest)) {
    return null
  }
  const lastColon = rest.lastIndexOf(':')
  if (lastColon === -1) {
    return TERMINAL_HANDLE_PATTERN.test(rest) ? { environment: null, handle: rest } : null
  }
  const handle = rest.slice(lastColon + 1)
  if (!TERMINAL_HANDLE_PATTERN.test(handle)) {
    return null
  }
  const environment = decodeEnvironmentSelector(rest.slice(0, lastColon))
  if (!environment) {
    return null
  }
  return { environment, handle }
}

/** Formats `[title](terminal:<handle>)` or `[title](terminal:<environment>:<handle>)`. */
export function botTerminalReference(
  title: string,
  handle: string,
  environment?: string | null
): string {
  const words = title
    .replace(/[[\]]/g, (bracket) => (bracket === '[' ? '(' : ')'))
    .replace(/\\/g, '\\\\')
    .replace(/\s+/g, ' ')
    .trim()
  const env = environment?.trim()
  const encodedEnv = env
    ? encodeURIComponent(env).replace(/[()]/g, (char) => (char === '(' ? '%28' : '%29'))
    : null
  const destination = encodedEnv
    ? `${TERMINAL_LINK_PREFIX}${encodedEnv}:${handle}`
    : `${TERMINAL_LINK_PREFIX}${handle}`
  return `[${words || handle}](${destination})`
}

export function isLocalTerminalEnvironment(environment: string | null | undefined): boolean {
  return environment?.trim().toLowerCase() === 'local'
}

/** Resolves an environment selector against known hosts by id, `runtime:<id>`, runtimeId, or name. */
export function resolveTerminalEnvironmentMatch<
  T extends { id: string; name: string; runtimeId?: string | null }
>(selector: string, candidates: readonly T[]): TerminalEnvironmentMatchResult<T> {
  const trimmed = selector.trim()
  if (!trimmed) {
    return { kind: 'missing' }
  }
  const bareId = trimmed.startsWith('runtime:') ? trimmed.slice('runtime:'.length) : trimmed
  const byId = candidates.filter(
    (candidate) =>
      candidate.id === trimmed ||
      candidate.id === bareId ||
      `runtime:${candidate.id}` === trimmed ||
      (candidate.runtimeId != null && candidate.runtimeId === trimmed)
  )
  if (byId.length === 1) {
    return { kind: 'matched', item: byId[0]! }
  }
  if (byId.length > 1) {
    return { kind: 'ambiguous', items: byId }
  }
  const lowered = trimmed.toLowerCase()
  const byName = candidates.filter((candidate) => candidate.name.trim().toLowerCase() === lowered)
  if (byName.length === 1) {
    return { kind: 'matched', item: byName[0]! }
  }
  if (byName.length > 1) {
    return { kind: 'ambiguous', items: byName }
  }
  return { kind: 'missing' }
}
