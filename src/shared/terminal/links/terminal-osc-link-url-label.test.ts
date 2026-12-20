import { describe, expect, it } from 'vitest'
import { oscLinkUrlLabelLength } from './terminal-osc-link-url-label'

const PR = 'https://github.com/example/repo/pull/123'

describe('oscLinkUrlLabelLength', () => {
  it('ends the label at the URL when trailing prose was wrapped into the hyperlink', () => {
    expect(oscLinkUrlLabelLength(`${PR}) は Ready`, PR)).toBe(PR.length)
    expect(oscLinkUrlLabelLength(`${PR}) は`, PR)).toBe(PR.length)
    expect(oscLinkUrlLabelLength(`${PR}.`, PR)).toBe(PR.length)
    expect(oscLinkUrlLabelLength(`${PR}。次`, PR)).toBe(PR.length)
  })

  it('keeps labels that are exactly the URL or not a URL at all', () => {
    expect(oscLinkUrlLabelLength(PR, PR)).toBeNull()
    expect(oscLinkUrlLabelLength('click here) は', PR)).toBeNull()
  })

  it('keeps balanced parentheses that belong to the URL', () => {
    const wiki = 'https://en.wikipedia.org/wiki/Foo_(bar)'
    expect(oscLinkUrlLabelLength(wiki, wiki)).toBeNull()
    expect(oscLinkUrlLabelLength(`${wiki}) x`, wiki)).toBe(wiki.length)
  })

  it('leaves the label alone when its visible URL is not the link target', () => {
    expect(oscLinkUrlLabelLength(`${PR}) は`, 'https://example.com/other')).toBeNull()
    expect(oscLinkUrlLabelLength(`${PR}) は`, 'file:///tmp/x')).toBeNull()
  })

  it('compares the visible URL and target after URL normalization', () => {
    expect(oscLinkUrlLabelLength('HTTPS://GitHub.com/a) x', 'https://github.com/a')).toBe(20)
  })
})
