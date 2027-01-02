import { AGENT_CHAT_PERMISSION_MODE_OPTION_ID } from '../../../agent-launch/permissions/agent-chat-permission-mode-option-id'
import type { AgentSessionWriteFailure } from '../../failures/agent-session-write-failure'
import type {
  SessionOptionDescriptor,
  SessionOptionValue
} from '../../../native-chat/input/native-chat-session-options'
import { encodeStructuredAgentSessionOptionValue } from '../selection/structured-agent-session-option-codec'
import {
  AGENT_DEFAULT_MODEL_CONSENT_OPTION_ID,
  agentDefaultModelPick
} from '../selection/agent-default-model-consent'
import {
  canSetStructuredAgentSessionOption,
  structuredAgentSessionDescribedModel
} from '../view/structured-agent-session-option-snapshot'
import {
  structuredAgentSessionOptionPicks,
  type StructuredAgentSessionOptionState
} from '../structured-agent-session-options'
import type {
  SelectionOperation,
  SelectionOutcome,
  StructuredSessionSelectionController
} from '../selection/structured-agent-session-selection-operations'

type WriteContext = {
  controller: StructuredSessionSelectionController
  record: StructuredAgentSessionOptionState['record']
  view: StructuredAgentSessionOptionState
  snapshot: SessionOptionDescriptor[]
  /** The effort the host's status last reported saved, even one the current model lacks. */
  savedEffort?: () => string | undefined
  ready: boolean
  providerStarting: boolean
  /** Reopened, or past its first turn or send: its value picks never adopt a new-chat model. */
  existingChat: boolean
  isCurrentContext: () => boolean
  hold?: (
    id: string,
    encoded: string,
    view: StructuredAgentSessionOptionState
  ) => Promise<SelectionOutcome> | null
  /** `queued` is true when it sends picks taken before the chat attached. */
  flush: (isCurrent: () => boolean, queued?: boolean) => void
  /** The chat has not attached: picks wait for flushQueued, and setOption returns once taken. */
  queues?: boolean
  capturePresentation?: () => () => boolean
  /** Asks before a pick the agent also saves as its own default; without it such a pick is not taken. */
  confirmAgentDefault?: (modelLabel: string) => Promise<boolean>
  presentFailure?: (failure: AgentSessionWriteFailure) => void
  revalidate: () => void
  revalidateOn: 'settled' | 'refused-current'
}

type IssueReceipt = Pick<WriteContext, 'controller' | 'record' | 'providerStarting'> & {
  operation: SelectionOperation
}

export function acceptedStructuredSessionSelectionOutcome(
  pick: Pick<SelectionOperation, 'key' | 'value'>,
  options?: Readonly<Record<string, string>>
): SelectionOutcome {
  return { kind: 'accepted', options: options ?? { [pick.key]: pick.value } }
}

type WriteAdmissionContext = Pick<
  WriteContext,
  'controller' | 'view' | 'snapshot' | 'ready' | 'providerStarting' | 'isCurrentContext'
>

function admitsStructuredAgentSessionOption(
  context: WriteAdmissionContext,
  id: string,
  value: SessionOptionValue
): boolean {
  const { controller, view } = context
  const encoded = encodeStructuredAgentSessionOptionValue(id, value)
  const pending =
    !context.providerStarting &&
    id !== AGENT_CHAT_PERMISSION_MODE_OPTION_ID &&
    controller.isPending(id)
  return !(
    !context.isCurrentContext() ||
    !context.ready ||
    (!view.catalog && id !== 'interactionMode') ||
    encoded === null ||
    (id === AGENT_CHAT_PERMISSION_MODE_OPTION_ID &&
      value === 'own' &&
      !view.permissionOwnSupported) ||
    !canSetStructuredAgentSessionOption(view, id, value, context.snapshot, context.ready, pending)
  )
}

