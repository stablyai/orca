import { createHash } from 'node:crypto'
import { canonicalizeCapabilitySet } from '../capabilities/plugin-capabilities'
import {
  pluginExecutionAllows,
  type PluginExecutionProfile
} from '../contributions/plugin-execution-profile'
import type { PluginManifest } from '../manifest/plugin-manifest'
import { isPluginJsonObject } from '../manifest/plugin-json-object'
import {
  PLUGIN_CONTRIBUTION_POINT_POLICY,
  PLUGIN_CONTRIBUTION_POINTS,
  type PluginContributionPoint
} from '../contributions/plugin-contribution-points'

type PluginConsentSubject = Pick<PluginManifest, 'capabilities' | 'main'> & {
  execution?: PluginExecutionProfile
  contributes?: Partial<Record<PluginContributionPoint, readonly unknown[]>>
}

// Why from the policy table: a new point must decide here, not be missed by a hand-kept list.
const CONTENT_BOUND_POINTS = PLUGIN_CONTRIBUTION_POINTS.filter(
  (point) => PLUGIN_CONTRIBUTION_POINT_POLICY[point].bindsContent
)

export function hasDeclarativePluginContributions(manifest: PluginConsentSubject): boolean {
  return CONTENT_BOUND_POINTS.some((point) => (manifest.contributes?.[point]?.length ?? 0) > 0)
}

// Why v1 too: a worker or panel update must not swap code under an old approval, even though
// binding them re-prompts every existing install once.
function bindsExecutableContent(manifest: PluginConsentSubject): boolean {
  return manifest.execution === undefined
    ? manifest.main !== undefined ||
        (manifest.contributes?.panels?.length ?? 0) > 0 ||
        (manifest.contributes?.customEditors?.length ?? 0) > 0
    : pluginExecutionAllows(manifest.execution, 'sandboxed-ui')
}

/** Whether approval names exact package bytes, so any byte change needs a new review. */
export function requiresPluginContentApproval(manifest: PluginConsentSubject): boolean {
  return hasDeclarativePluginContributions(manifest) || bindsExecutableContent(manifest)
}

// Bound by value too: a catalog or preview fingerprint can have no resolved content identity, and
// consent renders every field, so description is included. Sorted so ordering is not a new grant.
function canonicalizeLinkRoutes(manifest: PluginConsentSubject): string {
  const entries = (manifest.contributes?.linkRoutes ?? [])
    .map((route) =>
      isPluginJsonObject(route)
        ? `${String(route.hostname)}\0${String(route.destination)}\0${typeof route.description === 'string' ? route.description : ''}`
        : ''
    )
    // map already copied; the phone's Hermes engine lacks toSorted.
    .sort()
  return entries.length > 0 ? `\0link-routes:${entries.join('\n')}` : ''
}

/**
 * Consent covers both the declared host capabilities and whether the plugin
 * executes trusted Node code. A panel-only update that adds `main` crosses a
 * trust boundary even when its capability list is unchanged.
 */
export function canonicalizePluginConsent(
  manifest: PluginConsentSubject,
  contentIdentity?: string
): string {
  const capabilities = canonicalizeCapabilitySet(manifest.capabilities)
  // Why: a data pack that becomes declarative (e.g. adds alias commands) binds no new bytes, yet
  // crossed the one-click boundary. Data stays out so content packs keep their approval.
  const executionIdentity =
    manifest.execution === undefined || manifest.execution === 'data'
      ? ''
      : `\0execution:${manifest.execution}`
  const workerIdentity = manifest.main === undefined ? '' : '\0trusted-node-worker'
  const executableIdentity = bindsExecutableContent(manifest)
    ? `\0executable-content:${contentIdentity ?? 'unresolved'}`
    : ''
  // Declarative bytes execute later under user or agent authority, so
  // approval is bound to their immutable install/dev-tree identity.
  const declarativeIdentity = hasDeclarativePluginContributions(manifest)
    ? `\0instructional-content:${contentIdentity ?? 'unresolved'}`
    : ''
  return `${capabilities}${executionIdentity}${workerIdentity}${executableIdentity}${declarativeIdentity}${replacementIdentity(manifest)}${chatAppIdentity(manifest)}${canonicalizeLinkRoutes(manifest)}`
}

/** Taking over a built-in action needs its own approval, also for a dev folder whose code may
 *  change freely; empty for every plugin that replaces nothing, so their consent is unchanged. */
function replacementIdentity(manifest: PluginConsentSubject): string {
  const actions = (manifest.contributes?.commands ?? [])
    .flatMap((command) =>
      isPluginJsonObject(command) && typeof command.replaces === 'string' ? [command.replaces] : []
    )
    // flatMap already copied; the phone's Hermes engine lacks toSorted.
    .sort()
  return actions.length > 0 ? `\0replaces:${actions.join(',')}` : ''
}

/** Reading and writing as someone's chat account needs its own approval, also for a dev folder. */
function chatAppIdentity(manifest: PluginConsentSubject): string {
  const ids = (manifest.contributes?.chatApps ?? [])
    .flatMap((chatApp) => (isPluginJsonObject(chatApp) ? [String(chatApp.id)] : []))
    .sort()
  return ids.length > 0 ? `\0chat-apps:${ids.join(',')}` : ''
}

export function fingerprintPluginConsent(
  manifest: PluginConsentSubject,
  contentIdentity?: string
): string {
  return `sha256-${createHash('sha256')
    .update(canonicalizePluginConsent(manifest, contentIdentity))
    .digest('base64')}`
}
