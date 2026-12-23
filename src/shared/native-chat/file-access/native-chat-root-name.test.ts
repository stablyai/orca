import { expect, it } from 'vitest'
import { nativeChatRootName, stripNativeChatRootName } from './native-chat-root-name'

it('names the final folder and nothing for roots', () => {
  expect(nativeChatRootName('/Users/me/projects/improve-onboarding/')).toBe('improve-onboarding')
  expect(nativeChatRootName('C:\\work\\proj\\')).toBe('proj')
  expect(nativeChatRootName('\\\\server\\share\\proj')).toBe('proj')
  expect(nativeChatRootName('\\\\?\\C:\\work\\proj')).toBe('proj')
  expect(nativeChatRootName('//?/UNC/server/share/proj')).toBe('proj')
  expect(nativeChatRootName('/c/work/proj')).toBe('proj')
  for (const root of [
    undefined,
    '',
    '  ',
    '/',
    '///',
    'C:',
    'C:\\',
    'C:/',
    '\\\\server',
    '\\\\server\\share',
    '//server',
    '//server/share',
    '//?/C:/',
    '\\\\?\\C:\\',
    '//?/UNC/server/share',
    '\\\\?\\UNC\\server\\share',
    '/c',
    '/c/',
    '.',
    '..',
    '/work/..'
  ]) {
    expect(nativeChatRootName(root)).toBeUndefined()
  }
})

it('strips only a leading root name followed by a path that stays inside the folder', () => {
  const strip = (path: string, windowsHost = false): string | null =>
    stripNativeChatRootName(path, 'improve-onboarding', windowsHost)
  expect(strip('improve-onboarding/mock.html')).toBe('mock.html')
  expect(strip('improve-onboarding/a/b.ts')).toBe('a/b.ts')
  expect(strip('improve-onboarding/improve-onboarding/foo.html')).toBe(
    'improve-onboarding/foo.html'
  )
  for (const unsafe of [
    'improve-onboarding//etc/passwd',
    'improve-onboarding/\\/etc/passwd',
    'improve-onboarding/~/x.txt',
    'improve-onboarding/../outside.txt',
    'improve-onboarding/a/../../outside.txt',
    'improve-onboarding/a\\..\\..\\outside.txt',
    'improve-onboarding/C:/Windows/win.ini',
    'improve-onboarding/file:///etc/passwd',
    'improve-onboarding/',
    'improve-onboarding/ ',
    'improve-onboarding/ x.txt',
    'improve-onboarding/.',
    'improve-onboarding/./foo.txt',
    'improve-onboarding/.\\foo.txt',
    './improve-onboarding/foo.html',
    '/improve-onboarding/foo.html',
    'improve-onboardingx/foo.html',
    'improve-onboarding'
  ]) {
    expect(strip(unsafe)).toBeNull()
    expect(strip(unsafe, true)).toBeNull()
  }
  expect(strip('Improve-Onboarding/mock.html')).toBeNull()
  expect(strip('Improve-Onboarding/mock.html', true)).toBe('mock.html')
  expect(strip('improve-onboarding\\mock.html')).toBeNull()
  expect(strip('improve-onboarding\\mock.html', true)).toBe('mock.html')
  expect(stripNativeChatRootName('~/x.txt', '~', false)).toBeNull()
  expect(stripNativeChatRootName('improve-onboarding/mock.html', undefined, false)).toBeNull()
})