/** Presentation uses the same admission rule as live picks, without feeding it back into the writer. */
export function structuredAgentSessionOptionAvailability(
  context: WriteAdmissionContext
): SessionOptionDescriptor[] {
  return context.snapshot.map((descriptor) =>
    descriptor.id === 'interactionMode' && descriptor.kind.type === 'select'
      ? {
          ...descriptor,
          settable:
            descriptor.settable &&
            admitsStructuredAgentSessionOption(
              context,
              descriptor.id,
              descriptor.kind.currentValue ?? 'default'
            )
        }
      : descriptor
  )
}

/** The effort the host will answer with for `model`: the saved one if listed, else its default. */
function effortShownWithModel(
  { controller, view, savedEffort }: WriteContext,
  model: string
): string | undefined {
  const kind = structuredAgentSessionDescribedModel(view, model)?.options.find(
    (option) => option.id === 'effort'
  )?.kind
  if (kind?.type !== 'select') {
    return undefined
  }
  const saved =
    controller.current('effort')?.value ??
    (view.acceptedInputSources?.effort === 'saved'
      ? view.record.values.effort?.value
      : savedEffort?.())
  const listed = (level: unknown) => kind.choices.find(({ value }) => value === level)?.value
  // A saved effort the host did not answer with may give way to the launch arguments, not to a default.
  const takesDefault =
    saved !== 'none' && view.acceptedInputSources?.effort && kind.defaultIsCliDefault
  return listed(saved) ?? (saved && takesDefault ? listed(kind.defaultValue) : undefined)
}

export type StructuredAgentSessionOptionWriteOptions = {
  requireConfirmed?: boolean
  onUnconfirmed?: () => void
  /** Queued and held writes can settle after setOption returns. */
  onIssued?: (result: Promise<SelectionOutcome>) => void
}

