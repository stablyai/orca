import { describe, expect, it } from 'vitest'
import {
  createStructuredSessionSelectionController
} from './structured-agent-session-selection-operations'

describe('createStructuredSessionSelectionController.flush', () => {
  it('flushes model before unlisted options such as thinking', async () => {
    const controller = createStructuredSessionSelectionController(() => {})
    const sent: string[] = []

    controller.issue('thinking', 'false', 'claude-opus-4-8')
    controller.issue('model', 'claude-opus-4-8', 'claude-opus-4-8')
    controller.issue('effort', 'high', 'claude-opus-4-8')

    controller.flush(async (operation) => {
      sent.push(operation.key)
      return { kind: 'accepted', options: { [operation.key]: operation.value } }
    })

    await controller.drain()
    expect(sent).toEqual(['model', 'effort', 'thinking'])
  })

  it('keeps relative order among unlisted options after ordered launch options', async () => {
    const controller = createStructuredSessionSelectionController(() => {})
    const sent: string[] = []

    controller.issue('thinking', 'true', 'claude-opus-4-8')
    controller.issue('customMode', 'strict', 'claude-opus-4-8')
    controller.issue('permissionMode', 'ask', 'claude-opus-4-8')
    controller.issue('model', 'claude-opus-4-8', 'claude-opus-4-8')

    controller.flush(async (operation) => {
      sent.push(operation.key)
      return { kind: 'accepted', options: { [operation.key]: operation.value } }
    })

    await controller.drain()
    expect(sent).toEqual(['model', 'permissionMode', 'thinking', 'customMode'])
  })
})
