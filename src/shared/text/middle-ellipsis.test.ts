import { afterEach, describe, expect, it, vi } from 'vitest'
import { emailEllipsis, endEllipsis } from './middle-ellipsis'

const fitsIn = (width: number) => (candidate: string) => candidate.length <= width

describe('emailEllipsis', () => {
  it('keeps two long emails on one domain apart by cutting the domain, not the name', () => {
    const domain = 'northwind-industries-holdings.example.com'
    const first = emailEllipsis(`bartholomew.fitzgerald@${domain}`, fitsIn(40))
    const second = emailEllipsis(`bartholomew.fitzgerald+claude-team@${domain}`, fitsIn(40))
    expect(first).toBe('bartholomew.fitzgerald@northwin…mple.com')
    expect(second).toBe('bartholomew.fitzgerald+claude-team@no…om')
  })
})

describe('endEllipsis', () => {
  afterEach(() => vi.unstubAllGlobals())

  it('keeps the start, cut at a word end, and never splits a character', () => {
    expect(endEllipsis('short', fitsIn(14))).toBe('short')
    expect(endEllipsis('hello brave new world', fitsIn(14))).toBe('hello brave…')
    expect(endEllipsis('😀😀😀😀', fitsIn(5))).toBe('😀😀…')
    expect(endEllipsis('你好世界朋友', fitsIn(4), 'zh')).toBe('你好…')
  })

  it('returns null rather than a bare ellipsis', () => {
    expect(endEllipsis('abcdef', fitsIn(0))).toBeNull()
    expect(endEllipsis('    abcdef', fitsIn(3))).toBeNull()
  })

  it('without Intl.Segmenter (Hermes) cuts between code points and snaps at whitespace', () => {
    vi.stubGlobal('Intl', Object.assign(Object.create(Intl), { Segmenter: undefined }))
    expect(endEllipsis('hello brave new world', fitsIn(14))).toBe('hello brave…')
    expect(endEllipsis('😀😀😀😀', fitsIn(5))).toBe('😀😀…')
    expect(endEllipsis('    abcdef', fitsIn(3))).toBeNull()
  })
})
