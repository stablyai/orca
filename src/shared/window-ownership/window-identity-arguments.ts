import { MAIN_WINDOW_KEY } from './window-claims'

const PRELOAD_WINDOW_KINDS = [
  'main',
  'project',
  'bot',
  'workspace',
  'tab',
  'activity',
  'dashboard',
  'space'
] as const

export type PreloadWindowKind = (typeof PRELOAD_WINDOW_KINDS)[number]

export function isPreloadWindowKind(value: unknown): value is PreloadWindowKind {
  return PRELOAD_WINDOW_KINDS.some((kind) => kind === value)
}

const WINDOW_KEY_PREFIX = '--orca-window-key='
const WINDOW_KIND_PREFIX = '--orca-window-kind='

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
      if (isPreloadWindowKind(value)) {
        return value
      }
    }
  }
  return 'main'
}
