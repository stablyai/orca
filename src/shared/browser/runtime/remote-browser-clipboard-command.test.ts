import { runInNewContext } from 'node:vm'
import { describe, expect, it } from 'vitest'
import { buildRemoteClipboardCommandExpression } from './remote-browser-clipboard-command'

const PENDING_CUT = Symbol.for('orca.remoteBrowserPendingCut')

// A page with nothing selected: enough for the script to run to its result.
function runOnEmptyPage(command: 'copy' | 'cut', pendingCut: object): Record<symbol, unknown> {
  class Inert {}
  const body = {
    tagName: 'BODY',
    isContentEditable: false,
    dispatchEvent: () => true,
    getRootNode: () => ({ activeElement: body })
  }
  const selection = { rangeCount: 0, isCollapsed: true, toString: () => '' }
  const view = {
    HTMLInputElement: Inert,
    HTMLTextAreaElement: Inert,
    KeyboardEvent: Inert,
    DataTransfer: Inert,
    ClipboardEvent: Inert
  }
  const doc = {
    activeElement: body,
    body,
    defaultView: view,
    getSelection: () => selection,
    queryCommandEnabled: () => false
  }
  const page: Record<symbol, unknown> = { [PENDING_CUT]: pendingCut }
  runInNewContext(buildRemoteClipboardCommandExpression(command, null, 'cut-2'), {
    document: doc,
    window: page,
    location: { href: 'https://example.com/' },
    TextEncoder,
    JSON,
    Symbol
  })
  return page
}

describe('remote browser clipboard command', () => {
  it('keeps another viewer’s pending cut when a copy runs, but a new cut replaces it', () => {
    const pending = { id: 'cut-1', finish: () => {} }
    expect(runOnEmptyPage('copy', pending)[PENDING_CUT]).toBe(pending)
    expect(runOnEmptyPage('cut', pending)[PENDING_CUT]).toBeUndefined()
  })
})
