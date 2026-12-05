import type { Element, Nodes } from 'hast'
import { fromHtml } from 'hast-util-from-html'
import { defaultUrlTransform } from 'react-markdown'
import remarkParse from 'remark-parse'
import remarkRehype from 'remark-rehype'
import { unified } from 'unified'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { chatMarkdownRemarkPlugins, commentMarkdownRehypePlugins } from './chat-markdown-pipeline'
import {
  LINEAR_PARSE_MIN_CHARS,
  applyMarkdownUrlTransform,
  createLinearMarkdownSanitizer,
  markdownLinearHast,
  sanitizeLinearMarkdownHast
} from './markdown-linear-parse'
import { splitMarkdownLinearBlocks } from './markdown-stream-block-split'
import { NATIVE_CHAT_FIND_SEGMENT_BREAK } from '../native-chat/find/native-chat-find-match-count'
import { nativeChatFindText } from '../native-chat/find/native-chat-find-text'
import { linkNativeChatFilePaths } from '../native-chat/file-access/native-chat-file-link-tree'
import { readGitHubCalloutKind } from '../github/markdown/github-callouts'

function collectHastText(node: Nodes, out: string[] = [], inCode = false): string[] {
  if (node.type === 'text') {
    if (inCode) {
      out[out.length - 1] += node.value
    } else if (node.value.trim()) {
      out.push(node.value)
    }
    return out
  }
  if (node.type !== 'element' && node.type !== 'root') {
    return out
  }
  const opensCode = !inCode && node.type === 'element' && node.tagName === 'code'
  if (opensCode) {
    out.push('')
  }
  for (const child of node.children) {
    collectHastText(child, out, inCode || opensCode)
  }
  return out
}

function collectElements(node: Nodes, out: Element[] = []): Element[] {
  if (node.type === 'element') {
    out.push(node)
  }
  if ('children' in node) {
    for (const child of node.children) {
      collectElements(child, out)
    }
  }
  return out
}

function makeOversizedParagraph(prefix: string): string {
  const filler = 'word '.repeat(Math.ceil((LINEAR_PARSE_MIN_CHARS + 200) / 5))
  return `${prefix} ${filler}`
}

afterEach(() => {
  vi.unstubAllGlobals()
  vi.resetModules()
})

