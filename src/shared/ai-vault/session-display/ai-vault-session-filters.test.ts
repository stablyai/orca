import { describe, expect, it } from 'vitest'
import type { AiVaultSessionFilterState } from './ai-vault-session-filters'
import {
  filterAiVaultSessions,
  matchesAiVaultQueryOperators,
  parseVaultQuery
} from './ai-vault-session-filters'
import { aiVaultSessionAt } from './ai-vault-session-test-fixture'
import { deriveAiVaultWorkspaceScopeOwner } from './ai-vault-workspace-scope-filter'
import { composeWorktreeId } from '../../worktree/id'

const decomposedCafe = '/Users/me/Café'.normalize('NFD')
const decomposedKorean = '/Users/me/한글'.normalize('NFD')

describe('matchesAiVaultQueryOperators', () => {
  it('matches composed repo and path terms against macOS-decomposed paths', () => {
    const target = {
      cwd: decomposedCafe,
      filePath: `${decomposedKorean}/notes.md`,
      repoLabel: 'Café'.normalize('NFD')
    }
    const match = (query: string): boolean =>
      matchesAiVaultQueryOperators(target, parseVaultQuery(query))

    expect(match('repo:café')).toBe(true)
    expect(match('path:한글')).toBe(true)
    expect(match('path:cafe')).toBe(true)
    expect(match('path:other')).toBe(false)
  })
})

describe('filterAiVaultSessions', () => {
  const filters: Omit<AiVaultSessionFilterState, 'query'> = {
    agents: ['claude'],
    scope: 'all',
    sort: 'updated',
    activeWorktreePaths: [],
    hideEmptySessions: false
  }

  it('matches composed free-text queries against macOS-decomposed paths', () => {
    const session = aiVaultSessionAt(decomposedCafe)
    const match = (query: string): string[] =>
      filterAiVaultSessions([session], { ...filters, query }).map((entry) => entry.id)

    expect(match('café')).toEqual([session.id])
    expect(match('cafe')).toEqual([session.id])
    expect(match('other')).toEqual([])
  })

  it('separates owned and external sessions across shared-path folder project workspaces while keeping project scope combined', () => {
    const folderPath = '/path/to/P'
    const workspaceP = { id: composeWorktreeId('repo-folder', folderPath), path: folderPath }
    const workspaceB = {
      id: `${composeWorktreeId('repo-folder', folderPath)}::workspace:11111111-2222-4333-8444-555555555555`,
      path: folderPath
    }
    const ownedByP = {
      ...aiVaultSessionAt(folderPath),
      agent: 'codex' as const,
      sessionId: 's-p',
      id: 'local:codex:s-p',
      structuredSession: { sessionId: 'chat-p', workspaceId: workspaceP.id }
    }
    const ownedByB = {
      ...aiVaultSessionAt(folderPath),
      agent: 'codex' as const,
      sessionId: 's-b',
      id: 'local:codex:s-b',
      structuredSession: { sessionId: 'chat-b', workspaceId: workspaceB.id }
    }
    const externalCli = {
      ...aiVaultSessionAt(folderPath),
      agent: 'codex' as const,
      sessionId: 's-ext',
      id: 'local:codex:s-ext'
    }
    const sessions = [ownedByP, ownedByB, externalCli]
    const projectKey = 'repo:repo-folder'
    const projectById = new Map(
      sessions.map((session) => [
        session.id,
        { kind: 'repo' as const, key: projectKey, label: 'P', repoId: 'repo-folder' }
      ])
    )
    const ownerB = deriveAiVaultWorkspaceScopeOwner(workspaceB, [workspaceP, workspaceB])
    const ownerP = deriveAiVaultWorkspaceScopeOwner(workspaceP, [workspaceP, workspaceB])

    expect(ownerB).toEqual({ worktreeId: workspaceB.id, sharesPath: true })
    expect(ownerP).toEqual({ worktreeId: workspaceP.id, sharesPath: true })

    const base = { ...filters, agents: ['codex'] as const, query: '' }
    expect(
      filterAiVaultSessions(sessions, {
        ...base,
        scope: 'workspace',
        activeWorktreePaths: [folderPath],
        activeWorktreeOwner: ownerB
      }).map((entry) => entry.id)
    ).toEqual([ownedByB.id])
    expect(
      filterAiVaultSessions(sessions, {
        ...base,
        scope: 'workspace',
        activeWorktreePaths: [folderPath],
        activeWorktreeOwner: ownerP
      }).map((entry) => entry.id)
    ).toEqual([ownedByP.id])
    expect(
      filterAiVaultSessions(sessions, {
        ...base,
        scope: 'project',
        activeWorktreePaths: [folderPath],
        activeProjectKey: projectKey,
        sessionProjectById: projectById
      }).map((entry) => entry.id)
    ).toEqual([ownedByP.id, ownedByB.id, externalCli.id])
  })

  it('keeps unowned CLI sessions and honors priorWorktreeIds for unique-path workspaces while excluding sibling owners', () => {
    const activePath = '/work/repo-renamed'
    const priorId = composeWorktreeId('repo-git', '/work/repo-old')
    const activeWorktree = {
      id: composeWorktreeId('repo-git', activePath),
      path: activePath,
      priorWorktreeIds: [priorId]
    }
    const otherWorktree = {
      id: composeWorktreeId('repo-git', '/work/repo-other'),
      path: '/work/repo-other'
    }
    const ownedCurrent = {
      ...aiVaultSessionAt(activePath),
      agent: 'claude' as const,
      sessionId: 'c-cur',
      id: 'local:claude:c-cur',
      structuredSession: { sessionId: 'chat-cur', workspaceId: activeWorktree.id }
    }
    const ownedPrior = {
      ...aiVaultSessionAt('/work/repo-old'),
      agent: 'claude' as const,
      sessionId: 'c-old',
      id: 'local:claude:c-old',
      structuredSession: { sessionId: 'chat-old', workspaceId: priorId }
    }
    const foreignOwned = {
      ...aiVaultSessionAt(activePath),
      agent: 'claude' as const,
      sessionId: 'c-other',
      id: 'local:claude:c-other',
      structuredSession: { sessionId: 'chat-other', workspaceId: otherWorktree.id }
    }
    const externalCli = {
      ...aiVaultSessionAt(activePath),
      agent: 'claude' as const,
      sessionId: 'c-ext',
      id: 'local:claude:c-ext'
    }
    const owner = deriveAiVaultWorkspaceScopeOwner(activeWorktree, [activeWorktree, otherWorktree])
    expect(owner).toEqual({ worktreeId: activeWorktree.id, priorWorktreeIds: [priorId] })

    expect(
      filterAiVaultSessions([ownedCurrent, ownedPrior, foreignOwned, externalCli], {
        ...filters,
        query: '',
        scope: 'workspace',
        activeWorktreePaths: [activePath, '/work/repo-old'],
        activeWorktreeOwner: owner
      }).map((entry) => entry.id)
    ).toEqual([ownedCurrent.id, ownedPrior.id, externalCli.id])
  })
})
