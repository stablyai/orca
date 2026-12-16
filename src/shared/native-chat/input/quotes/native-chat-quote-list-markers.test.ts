// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest'
import {
  formatNativeChatQuote,
  readNativeChatQuotableSelection
} from './native-chat-quote-selection'

afterEach(() => {
  document.body.innerHTML = ''
  document.getSelection()?.removeAllRanges()
})

function mountReply(innerHTML: string): HTMLElement {
  const root = document.createElement('div')
  root.innerHTML = `<div data-native-chat-quote-source>${innerHTML}</div>`
  document.body.append(root)
  return root
}

function textNode(element: Element): Text {
  const node = element.firstChild
  if (!(node instanceof Text)) {
    throw new Error(`Expected ${element.tagName} to start with a Text node`)
  }
  return node
}

function lastTextNode(element: Element): Text {
  const node = element.lastChild
  if (!(node instanceof Text)) {
    throw new Error(`Expected ${element.tagName} to end with a Text node`)
  }
  return node
}

function selectRange(
  startNode: Node,
  startOffset: number,
  endNode: Node,
  endOffset: number
): Range {
  const selection = document.getSelection()
  if (!selection) {
    throw new Error('Expected document.getSelection() to be available')
  }
  const range = document.createRange()
  range.setStart(startNode, startOffset)
  range.setEnd(endNode, endOffset)
  selection.removeAllRanges()
  selection.addRange(range)
  return range
}

