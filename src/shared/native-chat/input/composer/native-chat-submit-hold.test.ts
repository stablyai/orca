// @vitest-environment happy-dom
import { expect, it } from 'vitest'
import { createNativeChatSubmitHold } from './native-chat-submit-hold'

it('keeps a submission through focus changes only for the original modifier hold', () => {
  const hold = createNativeChatSubmitHold()
  const other = document.createElement('input')
  document.body.append(other)
  try {
    hold.mark('Control')
    other.focus()
    other.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Control', repeat: true, bubbles: true })
    )
    window.dispatchEvent(new Event('blur'))
    expect(hold.active()).toBe(true)

    // The old keyup was lost while the window was inactive.
    other.dispatchEvent(new KeyboardEvent('keydown', { key: 'Control', bubbles: true }))
    expect(hold.active()).toBe(false)

    hold.mark('Meta')
    other.dispatchEvent(new KeyboardEvent('keyup', { key: 'Control', bubbles: true }))
    expect(hold.active()).toBe(true)
    other.dispatchEvent(new KeyboardEvent('keyup', { key: 'Meta', bubbles: true }))
    expect(hold.active()).toBe(false)
  } finally {
    hold.clear()
    other.remove()
  }
})
