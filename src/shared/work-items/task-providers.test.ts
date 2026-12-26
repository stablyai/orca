import { expect, it } from 'vitest'
import {
  hideTaskProviderPreference,
  resolveIntegrationVisibleTaskProviders,
  restoreAvailableDefaultTaskProvider
} from './task-providers'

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
