import type { AgentSessionCommandsResult, AgentSessionSlashCommand } from '../agent-session-wire'
import { MCP_SKILL_NOTICES } from '../../native-chat/input/composer/native-chat-reported-skill'

/** Bounded freshness window for settled menu reads so resting-chat stamp changes still converge. */
export const SETTLED_COMMAND_MENU_TTL_MS = 60_000

/** Failed reads in a row before a menu query stops retrying. */
const COMMAND_MENU_QUERY_ATTEMPTS = 3

/** Own recovery only while this target's menu is demanded. `gaveUp` runs when it stops before a settled answer. */
export function startAgentSessionCommandMenuQuery(
  read: () => Promise<AgentSessionCommandsResult>,
  accept: (result: AgentSessionCommandsResult) => void,
  gaveUp: () => void = () => {}
): { invalidate(): void; dispose(): void } {
  let stopped = false
  let running = false
  let dirty = false
  let failures = 0
  let deadline = Date.now() + 330_000
  let timer: ReturnType<typeof setTimeout> | undefined
  const schedule = (delay: number): boolean => {
    clearTimeout(timer)
    if (stopped || Date.now() + delay >= deadline) {
      return false
    }
    timer = setTimeout(() => void run(), delay)
    return true
  }
  const run = async (): Promise<void> => {
    if (stopped) {
      return
    }
    if (Date.now() >= deadline) {
      gaveUp()
      return
    }
    running = true
    dirty = false
    let delay: number | undefined
    let settled = false
    try {
      const result = await read()
      if (stopped || Date.now() >= deadline) {
        return
      }
      accept(result)
      failures = 0
      if (result.commandsPending) {
        delay = 10_000
      } else {
        settled = true
      }
    } catch {
      if (++failures < COMMAND_MENU_QUERY_ATTEMPTS) {
        delay = 10_000
      }
    } finally {
      running = false
      const next = dirty ? 0 : delay
      const retrying = next !== undefined && schedule(next)
      if (!stopped && !retrying && !settled) {
        gaveUp()
      }
    }
  }
  void run()
  return {
    invalidate() {
      if (stopped) {
        return
      }
      failures = 0
      deadline = Date.now() + 330_000
      dirty = true
      if (!running) {
        schedule(0)
      }
    },
    dispose() {
      stopped = true
      dirty = false
      clearTimeout(timer)
    }
  }
}

export function hasConnectingMcpSkill(
  commands: readonly AgentSessionSlashCommand[] | undefined
): boolean {
  return (
    commands?.some((command) => command.unavailableReason === MCP_SKILL_NOTICES.connecting) === true
  )
}

/** Owns menu-open command reads for one session/client generation, skipping clean reopens while settled and fresh. */
export function createSettledAgentSessionCommandMenu(
  read: () => Promise<AgentSessionCommandsResult>,
  accept: (result: AgentSessionCommandsResult) => void,
  ttlMs = SETTLED_COMMAND_MENU_TTL_MS
): { setOpen(open: boolean): void; invalidate(): void; dispose(): void } {
  let disposed = false
  let open = false
  let settledUntil = Number.NEGATIVE_INFINITY
  let generation = 0
  let query: ReturnType<typeof startAgentSessionCommandMenuQuery> | null = null

  const isSettled = (): boolean => Date.now() < settledUntil

  const start = (): void => {
    if (disposed || !open || isSettled() || query !== null) {
      return
    }
    let readGeneration = generation
    query = startAgentSessionCommandMenuQuery(
      () => {
        readGeneration = generation
        return read()
      },
      (result) => {
        if (disposed) {
          return
        }
        accept(result)
        // Pending discovery, connecting MCP servers, or a mid-flight invalidation must not settle the cache.
        if (
          !result.commandsPending &&
          !hasConnectingMcpSkill(result.commands) &&
          readGeneration === generation
        ) {
          settledUntil = Date.now() + ttlMs
        }
      }
    )
  }

  return {
    setOpen(nextOpen: boolean) {
      if (disposed || nextOpen === open) {
        return
      }
      open = nextOpen
      if (open) {
        start()
      } else {
        query?.dispose()
        query = null
      }
    },
    invalidate() {
      if (disposed) {
        return
      }
      generation += 1
      settledUntil = Number.NEGATIVE_INFINITY
      if (query !== null) {
        query.invalidate()
      } else if (open) {
        start()
      }
    },
    dispose() {
      if (disposed) {
        return
      }
      disposed = true
      open = false
      settledUntil = Number.NEGATIVE_INFINITY
      query?.dispose()
      query = null
    }
  }
}
