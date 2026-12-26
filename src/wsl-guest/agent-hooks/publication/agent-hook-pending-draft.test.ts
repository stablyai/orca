import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { AgentHookEventPayload } from '#shared/agent-hook-listener/listener-event'
import { RelayDispatcher } from '../../transport/publication/dispatcher'
import type { RelayClientWrite } from '../../transport/writer/dispatcher-writer-sink'
import { buildRelayHookEnvelope } from './agent-hook-envelope-build'
import { publishAgentHookEnvelope } from './agent-hook-envelope-publication'

beforeEach(() => vi.useFakeTimers())
afterEach(() => vi.useRealTimers())

const piEvent = (hookEventName: string, composerDraft: boolean) => {
  const event: AgentHookEventPayload = {
    paneKey: 'tab-1:11111111-1111-4111-8111-111111111111',
    connectionId: null,
    hookEventName,
    payload: { state: 'done', prompt: 'build', agentType: 'pi', composerDraft }
  }
  return buildRelayHookEnvelope(event, 'pi')
}

it('still delivers a finished turn that was waiting for queue space when the user typed', () => {
  let blocked = true
  let drain = () => {}
  const written: string[] = []
  const write: RelayClientWrite = (data, onSettled) => {
    written.push(data.toString())
    onSettled({ ok: true })
    return !blocked
  }
  const dispatcher = new RelayDispatcher(write, {
    waitWriteDrain: (callback) => {
      drain = callback
      return () => {}
    }
  })
  while (dispatcher.publishProducerNotification(1, 'filler', {}, { logDrop: false })) {
    // Fill the queue until the link refuses even the smallest frame.
  }

  publishAgentHookEnvelope(dispatcher, piEvent('agent_end', false))
  publishAgentHookEnvelope(dispatcher, piEvent('composer_draft', true))
  blocked = false
  drain()
  vi.advanceTimersByTime(1_000)

  const delivered = written.filter((frame) => frame.includes('"paneKey"'))
  dispatcher.dispose()
  expect(delivered).toHaveLength(1)
  expect(delivered[0]).toContain('"hookEventName":"agent_end"')
  expect(delivered[0]).toContain('"composerDraft":true')
})
