import { expect, it } from 'vitest'
import { UiUpdate } from './client-ui-params'

it('preserves a Kiro usage override when updating the shared status bar template', () => {
  const update = UiUpdate.parse({
    statusBarUsageFormat: { template: 'default', byProvider: { kiro: 'custom' } }
  })

  expect(update.statusBarUsageFormat?.byProvider?.kiro).toBe('custom')
})
