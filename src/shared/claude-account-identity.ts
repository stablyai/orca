import { accountDistroKey } from './agent-accounts/runtime-selection'

export type ClaudeAccountIdentity = {
  email?: string | null
  organizationUuid?: string | null
  managedAuthRuntime?: 'host' | 'wsl'
  wslDistro?: string | null
  setupTokenAddedAt?: number
}

export function claudeAccountIdentityKey(account: ClaudeAccountIdentity): string | null {
  const email = account.email?.trim().toLowerCase()
  // A setup-token account's email is a label, which proves no identity.
  if (!email || account.setupTokenAddedAt) {
    return null
  }
  return JSON.stringify([
    email,
    account.organizationUuid?.trim() || null,
    account.managedAuthRuntime ?? 'host',
    account.managedAuthRuntime === 'wsl' ? accountDistroKey(account.wslDistro) : null
  ])
}
