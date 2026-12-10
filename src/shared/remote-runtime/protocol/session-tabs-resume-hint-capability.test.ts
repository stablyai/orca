import { describe, expect, it } from 'vitest'
import { RUNTIME_CAPABILITIES } from './protocol-version'
import { SESSION_TABS_ACTIVATE_RESUME_HINT_RUNTIME_CAPABILITY } from './session-tabs-runtime-capabilities'

describe('session.tabs.activate resume hint capability', () => {
  it('is advertised, so tooling can tell which hosts honour hints', () => {
    expect(RUNTIME_CAPABILITIES).toContain(SESSION_TABS_ACTIVATE_RESUME_HINT_RUNTIME_CAPABILITY)
  })
})
