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

  it('covers only the apex in the same letter case under a granted wildcard', () => {
    const granted = { permissions: [], hostPermissions: ['https://*.example.com/*', 'file:///*'] }
    const held = [
      'http://EXAMPLE.COM/*',
      'FILE:///*',
      'http://docs.example.com/*',
      'https://*.sub.example.com/*',
      'https://notexample.com/*'
    ]
    expect(
      newBrowserExtensionWarnings(
        {
          permissions: [],
          hostPermissions: ['https://example.com/*', ...held]
        },
        granted
      ).hostPermissions
    ).toEqual(held)
  })

  it('does not let a malformed wildcard host cover other sites', () => {
    expect(browserExtensionHostWarning(['https://*./*'])).toEqual({
      kind: 'sites',
      hosts: ['*.']
    })
    const granted = { permissions: [], hostPermissions: ['https://*./*'] }
    const candidate = { permissions: [], hostPermissions: ['https://evil.example/*'] }
    expect(newBrowserExtensionWarnings(candidate, granted)).toEqual(candidate)
    const doubled = { permissions: [], hostPermissions: ['https://*.*.example.com/*'] }
    const widened = { permissions: [], hostPermissions: ['https://*.example.com/*'] }
    expect(newBrowserExtensionWarnings(widened, doubled)).toEqual(widened)
  })
})
