import { describe, expect, it } from 'vitest'
import { parseGeneratedPullRequestFields } from './pull-request-generation'

const FALLBACK = {
  base: 'main',
  currentTitle: 'Fallback title',
  currentBody: 'Fallback body',
  currentDraft: false
}

describe('parseGeneratedPullRequestFields', () => {
  it('strips leading reasoning blocks even when they contain braces before the JSON payload', () => {
    const raw =
      '<think>Inspect {foo} and {bar} changes in the diff.</think>\n' +
      '```json\n{"base":"main","title":"Fix parser.","body":"## Problem\\nDetails","draft":false}\n```'
    expect(parseGeneratedPullRequestFields(raw, FALLBACK)).toEqual({
      base: 'main',
      title: 'Fix parser',
      body: '## Problem\nDetails',
      draft: false
    })

    const kimiRaw =
      '◁think▷Compare {a: 1} against {b: 2}◁/think▷\n' +
      '{"base":"dev","title":"Update config","body":"Body text","draft":true}'
    expect(parseGeneratedPullRequestFields(kimiRaw, FALLBACK)).toEqual({
      base: 'dev',
      title: 'Update config',
      body: 'Body text',
      draft: true
    })
  })

  it('rejects top-level JSON arrays as non-objects even after prose prefixes', () => {
    expect(() => parseGeneratedPullRequestFields('[]', FALLBACK)).toThrow(
      'Expected a JSON object.'
    )
    expect(() =>
      parseGeneratedPullRequestFields('[{"base":"main","title":"Nope"}]', FALLBACK)
    ).toThrow('Expected a JSON object.')
    expect(() =>
      parseGeneratedPullRequestFields('```json\n[{"base":"main","title":"Nope"}]\n```', FALLBACK)
    ).toThrow('Expected a JSON object.')
    expect(() =>
      parseGeneratedPullRequestFields(
        '<think>{note}</think>\nHere:\n```json\n[{"title":"Nope"}]\n```',
        FALLBACK
      )
    ).toThrow('Expected a JSON object.')
  })

  it('keeps prose-prefixed object payloads working including bracketed prose tags', () => {
    expect(
      parseGeneratedPullRequestFields(
        '[Note] Here is the PR:\n{"base":"main","title":"Fix [1m] bug","body":"Body","draft":false}',
        FALLBACK
      )
    ).toEqual({
      base: 'main',
      title: 'Fix [1m] bug',
      body: 'Body',
      draft: false
    })
  })

  it('does not treat a non-fenced 3-character first line as an opening code fence', () => {
    const raw = '{  \n"base":"main","title":"Keep title","body":"Body","draft":false}\n```'
    expect(parseGeneratedPullRequestFields(raw, FALLBACK)).toEqual({
      base: 'main',
      title: 'Keep title',
      body: 'Body',
      draft: false
    })
  })
})
