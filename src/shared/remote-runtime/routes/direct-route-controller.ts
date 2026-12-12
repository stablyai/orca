import { RouteDiscovery } from './route-discovery'
import { commitRouteChange, editDirectRoutes } from './edit-direct-routes'
import { mergeDirectRoutes } from './merge-direct-routes'
import {
  automaticReturnCandidates,
  ensureRouteCurrent,
  RouteSelection,
  type DirectRouteProbe,
  type RouteAttempt
} from './route-dial'
import {
  findRoute,
  RouteError,
  routeCandidates,
  routeRows,
  type DirectRoute,
  type RouteEdit,
  type RouteHealth,
  type RouteNotice,
  type RoutePreferences,
  type RouteSnapshot
} from './route-preferences'

type Dependencies<T> = {
  probe: DirectRouteProbe<T>
  discover: (signal: AbortSignal) => Promise<string[]>
  save: (prefs: RoutePreferences, paired: string, expectedRevision: number) => Promise<void>
  changed: () => void
  switched?: (endpoint: string, value: T) => void
}

const RETURN_COOLDOWN_MS = 30_000

/** One per pairing on this client. Socket ownership and retry scheduling stay with each transport. */
export class DirectRouteController<T> {
  // An edit can change a row's URL before the verified session takes over.
  private liveEndpoint: string | null = null
  private temporary = false
  private trying: string | null = null
  private readonly health = new Map<string, RouteHealth>()
  private readonly selection: RouteSelection<T>
  private readonly discovery = new RouteDiscovery()
  private readonly testing: RouteSelection<T>
  private testId: string | null = null
  private switchedAt = -Infinity
  private returnId?: string
  private writes?: Promise<void>
  private disposed = false

  constructor(
    public paired: string,
    public prefs: RoutePreferences,
    private readonly deps: Dependencies<T>
  ) {
    const result = (endpoint: string, elapsedMs: number, error?: RouteError): void => {
      if (this.idFor(endpoint)) {
        this.health.set(endpoint, error ? { problem: error.problem } : { elapsedMs })
      }
    }
    this.selection = new RouteSelection(deps.probe, (id) => this.noteAttempt(id), result)
    this.testing = new RouteSelection(
      deps.probe,
      (id) => {
        this.testId = id
        this.deps.changed()
      },
      result
    )
  }

  private idFor(endpoint: string): string | null {
    return this.prefs.routes.find((r) => (r.url ?? this.paired) === endpoint)?.id ?? null
  }

  get activeId(): string | null {
    return this.liveEndpoint === null ? null : this.idFor(this.liveEndpoint)
  }

  endpoint(): string {
    return this.liveEndpoint ?? routeCandidates(this.prefs)[0]!.url ?? this.paired
  }

  snapshot(): RouteSnapshot {
    return {
      revision: this.prefs.revision,
      routes: routeRows(this.prefs, this.paired, this.health),
      pinnedId: this.prefs.pinnedId,
      activeId: this.activeId,
      tryingId: this.testId ?? this.trying,
      temporary: this.temporary,
      hasHidden: this.prefs.hiddenKeys.length > 0,
      secure: /^wss:/i.test(this.paired)
    }
  }

  noteAttempt(
    id: string | null,
    failedEndpoint?: string,
    problem: 'unreachable' | 'trust' = 'unreachable'
  ): void {
    if (failedEndpoint && this.idFor(failedEndpoint)) {
      this.health.set(failedEndpoint, { problem })
    }
    this.trying = id
    this.deps.changed()
  }

  connected(id: string, temporary = false): void {
    const endpoint = findRoute(this.prefs, id).url ?? this.paired
    if (this.liveEndpoint !== endpoint) {
      this.discovery.cancel()
      this.switchedAt = performance.now()
      this.returnId = undefined
    }
    this.liveEndpoint = endpoint
    this.temporary = temporary
    this.trying = null
    if (this.health.get(endpoint)?.problem) {
      this.health.delete(endpoint)
    }
    this.deps.changed()
  }

  disconnected(): void {
    this.discovery.cancel()
    this.liveEndpoint = null
    if (!this.selection.running) {
      this.trying = null
    }
    this.temporary = false
    this.returnId = undefined
    this.deps.changed()
  }

  cancel(): void {
    this.discovery.cancel()
    this.cancelAttempts()
  }

  private cancelAttempts(): void {
    this.selection.cancel()
    this.testing.cancel()
    this.testId = null
    this.noteAttempt(null)
  }

  dispose(): void {
    this.disposed = true
    this.cancel()
  }

  /** Automatic dials must not adopt a route while an edit can still retire it. */
  get pendingWrite(): Promise<void> | undefined {
    return this.writes
  }

  private write(operation: () => Promise<void>): Promise<void> {
    const result = (this.writes ?? Promise.resolve()).then(async () => {
      if (this.disposed) {
        throw new RouteError('cancelled')
      }
      await operation()
    })
    const done = (): void => {
      if (this.writes === settled) {
        this.writes = undefined
      }
    }
    const settled = result.then(done, done)
    this.writes = settled
    return result
  }

