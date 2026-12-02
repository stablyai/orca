import { describe, expect, it } from 'vitest'
import { parseShortcutStoryUrl, splitShortcutStoryIds } from './shortcut-story-reference'

describe('parseShortcutStoryUrl', () => {
  it('reads the workspace and story id, with or without a slug', () => {
    expect(parseShortcutStoryUrl('https://app.shortcut.com/Acme/story/123456/fix-login')).toEqual({
      workspaceSlug: 'acme',
      storyId: 123456
    })
    expect(parseShortcutStoryUrl('https://app.shortcut.com/acme/story/7?x=1#c')).toEqual({
      workspaceSlug: 'acme',
      storyId: 7
    })
  })

  it('refuses look-alike hosts, other schemes and non-story paths', () => {
    for (const href of [
      'https://app.shortcut.com.evil.test/acme/story/1',
      'http://app.shortcut.com/acme/story/1',
      'https://evil.test/https://app.shortcut.com/acme/story/1',
      'https://app.shortcut.com/acme/epic/1',
      'https://app.shortcut.com/acme/story/abc',
      'https://app.shortcut.com/%E0%A4%A/story/1',
      'https://user@app.shortcut.com:444/acme/story/1x'
    ]) {
      expect(parseShortcutStoryUrl(href)).toBeNull()
    }
  })
})

describe('splitShortcutStoryIds', () => {
  it('finds SC-123 and sc-123 and keeps surrounding text verbatim', () => {
    expect(splitShortcutStoryIds('see SC-123, and sc-45.')).toEqual([
      { text: 'see ' },
      { text: 'SC-123', storyId: 123 },
      { text: ', and ' },
      { text: 'sc-45', storyId: 45 },
      { text: '.' }
    ])
  })

  it('ignores ids glued to other words', () => {
    for (const text of ['DESC-123', 'SC-12abc', 'SC-1-2', 'SC-0', 'SC-', 'x_SC-9']) {
      expect(splitShortcutStoryIds(text)).toEqual([{ text }])
    }
  })
})