describe('markdown linear parser invariants', () => {
  // Runs first so @pierre/words/no-math has neither decoded base64 WASM nor compiled a Module yet.
  it('defers base64 WASM decoding until first render and falls back when WebAssembly compilation is disallowed', async () => {
    vi.resetModules()
    const atobSpy = vi.spyOn(globalThis, 'atob')
    const RealWebAssembly = globalThis.WebAssembly
    vi.stubGlobal('WebAssembly', {
      ...RealWebAssembly,
      CompileError: RealWebAssembly.CompileError,
      LinkError: RealWebAssembly.LinkError,
      Module: function BlockedWebAssemblyModule() {
        throw new RealWebAssembly.CompileError('WebAssembly compilation disallowed')
      }
    })

    const { markdownLinearHast: linearHastWithBlockedWasm } =
      await import('./markdown-linear-parse')
    expect(atobSpy).toHaveBeenCalledTimes(0)

    const tree = linearHastWithBlockedWasm('<script>alert(1)</script>\nline 2 & more')
    expect(atobSpy).toHaveBeenCalledTimes(1)
    const elements = collectElements(tree)

    expect(elements.map((el) => el.tagName)).toEqual(['p', 'br'])
    const paragraph = tree.children[0]
    expect(paragraph?.type).toBe('element')
    expect(paragraph?.type === 'element' ? paragraph.children : []).toEqual([
      { type: 'text', value: '<script>alert(1)</script>' },
      { type: 'element', tagName: 'br', properties: {}, children: [] },
      { type: 'text', value: 'line 2 & more' }
    ])

    // Subsequent calls reuse the cached decoded bytes without re-running atob().
    vi.unstubAllGlobals()
    expect(markdownLinearHast('**ok**').children.length).toBeGreaterThan(0)
    expect(atobSpy).toHaveBeenCalledTimes(1)
    atobSpy.mockRestore()
  })

  it('matches host Find text with sanitized rendered hast text for blocks over 4,000 chars', async () => {
    const oversized = `${makeOversizedParagraph('**Alpha** `beta()` and [Gamma](https://example.com)')}\n- item one\n- item two`
    expect(oversized.length).toBeGreaterThan(LINEAR_PARSE_MIN_CHARS)

    const sanitized = sanitizeLinearMarkdownHast(markdownLinearHast(oversized))
    const renderedText = collectHastText(sanitized).join(NATIVE_CHAT_FIND_SEGMENT_BREAK)

    expect(await nativeChatFindText(oversized)).toBe(renderedText)
    expect(renderedText).toContain('Alpha')
    expect(renderedText).toContain('beta()')
    expect(renderedText).toContain('Gamma')
    expect(renderedText).toContain('item two')
  })

  it('strips XSS payloads inside blocks over 4,000 chars while keeping allowed HTML', () => {
    const payload = makeOversizedParagraph(
      '<script>alert(1)</script> [bad](javascript:alert(1)) ' +
        '<img src="https://example.com/a.png" onerror="alert(1)"> ' +
        '<a href="javascript:alert(2)" onclick="alert(3)">link</a> ' +
        '<details open><summary>More</summary>Safe body</details>'
    )
    expect(payload.length).toBeGreaterThan(LINEAR_PARSE_MIN_CHARS)

    const tree = sanitizeLinearMarkdownHast(markdownLinearHast(payload))
    applyMarkdownUrlTransform(tree, (url) => defaultUrlTransform(url))
    const elements = collectElements(tree)

    expect(elements.some((el) => el.tagName === 'script')).toBe(false)
    for (const el of elements) {
      for (const [key, value] of Object.entries(el.properties)) {
        expect(key.toLowerCase().startsWith('on')).toBe(false)
        if (key === 'href' || key === 'src') {
          expect(String(value).toLowerCase()).not.toContain('javascript:')
        }
      }
    }
    expect(elements.some((el) => el.tagName === 'details')).toBe(true)
    expect(elements.some((el) => el.tagName === 'summary')).toBe(true)
    const img = elements.find((el) => el.tagName === 'img')
    expect(img?.properties.src).toBe('https://example.com/a.png')
    expect(img?.properties.onError).toBeUndefined()
  })

  it('fails closed when callers pass empty or non-sanitizing rehype plugin lists and transforms xLinkHref', () => {
    const payload = makeOversizedParagraph(
      '<script>alert(1)</script> <img src="https://example.com/a.png" onerror="alert(1)"> [bad](javascript:alert(1))'
    )

    for (const plugins of [[], [() => {}]]) {
      const sanitize = createLinearMarkdownSanitizer(plugins)
      const elements = collectElements(sanitize(markdownLinearHast(payload)))
      expect(elements.some((el) => el.tagName === 'script')).toBe(false)
      for (const el of elements) {
        for (const [key, value] of Object.entries(el.properties)) {
          expect(key.toLowerCase().startsWith('on')).toBe(false)
          if (key === 'href' || key === 'src') {
            expect(String(value).toLowerCase()).not.toContain('javascript:')
          }
        }
      }
    }

    const svgTree = fromHtml('<svg><a xlink:href="javascript:alert(1)">x</a></svg>', {
      fragment: true
    })
    applyMarkdownUrlTransform(svgTree, (url) => defaultUrlTransform(url))
    const svgAnchor = collectElements(svgTree).find((el) => el.tagName === 'a')
    expect(svgAnchor?.properties.xLinkHref).toBe('')
  })

  it('splits after 1-3 space indented fenced code blocks instead of merging the rest of the document', () => {
    const bodyAtCol0 = ' ```js\nconst a = 1;\n ```\n\nParagraph 2\n\nParagraph 3'
    expect(splitMarkdownLinearBlocks(bodyAtCol0).map((b) => b.text.trim())).toEqual([
      '```js\nconst a = 1;\n ```',
      'Paragraph 2',
      'Paragraph 3'
    ])

    const closingAtCol0 = '   ```js\n   const a = 1;\n```\n\nParagraph 2\n\nParagraph 3'
    expect(splitMarkdownLinearBlocks(closingAtCol0).map((b) => b.text.trim())).toEqual([
      '```js\n   const a = 1;\n```',
      'Paragraph 2',
      'Paragraph 3'
    ])
  })

  it('splits >4,000-char replies cleanly across fenced JSX, fenced regex/defs, and display math', async () => {
    const blocks = [
      'Range 1~2 stays literal and ~~struck~~ strikes; inline math $x^2$, Vec<T>, and src/app.ts.',
      '> [!NOTE]\n> Callout note body',
      '```tsx\n<div>Hello</div>\nconst re = /[^a-z]/g\n[key]: https://example.com\n```',
      '$$\nE = mc^2\n\na + b\n$$',
      ...Array.from({ length: 12 }, (_, index) => `Paragraph ${index}: ${'alpha '.repeat(60)}`)
    ]
    const reply = blocks.join('\n\n')
    expect(reply.length).toBeGreaterThan(LINEAR_PARSE_MIN_CHARS)

    const split = splitMarkdownLinearBlocks(reply)
    expect(split.length).toBe(blocks.length)
    expect(split.every((block) => block.text.length <= LINEAR_PARSE_MIN_CHARS)).toBe(true)

    const findText = await nativeChatFindText(reply)
    expect(findText).toContain('Range 1~2 stays literal and')
    expect(findText).toContain('Vec<T>')
    expect(findText).toContain('struck')
    expect(findText).not.toContain('x^2')
    expect(findText).not.toContain('mc^2')
    expect(findText).toContain('Callout note body')

    // Confirm remark transforms (callouts + file links) stay active on each <=4,000-char block.
    const processor = unified()
      .use(remarkParse)
      .use(chatMarkdownRemarkPlugins)
      .use(
        () => (tree) =>
          linkNativeChatFilePaths(tree, (link) => link.pathText === 'src/app.ts', false)
      )
      .use(remarkRehype, { allowDangerousHtml: true })
      .use(commentMarkdownRehypePlugins)

    const firstTree = processor.runSync(processor.parse(split[0].text), split[0].text)
    const firstElements = collectElements(firstTree)
    expect(firstElements.some((el) => el.tagName === 'del')).toBe(true)
    expect(
      firstElements.some(
        (el) => el.tagName === 'a' && String(el.properties.href).includes('src%2Fapp.ts')
      )
    ).toBe(true)

    const calloutTree = processor.runSync(processor.parse(split[1].text), split[1].text)
    const blockquote = collectElements(calloutTree).find((el) => el.tagName === 'blockquote')
    expect(readGitHubCalloutKind(blockquote?.properties.dataCallout)).toBe('note')
  })
})
