import remarkParse from 'remark-parse'
import { unified } from 'unified'
import { expect, it } from 'vitest'

import { linkGitHubReferences } from './github-reference-links'

it('links a bare issue after a slash only when the slash follows a linked bare issue', () => {
  const tree = unified()
    .use(remarkParse)
    .parse('Fixes #14288/#9768. path/#43 #1/2 https://example.com/#44/#45 #316..#320')

  linkGitHubReferences(tree, { owner: 'acme', repo: 'app' })

  expect(tree.children).toMatchObject([
    {
      type: 'paragraph',
      children: [
        { type: 'text', value: 'Fixes ' },
        { type: 'link', url: 'https://github.com/acme/app/issues/14288' },
        { type: 'text', value: '/' },
        { type: 'link', url: 'https://github.com/acme/app/issues/9768' },
        { type: 'text', value: '. path/#43 #1/2 https://example.com/#44/#45 #316..#320' }
      ]
    }
  ])
})

it('leaves a slash and bare issue after a qualified reference as text', () => {
  const tree = unified().use(remarkParse).parse('microsoft/WSL#4179/#10006')

  linkGitHubReferences(tree, { owner: 'acme', repo: 'app' })

  expect(tree.children).toMatchObject([
    {
      type: 'paragraph',
      children: [
        {
          type: 'link',
          url: 'https://github.com/microsoft/WSL/issues/4179',
          children: [{ type: 'text', value: 'microsoft/WSL#4179' }]
        },
        { type: 'text', value: '/#10006' }
      ]
    }
  ])
})

it('links every issue in a slash-separated chain of bare references to the default repo', () => {
  const tree = unified().use(remarkParse).parse('#1/#2/#3')

  linkGitHubReferences(tree, { owner: 'acme', repo: 'app' })

  expect(tree.children).toMatchObject([
    {
      type: 'paragraph',
      children: [
        { type: 'link', url: 'https://github.com/acme/app/issues/1' },
        { type: 'text', value: '/' },
        { type: 'link', url: 'https://github.com/acme/app/issues/2' },
        { type: 'text', value: '/' },
        { type: 'link', url: 'https://github.com/acme/app/issues/3' }
      ]
    }
  ])
})
