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
})
