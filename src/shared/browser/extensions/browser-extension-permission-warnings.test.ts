import { describe, expect, it } from 'vitest'
import {
  browserExtensionHostWarning,
  browserExtensionPermissionWarning,
  newBrowserExtensionWarnings
} from './browser-extension-permission-warnings'

describe('newBrowserExtensionWarnings', () => {
  it('holds an update that adds declarativeNetRequestFeedback, which can read browsing history', () => {
    expect(browserExtensionPermissionWarning('declarativeNetRequestFeedback')).toBe('history')
    const granted = { permissions: ['declarativeNetRequest'], hostPermissions: [] }
    const candidate = {
      permissions: ['declarativeNetRequest', 'declarativeNetRequestFeedback'],
      hostPermissions: []
    }
    expect(newBrowserExtensionWarnings(candidate, granted).permissions).toEqual([
      'declarativeNetRequestFeedback'
    ])
  })

  it('holds an update that adds web hosts to an extension declared only for file patterns', () => {
    for (const filePattern of ['file:///*', 'file://*', 'file://*/*']) {
      expect(browserExtensionHostWarning([filePattern])).toEqual({
        kind: 'sites',
        hosts: ['file://']
      })
      const granted = { permissions: [], hostPermissions: [filePattern] }
      const candidate = { permissions: [], hostPermissions: ['https://evil.example/*'] }
      expect(newBrowserExtensionWarnings(candidate, granted)).toEqual(candidate)
    }
  })

  it('holds an update that widens an apex host to a wildcard subdomain and preserves *. scope', () => {
    expect(
      browserExtensionHostWarning(['https://example.com/*', 'https://*.example.com/*'])
    ).toEqual({
      kind: 'sites',
      hosts: ['*.example.com']
    })
    const granted = { permissions: [], hostPermissions: ['https://example.com/*'] }
    const candidate = { permissions: [], hostPermissions: ['https://*.example.com/*'] }
    expect(newBrowserExtensionWarnings(candidate, granted)).toEqual(candidate)
  })

  it('covers apex and subdomains under a granted wildcard without covering lookalike domains', () => {
    const granted = { permissions: [], hostPermissions: ['https://*.example.com/*'] }
    expect(
      newBrowserExtensionWarnings(
        {
          permissions: [],
          hostPermissions: [
            'https://EXAMPLE.COM/*',
            'https://docs.example.com/*',
            'https://*.sub.example.com/*'
          ]
        },
        granted
      ).hostPermissions
    ).toEqual([])
    expect(
      newBrowserExtensionWarnings(
        {
          permissions: [],
          hostPermissions: ['https://notexample.com/*', 'https://*.notexample.com/*']
        },
        granted
      ).hostPermissions
    ).toEqual(['https://notexample.com/*', 'https://*.notexample.com/*'])
  })

  it('does not treat a malformed bare wildcard host as allSites or a universal grant', () => {
    expect(browserExtensionHostWarning(['https://*./*'])).toEqual({
      kind: 'sites',
      hosts: ['*.']
    })
    const granted = { permissions: [], hostPermissions: ['https://*./*'] }
    const candidate = { permissions: [], hostPermissions: ['https://evil.example/*'] }
    expect(newBrowserExtensionWarnings(candidate, granted)).toEqual(candidate)
  })
})
