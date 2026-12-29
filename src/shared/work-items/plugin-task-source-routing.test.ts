import { describe, expect, it } from 'vitest'
import { normalizeTaskProviderSettings, resolveVisibleTaskSource } from './task-providers'
import {
  BUILTIN_TASK_SOURCE_HANDLERS,
  createPluginTaskSourceHandler,
  createTaskSourceHandlerRegistry,
  extractTaskSourceRemoteInfo,
  matchPluginTaskSourcesForRepos,
  type TaskSourceRepoCandidate
} from './task-source-handlers'
import {
  normalizeWorkspaceAttachment,
  normalizeWorkspaceAttachments
} from '../workspace-attachments/workspace-attachment-normalization'
import { workspaceAttachmentReferenceLabel } from '../workspace-attachments/workspace-attachments'

function repoWithRemote(
  id: string,
  remoteUrl: string,
  canonicalKey: string
): TaskSourceRepoCandidate {
  return {
    id,
    gitRemoteIdentity: { remoteName: 'origin', remoteUrl, canonicalKey }
  }
}

describe('plugin task source settings and repository routing', () => {
  it('preserves a plugin defaultTaskSource without mutating built-in visibleTaskProviders', () => {
    const normalized = normalizeTaskProviderSettings({
      visibleTaskProviders: ['github', 'jira'],
      defaultTaskSource: 'plugin:acme.gongfeng/mrs'
    })

    expect(normalized).toEqual({
      visibleTaskProviders: ['github', 'jira'],
      defaultTaskSource: 'plugin:acme.gongfeng/mrs'
    })

    expect(
      resolveVisibleTaskSource('plugin:acme.gongfeng/mrs', [
        'github',
        'jira',
        'plugin:acme.gongfeng/mrs'
      ])
    ).toBe('plugin:acme.gongfeng/mrs')
    expect(resolveVisibleTaskSource('plugin:acme.gongfeng/mrs', ['github', 'jira'])).toBe('github')
  })

  it('matches plugin task sources by repo remote host and appends fallback sources without duplicates', () => {
    const sources = [
      {
        sourceKey: 'plugin:acme.generic/all' as const,
        title: 'Generic Tasks',
        fallback: true as const
      },
      {
        sourceKey: 'plugin:acme.gongfeng/code' as const,
        title: 'Gongfeng',
        repoHosts: ['git.woa.com'],
        fallback: true as const
      },
      {
        sourceKey: 'plugin:acme.internal/code' as const,
        title: 'Internal Ported',
        repoHosts: ['git.corp.local:8443']
      }
    ]

    const result = matchPluginTaskSourcesForRepos(
      [
        repoWithRemote('r1', 'https://git.woa.com/team/app.git', 'git.woa.com/team/app'),
        repoWithRemote('r2', 'git@git.woa.com:team/sdk.git', 'git.woa.com/team/sdk'),
        repoWithRemote(
          'r3',
          'https://git.corp.local:8443/ops/infra.git',
          'git.corp.local/ops/infra'
        )
      ],
      sources
    )

    expect(result.matched.map((s) => s.sourceKey)).toEqual([
      'plugin:acme.gongfeng/code',
      'plugin:acme.internal/code'
    ])
    expect(result.fallbacks.map((s) => s.sourceKey)).toEqual([
      'plugin:acme.gongfeng/code',
      'plugin:acme.internal/code',
      'plugin:acme.generic/all'
    ])
  })
  it('strips embedded credentials from remote URLs and matches explicit default ports', () => {
    const credRepo = repoWithRemote(
      'cred',
      'https://alice:secret-token@git.corp.local:443/team/app.git?private_token=abc#frag',
      'git.corp.local/team/app'
    )
    const info = extractTaskSourceRemoteInfo(credRepo)
    expect(info.remoteUrl).toBe('https://git.corp.local/team/app.git')

    const emptyUserRepo = repoWithRemote(
      'empty-user',
      'https://:secret-only@git.corp.local/team/app.git',
      'git.corp.local/team/app'
    )
    expect(extractTaskSourceRemoteInfo(emptyUserRepo).remoteUrl).toBe(
      'https://git.corp.local/team/app.git'
    )

    const scpEmptyUserRepo = repoWithRemote(
      'scp-empty-user',
      ':secret@git.woa.com:team/app.git?token=1',
      'git.woa.com/team/app'
    )
    expect(extractTaskSourceRemoteInfo(scpEmptyUserRepo).remoteUrl).toBe('git.woa.com:team/app.git')

    const httpsPortHandler = createPluginTaskSourceHandler({
      sourceKey: 'plugin:acme.corp/code',
      title: 'Corp',
      repoHosts: ['git.corp.local:443']
    })
    expect(httpsPortHandler.matchRepo(credRepo, info)).toBe('match')

    const httpRepo = repoWithRemote(
      'http-only',
      'http://git.corp.local:80/team/app.git',
      'git.corp.local/team/app'
    )
    expect(httpsPortHandler.matchRepo(httpRepo, extractTaskSourceRemoteInfo(httpRepo))).toBe('none')
  })
})

