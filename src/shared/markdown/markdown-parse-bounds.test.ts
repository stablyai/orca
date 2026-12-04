import remarkParse from 'remark-parse'
import remarkRehype from 'remark-rehype'
import { unified } from 'unified'
import type { Nodes as MdastNodes } from 'mdast'
import type { Nodes as HastNodes } from 'hast'
import { describe, expect, it } from 'vitest'
import { nativeChatFindText } from '../native-chat/find/native-chat-find-text'
import { chatMarkdownRemarkPlugins, commentMarkdownRehypePlugins } from './chat-markdown-pipeline'
import { boundUnclosedHtmlComments } from './markdown-html-comment-guard'
import { MARKDOWN_LITERAL_TEXT_CLASS } from './markdown-parse-bounds'

const mdastProcessor = unified().use(remarkParse).use(chatMarkdownRemarkPlugins)
const hastProcessor = unified()
  .use(remarkParse)
  .use(chatMarkdownRemarkPlugins)
  .use(remarkRehype, { allowDangerousHtml: true })
  .use(commentMarkdownRehypePlugins)

function countMdastType(node: MdastNodes, type: string): number {
  let count = String(node.type) === type ? 1 : 0
  if ('children' in node) {
    for (const child of node.children) {
      count += countMdastType(child, type)
    }
  }
  return count
}

function maxNestingDepth(node: MdastNodes, types: ReadonlySet<string>, depth = 0): number {
  const next = types.has(node.type) ? depth + 1 : depth
  if (!('children' in node)) {
    return next
  }
  let max = next
  for (const child of node.children) {
    max = Math.max(max, maxNestingDepth(child, types, next))
  }
  return max
}

function hasUnsafeElement(node: HastNodes): boolean {
  if (node.type === 'element') {
    if (node.tagName === 'script' || 'onerror' in node.properties) {
      return true
    }
    return node.children.some(hasUnsafeElement)
  }
  return 'children' in node && node.children.some(hasUnsafeElement)
}

