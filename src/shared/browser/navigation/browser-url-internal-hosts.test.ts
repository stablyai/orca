import { describe, expect, it } from 'vitest'
import { isEligibleLocalCertificateHost, normalizeBrowserNavigationUrl } from './browser-url'

describe('internal addresses with paths or query params', () => {
  it.each([
    ['24/7', 'https://www.google.com/search?q=24%2F7'],
    ['10/2.5', 'https://www.google.com/search?q=10%2F2.5'],
    ['2.5/10', 'https://www.google.com/search?q=2.5%2F10'],
    ['1./2.', 'https://www.google.com/search?q=1.%2F2.'],
    ['127.1/24', 'http://127.0.0.1/24'],
    ['10:30', 'https://www.google.com/search?q=10%3A30'],
    ['00:30', 'https://www.google.com/search?q=00%3A30'],
    ['0:3000', 'http://0.0.0.0:3000/'],
    ['3:1', 'https://www.google.com/search?q=3%3A1'],
    ['8080:80', 'https://www.google.com/search?q=8080%3A80'],
    ['1000000:1', 'https://www.google.com/search?q=1000000%3A1'],
    ['2.5', 'https://www.google.com/search?q=2.5'],
    ['3.14', 'https://www.google.com/search?q=3.14'],
    ['10.5', 'https://www.google.com/search?q=10.5'],
    ['1.2.3', 'https://www.google.com/search?q=1.2.3'],
    ['0.4.2', 'https://www.google.com/search?q=0.4.2'],
    ['192.168.1', 'https://www.google.com/search?q=192.168.1'],
    ['127.1', 'http://127.0.0.1/'],
    ['127.0.1', 'http://127.0.0.1/'],
    ['10.0.0.5', 'http://10.0.0.5/'],
    ['192.168.1.1:8080', 'http://192.168.1.1:8080/'],
    ['10.5:3000', 'http://10.0.0.5:3000/'],
    ['1.2.3/x', 'https://1.2.0.3/x'],
    ['example.com', 'https://example.com/'],
    // Why: an ideographic full stop from a CJK keyboard sent this to search instead of GitHub.
    ['github。com', 'https://github.com/'],
    ['github。com?q=1', 'https://github.com/?q=1'],
    // Why: a space inside a query value sent the whole address to the search engine.
    ['github.com/search?q=react hooks', 'https://github.com/search?q=react%20hooks'],
    // Why: a space in a folder name sent the whole private path to the search engine.
    [
      'github.com/acme/docs/blob/main/Release Notes/v2.md',
      'https://github.com/acme/docs/blob/main/Release%20Notes/v2.md'
    ],
    [
      'github.com/docs error in src/main/index.ts',
      'https://www.google.com/search?q=github.com%2Fdocs%20error%20in%20src%2Fmain%2Findex.ts'
    ],
    [
      'github.com/acme/docs client/server',
      'https://www.google.com/search?q=github.com%2Facme%2Fdocs%20client%2Fserver'
    ],
    [
      'github.com/acme/docs/issues gitlab.com:8443/x',
      'https://www.google.com/search?q=github.com%2Facme%2Fdocs%2Fissues%20gitlab.com%3A8443%2Fx'
    ],
    ['你好。thanks', 'https://www.google.com/search?q=%E4%BD%A0%E5%A5%BD%E3%80%82thanks'],
    ['report.pdf?token=x', 'https://report.pdf/?token=x'],
    ['wiki.acme', 'https://wiki.acme/'],
    ['localhost', 'http://localhost/'],
    ['localhost:443/login', 'https://localhost/login'],
    ['192.168.1.20/Team Docs', 'http://192.168.1.20/Team%20Docs'],
    ['http://2.5', 'http://2.0.0.5/'],
    ['private!.dev?token=sample', 'https://private!.dev/?token=sample'],
    ['my_service:3000/health?x=1', 'http://my_service:3000/health?x=1'],
    ['my_app.local:3000', 'http://my_app.local:3000/'],
    ['my_app.local:443/health', 'https://my_app.local/health'],
    ['example@my-app.local:443/x', 'https://example@my-app.local/x'],
    ['my_app.local/x', 'https://my_app.local/x'],
    ['my_app.corp/x', 'https://my_app.corp/x'],
    ['münchen.de', 'https://xn--mnchen-3ya.de/'],
    ['ex%61mple.com', 'https://example.com/']
  ])('resolves %s from the address bar', (input, url) => {
    expect(normalizeBrowserNavigationUrl(input, 'google')).toBe(url)
  })

  it.each([
    ['site:github.com', 'site%3Agithub.com'],
    ['site:github.com/stablyai', 'site%3Agithub.com%2Fstablyai'],
    ['related:foo.com', 'related%3Afoo.com'],
    ['from:alice@example.com', 'from%3Aalice%40example.com'],
    ['inurl:login', 'inurl%3Alogin'],
    ['intitle:orca', 'intitle%3Aorca'],
    ['std::vector', 'std%3A%3Avector'],
    ['File::open', 'File%3A%3Aopen']
  ])('searches the lone operator or code name %s', (input, query) => {
    expect(normalizeBrowserNavigationUrl(input, 'google')).toBe(
      `https://www.google.com/search?q=${query}`
    )
  })

  it.each([
    'site:',
    'link:',
    'link:db',
    'site:localhost:3000',
    'site:app.localhost',
    'site:192.168.1.5',
    'site:192.168.1.5:8080',
    'site:10.0.0.0x1',
    'site:wiki.corp.local',
    'site:Wiki.Corp.LOCAL./runbook',
    'site:wiki.corp.internal',
    'site:nas.lan',
    'site:nas.home',
    'site:nas.home.arpa',
    'site:wiki.corp',
    'site:wiki.intranet',
    'from:alice@mail.corp',
    'link:https://intranet/doc?token=abc',
    'site:https://user:pw@host.com',
    'site:example.com?token=abc',
    'site:example.com:8443',
    'from:bob:pw@10.0.0.1',
    'cache:pw@10.0.0.1:6379/0',
    'fe80::1',
    'fd12::a,fd12::b',
    'user::pw@host.com',
    'vault::open?token=abc',
    'vault::open#token'
  ])('never sends the lone operator %s to a search engine', (input) => {
    expect(normalizeBrowserNavigationUrl(input, 'google')).toBeNull()
  })

  it('only relaxes underscore hosts for typed input and keeps certificate checks strict', () => {
    expect(normalizeBrowserNavigationUrl('my_app.local:3000')).toBe('https://my_app.local:3000/')
    expect(isEligibleLocalCertificateHost('my_app.localhost')).toBe(false)
  })
})

