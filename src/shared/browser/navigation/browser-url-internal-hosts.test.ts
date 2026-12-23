import { describe, expect, it } from 'vitest'
import {
  isEligibleLocalCertificateHost,
  looksLikeSearchQuery,
  normalizeBrowserNavigationUrl
} from './browser-url'

describe('internal addresses with paths or query params', () => {
  it('navigates single-label hosts with paths, queries, or fragments instead of searching', () => {
    expect(normalizeBrowserNavigationUrl('intranet/docs?token=secret', 'google')).toBe(
      'https://intranet/docs?token=secret'
    )
    expect(normalizeBrowserNavigationUrl('go/design', 'google')).toBe('https://go/design')
    expect(normalizeBrowserNavigationUrl('staging?api_key=123', 'google')).toBe(
      'https://staging/?api_key=123'
    )
    expect(normalizeBrowserNavigationUrl('intranet/', 'google')).toBe('https://intranet/')
    expect(normalizeBrowserNavigationUrl('intranet#section', 'google')).toBe(
      'https://intranet/#section'
    )
  })

  it('keeps bare single words and prose questions as search queries', () => {
    expect(looksLikeSearchQuery('intranet')).toBe(true)
    expect(looksLikeSearchQuery('why?')).toBe(true)
    expect(looksLikeSearchQuery('react hooks')).toBe(true)
    expect(normalizeBrowserNavigationUrl('why?', 'google')).toBe(
      'https://www.google.com/search?q=why%3F'
    )
    expect(normalizeBrowserNavigationUrl('c#', 'google')).toBe(
      'https://www.google.com/search?q=c%23'
    )
  })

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
    ['localhost', 'http://localhost/'],
    ['localhost:443/login', 'https://localhost/login'],
    ['192.168.1.20/Team Docs', 'http://192.168.1.20/Team%20Docs'],
    ['http://2.5', 'http://2.0.0.5/'],
    ['private!.dev?token=sample', 'https://private!.dev/?token=sample'],
    ['my_service:3000/health?x=1', 'http://my_service:3000/health?x=1'],
    ['my_app.local:3000', 'http://my_app.local:3000/'],
    ['my_app.local:443\\health', 'https://my_app.local/health'],
    ['example@my-app.local:443/x', 'https://example@my-app.local/x'],
    ['my_app.local/x', 'http://my_app.local/x'],
    ['my_service/docs', 'https://my_service/docs'],
    ['my_app.corp/x', 'https://my_app.corp/x'],
    ['münchen.de', 'https://xn--mnchen-3ya.de/'],
    ['ex%61mple.com', 'https://example.com/']
  ])('resolves %s from the address bar', (input, url) => {
    expect(normalizeBrowserNavigationUrl(input, 'google')).toBe(url)
  })

  it('opens a local development address without granting a certificate exception', () => {
    expect(normalizeBrowserNavigationUrl('my_app.localhost', 'google')).toBe(
      'http://my_app.localhost/'
    )
    expect(isEligibleLocalCertificateHost('my_app.localhost')).toBe(false)
  })

  it.each(['.gitignore', '*.ts', 'user.save()', 'a.b=c'])(
    'searches %s, which cannot be a host name, only when search is on',
    (input) => {
      expect(normalizeBrowserNavigationUrl(input)).toBe(`https://${input}/`)
      expect(normalizeBrowserNavigationUrl(input, 'google')).toBe(
        `https://www.google.com/search?q=${encodeURIComponent(input)}`
      )
    }
  )

  it('searches bare text only when its last label mixes scripts as no TLD does', () => {
    const resolve = (input: string) => normalizeBrowserNavigationUrl(input, 'google')
    expect(resolve('6.25전쟁')).toBe('https://www.google.com/search?q=6.25%EC%A0%84%EC%9F%81')
    // Real TLDs and anything with a URL component still open.
    expect(resolve('네이버.한국')).toBe('https://xn--950bt9s8xi.xn--3e0b707e/')
    expect(resolve('example.vermögensberatung')).toBe('https://example.xn--vermgensberatung-pwb/')
    expect(resolve('www.例え。jp')).toBe('https://www.xn--r8jz45g.jp/')
    expect(resolve('6.25전쟁?token=sample')).toBe('https://6.xn--25-j68jti/?token=sample')
  })

  it('leaves dotted numbers to the URL parser when search is off', () => {
    expect(normalizeBrowserNavigationUrl('2.5')).toBe('https://2.0.0.5/')
  })

  it('opens private IPv4 addresses over http and public ones over https', () => {
    expect(normalizeBrowserNavigationUrl('192.168.1.20:3000', 'google')).toBe(
      'http://192.168.1.20:3000/'
    )
    expect(normalizeBrowserNavigationUrl('10.0.0.5/app?x=1', 'google')).toBe(
      'http://10.0.0.5/app?x=1'
    )
    expect(normalizeBrowserNavigationUrl('100.64.0.1:3000', 'google')).toBe(
      'http://100.64.0.1:3000/'
    )
    expect(normalizeBrowserNavigationUrl('172.31.0.2:8080', 'google')).toBe(
      'http://172.31.0.2:8080/'
    )
    expect(normalizeBrowserNavigationUrl('172.32.0.2:8080', 'google')).toBe(
      'https://172.32.0.2:8080/'
    )
    expect(normalizeBrowserNavigationUrl('8.8.8.8', 'google')).toBe('https://8.8.8.8/')
    expect(normalizeBrowserNavigationUrl('192.168.1.20:443', 'google')).toBe(
      'https://192.168.1.20/'
    )
    expect(normalizeBrowserNavigationUrl('https://192.168.1.20:3000', 'google')).toBe(
      'https://192.168.1.20:3000/'
    )
  })

  it.each([
    ['[2001:db8::1]:443', 'https://[2001:db8::1]/'],
    ['[2001:DB8::1]:8080', 'https://[2001:db8::1]:8080/'],
    ['[2001:db8::1]', 'https://[2001:db8::1]/'],
    ['[2606:4700::1111]:8080/app?x=1', 'https://[2606:4700::1111]:8080/app?x=1'],
    ['[fc::1]:3000', 'https://[fc::1]:3000/'],
    ['[fec0::1]:3000', 'https://[fec0::1]:3000/'],
    ['[::ffff:8.8.8.8]:443', 'https://[::ffff:808:808]/'],
    ['[::ffff:808:808]:8080', 'https://[::ffff:808:808]:8080/'],
    ['[::1]:3000', 'http://[::1]:3000/'],
    ['[::1]:443', 'https://[::1]/'],
    ['[0:0:0:0:0:0:0:1]:3000', 'http://[::1]:3000/'],
    ['[::]:3000', 'http://[::]:3000/'],
    ['[fd00::1]:3000', 'http://[fd00::1]:3000/'],
    ['[fc00::1]:3000/app', 'http://[fc00::1]:3000/app'],
    ['[fc00::1]:443', 'https://[fc00::1]/'],
    ['[fe80::1]:3000', 'http://[fe80::1]:3000/'],
    ['[febf::1]:3000', 'http://[febf::1]:3000/'],
    ['[::ffff:127.0.0.1]:3000', 'http://[::ffff:7f00:1]:3000/'],
    ['[::ffff:192.168.1.5]:3000', 'http://[::ffff:c0a8:105]:3000/'],
    ['[::ffff:192.168.1.5]:443', 'https://[::ffff:c0a8:105]/'],
    ['http://[2001:db8::1]:3000', 'http://[2001:db8::1]:3000/']
  ])('opens %s at %s', (input, url) => {
    expect(normalizeBrowserNavigationUrl(input, 'google')).toBe(url)
  })

  it('navigates single-label host:port addresses over HTTP instead of rejecting them', () => {
    expect(normalizeBrowserNavigationUrl('devbox:3000', 'google')).toBe('http://devbox:3000/')
    expect(normalizeBrowserNavigationUrl('my-nas:5000', 'google')).toBe('http://my-nas:5000/')
    expect(normalizeBrowserNavigationUrl('RaspberryPi:8080/admin?tab=1#top', 'google')).toBe(
      'http://raspberrypi:8080/admin?tab=1#top'
    )
    // The parser rewrites this to public IPv4 8.8.8.8, which must not lose HTTPS.
    expect(normalizeBrowserNavigationUrl('0x08080808:8080', 'google')).toBe('https://8.8.8.8:8080/')
    // Absolute trailing-dot names keep HTTPS.
    expect(normalizeBrowserNavigationUrl('devbox.:3000', 'google')).toBe('https://devbox.:3000/')
    // Guest navigation guards pass no search engine; a custom scheme there stays an app launch.
    expect(normalizeBrowserNavigationUrl('devbox:3000')).toBe(null)
  })

  it('keeps malformed or scheme-like word:number text off the single-label host path', () => {
    for (const input of [
      'tel:911',
      'sms:12345',
      'javascript:1',
      'about:1',
      'c:80',
      'devbox:99999'
    ]) {
      expect(normalizeBrowserNavigationUrl(input, 'google')).toBe(null)
    }
    expect(normalizeBrowserNavigationUrl('user:pass@devbox:3000', 'google')).toBe(null)
  })
})
