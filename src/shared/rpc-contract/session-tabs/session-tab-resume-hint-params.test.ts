import { describe, expect, it } from 'vitest'
import { BotLinkActivateTab } from './session-tabs-schemas-params'

const OPEN = { worktree: 'wt', tabId: 'web-terminal-x', intent: 'user' }
const HINT = { agent: 'claude', providerSession: { key: 'session_id', id: 'saved-conversation' } }

function hintOf(resumeHint: unknown): unknown {
  return BotLinkActivateTab.parse({ ...OPEN, resumeHint }).resumeHint
}

describe('session.tabs.activate resume hint params', () => {
  it('keeps a well-formed hint', () => {
    expect(hintOf(HINT)).toEqual(HINT)
  })

  it('drops a malformed hint without failing the open', () => {
    const parsed = BotLinkActivateTab.parse({ ...OPEN, resumeHint: { agent: 'claude' } })
    expect(parsed.tabId).toBe('web-terminal-x')
    expect(parsed.resumeHint).toBeUndefined()
    expect(hintOf('claude')).toBeUndefined()
  })

  it('rejects an unknown agent, and agents that resume from a path', () => {
    expect(hintOf({ ...HINT, agent: 'not-an-agent' })).toBeUndefined()
    for (const agent of ['pi', 'prime-agent', 'omp', 'hermes']) {
      expect(hintOf({ ...HINT, agent })).toBeUndefined()
    }
  })

  it('rejects an id that is too long, starts with a dash or carries control characters', () => {
    for (const id of ['x'.repeat(513), '-c', 'a\nb', ' padded ', 'a/b', 'a b', '$(x)', '_lead']) {
      expect(hintOf({ ...HINT, providerSession: { key: 'session_id', id } })).toBeUndefined()
    }
    const longest = 'x'.repeat(512)
    expect(hintOf({ ...HINT, providerSession: { key: 'session_id', id: longest } })).toEqual({
      ...HINT,
      providerSession: { key: 'session_id', id: longest }
    })
  })

  it('keeps only the agent and session id', () => {
    expect(
      hintOf({
        ...HINT,
        launchConfig: { agentArgs: ['--x'] },
        providerSession: {
          ...HINT.providerSession,
          cwd: '/elsewhere',
          transcriptPath: '-t.jsonl',
          permissionMode: 'bypassPermissions',
          effort: 'high'
        }
      })
    ).toEqual(HINT)
  })
})
