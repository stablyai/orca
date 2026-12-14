import { expect, it } from 'vitest'
import {
  getCheckoutGroupDisplayName,
  withCheckoutGroupDisplayName
} from './checkout-group-display-names'

it('resets one checkout group without changing a same-named repository on another host', () => {
  const projectId = 'github:acme/widget'
  const existing = { 'git:git.example.org/acme/widget': 'Internal' }
  const saved = withCheckoutGroupDisplayName(existing, { projectId, displayName: '  Public  ' })
  const reset = withCheckoutGroupDisplayName(saved, { projectId, displayName: '   ' })

  expect(getCheckoutGroupDisplayName(saved, projectId)).toBe('Public')
  expect(reset).toEqual({ 'git:git.example.org/acme/widget': 'Internal' })
})
