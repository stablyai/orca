import { TUI_AGENT_DISPLAY_NAMES } from '../../agent-launch/catalog/tui-agent-display-names'
import { formatMib } from '../hosts/host-resources-contract'
import type { FleetTranslate } from './fleet-dashboard-text'
import type { WorkerMoveTarget, WorkerStartPlaces } from './worker-move-targets'

/** One "Runs on" row of New worker, on the desktop and the phone. */
export type WorkerStartChoice = {
  /** Stable across reads: `here`, `any`, `host:<id>` or `pool:<name>`. */
  key: string
  kind: 'any' | 'here' | 'host' | 'pool'
  /** chatWorkerStart's `on` (`any` or a host id); null with a pool, or to start it here. */
  on: string | null
  /** Sent as `pool`, which older coordinators also know. */
  pool: string | null
  label: string
  detail: string | null
  /** Why it takes no new worker now; null when it does. */
  disabled: string | null
  /** The agents a worker can run there; null when it cannot tell. */
  agents: string[] | null
}

const K = 'components.native-chat.workerDock.'
const HERE = 'here'

function blockText(t: FleetTranslate, target: WorkerMoveTarget): string | null {
  if (target.agents && target.agents.length === 0) {
    return t(`${K}startNoAgent`, 'No agent CLI')
  }
  switch (target.blocked) {
    case 'away':
      return t(`${K}startAway`, 'Away')
    case 'draining':
      return t(`${K}startDraining`, 'Draining')
    case 'full':
      return t(`${K}startFull`, 'Full')
    case null:
    case undefined:
      return null
  }
}

/** "3.2 GiB free · 1/2 workers"; null when the coordinator said neither. */
function hostDetail(t: FleetTranslate, target: WorkerMoveTarget): string | null {
  const parts = [
    typeof target.ramLeftMib === 'number'
      ? t(`${K}startRamFree`, '{{ram}} free', { ram: formatMib(Math.max(0, target.ramLeftMib)) })
      : null,
    typeof target.load === 'number'
      ? typeof target.cap === 'number'
        ? t(`${K}startLoadCap`, '{{load}}/{{cap}} workers', { load: target.load, cap: target.cap })
        : t(`${K}startLoad`, '{{count}} workers', {
            count: target.load,
            defaultValue_one: '{{count}} worker'
          })
      : null
  ].filter((part): part is string => part !== null)
  return parts.length > 0 ? parts.join(' · ') : null
}

/** Every agent the listed hosts know of; null when none of them could say. */
function agentUnion(targets: readonly WorkerMoveTarget[]): string[] | null {
  const known = targets.flatMap((target) => (target.agents ? [target.agents] : []))
  return known.length > 0 ? [...new Set(known.flat())] : null
}

function hostChoice(t: FleetTranslate, target: WorkerMoveTarget): WorkerStartChoice {
  const here = target.id === HERE
  return {
    key: here ? HERE : `host:${target.id}`,
    kind: here ? 'here' : 'host',
    on: here ? null : target.id,
    pool: null,
    label: target.name ?? t(`${K}thisComputer`, 'This computer'),
    detail: hostDetail(t, target),
    // A start here skips placement, so only a missing agent CLI stops it.
    disabled: here && target.agents?.length !== 0 ? null : blockText(t, target),
    agents: target.agents ?? null
  }
}

function poolChoice(t: FleetTranslate, pool: string, agents: string[] | null): WorkerStartChoice {
  return {
    key: `pool:${pool}`,
    kind: 'pool',
    on: null,
    pool,
    label: t(`${K}startInPool`, 'New pod in {{pool}}', { pool }),
    detail: null,
    disabled: null,
    agents
  }
}

/** The "Runs on" rows: with the worker fleet on, any host (the default), this computer, each
 *  worker host and each pool; an older coordinator, whose start drops `on` and `agent`, only
 *  this computer and the pools; else this computer alone. Null places: the read failed. */
