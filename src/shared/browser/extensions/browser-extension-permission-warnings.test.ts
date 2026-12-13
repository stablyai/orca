import { describe, expect, it } from 'vitest'
import {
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
})
