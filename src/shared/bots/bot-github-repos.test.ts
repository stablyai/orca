import { describe, expect, it } from 'vitest'
import { BotSchema } from './bot-record-schemas'
import {
  botTakesGitHubRepo,
  gitHubThreadRepo,
  mergedGitHubRepo,
  withGitHubRepos
} from './bot-github-repos'
import { gitHubReposOfferReply } from './bot-connector-offer'
import { applyBotUpdates } from '../rpc-contract/bots-params'
import { makeTestBot } from './bot.test-fixture'

const limited = makeTestBot({
  github: { repos: [{ fullName: 'acme/web', repoId: '777' }, { fullName: 'acme/Docs' }] }
})

describe('a bot limited to some GitHub repositories', () => {
  it('takes work only in a chosen repository, by id when both sides know it, else by name', () => {
    expect(botTakesGitHubRepo(limited, mergedGitHubRepo(['acme/web#5']))).toBe(true)
    expect(botTakesGitHubRepo(limited, mergedGitHubRepo(['github:42:777:5']))).toBe(true)
    expect(botTakesGitHubRepo(limited, mergedGitHubRepo(['ACME/docs']))).toBe(true)
    expect(botTakesGitHubRepo(limited, mergedGitHubRepo(['acme/api#5']))).toBe(false)
    // A repository now under the chosen one's old name is another repository.
    expect(botTakesGitHubRepo(limited, mergedGitHubRepo(['github:42:999', 'acme/web']))).toBe(false)
    // Work it can't place is refused, never let through.
    expect(botTakesGitHubRepo(limited, null)).toBe(false)
    expect(botTakesGitHubRepo(makeTestBot({ github: {} }), null)).toBe(true)
  })

  it('keeps its choice through a saved record and any write of its orgs; a malformed list is none', () => {
    const saved = BotSchema.parse(JSON.parse(JSON.stringify(limited)))
    expect(saved.github?.repos).toEqual(limited.github?.repos)
    const older = BotSchema.parse({ ...limited, github: {} })
    expect(older.github?.repos).toBeUndefined()
    const broken = BotSchema.parse({ ...limited, github: { repos: [{ fullName: 'not a repo' }] } })
    expect(broken.github?.repos).toEqual([])

    const orgsWritten = applyBotUpdates(limited, { github: { removedInstallationIds: ['1'] } })
    expect(orgsWritten.github).toEqual({
      removedInstallationIds: ['1'],
      repos: limited.github?.repos
    })
    expect(applyBotUpdates(limited, { githubRepos: null }).github?.repos).toBeUndefined()
    const reconnected = applyBotUpdates(applyBotUpdates(limited, { github: null }), { github: {} })
    expect(reconnected.github?.repos).toBeUndefined()
    expect(() =>
      applyBotUpdates(makeTestBot(), { githubRepos: [{ fullName: 'acme/web' }] })
    ).toThrow()
  })

  it("places a thread by the asker's issue, else by any conversation id shape the cloud may use, else refuses it", () => {
    const takes = (externalId: string, asker?: Parameters<typeof gitHubThreadRepo>[1]) =>
      botTakesGitHubRepo(limited, gitHubThreadRepo(externalId, asker))
    expect(takes('acme/web#5')).toBe(true)
    expect(takes('acme/web#5:12345')).toBe(true)
    expect(takes('github:42:777:5')).toBe(true)
    expect(takes('acme/api#5:12345')).toBe(false)
    expect(takes('opaque-thread-id')).toBe(false)
    expect(takes('opaque-thread-id', { place: { id: 'acme/web#5' } })).toBe(true)
    expect(takes('acme/web#5', { place: { id: 'acme/api#5' } })).toBe(false)
  })

  it("asks its owner to add an offer's repositories to its own, never to replace them", () => {
    expect(gitHubReposOfferReply(limited, ['acme/api']).message).toContain(
      'add these repositories to the ones you listen to'
    )
    expect(gitHubReposOfferReply(limited, ['ACME/web']).offered).toBe(false)
    // A bot that hears every repository can still ask to be limited.
    expect(gitHubReposOfferReply(makeTestBot({ github: {} }), ['acme/web']).message).toContain(
      'limit your GitHub to these repositories'
    )
  })

  it('takes a repository chosen again under a new name, keeping its saved id', () => {
    expect(
      withGitHubRepos(
        [{ fullName: 'acme/web', repoId: '777' }],
        [{ fullName: 'acme/site', repoId: '777' }, { fullName: 'acme/api' }]
      )
    ).toEqual([{ fullName: 'acme/site', repoId: '777' }, { fullName: 'acme/api' }])
  })

  it('folds every entry naming the re-chosen repository into one before counting the cap', () => {
    const others = Array.from({ length: 98 }, (_, i) => ({ fullName: `acme/repo-${i}` }))
    // A rename added by name while the cloud couldn't say its id, then resolved.
    const chosen = [{ fullName: 'acme/old', repoId: '1' }, { fullName: 'acme/new' }, ...others]
    const next = withGitHubRepos(chosen, [
      { fullName: 'acme/new', repoId: '1' },
      { fullName: 'acme/extra' }
    ])
    expect(next).toHaveLength(100)
    expect(next.filter((repo) => repo.fullName === 'acme/new')).toEqual([
      { fullName: 'acme/new', repoId: '1' }
    ])
  })

  it('keeps entries with different ids apart even when they share a name', () => {
    const chosen = [
      { fullName: 'acme/web', repoId: '1' },
      { fullName: 'acme/web', repoId: '2' }
    ]
    expect(withGitHubRepos(chosen, [{ fullName: 'acme/web' }])).toEqual(chosen)
  })
})
