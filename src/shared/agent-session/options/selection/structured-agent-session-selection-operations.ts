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
  /** The effort a model settles on, shown and sent with it until the host answers. */
  showsEffort?: string
  implicitSpeed?: boolean
  fastServiceTier?: string
  saveWithModel?: boolean
  modelPicks?: Map<string, SelectionOperation>
  transmitted: boolean
  outcome?: SelectionOutcome
  request?: Promise<SelectionOutcome>
  result: Promise<SelectionOutcome>
  resolve: (outcome: SelectionOutcome) => void
  previousPending?: SelectionOperation
  nextPending?: SelectionOperation
}

type RememberSelection = (
  picks: RememberedPicks,
  speed: Pick<SelectionOperation, 'implicitSpeed' | 'fastServiceTier'>
) => Promise<void> | void

function createSelectionMemory(
  remember: RememberSelection,
  isCurrent: () => boolean,
  latest: ReadonlyMap<string, number>,
  agent?: string
) {
  let adopted = 0
  let pending: Promise<void> | undefined
  const remembered = new Map<string, number>()
  const isLatest = (op: SelectionOperation) => latest.get(op.key) === op.identity
  const memoryKey = (key: string, model: string) => {
    // A late reply for the previous Codex model must not undo a newer speed.
    if (agent === 'codex' && (key === 'serviceTier' || key === 'fastMode')) {
      return 'serviceTier'
    }
    return key === 'model' ? key : JSON.stringify([model, key])
  }
  const save = async (operation: SelectionOperation) => {
    const { outcome, modelPicks: group } = operation
    const model =
      operation.key === 'model' && outcome?.kind === 'accepted'
        ? (outcome.options.model ?? operation.model)
        : operation.model
    if (!model || !STRUCTURED_LAUNCH_SEED_OPTION_IDS.some((id) => id === operation.key)) {
      return
    }
    if (group) {
      // A bot must save the model and its options in one update, regardless of reply order.
      await Promise.all([...group.values()].map((op) => op.result))
      if (!isCurrent() || operation.modelPicks !== group) {
        return
      }
      operation.modelPicks = undefined
    }
    const modelAccepted = outcome?.kind === 'accepted' && (!group || isLatest(operation))
    const choices = modelAccepted ? [operation] : []
    if (group) {
      choices.push(...group.values())
    }
    const picks: RememberedPicks[number][] = []
    const speed: Pick<SelectionOperation, 'implicitSpeed' | 'fastServiceTier'> = {}
    for (const op of choices) {
      if (
        op.outcome?.kind !== 'accepted' ||
        (op !== operation && !isLatest(op)) ||
        (op.implicitSpeed && !modelAccepted)
      ) {
        continue
      }
      const value = decodeStructuredAgentSessionOptionValue(
        op.key,
        op.outcome.options[op.key] ?? op.value
      )
      const key = memoryKey(op.key, model)
      if (value === null || (remembered.get(key) ?? 0) >= op.identity) {
        continue
      }
      if (op.implicitSpeed) {
        speed.implicitSpeed = true
      } else {
        remembered.set(key, op.identity)
        if (op.key === 'serviceTier' && op.value === value && value === op.fastServiceTier) {
          speed.fastServiceTier = value
        }
      }
      const adopt = op === operation && op.adoptsModel !== false && adopted <= op.identity
      if (adopt) {
        adopted = op.identity
      }
      picks.push({
        modelId: model,
        optionId: op.key,
        value,
        ...(!adopt ? { adoptModelAsLaunchDefault: false } : {})
      })
    }
    if (picks.length) {
      // A bot compares each edit against its saved launch before deciding to write it.
      const write = () => (isCurrent() ? remember(picks, speed) : undefined)
      if (agent === 'codex') {
        pending = (pending ? pending.then(write) : Promise.resolve(write())).catch(() => undefined)
      } else {
        await write()
      }
    }
  }
  return { save, clear: () => remembered.clear() }
}

/** Finite operation precedence above a queried host answer; no mutation reply installs a base. */
export function createStructuredSessionSelectionController(
  remember: RememberSelection,
  isCurrent: () => boolean = () => true,
  agent?: string
) {
  let sequence = 0
  let revision = 0
  const inFlight = new Set<Promise<SelectionOutcome>>()
  const operations = new Map<number, SelectionOperation>()
  const latest = new Map<string, number>()
  const memory = createSelectionMemory(remember, isCurrent, latest, agent)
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
    if (!isCurrent()) {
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
    }
    if (
      operation.modelPicks ||
      (outcome.kind === 'accepted' && !operation.saveWithModel && !operation.implicitSpeed)
    ) {
      void memory.save(operation).catch(() => undefined)
    }
    if (outcome.kind !== 'accepted' && outcome.kind !== 'unknown') {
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
      source?: Pick<SelectionOperation, 'adoptsModel' | 'implicitSpeed' | 'fastServiceTier'>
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
      const selected = agent === 'codex' ? operations.get(latest.get('model') ?? -1) : undefined
      for (const previous of currentOperations()) {
        if (
          !previous.transmitted &&
          !previous.outcome &&
          (previous.key === key ||
            (key === 'model' && offers && !offers(previous.key, previous.value)))
        ) {
          settle(previous, { kind: 'superseded' })
        }
      }
      // Not Promise.withResolvers: the phone's WebKit before iOS 17.4 lacks it.
      let resolve: (outcome: SelectionOutcome) => void = () => {}
      const result = new Promise<SelectionOutcome>((resolveResult) => {
        resolve = resolveResult
      })
      const operation: SelectionOperation = {
        identity: ++sequence,
        key,
        value,
        model: key === 'model' ? value : model,
        ...(key !== 'model' ? source : undefined),
        transmitted: false,
        result,
        resolve
      }
      if (selected && selected.model === operation.model) {
        if (key === 'model') {
          operation.modelPicks = selected.modelPicks
          selected.modelPicks = undefined
        } else if (
          !selected.outcome &&
          STRUCTURED_LAUNCH_SEED_OPTION_IDS.some((id) => id === key)
        ) {
          selected.modelPicks ??= new Map()
          selected.modelPicks.set(key, operation)
          operation.saveWithModel = true
        }
      }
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
      const values = Object.fromEntries(
        currentOperations().map((op) => [
          op.key,
          op.outcome?.kind === 'accepted' ? (op.outcome.options[op.key] ?? op.value) : op.value
        ])
      )
      if (values.model !== undefined) {
        const model = operations.get(latest.get('model') ?? -1)
        // An effort picked after the model wins.
        if (
          model?.showsEffort &&
          model.identity > (operations.get(latest.get('effort') ?? -1)?.identity ?? 0)
        ) {
          values.effort = model.showsEffort
        }
      }
      return values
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
      const frozen = currentOperations().filter((op) => !op.transmitted && !op.outcome)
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
      memory.clear()
      terminal.clear()
      pendingCounts.clear()
      notify()
    }
  }
}
export type StructuredSessionSelectionController = ReturnType<
  typeof createStructuredSessionSelectionController
>
