import { uncRouteKey } from '../../file-access/wsl-paths'
import { normalizeRuntimePathForLocalPlatform } from '../../file-access/cross-platform-path'
import { classifyGitCommand } from '../commands/git-command-classification'
import { GitAdmissionWaiterQueue } from './git-admission-waiter-queue'
import {
  ADMISSION_TIER_VALUE,
  AdmissionEventPublisher,
  DEFAULT_ADMISSION_SCHEDULER_CONFIG,
  type AdmissionBudget,
  type AdmissionClass,
  type AdmissionSchedulerConfig,
  type AdmissionSlotKind,
  type AdmissionWaiter,
  type GitAdmissionGrant,
  type GitAdmissionRequest
} from './git-admission-state'

function routeKey(
  request: GitAdmissionRequest,
  admissionClass: AdmissionClass,
  generalCap: number
): string | null {
  const distro = request.wslDistro?.trim().toLowerCase()
  if (distro) {
    return `wsl:${distro}`
  }
  const unc = uncRouteKey(request.cwd)
  if (unc) {
    return unc
  }
  // Isolate local general commands on >=3-slot hosts so slow status polls in one repo leave a global slot free for others (#31117).
  if (admissionClass !== 'general' || generalCap <= 2 || !request.cwd) {
    return null
  }
  const normalizedCwd = normalizeRuntimePathForLocalPlatform(request.cwd, process.platform)
  return normalizedCwd ? `cwd:${normalizedCwd}` : null
}

export class GitAdmissionScheduler {
  private readonly config: AdmissionSchedulerConfig
  private readonly budgets = new Map<string, AdmissionBudget>()
  private readonly waiters = new GitAdmissionWaiterQueue()
  private nextWaiterId = 0
  private readonly eventPublisher: AdmissionEventPublisher

  constructor(config: Partial<AdmissionSchedulerConfig> = {}) {
    this.config = { ...DEFAULT_ADMISSION_SCHEDULER_CONFIG, ...config }
    this.eventPublisher = new AdmissionEventPublisher(this.config.onAdmissionEvent)
  }

  acquire(request: GitAdmissionRequest): Promise<GitAdmissionGrant> {
    if (request.signal?.aborted) {
      return Promise.reject(new DOMException('The operation was aborted.', 'AbortError'))
    }
    const enqueuedAt = this.config.now()
    const { admissionClass, route, budgetKeys } = this.resolveBudgets(request)
    return new Promise<GitAdmissionGrant>((resolve, reject) => {
      const waiter: AdmissionWaiter = {
        id: this.nextWaiterId++,
        args: request.args,
        tier: request.tier ?? 'status',
        admissionClass,
        route,
        enqueuedAt,
        budgetKeys,
        signal: request.signal,
        state: 'queued',
        resolve,
        reject,
        onAbort: () => this.abort(waiter)
      }
      this.waiters.enqueue(waiter)
      this.refreshRouteEligibility(admissionClass, route)
      request.signal?.addEventListener('abort', waiter.onAbort, { once: true })
      if (request.signal?.aborted) {
        this.abort(waiter)
        return
      }
      // A blocked arrival cannot unblock older waiters; skip queue scans while the fixed budget is saturated.
      if (this.slotKindFor(waiter)) {
        this.drain(admissionClass)
      }
    })
  }

  snapshot(): {
    queued: number
    queuedWaiters: { id: number; args: readonly string[]; tier: AdmissionWaiter['tier'] }[]
    budgets: Record<string, { baseUsed: number; headroomUsed: number }>
    candidateCount: number
  } {
    const queuedWaiters = this.waiters.snapshot()
    return {
      queued: this.waiters.count,
      queuedWaiters: queuedWaiters.map(({ id, args, tier }) => ({ id, args, tier })),
      candidateCount: this.waiters.candidateCountForTests,
      budgets: Object.fromEntries(
        [...this.budgets].map(([key, budget]) => [
          key,
          { baseUsed: budget.baseUsed, headroomUsed: budget.headroomUsed }
        ])
      )
    }
  }

  private resolveBudgets(request: GitAdmissionRequest): {
    admissionClass: AdmissionClass
    route: string | null
    budgetKeys: readonly string[]
  } {
    const admissionClass =
      request.admissionClass ??
      (classifyGitCommand(request.args) === 'network' ? 'network' : 'general')
    const route = routeKey(request, admissionClass, this.config.generalCap)
    const keys: string[] = [admissionClass]
    if (route) {
      keys.push(`route:${admissionClass}:${route}`)
    }
    for (const key of keys) {
      this.ensureBudget(key)
    }
    return { admissionClass, route, budgetKeys: keys }
  }

  private ensureBudget(key: string): AdmissionBudget {
    let budget = this.budgets.get(key)
    if (budget) {
      return budget
    }
    const isRoute = key.startsWith('route:')
    const isLocalGeneralRoute = key.startsWith('route:general:cwd:')
    const isNetwork = key === 'network'
    const isCheckout = key === 'checkout'
    budget = {
      baseCapacity: isLocalGeneralRoute
        ? Math.max(2, this.config.generalCap - 1)
        : isRoute
          ? this.config.routeCap
          : isNetwork
            ? this.config.networkCap
            : isCheckout
              ? this.config.checkoutCap
              : this.config.generalCap,
      headroomCapacity: isLocalGeneralRoute
        ? this.config.generalHeadroom
        : isRoute
          ? this.config.routeHeadroom
          : isNetwork
            ? this.config.networkHeadroom
            : isCheckout
              ? this.config.checkoutHeadroom
              : this.config.generalHeadroom,
      baseUsed: 0,
      headroomUsed: 0
    }
    this.budgets.set(key, budget)
    return budget
  }

