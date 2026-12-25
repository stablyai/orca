// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { readNativeChatQuotableSelection } from './native-chat-quote-selection'

afterEach(() => {
  vi.restoreAllMocks()
  document.body.innerHTML = ''
  document.getSelection()?.removeAllRanges()
})

function firstText(element: Element): Text {
  const node = element.firstChild
  if (!(node instanceof Text)) {
    throw new Error('Expected element to start with a Text node')
  }
  return node
}

function setDocumentSelection(
  range: Range,
  serialized: string | (() => string),
  rangeCount?: number
): Selection {
  vi.restoreAllMocks()
  const selection = document.getSelection()
  if (!selection) {
    throw new Error('Expected document.getSelection() to be available')
  }
  selection.removeAllRanges()
  selection.addRange(range)
  const spy = vi.spyOn(selection, 'toString')
  if (typeof serialized === 'function') {
    spy.mockImplementation(serialized)
  } else {
    spy.mockReturnValue(serialized)
  }
  if (rangeCount !== undefined) {
    vi.spyOn(selection, 'rangeCount', 'get').mockReturnValue(rangeCount)
  }
  return selection
}

describe('readNativeChatQuotableSelection', () => {
  it('keeps excluding secrets and selections starting outside a quote source', () => {
    const wrapper = document.createElement('div')
    wrapper.innerHTML = `
      <div class="scroller">
        <div class="user-row"><p>User prompt</p></div>
        <div data-native-chat-quote-source="">
          <p class="lead">Visible line</p>
          <div data-native-chat-secret=""><span>sk-live-secret-123</span></div>
        </div>
        <div class="meta"><span>20:20</span></div>
      </div>
    `
    document.body.append(wrapper)

    const scroller = wrapper.querySelector<HTMLElement>('.scroller')!
    const userText = firstText(wrapper.querySelector('.user-row p')!)
    const leadText = firstText(wrapper.querySelector('.lead')!)
    const secretText = firstText(wrapper.querySelector('[data-native-chat-secret] span')!)
    const metaText = firstText(wrapper.querySelector('.meta span')!)

    // Selection starting in user message and dragging into agent reply is still rejected.
    const fromUser = document.createRange()
    fromUser.setStart(userText, 0)
    fromUser.setEnd(leadText, 7)
    setDocumentSelection(fromUser, 'User prompt\nVisible')
    expect(readNativeChatQuotableSelection(scroller)).toBeNull()

    // Overshoot crossing a secret strips the secret from the quoted text.
    const withSecret = document.createRange()
    withSecret.setStart(leadText, 0)
    withSecret.setEnd(metaText, 5)
    setDocumentSelection(withSecret, 'Visible line\nsk-live-secret-123\n20:20')
    expect(readNativeChatQuotableSelection(scroller)?.text).toBe('Visible line')

    // Selection covering only a secret and overshooting returns null.
    const onlySecret = document.createRange()
    onlySecret.setStart(secretText, 0)
    onlySecret.setEnd(metaText, 5)
    setDocumentSelection(onlySecret, 'sk-live-secret-123\n20:20')
    expect(readNativeChatQuotableSelection(scroller)).toBeNull()
  })
})
