// L270: a layout-owner serve host must persist the paired client’s requested tabPlacement using server group/tab ids.
import { randomUUID } from 'node:crypto'
import { AGENT_SESSION_CREATE_TAB_PLACEMENT_RUNTIME_CAPABILITY } from '../../src/shared/agent-session/lifecycle/operations/agent-session-create-capabilities'
import { structuredAgentSessionCreateParams } from '../../src/shared/agent-session/lifecycle/operations/structured-agent-session-create'
import { structuredAgentSessionTabId } from '../../src/shared/agent-session/view/structured-agent-session-projection'
import { HOST_TERMINAL_SURFACE_SEPARATOR } from '../../src/shared/workspace-layout/terminal-surface-id'
import { expect, test } from './helpers/orca-app'
import { launchHeadlessPairedRuntimeHost } from './helpers/headless-paired-runtime-host'
import { readServerLayout } from './helpers/paired-desktop-server-layout'
import { ELECTRON_REMOTE_RUNTIME_CLIENT_CAPABILITIES } from '../../src/shared/remote-runtime/protocol/electron-remote-runtime-client-capabilities'
import { pairedRuntimeConnectionFromOffer } from '../../src/shared/remote-runtime/pairing/paired-runtime-connection'
import { decodePairingOffer } from '../../src/shared/remote-runtime/pairing/pairing'
import { sendRemoteRuntimeRequestOnSocket } from '../../src/shared/remote-runtime/requests/remote-runtime-request-socket'
import { LAYOUT_OWNER_SWITCH_ON } from './helpers/layout-owner-build'

test.describe('a chat a paired client creates lands where it asked', () => {
  test.skip(!LAYOUT_OWNER_SWITCH_ON, 'Needs the layout-owner path (ORCA_LAYOUT_OWNER=main)')

  test('between two terminals, after the one the client named', async ({ testRepoPath }) => {
    test.setTimeout(180_000)
    const host = await launchHeadlessPairedRuntimeHost()
    try {
      const status = await host.client.call<{ capabilities?: string[] }>('status.get')
      expect(status.result.capabilities ?? []).toContain(
        AGENT_SESSION_CREATE_TAB_PLACEMENT_RUNTIME_CAPABILITY
      )
      const added = await host.client.call<{ repo: { id: string } }>('repo.add', {
        path: testRepoPath,
        kind: 'folder'
      })
      let worktreeId = ''
      await expect
        .poll(async () => {
          const listed = await host.client.call<{ worktrees: { id: string }[] }>('worktree.list', {
            repo: `id:${added.result.repo.id}`
          })
          return (worktreeId = listed.result.worktrees[0]?.id ?? '')
        })
        .not.toBe('')
      const worktree = `id:${worktreeId}`
      const terminal = async (): Promise<string> => {
        const created = await host.client.call<{ tab: { id: string } }>(
          'session.tabs.createTerminal',
          { worktree, activate: false, select: false, navigation: 'caller' }
        )
        return created.result.tab.id.split(HOST_TERMINAL_SURFACE_SEPARATOR)[0]!
      }
      const first = await terminal()
      const second = await terminal()
      let groupId = ''
      await expect
        .poll(async () => {
          const group = (await readServerLayout(host, worktreeId))?.groups.find(
            (entry) => entry.tabIds.includes(first) && entry.tabIds.includes(second)
          )
          groupId = group?.id ?? ''
          return group?.tabIds.filter((id) => id === first || id === second)
        })
        .toEqual([first, second])

      const sessionId = createStructuredAgentSessionId('claude', randomUUID)
      // As a paired desktop sends it: its capabilities make the create at rest, so no agent CLI
      // has to be installed on the host (CI has none) for the chat's tab to be placed.
      const created = await sendRemoteRuntimeRequestOnSocket<{ ok: boolean }>(
        pairedRuntimeConnectionFromOffer(decodePairingOffer(host.offer.pairingUrl)),
        'agentSession.create',
        structuredAgentSessionCreateParams({
          sessionId,
          worktree,
          agent: 'claude',
          tabPlacement: { groupId, afterTabId: first },
          randomUuid: randomUUID
        }),
        30_000,
        undefined,
        undefined,
        undefined,
        ELECTRON_REMOTE_RUNTIME_CLIENT_CAPABILITIES,
        undefined,
        undefined
      )
      expect(created.ok && created.result).toMatchObject({ ok: true })

      const chatTabId = structuredAgentSessionTabId(sessionId)
      await expect
        .poll(
          async () =>
            (await readServerLayout(host, worktreeId))?.groups
              .find((entry) => entry.id === groupId)
              ?.tabIds.filter((id) => id === first || id === second || id === chatTabId),
          { timeout: 30_000, message: 'The chat never landed after the terminal the client named' }
        )
        .toEqual([first, chatTabId, second])
    } finally {
      await host.dispose()
    }
  })
})

// Restored: removed from src on main; same shape as cbd75eb0084.
function createStructuredAgentSessionId(agent: string, randomUuid: () => string): string {
  return `${agent}_${randomUuid().replaceAll('-', '_')}`
}
