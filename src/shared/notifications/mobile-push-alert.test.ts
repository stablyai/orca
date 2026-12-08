import { describe, expect, it } from 'vitest'
import { mobilePushAlertContent } from './mobile-push-alert'

describe('mobilePushAlertContent', () => {
  it('clips the title and body without splitting a surrogate pair', () => {
    const content = mobilePushAlertContent({
      type: 'notification',
      source: 'plugin',
      notificationSeq: 1,
      notificationEpoch: 'epoch',
      // The emoji's high surrogate sits on the last kept code unit before the ellipsis.
      title: `${'a'.repeat(78)}🟢 tail`,
      body: `${'b'.repeat(178)}🟢 tail`
    })

    expect(content?.title).toBe(`${'a'.repeat(78)}…`)
    expect(content?.body).toBe(`${'b'.repeat(178)}…`)
  })

  it('clips multi-code-point grapheme clusters without splitting them at the 79/179 cutoffs', () => {
    const content = mobilePushAlertContent({
      type: 'notification',
      source: 'plugin',
      notificationSeq: 1,
      notificationEpoch: 'epoch',
      // ZWJ family emoji (11 UTF-16 code units) straddles the 79-code-unit title cutoff.
      title: `${'a'.repeat(75)}👨‍👩‍👧‍👦 tail`,
      // Regional-indicator flag (4 UTF-16 code units) straddles the 179-code-unit body cutoff.
      body: `${'b'.repeat(177)}🇺🇸 tail`
    })

    expect(content?.title).toBe(`${'a'.repeat(75)}…`)
    expect(content?.body).toBe(`${'b'.repeat(177)}…`)

    const modifiers = mobilePushAlertContent({
      type: 'notification',
      source: 'plugin',
      notificationSeq: 2,
      notificationEpoch: 'epoch',
      // Skin-tone modifier (4 UTF-16 code units) and combining mark (2 UTF-16 code units).
      title: `${'a'.repeat(77)}👍🏽 tail`,
      body: `${'b'.repeat(178)}e\u0301 tail`
    })

    expect(modifiers?.title).toBe(`${'a'.repeat(77)}…`)
    expect(modifiers?.body).toBe(`${'b'.repeat(178)}…`)
  })
})
