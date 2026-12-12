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
  private active: string | null = null
  private temporary = false
  private trying: string | null = null
  private readonly health = new Map<string, RouteHealth>()
  private readonly selection: RouteSelection<T>
  private readonly discovery = new RouteDiscovery()
  private readonly testing: RouteSelection<T>
  private testId: string | null = null
  private switchedAt = -Infinity
  private returnId?: string
  private writes = Promise.resolve()
  private disposed = false

  constructor(
    public paired: string,
    public prefs: RoutePreferences,
    private readonly deps: Dependencies<T>
  ) {
    const result = (id: string, elapsedMs: number, error?: RouteError): void => {
      this.health.set(id, error ? { problem: error.problem } : { elapsedMs })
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

  get activeId(): string | null {
    return this.active
  }

  endpoint(): string {
    const route =
      this.prefs.routes.find((r) => r.id === this.active) ?? routeCandidates(this.prefs)[0]!
    return route.url ?? this.paired
  }

  snapshot(): RouteSnapshot {
    return {
      revision: this.prefs.revision,
      routes: routeRows(this.prefs, this.paired).map((r) => ({ ...r, ...this.health.get(r.id) })),
      pinnedId: this.prefs.pinnedId,
      activeId: this.active,
      tryingId: this.testId ?? this.trying,
      temporary: this.temporary,
      hasHidden: this.prefs.hiddenKeys.length > 0,
      secure: /^wss:/i.test(this.paired)
    }
  }

  noteAttempt(
    id: string | null,
    failedId?: string,
    problem: 'unreachable' | 'trust' = 'unreachable'
  ): void {
    if (failedId) {
      this.health.set(failedId, { problem })
    }
    this.trying = id
    this.deps.changed()
  }

  connected(id: string, temporary = false, replace = false): void {
    if (replace || this.active !== id) {
      this.discovery.cancel()
      this.switchedAt = Date.now()
      this.returnId = undefined
    }
    this.active = id
    this.temporary = temporary
    this.trying = null
    if (this.health.get(id)?.problem) {
      this.health.delete(id)
    }
    this.deps.changed()
  }

  disconnected(): void {
    this.discovery.cancel()
    this.active = null
    if (!this.selection.running) {
      this.trying = null
    }
    this.temporary = false
    this.returnId = undefined
    this.deps.changed()
  }

  cancel(): void {
    this.selection.cancel()
    this.discovery.cancel()
    this.testing.cancel()
    this.testId = null
    this.noteAttempt(null)
  }

  dispose(): void {
    this.disposed = true
    this.cancel()
  }

  private write(operation: () => Promise<void>): Promise<void> {
    const result = this.writes.then(async () => {
      if (this.disposed) {
        throw new RouteError('cancelled')
      }
      await operation()
    })
    this.writes = result.catch(() => {})
    return result
  }

  refresh(force = false): Promise<void> {
    if (this.disposed) {
      return Promise.resolve()
    }
    return this.discovery.refresh(force, this.deps.discover, (endpoints, signal) =>
      this.write(async () => {
        if (signal.aborted) {
          return
        }
        const prefs = mergeDirectRoutes(this.prefs, this.paired, endpoints, this.active)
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
    for (const id of this.health.keys()) {
      if (!prefs.routes.some((r) => r.id === id)) {
        this.health.delete(id)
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
    notify: boolean,
    replace = false
  ): Promise<T> {
    ensureRouteCurrent(signal)
    const { id, endpoint, verified } = attempt
    if ((findRoute(this.prefs, id).url ?? this.paired) !== endpoint) {
      throw new RouteError('cancelled')
    }
    const switching = replace || this.active !== id
    if (switching) {
      await verified.activate?.(signal)
      ensureRouteCurrent(signal)
    }
    this.connected(id, temporary, replace)
    if (notify && switching) {
      this.deps.switched?.(endpoint, verified.value)
    }
    return verified.value
  }

  async select(quick: boolean, notify = false): Promise<T> {
    await this.writes
    const active = notify ? null : this.active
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
    const candidates = automaticReturnCandidates(this.prefs, this.active)
    if (this.selection.running || this.temporary || !candidates.length) {
      return
    }
    const active = this.active
    try {
      await this.attempt(candidates, true, async (attempt, signal) => {
        if (active !== this.active) {
          return
        }
        if (attempt.id === this.returnId && Date.now() - this.switchedAt >= RETURN_COOLDOWN_MS) {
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
      const active = this.active
      const change = editDirectRoutes(this.prefs, this.paired, edit, active)
      if (change.prefs === this.prefs) {
        return
      }
      this.selection.cancel()
      this.testing.cancel()
      this.testId = null
      this.trying = null
      if (edit.kind === 'save' && edit.id && !change.verifyId) {
        this.health.delete(edit.id)
      }
      notice = await commitRouteChange({
        previous: { prefs: this.prefs, paired: this.paired },
        change,
        edit,
        active,
        selection: this.selection,
        save: (prefs, paired) => this.save(prefs, paired),
        activate: (attempt, signal) =>
          this.activate(attempt, signal, false, true, edit.kind === 'save')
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
