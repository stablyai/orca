// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { copyMarkdownMathSelection } from '../../../markdown/markdown-math-selection'
import {
  copyNativeChatSelection,
  hasNativeChatSelectionInRoot,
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

function lastText(element: Element): Text {
  const node = element.lastChild
  if (!(node instanceof Text)) {
    throw new Error('Expected element to end with a Text node')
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

function makeCopyEvent(target?: EventTarget | null, nativeEvent?: Event) {
  const data = new Map<string, string>()
  let prevented = false
  return {
    event: {
      get defaultPrevented() {
        return prevented
      },
      target: target ?? null,
      nativeEvent,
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

  it('leaves normal multi-message copy untouched while still clamping closed-<details> overshoot', () => {
    const root = document.createElement('div')
    root.innerHTML = `
      <div class="msg-1"><p>First message body</p><p>Second paragraph</p></div>
      <div class="msg-2"><p>Third paragraph</p></div>
      <details><summary>Summary</summary><p class="hidden-body">Hidden details body</p></details>
    `
    document.body.append(root)

    const p1 = firstText(root.querySelector('.msg-1 p')!)
    const p3 = firstText(root.querySelector('.msg-2 p')!)
    const crossRange = document.createRange()
    crossRange.setStart(p1, 6)
    crossRange.setEnd(p3, 5)
    const sel = setDocumentSelection(crossRange, 'message body\n\nSecond paragraph\n\nThird')
    const copy = makeCopyEvent(root.querySelector('.msg-1'))
    copyNativeChatSelection(copy.event, root)
    expect(copy.prevented).toBe(false)
    expect(sel.getRangeAt(0).startContainer).toBe(p1)
    expect(sel.getRangeAt(0).startOffset).toBe(6)
    expect(sel.getRangeAt(0).endContainer).toBe(p3)
    expect(sel.getRangeAt(0).endOffset).toBe(5)

    // Selection ending inside a closed <details> body must NOT take the fast path and must clamp back to <summary>.
    const summaryText = firstText(root.querySelector('summary')!)
    const hiddenBodyText = firstText(root.querySelector('.hidden-body')!)
    const detailsOvershoot = document.createRange()
    detailsOvershoot.setStart(summaryText, 0)
    detailsOvershoot.setEnd(hiddenBodyText, 6)
    const detailsSel = setDocumentSelection(detailsOvershoot, () =>
      document.getSelection()?.getRangeAt(0).endContainer === summaryText ? 'Summary' : 'Summary\n'
    )
    const detailsCopy = makeCopyEvent(root.querySelector('summary'))
    copyNativeChatSelection(detailsCopy.event, root)
    expect(detailsCopy.prevented).toBe(false)
    expect(detailsSel.getRangeAt(0).endContainer).toBe(summaryText)
    expect(detailsSel.getRangeAt(0).endOffset).toBe(summaryText.length)
  })

  it('strips secrets inside the selected range without letting unselected sibling secrets affect other messages', () => {
    const root = document.createElement('div')
    root.innerHTML = `
      <div class="msg-1"><p>Clean message one</p></div>
      <div class="msg-2"><p>Prefix <span data-native-chat-secret>sk-live-secret</span> suffix</p></div>
      <div class="msg-3"><p>Clean message three</p></div>
    `
    document.body.append(root)

    const msg1Text = firstText(root.querySelector('.msg-1 p')!)
    const secretSpan = root.querySelector('[data-native-chat-secret]')!
    const secretText = firstText(secretSpan)
    const msg2P = root.querySelector('.msg-2 p')!
    const msg2Tail = lastText(msg2P)
    const msg3Text = firstText(root.querySelector('.msg-3 p')!)

    // Wholly inside a secret -> empty string.
    const insideSecret = document.createRange()
    insideSecret.setStart(secretText, 0)
    insideSecret.setEnd(secretText, secretText.length)
    expect(
      nativeChatSelectionText(setDocumentSelection(insideSecret, 'sk-live-secret'), root)
    ).toBe('')

    // Spanning across a secret -> secret omitted, surrounding visible text kept.
    const acrossSecret = document.createRange()
    acrossSecret.setStart(firstText(msg2P), 0)
    acrossSecret.setEnd(msg2Tail, msg2Tail.length)
    expect(
      nativeChatSelectionText(
        setDocumentSelection(acrossSecret, 'Prefix sk-live-secret suffix'),
        root
      )
    ).toBe('Prefix suffix')

    // Unselected sibling message containing a secret does not affect selecting clean messages.
    const cleanOnly = document.createRange()
    cleanOnly.setStart(msg1Text, 0)
    cleanOnly.setEnd(msg1Text, msg1Text.length)
    expect(
      nativeChatSelectionText(setDocumentSelection(cleanOnly, 'Clean message one'), root)
    ).toBe('Clean message one')

    const msg3Only = document.createRange()
    msg3Only.setStart(msg3Text, 0)
    msg3Only.setEnd(msg3Text, msg3Text.length)
    expect(
      nativeChatSelectionText(setDocumentSelection(msg3Only, 'Clean message three'), root)
    ).toBe('Clean message three')
  })

  it('deduplicates inner copyMarkdownMathSelection and outer copyNativeChatSelection on the same native copy event without breaking math or overshoot', () => {
    const root = document.createElement('div')
    root.innerHTML = `
      <div class="markdown">
        <p class="plain">Hello plain</p>
        <p class="next">Next line</p>
        <p class="math">See <span data-math-source="$x^2$">x2</span></p>
      </div>
    `
    document.body.append(root)

    const markdown = root.querySelector('.markdown')!
    const plainText = firstText(root.querySelector('.plain')!)
    const nextText = firstText(root.querySelector('.next')!)

    // Plain selection with overshoot: inner markdown copy finds no math, outer transcript copy still clamps overshoot.
    const overshoot = document.createRange()
    overshoot.setStart(plainText, 0)
    overshoot.setEnd(nextText, 0)
    const sel = setDocumentSelection(overshoot, () =>
      document.getSelection()?.getRangeAt(0).endContainer === plainText
        ? 'Hello plain'
        : 'Hello plain\n\n'
    )
    const nativeCopy = new Event('copy')
    const innerCopy = makeCopyEvent(root.querySelector('.plain'), nativeCopy)
    const outerCopy = makeCopyEvent(root.querySelector('.plain'), nativeCopy)
    copyMarkdownMathSelection(innerCopy.event, markdown)
    expect(innerCopy.prevented).toBe(false)
    copyNativeChatSelection(outerCopy.event, root)
    expect(outerCopy.prevented).toBe(false)
    expect(sel.getRangeAt(0).endContainer).toBe(plainText)
    expect(sel.getRangeAt(0).endOffset).toBe(plainText.length)

    // Math selection: inner markdown copy extracts TeX and prevents default, outer transcript copy exits early.
    const mathP = root.querySelector('.math')!
    const mathRange = document.createRange()
    mathRange.setStart(firstText(mathP), 0)
    mathRange.setEndAfter(mathP.querySelector('[data-math-source]')!)
    setDocumentSelection(mathRange, 'See x2')
    const mathCopy = makeCopyEvent(mathP, new Event('copy'))
    copyMarkdownMathSelection(mathCopy.event, markdown)
    expect(mathCopy.prevented).toBe(true)
    expect(mathCopy.data.get('text/plain')).toBe('See $x^2$')
    copyNativeChatSelection(mathCopy.event, root)
    expect(mathCopy.data.get('text/plain')).toBe('See $x^2$')
  })

  it('hasNativeChatSelectionInRoot handles in-root, overshoot, outside, collapsed, and shadow selections, and readNativeChatQuotableSelection preserves untrimmed rawText', () => {
    const wrapper = document.createElement('div')
    wrapper.innerHTML = `
      <div class="scroller">
        <div data-native-chat-quote-source>
          <p class="first">Alpha</p>
          <pre class="code" style="white-space: pre">  indented line</pre>
          <div class="shadow-in-root"></div>
        </div>
        <p class="last">Omega</p>
      </div>
      <div class="outside">
        <p>Outside text</p>
        <div class="shadow-outside"></div>
      </div>
    `
    document.body.append(wrapper)

    const root = wrapper.querySelector('.scroller')
    if (!(root instanceof HTMLElement)) {
      throw new Error('Expected .scroller to be an HTMLElement')
    }
    const first = firstText(wrapper.querySelector('.first')!)
    const code = firstText(wrapper.querySelector('.code')!)
    const last = firstText(wrapper.querySelector('.last')!)
    const outside = firstText(wrapper.querySelector('.outside p')!)

    // Null or collapsed -> false.
    expect(hasNativeChatSelectionInRoot(root, null)).toBe(false)
    const collapsed = document.createRange()
    collapsed.setStart(first, 2)
    collapsed.setEnd(first, 2)
    const collapsedSel = setDocumentSelection(collapsed, '')
    expect(hasNativeChatSelectionInRoot(root, collapsedSel)).toBe(false)

    // Normal in-root selection -> true.
    const inRoot = document.createRange()
    inRoot.setStart(first, 0)
    inRoot.setEnd(last, 5)
    const inRootSel = setDocumentSelection(inRoot, 'Alpha\n\nOmega')
    expect(hasNativeChatSelectionInRoot(root, inRootSel)).toBe(true)

    // readNativeChatQuotableSelection preserves leading indentation in rawText while trimming text.
    const codeRange = document.createRange()
    codeRange.setStart(code, 0)
    codeRange.setEnd(code, code.length)
    setDocumentSelection(codeRange, '  indented line')
    const quotable = readNativeChatQuotableSelection(root)
    expect(quotable?.text).toBe('indented line')
    expect(quotable?.rawText).toBe('  indented line')

    // Final-paragraph overshoot onto offset 0 outside root -> true.
    const overshoot = document.createRange()
    overshoot.setStart(last, 0)
    overshoot.setEnd(outside, 0)
    expect(hasNativeChatSelectionInRoot(root, setDocumentSelection(overshoot, 'Omega\n\n'))).toBe(
      true
    )

    // Selection covering visible outside text -> false.
    const crossesOutside = document.createRange()
    crossesOutside.setStart(last, 0)
    crossesOutside.setEnd(outside, 4)
    expect(
      hasNativeChatSelectionInRoot(root, setDocumentSelection(crossesOutside, 'Omega\nOuts'))
    ).toBe(false)

    // Selection wholly outside root -> false.
    const outsideOnly = document.createRange()
    outsideOnly.setStart(outside, 0)
    outsideOnly.setEnd(outside, 7)
    expect(hasNativeChatSelectionInRoot(root, setDocumentSelection(outsideOnly, 'Outside'))).toBe(
      false
    )

    // Open shadow-root selection inside root -> true (and preserves rawText on readNativeChatQuotableSelection).
    const inRootShadowHost = wrapper.querySelector('.shadow-in-root')!
    const inRootShadow = inRootShadowHost.attachShadow({ mode: 'open' })
    const inRootShadowP = document.createElement('p')
    inRootShadowP.textContent = '  shadow line'
    inRootShadow.append(inRootShadowP)
    const inRootShadowText = firstText(inRootShadowP)

    const shadowCollapsed = document.createRange()
    shadowCollapsed.setStart(inRootShadowHost, 0)
    shadowCollapsed.setEnd(inRootShadowHost, 0)
    const shadowSel = setDocumentSelection(shadowCollapsed, '  shadow line')
    const prevGetComposedRanges = Object.getOwnPropertyDescriptor(shadowSel, 'getComposedRanges')
    try {
      Object.defineProperty(shadowSel, 'getComposedRanges', {
        configurable: true,
        value: () => [
          {
            collapsed: false,
            startContainer: inRootShadowText,
            startOffset: 0,
            endContainer: inRootShadowText,
            endOffset: inRootShadowText.length
          }
        ]
      })
      expect(hasNativeChatSelectionInRoot(root, shadowSel)).toBe(true)
      const shadowQuotable = readNativeChatQuotableSelection(root)
      expect(shadowQuotable?.text).toBe('shadow line')
      expect(shadowQuotable?.rawText).toBe('  shadow line')

      // Open shadow-root selection hosted outside root -> false.
      const outsideShadowHost = wrapper.querySelector('.shadow-outside')!
      const outsideShadow = outsideShadowHost.attachShadow({ mode: 'open' })
      const outsideShadowP = document.createElement('p')
      outsideShadowP.textContent = 'outside shadow'
      outsideShadow.append(outsideShadowP)
      const outsideShadowText = firstText(outsideShadowP)

      const outsideShadowCollapsed = document.createRange()
      outsideShadowCollapsed.setStart(outsideShadowHost, 0)
      outsideShadowCollapsed.setEnd(outsideShadowHost, 0)
      const outsideShadowSel = setDocumentSelection(outsideShadowCollapsed, 'outside shadow')
      Object.defineProperty(outsideShadowSel, 'getComposedRanges', {
        configurable: true,
        value: () => [
          {
            collapsed: false,
            startContainer: outsideShadowText,
            startOffset: 0,
            endContainer: outsideShadowText,
            endOffset: outsideShadowText.length
          }
        ]
      })
      expect(hasNativeChatSelectionInRoot(root, outsideShadowSel)).toBe(false)
    } finally {
      if (prevGetComposedRanges) {
        Object.defineProperty(shadowSel, 'getComposedRanges', prevGetComposedRanges)
      } else {
        Reflect.deleteProperty(shadowSel, 'getComposedRanges')
      }
    }
  })
})
