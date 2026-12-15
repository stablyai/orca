import { describe, expect, it } from 'vitest'
import { parsePaneAttachRequest } from './pane-attach-reply'

const attach = {
  worktreeId: 'wt',
  tabId: 'tab',
  leafId: '11111111-1111-4111-8111-111111111111',
  cols: 80,
  rows: 24
}

describe('parsePaneAttachRequest', () => {
  it('admits only the attach fields: a request naming any start input is refused', () => {
    expect(parsePaneAttachRequest({ ...attach, initiallyHidden: true })).toEqual({
      ...attach,
      initiallyHidden: true
    })
    for (const start of [
      { command: 'rm -rf ~' },
      { env: { A: '1' } },
      { launchConfig: {} },
      { agentLaunch: {} },
      { resumeProviderSession: {} },
      { replacesPtyId: 'pty' },
      { sessionId: 'pty' }
    ]) {
      expect(parsePaneAttachRequest({ ...attach, ...start })).toBeNull()
    }
    expect(parsePaneAttachRequest({ ...attach, cols: '80' })).toBeNull()
  })
})
