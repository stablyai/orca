import { describe, expect, it } from 'vitest'
import {
  isCanonicalPathInsideOrEqual,
  isSameCanonicalPath
} from './doc-preview-boundary-containment'

describe('doc-preview-boundary-containment', () => {
  it('enforces exact case on WSL UNC Linux tails while folding WSL server and distro names', () => {
    const root = '\\\\wsl.localhost\\Ubuntu\\home\\proj\\docs'

    expect(isCanonicalPathInsideOrEqual(root, root)).toBe(true)
    expect(isCanonicalPathInsideOrEqual(root, '\\\\WSL$\\ubuntu\\home\\proj\\docs')).toBe(true)
    expect(
      isCanonicalPathInsideOrEqual(root, '\\\\wsl.localhost\\Ubuntu\\home\\proj\\docs\\style.css')
    ).toBe(true)
    expect(
      isCanonicalPathInsideOrEqual(root, '\\\\wsl$\\UBUNTU\\home\\proj\\docs\\sub\\chart.js')
    ).toBe(true)

    // Case-variant sibling Linux directories must not match.
    expect(
      isCanonicalPathInsideOrEqual(root, '\\\\wsl.localhost\\Ubuntu\\home\\proj\\Docs\\style.css')
    ).toBe(false)
    expect(isSameCanonicalPath(root, '\\\\wsl.localhost\\Ubuntu\\home\\proj\\Docs')).toBe(false)

    // Separator-terminated prefix and distro boundaries must hold.
    expect(
      isCanonicalPathInsideOrEqual(root, '\\\\wsl.localhost\\Ubuntu\\home\\proj\\docs-extra\\a.css')
    ).toBe(false)
    expect(
      isCanonicalPathInsideOrEqual(
        '\\\\wsl.localhost\\Ubuntu',
        '\\\\wsl.localhost\\Ubuntu-22.04\\home\\a.html'
      )
    ).toBe(false)
    expect(isCanonicalPathInsideOrEqual(root, 'C:\\home\\proj\\docs\\style.css')).toBe(false)
  })

  it('keeps canonically equivalent NFC and NFD POSIX paths distinct', () => {
    expect(isCanonicalPathInsideOrEqual('/tmp/caf\u00e9', '/tmp/cafe\u0301/secret.txt')).toBe(false)
    expect(isSameCanonicalPath('/tmp/caf\u00e9', '/tmp/cafe\u0301')).toBe(false)
  })
})