describe('task source handlers (built-in + plugin remote ownership)', () => {
  const githubRepo = repoWithRemote('gh', 'https://github.com/acme/web.git', 'github.com/acme/web')
  const gitlabRepo = repoWithRemote(
    'gl',
    'https://gitlab.company.com/group/api.git',
    'gitlab.company.com/group/api'
  )
  const gongfengRepo = repoWithRemote(
    'gf',
    'git@git.woa.com:tencent/service.git',
    'git.woa.com/tencent/service'
  )
  const unknownCorpRepo = repoWithRemote(
    'corp',
    'https://code.internal.corp/core/lib.git',
    'code.internal.corp/core/lib'
  )

  const gongfengPlugin = {
    sourceKey: 'plugin:tencent.gongfeng/code' as const,
    title: 'Gongfeng',
    repoHosts: ['git.woa.com']
  }

  it('lets each source handler classify git remotes independently', () => {
    const gongfengHandler = createPluginTaskSourceHandler(gongfengPlugin)

    expect(
      BUILTIN_TASK_SOURCE_HANDLERS.github.matchRepo(
        githubRepo,
        extractTaskSourceRemoteInfo(githubRepo)
      )
    ).toBe('match')
    expect(
      BUILTIN_TASK_SOURCE_HANDLERS.github.matchRepo(
        gongfengRepo,
        extractTaskSourceRemoteInfo(gongfengRepo)
      )
    ).toBe('none')

    expect(
      BUILTIN_TASK_SOURCE_HANDLERS.gitlab.matchRepo(
        gitlabRepo,
        extractTaskSourceRemoteInfo(gitlabRepo)
      )
    ).toBe('match')
    expect(
      BUILTIN_TASK_SOURCE_HANDLERS.gitlab.matchRepo(
        unknownCorpRepo,
        extractTaskSourceRemoteInfo(unknownCorpRepo)
      )
    ).toBe('fallback')
    expect(
      BUILTIN_TASK_SOURCE_HANDLERS.gitlab.matchRepo(
        githubRepo,
        extractTaskSourceRemoteInfo(githubRepo)
      )
    ).toBe('none')

    expect(
      BUILTIN_TASK_SOURCE_HANDLERS.linear.matchRepo(
        githubRepo,
        extractTaskSourceRemoteInfo(githubRepo)
      )
    ).toBe('none')
    expect(
      BUILTIN_TASK_SOURCE_HANDLERS.jira.matchRepo(
        githubRepo,
        extractTaskSourceRemoteInfo(githubRepo)
      )
    ).toBe('none')

    expect(gongfengHandler.matchRepo(gongfengRepo, extractTaskSourceRemoteInfo(gongfengRepo))).toBe(
      'match'
    )
    expect(gongfengHandler.matchRepo(githubRepo, extractTaskSourceRemoteInfo(githubRepo))).toBe(
      'none'
    )
  })

  it('filters mixed repo selections so each handler consumes its own repos while keeping unclaimed self-hosted repos usable', () => {
    const registry = createTaskSourceHandlerRegistry({
      visibleTaskProviders: ['github', 'gitlab', 'linear', 'jira'],
      pluginTaskSources: [gongfengPlugin]
    })
    const allRepos = [githubRepo, gitlabRepo, gongfengRepo, unknownCorpRepo]

    const ghSelection = registry.selectReposForSource('github', allRepos)
    expect(ghSelection.consumedRepos.map((r) => r.id)).toEqual(['gh', 'corp'])
    expect(ghSelection.excludedByOtherOwners.map((r) => r.id)).toEqual(['gl', 'gf'])

    const glSelection = registry.selectReposForSource('gitlab', allRepos)
    expect(glSelection.consumedRepos.map((r) => r.id)).toEqual(['gl', 'corp'])
    expect(glSelection.excludedByOtherOwners.map((r) => r.id)).toEqual(['gh', 'gf'])

    const gfSelection = registry.selectReposForSource(gongfengPlugin.sourceKey, allRepos)
    expect(gfSelection.consumedRepos.map((r) => r.id)).toEqual(['gf'])
    expect(gfSelection.excludedByOtherOwners.map((r) => r.id)).toEqual(['gh', 'gl'])

    const jiraSelection = registry.selectReposForSource('jira', allRepos)
    expect(jiraSelection.consumedRepos.map((r) => r.id)).toEqual(['gh', 'gl', 'gf', 'corp'])

    // In auto mode, a plugin declaring an overlapping host takes exclusive ownership over the built-in handler.
    const ghOverridePlugin = {
      sourceKey: 'plugin:acme.gh-custom/gh' as const,
      title: 'Custom GH',
      repoHosts: ['github.com']
    }
    const overlapRegistry = createTaskSourceHandlerRegistry({
      visibleTaskProviders: ['github', 'gitlab'],
      pluginTaskSources: [ghOverridePlugin]
    })
    const autoPlugin = overlapRegistry.selectReposForSource(
      ghOverridePlugin.sourceKey,
      [githubRepo],
      {
        mode: 'auto'
      }
    )
    const autoGithub = overlapRegistry.selectReposForSource('github', [githubRepo], {
      mode: 'auto'
    })
    const manualGithub = overlapRegistry.selectReposForSource('github', [githubRepo], {
      mode: 'manual'
    })
    expect(autoPlugin.consumedRepos.map((r) => r.id)).toEqual(['gh'])
    expect(autoGithub.consumedRepos).toEqual([])
    expect(autoGithub.excludedByOtherOwners.map((r) => r.id)).toEqual(['gh'])
    expect(manualGithub.consumedRepos.map((r) => r.id)).toEqual(['gh'])

    // In auto mode, an unmatched repo is dispatched to at most one fallback owner.
    const fallbackPlugin = {
      sourceKey: 'plugin:acme.fallback/all' as const,
      title: 'Fallback Tracker',
      fallback: true as const
    }
    const fallbackRegistry = createTaskSourceHandlerRegistry({
      visibleTaskProviders: ['github', 'gitlab'],
      pluginTaskSources: [fallbackPlugin]
    })
    expect(
      fallbackRegistry.selectReposForSource('github', [unknownCorpRepo], { mode: 'auto' })
        .consumedRepos
    ).toEqual([])
    expect(
      fallbackRegistry
        .selectReposForSource('gitlab', [unknownCorpRepo], { mode: 'auto' })
        .consumedRepos.map((r) => r.id)
    ).toEqual(['corp'])
    expect(
      fallbackRegistry.selectReposForSource(fallbackPlugin.sourceKey, [unknownCorpRepo], {
        mode: 'auto'
      }).consumedRepos
    ).toEqual([])
  })

  it('resolves preferred source for a preselected repo via handler ownership without hijacking account-scoped defaults', () => {
    const registry = createTaskSourceHandlerRegistry({
      visibleTaskProviders: ['github', 'gitlab', 'linear', 'jira'],
      pluginTaskSources: [gongfengPlugin]
    })

    // Default GitHub + preselected Gongfeng repo -> switches to Gongfeng handler.
    expect(
      registry.resolvePreferredSource({
        defaultSource: 'github',
        preselectedRepoId: 'gf',
        selectedRepos: [gongfengRepo]
      })
    ).toBe('plugin:tencent.gongfeng/code')

    // Default GitHub + preselected GitLab repo -> switches to GitLab handler.
    expect(
      registry.resolvePreferredSource({
        defaultSource: 'github',
        preselectedRepoId: 'gl',
        selectedRepos: [gitlabRepo]
      })
    ).toBe('gitlab')

    // Default Gongfeng + preselected GitHub repo -> switches back to GitHub handler.
    expect(
      registry.resolvePreferredSource({
        defaultSource: 'plugin:tencent.gongfeng/code',
        preselectedRepoId: 'gh',
        selectedRepos: [githubRepo]
      })
    ).toBe('github')

    // Account-scoped defaults (Linear / Jira) stay sticky even when entering via a repo.
    expect(
      registry.resolvePreferredSource({
        defaultSource: 'linear',
        preselectedRepoId: 'gf',
        selectedRepos: [gongfengRepo]
      })
    ).toBe('linear')
    expect(
      registry.resolvePreferredSource({
        defaultSource: 'jira',
        preselectedRepoId: 'gh',
        selectedRepos: [githubRepo]
      })
    ).toBe('jira')

    // Explicit requested source always wins.
    expect(
      registry.resolvePreferredSource({
        requestedSource: 'github',
        defaultSource: 'plugin:tencent.gongfeng/code',
        preselectedRepoId: 'gf',
        selectedRepos: [gongfengRepo]
      })
    ).toBe('github')
  })
})

