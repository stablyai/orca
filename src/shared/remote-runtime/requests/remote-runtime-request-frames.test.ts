import { expect, it, vi } from 'vitest'
import { JsonTextStructureValidator } from '../../json-stream/json-text-structure-limit'
import { readSharedControlChannelFrame } from '../control/remote-runtime-shared-control-frame-dispatch'
import type { SharedControlPendingRequest } from '../control/remote-runtime-shared-control-types'
import { SharedControlRetiredRequestIds } from './remote-runtime-shared-control-retired-request-ids'
import {
  parseRemoteRuntimeJsonText,
  parseRemoteRuntimeRpcFrame
} from './remote-runtime-request-frames'

// A worktree.ps row of about 1.4 KB and 101 tokens: 14 bytes per token, as dense as the leaner real rows.
function workspaceRow(index: number): Record<string, unknown> {
  const id = `${String(index).padStart(8, '0')}-4a6b-4c1d-9e2f-0a1b2c3d4e5f`
  return {
    workspaceKind: 'git',
    worktreeId: `${id}::/Users/someone/projects/repo/workspace-${index}`,
    repoId: id,
    hostId: 'local',
    identity: { key: `wt2:local:${id}`, executionHostId: 'local', instanceId: id },
    terminalPlatform: 'darwin',
    repo: 'repo',
    path: `/Users/someone/projects/repo/workspace-${index}`,
    branch: `someone/feature-${index}`,
    isArchived: false,
    isMainWorktree: false,
    hasHostSidebarActivity: true,
    parentWorktreeId: null,
    childWorktreeIds: [],
    displayName: `Workspace ${index}`,
    workspaceStatus: 'in-progress',
    sortOrder: index,
    lastActivityAt: 1_796_900_000_000 + index,
    linkedIssue: null,
    linkedPR: { number: index, state: 'open', title: `Change ${index}`, url: 'https://x.test/pr' },
    linkedLinearIssue: null,
    linkedGitLabMR: null,
    linkedGitLabIssue: null,
    comment: '',
    isPinned: false,
    isActive: false,
    unread: false,
    liveTerminalCount: 1,
    hasAttachedPty: true,
    lastOutputAt: 1_796_900_000_000 + index,
    preview: 'x'.repeat(150),
    status: 'idle',
    agents: [
      {
        agent: 'claude',
        state: 'idle',
        terminalHandle: `term_${id}`,
        prompt: 'y'.repeat(50),
        lastMessage: 'z'.repeat(50),
        updatedAt: 1_796_900_000_000
      }
    ]
  }
}

function replyText(rows: number): string {
  const worktrees = Array.from({ length: rows }, (_, index) => workspaceRow(index))
  return JSON.stringify({ id: 'req-1', ok: true, result: { worktrees }, _meta: { runtimeId: 'r' } })
}

function tokenCount(text: string): number {
  const validator = new JsonTextStructureValidator({ structuralTokens: 1e9, nestingDepth: 64 })
  validator.consume(text)
  return validator.usage().structuralTokens
}

const reply = replyText(2_650)

it('reads a reply under the 4 MiB frame cap that passes 256K tokens, and requests keep 256K', () => {
  expect(Buffer.byteLength(reply)).toBeLessThan(4 * 1024 * 1024)
  expect(tokenCount(reply)).toBeGreaterThan(256 * 1024)

  const frame = parseRemoteRuntimeRpcFrame(reply)
  expect(frame.type).toBe('response')
  expect(() => parseRemoteRuntimeJsonText(reply)).toThrow()
})

it('keeps the shared control socket open and answers the waiting call with that reply', () => {
  const resolve = vi.fn()
  const fail = vi.fn()
  readSharedControlChannelFrame(reply, {
    pendingRequests: new Map<string, SharedControlPendingRequest<unknown>>([
      [
        'req-1',
        {
          method: 'worktree.ps',
          resolve,
          reject: vi.fn(),
          timeout: setTimeout(() => {}, 0),
          refreshTimeoutOnKeepalive: false,
          sent: true
        }
      ]
    ]),
    subscriptions: new Map(),
    retiredRequestIds: new SharedControlRetiredRequestIds(),
    deviceToken: 'token',
    send: () => true,
    binaryChannels: null,
    fail
  })
  expect(fail).not.toHaveBeenCalled()
  expect(resolve).toHaveBeenCalledWith(expect.objectContaining({ id: 'req-1', ok: true }))
})

it('still refuses a reply past the reply token limit', () => {
  const zeros = Array.from({ length: 600 * 1024 }, () => 0)
  const frame = parseRemoteRuntimeRpcFrame(
    JSON.stringify({ id: 'req-1', ok: true, result: zeros, _meta: { runtimeId: 'r' } })
  )
  expect(frame.type).toBe('error')
})
