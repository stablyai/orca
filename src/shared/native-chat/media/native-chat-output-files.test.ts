import { expect, it } from 'vitest'
import { nativeChatOutputFileKind, nativeChatOutputFileLinkPath } from './native-chat-output-files'

it.each([
  ['/work/shot.png', 'image'],
  ['C:\\work\\demo.mp4', 'media'],
  ['\\\\wsl.localhost\\Ubuntu\\home\\me\\voice.mp3', 'media'],
  ['work/demo.mp4', null],
  ['\\\\nas\\share\\demo.mp4', null],
  ['//nas/share/shot.png', null],
  ['/work/markup.svg', null],
  ['/work/demo.mp4.sh', null]
])('draws %s as %s', (path, kind) => {
  expect(nativeChatOutputFileKind(path)).toBe(kind)
})

it.each([
  ['file:///work/My%20clip.mp4', '/work/My clip.mp4'],
  ['file://nas/share/demo.mp4', null],
  ['https://example.com/demo.mp4', null],
  ['/work/demo.mp4', null]
])('reads the link %s as %s', (uri, path) => {
  expect(nativeChatOutputFileLinkPath(uri)).toBe(path)
})
