import { MAIN_WINDOW_KEY, type WorkspaceIdentity } from './window-claims'

export type PreloadAppWindowKind = 'main' | 'project' | 'workspace' | 'tab' | 'dashboard' | 'space'

export const OWNERSHIP_GET_CHANNEL = 'ownership:get'
export const OWNERSHIP_CHANGED_CHANNEL = 'ownership:changed'
export const OWNERSHIP_SELECT_CHANNEL = 'ownership:select'
export const OWNERSHIP_CREATED_ELSEWHERE_CHANNEL = 'ownership:createdElsewhere'

export type WorkspaceCreatedElsewhereEvent = {
  readonly workspace: WorkspaceIdentity
  readonly windowKey: string
}

const WINDOW_KEY_ARG_PREFIX = '--orca-window-key='
const WINDOW_KIND_ARG_PREFIX = '--orca-window-kind='

const VALID_WINDOW_KINDS: ReadonlySet<string> = new Set<PreloadAppWindowKind>([
  'main',
  'project',
  'workspace',
  'tab',
  'dashboard',
  'space'
])

export function formatWindowIdentityArguments(
  windowKey: string,
  windowKind: PreloadAppWindowKind
): string[] {
  return [`${WINDOW_KEY_ARG_PREFIX}${windowKey}`, `${WINDOW_KIND_ARG_PREFIX}${windowKind}`]
}

export function parseWindowIdentityArguments(argv: readonly string[]): {
  windowKey: string
  windowKind: PreloadAppWindowKind
} {
  let windowKey = MAIN_WINDOW_KEY
  let windowKind: PreloadAppWindowKind = 'main'
  for (const arg of argv) {
    if (arg.startsWith(WINDOW_KEY_ARG_PREFIX)) {
      const candidate = arg.slice(WINDOW_KEY_ARG_PREFIX.length)
      if (candidate.length > 0) {
        windowKey = candidate
      }
    } else if (arg.startsWith(WINDOW_KIND_ARG_PREFIX)) {
      const candidate = arg.slice(WINDOW_KIND_ARG_PREFIX.length)
      if (VALID_WINDOW_KINDS.has(candidate)) {
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: guarded by VALID_WINDOW_KINDS membership above.
        windowKind = candidate as PreloadAppWindowKind
      }
    }
  }
  return { windowKey, windowKind }
}
