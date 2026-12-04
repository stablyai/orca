// Internal startup setting that picks the layout path; delete with the old path once main owns layout everywhere.
// Each host resolves it once into LAYOUT_OWNER_RESOLVED_ENV before any of its modules evaluate (desktop and
// Electron serve: the index.js banner; orcad: its first import); children inherit it, renderers copy their host.

export type LayoutOwner = 'window' | 'main'
/** Default on the multiwindow branch; pass 'window' via env or flag file to force off in tests. */
export const DEFAULT_LAYOUT_OWNER: LayoutOwner = 'main'

/** Substituted by the dark builds (config/dark-build-switches.cjs); undeclared elsewhere. */
declare const ORCA_LAYOUT_OWNER: 'window' | 'main' | undefined

/** Only a build made with ORCA_LAYOUT_OWNER=main can take the new path; packaging refuses such a build. */
export const LAYOUT_OWNER_BUILD_ENABLED =
  // oxlint-disable-next-line unicorn/no-typeof-undefined -- undeclared outside dark builds; a bare read throws.
  typeof ORCA_LAYOUT_OWNER !== 'undefined' && ORCA_LAYOUT_OWNER === 'main'

/** Why a host on a shipped build stays on the window path when its setting asks for main. */
export const LAYOUT_OWNER_BUILD_DISABLED_WARNING =
  '[layout-owner] this build was made without ORCA_LAYOUT_OWNER=main; using the window path'

/** The desktop's override, either way; without it the desktop reads LAYOUT_OWNER_FLAG_FILE_NAME in userData. */
export const LAYOUT_OWNER_ENV = 'ORCA_LAYOUT_OWNER'
/** orcad and Electron serve read only this, so a desktop's choice never flips a server. */
export const SERVER_LAYOUT_OWNER_ENV = 'ORCA_SERVER_LAYOUT_OWNER'
/** The host's resolved value; every host recomputes it, so an inherited copy is a parent's. */
export const LAYOUT_OWNER_RESOLVED_ENV = 'ORCA_LAYOUT_OWNER_RESOLVED'
/** Every layout-owner variable: none may reach a user's terminal or agent, where it would switch their Orca or Vitest. */
export const LAYOUT_OWNER_ENV_KEYS = [
  LAYOUT_OWNER_ENV,
  SERVER_LAYOUT_OWNER_ENV,
  LAYOUT_OWNER_RESOLVED_ENV
] as const
export const LAYOUT_OWNER_FLAG_FILE_NAME = 'layout-owner-mode'
/** Where the desktop banner read the flag from; main compares it with the final userData. */
export const LAYOUT_OWNER_FLAG_DIR_KEY = '__orcaLayoutOwnerFlagDir'
/** Where an Electron renderer finds its main's value: preload copies it from argv. */
export const LAYOUT_OWNER_GLOBAL = '__orcaLayoutOwner'
/** Where the web client finds its serving host's value. */
export const LAYOUT_OWNER_META_NAME = 'orca-layout-owner'

const ARGUMENT_PREFIX = '--orca-layout-owner='

export function parseLayoutOwner(value: unknown): LayoutOwner | null {
  const word = typeof value === 'string' ? value.trim() : ''
  return word === 'main' || word === 'window' ? word : null
}

export function formatLayoutOwnerArgument(owner: LayoutOwner): string {
  return `${ARGUMENT_PREFIX}${owner}`
}

/** A missing or unknown argument falls back to the branch default. */
export function readLayoutOwnerArgument(argv: readonly string[]): {
  owner: LayoutOwner
  problem: string | null
} {
  const argument = argv.find((entry) => entry.startsWith(ARGUMENT_PREFIX))
  if (argument === undefined) {
    return { owner: DEFAULT_LAYOUT_OWNER, problem: 'main passed no layout owner' }
  }
  const owner = parseLayoutOwner(argument.slice(ARGUMENT_PREFIX.length))
  return owner
    ? { owner, problem: null }
    : {
        owner: DEFAULT_LAYOUT_OWNER,
        problem: `unknown layout owner ${JSON.stringify(argument)}`
      }
}

export type LayoutOwnerStartupScope = {
  [LAYOUT_OWNER_GLOBAL]?: unknown
  [LAYOUT_OWNER_FLAG_DIR_KEY]?: unknown
  document?: {
    querySelector(selector: string): { getAttribute(name: string): string | null } | null
  }
  process?: { env?: Record<string, string | undefined> }
}

/** Preload global, then the served meta tag, then the env (hosts' resolved value, or the override in tests). */
export function readStartupLayoutOwner(
  scope: LayoutOwnerStartupScope,
  warn: (message: string) => void
): LayoutOwner {
  const raw = readRawStartupLayoutOwner(scope)
  if (raw === undefined) {
    return DEFAULT_LAYOUT_OWNER
  }
  const owner = parseLayoutOwner(raw)
  if (!owner) {
    warn(
      `[layout-owner] unknown layout owner ${JSON.stringify(raw)}; using the ${DEFAULT_LAYOUT_OWNER} path`
    )
  }
  return owner ?? DEFAULT_LAYOUT_OWNER
}

function readRawStartupLayoutOwner(scope: LayoutOwnerStartupScope): unknown {
  if (scope[LAYOUT_OWNER_GLOBAL] !== undefined) {
    return scope[LAYOUT_OWNER_GLOBAL]
  }
  const meta = scope.document?.querySelector(`meta[name="${LAYOUT_OWNER_META_NAME}"]`)
  if (meta) {
    return meta.getAttribute('content') ?? undefined
  }
  const env = scope.process?.env
  return env?.[LAYOUT_OWNER_RESOLVED_ENV] ?? env?.[LAYOUT_OWNER_ENV]
}
