import { expect, it } from 'vitest'
import { parseOwnershipAgentLaunchRequest } from './window-ownership-agent-launch'

it('preserves foreground actions and their host without requiring a repository for folder chats', () => {
  for (const action of [
    { action: 'fix-checks', repoId: 'repo', basePrompt: 'Fix lint' },
    { action: 'resume', agent: 'codex', sessionId: 'provider-session' },
    { action: 'view-run', sessionId: 'run-chat', environmentId: 'paired' }
  ]) {
    const request = {
      requestId: 'click',
      workspace: {
        hostId: 'runtime:paired',
        workspaceKey: action.repoId ? 'repo::/src' : 'folder:docs'
      },
      payload: { kind: 'foreground', ...action }
    }
    expect(parseOwnershipAgentLaunchRequest(request)).toEqual(request)
    expect(
      parseOwnershipAgentLaunchRequest({
        ...request,
        payload: { ...request.payload, sessionId: '', basePrompt: '' }
      })
    ).toBeNull()
  }
})
