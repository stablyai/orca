// Synthetic crowd for Hotel E2E: invented status rows on real panes, through the store's own
// setAgentStatus. The rows are synthetic; the tab, inventory and Hotel that read them are real.
import type { Page } from '@stablyai/playwright-test'

type StatusPayload = Parameters<
  ReturnType<NonNullable<Window['__store']>['getState']>['setAgentStatus']
>[1]

/**
 * Seed invented status rows onto synthetic panes of a real terminal tab through the store's own
 * setAgentStatus: 40 working sessions with two agent children and one command child each, plus a
 * session that needs you, an idle one, a background wait, a stale parent whose host cannot observe
 * its child, and one session shown in two panes.
 */
export async function seedSyntheticCrowd(page: Page, tabId: string): Promise<void> {
  await page.evaluate(
    ({ tabId }) => {
      const state = window.__store!.getState()
      const worktreeId = state.activeWorktreeId!
      const now = Date.now()
      const tasks = ['tidy the build', 'write the migration', 'review the PR', 'fix the flaky test']
      const child = (
        id: string,
        name: string,
        kind: 'agent' | 'command',
        childState: 'working' | 'done',
        membership: 'live' | 'settled' = 'live'
      ) => ({
        id,
        providerId: id,
        kind,
        name,
        agentType: kind === 'agent' ? 'general-purpose' : undefined,
        state: childState,
        membership,
        ...(membership === 'settled' ? { outcome: 'succeeded' as const, settledAt: now } : {}),
        firstObservedAt: now,
        observedAt: now,
        stoppable: false,
        invocation: { invocationId: `inv-${id}`, generation: 1 }
      })
      // Pane keys name leaves by UUID; each synthetic pane gets a fixed one.
      const leafOf = (n: number): string =>
        `00000000-0000-4000-8000-${n.toString(16).padStart(12, '0')}`
      const put = (
        leaf: number,
        name: string,
        task: string,
        payload: Partial<StatusPayload>,
        options: { session?: string; at?: number } = {}
      ): void => {
        const at = options.at ?? now
        const id = `synthetic-${leaf}`
        const full: StatusPayload = {
          prompt: '',
          agentType: 'claude',
          state: 'working',
          ...payload,
          orchestration: {
            taskId: `task-${id}`,
            dispatchId: `d-${id}`,
            displayName: name,
            taskTitle: task
          }
        }
        state.setAgentStatus(
          `${tabId}:${leafOf(leaf)}`,
          full,
          name,
          { updatedAt: at, evidenceObservedAt: at, stateStartedAt: at, allowOlderTimestamp: true },
          { worktreeId, tabId },
          options.session ? { orcaSessionId: options.session } : {}
        )
      }
      for (let i = 0; i < 40; i += 1) {
        const n = String(i).padStart(2, '0')
        put(i + 1, `Agent ${n}`, `Task ${n}: ${tasks[i % 4]}`, {
          children: [
            child(`c${n}-r`, `reviewer of Agent ${n}`, 'agent', 'working'),
            child(`c${n}-t`, `tester of Agent ${n}`, 'agent', 'working'),
            child(`c${n}-n`, 'npm test', 'command', 'working')
          ]
        })
      }
      put(101, 'Asker', 'Choose a migration', { state: 'waiting', toolName: 'AskUserQuestion' })
      put(102, 'Idler', 'Ship the release notes', { state: 'done' })
      put(103, 'Waiter', 'Wait for the deploy', {
        state: 'working',
        workingMode: 'monitoring',
        mainAgent: { state: 'done', stateStartedAt: now },
        children: [child('w-deploy', 'deploy watch', 'command', 'working')]
      })
      put(
        104,
        'Quiet',
        'Index the archive',
        {
          subagentObservation: 'unverifiable',
          children: [child('q-scout', 'scout of Quiet', 'agent', 'working')]
        },
        { at: now - 60 * 60 * 1000 }
      )
      put(105, 'Twin', 'One session, two panes', {}, { session: 'twin-session' })
      put(106, 'Twin', 'One session, two panes', {}, { session: 'twin-session' })
    },
    { tabId }
  )
}

/** Settle one synthetic child: its turn is over and it leaves the office. */
export async function settleSyntheticChild(
  page: Page,
  tabId: string,
  index: number,
  role: 'reviewer' | 'tester'
): Promise<void> {
  await page.evaluate(
    ({ tabId, index, role }) => {
      const state = window.__store!.getState()
      const n = String(index).padStart(2, '0')
      const paneKey = `${tabId}:00000000-0000-4000-8000-${(index + 1).toString(16).padStart(12, '0')}`
      const now = Date.now()
      const settledId = role === 'reviewer' ? `c${n}-r` : `c${n}-t`
      const keep = role === 'reviewer' ? `c${n}-t` : `c${n}-r`
      const view = (id: string, name: string, membership: 'live' | 'settled') => ({
        id,
        providerId: id,
        kind: 'agent' as const,
        name,
        agentType: 'general-purpose',
        state: membership === 'live' ? ('working' as const) : ('done' as const),
        membership,
        ...(membership === 'settled' ? { outcome: 'succeeded' as const, settledAt: now } : {}),
        firstObservedAt: now,
        observedAt: now,
        stoppable: false,
        invocation: { invocationId: `inv-${id}`, generation: 1 }
      })
      const payload: StatusPayload = {
        prompt: '',
        agentType: 'claude',
        state: 'working',
        children: [
          view(settledId, `${role} of Agent ${n}`, 'settled'),
          view(keep, `${role === 'reviewer' ? 'tester' : 'reviewer'} of Agent ${n}`, 'live')
        ],
        orchestration: {
          taskId: `task-synthetic-${index + 1}`,
          dispatchId: `d-synthetic-${index + 1}`,
          displayName: `Agent ${n}`,
          taskTitle: `Task ${n}`
        }
      }
      state.setAgentStatus(
        paneKey,
        payload,
        `Agent ${n}`,
        { updatedAt: now, evidenceObservedAt: now },
        { worktreeId: state.activeWorktreeId!, tabId }
      )
    },
    { tabId, index, role }
  )
}
