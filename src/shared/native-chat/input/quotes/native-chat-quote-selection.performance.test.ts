// @vitest-environment happy-dom
// Perf contract (Issue #61346): chat selection and copy stay O(selected slice) on long transcripts without full-container scans, TreeWalker/toString on normal copy, or duplicate math checks on the same copy event.
import { afterEach, describe, expect, it, vi } from 'vitest'
import { copyMarkdownMathSelection } from '../../../markdown/markdown-math-selection'
import {
  copyNativeChatSelection,
  hasNativeChatSelectionInRoot,
  nativeChatSelectionText
} from './native-chat-quote-selection'

function firstText(element: Element): Text {
  const node = element.firstChild
  if (!(node instanceof Text)) {
    throw new Error('Expected element to start with a Text node')
  }
  return node
}

afterEach(() => {
  vi.restoreAllMocks()
  document.body.innerHTML = ''
  document.getSelection()?.removeAllRanges()
})

function buildLongTranscript(messageCount: number): {
  root: HTMLDivElement
  messages: HTMLDivElement[]
} {
  const root = document.createElement('div')
  const messages: HTMLDivElement[] = []
  for (let i = 0; i < messageCount; i += 1) {
    const msg = document.createElement('div')
    msg.className = 'msg'
    const markdown = document.createElement('div')
    markdown.className = 'markdown'
    const p1 = document.createElement('p')
    p1.textContent = `Message ${i} paragraph one`
    const p2 = document.createElement('p')
    p2.textContent = `Message ${i} paragraph two`
    markdown.append(p1, p2)
    if (i === messageCount - 20) {
      const secret = document.createElement('span')
      secret.setAttribute('data-native-chat-secret', '')
      secret.textContent = 'sk-unselected-secret'
      markdown.append(secret)
    }
    if (i === messageCount - 10) {
      const math = document.createElement('span')
      math.setAttribute('data-math-source', '$x^2$')
      math.textContent = 'x2'
      markdown.append(math)
    }
    msg.append(markdown)
    root.append(msg)
    messages.push(msg)
  }
  document.body.append(root)
  return { root, messages }
}

function selectRange(range: Range, serialized: string): Selection {
  const selection = document.getSelection()
  if (!selection) {
    throw new Error('Expected document.getSelection() to be available')
  }
  selection.removeAllRanges()
  selection.addRange(range)
  vi.spyOn(selection, 'toString').mockReturnValue(serialized)
  return selection
}

function makeCopyEvent(target: EventTarget, nativeEvent: Event) {
  let prevented = false
  return {
    event: {
      get defaultPrevented() {
        return prevented
      },
      target,
      nativeEvent,
      clipboardData: {
        setData: () => {}
      },
      preventDefault: () => {
        prevented = true
      }
    },
    get prevented() {
      return prevented
    }
  }
}

