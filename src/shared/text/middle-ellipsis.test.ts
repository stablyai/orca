import { describe, expect, it } from 'vitest'
import { emailEllipsis } from './middle-ellipsis'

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
