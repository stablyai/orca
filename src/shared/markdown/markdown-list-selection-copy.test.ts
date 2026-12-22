// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest'
import {
  copyMarkdownListSelection,
  serializeMarkdownListSelection
} from './markdown-list-selection-copy'

function selectElementContents(el: Node): Range {
  const range = document.createRange()
  range.selectNodeContents(el)
  const selection = document.getSelection()!
  selection.removeAllRanges()
  selection.addRange(range)
  return range
}

function makeFakeCopyEvent(defaultPrevented = false) {
  const store = new Map<string, string>()
  const clipboardData: Pick<DataTransfer, 'setData' | 'getData'> = {
    setData(type: string, value: string) {
      store.set(type, value)
    },
    getData(type: string) {
      return store.get(type) ?? ''
    }
  }
  const event = {
    defaultPrevented,
    clipboardData,
    preventDefault() {
      event.defaultPrevented = true
    }
  }
  return { event, store }
}

describe('markdown-list-selection-copy', () => {
  it('writes bulleted double-spaced plain text for long prose lists while preserving HTML', () => {
    const root = document.createElement('div')
    root.innerHTML = [
      '<ul>',
      '<li><strong>Item one</strong>: Detailed explanation covering pricing, vendor risks, and regional differences. Another sentence continues here.</li>',
      '<li><strong>Item two</strong>: Second long note explaining customer preferences and distribution channels across markets.</li>',
      '</ul>'
    ].join('')
    document.body.innerHTML = ''
    document.body.appendChild(root)

    selectElementContents(root)
    const { event, store } = makeFakeCopyEvent()
    expect(copyMarkdownListSelection(event, root)).toBe(true)
    expect(event.defaultPrevented).toBe(true)
    expect(store.get('text/plain')).toBe(
      [
        '• Item one: Detailed explanation covering pricing, vendor risks, and regional differences. Another sentence continues here.',
        '',
        '• Item two: Second long note explaining customer preferences and distribution channels across markets.'
      ].join('\n')
    )
    expect(store.get('text/html')).toContain('<ul>')
    expect(store.get('text/html')).toContain('<li>')
  })

  it('keeps short checklist items compact with single newlines', () => {
    const root = document.createElement('div')
    root.innerHTML = '<ul><li>Book flight</li><li>Reserve hotel</li><li>Apply visa</li></ul>'
    document.body.innerHTML = ''
    document.body.appendChild(root)

    const result = serializeMarkdownListSelection(selectElementContents(root), root)
    expect(result?.plainText).toBe('• Book flight\n• Reserve hotel\n• Apply visa')
  })

  it('wraps partial orphan <li> fragments in enclosing list tag for valid HTML', () => {
    const root = document.createElement('div')
    root.innerHTML =
      '<ol start="3"><li>First long item with explanation. Second sentence follows.</li><li>Second item</li><li>Third item</li></ol>'
    document.body.innerHTML = ''
    document.body.appendChild(root)

    const items = root.querySelectorAll('li')
    const range = document.createRange()
    range.setStartBefore(items[0])
    range.setEndAfter(items[1])
    const result = serializeMarkdownListSelection(range, root)
    expect(result?.plainText).toBe(
      '3. First long item with explanation. Second sentence follows.\n\n4. Second item'
    )
    expect(result?.html.startsWith('<ol start="3">')).toBe(true)

    const midRange = document.createRange()
    midRange.setStartBefore(items[1])
    midRange.setEndAfter(items[2])
    const midResult = serializeMarkdownListSelection(midRange, root)
    expect(midResult?.plainText).toBe('4. Second item\n5. Third item')
    expect(midResult?.html.startsWith('<ol start="4">')).toBe(true)
  })

  it('normalizes nested sub-bullet depth and preserves child indentation', () => {
    const root = document.createElement('div')
    root.innerHTML =
      '<ul><li>Parent item with enough detail to expand cleanly.<ul><li>Child A</li><li>Child B</li></ul></li><li>Second parent item</li></ul>'
    document.body.innerHTML = ''
    document.body.appendChild(root)

    const result = serializeMarkdownListSelection(selectElementContents(root), root)
    expect(result?.plainText).toBe(
      '• Parent item with enough detail to expand cleanly.\n  ◦ Child A\n  ◦ Child B\n\n• Second parent item'
    )
  })

  it('leaves non-list selections, code-only selections, and already-prevented events untouched', () => {
    const root = document.createElement('div')
    root.innerHTML = '<p>Plain paragraph</p><ul><li><pre><code>const x = 1;</code></pre></li></ul>'
    document.body.innerHTML = ''
    document.body.appendChild(root)

    const pRange = document.createRange()
    pRange.selectNodeContents(root.querySelector('p')!)
    expect(serializeMarkdownListSelection(pRange, root)).toBeNull()

    const codeRange = document.createRange()
    codeRange.selectNodeContents(root.querySelector('code')!)
    expect(serializeMarkdownListSelection(codeRange, root)).toBeNull()

    selectElementContents(root)
    const { event } = makeFakeCopyEvent(true)
    expect(copyMarkdownListSelection(event, root)).toBe(false)
  })
})