describe('Markdown parse bounds at the block-to-inline boundary', () => {
  it('guards tab-expanded nested lists and tab-indented code fences without bypassing CommonMark', () => {
    const payload = '[a]('.repeat(2_000)
    const tabList = `-\t- foo\n\n        ${payload}`
    const tabListTree = mdastProcessor.parse(tabList)
    expect(countMdastType(tabListTree, 'list')).toBe(2)
    expect(countMdastType(tabListTree, 'markdownLiteralText')).toBe(1)
    expect(nativeChatFindText(tabList).split('\0')).toContain(payload)

    const tabQuote = `>\t  \`\`\`\n> ${payload}`
    const tabQuoteTree = mdastProcessor.parse(tabQuote)
    expect(countMdastType(tabQuoteTree, 'code')).toBe(1)
    expect(countMdastType(tabQuoteTree, 'markdownLiteralText')).toBe(1)
    expect(nativeChatFindText(tabQuote).split('\0')).toContain(payload)
  })

  it('guards prose after a closed fence inside a quoted list item', () => {
    const payload = '[a]('.repeat(2_000)
    const source = `- > \`\`\`\n  > \`\`\`\n  > ${payload}`
    const tree = mdastProcessor.parse(source)
    expect(countMdastType(tree, 'list')).toBe(1)
    expect(countMdastType(tree, 'blockquote')).toBe(1)
    expect(countMdastType(tree, 'code')).toBe(1)
    expect(countMdastType(tree, 'markdownLiteralText')).toBe(1)
    expect(nativeChatFindText(source).split('\0')).toContain(payload)
  })

  it('caps deeply nested lists, blockquotes, footnotes, and wide tables while bounding runaway cells', () => {
    const payload = '[a]('.repeat(1_000)
    const deepLists = `${'- '.repeat(500)}${payload}`
    const deepQuotes = `${'> '.repeat(500)}${payload}`
    const deepFootnotes = `${'[^a]: '.repeat(500)}${payload}`
    const listTree = mdastProcessor.parse(deepLists)
    const quoteTree = mdastProcessor.parse(deepQuotes)
    const footnoteTree = mdastProcessor.parse(deepFootnotes)
    expect(maxNestingDepth(listTree, new Set(['list']))).toBeLessThanOrEqual(32)
    expect(maxNestingDepth(quoteTree, new Set(['blockquote']))).toBeLessThanOrEqual(32)
    expect(maxNestingDepth(footnoteTree, new Set(['footnoteDefinition']))).toBeLessThanOrEqual(32)
    expect(countMdastType(listTree, 'markdownLiteralText')).toBeGreaterThanOrEqual(1)
    expect(countMdastType(quoteTree, 'markdownLiteralText')).toBeGreaterThanOrEqual(1)

    const wideTable = `${'|a'.repeat(400)}|\n${'|-'.repeat(400)}|\n${'|b'.repeat(400)}|`
    const wideTree = mdastProcessor.parse(wideTable)
    expect(countMdastType(wideTree, 'table')).toBe(0)

    const hugeCellTable = `| Col A | Col B |\n| --- | --- |\n| ${payload} | **ok** |`
    const cellTree = mdastProcessor.parse(hugeCellTable)
    expect(countMdastType(cellTree, 'table')).toBe(1)
    expect(countMdastType(cellTree, 'markdownLiteralText')).toBe(1)
    expect(countMdastType(cellTree, 'strong')).toBe(1)
  })

  it('preserves CommonMark indented code, long lists, long tables, and formatted prose', () => {
    const indentedCode = `    ${'x'.repeat(1_100)}`
    const codeTree = mdastProcessor.parse(indentedCode)
    expect(countMdastType(codeTree, 'code')).toBe(1)
    expect(countMdastType(codeTree, 'markdownLiteralText')).toBe(0)
    expect(nativeChatFindText(indentedCode).trimEnd()).toBe('x'.repeat(1_100))

    const boldList = '- **Item** data\n'.repeat(129)
    const listTree = mdastProcessor.parse(boldList)
    expect(countMdastType(listTree, 'strong')).toBe(129)
    expect(countMdastType(listTree, 'markdownLiteralText')).toBe(0)

    const longTable = [
      '| Col A | Col B |',
      '| --- | --- |',
      ...Array.from({ length: 86 }, (_, i) => `| **Row ${i}** | \`code-${i}\` |`)
    ].join('\n')
    const tableTree = mdastProcessor.parse(longTable)
    expect(countMdastType(tableTree, 'table')).toBe(1)
    expect(countMdastType(tableTree, 'strong')).toBe(86)
    expect(countMdastType(tableTree, 'inlineCode')).toBe(86)
    expect(countMdastType(tableTree, 'markdownLiteralText')).toBe(0)

    const formattedSection =
      '## Summary\n\nThe worker checks **state** and `journal` entries before reporting.\n\n'
    const prose160k = formattedSection.repeat(Math.ceil(160_000 / formattedSection.length))
    expect(countMdastType(mdastProcessor.parse(prose160k), 'markdownLiteralText')).toBe(0)
  })

  it('keeps valid long URLs and images formatted while bounding invalid or hostile link destinations', () => {
    const longUrl = `https://example.com/${'x'.repeat(1_500)}`
    const longAutolink = `<${longUrl}>`
    const longSafeDest = `https://example.com/${'a'.repeat(4_000)}`
    const pointedLongLink = `[link](<${longUrl}>)`
    const titledLongLink = `[link](${longUrl} "Title")`
    const dataImage = `![seed](data:image/png;base64,${'A'.repeat(17_000)})`
    const largeDataImage = `![screenshot](data:image/webp;base64,${'A'.repeat(700_000)})`
    const mimeParamDataImage = `![screen](data:image/png;charset=utf-8;base64,${'A'.repeat(400_000)})`
    const inlineHtmlImage = `See <img src="data:image/png;base64,${'A'.repeat(300_000)}" alt="screen">`
    const inlineHtmlEncodedImage = `See <img src="data:image/png;base64,${'A'.repeat(300_000)}&#x2B;AA==" alt="screen">`
    const htmlAttrBracketBypass = `<a title="[">](data:image/png;base64,${'A'.repeat(700_000)})`
    const longHtmlAttrBracketBypass = `See <a title="${'x '.repeat(600)}[">](data:image/png;base64,${'A'.repeat(700_000)})`
    const denseBoldProse = `${`${'**word** '.repeat(30)}\n\n`.repeat(2)}See [manual](https://example.com) and **result**.`
    const sixtyFiveBoldProse = `${'**word** '.repeat(65)}[manual](https://example.com)`
    const japaneseProse = `${'日本語の文章です。'.repeat(130)} **要点** [資料](https://example.com)`
    const longCodeSpan = `\`${'x'.repeat(1_100)}\``
    const tableWithDataImage = `| title | picture |\n| --- | --- |\n| hi | ![alt](data:image/png;base64,${'A'.repeat(300_000)}) |`
    const tableWithEscapedPipes = `| a | b |\n| --- | --- |\n| ${'\\|'.repeat(260)} | ok |`
    const titledDataImage = `![seed](data:image/png;base64,${'A'.repeat(17_000)} "Title")`
    const incompleteImage = `![seed](data:image/png;base64,${'A'.repeat(1_500)}`
    const incompleteLargeImage = `![screenshot](data:image/webp;base64,${'A'.repeat(700_000)}`
    const plainLabel = `[${'x'.repeat(1_100)}](${longSafeDest})`
    const nestedImageInLink = `[![alt](img.png)](${longSafeDest})`
    const runawayLabel = `[${'*x'.repeat(2_000)}](${longSafeDest})`
    const hostileBareUrl = `https://example.com/${'_'.repeat(2_000)}`
    const cjkFloodUrl = `https://example.com/${'a。'.repeat(1_500)}`
    const fileRunawayUrl = `file://${'AV.VVx'.repeat(2_600)}`
    const mailtoRunawayUrl = `mailto:${'AV.VVx'.repeat(2_600)}`
    const unmatchedStarDest = `a](${'*x'.repeat(16_000)})`
    const unmatchedAutolinkDest = `a](${'AV.VVx'.repeat(20_000)})`
    const codeSpanBracketDest = `\`[\`](${'*x'.repeat(8_000)})`
    const nestedLinkDest = `[x [a](b)](${'*x'.repeat(8_000)})`
    const controlCharDest = `[a](\u0001${'*x'.repeat(8_000)})`
    const smuggledTitleDest = `[link](https://example.com/a "${'*x'.repeat(400)}")`
    const htmlSmuggledDest = `<a title="[">](/${'*x'.repeat(250)}) `.repeat(45)

    for (const valid of [
      longUrl,
      longAutolink,
      `[link](${longSafeDest})`,
      pointedLongLink,
      titledLongLink,
      dataImage,
      largeDataImage,
      mimeParamDataImage,
      inlineHtmlImage,
      inlineHtmlEncodedImage,
      denseBoldProse,
      sixtyFiveBoldProse,
      japaneseProse,
      longCodeSpan,
      tableWithDataImage,
      tableWithEscapedPipes,
      titledDataImage,
      plainLabel,
      nestedImageInLink
    ]) {
      expect(countMdastType(mdastProcessor.parse(valid), 'markdownLiteralText')).toBe(0)
    }
    expect(nativeChatFindText(pointedLongLink)).toBe('link')
    expect(nativeChatFindText(titledLongLink)).toBe('link')
    for (const bounded of [
      incompleteImage,
      incompleteLargeImage,
      runawayLabel,
      hostileBareUrl,
      cjkFloodUrl,
      fileRunawayUrl,
      mailtoRunawayUrl,
      unmatchedStarDest,
      unmatchedAutolinkDest,
      codeSpanBracketDest,
      nestedLinkDest,
      controlCharDest,
      smuggledTitleDest,
      htmlSmuggledDest,
      htmlAttrBracketBypass,
      longHtmlAttrBracketBypass
    ]) {
      expect(countMdastType(mdastProcessor.parse(bounded), 'markdownLiteralText')).toBe(1)
    }
    expect(countMdastType(mdastProcessor.parse(denseBoldProse), 'strong')).toBe(61)
    expect(countMdastType(mdastProcessor.parse(sixtyFiveBoldProse), 'strong')).toBe(65)
    expect(countMdastType(mdastProcessor.parse(japaneseProse), 'link')).toBe(1)
    expect(countMdastType(mdastProcessor.parse(longAutolink), 'link')).toBe(1)
    expect(countMdastType(mdastProcessor.parse(longCodeSpan), 'inlineCode')).toBe(1)
    expect(countMdastType(mdastProcessor.parse(denseBoldProse), 'link')).toBe(1)
    expect(countMdastType(mdastProcessor.parse(tableWithDataImage), 'tableRow')).toBe(2)
    expect(countMdastType(mdastProcessor.parse(tableWithEscapedPipes), 'tableRow')).toBe(2)
    expect(countMdastType(mdastProcessor.parse(`${incompleteImage})`), 'markdownLiteralText')).toBe(
      0
    )
  })

  it('parses fenced code blocks cleanly after table-hint punctuation and preserves literal tabs losslessly', () => {
    const colonDashFence = `Note :- see below\n\n\`\`\`\n${'a|'.repeat(260)}\n\`\`\``
    const colonDashTree = mdastProcessor.parse(colonDashFence)
    expect(colonDashTree.children.map((child) => child.type)).toEqual(['paragraph', 'code'])
    expect(nativeChatFindText(colonDashFence)).toContain('a|'.repeat(260))

    const largeFenceBeforeTable = `Summary:\n\n\`\`\`\n${'x'.repeat(20_000)}\n\`\`\`\n\n| Col |\n| --- |\n| Val |`
    const fenceTableTree = mdastProcessor.parse(largeFenceBeforeTable)
    expect(fenceTableTree.children.map((child) => child.type)).toEqual([
      'paragraph',
      'code',
      'table'
    ])
    expect(nativeChatFindText(largeFenceBeforeTable)).toContain('Val')

    const tabPayload = `${'AV.VVx'.repeat(300)}\r\nline2\tcol2\rline3`
    const tabTree = mdastProcessor.parse(tabPayload)
    expect(countMdastType(tabTree, 'markdownLiteralText')).toBe(1)
    expect(nativeChatFindText(tabPayload)).toBe(tabPayload)

    const longHyphens = '-'.repeat(32_000)
    const hyphenTree = mdastProcessor.parse(longHyphens)
    expect(hyphenTree.children.map((child) => child.type)).toEqual(['thematicBreak'])
    expect(nativeChatFindText(longHyphens)).toBe('')
  })

  it('escapes hostile HTML in literal fallback and preserves Find punctuation parity', () => {
    const hostile = `<b>ok</b>\n\n${'AV.VVx'.repeat(300)} <script>alert(1)</script><img src=x onerror=alert(1)>`
    const hast = hastProcessor.runSync(hastProcessor.parse(hostile), hostile)
    expect(hasUnsafeElement(hast)).toBe(false)
    expect(JSON.stringify(hast)).toContain(MARKDOWN_LITERAL_TEXT_CLASS)
    expect(nativeChatFindText(hostile).split('\0')).toContain(
      `${'AV.VVx'.repeat(300)} <script>alert(1)</script><img src=x onerror=alert(1)>`
    )

    const quotedMultiline = `> ${'AV.VVx'.repeat(200)}\n> *End*`
    expect(nativeChatFindText(quotedMultiline)).toBe(`${'AV.VVx'.repeat(200)}\n*End*`)

    const commentsAndFence = `\`\`\`txt\ncode\n\`\`\`\n\n${'<!--'.repeat(70)} ${'[a]('.repeat(2_000)}`
    expect(boundUnclosedHtmlComments(commentsAndFence)).toContain('&lt;!--')
    expect(nativeChatFindText(commentsAndFence)).toBe('code\n')

    const unclosedCommentsRunaway = `prefix ${'<!--'.repeat(70)} ${'AV.VVx'.repeat(200)}`
    expect(nativeChatFindText(unclosedCommentsRunaway)).toBe(unclosedCommentsRunaway)
    expect(
      countMdastType(mdastProcessor.parse(`prefix ${'<!--'.repeat(70)}`), 'markdownLiteralText')
    ).toBe(1)
    expect(
      countMdastType(
        mdastProcessor.parse(`prefix ${'<!-- x -->'.repeat(70)}`),
        'markdownLiteralText'
      )
    ).toBe(0)
    const escapedComments = `prefix ${'\\<!-- '.repeat(65)}**bold**`
    expect(countMdastType(mdastProcessor.parse(escapedComments), 'markdownLiteralText')).toBe(0)
    expect(countMdastType(mdastProcessor.parse(escapedComments), 'strong')).toBe(1)

    expect(nativeChatFindText('A*_A_*').split('\0')).toEqual(['A*', 'A', '*'])
  })

  it('bounds long emphasis runs (>3 delimiters) without stack overflow in chat transform and host Find', () => {
    const longStarRun = `${`${'*'.repeat(500)}a `.repeat(15)}center${` a${'*'.repeat(500)}`.repeat(15)}`
    const longUnderscoreRun = `${`${'_'.repeat(500)}a `.repeat(15)}center${` a${'_'.repeat(500)}`.repeat(15)}`
    for (const payload of [longStarRun, longUnderscoreRun]) {
      const tree = mdastProcessor.parse(payload)
      expect(countMdastType(tree, 'markdownLiteralText')).toBe(1)
      const hast = hastProcessor.runSync(tree, payload)
      expect(JSON.stringify(hast)).toContain(MARKDOWN_LITERAL_TEXT_CLASS)
      expect(nativeChatFindText(payload)).toBe(payload)
    }

    const tripleEmphasisProse = `${'***word*** '.repeat(65)}[manual](https://example.com)`
    const tripleTree = mdastProcessor.parse(tripleEmphasisProse)
    expect(countMdastType(tripleTree, 'markdownLiteralText')).toBe(0)
    expect(countMdastType(tripleTree, 'strong')).toBe(65)
    expect(countMdastType(tripleTree, 'emphasis')).toBe(65)
    expect(countMdastType(tripleTree, 'link')).toBe(1)
  })
})
