import { homedir } from 'node:os'
import { join, sep } from 'node:path'
import { resolveAbsoluteDirOverride } from '../../file-access/absolute-dir-override'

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
  const roots = new Set<string>()
  roots.add(resolveQwenHomeDir(env, home))
  const runtimeOnly = expandLeadingHomePath(env.QWEN_RUNTIME_DIR?.trim() ?? '', home)
  const runtimeDir = resolveAbsoluteDirOverride(runtimeOnly, '', process.platform)
  if (runtimeDir) {
    roots.add(runtimeDir)
  }
  for (const accountHome of managedAccountHomes) {
    const trimmed = accountHome.trim()
    if (trimmed) {
      roots.add(trimmed)
    }
  }
  return [...roots].sort((left, right) => left.localeCompare(right))
}
