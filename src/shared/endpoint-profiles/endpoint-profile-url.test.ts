import { describe, expect, it } from 'vitest'
import {
  endpointModelsUrl,
  normalizeEndpointBaseUrl,
  parseEndpointModelIds
} from './endpoint-profile-url'

describe('normalizeEndpointBaseUrl', () => {
  it('accepts https and trims trailing slashes', () => {
    expect(normalizeEndpointBaseUrl(' https://api.example.com/v1/// ')).toBe(
      'https://api.example.com/v1'
    )
  })

  it('rejects a path that grows past the limit once percent-encoded', () => {
    expect(() => normalizeEndpointBaseUrl(`https://api.example.com/${'é'.repeat(400)}`)).toThrow(
      /full base URL/
    )
  })

  it('allows http only for loopback hosts', () => {
    expect(normalizeEndpointBaseUrl('http://localhost:4000/v1')).toBe('http://localhost:4000/v1')
    expect(normalizeEndpointBaseUrl('http://127.0.0.1:8080')).toBe('http://127.0.0.1:8080')
    expect(() => normalizeEndpointBaseUrl('http://api.example.com/v1')).toThrow(/https/)
    expect(() => normalizeEndpointBaseUrl('http://localhost.evil.example/v1')).toThrow(/https/)
    expect(() => normalizeEndpointBaseUrl('ftp://api.example.com')).toThrow(/https/)
  })

  it('rejects credentials, queries and fragments without echoing them', () => {
    for (const bad of [
      'https://user:secret@api.example.com',
      'https://api.example.com/v1?key=secret',
      'https://api.example.com/v1#secret'
    ]) {
      expect(() => normalizeEndpointBaseUrl(bad)).toThrow()
      try {
        normalizeEndpointBaseUrl(bad)
      } catch (error) {
        expect(String(error)).not.toContain('secret')
      }
    }
  })
})

describe('endpointModelsUrl', () => {
  it('lists models under the OpenAI base as-is', () => {
    expect(
      endpointModelsUrl('openai', 'https://token-plan.maas.qwencloudapi.com/compatible-mode/v1')
    ).toBe('https://token-plan.maas.qwencloudapi.com/compatible-mode/v1/models')
  })

  it('adds /v1 under an Anthropic base that lacks it', () => {
    expect(
      endpointModelsUrl('anthropic', 'https://token-plan.maas.qwencloudapi.com/apps/anthropic')
    ).toBe('https://token-plan.maas.qwencloudapi.com/apps/anthropic/v1/models')
    expect(endpointModelsUrl('anthropic', 'https://api.example.com/v1')).toBe(
      'https://api.example.com/v1/models'
    )
  })
})

describe('parseEndpointModelIds', () => {
  it('reads an OpenAI model list', () => {
    expect(
      parseEndpointModelIds({
        object: 'list',
        data: [
          { id: 'qwen3-max', object: 'model' },
          { id: 'qwen3-coder-plus' },
          { id: 'qwen3-max' }
        ]
      })
    ).toEqual(['qwen3-max', 'qwen3-coder-plus'])
  })

  it('reads an Anthropic model list', () => {
    expect(
      parseEndpointModelIds({
        data: [{ type: 'model', id: 'claude-x', display_name: 'X' }],
        has_more: false,
        first_id: 'claude-x'
      })
    ).toEqual(['claude-x'])
  })

  it('skips malformed entries and rejects non-lists', () => {
    expect(parseEndpointModelIds({ data: [null, 3, { id: 7 }, { id: '' }, { id: 'ok' }] })).toEqual(
      ['ok']
    )
    expect(parseEndpointModelIds({ error: 'nope' })).toBeNull()
    expect(parseEndpointModelIds({ data: 'x' })).toBeNull()
    expect(parseEndpointModelIds(null)).toBeNull()
  })
})
