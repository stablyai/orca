import type { AntigravityAccountUsage } from './rate-limit-types'

type DisplayNameOverride = {
  targetKey: string
  generation: number
  displayName: string | null
}

/** Returns a new list with updated display names, or the original reference when nothing changed. */
export function patchAntigravityAccountDisplayNames(
  accounts: AntigravityAccountUsage[],
  overrides: ReadonlyMap<string, string | null>
): AntigravityAccountUsage[] {
  let changed = false
  const next = accounts.map((account) => {
    if (!overrides.has(account.accountId)) {
      return account
    }
    const nextName = overrides.get(account.accountId) ?? undefined
    if (account.displayName === nextName) {
      return account
    }
    changed = true
    const { displayName: _previous, ...rest } = account
    return nextName ? { ...rest, displayName: nextName } : rest
  })
  return changed ? next : accounts
}

/** Tracks committed Antigravity display-name updates so delayed snapshot reads cannot revert them. */
export class AntigravityDisplayNameTracker {
  private generation = 0
  private readonly overrides = new Map<string, DisplayNameOverride>()

  capture(): number {
    return this.generation
  }

  apply(
    accounts: AntigravityAccountUsage[],
    targetKey: string,
    accountId: string,
    displayName: string | null
  ): AntigravityAccountUsage[] {
    this.generation += 1
    this.overrides.set(accountId, { targetKey, generation: this.generation, displayName })
    return patchAntigravityAccountDisplayNames(accounts, new Map([[accountId, displayName]]))
  }

  reconcile(
    accounts: AntigravityAccountUsage[],
    targetKey: string,
    capturedGeneration: number
  ): AntigravityAccountUsage[] {
    if (this.overrides.size === 0) {
      return accounts
    }
    const active = new Map<string, string | null>()
    for (const [accountId, entry] of this.overrides) {
      if (entry.targetKey !== targetKey || capturedGeneration >= entry.generation) {
        this.overrides.delete(accountId)
      } else {
        active.set(accountId, entry.displayName)
      }
    }
    return active.size > 0 ? patchAntigravityAccountDisplayNames(accounts, active) : accounts
  }
}
