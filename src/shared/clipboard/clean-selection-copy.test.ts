// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { copyCleanSelection, serializeCleanSelectionHtml } from './clean-selection-copy'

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

function makeCopyEvent(target?: EventTarget | null) {
  const data = new Map<string, string>()
  let prevented = false
  return {
    event: {
      get defaultPrevented() {
        return prevented
      },
      target: target ?? null,
      clipboardData: {
        setData: (type: string, value: string) => {
          data.set(type, value)
        }
      },
      preventDefault: () => {
        prevented = true
      }
    },
    data,
    get prevented() {
      return prevented
    }
  }
}

function setSelection(range: Range, text: string): Selection {
  const selection = document.getSelection()
  if (!selection) {
    throw new Error('Expected document.getSelection()')
  }
  selection.removeAllRanges()
  selection.addRange(range)
  vi.spyOn(selection, 'toString').mockReturnValue(text)
  return selection
}

describe('clean-selection-copy', () => {
  it('strips inline presentation styles and classes while preserving semantic markdown HTML', () => {
    const root = document.createElement('div')
    root.style.backgroundColor = 'rgb(21, 21, 21)'
    root.style.color = 'rgb(220, 220, 220)'
    root.innerHTML = `
      <p class="native-chat-p" style="background-color: color(srgb 0.08 0.08 0.08); color: rgb(220, 220, 220);">
        Hello <strong class="font-semibold" style="color: white;">bold</strong>,
        <a class="underline" href="https://example.com/?a=1&b=2" style="color: blue;">link</a>,
        and <code class="bg-accent" style="background: rgba(255,255,255,0.06);">x &lt; y</code>.
      </p>
      <p class="native-chat-p" style="background-color: rgb(36, 36, 36);">Second paragraph.</p>
    `
    document.body.append(root)

    const range = document.createRange()
    range.selectNodeContents(root)
    setSelection(range, 'Hello bold, link, and x < y.\n\nSecond paragraph.')

    const copy = makeCopyEvent(root)
    expect(copyCleanSelection(copy.event, document)).toBe(true)
    expect(copy.prevented).toBe(true)
    expect(copy.data.get('text/plain')).toBe('Hello bold, link, and x < y.\n\nSecond paragraph.')
    const html = copy.data.get('text/html') ?? ''
    expect(html).not.toContain('style=')
    expect(html).not.toContain('class=')
    expect(html).not.toContain('background')
    expect(html).toContain('<strong>bold</strong>')
    expect(html).toContain('<a href="https://example.com/?a=1&amp;b=2">link</a>')
    expect(html).toContain('<code>x &lt; y</code>')
    expect(html).toContain('<p>Second paragraph.</p>')
  })

  it('writes plain text only for unformatted single-run selections so no background HTML leaks', () => {
    const root = document.createElement('div')
    root.innerHTML = `<div style="background-color: rgb(36, 36, 36)"><p>Plain\u00a0message</p></div>`
    document.body.append(root)

    const pText = firstText(root.querySelector('p')!)
    const range = document.createRange()
    range.setStart(pText, 0)
    range.setEnd(pText, pText.data.length)
    setSelection(range, 'Plain\u00a0message')

    const copy = makeCopyEvent(root.querySelector('p'))
    expect(copyCleanSelection(copy.event, document)).toBe(true)
    expect(copy.prevented).toBe(true)
    expect(copy.data.get('text/plain')).toBe('Plain message')
    expect(copy.data.has('text/html')).toBe(false)
  })

  it('preserves enclosing inline formatting, lists, tables, and multiline code blocks on partial ranges', () => {
    const root = document.createElement('div')
    root.innerHTML = `
      <p><strong style="color: red;"><a href="https://orca.dev">click here</a></strong></p>
      <ol start="3"><li>First</li><li>Second</li></ol>
      <table><tbody><tr><td colspan="2">A</td><td>B</td></tr></tbody></table>
      <pre><code><span style="color: red">const</span> a = 1;\n<span style="color: blue">const</span> b = 2;</code></pre>
    `
    document.body.append(root)

    // Partial selection inside <strong><a>
    const linkText = firstText(root.querySelector('a')!)
    const linkRange = document.createRange()
    linkRange.setStart(linkText, 0)
    linkRange.setEnd(linkText, 5)
    expect(serializeCleanSelectionHtml(linkRange)).toBe(
      '<strong><a href="https://orca.dev">click</a></strong>'
    )

    // Multi-item list keeps <ol start="3">
    const ol = root.querySelector('ol')!
    const listRange = document.createRange()
    listRange.setStart(firstText(ol.children[0]), 0)
    listRange.setEnd(firstText(ol.children[1]), 6)
    expect(serializeCleanSelectionHtml(listRange)).toBe(
      '<ol start="3"><li>First</li><li>Second</li></ol>'
    )

    // Multi-cell table selection keeps <table><tbody><tr> and colspan
    const tr = root.querySelector('tr')!
    const tableRange = document.createRange()
    tableRange.setStart(firstText(tr.children[0]), 0)
    tableRange.setEnd(firstText(tr.children[1]), 1)
    expect(serializeCleanSelectionHtml(tableRange)).toBe(
      '<table><tbody><tr><td colspan="2">A</td><td>B</td></tr></tbody></table>'
    )

    // Multiline code inside <pre><code> wraps in <pre><code> without syntax span styles
    const code = root.querySelector('pre code')!
    const codeRange = document.createRange()
    codeRange.selectNodeContents(code)
    expect(serializeCleanSelectionHtml(codeRange)).toBe(
      '<pre><code>const a = 1;\nconst b = 2;</code></pre>'
    )

    // Single-line token inside <pre><code> stays inline <code>
    const singleToken = firstText(code.querySelector('span')!)
    const singleRange = document.createRange()
    singleRange.setStart(singleToken, 0)
    singleRange.setEnd(singleToken, 5)
    expect(serializeCleanSelectionHtml(singleRange)).toBe('<code>const</code>')
  })

  it('excludes secrets, select-none chrome, hidden elements, closed details bodies, and unsafe hrefs', () => {
    const root = document.createElement('div')
    root.innerHTML = `
      <p>Visible <a href="javascript:alert(1)">unsafe</a> text</p>
      <div data-native-chat-secret>SECRET_TOKEN_123</div>
      <div style="user-select: none"><span>2:30 PM</span><button>Copy</button></div>
      <div style="display: none">Hidden</div>
      <details><summary>Summary</summary><p>Collapsed secret</p></details>
      <svg><text>Icon</text></svg>
    `
    document.body.append(root)

    const range = document.createRange()
    range.selectNodeContents(root)
    const html = serializeCleanSelectionHtml(range) ?? ''
    expect(html).toContain('<p>Visible unsafe text</p>')
    expect(html).toContain('Summary')
    expect(html).not.toContain('javascript:')
    expect(html).not.toContain('SECRET_TOKEN_123')
    expect(html).not.toContain('2:30 PM')
    expect(html).not.toContain('Copy')
    expect(html).not.toContain('Hidden')
    expect(html).not.toContain('Collapsed secret')
    expect(html).not.toContain('Icon')
  })

  it('skips already-prevented copy events, editable controls, and empty selections', () => {
    const root = document.createElement('div')
    root.innerHTML = `
      <p><strong>Handled</strong></p>
      <textarea>editable</textarea>
      <div contenteditable="true"><p><strong>ProseMirror</strong></p></div>
    `
    document.body.append(root)

    const pText = firstText(root.querySelector('strong')!)
    const range = document.createRange()
    range.selectNodeContents(pText)
    setSelection(range, 'Handled')

    // 1. Already handled by specialized handler (ProseMirror, terminal, math, etc.)
    const preventedCopy = makeCopyEvent(root.querySelector('p'))
    preventedCopy.event.preventDefault()
    expect(copyCleanSelection(preventedCopy.event, document)).toBe(false)
    expect(preventedCopy.data.size).toBe(0)

    // 2. Native text control
    const taCopy = makeCopyEvent(root.querySelector('textarea'))
    expect(copyCleanSelection(taCopy.event, document)).toBe(false)
    expect(taCopy.prevented).toBe(false)

    // 3. Contenteditable editor
    const ceStrong = root.querySelector('[contenteditable="true"] strong')!
    const ceRange = document.createRange()
    ceRange.selectNodeContents(ceStrong)
    setSelection(ceRange, 'ProseMirror')
    const ceCopy = makeCopyEvent(ceStrong)
    expect(copyCleanSelection(ceCopy.event, document)).toBe(false)
    expect(ceCopy.prevented).toBe(false)
  })
})
