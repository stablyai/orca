import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { RelayAgentHookServer } from '../server/agent-hook-server'
import type { AgentHookRelayEnvelope } from '../../../shared/agent-hook-listener/transport/agent-hook-relay'
import { makePaneKey } from '../../../shared/workspace-layout/stable-pane-id'

const PANE = makePaneKey('tab-1', '11111111-1111-4111-8111-111111111111')
const AGENT = 'a9de070bc47af3cd6'
let dir: string
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'relay-claude-subagent-label-'))
})
afterEach(() => rmSync(dir, { recursive: true, force: true }))

it('forwards a late agent name as the same row with only the name changed', async () => {
  const forwarded: AgentHookRelayEnvelope[] = []
  let onNamed = (): void => {}
  const named = new Promise<void>((resolve) => {
    onNamed = resolve
  })
  const relay = new RelayAgentHookServer({
    endpointDir: dir,
    forward: (envelope) => {
      forwarded.push(envelope)
      if (envelope.payload?.subagents?.[0]?.description) {
        onNamed()
      }
    }
  })
  await relay.start()
  const post = async (payload: Record<string, unknown>) => {
    const { port, token } = relay.getCoordinates()
    const response = await fetch(`http://127.0.0.1:${port}/hook/claude`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Orca-Agent-Hook-Token': token },
      body: JSON.stringify({
        paneKey: PANE,
        tabId: 'tab-1',
        worktreeId: 'wt-1',
        payload: {
          session_id: 'claude-1',
          transcript_path: join(dir, 'claude-1.jsonl'),
          ...payload
        }
      })
    })
    expect(response.status).toBe(204)
  }
  try {
    mkdirSync(join(dir, 'claude-1', 'subagents'), { recursive: true })
    writeFileSync(
      join(dir, 'claude-1', 'subagents', `agent-${AGENT}.meta.json`),
      JSON.stringify({ description: 'Review the parser' })
    )
    await post({ hook_event_name: 'UserPromptSubmit', prompt: 'review it' })
    await post({
      hook_event_name: 'Stop',
      background_tasks: [{ id: AGENT, type: 'subagent', status: 'running' }]
    })
    await post({
      hook_event_name: 'PermissionRequest',
      agent_id: AGENT,
      agent_type: 'general-purpose',
      tool_name: 'Bash',
      tool_input: { command: 'rm -r build' }
    })
    await named
    expect(forwarded).toHaveLength(4)
    const [asked, renamed] = forwarded.slice(-2).map(({ evidenceAgeMs: _age, ...rest }) => rest)
    expect(asked).toMatchObject({
      hookEventName: 'PermissionRequest',
      payload: { state: 'waiting', mainAgent: { state: 'done' }, subagents: [{ id: AGENT }] }
    })
    expect(renamed).toEqual({
      ...asked,
      hasExplicitPrompt: undefined,
      payload: {
        ...asked.payload,
        subagents: [{ ...asked.payload?.subagents?.[0], description: 'Review the parser' }]
      }
    })
  } finally {
    relay.stop()
  }
})
