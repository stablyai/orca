import { describe, expect, it } from 'vitest'
import { validatePluginFile } from './plugin-file-validation'

const VALID_COMMIT = 'a'.repeat(40)
const VALID_HASH = 'b'.repeat(64)

function validRelease(extra: Record<string, unknown> = {}) {
  return {
    version: '1.0.0',
    commit: VALID_COMMIT,
    contentHash: VALID_HASH,
    execution: 'data',
    minimumOrca: '1.0.0',
    ...extra
  }
}

function catalogWithReleases(releases: unknown[]) {
  return {
    catalogVersion: 2,
    name: 'Test Catalog',
    owner: 'acme',
    plugins: [
      {
        id: 'acme.demo',
        source: {
          kind: 'git',
          url: 'https://github.com/acme/demo.git',
          ref: 'main'
        },
        releases
      }
    ]
  }
}

const VALID_ICON = {
  path: 'assets/acme.demo/icon.png',
  alt: 'Demo icon',
  sha256: VALID_HASH,
  width: 128,
  height: 128
}

describe('validatePluginFile catalog release image validation', () => {
  it('reports invalid images on a valid release after an invalid release', () => {
    const errors = validatePluginFile(
      'orca-catalog.json',
      catalogWithReleases([
        validRelease({ commit: 'not-a-sha' }),
        validRelease({ images: { icon: 'not-an-image-object' } })
      ])
    )

    expect(errors).toContain('plugins[0].releases[1].images: is not a valid image set')
  })

  it('does not falsely flag images when an earlier invalid release has images', () => {
    const errors = validatePluginFile(
      'orca-catalog.json',
      catalogWithReleases([
        validRelease({ commit: 'not-a-sha', images: { icon: VALID_ICON } }),
        validRelease()
      ])
    )

    expect(errors.some((error) => error.includes('.images'))).toBe(false)
  })

  it('attributes catalog image file errors to the actual raw release index', () => {
    const errors = validatePluginFile(
      'orca-catalog.json',
      catalogWithReleases([
        validRelease({ commit: 'not-a-sha' }),
        validRelease({ images: { icon: VALID_ICON } })
      ]),
      () => null
    )

    expect(errors).toContain(
      'plugins[0].releases[1].images.icon: assets/acme.demo/icon.png is missing from the catalog repository'
    )
    expect(errors.some((error) => error.startsWith('plugins[0].releases[0].images'))).toBe(false)
  })
})
