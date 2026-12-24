// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { parseNativeChatSideChatDraft } from '../commands/native-chat-side-chat-command'
import {
  copyNativeChatSelection,
  insertNativeChatQuote,
  isSelectionChangeFromCopyClamp,
  nativeChatSelectionText,
  readNativeChatQuotableSelection
} from './native-chat-quote-selection'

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

describe('nativeChatSelectionText and copyNativeChatSelection', () => {
  it('strips spurious trailing newlines (LF and CRLF) when a range overshoots past selectable text', () => {
    const root = document.createElement('div')
    root.innerHTML = `
      <div class="user-row">
        <div class="bubble"><p>Hello world</p></div>
        <div style="user-select: none"><button>Copy</button><span>2:30 PM</span></div>
      </div>
      <div class="assistant-row"><p>Sure, let me help.</p></div>
    `
    document.body.append(root)

    const userText = firstText(root.querySelector('.bubble p')!)
    const nextText = firstText(root.querySelector('.assistant-row p')!)
    const metaText = firstText(root.querySelector('span')!)

    // Triple-click overshoot: endContainer lands at offset 0 of the next message.
    const tripleClick = document.createRange()
    tripleClick.setStart(userText, 0)
    tripleClick.setEnd(nextText, 0)
    expect(
      nativeChatSelectionText(setDocumentSelection(tripleClick, 'Hello world\n\n'), root)
    ).toBe('Hello world')
    expect(
      nativeChatSelectionText(
        setDocumentSelection(tripleClick, 'Hello world\r\n\r\n\r\n\r\n'),
        root
      )
    ).toBe('Hello world')

    // Drag overshoot onto select-none metadata below the bubble.
    const dragOvershoot = document.createRange()
    dragOvershoot.setStart(userText, 0)
    dragOvershoot.setEnd(metaText, 4)
    expect(
      nativeChatSelectionText(setDocumentSelection(dragOvershoot, 'Hello world\n\n\n'), root)
    ).toBe('Hello world')
  })

  it('strips spurious leading newlines symmetrically when a range starts before the first selectable text', () => {
    const root = document.createElement('div')
    root.innerHTML = `
      <div class="prev"><p>Earlier</p></div>
      <div style="user-select: none"><span>2:30 PM</span></div>
      <div class="next"><p>Target reply</p></div>
    `
    document.body.append(root)

    const earlierText = firstText(root.querySelector('.prev p')!)
    const targetText = firstText(root.querySelector('.next p')!)

    const range = document.createRange()
    range.setStart(earlierText, earlierText.length)
    range.setEnd(targetText, targetText.length)

    expect(nativeChatSelectionText(setDocumentSelection(range, '\r\n\r\nTarget reply'), root)).toBe(
      'Target reply'
    )
  })

  it('preserves intentional code-block newlines, selected <br>, internal paragraph breaks, and trailing table tabs', () => {
    const root = document.createElement('div')
    root.innerHTML = `
      <div class="msg">
        <p>First paragraph</p>
        <p>Second paragraph</p>
        <p class="br-line">first<br>second</p>
        <table><tbody><tr><td>Cell</td><td></td></tr></tbody></table>
      </div>
      <div style="user-select: none"><span>2:31 PM</span></div>
      <p class="after">Next</p>
    `
    document.body.append(root)

    const p1 = firstText(root.querySelectorAll('.msg p')[0])
    const after = firstText(root.querySelector('.after')!)

    // Multi-paragraph selection with overshoot keeps internal \n\n and drops trailing overshoot.
    const multiPara = document.createRange()
    multiPara.setStart(p1, 0)
    multiPara.setEnd(root.querySelector('.msg')!, 4)
    expect(
      nativeChatSelectionText(
        setDocumentSelection(multiPara, 'First paragraph\n\nSecond paragraph\n\n'),
        root
      )
    ).toBe('First paragraph\n\nSecond paragraph')

    // Intentionally selected <br> inside a paragraph is preserved.
    const brP = root.querySelector('.br-line')!
    const brRange = document.createRange()
    brRange.setStart(firstText(brP), 0)
    brRange.setEnd(brP.lastChild!, 0)
    expect(nativeChatSelectionText(setDocumentSelection(brRange, 'first\n'), root)).toBe('first\n')

    // Code block with 1 real trailing \n + 2 overshoot newlines keeps only the 1 real \n.
    const preOnly = document.createElement('div')
    preOnly.innerHTML = `
      <pre style="white-space: pre"><code><span>const a = 1</span>\n</code></pre>
      <div style="user-select: none"><span>2:31 PM</span></div>
      <p class="after">Next</p>
    `
    document.body.append(preOnly)
    const preRange = document.createRange()
    preRange.setStart(firstText(preOnly.querySelector('span')!), 0)
    preRange.setEnd(firstText(preOnly.querySelector('.after')!), 0)
    expect(
      nativeChatSelectionText(setDocumentSelection(preRange, 'const a = 1\r\n\r\n\r\n'), preOnly)
    ).toBe('const a = 1\r\n')

    // Table row with trailing empty-cell tab keeps the tab and strips only the overshoot newlines.
    const tableRange = document.createRange()
    tableRange.setStart(firstText(root.querySelector('td')!), 0)
    tableRange.setEnd(after, 0)
    expect(nativeChatSelectionText(setDocumentSelection(tableRange, 'Cell\t\n\n'), root)).toBe(
      'Cell\t'
    )
  })

  it('ignores collapsible whitespace, closed <details> bodies, and respects visibility:visible children', () => {
    const root = document.createElement('div')
    root.innerHTML = `
      <ul>\n<li>Item one</li>\n</ul>
      <details><summary>Details</summary><pre style="white-space: pre">diag\n</pre></details>
      <div style="visibility: hidden"><pre style="visibility: visible; white-space: pre">shown\n</pre></div>
      <p class="after">Next</p>
    `
    document.body.append(root)

    const item = firstText(root.querySelector('li')!)
    const trailingDomNewline = root.querySelector('ul')!.lastChild!
    const ulRange = document.createRange()
    ulRange.setStart(item, 0)
    ulRange.setEnd(trailingDomNewline, 1)
    expect(nativeChatSelectionText(setDocumentSelection(ulRange, 'Item one\n\n'), root)).toBe(
      'Item one'
    )

    // Closed <details> body (<pre> or direct text) must not leak onto <summary>.
    const summaryText = firstText(root.querySelector('summary')!)
    const afterDetails = root.querySelector('details')!.nextElementSibling!
    const afterText = firstText(root.querySelector('.after')!)
    const detailsRange = document.createRange()
    detailsRange.setStart(summaryText, 0)
    detailsRange.setEnd(afterDetails, 0)
    expect(nativeChatSelectionText(setDocumentSelection(detailsRange, 'Details\n'), root)).toBe(
      'Details'
    )

    const directDetails = document.createElement('div')
    directDetails.innerHTML = `<details><summary>Summary</summary>diag</details><p class="n">Next</p>`
    document.body.append(directDetails)
    const directRange = document.createRange()
    directRange.setStart(firstText(directDetails.querySelector('summary')!), 0)
    directRange.setEnd(firstText(directDetails.querySelector('.n')!), 0)
    expect(
      nativeChatSelectionText(setDocumentSelection(directRange, 'Summary\n'), directDetails)
    ).toBe('Summary')

    // visibility:visible child beneath visibility:hidden keeps its authored preformatted newline.
    const shownPre = root.querySelector('div pre')!
    const shownRange = document.createRange()
    shownRange.setStart(firstText(shownPre), 0)
    shownRange.setEnd(afterText, 0)
    expect(nativeChatSelectionText(setDocumentSelection(shownRange, 'shown\n\n'), root)).toBe(
      'shown\n'
    )
  })

  it('cleans final-paragraph overshoot spilling onto a sibling outside the scroller, without touching real outside selections', () => {
    const wrapper = document.createElement('div')
    wrapper.innerHTML = `
      <div class="scroller"><p class="last">Last message</p></div>
      <div class="find-bar"><span>1 of 3</span></div>
    `
    document.body.append(wrapper)
    const scroller = wrapper.querySelector('.scroller')!
    const lastText = firstText(wrapper.querySelector('.last')!)
    const findText = firstText(wrapper.querySelector('.find-bar span')!)

    // Triple-click on last paragraph lands at offset 0 of the Find bar outside the scroller.
    const spill = document.createRange()
    spill.setStart(lastText, 0)
    spill.setEnd(findText, 0)
    expect(nativeChatSelectionText(setDocumentSelection(spill, 'Last message\n\n'), scroller)).toBe(
      'Last message'
    )

    // Selection that actually covers text outside the scroller is left untouched.
    const crossesOutside = document.createRange()
    crossesOutside.setStart(lastText, 0)
    crossesOutside.setEnd(findText, 3)
    expect(
      nativeChatSelectionText(setDocumentSelection(crossesOutside, 'Last message\n1 o\n'), scroller)
    ).toBe('Last message\n1 o\n')
  })

  it('does not pull an adjacent KaTeX formula into prose or mixed math selections, and excludes closed <details> bodies from math copy', () => {
    const root = document.createElement('div')
    root.innerHTML = `
      <p class="prose">Hello there</p>
      <p class="formula"><span data-math-source="$x^2$"><span class="katex"><span class="katex-mathml"><math><mi>x</mi></math></span><span class="katex-html"><span>x</span></span></span></span></p>
      <p class="mixed"><span data-math-source="$a$"><span class="katex-html">a</span></span> then </p>
      <p class="next-formula"><span data-math-source="$b$"><span class="katex"><span class="katex-mathml"><math><mi>b</mi></math></span><span class="katex-html"><span>b</span></span></span></span></p>
      <details><summary>Details</summary><p>hidden payload</p></details>
      <p class="tail">End</p>
    `
    document.body.append(root)

    // Triple-click prose ending at offset 0 of .katex-html (after clipped .katex-mathml).
    const proseText = firstText(root.querySelector('.prose')!)
    const katexVisualText = firstText(root.querySelector('.formula .katex-html span')!)
    const tripleClick = document.createRange()
    tripleClick.setStart(proseText, 0)
    tripleClick.setEnd(katexVisualText, 0)
    expect(
      nativeChatSelectionText(setDocumentSelection(tripleClick, 'Hello there\n\n'), root)
    ).toBe('Hello there')

    // Mixed selection `$a$ then ` ending at offset 0 of `$b$` must NOT emit `$b$`.
    const aSpan = root.querySelector('.mixed [data-math-source]')!
    const bVisualText = firstText(root.querySelector('.next-formula .katex-html span')!)
    const mixedRange = document.createRange()
    mixedRange.setStartBefore(aSpan)
    mixedRange.setEnd(bVisualText, 0)
    expect(nativeChatSelectionText(setDocumentSelection(mixedRange, 'a then\n\n'), root)).toBe(
      '$a$ then'
    )

    // Math selection spanning a closed <details> omits the collapsed body text.
    const detailsMathRange = document.createRange()
    detailsMathRange.setStartBefore(root.querySelector('.next-formula [data-math-source]')!)
    detailsMathRange.setEnd(firstText(root.querySelector('.tail')!), 3)
    const mathOut = nativeChatSelectionText(
      setDocumentSelection(detailsMathRange, 'b\n\nDetails\n\nEnd'),
      root
    )
    expect(mathOut).toContain('$b$')
    expect(mathOut).toContain('End')
    expect(mathOut).not.toContain('hidden payload')
  })

  it('on copy, clamps overshoot selections for native copy, falls back when clamping drops an authored break, extracts math TeX, and skips exact, multi-range, textarea, and outside-root copies', () => {
    const wrapper = document.createElement('div')
    wrapper.innerHTML = `
      <div class="scroller">
        <div class="bubble"><p>Hello world</p></div>
        <div style="user-select: none"><span>2:30 PM</span></div>
        <p class="next">Next</p>
        <pre class="code-trail" style="white-space: pre"><code>code\n</code></pre>
        <div style="user-select: none"><span>2:31 PM</span></div>
        <p class="math">Value <span data-math-source="$x^2$">x^2x2</span></p>
        <textarea>line1\n\n</textarea>
      </div>
      <p class="outside">Outside</p>
    `
    document.body.append(wrapper)

    const root = wrapper.querySelector('.scroller')!
    const userText = firstText(root.querySelector('.bubble p')!)
    const nextText = firstText(root.querySelector('.next')!)
    const outside = wrapper.querySelector('.outside')!

    // 1. Exact non-overshoot selection: untouched, not prevented, does not serialize selection.
    const exact = document.createRange()
    exact.setStart(userText, 0)
    exact.setEnd(userText, 5)
    const exactSel = setDocumentSelection(exact, 'Hello')
    const toStringSpy = vi.spyOn(exactSel, 'toString')
    let copy = makeCopyEvent(root.querySelector('.bubble p'))
    copyNativeChatSelection(copy.event, root)
    expect(copy.prevented).toBe(false)
    expect(toStringSpy).not.toHaveBeenCalled()
    expect(exactSel.getRangeAt(0).endContainer).toBe(userText)
    expect(exactSel.getRangeAt(0).endOffset).toBe(5)

    // 2. Non-math overshoot where clamped native text matches intended: clamps selection, does not preventDefault, and suppresses the same `selectionchange` event across multiple split-pane listeners.
    const overshoot = document.createRange()
    overshoot.setStart(userText, 0)
    overshoot.setEnd(nextText, 0)
    const clampedSel = setDocumentSelection(overshoot, () =>
      document.getSelection()?.getRangeAt(0).endContainer === userText
        ? 'Hello world'
        : 'Hello world\n\n'
    )
    copy = makeCopyEvent(root.querySelector('.bubble p'))
    copyNativeChatSelection(copy.event, root)
    expect(copy.prevented).toBe(false)
    expect(clampedSel.getRangeAt(0).startContainer).toBe(userText)
    expect(clampedSel.getRangeAt(0).startOffset).toBe(0)
    expect(clampedSel.getRangeAt(0).endContainer).toBe(userText)
    expect(clampedSel.getRangeAt(0).endOffset).toBe(userText.length)
    const clampEvent = new Event('selectionchange')
    expect(isSelectionChangeFromCopyClamp(document, clampEvent)).toBe(true)
    expect(isSelectionChangeFromCopyClamp(document, clampEvent)).toBe(true)
    expect(isSelectionChangeFromCopyClamp(document, new Event('selectionchange'))).toBe(false)

    // 3. Overshoot where clamping loses an authored trailing newline (`<pre>code\n</pre>`): preserves the authored newline on repeated copies, restores original endpoints, and clears fallback HTML so unselected secrets never leak.
    const codeText = firstText(root.querySelector('.code-trail code')!)
    const mathP = root.querySelector('.math')!
    const codeOvershoot = document.createRange()
    codeOvershoot.setStart(codeText, 0)
    codeOvershoot.setEnd(firstText(mathP), 0)
    const codeSel = setDocumentSelection(codeOvershoot, () =>
      document.getSelection()?.getRangeAt(0).endContainer === codeText ? 'code' : 'code\n\n'
    )
    for (let attempt = 0; attempt < 2; attempt += 1) {
      copy = makeCopyEvent(root.querySelector('.code-trail'))
      copyNativeChatSelection(copy.event, root)
      expect(copy.prevented).toBe(true)
      expect(copy.data.get('text/plain')).toBe('code\n')
      expect(copy.data.get('text/html')).toBe('')
      expect(codeSel.getRangeAt(0).endContainer).toBe(firstText(mathP))
    }

    // 4. Math selection keeps TeX extraction in both reader and copy even when ending outside the scroller at offset 0.
    const mathRange = document.createRange()
    mathRange.setStart(firstText(mathP), 0)
    mathRange.setEnd(firstText(outside), 0)
    expect(nativeChatSelectionText(setDocumentSelection(mathRange, 'Value x^2x2\n\n'), root)).toBe(
      'Value $x^2$'
    )
    setDocumentSelection(mathRange, 'Value x^2x2\n\n')
    copy = makeCopyEvent(mathP)
    copyNativeChatSelection(copy.event, root)
    expect(copy.prevented).toBe(true)
    expect(copy.data.get('text/plain')).toBe('Value $x^2$')

    // 5. Multi-range selection is not intercepted or clamped.
    const multiRange = document.createRange()
    multiRange.setStart(userText, 0)
    multiRange.setEnd(nextText, 0)
    const multiSel = setDocumentSelection(multiRange, 'Hello world\n\n', 2)
    copy = makeCopyEvent(root.querySelector('.bubble p'))
    copyNativeChatSelection(copy.event, root)
    expect(copy.prevented).toBe(false)
    expect(multiSel.getRangeAt(0).endContainer).toBe(nextText)

    // 6. Textarea target is not intercepted or clamped (with clean rangeCount = 1).
    const textareaOvershoot = document.createRange()
    textareaOvershoot.setStart(userText, 0)
    textareaOvershoot.setEnd(nextText, 0)
    const taSel = setDocumentSelection(textareaOvershoot, 'line1\n\n')
    copy = makeCopyEvent(root.querySelector('textarea'))
    copyNativeChatSelection(copy.event, root)
    expect(copy.prevented).toBe(false)
    expect(taSel.getRangeAt(0).endContainer).toBe(nextText)

    // 7. Selection outside transcript root is not intercepted or clamped (with clean rangeCount = 1).
    const outsideRange = document.createRange()
    outsideRange.setStart(firstText(outside), 0)
    outsideRange.setEnd(outside, 1)
    const outSel = setDocumentSelection(outsideRange, 'Outside\n\n')
    copy = makeCopyEvent(outside)
    copyNativeChatSelection(copy.event, root)
    expect(copy.prevented).toBe(false)
    expect(outSel.getRangeAt(0).endContainer).toBe(outside)
  })
})

