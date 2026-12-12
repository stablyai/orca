/** One read at a time. Its reply only belongs to the connection that requested it. */
export class RouteDiscovery {
  private current?: AbortController
  private pending?: Promise<void>
  private startedAt = -Infinity

  cancel(): void {
    this.current?.abort()
    this.current = undefined
    this.pending = undefined
    this.startedAt = -Infinity
  }

  refresh(
    force: boolean,
    discover: (signal: AbortSignal) => Promise<string[]>,
    merge: (endpoints: string[], signal: AbortSignal) => Promise<void>
  ): Promise<void> {
    if (this.pending) {
      return this.pending
    }
    if (!force && performance.now() - this.startedAt < 30_000) {
      return Promise.resolve()
    }
    const controller = new AbortController()
    this.current = controller
    this.startedAt = performance.now()
    this.pending = discover(controller.signal)
      .then((endpoints) => merge(endpoints, controller.signal))
      .finally(() => {
        if (this.current === controller) {
          this.current = undefined
          this.pending = undefined
        }
      })
    return this.pending
  }
}
