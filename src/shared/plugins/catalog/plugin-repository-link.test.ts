import { describe, expect, it } from 'vitest'
import {
  pluginInstallTrustee,
  pluginReadmePageUrl,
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
  it('refuses `.` and `..` path segments', () => {
    expect(pluginReadmePageUrl({ gitUrl: MIRROR_URL, commit: COMMIT, path: 'acme/./x' })).toBe(null)
    expect(pluginSourceHistoryUrl({ gitUrl: MIRROR_URL, commit: COMMIT, path: '../x' })).toBe(null)
  })
})
