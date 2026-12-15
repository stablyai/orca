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

    // Selecting only the nested sublist starts at indent 0 (avoiding 4-space code-block indent).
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

    // Full ordered list with start="5", li[value="10"], and 4-space CommonMark indent under "10. ".
    selectRange(textNode(spans[0]), 0, textNode(spans[4]), textNode(spans[4]).length)
    expect(readNativeChatQuotableSelection(root)?.text).toBe(
      ['5. Fifth', '6. Sixth', '10. Tenth', '    - Nested under ten', '11. Eleventh'].join('\n')
    )

    // Selecting from item 2 through item 3 keeps original numbers 6. and 10.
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

  it('omits markers on partial single-item selections but keeps them on full single-item selections and triple-click overshoots', () => {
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

    // Partial word in the middle of one item: no bullet.
    selectRange(first, 6, first, 10)
    expect(readNativeChatQuotableSelection(root)?.text).toBe('beta')

    // Partial prefix from offset 0 of one item: no bullet.
    selectRange(first, 0, first, 5)
    expect(readNativeChatQuotableSelection(root)?.text).toBe('Alpha')

    // Full own text of parent item (stopping before nested list): keeps bullet.
    selectRange(first, 0, first, first.length)
    expect(readNativeChatQuotableSelection(root)?.text).toBe('- Alpha beta gamma')

    // Triple-click overshoot ending at offset 0 of the next list item: keeps bullet, no trailing "- ".
    selectRange(child, 0, second, 0)
    expect(readNativeChatQuotableSelection(root)?.text).toBe('- Nested child')

    // Drag starting mid-item 1 into item 2: item 1 has no bullet, item 2 gets its bullet.
    selectRange(first, 6, second, second.length)
    expect(readNativeChatQuotableSelection(root)?.text).toBe(
      ['beta gamma', '- Nested child', '- Second item'].join('\n')
    )
  })

  it('preserves blockquotes, lists inside blockquotes, blockquotes inside lists, and multi-paragraph items', () => {
    const root = mountReply(`
      <p>Summary:</p>
      <blockquote>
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
      <p>Closing note.</p>
    `)
    const intro = textNode(root.querySelector('p')!)
    const quotedSpans = root.querySelectorAll('blockquote li > span')
    const closing = textNode(root.querySelectorAll('p')[root.querySelectorAll('p').length - 1])

    // Selecting only the list inside a blockquote keeps the list markers without double-quoting.
    selectRange(
      textNode(quotedSpans[0]),
      0,
      textNode(quotedSpans[1]),
      textNode(quotedSpans[1]).length
    )
    expect(readNativeChatQuotableSelection(root)?.text).toBe(
      ['- Quoted bullet one', '- Quoted bullet two'].join('\n')
    )

    // Selecting across prose, blockquote list, multi-paragraph item with nested blockquote, and closing prose.
    selectRange(intro, 0, closing, closing.length)
    expect(readNativeChatQuotableSelection(root)?.text).toBe(
      [
        'Summary:',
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
  })
})