  refresh(force = false): Promise<void> {
    if (this.disposed) {
      return Promise.resolve()
    }
    return this.discovery.refresh(force, this.deps.discover, (endpoints, signal) =>
      this.write(async () => {
        ensureRouteCurrent(signal)
        const prefs = mergeDirectRoutes(this.prefs, this.paired, endpoints, this.activeId)
        if (prefs !== this.prefs) {
          await this.save(prefs, this.paired)
        }
      })
    )
  }

  private async save(prefs: RoutePreferences, paired: string): Promise<void> {
    await this.deps.save(prefs, paired, this.prefs.revision)
    this.prefs = prefs
    this.paired = paired
    this.returnId = undefined
    for (const endpoint of this.health.keys()) {
      if (!this.idFor(endpoint)) {
        this.health.delete(endpoint)
      }
    }
    this.deps.changed()
  }

  private async attempt<R>(
    candidates: DirectRoute[],
    quick: boolean,
    accept: (attempt: RouteAttempt<T>, signal: AbortSignal) => Promise<R>
  ): Promise<R> {
    if (this.disposed) {
      throw new RouteError('cancelled')
    }
    return this.selection.run(this.paired, candidates, quick, accept)
  }

  private async activate(
    attempt: RouteAttempt<T>,
    signal: AbortSignal,
    temporary: boolean,
    notify: boolean
  ): Promise<T> {
    ensureRouteCurrent(signal)
    const { id, endpoint, verified } = attempt
    if ((findRoute(this.prefs, id).url ?? this.paired) !== endpoint) {
      throw new RouteError('cancelled')
    }
    const switching = this.liveEndpoint !== endpoint
    if (switching) {
      await verified.activate?.(signal)
      ensureRouteCurrent(signal)
    }
    this.connected(id, temporary)
    if (notify && switching) {
      this.deps.switched?.(endpoint, verified.value)
    }
    return verified.value
  }

  async select(quick: boolean, notify = false): Promise<T> {
    await this.writes
    const active = notify ? null : this.activeId
    const candidates = [...routeCandidates(this.prefs)]
    if (active) {
      candidates.sort((a, b) => Number(b.id === active) - Number(a.id === active))
    }
    return this.attempt(candidates, quick, (attempt, signal) =>
      this.activate(attempt, signal, this.temporary && attempt.id === active, notify)
    )
  }

  async test(id: string): Promise<void> {
    await this.writes
    if (this.disposed) {
      throw new RouteError('cancelled')
    }
    await this.testing.run(this.paired, [findRoute(this.prefs, id)], false, async () => {})
  }

  async connectVia(id: string): Promise<T> {
    await this.writes
    if (this.prefs.pinnedId && this.prefs.pinnedId !== id) {
      throw new RouteError('conflict')
    }
    return this.attempt([findRoute(this.prefs, id)], false, (attempt, signal) =>
      this.activate(attempt, signal, !this.prefs.pinnedId, true)
    )
  }

  /** Only on a foreground/network event. Two successful checks, never a background polling loop. */
  async considerReturn(): Promise<void> {
    const candidates = automaticReturnCandidates(this.prefs, this.activeId)
    if (this.selection.running || this.temporary || !candidates.length) {
      return
    }
    const active = this.liveEndpoint
    try {
      await this.attempt(candidates, true, async (attempt, signal) => {
        if (active !== this.liveEndpoint) {
          return
        }
        if (
          attempt.id === this.returnId &&
          performance.now() - this.switchedAt >= RETURN_COOLDOWN_MS
        ) {
          await this.activate(attempt, signal, false, true)
        } else {
          this.returnId = attempt.id
        }
      })
    } catch {
      this.returnId = undefined
    }
  }

  async edit(edit: RouteEdit, revision: number): Promise<RouteNotice | undefined> {
    let notice: RouteNotice | undefined
    await this.write(async () => {
      if (this.prefs.revision !== revision) {
        throw new RouteError('conflict')
      }
      const active = this.activeId
      const change = editDirectRoutes(this.prefs, this.paired, edit, active)
      if (change.prefs === this.prefs) {
        return
      }
      this.cancelAttempts()
      notice = await commitRouteChange({
        previous: { prefs: this.prefs, paired: this.paired },
        change,
        edit,
        active,
        selection: this.selection,
        save: (prefs, paired) => this.save(prefs, paired),
        activate: (attempt, signal) => this.activate(attempt, signal, false, true)
      })
    })
    if (edit.kind === 'restore') {
      return this.refresh(true).then(
        () => undefined,
        () => 'restorePending' as const
      )
    }
    if (edit.kind === 'pin' && !edit.id) {
      this.temporary = false
      return this.select(true, true).then(
        () => undefined,
        () => 'automaticOffline' as const
      )
    }
    return notice
  }
}
