import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { PLUGIN_FRAME_FACADES_SCRIPT } from './plugin-panel-shell-facades'

type Facades = {
  orca: {
    chatLinks: { onReveal: (fn: (payload: unknown) => void) => { dispose: () => void } }
  }
  receivePush: (push: unknown) => void
}

// Why a function: the script is a slice of the frame shell's IIFE and expects its helpers in scope.
function loadFacades(): Facades {
  const orca: Partial<Facades['orca']> = {}
  const run = new Function(
    'orca',
    'call',
    'on',
    'emit',
    'failure',
    `${PLUGIN_FRAME_FACADES_SCRIPT}\nreturn receivePush`
  )
  const receivePush = run(
    orca,
    () => Promise.resolve(undefined),
    () => ({ dispose: () => {} }),
    () => {},
    () => new Error('failure')
  )
  const { chatLinks } = orca
  if (!chatLinks) {
    throw new Error('the facades did not define orca.chatLinks')
  }
  return { orca: { chatLinks }, receivePush }
}

describe('orca.chatLinks.onReveal in the frame shell', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('hands a reveal that came before the listener to the listener', () => {
    const { orca, receivePush } = loadFacades()
    receivePush({ kind: 'reveal', payload: 'A' })
    const heard: unknown[] = []
    orca.chatLinks.onReveal((payload) => heard.push(payload))
    vi.runAllTimers()
    expect(heard).toEqual(['A'])
  })

  it('keeps the newer reveal when the listener leaves before the held one is replayed', () => {
    const { orca, receivePush } = loadFacades()
    receivePush({ kind: 'reveal', payload: 'A' })
    orca.chatLinks.onReveal(() => {}).dispose()
    receivePush({ kind: 'reveal', payload: 'B' })
    vi.runAllTimers()

    const heard: unknown[] = []
    orca.chatLinks.onReveal((payload) => heard.push(payload))
    vi.runAllTimers()
    expect(heard).toEqual(['B'])
  })
})
