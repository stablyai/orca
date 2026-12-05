import { describe, expect, it } from 'vitest'
import remarkParse from 'remark-parse'
import { unified } from 'unified'
import { visit } from 'unist-util-visit'
import { linkGitHubReferences } from '../../../github/markdown/github-reference-links'
import { chatMarkdownRemarkPlugins } from '../../../markdown/chat-markdown-pipeline'
import { scanNativeChatFindMatches } from '../../find/native-chat-find-match-count'
import { nativeChatFindText } from '../../find/native-chat-find-text'
import {
  githubReferenceQuery,
  githubReferenceToken,
  remarkLiteralGitHubReferences,
  splitGitHubReferenceTokens
} from './native-chat-github-reference'

describe('explicit GitHub references', () => {
  it('links sent references after unmatched backticks and preserves the full token inside code', () => {
    const url = 'https://github.com/acme/app/issues/7'
    const token = '[Issue #7](https://github.com/acme/app/issues/7)'
    const source = [
      `Stray \` before <code>${token}</code> and ${token}.`,
      `Example \`print\n${token}`,
      `| Issue | Example |\n| --- | --- |\n| \`example ${token} | \`${token}\` |`,
      `~~~\n${token}\n~~~`
    ].join('\n\n')
    const parser = unified()
      .use(remarkParse)
      .use(chatMarkdownRemarkPlugins)
      .use(remarkLiteralGitHubReferences)
    const tree = parser.runSync(parser.parse(source), source)
    linkGitHubReferences(tree, { owner: 'acme', repo: 'app' })

    const urls: string[] = []
    const text: string[] = []
    visit(tree, 'link', (node) => {
      urls.push(node.url)
    })
    visit(tree, 'text', (node) => {
      text.push(node.value)
    })
    expect(urls).toEqual([url, url, url])
    expect(text.filter((value) => value === token || value === 'Issue #7')).toEqual([
      token,
      'Issue #7',
      'Issue #7',
      'Issue #7'
    ])
    expect(scanNativeChatFindMatches(nativeChatFindText(source), token).count).toBe(3)
  })
  it('round trips canonical issue and PR identities without turning prose into references', () => {
    const text =
      'Compare [Issue #7](https://github.com/acme/app/issues/7) and [PR #7](https://git.acme.test/team/app/pull/7), not row #7.'
    const parts = splitGitHubReferenceTokens(text)
    expect(parts).toEqual([
      'Compare ',
      {
        token: '[Issue #7](https://github.com/acme/app/issues/7)',
        url: 'https://github.com/acme/app/issues/7'
      },
      ' and ',
      {
        token: '[PR #7](https://git.acme.test/team/app/pull/7)',
        url: 'https://git.acme.test/team/app/pull/7'
      },
      ', not row #7.'
    ])
    expect(
      parts
        .map((part) => (typeof part === 'string' ? part : githubReferenceToken(part.url)))
        .join('')
    ).toBe(text)
    expect(splitGitHubReferenceTokens('[PR #7](https://github.com/acme/app/issues/7)')).toEqual([
      '[PR #7](https://github.com/acme/app/issues/7)'
    ])
    expect(splitGitHubReferenceTokens('[Issue #7](javascript:alert)')).toEqual([
      '[Issue #7](javascript:alert)'
    ])
  })
  it('only restores Markdown links, leaving escaped links, images and code examples intact', () => {
    const token = '[Issue #7](https://github.com/acme/app/issues/7)'
    const literal = [
      `\\${token}`,
      `!${token}`,
      '',
      `    ${token}`,
      '',
      `> ~~~`,
      `> ${token}`,
      '> ~~~'
    ].join('\n')
    expect(splitGitHubReferenceTokens(`${literal}\n\n${token}`)).toEqual([
      `${literal}\n\n`,
      { token, url: 'https://github.com/acme/app/issues/7' }
    ])
    const list = `10. \\${token}\n\n    `
    expect(splitGitHubReferenceTokens(list + token)).toEqual([
      list,
      { token, url: 'https://github.com/acme/app/issues/7' }
    ])
  })
  it('recognizes prose queries while leaving code and embedded hashes alone', () => {
    expect(githubReferenceQuery('Fix #some title', 15)).toEqual({ from: 4, query: 'some title' })
    for (const text of [
      '`#7',
      '```ts\n#7',
      '    #7',
      '> ~~~\n> #7',
      '`work on #7',
      'https://example.com/#7',
      '\\#7',
      '# heading'
    ]) {
      expect(githubReferenceQuery(text, text.length)).toBeNull()
    }
  })

  it('keeps picker queries and canonical references in prose around inline math', () => {
    const url = 'https://github.com/acme/app/issues/7'
    const token = '[Issue #7](https://github.com/acme/app/issues/7)'
    for (const [open, close] of [
      ['$', '$'],
      ['\\(', '\\)']
    ]) {
      const formula = `${open}x + #7${close}`
      expect(githubReferenceQuery(formula, formula.indexOf('#7') + 2)).toBeNull()
      const crossing = `#find ${open}x${close}`
      expect(githubReferenceQuery(crossing, crossing.indexOf('x') + 1)).toBeNull()
      const prefix = `${open}x + ${token}${close} and $5 for `
      expect(splitGitHubReferenceTokens(prefix + token)).toEqual([prefix, { token, url }])
      expect(githubReferenceQuery(`${prefix}#7`, prefix.length + 2)).toEqual({
        from: prefix.length,
        query: '7'
      })
    }
  })

  it('keeps both triggers and canonical links literal throughout a code example', () => {
    const token = '[Issue #7](https://github.com/acme/app/issues/7)'
    for (const example of [
      `-     #7 ${token}`,
      `Draft \`example *with emphasis* [and a link](example) #7 ${token}`,
      `Draft <CODE class="sample"> #7 ${token}</CODE>`,
      `Draft \`\`example \` #7 ${token}\`\``
    ]) {
      const text = `${example}\n\nThen #8 ${token}`
      expect(githubReferenceQuery(text, text.indexOf('#7') + 2), example).toBeNull()
      expect(githubReferenceQuery(text, text.indexOf('#8') + 2), example).toEqual({
        from: text.indexOf('#8'),
        query: '8'
      })
      expect(splitGitHubReferenceTokens(text), example).toEqual([
        `${example}\n\nThen #8 `,
        { token, url: 'https://github.com/acme/app/issues/7' }
      ])
    }
    expect(githubReferenceQuery('-     #7', 8)).toBeNull()
  })
  it('allows neighboring prose after escaped backticks, closed code and HTML code', () => {
    const url = 'https://github.com/acme/app/issues/7'
    const token = `[Issue #7](${url})`
    for (const prefix of [
      '\\`literal ',
      '``code ` here`` ',
      '<code>`</code> ',
      '[a ` label](url) '
    ]) {
      expect(githubReferenceQuery(`${prefix}#8`, prefix.length + 2)).toEqual({
        from: prefix.length,
        query: '8'
      })
      expect(splitGitHubReferenceTokens(`${prefix}${token}`)).toEqual([prefix, { token, url }])
    }
  })
})
