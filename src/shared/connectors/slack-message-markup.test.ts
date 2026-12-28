import remarkParse from 'remark-parse'
import { unified } from 'unified'
import { visit } from 'unist-util-visit'
import { describe, expect, it } from 'vitest'
import {
  showSlackCodeEscapes,
  slackMarkupSegments,
  slackMarkupShownText
} from './slack-message-markup'

describe('slackMarkupSegments', () => {
  it('reads every token kind', () => {
    expect(
      slackMarkupSegments(
        '<@U1|Ann> <@U2> <@B3|Deploy bot> <#C1|general> <#C2> <!here> <!channel> <!everyone> ' +
          '<!subteam^S1|@design> <!subteam^S2> <!date^1700000000^{date}|Nov 14> ' +
          '<https://x.dev/a?b=1|the doc> <https://x.dev> <mailto:a@b.dev|mail me>'
      ).filter((segment) => segment.kind !== 'text')
    ).toEqual([
      { kind: 'mention', text: '@Ann' },
      { kind: 'plain', text: '@user' },
      { kind: 'mention', text: '@Deploy bot' },
      { kind: 'mention', text: '#general' },
      { kind: 'plain', text: '#channel' },
      { kind: 'mention', text: '@here' },
      { kind: 'mention', text: '@channel' },
      { kind: 'mention', text: '@everyone' },
      { kind: 'mention', text: '@design' },
      { kind: 'plain', text: '@group' },
      { kind: 'plain', text: 'Nov 14' },
      { kind: 'link', url: 'https://x.dev/a?b=1', text: 'the doc' },
      { kind: 'link', url: 'https://x.dev', text: 'https://x.dev' },
      { kind: 'link', url: 'mailto:a@b.dev', text: 'mail me' }
    ])
  })

  it('splits on the first bar and decodes escapes after the split', () => {
    expect(slackMarkupSegments('<https://x.dev/?a=1&amp;b=2|a &lt;b&gt; | c>')).toEqual([
      { kind: 'link', url: 'https://x.dev/?a=1&b=2', text: 'a <b> | c' }
    ])
  })

  it('leaves malformed or unknown markup as the text it was', () => {
    expect(slackMarkupSegments('a < b and <word> and <<@U1|x> and <>')).toEqual([
      { kind: 'text', text: 'a < b and ' },
      { kind: 'plain', text: '<word>' },
      { kind: 'text', text: ' and <' },
      { kind: 'mention', text: '@x' },
      { kind: 'text', text: ' and <>' }
    ])
    expect(slackMarkupSegments('<!unknown>')).toEqual([{ kind: 'plain', text: '<!unknown>' }])
    expect(slackMarkupSegments('<!date^1700000000^{date}>')).toEqual([
      { kind: 'plain', text: '<!date^1700000000^{date}>' }
    ])
    // Shown as text, never read as HTML.
    expect(slackMarkupShownText('a <b>bold</b>')).toEqual({
      text: 'a <b>bold</b>',
      markdown: 'a &#60;b&#62;bold&#60;/b&#62;'
    })
  })

  it('never links a scheme that is not the web or mail', () => {
    expect(slackMarkupSegments('<javascript:alert(1)|click> <file:///etc/passwd>')).toEqual([
      { kind: 'plain', text: 'click' },
      { kind: 'text', text: ' ' },
      { kind: 'plain', text: 'file:///etc/passwd' }
    ])
  })
})