describe('native chat selection and copy perf contracts (Issue #61346)', () => {
  it('copyNativeChatSelection across 2 messages in a 200-message transcript does 0 toString(), 0 TreeWalker, and 0 root/unselected-sibling selector scans', () => {
    const { root, messages } = buildLongTranscript(200)
    const startText = firstText(messages[50].querySelector('p')!)
    const endText = firstText(messages[51].querySelectorAll('p')[1])

    const range = document.createRange()
    range.setStart(startText, 0)
    range.setEnd(endText, 10)
    const selection = selectRange(range, 'Message 50 paragraph one\n\nMessage 51')

    const toStringSpy = vi.spyOn(selection, 'toString')
    const treeWalkerSpy = vi.spyOn(document, 'createTreeWalker')
    const rootQuerySpy = vi.spyOn(root, 'querySelector')
    const rootQueryAllSpy = vi.spyOn(root, 'querySelectorAll')

    const unselectedIndices = [0, 49, 52, 180, 190, 199]
    const unselectedSpies = unselectedIndices.flatMap((idx) => [
      vi.spyOn(messages[idx], 'querySelector'),
      vi.spyOn(messages[idx], 'querySelectorAll')
    ])

    const copy = makeCopyEvent(messages[50], new Event('copy'))
    copyNativeChatSelection(copy.event, root)

    expect(copy.prevented).toBe(false)
    expect(toStringSpy).toHaveBeenCalledTimes(0)
    expect(treeWalkerSpy).toHaveBeenCalledTimes(0)
    expect(rootQuerySpy).toHaveBeenCalledTimes(0)
    expect(rootQueryAllSpy).toHaveBeenCalledTimes(0)
    for (const spy of unselectedSpies) {
      expect(spy).toHaveBeenCalledTimes(0)
    }
  })

  it('nativeChatSelectionText across 2 messages in a 200-message transcript never scans root or unselected siblings', () => {
    const { root, messages } = buildLongTranscript(200)
    const startText = firstText(messages[50].querySelector('p')!)
    const endText = firstText(messages[51].querySelectorAll('p')[1])

    const range = document.createRange()
    range.setStart(startText, 0)
    range.setEnd(endText, 10)
    const selection = selectRange(range, 'Message 50 paragraph one\n\nMessage 51')

    const selectedMessages = new Set<Node>([messages[50], messages[51]])
    const rootQuerySpy = vi.spyOn(root, 'querySelector')
    const rootQueryAllSpy = vi.spyOn(root, 'querySelectorAll')
    const protoQuerySpy = vi.spyOn(Element.prototype, 'querySelector')
    const protoQueryAllSpy = vi.spyOn(Element.prototype, 'querySelectorAll')

    const text = nativeChatSelectionText(selection, root)
    expect(text).toBe('Message 50 paragraph one\n\nMessage 51')
    expect(rootQuerySpy).toHaveBeenCalledTimes(0)
    expect(rootQueryAllSpy).toHaveBeenCalledTimes(0)

    const isUnselectedTarget = (target: unknown): boolean =>
      target instanceof Element &&
      (target === root ||
        (!selectedMessages.has(target) &&
          !messages[50].contains(target) &&
          !messages[51].contains(target)))
    const unselectedQueryCalls =
      protoQuerySpy.mock.contexts.filter(isUnselectedTarget).length +
      protoQueryAllSpy.mock.contexts.filter(isUnselectedTarget).length
    expect(unselectedQueryCalls).toBe(0)
  })

  it('copyNativeChatSelection after copyMarkdownMathSelection on the same native copy event does not re-scan formulas', () => {
    const { root, messages } = buildLongTranscript(200)
    const markdown = messages[50].querySelector('.markdown')!
    const p1 = firstText(markdown.querySelectorAll('p')[0])
    const p2 = firstText(markdown.querySelectorAll('p')[1])

    const range = document.createRange()
    range.setStart(p1, 0)
    range.setEnd(p2, 10)
    const selection = selectRange(range, 'Message 50 paragraph one\n\nMessage 50')

    const nativeCopy = new Event('copy')
    const innerCopy = makeCopyEvent(markdown, nativeCopy)
    const outerCopy = makeCopyEvent(markdown, nativeCopy)

    copyMarkdownMathSelection(innerCopy.event, markdown)
    expect(innerCopy.prevented).toBe(false)

    // Track any formula rescans during the outer transcript onCopy handler.
    const closestSpy = vi.spyOn(Element.prototype, 'closest')
    const querySelectorSpy = vi.spyOn(Element.prototype, 'querySelector')
    const querySelectorAllSpy = vi.spyOn(Element.prototype, 'querySelectorAll')
    const toStringSpy = vi.spyOn(selection, 'toString')
    const treeWalkerSpy = vi.spyOn(document, 'createTreeWalker')

    copyNativeChatSelection(outerCopy.event, root)

    const mathClosestCalls = closestSpy.mock.calls.filter(
      ([selector]) => selector === '[data-math-source]'
    ).length
    expect(outerCopy.prevented).toBe(false)
    expect(mathClosestCalls).toBe(0)
    expect(querySelectorSpy).toHaveBeenCalledTimes(0)
    expect(querySelectorAllSpy).toHaveBeenCalledTimes(0)
    expect(toStringSpy).toHaveBeenCalledTimes(0)
    expect(treeWalkerSpy).toHaveBeenCalledTimes(0)
  })

  it('hasNativeChatSelectionInRoot across 2 messages in a 200-message transcript does 0 toString(), 0 TreeWalker, and 0 selector scans', () => {
    const { root, messages } = buildLongTranscript(200)
    const startText = firstText(messages[50].querySelector('p')!)
    const endText = firstText(messages[51].querySelectorAll('p')[1])

    const range = document.createRange()
    range.setStart(startText, 0)
    range.setEnd(endText, 10)
    const selection = selectRange(range, 'Message 50 paragraph one\n\nMessage 51')

    const toStringSpy = vi.spyOn(selection, 'toString')
    const treeWalkerSpy = vi.spyOn(document, 'createTreeWalker')
    const querySelectorSpy = vi.spyOn(Element.prototype, 'querySelector')
    const querySelectorAllSpy = vi.spyOn(Element.prototype, 'querySelectorAll')

    expect(hasNativeChatSelectionInRoot(root, selection)).toBe(true)
    expect(toStringSpy).toHaveBeenCalledTimes(0)
    expect(treeWalkerSpy).toHaveBeenCalledTimes(0)
    expect(querySelectorSpy).toHaveBeenCalledTimes(0)
    expect(querySelectorAllSpy).toHaveBeenCalledTimes(0)
  })
})
