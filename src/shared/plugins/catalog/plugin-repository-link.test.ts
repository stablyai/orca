import { describe, expect, it } from 'vitest'
import {
  pluginInstallTrustee,
  pluginListingRepositoryUrl,
  pluginReadmePageUrl,
  pluginRepositoryHostName,
  pluginRepositoryPageUrl,
  pluginSourceHistoryUrl
} from './plugin-repository-link'

const MIRROR_URL = 'https://github.com/stablyai/orca-community-mirror.git'
const COMMIT = '87d2b2227e4aeb3816864d8d96b03ae276342da2'

describe('pluginInstallTrustee', () => {
  it('names the publisher of a community plugin mirrored in Orca’s organization (#50922)', () => {
    expect(
      pluginInstallTrustee({
        url: MIRROR_URL,
        publisher: 'harsh97',
        catalogUrl: 'https://github.com/stablyai/orca-community-plugins.git'
      })
    ).toBe('harsh97')
  })

  it('names the repository owner for an Orca repository listed by any other catalog', () => {
    expect(
      pluginInstallTrustee({
        url: MIRROR_URL,
        publisher: 'harsh97',
        catalogUrl: 'https://github.com/mallory/orca-catalog.git'
      })
    ).toBe('stablyai')
  })

  it('names the repository owner elsewhere, whatever publisher a catalog claims', () => {
    expect(
      pluginInstallTrustee({
        url: 'git@github.com:mallory/plugin.git',
        publisher: 'harsh97',
        catalogUrl: 'https://github.com/stablyai/orca-community-plugins.git'
      })
    ).toBe('mallory')
  })
})

describe('pluginRepositoryPageUrl', () => {
  it('links repository names that start with a dot or a hyphen', () => {
    expect(pluginRepositoryPageUrl('https://github.com/acme/.github')).toBe(
      'https://github.com/acme/.github'
    )
    expect(pluginRepositoryPageUrl('https://github.com/acme/-demo.git')).toBe(
      'https://github.com/acme/-demo'
    )
  })

  it('refuses `.` and `..` path segments', () => {
    expect(pluginReadmePageUrl({ gitUrl: MIRROR_URL, commit: COMMIT, path: 'acme/./x' })).toBe(null)
    expect(pluginSourceHistoryUrl({ gitUrl: MIRROR_URL, commit: COMMIT, path: '../x' })).toBe(null)
  })
})

describe('pluginSourceHistoryUrl', () => {
  /** The update review's history link for a mirrored release that names this repository. */
  function mirroredUpdateHistory(repository: string): string | null {
    const source = { url: MIRROR_URL, path: 'plugins/demo' }
    return pluginSourceHistoryUrl({
      gitUrl: pluginListingRepositoryUrl({
        pluginKey: 'acme.demo',
        source,
        release: { repository }
      }),
      commit: COMMIT,
      path: source.path
    })
  }

  it("opens a mirrored update's history in its author repository, since the mirror has no branches", () => {
    expect(mirroredUpdateHistory('https://github.com/acme/demo')).toBe(
      `https://github.com/acme/demo/commits/${COMMIT}/plugins/demo`
    )
  })

  it('opens it on GitLab when the release names a GitLab repository', () => {
    const history = mirroredUpdateHistory('https://gitlab.com/acme/demo')
    expect(history).toBe(`https://gitlab.com/acme/demo/-/commits/${COMMIT}/plugins/demo`)
    expect(history && pluginRepositoryHostName(history)).toBe('GitLab')
  })

  it('keeps the fetch source when the release names another owner', () => {
    expect(mirroredUpdateHistory('https://github.com/mallory/demo')).toBe(
      `https://github.com/stablyai/orca-community-mirror/commits/${COMMIT}/plugins/demo`
    )
  })
})
