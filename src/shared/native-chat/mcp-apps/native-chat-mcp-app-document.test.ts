import { describe, expect, it } from 'vitest'
import { buildMcpAppDocument } from './native-chat-mcp-app-document'

describe('buildMcpAppDocument', () => {
  it("parses the host's policy before any of the app's own markup", () => {
    const appPolicy = '<meta http-equiv="Content-Security-Policy" content="default-src *">'
    const build = (lead: string) =>
      buildMcpAppDocument({
        html: `${lead}<!DOCTYPE html>${appPolicy}<script>run()</script>`,
        csp: { connectDomains: ['https://api.example.com'], resourceDomains: ['https://esm.sh'] },
        colorScheme: 'dark',
        proof: 'proof'
      })
    const hostPolicy =
      '<meta http-equiv="Content-Security-Policy" content="default-src \'none\'; ' +
      "script-src 'unsafe-inline' https://esm.sh; style-src 'unsafe-inline' https://esm.sh; " +
      'img-src data: blob: https://esm.sh; font-src data: https://esm.sh; ' +
      'media-src data: blob: https://esm.sh; connect-src https://api.example.com https://esm.sh; ' +
      "frame-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'\">"
    // A no-break space is no whitespace to the HTML parser: it would start the body.
    for (const lead of ['\uFEFF', '\n ', '\u00A0']) {
      const document = build(lead)
      expect(document.startsWith(`<!doctype html>${hostPolicy}`)).toBe(true)
      expect(document.indexOf(appPolicy)).toBeGreaterThan(document.indexOf('<script>(function'))
    }
  })

  it('lets an app fetch its declared media resource origins like the Suno player stream', () => {
    const document = buildMcpAppDocument({
      html: '<p>player</p>',
      csp: {
        connectDomains: ['https://api.suno.com'],
        resourceDomains: ['https://api.suno.com', 'https://cdn2.suno.ai', 'https://cdn1.suno.ai']
      },
      colorScheme: 'dark',
      proof: 'proof'
    })
    expect(document).toContain(
      'connect-src https://api.suno.com https://cdn2.suno.ai https://cdn1.suno.ai'
    )
  })
})
