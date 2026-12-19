import { afterEach, describe, expect, it } from 'vitest'
import { quickOpenListingPathFilter } from './quick-open-listing-path-filter'

const typed = '한글폴더/노트.md'.normalize('NFC')
const onDisk = typed.normalize('NFD')
const hostPlatform = process.platform

function acceptsOnDiskSpellingOn(platform: NodeJS.Platform): boolean {
  Object.defineProperty(process, 'platform', { value: platform })
  return quickOpenListingPathFilter([], [typed])(onDisk)
}

describe('quickOpenListingPathFilter recent candidates', () => {
  afterEach(() => {
    Object.defineProperty(process, 'platform', { value: hostPlatform })
  })

  it('matches a recent file saved with another Unicode spelling only on a macOS host', () => {
    expect(acceptsOnDiskSpellingOn('darwin')).toBe(true)
    expect(acceptsOnDiskSpellingOn('linux')).toBe(false)
  })
})
