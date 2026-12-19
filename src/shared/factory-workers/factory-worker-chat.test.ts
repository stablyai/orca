import { describe, expect, it } from 'vitest'
import { WORKER_ROLES } from '../../packages/quibo/src/workers/worker-list'
import { PLUGIN_CAPABILITY_KINDS } from '../plugins/capabilities/plugin-capabilities'
import {
  FACTORY_WORKER_CHAT_CAPABILITY,
  FACTORY_WORKER_ROLES,
  isFactoryWorkerName,
  prepareFactoryWorkerMessage
} from './factory-worker-chat'

describe('factory worker chat boundary', () => {
  it('is its own capability, separate from terminal:send', () => {
    expect(FACTORY_WORKER_CHAT_CAPABILITY).toBe('factory-workers:chat')
    expect(PLUGIN_CAPABILITY_KINDS).toContain(FACTORY_WORKER_CHAT_CAPABILITY)
  })

  it('names the same roles as the factory core', () => {
    expect([...FACTORY_WORKER_ROLES]).toEqual([...WORKER_ROLES])
  })

  it.each(['worker', 'worker-q-039', 'tester-q-1-2', 'coordinator'])('accepts %s', (name) => {
    expect(isFactoryWorkerName(name)).toBe(true)
  })

  it.each(['architect', 'workers', 'worker x', 'worker-;rm', '-worker', ''])(
    'rejects %j',
    (name) => {
      expect(isFactoryWorkerName(name)).toBe(false)
    }
  )

  it('strips escapes, bracketed paste, bidi controls and newlines', () => {
    expect(
      prepareFactoryWorkerMessage('hi\u001b[201~\r\nthere\u0003\u202e\u2028now\u009b\ttab')
    ).toEqual({ ok: true, text: 'hi[201~ there now tab' })
  })

  it.each(['!ls', '/clear', '#note', '--help', '\u001b!ls', '  \n!ls'])(
    'refuses the command prefix in %j',
    (text) => {
      expect(prepareFactoryWorkerMessage(text).ok).toBe(false)
    }
  )

  it('refuses empty and oversized text', () => {
    expect(prepareFactoryWorkerMessage(' \u0007\n').ok).toBe(false)
    expect(prepareFactoryWorkerMessage('a'.repeat(4001)).ok).toBe(false)
  })
})
