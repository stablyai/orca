import { expect, it } from 'vitest'
import { linkNativeChatFilePaths } from './native-chat-file-link-tree'
import { routeNativeChatHref } from './native-chat-href-routing'

it('keeps a Markdown heading through the chat rewrite and tells it from a line location', () => {
  const routes = [
    './한글%20%23draft.md#%EC%98%88%EC%82%B0',
    'file:///repo/plan.md#budget',
    'plan%23budget.md',
    'src/a.ts#budget',
    'plan.md#l2-cache',
    'plan.md#l2-3-cache',
    'plan.md#l10%2D20-notes',
    'plan.md#L10-L%32%30',
    'plan.md#L10C5-L20C3',
    'plan.md#L10-L20,L30-L40',
    'plan.md#L10.'
  ].map((url) => {
    const link = { type: 'link', url, children: [{ type: 'text', value: 'a' }] }
    linkNativeChatFilePaths({ type: 'paragraph', children: [link] }, () => true)
    return routeNativeChatHref(link.url)
  })
  const file = { kind: 'file', line: null, column: null }
  expect(routes).toEqual([
    // An encoded `#` stays in the filename; the heading stays percent-encoded for the editor.
    { ...file, pathText: './한글 #draft.md', anchor: '%EC%98%88%EC%82%B0' },
    { ...file, pathText: '/repo/plan.md', anchor: 'budget' },
    { ...file, pathText: 'plan#budget.md' },
    { ...file, pathText: 'src/a.ts' },
    { ...file, pathText: 'plan.md', anchor: 'l2-cache' },
    { ...file, pathText: 'plan.md', anchor: 'l2-3-cache' },
    { ...file, pathText: 'plan.md', anchor: 'l10%2D20-notes' },
    { ...file, pathText: 'plan.md:10' },
    { ...file, pathText: 'plan.md:10:5' },
    { ...file, pathText: 'plan.md:10' },
    { ...file, pathText: 'plan.md:10' }
  ])
})