export function workerStartChoices(
  t: FleetTranslate,
  places: WorkerStartPlaces | null
): WorkerStartChoice[] {
  const here = places?.targets.find((target) => target.id === HERE) ?? { id: HERE, name: null }
  const onlyHere = { ...hostChoice(t, here), detail: null, disabled: null }
  if (!places || places.fleet === 'off') {
    return [onlyHere]
  }
  if (places.fleet === 'legacy') {
    return [{ ...onlyHere, agents: null }, ...places.pools.map((pool) => poolChoice(t, pool, null))]
  }
  const workers = places.targets.filter((target) => target.worker !== false)
  const open = workers.filter((target) => blockText(t, target) === null)
  const hosts = workers
    .filter((target) => target.id !== HERE)
    .map((target) => hostChoice(t, target))
    .toSorted((a, b) => Number(a.disabled !== null) - Number(b.disabled !== null))
  return [
    {
      key: 'any',
      kind: 'any',
      on: 'any',
      pool: null,
      label: t(`${K}startAnyHost`, 'Any fleet host'),
      detail: t(`${K}startAnyHostDetail`, 'The least loaded host that fits'),
      disabled: null,
      agents: agentUnion(open)
    },
    hostChoice(t, here),
    ...hosts,
    ...places.pools.map((pool) =>
      poolChoice(t, pool, agentUnion(places.targets.filter((target) => target.pool === pool)))
    )
  ]
}

/** chatWorkerStart's params for a chat's start on this row and agent (null: its default). */
export function chatWorkerStartParams(
  chat: string,
  spec: string,
  choice: Pick<WorkerStartChoice, 'on' | 'pool'>,
  agent: string | null
): { chat: string; spec: string; on?: string; pool?: string; agent?: string } {
  return {
    chat,
    spec,
    ...(choice.pool ? { pool: choice.pool } : choice.on ? { on: choice.on } : {}),
    ...(agent ? { agent } : {})
  }
}

/** The remembered row while it can take a worker; else any host, else the first that can. */
export function pickWorkerStartChoice(
  choices: readonly WorkerStartChoice[],
  remembered: string | null | undefined
): WorkerStartChoice | null {
  const open = choices.filter((choice) => choice.disabled === null)
  return (
    open.find((choice) => choice.key === remembered) ??
    open.find((choice) => choice.key === 'any') ??
    open[0] ??
    null
  )
}

/** The remembered agent where the chosen place has it, else Claude, else its first; null when it
 *  cannot tell (the worker starts on its default agent). */
export function pickWorkerStartAgent(
  agents: readonly string[] | null,
  remembered: string | null | undefined
): string | null {
  if (!agents || agents.length === 0) {
    return null
  }
  return [remembered, 'claude'].find((agent) => agent && agents.includes(agent)) ?? agents[0]
}

export function workerAgentLabel(agent: string): string {
  // Own keys only, and not Object.hasOwn: the phone runs on iOS 15.1.
  const known: unknown = Object.getOwnPropertyDescriptor(TUI_AGENT_DISPLAY_NAMES, agent)?.value
  return typeof known === 'string' ? known : agent
}

/** The last place and agent a chat started a worker with, by chat; newest last. */
export type WorkerStartMemory = Record<string, { place: string; agent: string | null }>

const MEMORY_LIMIT = 50

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

export function readWorkerStartMemory(raw: unknown): WorkerStartMemory {
  if (typeof raw !== 'object' || raw === null) {
    return {}
  }
  const memory: WorkerStartMemory = {}
  for (const [chat, value] of Object.entries(raw)) {
    const place: unknown = isRecord(value) ? value.place : undefined
    const agent: unknown = isRecord(value) ? value.agent : undefined
    if (typeof place === 'string') {
      memory[chat] = { place, agent: typeof agent === 'string' ? agent : null }
    }
  }
  return memory
}

export function rememberWorkerStart(
  memory: WorkerStartMemory,
  chat: string,
  choice: { place: string; agent: string | null }
): WorkerStartMemory {
  const { [chat]: _old, ...rest } = memory
  const kept = Object.entries(rest).slice(-(MEMORY_LIMIT - 1))
  return { ...Object.fromEntries(kept), [chat]: choice }
}