describe('readNativeChatQuotableSelection', () => {
  it('clamps overshoot past the bottom edge of a quote source (lists, bold text, footer line) and past root', () => {
    const wrapper = document.createElement('div')
    wrapper.innerHTML = `
      <div class="scroller">
        <div class="assistant-row">
          <div data-native-chat-quote-source="">
            <ul><li>First item</li><li>Second item</li></ul>
            <p><strong>Дальше:</strong> выбери вариант 1</p>
          </div>
          <div class="meta"><span>20:19</span></div>
        </div>
        <div class="user-row"><p>Next user message</p></div>
      </div>
      <div class="composer"><span>Composer footer</span></div>
    `
    document.body.append(wrapper)

    const scroller = wrapper.querySelector<HTMLElement>('.scroller')!
    const quoteSource = wrapper.querySelector('[data-native-chat-quote-source]')!
    const strongText = firstText(wrapper.querySelector('strong')!)
    const firstLiText = firstText(wrapper.querySelector('li')!)
    const metaText = firstText(wrapper.querySelector('.meta span')!)
    const nextUserText = firstText(wrapper.querySelector('.user-row p')!)
    const composerText = firstText(wrapper.querySelector('.composer span')!)

    // Drag from the bold footer line slightly into the metadata/next message below the quote source.
    const overshootMeta = document.createRange()
    overshootMeta.setStart(strongText, 0)
    overshootMeta.setEnd(metaText, 5)
    setDocumentSelection(overshootMeta, 'Дальше: выбери вариант 1\n20:19')
    const metaResult = readNativeChatQuotableSelection(scroller)
    expect(metaResult?.text).toBe('Дальше: выбери вариант 1')
    expect(quoteSource.contains(metaResult!.range.commonAncestorContainer)).toBe(true)

    // Drag from a list item down past the bottom of the quote source into the next message.
    const overshootList = document.createRange()
    overshootList.setStart(firstLiText, 0)
    overshootList.setEnd(nextUserText, 4)
    setDocumentSelection(overshootList, 'First item\nSecond item\nДальше: выбери вариант 1\nNext')
    const listResult = readNativeChatQuotableSelection(scroller)
    expect(listResult?.text).toBe('- First item\n- Second item\nДальше: выбери вариант 1')

    // Drag past the bottom of the scroller root into the composer outside root.
    const overshootRoot = document.createRange()
    overshootRoot.setStart(strongText, 0)
    overshootRoot.setEnd(composerText, 8)
    setDocumentSelection(overshootRoot, 'Дальше: выбери вариант 1\nComposer')
    const rootResult = readNativeChatQuotableSelection(scroller)
    expect(rootResult?.text).toBe('Дальше: выбери вариант 1')
    expect(scroller.contains(rootResult!.range.commonAncestorContainer)).toBe(true)
  })

  it('leaves unselectable reply text and formulas out of an overshoot quote', () => {
    const scroller = document.createElement('div')
    scroller.innerHTML = `
      <div data-native-chat-quote-source="">
        <ul><li>List item</li></ul>
        <p style="user-select: none">Closing paragraph <span data-math-source="$x$">x</span></p>
      </div>
      <div class="meta"><span>20:19</span></div>
    `
    document.body.append(scroller)

    const overshoot = document.createRange()
    overshoot.setStart(firstText(scroller.querySelector('li')!), 0)
    overshoot.setEnd(firstText(scroller.querySelector('.meta span')!), 5)
    setDocumentSelection(overshoot, 'List item\n20:19')
    expect(readNativeChatQuotableSelection(scroller)?.text).toBe('List item')
  })

  it('does not quote a selection that ends in or crosses another reply', () => {
    const scroller = document.createElement('div')
    scroller.innerHTML = `
      <div data-native-chat-quote-source=""><p class="first">First reply</p></div>
      <div class="meta"><span>20:19</span></div>
      <div data-native-chat-quote-source=""><p class="second">Second reply</p></div>
      <div class="user-row"><p>Next prompt</p></div>
    `
    document.body.append(scroller)
    const firstReply = firstText(scroller.querySelector('.first')!)
    const secondReply = firstText(scroller.querySelector('.second')!)

    const acrossReplies = document.createRange()
    acrossReplies.setStart(firstReply, 0)
    acrossReplies.setEnd(secondReply, 6)
    setDocumentSelection(acrossReplies, 'First reply\n20:19\nSecond')
    expect(readNativeChatQuotableSelection(scroller)).toBeNull()

    const pastSecond = document.createRange()
    pastSecond.setStart(firstReply, 0)
    pastSecond.setEnd(firstText(scroller.querySelector('.user-row p')!), 4)
    setDocumentSelection(pastSecond, 'First reply\n20:19\nSecond reply\nNext')
    expect(readNativeChatQuotableSelection(scroller)).toBeNull()

    // Reaching the next reply without selecting any of its text is still an overshoot.
    const endsBeforeSecond = document.createRange()
    endsBeforeSecond.setStart(firstReply, 0)
    endsBeforeSecond.setEnd(secondReply, 0)
    setDocumentSelection(endsBeforeSecond, 'First reply\n20:19\n')
    expect(readNativeChatQuotableSelection(scroller)?.text).toBe('First reply')
  })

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
      '1. One\n\n   Two\n   Three\n\n   x\n\n   y\n2. Next'
    )

    const nestedFirst = '<ul><li><ul><li id="a">X</li></ul><p id="b">Tail</p></li></ul>'
    expect(quote(nestedFirst, '#a', '#b')).toBe('- - X\n  Tail')
  })
})

