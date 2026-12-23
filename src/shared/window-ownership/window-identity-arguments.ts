import { MAIN_WINDOW_KEY } from './window-claims'

export type PreloadWindowKind =
  | 'main'
  | 'project'
  | 'bot'
  | 'workspace'
  | 'tab'
  | 'dashboard'
  | 'botDashboard'
  | 'space'

const WINDOW_KEY_PREFIX = '--orca-window-key='
const WINDOW_KIND_PREFIX = '--orca-window-kind='

const VALID_WINDOW_KINDS: ReadonlySet<string> = new Set<PreloadWindowKind>([
  'main',
  'project',
  'bot',
  'workspace',
  'tab',
  'dashboard',
  'botDashboard',
  'space'
])

export function formatWindowKeyArgument(windowKey: string): string {
  return `${WINDOW_KEY_PREFIX}${windowKey}`
}

export function formatWindowKindArgument(kind: PreloadWindowKind): string {
  return `${WINDOW_KIND_PREFIX}${kind}`
}

export function readWindowKeyArgument(argv: readonly string[]): string {
  for (const argument of argv) {
    if (argument.startsWith(WINDOW_KEY_PREFIX)) {
      const value = argument.slice(WINDOW_KEY_PREFIX.length).trim()
      if (value.length > 0) {
        return value
      }
    }
  }
  return MAIN_WINDOW_KEY
}

export function readWindowKindArgument(argv: readonly string[]): PreloadWindowKind {
  for (const argument of argv) {
    if (argument.startsWith(WINDOW_KIND_PREFIX)) {
      const value = argument.slice(WINDOW_KIND_PREFIX.length).trim()
      if (VALID_WINDOW_KINDS.has(value)) {
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: validated against VALID_WINDOW_KINDS.
        return value as PreloadWindowKind
      }
    }
  }
  return 'main'
}
