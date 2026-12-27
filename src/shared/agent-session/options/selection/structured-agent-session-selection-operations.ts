import {
  STRUCTURED_LAUNCH_OPTION_IDS,
  STRUCTURED_LAUNCH_SEED_OPTION_IDS
} from '../../../native-chat/input/session-options/native-chat-session-option-defaults'
import { decodeStructuredAgentSessionOptionValue } from './structured-agent-session-option-codec'
import type { NativeChatSessionOptionSettingsMutation } from '../../../native-chat/input/native-chat-session-options'
import type { AgentSessionWriteFailure } from '../../failures/agent-session-write-failure'

export type SelectionOutcome =
  | { kind: 'accepted'; options: Readonly<Record<string, string>> }
  | { kind: 'refused'; failure?: AgentSessionWriteFailure }
  | { kind: 'superseded' }
  | { kind: 'unknown'; failure?: AgentSessionWriteFailure }

const OPTION_ORDER: readonly string[] = STRUCTURED_LAUNCH_OPTION_IDS

type RememberedPicks = Extract<
  NativeChatSessionOptionSettingsMutation,
  { type: 'apply-picks' }
>['picks']
export type SelectionOperation = {
  identity: number
  key: string
  value: string
  model: string | null
  /** False when remembering must leave the new-chat model alone. */
  adoptsModel?: false
  transmitted: boolean
  outcome?: SelectionOutcome
  request?: Promise<SelectionOutcome>
  result: Promise<SelectionOutcome>
  resolve: (outcome: SelectionOutcome) => void
  previousPending?: SelectionOperation
  nextPending?: SelectionOperation
}

function createSelectionOperation(
  identity: number,
  key: string,
  value: string,
  model: string | null,
  adoptsModel?: false
): SelectionOperation {
  // Not Promise.withResolvers: the phone's WebKit before iOS 17.4 lacks it.
  let resolve: (outcome: SelectionOutcome) => void = () => {}
  const result = new Promise<SelectionOutcome>((resolveResult) => {
    resolve = resolveResult
  })
  return {
    identity,
    key,
    value,
    model: key === 'model' ? value : model,
    ...(adoptsModel === false && key !== 'model' ? { adoptsModel } : {}),
    transmitted: false,
    result,
    resolve
  }
}

function pendingModelAfter(
  op: SelectionOperation,
  clearsEffortOnModelChange: boolean
): SelectionOperation | undefined {
  if (clearsEffortOnModelChange && op.key === 'effort') {
    for (let next = op.nextPending; next; next = next.nextPending) {
      if (next.key === 'model') {
        return next
      }
    }
  }
  return undefined
}

function shouldSupersedeSettledEffort(
  clearsEffortOnModelChange: boolean,
  operation: SelectionOperation,
  clearedEffortBefore: number,
  outcome: SelectionOutcome
): boolean {
  return (
    clearsEffortOnModelChange &&
    operation.key === 'effort' &&
    operation.identity < clearedEffortBefore &&
    (outcome.kind === 'accepted' || outcome.kind === 'unknown')
  )
}

function pruneOlderEffortOnModelAccept(
  operation: SelectionOperation,
  outcome: Extract<SelectionOutcome, { kind: 'accepted' }>,
  operations: Map<number, SelectionOperation>,
  terminal: Set<number>,
  latest: Map<string, number>
): number {
  if (operation.key !== 'model' || outcome.options.effort !== undefined) {
    return 0
  }
  const effortId = latest.get('effort')
  const olderEffort = effortId !== undefined ? operations.get(effortId) : undefined
  if (olderEffort?.outcome && olderEffort.identity < operation.identity) {
    operations.delete(olderEffort.identity)
    terminal.delete(olderEffort.identity)
    latest.delete('effort')
  }
  return operation.identity
}

function shouldSupersedePendingPick(
  previous: SelectionOperation,
  key: string,
  offers?: (key: string, value: string) => boolean
): boolean {
  return (
    !previous.transmitted &&
    !previous.outcome &&
    (previous.key === key ||
      (key === 'model' && offers !== undefined && !offers(previous.key, previous.value)))
  )
}

function buildSelectionOverlay(
  currentOperations: readonly SelectionOperation[],
  modelOp: SelectionOperation | undefined,
  clearedEffortBefore: number
): Record<string, string> {
  const cutoff = Math.max(modelOp?.identity ?? 0, clearedEffortBefore)
  return Object.fromEntries(
    currentOperations
      .filter((op) => !(cutoff > 0 && op.key === 'effort' && op.identity < cutoff))
      .map((op) => [
        op.key,
        op.outcome?.kind === 'accepted' ? (op.outcome.options[op.key] ?? op.value) : op.value
      ])
  )
}

