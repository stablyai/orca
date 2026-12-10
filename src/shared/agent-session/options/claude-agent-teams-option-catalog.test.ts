import { expect, it } from 'vitest'
import { resolveAgentLaunchCommand } from '../../agent-launch/startup/tui-agent-launch-command'
import {
  getAgentSessionOptionCatalog,
  getAgentSessionOptionLaunchCatalog
} from './agent-session-option-catalog'
import { CLAUDE_SESSION_OPTION_CATALOG } from './catalog-providers/agent-session-option-catalog-claude-codex'

it('gives claude-agent-teams the Claude option catalogs', () => {
  expect(getAgentSessionOptionCatalog('claude-agent-teams')).toBe(CLAUDE_SESSION_OPTION_CATALOG)
  expect(getAgentSessionOptionLaunchCatalog('claude-agent-teams')).toBe(
    CLAUDE_SESSION_OPTION_CATALOG
  )
})

it('passes a model picked for claude-agent-teams to its launch args', () => {
  const resolved = resolveAgentLaunchCommand({
    agent: 'claude-agent-teams',
    cmdOverrides: {},
    platform: 'darwin',
    shell: 'posix',
    sessionOptions: { model: 'claude-opus-4-6', effort: 'high' }
  })
  expect(resolved).toMatchObject({
    ok: true,
    command: "orca claude-teams '--model' 'claude-opus-4-6' '--effort' 'high'"
  })
})
