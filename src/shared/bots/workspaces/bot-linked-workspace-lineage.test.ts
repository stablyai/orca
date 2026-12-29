import { expect, it } from 'vitest'
import { getBotWorkerWorktrees } from './bot-homes'
import type { FolderWorkspace } from '../../folder-workspaces/folder-workspace-types'
import { getFolderWorkspaceHostIdentity } from '../../folder-workspaces/folder-workspace-worktree'
import { getWorktreeHostIdentity } from '../../worktree/host-qualified-identity'
import type { Worktree, WorkspaceBotOwner } from '../../worktree/types'

const INST = 'inst-alpha'
const NOVA_ID = 'agent-nova'
const ORION_ID = 'agent-orion'

function makeFolder(id: string, botOwner?: WorkspaceBotOwner): FolderWorkspace {
  return {
    id,
    projectGroupId: 'pg-1',
    name: id,
    folderPath: `/folders/${id}`,
    connectionId: null,
    executionHostId: 'local',
    linkedTask: null,
    comment: '',
    isArchived: false,
    isUnread: false,
    isPinned: false,
    sortOrder: 0,
    lastActivityAt: 100,
    createdAt: 100,
    updatedAt: 100,
    ...(botOwner ? { botOwner } : {})
  }
}

function makeWorktree(id: string, extra: Partial<Worktree> = {}): Worktree {
  return {
    id,
    repoId: 'repo-1',
    hostId: 'local',
    path: id.split('::')[1] ?? `/work/${id}`,
    head: 'abc',
    branch: 'refs/heads/feat',
    isBare: false,
    isMainWorktree: false,
    displayName: id,
    comment: '',
    linkedIssue: null,
    linkedPR: null,
    linkedLinearIssue: null,
    isArchived: false,
    isUnread: false,
    isPinned: false,
    sortOrder: 0,
    lastActivityAt: 100,
    ...extra
  }
}

function collectListedIdentities(tree: ReturnType<typeof getBotWorkerWorktrees>): string[] {
  const seen: string[] = []
  const onPath = new Set<string>()
  const visit = (row: Worktree): void => {
    const identity = getWorktreeHostIdentity(row)
    if (onPath.has(identity)) {
      return
    }
    seen.push(identity)
    onPath.add(identity)
    for (const child of tree.lineageChildrenByParentIdentity.get(identity) ?? []) {
      visit(child)
    }
    onPath.delete(identity)
  }
  for (const root of tree.childWorktrees) {
    visit(root)
  }
  return seen
}

it('lists a released project root only when explicitly linked to the chat', () => {
  const home = makeFolder('home')
  const formerOwner: WorkspaceBotOwner = {
    installationId: INST,
    botId: ORION_ID,
    how: 'created',
    placement: 'top-level',
    released: true
  }
  const project = makeWorktree('project', { botOwner: formerOwner })
  const formerChild = makeWorktree('former-child', { botOwner: formerOwner })
  const branch = makeWorktree('branch')
  const released = makeWorktree('released-lane', { botOwner: formerOwner })
  const topLevel = makeWorktree('project-only', {
    botOwner: { installationId: INST, botId: 'other-bot', how: 'created', placement: 'top-level' }
  })
  const foreign = makeWorktree('foreign', {
    botOwner: { installationId: INST, botId: ORION_ID, how: 'created' }
  })
  const children = new Map([
    [getFolderWorkspaceHostIdentity(home), [formerChild]],
    [getWorktreeHostIdentity(project), [branch, foreign]],
    [getWorktreeHostIdentity(branch), [released, topLevel]],
    [getWorktreeHostIdentity(foreign), [makeWorktree('foreign-lane', { botOwner: formerOwner })]]
  ])
  const tree = getBotWorkerWorktrees(home, children, {
    rows: [project, formerChild],
    owner: { installationId: INST, botId: NOVA_ID, hostId: 'local' },
    linkedRoots: [project]
  })
  expect(tree.childWorktrees.map((row) => row.id)).toEqual(['project'])
  expect(collectListedIdentities(tree)).toEqual([
    'local|project',
    'local|branch',
    'local|released-lane'
  ])
})
