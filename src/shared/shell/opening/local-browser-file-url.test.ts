import { describe, expect, it } from 'vitest'
import { ORCA_BROWSER_BLANK_URL } from '../../browser/browser-blank-page'
import {
  hasSafeExternalLocalBrowserFileExtension,
  normalizeExternalLocalBrowserFileUrl
} from './local-browser-file-url'

describe('normalizeExternalLocalBrowserFileUrl', () => {
  it('accepts local Windows and POSIX web-document file URLs with query, hash, and encoded spaces', () => {
    expect(
      normalizeExternalLocalBrowserFileUrl('file:///D:/Desktop/demos/fliggy-fusion-v5/index.html')
    ).toBe('file:///D:/Desktop/demos/fliggy-fusion-v5/index.html')
    expect(
      normalizeExternalLocalBrowserFileUrl(
        'file:///D:/My%20Demos/app/index.html?view=card&mode=1#section-2'
      )
    ).toBe('file:///D:/My%20Demos/app/index.html?view=card&mode=1#section-2')
    expect(
      normalizeExternalLocalBrowserFileUrl('file:///Users/alice/projects/proto/INDEX.HTML')
    ).toBe('file:///Users/alice/projects/proto/INDEX.HTML')
    expect(
      normalizeExternalLocalBrowserFileUrl('file://localhost/Users/alice/demo/page.htm#top')
    ).toBe('file:///Users/alice/demo/page.htm#top')
    expect(normalizeExternalLocalBrowserFileUrl('file:///tmp/diagram.svg')).toBe(
      'file:///tmp/diagram.svg'
    )
    expect(normalizeExternalLocalBrowserFileUrl('file:///tmp/spec.pdf#page=2')).toBe(
      'file:///tmp/spec.pdf#page=2'
    )
    expect(normalizeExternalLocalBrowserFileUrl('file:///tmp/snapshot.mhtml')).toBe(
      'file:///tmp/snapshot.mhtml'
    )
    expect(normalizeExternalLocalBrowserFileUrl('file:///tmp/page.xhtml')).toBe(
      'file:///tmp/page.xhtml'
    )
  })

  it('rejects blank pages, non-file schemes, and http(s) URLs', () => {
    expect(normalizeExternalLocalBrowserFileUrl('')).toBeNull()
    expect(normalizeExternalLocalBrowserFileUrl('about:blank')).toBeNull()
    expect(normalizeExternalLocalBrowserFileUrl(ORCA_BROWSER_BLANK_URL)).toBeNull()
    expect(normalizeExternalLocalBrowserFileUrl('https://example.com/index.html')).toBeNull()
    expect(normalizeExternalLocalBrowserFileUrl('javascript:alert(1)')).toBeNull()
    expect(normalizeExternalLocalBrowserFileUrl('data:text/html,<h1>hi</h1>')).toBeNull()
    expect(normalizeExternalLocalBrowserFileUrl('chrome://settings')).toBeNull()
    expect(
      normalizeExternalLocalBrowserFileUrl('devtools://devtools/bundled/inspector.html')
    ).toBeNull()
  })

  it('rejects executables, scripts, archives, directories, and Windows filename tricks', () => {
    expect(normalizeExternalLocalBrowserFileUrl('file:///C:/Windows/System32/cmd.exe')).toBeNull()
    expect(normalizeExternalLocalBrowserFileUrl('file:///D:/Desktop/run.bat')).toBeNull()
    expect(normalizeExternalLocalBrowserFileUrl('file:///D:/Desktop/run.ps1')).toBeNull()
    expect(normalizeExternalLocalBrowserFileUrl('file:///Users/alice/install.sh')).toBeNull()
    expect(normalizeExternalLocalBrowserFileUrl('file:///Applications/Evil.app')).toBeNull()
    expect(normalizeExternalLocalBrowserFileUrl('file:///D:/Desktop/demos/')).toBeNull()
    expect(normalizeExternalLocalBrowserFileUrl('file:///D:/Desktop/demos/.html')).toBeNull()
    expect(
      normalizeExternalLocalBrowserFileUrl('file:///D:/Desktop/demos/index.html:stream')
    ).toBeNull()
    expect(normalizeExternalLocalBrowserFileUrl('file:///D:/Desktop/demos/index.html.')).toBeNull()
    expect(
      normalizeExternalLocalBrowserFileUrl('file:///D:/Desktop/demos/index.html%20')
    ).toBeNull()
  })

  it('rejects remote UNC hosts, four-slash UNC URIs, encoded backslashes, and malformed encoding', () => {
    expect(normalizeExternalLocalBrowserFileUrl('file://remote-server/share/index.html')).toBeNull()
    expect(
      normalizeExternalLocalBrowserFileUrl('file:////remote-server/share/index.html')
    ).toBeNull()
    expect(
      normalizeExternalLocalBrowserFileUrl('file:///%5C%5Cremote-server%5Cshare%5Cindex.html')
    ).toBeNull()
    expect(
      normalizeExternalLocalBrowserFileUrl('file:///D:/Desktop/%E0%A4%A/index.html')
    ).toBeNull()
  })
})

describe('hasSafeExternalLocalBrowserFileExtension', () => {
  it('checks filesystem paths consistently across POSIX and Windows separators', () => {
    expect(hasSafeExternalLocalBrowserFileExtension('D:\\Desktop\\demos\\index.html')).toBe(true)
    expect(hasSafeExternalLocalBrowserFileExtension('/Users/alice/demo/doc.pdf')).toBe(true)
    expect(hasSafeExternalLocalBrowserFileExtension('C:\\Windows\\System32\\cmd.exe')).toBe(false)
    expect(hasSafeExternalLocalBrowserFileExtension('D:\\Desktop\\demos\\')).toBe(false)
  })
})
