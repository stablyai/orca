import { describe, expect, it } from 'vitest'
import { FLOATING_TERMINAL_WORKTREE_ID } from '../workspace/identity/floating-workspace-id'
import { assignWindowClaims } from './window-claim-batch-mutations'
import { indexWindowClaims } from './window-claim-conflicts'
import { workspaceIdentityOf, type WindowClaim, type WindowClaims } from './window-claims'
import { planWindowMoveAction } from './window-move-planner'

const ws = (name: string, hostId: 'local' | 'ssh:box' = 'local'): WindowClaim => ({
  kind: 'workspace',
  hostId,
  workspaceKey: `folder:${name}`
})
const bot = (name: string): WindowClaim => ({
  kind: 'bot',
  hostId: 'local',
  homeWorkspaceKey: `folder:${name}`,
  botId: name
})
const project: WindowClaim = { kind: 'project', hostId: 'local', repoId: 'repo' }
const tab: WindowClaim = {
  kind: 'group',
  hostId: 'local',
  workspaceKey: 'folder:tab',
  groupId: 'g'
}
const floating: WindowClaim = {
  kind: 'workspace',
  hostId: 'local',
  workspaceKey: FLOATING_TERMINAL_WORKTREE_ID
}

const WINDOWS: readonly WindowClaims[] = [
  { windowKey: 'mixed', claims: [ws('a'), bot('home'), floating, ws('b')] },
  { windowKey: 'sole', claims: [ws('c'), floating] },
  { windowKey: 'project', claims: [project] },
  { windowKey: 'tab', claims: [tab] }
]

describe('batches over mixed window claims', () => {
  it('answers each item the same with a shared index as when it is planned alone', () => {
    const owner = (name: string) => workspaceIdentityOf('local', `folder:${name}`)
    const plan = (item: WindowClaim, shared: boolean) =>
      ['main', null, 'mixed', 'sole', 'project', 'tab'].map((target) => {
        const answer = planWindowMoveAction(
          {
            item,
            windows: WINDOWS,
            ...(shared ? { claimIndex: indexWindowClaims(WINDOWS) } : {}),
            ownerByWorkspace: {
              [owner('a')]: 'mixed',
              [owner('b')]: 'mixed',
              [owner('home')]: 'mixed',
              [owner('c')]: 'sole',
              [owner('nested')]: 'mixed'
            }
          },
          target
        )
        return answer.action === 'refuse' ? answer.reason : answer.action
      })
    const all = (reason: string) => Array.from({ length: 6 }, () => reason)
    const no = 'incompatible_target'
    const expected: readonly (readonly [WindowClaim, readonly string[]])[] = [
      [ws('a'), ['release', 'new-window', 'same_window', 'claim', no, no]],
      [ws('c'), ['release', 'already_sole_claim', 'claim', 'same_window', no, no]],
      [ws('nested'), [no, 'new-window', 'same_window', 'claim', no, no]],
      [ws('a', 'ssh:box'), ['same_window', 'new-window', 'claim', 'claim', no, no]],
      [bot('home'), ['release', 'new-window', 'same_window', 'claim', no, no]],
      [project, ['release', 'already_sole_claim', no, no, 'same_window', no]],
      [ws('home'), all('unsupported_item')],
      [floating, all('unsupported_item')],
      [tab, all('unsupported_item')]
    ]
    for (const [item, answers] of expected) {
      expect(plan(item, true)).toEqual(answers)
      expect(plan(item, false)).toEqual(answers)
    }
  })

  it('moves a batch out of every window that held part of it', () => {
    expect(assignWindowClaims(WINDOWS, 'sole', [ws('b'), ws('new'), bot('home')])).toEqual({
      windows: [
        { windowKey: 'mixed', claims: [ws('a'), floating] },
        { windowKey: 'sole', claims: [ws('c'), floating, ws('b'), ws('new'), bot('home')] },
        WINDOWS[2],
        WINDOWS[3]
      ],
      windowsToClose: [],
      affectedWindowKeys: ['mixed', 'sole']
    })
    // A bot takes its home along; what follows by nesting only loses its own claim.
    expect(assignWindowClaims(WINDOWS, 'new', [bot('c')], [ws('a')])).toEqual({
      windows: [
        { windowKey: 'mixed', claims: [bot('home'), floating, ws('b')] },
        WINDOWS[2],
        WINDOWS[3],
        { windowKey: 'new', claims: [bot('c')] }
      ],
      windowsToClose: ['sole'],
      affectedWindowKeys: ['mixed', 'sole', 'new']
    })
    for (const refused of [
      [ws('new'), ws('home')],
      [ws('new'), project],
      [bot('x'), ws('x')]
    ]) {
      expect(assignWindowClaims(WINDOWS, 'mixed', refused).windows).toBe(WINDOWS)
    }
  })
})
