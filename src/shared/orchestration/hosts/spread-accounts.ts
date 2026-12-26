import { workerAccountAgentOf } from '../worker-accounts/worker-account-grant'

/** A saved account as the plan reads it (from the coordinator's usage readings). */
export type PlanAccount = {
  accountId: string
  selected: boolean
  heldElsewhere: boolean
  usedPercent: number | null
  /** Set while it is used up; the reset time when known. */
  exhaustedUntil?: number | null
}

export type AccountChoice = { ok: true; accountId?: string } | { ok: false; reason: string }

type AccountTask = { index: number; agent: string | null; account?: string }

function exhausted(account: PlanAccount, now: number): boolean {
  const until = account.exhaustedUntil
  return until === null || (until !== undefined && until > now)
}

function limitText(account: PlanAccount): string {
  return account.exhaustedUntil
    ? `at its limit until ${new Date(account.exhaustedUntil).toISOString()}`
    : 'at its limit'
}

/**
 * Accounts for the plan's agent tasks (arch §8.9 score 4): `spread` takes the free account with
 * the fewest of this plan's launches, then the most usage left; never one at its limit. A named
 * or the selected account at its limit refuses the task with the reason. Tasks without an agent
 * or an account choice get none.
 */
export function planAccounts(
  tasks: readonly AccountTask[],
  accounts: ReadonlyMap<string, readonly PlanAccount[]>,
  now: number = Date.now()
): Map<number, AccountChoice> {
  const planned = new Map<string, number>()
  const choices = new Map<number, AccountChoice>()
  for (const task of tasks) {
    const agent = workerAccountAgentOf(task.agent)
    const list = agent ? accounts.get(agent) : undefined
    if (!task.account || !list) {
      continue
    }
    if (task.account === 'spread') {
      const free = list.filter((a) => !a.heldElsewhere && !exhausted(a, now))
      const best = free.toSorted(
        (a, b) =>
          (planned.get(a.accountId) ?? 0) - (planned.get(b.accountId) ?? 0) ||
          (a.usedPercent ?? 50) - (b.usedPercent ?? 50) ||
          a.accountId.localeCompare(b.accountId)
      )[0]
      if (!best) {
        choices.set(task.index, {
          ok: false,
          reason: `account: every saved ${task.agent} account is at its limit or held by another worker`
        })
        continue
      }
      planned.set(best.accountId, (planned.get(best.accountId) ?? 0) + 1)
      choices.set(task.index, { ok: true, accountId: best.accountId })
      continue
    }
    const named =
      task.account === 'selected'
        ? list.find((a) => a.selected)
        : list.find((a) => a.accountId === task.account)
    if (named && exhausted(named, now)) {
      choices.set(task.index, {
        ok: false,
        reason: `account: ${named.accountId} is ${limitText(named)}`
      })
    } else {
      choices.set(task.index, { ok: true })
    }
  }
  return choices
}
