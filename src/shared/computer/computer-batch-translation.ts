import type {
  ComputerBatchRequest,
  ComputerBatchStep,
  ComputerBatchTarget
} from './computer-batch-types'
import { splitComputerUseKeySpec } from './computer-use-key-spec'

/** A step in the helper's own vocabulary: the existing single-action methods and their params. */
export type ComputerHelperStep = {
  method:
    | 'getAppState'
    | 'click'
    | 'typeText'
    | 'pressKey'
    | 'hotkey'
    | 'pasteText'
    | 'setValue'
    | 'scroll'
    | 'drag'
    | 'performSecondaryAction'
    | 'wait'
    | 'launchApp'
  params: Record<string, unknown>
}

function pointOrElement(
  target: ComputerBatchTarget,
  keys: { index: string; x: string; y: string }
): Record<string, unknown> {
  return 'index' in target
    ? { [keys.index]: target.index }
    : { [keys.x]: target.x, [keys.y]: target.y }
}

const CLICK_KEYS = { index: 'elementIndex', x: 'x', y: 'y' }

export function translateComputerBatchStep(
  step: ComputerBatchStep,
  batch: Pick<ComputerBatchRequest, 'app' | 'session' | 'worktree' | 'windowId'>
): ComputerHelperStep {
  const app = step.app ?? batch.app
  if (step.do === 'launch') {
    return {
      method: 'launchApp',
      params: {
        app,
        ...(batch.session ? { session: batch.session } : {}),
        ...(!batch.session && batch.worktree ? { worktree: batch.worktree } : {})
      }
    }
  }
  const target = {
    app,
    ...(batch.session ? { session: batch.session } : {}),
    ...(!batch.session && batch.worktree ? { worktree: batch.worktree } : {}),
    // Why: a window id belongs to the batch's app; a step naming another app uses that app's focused window.
    // A batch without its own app gives the window to the steps that name one.
    ...(batch.windowId !== undefined &&
    (step.app === undefined || batch.app === undefined || step.app === batch.app)
      ? { windowId: batch.windowId }
      : {})
  }
  switch (step.do) {
    case 'observe':
      return { method: 'getAppState', params: target }
    case 'click':
      return {
        method: 'click',
        params: {
          ...target,
          ...pointOrElement(step.at, CLICK_KEYS),
          ...(step.button ? { mouseButton: step.button } : {}),
          ...(step.count !== undefined ? { clickCount: step.count } : {}),
          ...(step.hold?.length ? { modifiers: step.hold.join('+') } : {})
        }
      }
    case 'type':
      return {
        method: 'typeText',
        params: {
          ...target,
          text: step.text,
          ...(step.into !== undefined ? { elementIndex: step.into } : {})
        }
      }
    case 'key': {
      // Why: the helper has two entry points, one key or a chord; both go through the blocked-combo check.
      const parts = splitComputerUseKeySpec(step.combo)
      return {
        method: parts !== null && parts.length > 1 ? 'hotkey' : 'pressKey',
        params: { ...target, key: step.combo }
      }
    }
    case 'paste':
      return { method: 'pasteText', params: { ...target, text: step.text } }
    case 'set':
      return {
        method: 'setValue',
        params: { ...target, elementIndex: step.index, value: step.value }
      }
    case 'scroll':
      return {
        method: 'scroll',
        params: {
          ...target,
          ...pointOrElement(step.at, CLICK_KEYS),
          direction: step.dir,
          ...(step.pages !== undefined ? { pages: step.pages } : {})
        }
      }
    case 'drag':
      return {
        method: 'drag',
        params: {
          ...target,
          ...pointOrElement(step.from, { index: 'fromElementIndex', x: 'fromX', y: 'fromY' }),
          ...pointOrElement(step.to, { index: 'toElementIndex', x: 'toX', y: 'toY' })
        }
      }
    case 'secondary':
      return {
        method: 'performSecondaryAction',
        params: { ...target, elementIndex: step.index, action: step.action }
      }
    case 'wait':
      return {
        method: 'wait',
        params: {
          ...target,
          ...(step.until.text !== undefined ? { text: step.until.text } : {}),
          ...(step.until.windowTitle !== undefined ? { windowTitle: step.until.windowTitle } : {}),
          ...(step.until.gone ? { gone: true } : {}),
          ...(step.timeoutMs !== undefined ? { timeoutMs: step.timeoutMs } : {})
        }
      }
  }
}
