import remarkParse from 'remark-parse'
import { unified } from 'unified'
import { expect, it } from 'vitest'

import { linkGitHubReferences } from './github-reference-links'

it('links a slash chain of bare issues but never guesses the repo after a qualified one', () => {
  const tree = unified()
    .use(remarkParse)
    .parse('Fixes #1/#2/#3. microsoft/WSL#4179/#10006 path/#43 #1/2')

  linkGitHubReferences(tree, { owner: 'acme', repo: 'app' })

  expect(tree.children).toMatchObject([
    {
      type: 'paragraph',
      children: [
        { type: 'text', value: 'Fixes ' },
        { type: 'link', url: 'https://github.com/acme/app/issues/1' },
        { type: 'text', value: '/' },
        { type: 'link', url: 'https://github.com/acme/app/issues/2' },
        { type: 'text', value: '/' },
        { type: 'link', url: 'https://github.com/acme/app/issues/3' },
        { type: 'text', value: '. ' },
        { type: 'link', url: 'https://github.com/microsoft/WSL/issues/4179' },
        { type: 'text', value: '/#10006 path/#43 #1/2' }
      ]
    }
  ])
})