/** Finite operation precedence above a queried host answer; no mutation reply installs a base. */
export function createStructuredSessionSelectionController(
  remember: (picks: RememberedPicks) => void,
  isCurrent: () => boolean = () => true,
  options?: { clearsEffortOnModelChange?: boolean }
) {
  const clearsEffortOnModelChange = options?.clearsEffortOnModelChange === true
  let sequence = 0
  let revision = 0
  let adopted = 0
  let acceptedModelClearedEffortAt = 0
  const inFlight = new Set<Promise<SelectionOutcome>>()
  const operations = new Map<number, SelectionOperation>()
  const latest = new Map<string, number>()
  const remembered = new Map<string, number>()
  const terminal = new Set<number>()
  let terminalRevision = 0
  // Local untransmitted choices can be replaced; only live requests hold admission.
  const pendingCounts = new Map<string, number>()
  let pendingTail: SelectionOperation | undefined
  const currentOperations = () => [...latest.values()].flatMap((id) => operations.get(id) ?? [])
  const listeners = new Set<() => void>()
  const notify = () => {
    revision += 1
    for (const listener of listeners) {
      listener()
    }
  }
  const settle = (operation: SelectionOperation, outcome: SelectionOutcome): void => {
    if (operation.outcome) {
      return
    }
    if (
      !isCurrent() ||
      shouldSupersedeSettledEffort(
        clearsEffortOnModelChange,
        operation,
        acceptedModelClearedEffortAt,
        outcome
      )
    ) {
      outcome = { kind: 'superseded' }
    }
    operation.outcome = outcome
    if (operation.transmitted) {
      pendingCounts.set(operation.key, (pendingCounts.get(operation.key) ?? 1) - 1)
    }
    if (operation.previousPending) {
      operation.previousPending.nextPending = operation.nextPending
    }
    if (operation.nextPending) {
      operation.nextPending.previousPending = operation.previousPending
    } else {
      pendingTail = operation.previousPending
    }
    operation.previousPending = undefined
    operation.nextPending = undefined
    operation.resolve(outcome)
    if (outcome.kind === 'accepted' || outcome.kind === 'unknown') {
      terminal.add(operation.identity)
      terminalRevision = revision + 1
      if (clearsEffortOnModelChange && operation.key === 'model') {
        const effort = operations.get(latest.get('effort') ?? -1)
        if (effort && !effort.transmitted && effort.identity < operation.identity) {
          settle(effort, { kind: 'superseded' })
        }
      }
    }
    if (outcome.kind === 'accepted') {
      if (clearsEffortOnModelChange) {
        acceptedModelClearedEffortAt = Math.max(
          acceptedModelClearedEffortAt,
          pruneOlderEffortOnModelAccept(operation, outcome, operations, terminal, latest)
        )
      }
      const model =
        operation.key === 'model' ? (outcome.options.model ?? operation.model) : operation.model
      const value = decodeStructuredAgentSessionOptionValue(
        operation.key,
        outcome.options[operation.key] ?? operation.value
      )
      const key = operation.key === 'model' ? 'model' : JSON.stringify([model, operation.key])
      if (
        model &&
        value !== null &&
        STRUCTURED_LAUNCH_SEED_OPTION_IDS.some((id) => id === operation.key) &&
        (remembered.get(key) ?? 0) < operation.identity
      ) {
        remembered.set(key, operation.identity)
        const adopt = adopted <= operation.identity
        adopted = Math.max(adopted, operation.identity)
        try {
          remember([
            {
              modelId: model,
              optionId: operation.key,
              value,
              ...(!adopt || operation.adoptsModel === false
                ? { adoptModelAsLaunchDefault: false }
                : {})
            }
          ])
        } catch {
          /* Remembering never gates selection. */
        }
      }
    } else if (outcome.kind !== 'unknown') {
      operations.delete(operation.identity)
    }
    notify()
  }
  const transmit = (
    operation: SelectionOperation,
    send: (operation: SelectionOperation) => Promise<SelectionOutcome>
  ): Promise<SelectionOutcome> => {
    if (!isCurrent() || operation.outcome || operation.transmitted) {
      return operation.request ?? operation.result
    }
    // Only a definite refusal leaves the original model available for its queued effort.
    const model = pendingModelAfter(operation, clearsEffortOnModelChange)
    if (model) {
      void model.result.then((outcome) => {
        if (outcome.kind === 'refused') {
          void transmit(operation, send)
        }
      })
      return operation.result
    }
    operation.transmitted = true
    pendingCounts.set(operation.key, (pendingCounts.get(operation.key) ?? 0) + 1)
    inFlight.add(operation.result)
    void operation.result.then(() => inFlight.delete(operation.result))
    const request = (async () => send(operation))()
    operation.request = request
    void request.then(
      (outcome) => settle(operation, outcome),
      () => settle(operation, { kind: 'unknown' })
    )
    notify()
    return request
  }
  return {
    subscribe: (listener: () => void) => {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
    snapshot: () => revision,
    issue(
      key: string,
      value: string,
      model: string | null,
      offers?: (key: string, value: string) => boolean,
      onIssue?: (operation: SelectionOperation) => void,
      adoptsModel?: false
    ): SelectionOperation {
      if (!isCurrent()) {
        const outcome = { kind: 'superseded' } as const
        return {
          identity: 0,
          key,
          value,
          model,
          transmitted: false,
          outcome,
          result: Promise.resolve(outcome),
          resolve: () => {}
        }
      }
      for (const previous of currentOperations()) {
        if (shouldSupersedePendingPick(previous, key, offers)) {
          settle(previous, { kind: 'superseded' })
        }
      }
      const operation = createSelectionOperation(++sequence, key, value, model, adoptsModel)
      operation.previousPending = pendingTail
      if (pendingTail) {
        pendingTail.nextPending = operation
      }
      pendingTail = operation
      operations.set(operation.identity, operation)
      latest.set(key, operation.identity)
      // Publish issue facts before subscribers project this pending operation.
      onIssue?.(operation)
      notify()
      return operation
    },
    overlay(): Record<string, string> {
      const modelOp = clearsEffortOnModelChange
        ? operations.get(latest.get('model') ?? -1)
        : undefined
      return buildSelectionOverlay(
        currentOperations(),
        modelOp,
        clearsEffortOnModelChange ? acceptedModelClearedEffortAt : 0
      )
    },
    current: (key: string) => operations.get(latest.get(key) ?? -1),
    transmit,
    pending(): SelectionOperation[] {
      return [...operations.values()].filter((op) => !op.outcome)
    },
    isPending: (key: string) => (pendingCounts.get(key) ?? 0) > 0,
    pendingId: () => pendingTail?.key ?? null,
    freeze(replaced: readonly SelectionOperation[] = []): SelectionOperation[] {
      if (!isCurrent()) {
        return []
      }
      // A definitive create refusal permits a new capture; an ambiguous retry never calls freeze.
      for (const op of replaced) {
        if (!op.outcome && operations.get(op.identity) === op) {
          if (latest.get(op.key) === op.identity) {
            if (op.transmitted) {
              pendingCounts.set(op.key, (pendingCounts.get(op.key) ?? 1) - 1)
            }
            op.transmitted = false
          } else {
            settle(op, { kind: 'superseded' })
          }
        }
      }
      const frozen = currentOperations().filter(
        (op) => !op.transmitted && !op.outcome && !pendingModelAfter(op, clearsEffortOnModelChange)
      )
      for (const op of frozen) {
        op.transmitted = true
        pendingCounts.set(op.key, (pendingCounts.get(op.key) ?? 0) + 1)
      }
      return frozen
    },
    settle,
    terminalSnapshot: () => (terminal.size ? terminalRevision : 0),
    captureRead(): number[] {
      return [...terminal]
    },
    retire(identities: readonly number[]): void {
      for (const identity of identities) {
        operations.delete(identity)
        terminal.delete(identity)
      }
      if (identities.length) {
        terminalRevision = revision + 1
        notify()
      }
    },
    flush(send: (operation: SelectionOperation) => Promise<SelectionOutcome>): void {
      if (!isCurrent()) {
        return
      }
      const unsent = currentOperations().filter((op) => !op.transmitted && !op.outcome)
      unsent.sort((a, b) => OPTION_ORDER.indexOf(a.key) - OPTION_ORDER.indexOf(b.key))
      for (const operation of unsent) {
        void transmit(operation, send)
      }
    },
    async drain(): Promise<void> {
      while (inFlight.size) {
        await Promise.all(inFlight)
      }
    },
    abandon(): void {
      for (const operation of operations.values()) {
        settle(operation, { kind: 'superseded' })
      }
      operations.clear()
      latest.clear()
      remembered.clear()
      terminal.clear()
      pendingCounts.clear()
      acceptedModelClearedEffortAt = 0
      notify()
    }
  }
}
export type StructuredSessionSelectionController = ReturnType<
  typeof createStructuredSessionSelectionController
>
