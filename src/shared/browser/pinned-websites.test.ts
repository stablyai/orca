import { describe, expect, it } from 'vitest'
import { getDefaultSettings } from '../orca-profiles/constants'
import {
  sanitizeLoadedGlobalSettings,
  validateDesktopSettingsUpdate
} from '../desktop-settings/desktop-settings-update-schema'
import {
  isSamePinnedWebsiteDocument,
  parsePinnedWebsiteAddress,
  type PinnedWebsite
} from './pinned-websites'

const site = (id: string, url: string): PinnedWebsite => ({
  id,
  url,
  name: id,
  icon: 'site',
  iconUrl: null,
  customIconUrl: null,
  color: '#8b5cf6',
  profileId: null,
  links: 'orca'
})

describe('pinned websites', () => {
  it('pins only https, or http on this computer and its network', () => {
    const kinds = Object.fromEntries(
      [
        'linear.app/team',
        'example.com:8443/a',
        'localhost:3000',
        'http://192.168.1.4:8080/',
        'http://[::1]:3000/',
        'http://example.com/',
        'javascript:alert(1)',
        'file:///etc/passwd',
        'data:text/html,hi',
        'https://user:secret@example.com/',
        'linear dot app',
        'intranet'
      ].map((text) => {
        const address = parsePinnedWebsiteAddress(text)
        return [text, address.kind === 'ok' ? address.url : address.kind]
      })
    )
    expect(kinds).toEqual({
      'linear.app/team': 'https://linear.app/team',
      'example.com:8443/a': 'https://example.com:8443/a',
      'localhost:3000': 'http://localhost:3000/',
      'http://192.168.1.4:8080/': 'http://192.168.1.4:8080/',
      'http://[::1]:3000/': 'http://[::1]:3000/',
      'http://example.com/': 'insecure',
      'javascript:alert(1)': 'blocked-scheme',
      'file:///etc/passwd': 'blocked-scheme',
      'data:text/html,hi': 'blocked-scheme',
      'https://user:secret@example.com/': 'credentials',
      'linear dot app': 'not-address',
      intranet: 'not-address'
    })
  })

  it('keeps the other websites when one saved entry is damaged, and refuses to save a bad one', () => {
    const defaults = getDefaultSettings('/home')
    const good = [site('a', 'https://a.example/'), site('b', 'https://b.example/')]
    const damaged = [good[0], site('bad', 'javascript:alert(1)'), good[1]]
    const loaded = sanitizeLoadedGlobalSettings({ ...defaults, pinnedWebsites: damaged }, defaults)
    expect(loaded.settings.pinnedWebsites).toEqual(good)
    const nameless = Object.assign(site('a', 'https://a.example/'), { name: 7 })
    expect(
      sanitizeLoadedGlobalSettings({ ...defaults, pinnedWebsites: [nameless, good[1]] }, defaults)
        .settings.pinnedWebsites?.[0].name
    ).toBe('A')
    expect(() => validateDesktopSettingsUpdate({ pinnedWebsites: damaged })).toThrow(
      'pinnedWebsites'
    )
    expect(validateDesktopSettingsUpdate({ pinnedWebsites: good })).toEqual({
      pinnedWebsites: good
    })
  })

  it('recognizes fragment-only changes on the same document', () => {
    expect(
      isSamePinnedWebsiteDocument('https://example.com/form#one', 'https://example.com/form#two')
    ).toBe(true)
    expect(
      isSamePinnedWebsiteDocument(
        'https://app.example.com/#/inbox',
        'https://app.example.com/#/settings'
      )
    ).toBe(true)
    expect(
      isSamePinnedWebsiteDocument('https://example.com/form', 'https://example.com/form#section')
    ).toBe(true)
    expect(
      isSamePinnedWebsiteDocument('https://example.com/form#section', 'https://example.com/form')
    ).toBe(true)
    expect(isSamePinnedWebsiteDocument('https://example.com#one', 'https://example.com/#two')).toBe(
      true
    )
    expect(
      isSamePinnedWebsiteDocument('https://example.com/form/#one', 'https://example.com/form#two')
    ).toBe(false)
    expect(
      isSamePinnedWebsiteDocument(
        'https://example.com/form?a=1#one',
        'https://example.com/form?a=2#one'
      )
    ).toBe(false)
    expect(
      isSamePinnedWebsiteDocument(
        'http://localhost:3000/form#one',
        'https://localhost:3000/form#two'
      )
    ).toBe(false)
  })

  it('rejects addresses that exceed the limit after normalization, and stays idempotent', () => {
    const encoded = `https://example.com/${'%E4%B8%80'.repeat(452)}`
    const ok = parsePinnedWebsiteAddress(`https://example.com/${'一'.repeat(452)}`)
    expect(ok).toEqual({ kind: 'ok', url: encoded, local: false })
    expect(parsePinnedWebsiteAddress(encoded)).toEqual(ok)
    expect(parsePinnedWebsiteAddress(`https://example.com/${'一'.repeat(453)}`)).toEqual({
      kind: 'too-long'
    })
    expect(parsePinnedWebsiteAddress(`example.com/${'a'.repeat(4080)}`)).toEqual({
      kind: 'too-long'
    })
    expect(parsePinnedWebsiteAddress(`http://example.com/${'a'.repeat(4077)}`)).toEqual({
      kind: 'too-long'
    })
    const insecure = `http://example.com/${'a'.repeat(4076)}`
    expect(parsePinnedWebsiteAddress(insecure).kind).toBe('insecure')
    expect(parsePinnedWebsiteAddress('word '.repeat(900))).toEqual({ kind: 'not-address' })
  })
})