describe('plugin workspace attachment normalization', () => {
  it('round-trips plugin MR/issue attachments and keeps distinct plugin sources separate', () => {
    const mr = normalizeWorkspaceAttachment({
      provider: 'plugin',
      type: 'mr',
      number: 42,
      title: 'Support custom Git host',
      url: 'https://git.woa.com/team/app/merge_requests/42',
      pluginKey: 'acme.gongfeng',
      sourceId: 'mrs',
      providerLabel: 'Gongfeng'
    })
    expect(mr).toEqual({
      provider: 'plugin',
      type: 'mr',
      number: 42,
      title: 'Support custom Git host',
      url: 'https://git.woa.com/team/app/merge_requests/42',
      pluginKey: 'acme.gongfeng',
      sourceId: 'mrs',
      providerLabel: 'Gongfeng'
    })
    expect(workspaceAttachmentReferenceLabel(mr!)).toBe('MR !42')

    const keyedIssue = normalizeWorkspaceAttachment({
      provider: 'plugin',
      type: 'issue',
      number: 0,
      identifier: 'TAPD-1024',
      title: 'Custom tracker issue',
      pluginKey: 'acme.tapd',
      sourceId: 'issues',
      providerLabel: 'TAPD'
    })
    expect(keyedIssue?.identifier).toBe('TAPD-1024')
    expect(workspaceAttachmentReferenceLabel(keyedIssue!)).toBe('TAPD-1024')

    // Same MR number from two different plugins must not collapse into one entry.
    const deduped = normalizeWorkspaceAttachments([
      mr,
      {
        ...mr,
        pluginKey: 'other.forge',
        url: 'https://forge.example.com/team/app/merge_requests/42'
      }
    ])
    expect(deduped).toHaveLength(2)
  })
})
