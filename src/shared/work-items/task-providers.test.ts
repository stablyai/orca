import { expect, it } from 'vitest'
import {
  hideTaskProviderPreference,
  resolveIntegrationVisibleTaskProviders,
  restoreAvailableDefaultTaskProvider
} from './task-providers'

it('skips globally hidden providers when replacing a removed default', () => {
  const next = hideTaskProviderPreference(['github', 'linear', 'jira'], 'github', 'github', {
    linearIntegrationVisible: false
  })
  expect(next).toEqual({ visibleTaskProviders: ['linear', 'jira'], defaultTaskSource: 'jira' })
})

it('preserves the preferred default when a globally hidden provider remains saved', () => {
  const next = hideTaskProviderPreference(['linear', 'jira'], 'linear', 'jira')
  expect(next).toEqual({ visibleTaskProviders: ['linear'], defaultTaskSource: 'linear' })
  expect(
    resolveIntegrationVisibleTaskProviders(next.visibleTaskProviders, {
      linearIntegrationVisible: false
    })
  ).toEqual(['github'])
  expect(
    restoreAvailableDefaultTaskProvider(
      next.visibleTaskProviders,
      { gitlabInstalled: false, linearConnected: true },
      next.defaultTaskSource,
      { linearIntegrationVisible: true }
    )
  ).toEqual(['linear'])
})