/** One action transaction over the existing finite operation controller. */
export function createStructuredAgentSessionOptionsWriteOwner(read: () => WriteContext) {
  let receipt: IssueReceipt | undefined
  let attachment = 0
  const queued = new Map<SelectionOperation, StructuredSessionSelectionController>()
  let pendingGjcConsent:
    | { model: string; controller: StructuredSessionSelectionController }
    | undefined
  return {
    admits: (id: string, value: SessionOptionValue) =>
      admitsStructuredAgentSessionOption(read(), id, value),
    pendingOptionId(
      controller: StructuredSessionSelectionController,
      record: WriteContext['record']
    ): string | null {
      if (
        !receipt ||
        receipt.controller !== controller ||
        receipt.record !== record ||
        receipt.providerStarting ||
        receipt.operation.key === AGENT_CHAT_PERMISSION_MODE_OPTION_ID
      ) {
        return null
      }
      // Only the latest issue chooses the key; older requests cannot resurrect a lock.
      return controller.isPending(receipt.operation.key) ? receipt.operation.key : null
    },
    detach(): void {
      attachment += 1
      receipt = undefined
      pendingGjcConsent = undefined
    },
    /** Sends picks taken before attach; the latest one locks the picker as a live pick does. */
    flushQueued(): void {
      const context = read()
      const issuedAttachment = attachment
      if (receipt && receipt.controller === context.controller && !receipt.operation.transmitted) {
        receipt = {
          ...receipt,
          record: context.record,
          providerStarting: context.providerStarting
        }
      }
      context.flush(() => issuedAttachment === attachment && context.isCurrentContext(), true)
    },
    /** Withdraws this writer's unsent queued picks, leaving picks others issued on the controller. */
    dropQueued(): void {
      for (const [operation, controller] of queued) {
        if (!operation.transmitted) {
          controller.settle(operation, { kind: 'superseded' })
        }
      }
    },
    async setOption(
      id: string,
      value: SessionOptionValue,
      options?: StructuredAgentSessionOptionWriteOptions
    ): Promise<boolean> {
      let context = read()
      const agentDefault = agentDefaultModelPick(context.view, id, value)
      if (agentDefault !== undefined) {
        if (!admitsStructuredAgentSessionOption(context, id, value)) {
          return false
        }
        const asked = attachment
        const label = context.view.catalog?.models.find((row) => row.id === agentDefault)?.label
        const controller = context.controller
        const approval =
          context.record.agent === 'gajae-code' ? { model: agentDefault, controller } : undefined
        if (approval) {
          if (
            pendingGjcConsent?.controller === controller &&
            pendingGjcConsent.model === agentDefault
          ) {
            return false
          }
          pendingGjcConsent = approval
        }
        try {
          if (
            !(await context.confirmAgentDefault?.(label ?? agentDefault)) ||
            asked !== attachment ||
            !context.isCurrentContext()
          ) {
            return false
          }
          context = read()
          if (approval && (pendingGjcConsent !== approval || context.controller !== controller)) {
            return false
          }
        } finally {
          if (approval && pendingGjcConsent === approval) {
            pendingGjcConsent = undefined
          }
        }
      }
      const { controller, view } = context
      const encoded = encodeStructuredAgentSessionOptionValue(id, value)
      if (
        !admitsStructuredAgentSessionOption(context, id, value) ||
        encoded === null ||
        (options?.requireConfirmed && context.queues)
      ) {
        return false
      }
      if (id === 'model' && context.record.agent === 'gajae-code') {
        // A newer deliberate model pick withdraws the decision, even when it needs no consent.
        pendingGjcConsent = undefined
      }
      const issuedAttachment = attachment
      const isCurrent = () => {
        const current = read()
        return (
          issuedAttachment === attachment &&
          context.isCurrentContext() &&
          current.controller === controller &&
          current.record === context.record
        )
      }
      // Notices follow the platform's presentation scope; a record reset on the same chat still reports.
      const settled = (outcome: SelectionOutcome, presents: boolean) => {
        if (
          (outcome.kind === 'refused' || outcome.kind === 'unknown') &&
          outcome.failure &&
          presents
        ) {
          context.presentFailure?.(outcome.failure)
        }
        if (context.revalidateOn === 'settled' || (outcome.kind === 'refused' && isCurrent())) {
          context.revalidate()
        }
      }
      if (context.hold) {
        if (agentDefault !== undefined) {
          void context.hold(AGENT_DEFAULT_MODEL_CONSENT_OPTION_ID, agentDefault, view)
        }
        const held = context.hold(id, encoded, view)
        if (held) {
          options?.onIssued?.(held)
        }
        // Held picks precede any presentation scope, so every refusal reports.
        void held?.then((outcome) => settled(outcome, outcome.kind === 'refused'))
        return held !== null
      }
      const presents = context.capturePresentation?.()
      const pick = structuredAgentSessionOptionPicks(
        view,
        { [id]: encoded },
        context.existingChat
      )[0]
      const consentOperation =
        agentDefault === undefined
          ? undefined
          : controller.issue(AGENT_DEFAULT_MODEL_CONSENT_OPTION_ID, agentDefault, null)
      const operation = controller.issue(
        id,
        encoded,
        pick?.modelId ?? null,
        undefined,
        (operation) => {
          if (id === 'model' && view.record.agent === 'codex') {
            operation.showsEffort = effortShownWithModel(context, encoded)
          }
          receipt = {
            operation,
            controller,
            record: context.record,
            providerStarting: context.providerStarting
          }
        },
        pick?.adoptModelAsLaunchDefault === false ? false : undefined
      )
      options?.onIssued?.(operation.result)
      context.flush(isCurrent)
      if (context.queues) {
        if (consentOperation) {
          queued.set(consentOperation, controller)
          void consentOperation.result.then(() => queued.delete(consentOperation))
        }
        queued.set(operation, controller)
        void operation.result.then((outcome) => {
          queued.delete(operation)
          settled(outcome, presents?.() ?? true)
        })
        return operation.outcome?.kind !== 'refused'
      }
      const outcome = await operation.result
      settled(outcome, presents?.() ?? true)
      if (options?.requireConfirmed) {
        if (outcome.kind === 'unknown') {
          options.onUnconfirmed?.()
        }
        return outcome.kind === 'accepted'
      }
      return outcome.kind !== 'refused'
    }
  }
}
