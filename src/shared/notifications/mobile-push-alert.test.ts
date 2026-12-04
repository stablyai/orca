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
})