  private effectiveTier(waiter: AdmissionWaiter, now: number): number {
    const promotions = Math.floor((now - waiter.enqueuedAt) / this.config.agingMs)
    return waiter.tier === 'interactive'
      ? 0
      : Math.max(1, ADMISSION_TIER_VALUE[waiter.tier] - promotions)
  }

  private fits(waiter: AdmissionWaiter, slotKind: AdmissionSlotKind): boolean {
    return waiter.budgetKeys.every((key) => {
      const budget = this.ensureBudget(key)
      return slotKind === 'base'
        ? budget.baseUsed < budget.baseCapacity
        : budget.headroomUsed < budget.headroomCapacity
    })
  }

  private slotKindFor(waiter: AdmissionWaiter): AdmissionSlotKind | null {
    return this.fits(waiter, 'base')
      ? 'base'
      : waiter.tier === 'interactive' && this.fits(waiter, 'headroom')
        ? 'headroom'
        : null
  }

  private drain(admissionClass: AdmissionClass): void {
    while (true) {
      const now = this.config.now()
      const globalBudget = this.ensureBudget(admissionClass)
      const selected = this.waiters.nextFitting(
        admissionClass,
        (waiter) => this.effectiveTier(waiter, now),
        globalBudget.baseUsed < globalBudget.baseCapacity,
        globalBudget.headroomUsed < globalBudget.headroomCapacity,
        (waiter) => this.abort(waiter)
      )
      if (!selected) {
        return
      }
      this.grant(selected.waiter, selected.slotKind, now)
    }
  }

  private grant(waiter: AdmissionWaiter, slotKind: AdmissionSlotKind, now: number): void {
    waiter.state = 'granted'
    waiter.slotKind = slotKind
    for (const key of waiter.budgetKeys) {
      const budget = this.ensureBudget(key)
      if (slotKind === 'base') {
        budget.baseUsed += 1
      } else {
        budget.headroomUsed += 1
      }
    }
    this.refreshRouteEligibility(waiter.admissionClass, waiter.route)
    this.waiters.dequeue(waiter)
    const queueWaitMs = Math.max(0, now - waiter.enqueuedAt)
    this.publishEvent(waiter, slotKind, 'grant', queueWaitMs)
    queueMicrotask(() => {
      if (waiter.state !== 'granted') {
        return
      }
      waiter.state = 'settled'
      waiter.signal?.removeEventListener('abort', waiter.onAbort)
      waiter.resolve({
        queueWaitMs,
        release: this.releaseOnce(waiter, slotKind, queueWaitMs)
      })
    })
  }

  private releaseOnce(
    waiter: AdmissionWaiter,
    slotKind: AdmissionSlotKind,
    queueWaitMs: number
  ): () => void {
    let released = false
    return () => {
      if (released) {
        return
      }
      released = true
      for (const key of waiter.budgetKeys) {
        const budget = this.ensureBudget(key)
        if (slotKind === 'base') {
          budget.baseUsed -= 1
        } else {
          budget.headroomUsed -= 1
        }
      }
      this.refreshRouteEligibility(waiter.admissionClass, waiter.route)
      this.publishEvent(waiter, slotKind, 'release', queueWaitMs)
      this.pruneRouteBudgets(waiter.budgetKeys)
      this.drain(waiter.admissionClass)
    }
  }

  private abort(waiter: AdmissionWaiter): void {
    if (waiter.state === 'settled') {
      return
    }
    if (waiter.state === 'granted' && waiter.slotKind) {
      this.releaseOnce(
        waiter,
        waiter.slotKind,
        Math.max(0, this.config.now() - waiter.enqueuedAt)
      )()
    }
    const wasQueued = waiter.state === 'queued'
    waiter.state = 'settled'
    waiter.signal?.removeEventListener('abort', waiter.onAbort)
    if (wasQueued) {
      this.waiters.dequeue(waiter)
      this.pruneRouteBudgets(waiter.budgetKeys)
    }
    waiter.reject(new DOMException('The operation was aborted.', 'AbortError'))
  }

  private publishEvent(
    waiter: AdmissionWaiter,
    slotKind: AdmissionSlotKind,
    phase: 'grant' | 'release',
    queueWaitMs: number
  ): void {
    this.eventPublisher.publish({
      phase,
      waiter,
      slotKind,
      queueWaitMs,
      queued: this.waiters.count,
      budgets: this.budgets
    })
  }

  private pruneRouteBudgets(keys: readonly string[]): void {
    for (const key of keys) {
      const budget = this.budgets.get(key)
      if (
        budget &&
        key.startsWith('route:') &&
        budget.baseUsed === 0 &&
        budget.headroomUsed === 0 &&
        !this.waiters.hasBudget(key)
      ) {
        this.budgets.delete(key)
      }
    }
  }

  private refreshRouteEligibility(admissionClass: AdmissionClass, route: string | null): void {
    const budget = route ? this.ensureBudget(`route:${admissionClass}:${route}`) : null
    this.waiters.updateRouteEligibility(
      admissionClass,
      route,
      !budget || budget.baseUsed < budget.baseCapacity,
      !budget || budget.headroomUsed < budget.headroomCapacity
    )
  }
}
