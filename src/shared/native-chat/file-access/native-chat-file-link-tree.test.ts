import { expect, it } from 'vitest'
import { linkNativeChatFilePaths } from './native-chat-file-link-tree'
import { createNativeChatFileHref } from './native-chat-href-routing'

it('links literal inline-code paths with an unmatched closing parenthesis when host-confirmed', () => {
  const tree = {
    type: 'paragraph',
    children: [
      { type: 'inlineCode', value: 'src/foo)bar.ts' },
      { type: 'inlineCode', value: 'src/missing)bar.ts' }
    ]
  }
  linkNativeChatFilePaths(tree, (link) => link.pathText === 'src/foo)bar.ts')
  expect(tree.children).toEqual([
    {
      type: 'link',
      url: '#topo-native-chat-file=src%2Ffoo)bar.ts',
      data: { nativeChatDetectedPath: true },
      children: [{ type: 'inlineCode', value: 'src/foo)bar.ts' }]
    },
    { type: 'inlineCode', value: 'src/missing)bar.ts' }
  ])
})

it('lets a #L<n>C<n> fragment replace the line in a Markdown link path', () => {
  const link = { type: 'link', url: 'src/a.ts:10#L20C5', children: [{ type: 'text', value: 'a' }] }
  linkNativeChatFilePaths({ type: 'paragraph', children: [link] }, () => true)
  expect(link.url).toBe(createNativeChatFileHref('src/a.ts:20:5'))
})

function linkedHrefs(text: string, existing: string[]): { hrefs: string[]; asked: string[] } {
  const asked: string[] = []
  const tree: { type: string; children: { type: string; value?: string; url?: string }[] } = {
    type: 'paragraph',
    children: [
      { type: 'text', value: 'See ' },
      { type: 'inlineCode', value: text }
    ]
  }
  linkNativeChatFilePaths(
    tree,
    (link) => {
      asked.push(link.pathText)
      return existing.includes(link.pathText)
    },
    false,
    'improve-onboarding'
  )
  const hrefs = tree.children.flatMap((child) => (child.url ? [child.url] : []))
  return { hrefs, asked }
}

it('links a path named from the folder above the chat to the file under the chat folder', () => {
  const tree = {
    type: 'paragraph',
    children: [
      { type: 'inlineCode', value: 'improve-onboarding/mock.html' },
      { type: 'text', value: ' and improve-onboarding/notes.md:12:3 here' }
    ]
  }
  linkNativeChatFilePaths(
    tree,
    (link) => link.pathText === 'mock.html' || link.pathText === 'notes.md',
    false,
    'improve-onboarding'
  )
  expect(tree.children).toEqual([
    {
      type: 'link',
      url: createNativeChatFileHref('mock.html'),
      data: { nativeChatDetectedPath: true },
      children: [{ type: 'inlineCode', value: 'improve-onboarding/mock.html' }]
    },
    { type: 'text', value: ' and ' },
    {
      type: 'link',
      url: createNativeChatFileHref('notes.md:12:3'),
      data: { nativeChatDetectedPath: true },
      children: [{ type: 'text', value: 'improve-onboarding/notes.md:12:3' }]
    },
    { type: 'text', value: ' here' }
  ])
})

it('prefers the path as written when both it and the stripped path exist', () => {
  expect(
    linkedHrefs('improve-onboarding/mock.html', ['improve-onboarding/mock.html', 'mock.html']).hrefs
  ).toEqual([createNativeChatFileHref('improve-onboarding/mock.html')])
})

it('strips the folder name once and never from paths that leave the folder', () => {
  expect(linkedHrefs('improve-onboarding/improve-onboarding/foo.html', ['foo.html']).hrefs).toEqual(
    []
  )
  for (const text of [
    './improve-onboarding/foo.html',
    'improve-onboarding/../outside.txt',
    'improve-onboarding/a/../../outside.txt',
    'improve-onboarding//etc/passwd'
  ]) {
    const { hrefs, asked } = linkedHrefs(text, ['foo.html', 'outside.txt', 'etc/passwd'])
    expect(hrefs).toEqual([])
    // The stripped form of an unsafe path is never asked about.
    expect(asked.filter((path) => !/^(?:\.\/)?improve-onboarding\//.test(path))).toEqual([])
  }
})

it('links $ file paths in prose and inline code only when host-confirmed', () => {
  const tree = {
    type: 'paragraph',
    children: [
      { type: 'text', value: 'Edit src/routes/$postId.tsx:12:5, $HOME/b.ts and $50/mo or ' },
      { type: 'inlineCode', value: '$postId.tsx:12:5' },
      { type: 'text', value: ' ' },
      { type: 'inlineCode', value: 'src/routes/$postId.tsx' },
      { type: 'text', value: ' ' },
      { type: 'inlineCode', value: '$50.00' },
      { type: 'text', value: ' ' },
      { type: 'inlineCode', value: '$HOME' }
    ]
  }
  const existing = new Set(['src/routes/$postId.tsx', '$postId.tsx'])
  linkNativeChatFilePaths(tree, (link) => existing.has(link.pathText))
  expect(tree.children).toEqual([
    { type: 'text', value: 'Edit ' },
    {
      type: 'link',
      url: createNativeChatFileHref('src/routes/$postId.tsx:12:5'),
      data: { nativeChatDetectedPath: true },
      children: [{ type: 'text', value: 'src/routes/$postId.tsx:12:5' }]
    },
    { type: 'text', value: ', $HOME/b.ts and $50/mo or ' },
    {
      type: 'link',
      url: createNativeChatFileHref('$postId.tsx:12:5'),
      data: { nativeChatDetectedPath: true },
      children: [{ type: 'inlineCode', value: '$postId.tsx:12:5' }]
    },
    { type: 'text', value: ' ' },
    {
      type: 'link',
      url: createNativeChatFileHref('src/routes/$postId.tsx'),
      data: { nativeChatDetectedPath: true },
      children: [{ type: 'inlineCode', value: 'src/routes/$postId.tsx' }]
    },
    { type: 'text', value: ' ' },
    { type: 'inlineCode', value: '$50.00' },
    { type: 'text', value: ' ' },
    { type: 'inlineCode', value: '$HOME' }
  ])
})
