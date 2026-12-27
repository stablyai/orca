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

  it('only relaxes underscore hosts for typed input and keeps certificate checks strict', () => {
    expect(normalizeBrowserNavigationUrl('my_app.local:3000')).toBe('https://my_app.local:3000/')
    expect(isEligibleLocalCertificateHost('my_app.localhost')).toBe(false)
  })
})