describe('a Windows path pasted with the quotes of "Copy as path"', () => {
  it.each([
    ['"C:\\Users\\ana\\report.html"', 'file:///C:/Users/ana/report.html'],
    ['"C:\\Users\\ana\\My Site\\index.html"', 'file:///C:/Users/ana/My%20Site/index.html'],
    ['"\\\\nas\\docs\\index.html"', 'file://nas/docs/index.html'],
    ['"hello world"', 'https://www.google.com/search?q=%22hello%20world%22'],
    ['"/etc/hosts"', 'https://www.google.com/search?q=%22%2Fetc%2Fhosts%22']
  ])('opens typed %s as %s', (typed, expected) => {
    expect(normalizeBrowserNavigationUrl(typed, 'google')).toBe(expected)
  })

  it('does not become a file address for navigation that was not typed', () => {
    expect(normalizeBrowserNavigationUrl('"C:\\Users\\ana\\report.html"')).not.toMatch(/^file:/)
  })
})

describe('a URL pasted with the quotes or brackets around it', () => {
  it.each([
    ['"https://example.com/docs"', 'https://example.com/docs'],
    ["'http://localhost:3000'", 'http://localhost:3000/'],
    ['<https://example.com/a?b=1>', 'https://example.com/a?b=1'],
    ['(https://example.com/wiki/Orca_(film))', 'https://example.com/wiki/Orca_(film)'],
    ['"https://example.com/?q=(https:)"', 'https://example.com/?q=(https:)'],
    ['\u201chttps://example.com\u201d', 'https://example.com/']
  ])('opens typed %s as %s', (typed, expected) => {
    expect(normalizeBrowserNavigationUrl(typed, 'google')).toBe(expected)
  })
})
