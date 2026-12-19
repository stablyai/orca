import { expect, it } from 'vitest'
import { DocumentSourceRequest, DocumentWriteRequest } from './artifacts-params'

it('keeps document publication and lookup on the host-configured cloud authority', () => {
  const source = { sourceKey: 'file:report.md' }
  const request = {
    ...source,
    content: '# Approved report',
    contentType: 'text/markdown',
    fileName: 'report.md',
    expectedScopeKey: '0'.repeat(64),
    expectedShareUrl: null
  }
  expect(DocumentSourceRequest.safeParse(source).success).toBe(true)
  expect(DocumentWriteRequest.safeParse(request).success).toBe(true)
  expect(DocumentWriteRequest.safeParse({ ...request, expectedScopeKey: undefined }).success).toBe(
    false
  )
  for (const options of [{ apiUrl: 'https://example.invalid' }, { authToken: 'synthetic' }]) {
    expect(DocumentSourceRequest.safeParse({ ...source, ...options }).success).toBe(false)
    expect(DocumentWriteRequest.safeParse({ ...request, ...options }).success).toBe(false)
  }
})
