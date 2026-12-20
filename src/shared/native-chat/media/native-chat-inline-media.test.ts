import { describe, expect, it } from 'vitest'
import { nativeChatMediaPath } from './native-chat-inline-media'

describe('nativeChatMediaPath', () => {
  it.each([
    ['/work/demo.mp4', '/work/demo.mp4'],
    ['out/My%20clip.WEBM', 'out/My clip.WEBM'],
    ['file:///work/voice.mp3', '/work/voice.mp3'],
    ['C:\\work\\demo.mov', 'C:\\work\\demo.mov'],
    ['file://wsl.localhost/Ubuntu/home/me/clip.mp4', '//wsl.localhost/Ubuntu/home/me/clip.mp4'],
    ['\\\\wsl$\\Ubuntu\\home\\me\\voice.mp3', '\\\\wsl$\\Ubuntu\\home\\me\\voice.mp3'],
    ['#orca-native-chat-file-path=%2Fwork%2F100%25.m4a', '/work/100%.m4a']
  ])('reads %s as a host file', (href, path) => {
    expect(nativeChatMediaPath(href)).toBe(path)
  })

  it.each([
    'https://example.com/demo.mp4',
    '//nas/share/demo.mp4',
    '\\\\nas\\share\\demo.mp4',
    'file://nas/share/demo.mp4',
    'data:video/mp4;base64,AAAA',
    '/work/shot.png',
    '/work/demo.mp4.txt'
  ])('never plays %s', (href) => {
    expect(nativeChatMediaPath(href)).toBeNull()
  })
})