describe('slackMarkupShownText', () => {
  it('keeps a label from writing markdown or a link of its own', () => {
    expect(slackMarkupShownText('<@U1|**x**](javascript:y)>')?.markdown).toBe(
      '[@&#42;&#42;x&#42;&#42;&#93;(javascript:y)](<orca-mention:>)'
    )
    expect(slackMarkupShownText('<https://x.dev/a&gt;b|[t](u)>')?.markdown).toBe(
      '[&#91;t&#93;(u)](<https://x.dev/a%3Eb>)'
    )
  })

  it("reads Slack's bold, never inside code, a word or a formula", () => {
    const drawn = (message: string) => slackMarkupShownText(message)?.markdown ?? message
    expect(drawn('*Note:* it`s *<https://x.dev/a*b|v2>*, _*now*_... *注意：*请在*周五*前')).toBe(
      '**Note:** it`s **[v2](<https://x.dev/a*b>)**, _**now**_... **注意：**请在**周五**前'
    )
    expect(drawn('- \t*a* [b](c)*d*')).toBe('- \t**a** [b](c)**d**')
    for (const kept of [
      '2*3*4, `*a*`, **b**, \\*c*, $x^*$ and $2 *b* c$',
      '- it`s\n- `*a*`\n# it`s\n`*a*`',
      '```\n*a*\n```\n    *a*\n\n    *b*',
      '`x\n*a*`\n$$\n*a*\n$$',
      'run ```\na\n```\nthen *b*',
      '```\na\n```no end\n*b*\n```',
      '`a\n    - *b*\nc`',
      '[a](./*/b/*/) and https://x.dev/*b*/ or 见https://x.dev/*b*/',
      '-    \t*b*'
    ]) {
      expect(drawn(kept)).toBe(kept)
    }
  })

  it("never lets the asker's own text draw a mention", () => {
    expect(slackMarkupShownText('<@U1|Bob> see [@CEO](orca-mention:)')?.markdown).toBe(
      '[@Bob](<orca-mention:>) see [@CEO](orca-mention\u200d:)'
    )
  })

  it('draws only the real mention when typed text or labels spell the marker', () => {
    for (const destination of [
      'orca\\-mention:',
      'orca&#45;mention:',
      'orca&#x2D;mention:',
      'orca&#45;mention&#58;',
      '&#111;rca&#45;mention&colon;',
      '<foo:x|orca-mention:>',
      'orca<foo:x|-mention:>',
      'orca\\<foo:x|-mention:>',
      '<<foo:x|orca-mention:>>',
      '<orca<foo:x|-mention:>>',
      '<orca\\<foo:x|-mention:>>'
    ]) {
      const markdown = slackMarkupShownText(`<@U1|Bob> [@CEO](${destination})`)?.markdown
      const urls: string[] = []
      visit(unified().use(remarkParse).parse(markdown), (node) => {
        if (node.type === 'link') {
          urls.push(node.url.replace('\u200d', '|'))
        }
      })
      expect(urls, destination).toEqual(['orca-mention:', 'orca-mention|:'])
    }
  })

  it('draws code as Slack does, and text that gets out of its code never as HTML', () => {
    const leavesOf = (message: string): string[][] => {
      const tree = unified()
        .use(remarkParse)
        .parse(slackMarkupShownText(message)?.markdown ?? message)
      showSlackCodeEscapes(tree)
      const leaves: string[][] = []
      visit(tree, (node) => {
        if ('value' in node) {
          leaves.push([node.type, node.value])
        }
      })
      return leaves
    }
    expect(
      leavesOf(
        '`a &amp;&amp; <@U1|Ann>`\n```git tag v2\ngit push```\n[x](`b) &lt;img&gt;`\n~~~\necho `date \\` &amp;#96;\n~~~\n- Run\n  ```npm i\nnpm t```\n  then <@U1|Ann>\n\n```a b\nc``` - fails\n\nrun `npm i\nnpm t` then ask <@U1|Ann> about `npm\nx` and `` a`b ``'
      )
    ).toEqual([
      ['inlineCode', 'a && @Ann'],
      ['code', 'git tag v2\ngit push'],
      ['text', 'x'],
      ['text', ' <img>`'],
      ['code', 'echo `date \\` &#96;'],
      ['text', 'Run'],
      ['code', 'npm i\nnpm t'],
      ['text', 'then '],
      ['text', '@Ann'],
      ['code', 'a b\nc'],
      ['text', '- fails'],
      ['text', 'run '],
      ['inlineCode', 'npm i\nnpm t'],
      ['text', ' then ask '],
      ['text', '@Ann'],
      ['text', ' about '],
      ['inlineCode', 'npm\nx'],
      ['text', ' and '],
      ['inlineCode', 'a`b']
    ])
    expect(leavesOf('```md\nUse ``` &amp;\nend\n```\nok <@U1|Ann>')).toEqual([
      ['code', 'Use ``` &\nend'],
      ['text', 'ok '],
      ['text', '@Ann']
    ])
    expect(
      leavesOf('```git tag v2\ngit push```\nthen\n```\nnpm i\nnpm t```\nthen ask <@U1|Ann>')
    ).toEqual([
      ['code', 'git tag v2\ngit push'],
      ['text', 'then'],
      ['code', 'npm i\nnpm t'],
      ['text', 'then ask '],
      ['text', '@Ann']
    ])
    expect(
      leavesOf(
        'Run this: ```npm i\nnpm t\n```\nThen:\n```git tag v2\ngit push\n```\nthen ask <@U1|Ann>'
      )
    ).toEqual([
      ['text', 'Run this: ```npm i\nnpm t'],
      ['code', 'Then:\n```git tag v2\ngit push'],
      ['text', 'then ask '],
      ['text', '@Ann']
    ])
    expect(leavesOf('```\nx\n```\n    a_b &amp; __c__')).toEqual([
      ['code', 'x'],
      ['code', 'a_b & __c__']
    ])
    expect(leavesOf('```a\nx```\n    # b\n    y')).toEqual([
      ['code', 'a\nx'],
      ['text', '# b\ny']
    ])
    const longIndent = `x\n${' '.repeat(400)}\`\`\`a${'\nb'.repeat(200)}\`\`\``
    expect(slackMarkupShownText(longIndent)).toBeNull()
    expect(slackMarkupShownText('```a\nb```\n[x](orca-mention:)')?.markdown).toBe(
      '```\na\nb\n```\n[x](orca-mention\u200d:)'
    )
  })
})
