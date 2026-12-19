import {
  FLEET_EVENT_KINDS,
  type FleetEvent,
  type FleetQueuedMove
} from './fleet-dashboard-contract'
import { fleetEventText, type FleetTranslate } from './fleet-dashboard-text'

const KINDS: ReadonlySet<string> = new Set(FLEET_EVENT_KINDS)

function isFleetEvent(value: unknown): value is FleetEvent {
  return (
    typeof value === 'object' &&
    value !== null &&
    'kind' in value &&
    typeof value.kind === 'string' &&
    KINDS.has(value.kind) &&
    'id' in value &&
    typeof value.id === 'number'
  )
}

/** The queued moves a fleet stream frame says could not run, each worded for a toast. */
export function queuedMoveFailureToasts(
  t: FleetTranslate,
  message: unknown
): { id: string; text: string }[] {
  if (
    typeof message !== 'object' ||
    message === null ||
    !('type' in message) ||
    message.type !== 'changed' ||
    !('events' in message) ||
    !Array.isArray(message.events)
  ) {
    return []
  }
  return message.events.flatMap((event: unknown) =>
    isFleetEvent(event) && event.kind === 'worker_move_failed'
      ? [{ id: `fleet-queued-move-failed-${event.id}`, text: fleetEventText(t, event) }]
      : []
  )
}

/** A move the coordinator queued for the worker's turn end, read from its answer to a move. */
export function queuedMoveAnswer(
  result: unknown
): { toName: string; warning: string | null } | null {
  if (typeof result !== 'object' || result === null || !('queued' in result)) {
    return null
  }
  const toName = 'toName' in result && typeof result.toName === 'string' ? result.toName : ''
  const warning = 'warning' in result && typeof result.warning === 'string' ? result.warning : null
  return { toName, warning }
}

/** The host a queued move goes to, as a person reads it (`here` is this coordinator). */
export function queuedMoveHost(t: FleetTranslate, move: Pick<FleetQueuedMove, 'toName'>): string {
  return move.toName === 'here' || move.toName === ''
    ? t('fleet.coordinator.self', 'this coordinator')
    : move.toName
}

export function queuedMoveText(
  t: FleetTranslate,
  move: Pick<FleetQueuedMove, 'toName' | 'startedAt'>
): string {
  if (move.startedAt) {
    return t('fleet.queuedMove.moving', 'Moving to {{host}}…', { host: queuedMoveHost(t, move) })
  }
  return t('fleet.queuedMove.badge', 'Moving to {{host}} after this turn', {
    host: queuedMoveHost(t, move)
  })
}

export function queuedMoveToast(
  t: FleetTranslate,
  queued: { toName: string; warning: string | null }
): { text: string; warning: string | null } {
  return {
    text: t('fleet.queuedMove.queued', 'Queued: moves to {{host}} when the current turn ends', {
      host: queuedMoveHost(t, queued)
    }),
    warning: queued.warning
      ? t('fleet.queuedMove.warning', 'It may not run then: {{reason}}', {
          reason: queued.warning
        })
      : null
  }
}
