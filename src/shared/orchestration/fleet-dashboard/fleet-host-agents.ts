import * as z from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import type { FleetTranslate } from './fleet-dashboard-text'

/** At most one agents read per host this often, however fast the fleet ticks. */
export const FLEET_HOST_AGENTS_MIN_INTERVAL_MS = 10_000

/** worktree.ps params for a host's agents: a poller's full read (null base), so no PR backfill. */
export const FLEET_HOST_AGENTS_PS_PARAMS = { limit: 500, afterSnapshotId: null } as const

/** What a host runs now as the Fleet view shows it: working, waiting on someone, or idle. */
export type FleetAgentActivity = 'working' | 'waiting' | 'idle'

export type FleetHostAgent = {
  key: string
  /** The agent CLI or chat kind (claude, codex, …); null when the host could not tell. */
  agent: string | null
  title: string
  workspace: string
  /** The bot the workspace is under, if any. */
  bot: string | null
  activity: FleetAgentActivity
  /** When the agent entered its current state (host clock, ms). */
  since: number
}

export type FleetHostAgents = {
  agents: FleetHostAgent[]
  working: number
  waiting: number
  idle: number
}

const AgentRow = lazyZodSchema(() =>
  z
    .object({
      paneKey: z.string(),
      state: z.string(),
      agentType: z.string().nullable().optional(),
      taskTitle: z.string().nullable().optional(),
      displayName: z.string().nullable().optional(),
      conversationName: z.string().optional(),
      stateStartedAt: z.number().optional()
    })
    .passthrough()
)

const PsReply = lazyZodSchema(() =>
  z
    .object({
      worktrees: z.array(
        z
          .object({
            displayName: z.string().optional(),
            branch: z.string().optional(),
            bot: z.string().optional(),
            agents: z.array(AgentRow).optional()
          })
          .passthrough()
      )
    })
    .passthrough()
)

function activityOf(state: string): FleetAgentActivity {
  if (state === 'working') {
    return 'working'
  }
  return state === 'blocked' || state === 'waiting' ? 'waiting' : 'idle'
}

const ORDER: Record<FleetAgentActivity, number> = { working: 0, waiting: 1, idle: 2 }

/** Every agent a host's own worktree.ps lists (terminal agents, chats, bot and orchestration
 *  workers alike), working first, then waiting, then idle; null when the reply is not one this Orca can read. */
export function readFleetHostAgents(reply: unknown): FleetHostAgents | null {
  const parsed = PsReply.safeParse(reply)
  if (!parsed.success) {
    return null
  }
  const agents: FleetHostAgent[] = parsed.data.worktrees.flatMap((row) =>
    (row.agents ?? []).map((agent) => ({
      key: agent.paneKey,
      agent: agent.agentType ?? null,
      // Names only, never prompt text: the Fleet view may show on other devices.
      title:
        agent.conversationName ||
        agent.displayName ||
        agent.taskTitle ||
        [agent.agentType, row.displayName || row.branch].filter(Boolean).join(' · ') ||
        agent.paneKey,
      workspace: row.displayName || row.branch || '',
      bot: row.bot ?? null,
      activity: activityOf(agent.state),
      since: agent.stateStartedAt ?? 0
    }))
  )
  const sorted = [...agents].sort(
    (a, b) => ORDER[a.activity] - ORDER[b.activity] || b.since - a.since
  )
  const count = (activity: FleetAgentActivity): number =>
    agents.filter((a) => a.activity === activity).length
  return {
    agents: sorted,
    working: count('working'),
    waiting: count('waiting'),
    idle: count('idle')
  }
}

/** "3 working, 2 waiting, 9 idle": the states that have agents, in that order. */
export function fleetAgentStates(t: FleetTranslate, agents: FleetHostAgents): string {
  return [
    agents.working > 0 ? t('fleet.agents.working', '{{n}} working', { n: agents.working }) : null,
    agents.waiting > 0 ? t('fleet.agents.waiting', '{{n}} waiting', { n: agents.waiting }) : null,
    agents.idle > 0 ? t('fleet.agents.idle', '{{n}} idle', { n: agents.idle }) : null
  ]
    .filter((part): part is string => part !== null)
    .join(', ')
}

/** "12 agents: 3 working, 9 idle"; "No agents running" only when the host listed none. */
export function fleetAgentsSummary(t: FleetTranslate, agents: FleetHostAgents): string {
  const n = agents.agents.length
  if (n === 0) {
    return t('fleet.agents.none', 'No agents running')
  }
  const states = fleetAgentStates(t, agents)
  return n === 1
    ? t('fleet.agents.one', '1 agent: {{states}}', { states })
    : t('fleet.agents.many', '{{n}} agents: {{states}}', { n, states })
}

export function fleetAgentActivityLabel(t: FleetTranslate, activity: FleetAgentActivity): string {
  switch (activity) {
    case 'working':
      return t('fleet.agents.stateWorking', 'working')
    case 'waiting':
      return t('fleet.agents.stateWaiting', 'waiting')
    case 'idle':
      return t('fleet.agents.stateIdle', 'idle')
  }
}

/** Idle agents an expanded host lists before its "Show all" row. */
export const FLEET_IDLE_AGENT_ROWS = 5

/** An expanded host's agent rows: every busy one, then idle ones up to the cap unless all are shown. */
export function fleetAgentRows(
  agents: FleetHostAgents,
  showAllIdle: boolean
): { shown: FleetHostAgent[]; hiddenIdle: number } {
  const busy = agents.agents.filter((agent) => agent.activity !== 'idle')
  const idle = agents.agents.filter((agent) => agent.activity === 'idle')
  const shownIdle = showAllIdle ? idle : idle.slice(0, FLEET_IDLE_AGENT_ROWS)
  return { shown: [...busy, ...shownIdle], hiddenIdle: idle.length - shownIdle.length }
}
