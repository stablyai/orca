import { homedir } from 'node:os'
import { join, sep } from 'node:path'
import { resolveAbsoluteDirOverride } from '../../file-access/absolute-dir-override'
import { normalizeRuntimePathForComparison } from '../../file-access/cross-platform-path'

/** Drop trailing separators so `~/.qwen` and `~/.qwen/` share one scan root. */
function canonicalizeQwenScanRoot(path: string): string {
  // Keep literal trailing backslashes on POSIX; only strip this platform's separator.
  const trailing = new RegExp(`[${sep === '\\' ? '\\\\' : '/'}]+$`)
  const trimmed = path.replace(trailing, '')
  return trimmed.length > 0 ? trimmed : path
}

/** Qwen resolves `~/` and `~\` on every platform before applying absolute-path rules. */
function expandLeadingHomePath(input: string, home: string): string {
  if (input === '~') {
    return home
  }
  if (input.startsWith(`~${sep}`) || input.startsWith('~/') || input.startsWith('~\\')) {
    return join(home, input.slice(2))
  }
  return input
}

function resolveQwenHomeOverride(
  env: Record<string, string | undefined>,
  home: string
): string | undefined {
  // Relative QWEN_HOME values are ignored; Orca's cwd is not Qwen's config cwd.
  const expanded = expandLeadingHomePath(env.QWEN_HOME?.trim() ?? '', home)
  return resolveAbsoluteDirOverride(expanded, '', process.platform) || undefined
}

/** Qwen Code global config root; honors absolute `QWEN_HOME` and falls back to `~/.qwen`. */
export function resolveQwenHomeDir(
  env: Record<string, string | undefined> = process.env,
  home: string = homedir()
): string {
  return resolveQwenHomeOverride(env, home) ?? join(home, '.qwen')
}

/** Matches Qwen `Storage.getRuntimeBaseDir()`: runtime dir when pinned, else home. */
export function resolveQwenRuntimeBaseDir(
  env: Record<string, string | undefined> = process.env,
  home: string = homedir()
): string {
  const expanded = expandLeadingHomePath(env.QWEN_RUNTIME_DIR?.trim() ?? '', home)
  const runtime = resolveAbsoluteDirOverride(expanded, '', process.platform)
  return runtime || resolveQwenHomeDir(env, home)
}

/** Directory containing `token-usage-YYYY-MM.jsonl` shards under one runtime root. */
export function resolveQwenTokenUsageDir(
  env: Record<string, string | undefined> = process.env,
  home: string = homedir()
): string {
  return join(resolveQwenRuntimeBaseDir(env, home), 'usage')
}

/** Deduplicated runtime roots for scanning token shards and session attribution. */
export function resolveQwenScanRoots(
  env: Record<string, string | undefined> = process.env,
  home: string = homedir(),
  managedAccountHomes: readonly string[] = []
): string[] {
  // Comparison keys collapse trailing-slash / case variants; values keep a usable FS path.
  const rootsByKey = new Map<string, string>()
  const addRoot = (raw: string): void => {
    const canonical = canonicalizeQwenScanRoot(raw)
    const key = normalizeRuntimePathForComparison(canonical)
    if (!rootsByKey.has(key)) {
      rootsByKey.set(key, canonical)
    }
  }
  addRoot(resolveQwenHomeDir(env, home))
  const runtimeOnly = expandLeadingHomePath(env.QWEN_RUNTIME_DIR?.trim() ?? '', home)
  const runtimeDir = resolveAbsoluteDirOverride(runtimeOnly, '', process.platform)
  if (runtimeDir) {
    addRoot(runtimeDir)
  }
  for (const accountHome of managedAccountHomes) {
    const trimmed = accountHome.trim()
    if (trimmed) {
      addRoot(trimmed)
    }
  }
  return [...rootsByKey.values()].sort((left, right) => left.localeCompare(right))
}
