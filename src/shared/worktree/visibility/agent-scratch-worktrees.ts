import {
  createNormalizedPathInsideOrEqualMatcher,
  normalizeRuntimePathForComparison
} from '../../file-access/cross-platform-path'
import {
  createWorktreeVisibilitySourceMatcher,
  hasBuiltInWorktreeVisibilityCandidate,
  type WorktreeVisibilitySourceMatcher
} from './visibility-sources'

/** Restrict agent scratch matches to reserved repo-root paths; broader matches hide user worktrees (#9388). */
const AGENT_SCRATCH_PATH_PREFIXES: readonly (readonly string[])[] = [
  ['.claude', 'worktrees'],
  ['.gsd-workspaces']
]

export type AgentScratchWorktreePathMatcher = (worktreePath: string) => boolean

function hasSwarmSegmentAfterWorktrees(segments: readonly string[], worktreesIdx: number): boolean {
  const flatConv = segments[worktreesIdx + 1]
  const flatLeaf = segments[worktreesIdx + 2]
  if (flatConv && flatLeaf && flatLeaf.toLowerCase().startsWith('swarm-')) {
    return true
  }
  return Boolean(
    flatConv === 'v1' &&
    segments[worktreesIdx + 2] &&
    segments[worktreesIdx + 3] &&
    segments[worktreesIdx + 4] &&
    segments[worktreesIdx + 5]?.toLowerCase().startsWith('swarm-')
  )
}

/**
 * Matches Antigravity Swarm scratch worktrees (`<appData>/worktrees/<convId>/swarm-*`) under
 * `.gemini/<product>/`, `.gemini/sessions/<slot>/`, or `antigravity-session-slots/<slot>/`.
 * Returns the matched `worktrees` root key or null.
 */
function matchAntigravitySwarmWorktreesRoot(normalizedPath: string): string | null {
  const lower = normalizedPath.toLowerCase()
  if (!lower.includes('/worktrees/') || !lower.includes('/swarm-')) {
    return null
  }
  const segments = normalizedPath.split('/')
  for (let i = 0; i < segments.length; i += 1) {
    const seg = segments[i].toLowerCase()
    let worktreesIdx = -1
    if (seg === '.gemini') {
      if (
        segments[i + 1]?.toLowerCase() === 'sessions' &&
        segments[i + 2] &&
        segments[i + 3]?.toLowerCase() === 'worktrees'
      ) {
        worktreesIdx = i + 3
      } else if (segments[i + 1] && segments[i + 2]?.toLowerCase() === 'worktrees') {
        worktreesIdx = i + 2
      }
    } else if (
      seg === 'antigravity-session-slots' &&
      segments[i + 1] &&
      segments[i + 2]?.toLowerCase() === 'worktrees'
    ) {
      worktreesIdx = i + 2
    }
    if (worktreesIdx !== -1 && hasSwarmSegmentAfterWorktrees(segments, worktreesIdx)) {
      return segments.slice(0, worktreesIdx + 1).join('/')
    }
  }
  return null
}

function isSupersededByBase(
  sourceRootKey: string,
  normalizedCandidate: string,
  configuredWorktreeBasePaths: readonly string[]
): boolean {
  for (let i = 0; i < configuredWorktreeBasePaths.length; i += 1) {
    const basePath = configuredWorktreeBasePaths[i]
    const baseKey = normalizeRuntimePathForComparison(basePath)
    const contains = createNormalizedPathInsideOrEqualMatcher(basePath)
    if (
      contains(normalizedCandidate) &&
      (baseKey === sourceRootKey ||
        (baseKey.length > sourceRootKey.length &&
          baseKey.startsWith(sourceRootKey) &&
          baseKey.charCodeAt(sourceRootKey.length) === 47))
    ) {
      return true
    }
  }
  return false
}

export function isAntigravitySwarmWorktreePath(
  worktreePath: string,
  configuredWorktreeBasePaths: readonly string[] = []
): boolean {
  const normalized = normalizeRuntimePathForComparison(worktreePath)
  const rootKey = matchAntigravitySwarmWorktreesRoot(normalized)
  if (!rootKey) {
    return false
  }
  return !isSupersededByBase(rootKey, normalized, configuredWorktreeBasePaths)
}

export function createAgentScratchWorktreeSourceMatcher(
  checkoutPaths: readonly string[],
  configuredWorktreeBasePaths: readonly string[]
): WorktreeVisibilitySourceMatcher {
  return createWorktreeVisibilitySourceMatcher(checkoutPaths, [], configuredWorktreeBasePaths)
}

export function createAgentScratchWorktreePathMatcher(
  checkoutPaths: readonly string[],
  configuredWorktreeBasePaths: readonly string[]
): AgentScratchWorktreePathMatcher {
  const classify = createAgentScratchWorktreeSourceMatcher(
    checkoutPaths,
    configuredWorktreeBasePaths
  )
  return (worktreePath) =>
    classify(worktreePath)?.kind === 'built-in' ||
    isAntigravitySwarmWorktreePath(worktreePath, configuredWorktreeBasePaths)
}

export function isAgentScratchWorktreePath(
  repoPath: string,
  worktreePath: string,
  configuredWorktreeBasePaths: readonly string[]
): boolean {
  if (isAntigravitySwarmWorktreePath(worktreePath, configuredWorktreeBasePaths)) {
    return true
  }
  if (!hasBuiltInWorktreeVisibilityCandidate(normalizeRuntimePathForComparison(worktreePath))) {
    return false
  }
  return createAgentScratchWorktreePathMatcher(
    [repoPath],
    configuredWorktreeBasePaths
  )(worktreePath)
}

/** Agent-created repos under these reserved containers are internal rather than user projects (#9388). */
const AGENT_SCRATCH_REPO_ROOT_SEGMENTS: readonly (readonly string[])[] = [
  ['.codex-tmp'],
  ['.codex', 'vendor_imports'],
  ['.claude', 'skills'],
  ...AGENT_SCRATCH_PATH_PREFIXES
]

const AGENT_SCRATCH_REPO_ROOT_NEEDLES: readonly string[] = AGENT_SCRATCH_REPO_ROOT_SEGMENTS.map(
  (marker) => marker.join('/')
)

export function isAgentScratchRepoRootPath(repoPath: string): boolean {
  if (isAntigravitySwarmWorktreePath(repoPath)) {
    return true
  }
  const normalized = normalizeRuntimePathForComparison(repoPath)
  let hasCandidate = false
  for (let i = 0; i < AGENT_SCRATCH_REPO_ROOT_NEEDLES.length; i += 1) {
    if (normalized.includes(AGENT_SCRATCH_REPO_ROOT_NEEDLES[i])) {
      hasCandidate = true
      break
    }
  }
  if (!hasCandidate) {
    return false
  }
  const segments = normalized.split('/')
  for (let m = 0; m < AGENT_SCRATCH_REPO_ROOT_SEGMENTS.length; m += 1) {
    if (!normalized.includes(AGENT_SCRATCH_REPO_ROOT_NEEDLES[m])) {
      continue
    }
    const marker = AGENT_SCRATCH_REPO_ROOT_SEGMENTS[m]
    // Repo scratch containers may occur anywhere above the root; worktree matches instead anchor to a registered checkout.
    for (let index = 0; index + marker.length <= segments.length; index += 1) {
      let matched = true
      for (let offset = 0; offset < marker.length; offset += 1) {
        if (segments[index + offset] !== marker[offset]) {
          matched = false
          break
        }
      }
      if (matched) {
        return true
      }
    }
  }
  return false
}
