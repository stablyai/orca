import { expect, it } from 'vitest'
import { parseChromeWebStoreExtensionInput } from './browser-extension-webstore'

it('resolves Web Store links to canonical Chrome extension IDs', () => {
  const id = 'cjpalhdlnbpafiamejdnhcphjbkeiagm'
  const uppercaseId = 'CJPALHDLNBPAFIAMEJDNHCPHJBKEIAGM'
  const mixedCaseId = 'cjpalhdlnbpafiameJDNHCPHJBKEIAGM'
  const current = 'https://chromewebstore.google.com/detail'
  const legacy = 'https://chrome.google.com/webstore/detail'

  const cases = [
    [`${current}/ublock-origin/${uppercaseId}`, id],
    [`${legacy}/ublock-origin/${mixedCaseId}`, id],
    [`${current}/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa/${uppercaseId}`, id],
    [`${current}/${id}/reviews`, id],
    [`https://chromewebstore.google.com.example.com/detail/${uppercaseId}`, null],
    [`http://chromewebstore.google.com/detail/${uppercaseId}`, null]
  ] as const

  for (const [input, expected] of cases) {
    expect.soft(parseChromeWebStoreExtensionInput(input), input).toBe(expected)
  }
})
