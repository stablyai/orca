import type { HookCommandSourcePolicy } from '../orca-yaml-hook-types'

export function resolveHookCommandSourcePolicy(
  policy: unknown,
  { hasLocalScript }: { hasLocalScript: boolean }
): HookCommandSourcePolicy {
  // Why: local-only is the authority to run local commands instead of the repo's orca.yaml.
  // A policy that outlives the last local script (Settings field cleared) would strand every
  // hook resolver on an empty command list, so setup silently never runs (#73383).
  if (policy === 'local-only' && hasLocalScript) {
    return 'local-only'
  }

  if (policy === 'run-both' || policy === 'shared-only') {
    return policy
  }

  if (policy === undefined && hasLocalScript) {
    return 'local-only'
  }

  return 'shared-only'
}