describe('insertNativeChatQuote', () => {
  const quote = '> part two\n\n'

  it('puts the quote on its own lines at the caret, with the caret right after it', () => {
    const draft = 'answer one\n\nanswer two'
    const caret = 'answer one\n\n'.length
    const next = insertNativeChatQuote(draft, quote, caret)
    expect(next.text).toBe('answer one\n\n> part two\n\nanswer two')
    expect(next.text.slice(next.caret)).toBe('answer two')
  })

  it('does not stack blank lines around the quote', () => {
    const next = insertNativeChatQuote('one  \n\n\n  two', quote, 'one  \n'.length)
    expect(next.text).toBe('one\n\n> part two\n\n  two')
  })

  it('puts the quote below a quoted line instead of splitting it', () => {
    const next = insertNativeChatQuote('> alpha beta\n\n/btw why?', quote, '> alpha'.length)
    expect(next.text).toBe('> alpha beta\n\n> part two\n\n/btw why?')
  })

  it('keeps the indentation left of the caret on the text after the quote', () => {
    const next = insertNativeChatQuote('Intro\n    code', quote, 'Intro\n    '.length)
    expect(next.text).toBe('Intro\n\n> part two\n\n    code')
    expect(insertNativeChatQuote('one two', quote, 'one '.length).text).toBe(
      'one\n\n> part two\n\ntwo'
    )
  })

  it.each([
    '/btw why?',
    '\n    /side why?',
    '> alpha\n>\n  > beta\n\n  /btw why?\n\n> gamma',
    '> alpha\r\n\r\n/side why?',
    '> alpha\u2028\u2028/btw'
  ])('keeps the side chat and the typed text at every caret of %j', (draft) => {
    const typed = (text: string) => text.replace(quote.trim(), '').replace(/\s/g, '')
    expect(parseNativeChatSideChatDraft(draft)).not.toBeNull()
    for (let caret = 0; caret <= draft.length; caret++) {
      const { text } = insertNativeChatQuote(draft, quote, caret)
      expect(parseNativeChatSideChatDraft(text), `caret ${caret}`).not.toBeNull()
      expect(typed(text), `caret ${caret}`).toBe(typed(draft))
    }
  })

  it('appends after the draft when the caret is at its end', () => {
    expect(insertNativeChatQuote('one\n', quote, 4).text).toBe('one\n\n> part two\n\n')
    expect(insertNativeChatQuote('', quote, 0)).toEqual({ text: quote, caret: quote.length })
  })
})
