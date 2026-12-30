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

  it('writes back the markers of list items a quote crosses, and none inside one item', () => {
    const quote = (html: string, from: string, to: string) => {
      document.body.innerHTML = `<div id="root"><div data-native-chat-quote-source="">${html}</div></div>`
      const root = document.getElementById('root')!
      const start = root.querySelector(from)!.firstChild!
      const end = root.querySelector(to)!.firstChild!
      const range = document.createRange()
      range.setStart(start, 0)
      range.setEnd(end, end.textContent!.length)
      document.getSelection()?.removeAllRanges()
      document.getSelection()?.addRange(range)
      return readNativeChatQuotableSelection(root)?.text
    }

    const nested =
      '<ul><li id="a">Open</li><li id="b">Merged<ul><li id="c">Nested</li></ul></li></ul>' +
      '<ol start="3"><li>Third</li><li id="d">Fourth</li></ol>'
    expect(quote(nested, '#a', '#d')).toBe('- Open\n- Merged\n  - Nested\n3. Third\n4. Fourth')
    expect(quote(nested, '#b', '#c')).toBe('- Merged\n  - Nested')
    expect(quote(nested, '#b', '#b')).toBe('Merged')

    const typedNumbers =
      '<ol start="3"><li value="3">A</li><li id="a" value="8">B</li><li>C</li><li id="b" value="20">D</li></ol>'
    expect(quote(typedNumbers, '#a', '#b')).toBe('8. B\n9. C\n20. D')

    const laterLines =
      '<ol><li><p id="a">One</p><p>Two<br>Three</p><pre>x\n\ny\n</pre></li><li><p id="b">Next</p></li></ol>'
    expect(quote(laterLines, '#a', '#b')).toBe(
      '1. One\n\n   Two\n   Three\n\n   ```\n   x\n\n   y\n   ```\n2. Next'
    )

    const nestedFirst = '<ul><li><ul><li id="a">X</li></ul><p id="b">Tail</p></li></ul>'
    expect(quote(nestedFirst, '#a', '#b')).toBe('- - X\n  Tail')
  })

  it('fences quoted code, keeping its first indentation and any fence inside it', () => {
    document.body.innerHTML =
      '<div id="root"><div data-native-chat-quote-source=""><pre>\n    if ok:\n        __run__()\n    ```\n</pre></div></div>'
    const root = document.getElementById('root')!
    document.getSelection()?.removeAllRanges()
    const range = document.createRange()
    range.selectNodeContents(root.querySelector('pre')!)
    document.getSelection()?.addRange(range)
    expect(readNativeChatQuotableSelection(root)?.text).toBe(
      '````\n    if ok:\n        __run__()\n    ```\n````'
    )
  })
})