describe('readNativeChatQuotableSelection preserves list and blockquote markers', () => {
  it('preserves unordered bullets, nested levels, and re-bases indentation when selecting only a sublist', () => {
    const root = mountReply(`
      <ul>
        <li>
          <span>#57408 is open and proposes exactly this.</span>
          <ul>
            <li>
              <span>Second level item</span>
              <ul>
                <li><span>Third level item</span></li>
              </ul>
            </li>
            <li><span>Second level sibling</span></li>
          </ul>
        </li>
        <li><span>Merged PR #65481 shows the flow.</span></li>
      </ul>
    `)
    const spans = root.querySelectorAll('li > span')

    selectRange(textNode(spans[0]), 0, textNode(spans[4]), textNode(spans[4]).length)
    const full = readNativeChatQuotableSelection(root)
    expect(full?.text).toBe(
      [
        '- #57408 is open and proposes exactly this.',
        '  - Second level item',
        '    - Third level item',
        '  - Second level sibling',
        '- Merged PR #65481 shows the flow.'
      ].join('\n')
    )
    expect(formatNativeChatQuote(full!.text)).toBe(
      [
        '> - #57408 is open and proposes exactly this.',
        '>   - Second level item',
        '>     - Third level item',
        '>   - Second level sibling',
        '> - Merged PR #65481 shows the flow.',
        '',
        ''
      ].join('\n')
    )

    // Sublist-only selection starts at indent 0 so 4+ leading spaces never become an indented code block.
    selectRange(textNode(spans[1]), 0, textNode(spans[3]), textNode(spans[3]).length)
    expect(readNativeChatQuotableSelection(root)?.text).toBe(
      ['- Second level item', '  - Third level item', '- Second level sibling'].join('\n')
    )
  })

  it('preserves ordered list numbers including start, typed li[value], mid-list slices, and wide-number nesting', () => {
    const root = mountReply(`
      <ol start="5">
        <li><span>Fifth</span></li>
        <li><span>Sixth</span></li>
        <li value="10">
          <span>Tenth</span>
          <ul>
            <li><span>Nested under ten</span></li>
          </ul>
        </li>
        <li><span>Eleventh</span></li>
      </ol>
    `)
    const spans = root.querySelectorAll('li > span')

    selectRange(textNode(spans[0]), 0, textNode(spans[4]), textNode(spans[4]).length)
    expect(readNativeChatQuotableSelection(root)?.text).toBe(
      ['5. Fifth', '6. Sixth', '10. Tenth', '    - Nested under ten', '11. Eleventh'].join('\n')
    )

    selectRange(textNode(spans[1]), 0, textNode(spans[2]), textNode(spans[2]).length)
    expect(readNativeChatQuotableSelection(root)?.text).toBe(['6. Sixth', '10. Tenth'].join('\n'))
  })

  it('preserves GFM task list checkboxes for tight, loose, and nested items', () => {
    const root = mountReply(`
      <ul>
        <li>
          <input type="checkbox" disabled> <span>Unchecked item</span>
          <ul>
            <li><input type="checkbox" disabled checked> <span>Checked child</span></li>
          </ul>
        </li>
        <li><p><input type="checkbox" disabled checked> Loose checked item</p></li>
      </ul>
    `)
    const spans = root.querySelectorAll('li > span')
    const looseP = root.querySelector('li > p')!
    const looseText = lastTextNode(looseP)

    selectRange(textNode(spans[0]), 0, looseText, looseText.length)
    expect(readNativeChatQuotableSelection(root)?.text).toBe(
      ['- [ ] Unchecked item', '  - [x] Checked child', '- [x] Loose checked item'].join('\n')
    )
  })

  it('omits markers on partial single-item selections, keeps them on full items and triple-click overshoots, and preserves child nesting from mid-parent selections', () => {
    const root = mountReply(`
      <ul>
        <li>
          <span>Alpha beta gamma</span>
          <ul>
            <li><span>Nested child</span></li>
          </ul>
        </li>
        <li><span>Second item</span></li>
      </ul>
    `)
    const spans = root.querySelectorAll('li > span')
    const first = textNode(spans[0])
    const child = textNode(spans[1])
    const second = textNode(spans[2])

    selectRange(first, 6, first, 10)
    expect(readNativeChatQuotableSelection(root)?.text).toBe('beta')

    selectRange(first, 0, first, 5)
    expect(readNativeChatQuotableSelection(root)?.text).toBe('Alpha')

    selectRange(first, 0, first, first.length)
    expect(readNativeChatQuotableSelection(root)?.text).toBe('- Alpha beta gamma')

    selectRange(child, 0, second, 0)
    expect(readNativeChatQuotableSelection(root)?.text).toBe('- Nested child')

    selectRange(first, 6, second, second.length)
    expect(readNativeChatQuotableSelection(root)?.text).toBe(
      ['beta gamma', '  - Nested child', '- Second item'].join('\n')
    )
  })

  it('preserves enclosing and traversed blockquotes, lists inside blockquotes, blockquotes inside lists, and multi-paragraph items', () => {
    const root = mountReply(`
      <p>Summary:</p>
      <blockquote class="prose-quote">
        <p>First quoted paragraph</p>
        <p>Second quoted paragraph</p>
      </blockquote>
      <blockquote class="list-quote">
        <ul>
          <li><span>Quoted bullet one</span></li>
          <li><span>Quoted bullet two</span></li>
        </ul>
      </blockquote>
      <ul>
        <li>
          <p>First paragraph</p>
          <p>Second paragraph</p>
          <blockquote>
            <p>Note line one</p>
            <p>Note line two</p>
          </blockquote>
        </li>
      </ul>
      <blockquote class="nested-quote">
        <blockquote>
          <p>Inner one</p>
          <p>Inner two</p>
        </blockquote>
      </blockquote>
      <blockquote class="code-quote">
        <pre><code><span>line one\n</span><span>\nline two</span></code></pre>
      </blockquote>
      <p>Closing note.</p>
    `)
    const intro = textNode(root.querySelector('p')!)
    const proseQuotePs = root.querySelectorAll('.prose-quote p')
    const quotedSpans = root.querySelectorAll('.list-quote li > span')
    const nestedQuotePs = root.querySelectorAll('.nested-quote p')
    const codeQuoteSpans = root.querySelectorAll('.code-quote code > span')
    const closing = textNode([...root.querySelectorAll('p')].at(-1)!)

    selectRange(textNode(proseQuotePs[0]), 6, textNode(proseQuotePs[0]), 12)
    expect(readNativeChatQuotableSelection(root)?.text).toBe('quoted')

    selectRange(
      textNode(proseQuotePs[0]),
      0,
      textNode(proseQuotePs[1]),
      textNode(proseQuotePs[1]).length
    )
    expect(readNativeChatQuotableSelection(root)?.text).toBe(
      ['> First quoted paragraph', '>', '> Second quoted paragraph'].join('\n')
    )

    selectRange(
      textNode(quotedSpans[0]),
      0,
      textNode(quotedSpans[1]),
      textNode(quotedSpans[1]).length
    )
    expect(readNativeChatQuotableSelection(root)?.text).toBe(
      ['> - Quoted bullet one', '> - Quoted bullet two'].join('\n')
    )

    selectRange(
      textNode(nestedQuotePs[0]),
      0,
      textNode(nestedQuotePs[1]),
      textNode(nestedQuotePs[1]).length
    )
    expect(readNativeChatQuotableSelection(root)?.text).toBe(
      ['> > Inner one', '> >', '> > Inner two'].join('\n')
    )

    selectRange(
      textNode(codeQuoteSpans[0]),
      0,
      textNode(codeQuoteSpans[1]),
      textNode(codeQuoteSpans[1]).length
    )
    expect(readNativeChatQuotableSelection(root)?.text).toBe(
      ['> line one', '>', '> line two'].join('\n')
    )

    selectRange(intro, 0, closing, closing.length)
    expect(readNativeChatQuotableSelection(root)?.text).toBe(
      [
        'Summary:',
        '',
        '> First quoted paragraph',
        '>',
        '> Second quoted paragraph',
        '',
        '> - Quoted bullet one',
        '> - Quoted bullet two',
        '',
        '- First paragraph',
        '',
        '  Second paragraph',
        '',
        '  > Note line one',
        '  >',
        '  > Note line two',
        '',
        '> > Inner one',
        '> >',
        '> > Inner two',
        '',
        '> line one',
        '>',
        '> line two',
        '',
        'Closing note.'
      ].join('\n')
    )
  })

  it('combines list markers with math TeX, strips secrets, and skips list-style-type: none lists', () => {
    const root = mountReply(`
      <ul>
        <li><span>Solve <span data-math-source="$x^2 = 4$"><span class="katex-html">x2=4</span></span></span></li>
        <li><span>Token <span data-native-chat-secret>sk-secret</span> hidden</span></li>
      </ul>
      <ul style="list-style-type: none">
        <li><span>Plain row one</span></li>
        <li><span>Plain row two</span></li>
      </ul>
      <blockquote class="formula-only">
        <p><span data-math-source="$x$"><span class="katex-html">x</span></span></p>
      </blockquote>
      <blockquote class="formula-partial">
        <p>Only <span data-math-source="$y$"><span class="katex-html">y</span></span></p>
      </blockquote>
    `)
    const lists = root.querySelectorAll('ul')
    const firstItemSpan = lists[0].querySelectorAll('li > span')[0]
    const secondItemSpan = lists[0].querySelectorAll('li > span')[1]
    const secondItemTail = lastTextNode(secondItemSpan)
    selectRange(firstItemSpan.firstChild!, 0, secondItemTail, secondItemTail.length)
    expect(readNativeChatQuotableSelection(root)?.text).toBe(
      ['- Solve $x^2 = 4$', '- Token hidden'].join('\n')
    )

    const plainSpans = lists[1].querySelectorAll('li > span')
    selectRange(textNode(plainSpans[0]), 0, textNode(plainSpans[1]), textNode(plainSpans[1]).length)
    expect(readNativeChatQuotableSelection(root)?.text).toBe('Plain row one\nPlain row two')

    const formulaOnlyGlyph = textNode(root.querySelector('.formula-only .katex-html')!)
    selectRange(formulaOnlyGlyph, 0, formulaOnlyGlyph, formulaOnlyGlyph.length)
    expect(readNativeChatQuotableSelection(root)?.text).toBe('> $x$')

    const formulaPartialGlyph = textNode(root.querySelector('.formula-partial .katex-html')!)
    selectRange(formulaPartialGlyph, 0, formulaPartialGlyph, formulaPartialGlyph.length)
    expect(readNativeChatQuotableSelection(root)?.text).toBe('$y$')
  })
})
