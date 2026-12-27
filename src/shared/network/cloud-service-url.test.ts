import { describe, expect, it } from 'vitest'
import { cleanCloudServiceOrigin, cleanCloudServiceUrl } from './cloud-service-url'

describe('cleanCloudServiceOrigin', () => {
  it('rejects a path that becomes the root only after cleaning drops a trailing slash', () => {
    expect(cleanCloudServiceUrl('https://example.com//', false)).toBe('https://example.com/')
    expect(cleanCloudServiceOrigin('https://example.com//', false)).toBeNull()
  })

  it('keeps accepting a service URL with only an optional root slash', () => {
    expect(cleanCloudServiceOrigin('https://example.com', false)).toBe('https://example.com')
    expect(cleanCloudServiceOrigin('https://example.com/', false)).toBe('https://example.com')
    expect(cleanCloudServiceOrigin('https://example.com//api/', false)).toBeNull()
  })
})
