// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { nativeChatCommandPreviewRef } from './native-chat-command-selection'
import {
  copyNativeChatSelection,
  isSelectionChangeFromCopyClamp,
  nativeChatSelectionText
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
  it('recovers the original shell text only for the whole selected command preview', () => {
    const command = `  printf "%s  %s" "left  side" "right side"\n  echo "A long command ending after the preview limit"  `
    const label = `printf "%s %s" "left side" "right side" echo "A long command ending after the p…`
    const root = document.createElement('div')
    const preview = document.createElement('span')
    preview.textContent = label
    root.append(label, ' then ', preview, ' · 1 failed')
    document.body.append(root)
    nativeChatCommandPreviewRef({ cmd: `/bin/zsh -lc '${command}'` })(preview)

    const selection = document.getSelection()!
    const text = firstText(preview)
    selection.setBaseAndExtent(text, 0, text, text.length)
    const whole = makeCopyEvent()
    copyNativeChatSelection(whole.event, root)
    expect(whole.data.get('text/plain')).toBe(command)
    expect(nativeChatSelectionText(selection, root)).toBe(command)

    selection.selectAllChildren(root)
    expect(nativeChatSelectionText(selection, root)).toBe(`${label} then ${command} · 1 failed`)

    selection.setBaseAndExtent(text, 0, text, 6)
    const partial = makeCopyEvent()
    copyNativeChatSelection(partial.event, root)
    expect(partial.prevented).toBe(false)
    expect(nativeChatSelectionText(selection, root)).toBe('printf')
  })

  it('never substitutes a space-joined argv for a shell command', () => {
    const root = document.createElement('div')
    const preview = document.createElement('span')
    const label = `printf %s two words ${'x'.repeat(59)}…`
    preview.textContent = label
    root.append(preview)
    document.body.append(root)
    nativeChatCommandPreviewRef({ command: ['printf', '%s', 'two words', 'x'.repeat(90)] })(preview)

    const selection = document.getSelection()!
    selection.selectAllChildren(preview)
    expect(nativeChatSelectionText(selection, root)).toBe(label)
  })

  it('keeps selected command fragments and TeX while omitting secrets from mixed selections', () => {
    const root = document.createElement('div')
    root.innerHTML = `
      <div><button><span>echo first</span></button></div>
      <div><button><span>echo hello</span></button></div>
      <span data-native-chat-secret>private</span><span data-math-source="$x$">xx</span>
    `
    document.body.append(root)
    const [first, second] = root.querySelectorAll<HTMLElement>('button span')
    nativeChatCommandPreviewRef({ command: `sh -lc "sh -lc 'echo  first'"` }, 'echo first')(first)
    nativeChatCommandPreviewRef({ command: 'echo hello' })(second)
    const selection = document.getSelection()!
    selection.selectAllChildren(root)
    expect(nativeChatSelectionText(selection, root)).toBe("sh -lc 'echo  first'\necho hello\n$x$")

    selection.setBaseAndExtent(firstText(first), 5, root, root.childNodes.length)
    const copy = makeCopyEvent()
    copyNativeChatSelection(copy.event, root)
    expect(copy.data.get('text/plain')).toBe('first\necho hello\n$x$')
    expect(copy.data.get('text/html')).toBe('')
    expect(nativeChatSelectionText(selection, root)).toBe('first\necho hello\n$x$')
  })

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
