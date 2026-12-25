import { expect, it } from 'vitest'
import { folderWorkspaceKey } from '../workspace/identity/workspace-scope'
import { resolveWindowClaimMembershipRoots } from './project-membership-roots'
import { assignWindowClaims } from './window-claim-batch-mutations'
import { releaseWindowClaims } from './window-claim-mutations'
import {
  MAIN_WINDOW_KEY,
  workspaceIdentityOf,
  type WindowClaim,
  type WindowClaims
} from './window-claims'
import { desiredOwners } from './window-owner-resolution'
import { lineageEdge, wt } from './window-ownership.test-fixture'
import { releaseOwnersByWorkspaceOf } from './window-release-owners'

const HOST = 'local'

/** The definition: really release each claim on its own and see who owns the workspace then. */
function releasedOneByOne(
  windows: readonly WindowClaims[],
  roots: ReturnType<typeof resolveWindowClaimMembershipRoots>
): Record<string, string> {
  const owners: Record<string, string> = {}
  for (const { windowKey, claims } of windows) {
    for (const claim of claims) {
      if (claim.kind === 'workspace' || claim.kind === 'bot') {
        const id = claim.kind === 'bot' ? claim.homeWorkspaceKey : claim.workspaceKey
        const identity = workspaceIdentityOf(HOST, id)
        const left = releaseWindowClaims(windows, windowKey, claim).windows
        const owner = desiredOwners(left, [{ id, hostId: HOST }], roots).get(identity)
        if (owner && owner !== MAIN_WINDOW_KEY) {
          owners[identity] = owner
        }
      }
    }
  }
  return owners
}

it('names the same release owners as releasing every claim one by one', () => {
  let seed = 7
  const random = (below: number): number => {
    seed = (Math.imul(seed, 1103515245) + 12345) & 0x7fffffff
    return (seed >> 12) % below
  }
  let nested = 0
  for (let layout = 0; layout < 400; layout += 1) {
    const rows = Array.from({ length: 8 }, (_, index) => {
      const repoId = `repo-${random(3)}`
      return index < 3
        ? wt(folderWorkspaceKey(`home-${index}`), 'folder', { hostId: HOST })
        : wt(`${repoId}::/w${index}`, repoId, { hostId: HOST })
    })
    const lineageById = Object.fromEntries(
      rows.flatMap((row, index) =>
        index > 0 && random(4) ? [[row.id, lineageEdge(row, rows[random(index)])]] : []
      )
    )
    let windows: readonly WindowClaims[] = []
    for (let step = 0; step < 8; step += 1) {
      const index = random(rows.length)
      const id = rows[index].id
      const claims: WindowClaim[] = [
        { kind: 'workspace', hostId: HOST, workspaceKey: id },
        index < 3
          ? { kind: 'bot', hostId: HOST, homeWorkspaceKey: id, botId: id }
          : { kind: 'project', hostId: HOST, repoId: rows[index].repoId }
      ]
      windows = assignWindowClaims(windows, `win-${random(4)}`, [claims[random(2)]]).windows
    }
    const roots = resolveWindowClaimMembershipRoots({ rows, lineageById }, windows)
    const expected = releasedOneByOne(windows, roots)
    nested += Object.keys(expected).length

    expect(Object.fromEntries(releaseOwnersByWorkspaceOf(windows, roots))).toEqual(expected)
  }
  expect(nested).toBeGreaterThan(200)
})
