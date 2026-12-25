import { describe, expect, it } from 'vitest'
import { resolveHostOwnedSetting } from '../../settings/host-owned-settings'
import { DEFAULT_NATIVE_CHAT_BACKGROUND_IDLE_STOP_MINUTES } from './native-chat-idle-stop'

describe('the background idle stop default', () => {
  it('is the same in the host-owned fallbacks (written there inline)', () => {
    expect(resolveHostOwnedSetting({}, 'nativeChatBackgroundIdleStopMinutes')).toBe(
      DEFAULT_NATIVE_CHAT_BACKGROUND_IDLE_STOP_MINUTES
    )
  })
})
