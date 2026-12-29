import {
  NODE_RUNTIME_ASSETS,
  NODE_RUNTIME_COMPAT_ASSETS,
  NODE_RUNTIME_PIN,
  nodeRuntimeAsset,
  nodeRuntimeAssetVersion
} from '../../node-runtime/node-runtime-pin'
import type { OrcadPreflightRuntimeIdentity } from './orcad-profile-preflight'

/** What a Node slot's candidate must report: a pinned runtime build, never a host Node. */
export const ORCAD_NODE_RUNTIME_IDENTITY: OrcadPreflightRuntimeIdentity = orcadNodeRuntimeIdentity()

/** The pinned Node build for one target; a target may pin a newer build of the pin's line (riscv64, nodejs/node#67655). */
export function orcadNodeRuntimeIdentity(target?: string): OrcadPreflightRuntimeIdentity {
  const asset = target ? nodeRuntimeAsset(target) : undefined
  return {
    runtime: 'node',
    runtimeVersion: asset ? nodeRuntimeAssetVersion(asset) : NODE_RUNTIME_PIN.version
  }
}

/** Every Node build the pin tables name, for a caller that knows no target. */
export const ORCAD_PINNED_NODE_RUNTIME_IDENTITIES: readonly OrcadPreflightRuntimeIdentity[] = [
  ...new Set(
    Object.values({ ...NODE_RUNTIME_ASSETS, ...NODE_RUNTIME_COMPAT_ASSETS }).map((asset) =>
      nodeRuntimeAssetVersion(asset)
    )
  )
].map((runtimeVersion) => ({ runtime: 'node' as const, runtimeVersion }))
