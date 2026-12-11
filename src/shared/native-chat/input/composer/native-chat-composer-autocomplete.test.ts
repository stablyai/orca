import { describe, expect, it } from 'vitest'
import { editKeepsTriggerDismissed } from './native-chat-composer-autocomplete'

describe('editKeepsTriggerDismissed', () => {
  // Gemini has no slash menu of its own: its mid-prompt `/` word opens only on a saved prompt name.
  it('holds an Escape on a / word while it stops and starts naming a saved prompt again', () => {
    expect(editKeepsTriggerDismissed('veja /expl', 'veja /explx', 11, '/:5', null)).toBe(true)
    expect(editKeepsTriggerDismissed('veja /explx', 'veja /expl', 10, '/:5', null)).toBe(true)
    expect(editKeepsTriggerDismissed('veja /expl', 'veja /expl ', 11, '/:5', null)).toBe(false)
  })
})
