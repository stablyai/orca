import remarkParse from 'remark-parse'
import { unified } from 'unified'
import { visit } from 'unist-util-visit'
import { describe, expect, it } from 'vitest'
import type { ConnectorAsker } from '../connector-asker-contract'
import { readConnectorMessageAsker, storedConnectorAsker } from '../connector-message-asker'
import { showSlackMentionTokens, slackPeopleOf } from './slack-mention-tokens'
import {
  showSlackCodeEscapes,
  slackMarkupSegments,
  slackMarkupShownText
} from './slack-message-markup'
import { teamsPeopleIn, withTeamsNames } from './teams-tags'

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

describe('Teams tags', () => {
  const id = (digit: string) => `${digit.repeat(8)}-aaaa-4aaa-8aaa-aaaaaaaaaaaa`
  const ada = id('1')
  const bo = id('2')
  const cy = id('3')
  const asked = (source: 'teams' | 'slack', name?: string) => {
    const asker: ConnectorAsker = {
      userId: ada,
      ...(name ? { name } : {}),
      role: 'member',
      place: { kind: 'channel', id: '19:design' },
      text: 'Tell Bo.',
      context: name ? [{ kind: 'earlier', userId: bo, name: 'Bo', text: 'Done?' }] : []
    }
    const people = source === 'teams' ? teamsPeopleIn([asker]) : []
    // As a journal gives it back.
    const stored = JSON.stringify(storedConnectorAsker(source, asker, people))
    return { asker: readConnectorMessageAsker(JSON.parse(stored))! }
  }
  const drawn = (text: string, message: ReturnType<typeof asked>) => {
    const people = slackPeopleOf([message])
    const tree = unified().use(remarkParse).parse(text)
    if (people) {
      showSlackMentionTokens(tree, people, (value) => ({ type: 'text', value }))
    }
    let words = ''
    visit(tree, 'text', (node) => void (words += node.value))
    return words
  }
  const preview = (text: string, message: ReturnType<typeof asked>) =>
    withTeamsNames(text, () => [message.asker])
  const text = `<@${ada}>, <@${bo}>, <@${cy}>, <@USER>`

  it('names whom the agent was told of, in the chat and in a preview', () => {
    const named = '@Ada, @Bo, @user, <@USER>'
    expect(drawn(text, asked('teams', 'Ada'))).toBe(named)
    expect(preview(text, asked('teams', 'Ada'))).toBe(named)
    expect(drawn(text, asked('teams'))).toBe('@user, @user, @user, <@USER>')
  })

  it('leaves them as written in a chat from anywhere else', () => {
    const slack = asked('slack', 'Ada')
    expect(drawn(text, slack)).toBe(`<@${ada}>, <@${bo}>, <@${cy}>, @user`)
    expect(preview(text, slack)).toBe(text)
  })
})
