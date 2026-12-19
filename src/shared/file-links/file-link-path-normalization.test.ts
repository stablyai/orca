import { describe, expect, it } from 'vitest'
import {
  joinAbsolutePath,
  normalizeAbsolutePath,
  resolveTildePath
} from './file-link-path-normalization'

describe('backslashes in file link paths', () => {
  it('keeps a POSIX backslash as a filename character', () => {
    expect(normalizeAbsolutePath('/home/a/report\\draft.txt')).toEqual({
      normalized: '/home/a/report\\draft.txt',
      comparisonKey: '/home/a/report\\draft.txt',
      rootKind: 'posix'
    })
    expect(normalizeAbsolutePath('/home/a/report\\..\\draft.txt')?.normalized).toBe(
      '/home/a/report\\..\\draft.txt'
    )
    expect(joinAbsolutePath('/home/a', 'report\\draft.txt')).toBe('/home/a/report\\draft.txt')
    expect(joinAbsolutePath('/home/a', '\\draft.txt')).toBe('/home/a/\\draft.txt')
  })

  it('infers a POSIX home whose user segment contains a backslash', () => {
    expect(resolveTildePath('~/report\\draft.txt', '/home/a/project')).toBe(
      '/home/a/report\\draft.txt'
    )
    expect(resolveTildePath('~/draft.txt', '/home/a\\b/project')).toBe('/home/a\\b/draft.txt')
  })

  it('still splits Windows drive paths on backslashes', () => {
    expect(normalizeAbsolutePath('C:\\Users\\a\\report\\..\\draft.txt')?.normalized).toBe(
      'C:/Users/a/draft.txt'
    )
    expect(joinAbsolutePath('C:\\Users\\a', 'report\\draft.txt')).toBe(
      'C:/Users/a/report/draft.txt'
    )
    expect(joinAbsolutePath('C:\\Users\\a', '\\draft.txt')).toBe('C:/Users/a/draft.txt')
    expect(resolveTildePath('~\\draft.txt', 'C:\\Users\\a\\project')).toBe('C:/Users/a/draft.txt')
  })

  it('still splits UNC paths on backslashes', () => {
    expect(normalizeAbsolutePath('\\\\server\\share\\report\\draft.txt')?.normalized).toBe(
      '//server/share/report/draft.txt'
    )
    expect(joinAbsolutePath('\\\\server\\share\\a', 'report\\..\\draft.txt')).toBe(
      '//server/share/a/draft.txt'
    )
  })
})

describe('resolveTildePath for WSL UNC workspaces', () => {
  it('infers /home/<user> from wsl.localhost and wsl$ UNC cwds', () => {
    expect(
      resolveTildePath('~/.claude/settings.json', '\\\\wsl.localhost\\Ubuntu\\home\\alice\\repo')
    ).toBe('//wsl.localhost/Ubuntu/home/alice/.claude/settings.json')
    expect(resolveTildePath('~/notes.md', '//wsl.localhost/Ubuntu/home/alice')).toBe(
      '//wsl.localhost/Ubuntu/home/alice/notes.md'
    )
    expect(resolveTildePath('~/notes.md', '\\\\wsl$\\Ubuntu-24.04\\home\\alice\\repo')).toBe(
      '//wsl$/Ubuntu-24.04/home/alice/notes.md'
    )
  })

  it('infers /root from WSL UNC cwds under /root', () => {
    expect(resolveTildePath('~/.bashrc', '\\\\wsl.localhost\\Ubuntu\\root\\repo')).toBe(
      '//wsl.localhost/Ubuntu/root/.bashrc'
    )
    expect(resolveTildePath('~/notes.md', '//wsl$/Debian/root')).toBe('//wsl$/Debian/root/notes.md')
  })

  it('keeps parent traversal bounded to the WSL distro root', () => {
    expect(
      resolveTildePath('~/../../etc/hosts', '\\\\wsl.localhost\\Ubuntu\\home\\alice\\repo')
    ).toBe('//wsl.localhost/Ubuntu/etc/hosts')
  })

  it('does not infer home for non-WSL SMB shares, drvfs mounts, or bare /home', () => {
    expect(resolveTildePath('~/notes.md', '\\\\nas\\share\\home\\alice\\repo')).toBeNull()
    expect(
      resolveTildePath('~/notes.md', '\\\\wsl.localhost\\Ubuntu\\mnt\\c\\Users\\alice\\repo')
    ).toBeNull()
    expect(resolveTildePath('~/notes.md', '\\\\wsl.localhost\\Ubuntu\\home')).toBeNull()
  })

  it('prefers explicit homePath over inferred WSL UNC home', () => {
    expect(
      resolveTildePath(
        '~/notes.md',
        '\\\\wsl.localhost\\Ubuntu\\var\\www',
        '\\\\wsl.localhost\\Ubuntu\\home\\alice'
      )
    ).toBe('//wsl.localhost/Ubuntu/home/alice/notes.md')
  })
})
