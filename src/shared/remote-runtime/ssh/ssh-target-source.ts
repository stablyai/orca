import type { SshTarget } from './ssh-types'

/** Shared credentials only name a live SSH config setting, never a stored login override. */
export type InheritedSshConfigFields = {
  inheritedIdentityFile?: true
  inheritedIdentityAgent?: true
  /** A literal IdentityAgent shadowed by a shared setting still applies if ssh -G fails. */
  fallbackIdentityAgent?: string
  inheritedProxy?: true
}

/** A shared opt-out is restrictive even if live SSH config lookup fails. */
export function inheritedAgentFallback(
  agent: string | undefined,
  literal: string | undefined
): string | undefined {
  return agent?.toLowerCase() === 'none' ? agent : literal
}

/** Missing source is ambiguous; recognize only the old import shape: label/configHost hold the alias, host holds resolved HostName. */
export function isLegacyConfigImportTarget(
  target: Pick<SshTarget, 'label' | 'configHost' | 'host'>
): boolean {
  const alias = target.configHost ?? target.label
  return Boolean(
    alias && target.label === alias && target.configHost === alias && target.host !== alias
  )
}

/** Whether a target came from ~/.ssh/config, by the same rule config sync uses. */
export function isSshConfigSourcedTarget(
  target: Pick<SshTarget, 'source' | 'label' | 'configHost' | 'host'>
): boolean {
  return (
    target.source === 'ssh-config' ||
    (target.source === undefined && isLegacyConfigImportTarget(target))
  )
}
