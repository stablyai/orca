import { expect, it } from 'vitest'
import { normalizeBrowserNavigationUrl, resolveBrowserNavigationTarget } from './browser-url'

it('searches spaced unknown-scheme prose only when search is enabled and keeps URL-shaped schemes out of search', () => {
  const pastedError = 'TypeError: Cannot read properties of undefined'

  expect(resolveBrowserNavigationTarget(pastedError, 'google')).toEqual({
    url: 'https://www.google.com/search?q=TypeError%3A%20Cannot%20read%20properties%20of%20undefined',
    isSearch: true
  })
  expect(normalizeBrowserNavigationUrl('error: listen EADDRINUSE', 'google')).toBe(
    'https://www.google.com/search?q=error%3A%20listen%20EADDRINUSE'
  )
  expect(normalizeBrowserNavigationUrl('site:github.com orca', 'google')).toBe(
    'https://www.google.com/search?q=site%3Agithub.com%20orca'
  )
  expect(normalizeBrowserNavigationUrl('site:https://github.com orca', 'google')).toBe(
    'https://www.google.com/search?q=site%3Ahttps%3A%2F%2Fgithub.com%20orca'
  )
  expect(normalizeBrowserNavigationUrl('from:alice@example.com invoice', 'google')).toBe(
    'https://www.google.com/search?q=from%3Aalice%40example.com%20invoice'
  )
  expect(normalizeBrowserNavigationUrl('define: idempotent', 'google')).toBe(
    'https://www.google.com/search?q=define%3A%20idempotent'
  )
  expect(normalizeBrowserNavigationUrl('error:404 not found', 'google')).toBe(
    'https://www.google.com/search?q=error%3A404%20not%20found'
  )
  expect(normalizeBrowserNavigationUrl('error:404 не найдено', 'google')).toBe(
    'https://www.google.com/search?q=error%3A404%20%D0%BD%D0%B5%20%D0%BD%D0%B0%D0%B9%D0%B4%D0%B5%D0%BD%D0%BE'
  )
  expect(normalizeBrowserNavigationUrl('JavaScript: The Good Parts', 'google')).toBe(
    'https://www.google.com/search?q=JavaScript%3A%20The%20Good%20Parts'
  )
  expect(normalizeBrowserNavigationUrl('TypeError:\u00a0Cannot', 'google')).toBe(
    'https://www.google.com/search?q=TypeError%3A%C2%A0Cannot'
  )
  expect(normalizeBrowserNavigationUrl('error:\tlisten', 'google')).toBe(
    'https://www.google.com/search?q=error%3A%09listen'
  )
  expect(normalizeBrowserNavigationUrl('Note: see https://example.com', 'google')).toBe(
    'https://www.google.com/search?q=Note%3A%20see%20https%3A%2F%2Fexample.com'
  )
  expect(
    normalizeBrowserNavigationUrl('Note: email alice@example.com about the release', 'google')
  ).toBe(
    'https://www.google.com/search?q=Note%3A%20email%20alice%40example.com%20about%20the%20release'
  )
  expect(normalizeBrowserNavigationUrl('Contact: alice@example.com', 'google')).toBe(
    'https://www.google.com/search?q=Contact%3A%20alice%40example.com'
  )
  expect(normalizeBrowserNavigationUrl('error:contact alice@example.com for help', 'google')).toBe(
    'https://www.google.com/search?q=error%3Acontact%20alice%40example.com%20for%20help'
  )
  expect(
    normalizeBrowserNavigationUrl('error:contact alice@example.com:3000 for help', 'google')
  ).toBe(
    'https://www.google.com/search?q=error%3Acontact%20alice%40example.com%3A3000%20for%20help'
  )
  expect(normalizeBrowserNavigationUrl('TypeError: cannot resolve @scope/pkg', 'google')).toBe(
    'https://www.google.com/search?q=TypeError%3A%20cannot%20resolve%20%40scope%2Fpkg'
  )
  expect(normalizeBrowserNavigationUrl('TypeError:cannot resolve @scope/pkg', 'google')).toBe(
    'https://www.google.com/search?q=TypeError%3Acannot%20resolve%20%40scope%2Fpkg'
  )
  expect(normalizeBrowserNavigationUrl(`line:42${'\u00a0'.repeat(30)}at foo`, 'google')).toBe(
    `https://www.google.com/search?q=line%3A42${'%C2%A0'.repeat(30)}at%20foo`
  )

  // Validation callers (no search engine) continue rejecting non-web schemes.
  expect(normalizeBrowserNavigationUrl(pastedError)).toBe(null)
  expect(normalizeBrowserNavigationUrl('javascript: alert(1)')).toBe(null)

  // Spaced valid web/local URLs stay navigation targets rather than searches.
  expect(resolveBrowserNavigationTarget('https://example.com/foo bar', 'google')).toEqual({
    url: 'https://example.com/foo%20bar',
    isSearch: false
  })
  expect(resolveBrowserNavigationTarget('localhost:3000/foo bar', 'google')).toEqual({
    url: 'http://localhost:3000/foo%20bar',
    isSearch: false
  })

  // Single-label host:port navigates like localhost:3000 rather than leaking to search.
  expect(resolveBrowserNavigationTarget('devbox:3000/foo bar', 'google')).toEqual({
    url: 'http://devbox:3000/foo%20bar',
    isSearch: false
  })
  expect(normalizeBrowserNavigationUrl('intranet:8080?q=a b', 'google')).toBe(
    'http://intranet:8080/?q=a%20b'
  )
  expect(normalizeBrowserNavigationUrl('intranet:8080#top section', 'google')).toBe(
    'http://intranet:8080/#top%20section'
  )

  // Malformed host:port text, hierarchical/wrapped schemes, query deep links, data/mailto URIs, and spaceless schemes never leak to search.
  const rejectedWithSearch = [
    'devbox:3000\\foo bar',
    'intranet:8080/docs page\nmore text',
    'intranet:80\t80/docs page',
    'intranet:8080 /private report',
    'intranet:8080 ?q=a b',
    'intranet:8080\u00a0/private report',
    'intranet:8080\u200B/private report',
    'intranet:8080%09/private report',
    'admin:secret@db.internal/my table',
    'user:pass@devbox:3000/my repo',
    'user:my secret@devbox:3000/private repo',
    'user:my secret@devbox:3000',
    'user:my secret@db.internal',
    'user:my secret@[::1]:3000/private repo',
    'user:my p@ss@devbox:3000/private repo',
    'user:my secret@devbox:3000 /private repo',
    'ssh://user:pass@devbox/my repo',
    'postgres://admin:secret@db.internal/my table',
    'ftp://intranet/my file',
    'ftp:intranet/my file',
    'ws://devbox:3000/my path',
    'custom:///my file',
    'view-source:https://intranet.corp/secret page',
    'blob:https://intranet.corp/abc def',
    'filesystem:https://intranet.corp/temporary/a b',
    'jar:file:///home/u/a b.jar!/x',
    'feed:https://intranet/my page',
    'sms:+15551234?body=secret text',
    'slack:open?team=T1&id=secret token',
    'magnet:?xt=urn:btih:abc&dn=my file',
    'data:text/html, <h1>secret</h1>',
    'data:text/html; charset=utf-8,<h1>secret token</h1>',
    'data: text/html,<h1>a b</h1>',
    'mailto:alice@corp.internal?subject=hi there',
    'mailto:?subject=hi there',
    'javascript:alert(1)',
    'mailto:a@b.com'
  ]
  expect(
    rejectedWithSearch.filter((input) => normalizeBrowserNavigationUrl(input, 'google') !== null)
  ).toEqual([])
})
