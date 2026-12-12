import { describe, expect, it } from 'vitest'
import { createWslDistroNotFoundDetector } from './wsl-distro-not-found-output'

describe('createWslDistroNotFoundDetector', () => {
  it("sees wsl.exe's refusal split across chunks, by code or by sentence", () => {
    const byCode = createWslDistroNotFoundDetector()
    byCode.observe(
      'Il n’existe aucune distribution portant le nom fourni.\r\nError code: Wsl/Service/WSL_E_DISTRO_'
    )
    byCode.observe('NOT_FOUND\r\n')
    expect(byCode.detected()).toBe(true)
    const bySentence = createWslDistroNotFoundDetector()
    bySentence.observe('There is no distribution with the supplied name.\r\n')
    expect(bySentence.detected()).toBe(true)
  })

  it('ignores a shell that started, and the refusal past the head it keeps', () => {
    const shell = createWslDistroNotFoundDetector()
    shell.observe('user@host:~$ ')
    expect(shell.detected()).toBe(false)
    const late = createWslDistroNotFoundDetector(8)
    late.observe('12345678')
    late.observe('WSL_E_DISTRO_NOT_FOUND')
    expect(late.detected()).toBe(false)
  })
})
