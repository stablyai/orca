import { describe, expect, it } from 'vitest'
import { normalizeMultiLineTabReferencePaste, parseTabReferenceQuery } from './parsed-tab-reference'

const SESSION_A = '67e09b03-9a77-4afe-8437-531ebb75b110'
const SESSION_B = '3502c3d2-3716-484c-8776-2f46cd270ac4'

describe('parseTabReferenceQuery', () => {
  it('parses a multi-line Copy Tab ID chat block', () => {
    expect(
      parseTabReferenceQuery(
        `orcaTabId: structured-agent-session-${SESSION_A}\ntabKind: chat\norcaSessionId: ${SESSION_A}`
      )
    ).toEqual({
      hasExplicitPrefix: true,
      orcaTabId: `structured-agent-session-${SESSION_A}`,
      tabKind: 'chat',
      orcaSessionId: SESSION_A,
      terminalTabId: null,
      browserPageId: null,
      filePath: null,
      bareUuid: null
    })
  })

  it('parses newline-stripped concatenated input paste from single-line inputs', () => {
    expect(
      parseTabReferenceQuery(
        `orcaTabId: structured-agent-session-${SESSION_A}tabKind: chatorcaSessionId: ${SESSION_A}`
      )
    ).toEqual({
      hasExplicitPrefix: true,
      orcaTabId: `structured-agent-session-${SESSION_A}`,
      tabKind: 'chat',
      orcaSessionId: SESSION_A,
      terminalTabId: null,
      browserPageId: null,
      filePath: null,
      bareUuid: null
    })
  })

  it('preserves spaces, colons, Windows drive letters, and embedded field names inside filePath', () => {
    expect(
      parseTabReferenceQuery(
        'orcaTabId: tab-2 tabKind: editor filePath: C:\\Users\\dev\\my project\\a:b.ts'
      )
    ).toEqual({
      hasExplicitPrefix: true,
      orcaTabId: 'tab-2',
      tabKind: 'editor',
      orcaSessionId: null,
      terminalTabId: null,
      browserPageId: null,
      filePath: 'C:\\Users\\dev\\my project\\a:b.ts',
      bareUuid: null
    })

    expect(
      parseTabReferenceQuery(
        'orcaTabId: tab-2 tabKind: editor filePath: /repo/myorcaSessionId:notes.ts'
      )
    ).toEqual({
      hasExplicitPrefix: true,
      orcaTabId: 'tab-2',
      tabKind: 'editor',
      orcaSessionId: null,
      terminalTabId: null,
      browserPageId: null,
      filePath: '/repo/myorcaSessionId:notes.ts',
      bareUuid: null
    })
  })

  it('parses single-line orcaSessionId and orca_session_id prefixes', () => {
    expect(parseTabReferenceQuery(`orcaSessionId: ${SESSION_A}`)).toEqual({
      hasExplicitPrefix: true,
      orcaTabId: null,
      tabKind: null,
      orcaSessionId: SESSION_A,
      terminalTabId: null,
      browserPageId: null,
      filePath: null,
      bareUuid: null
    })

    expect(parseTabReferenceQuery(`orca_session_id:${SESSION_A}`)).toEqual({
      hasExplicitPrefix: true,
      orcaTabId: null,
      tabKind: null,
      orcaSessionId: SESSION_A,
      terminalTabId: null,
      browserPageId: null,
      filePath: null,
      bareUuid: null
    })

    expect(parseTabReferenceQuery(`structured-agent-session-${SESSION_A}`)).toEqual({
      hasExplicitPrefix: true,
      orcaTabId: `structured-agent-session-${SESSION_A}`,
      tabKind: 'chat',
      orcaSessionId: SESSION_A,
      terminalTabId: null,
      browserPageId: null,
      filePath: null,
      bareUuid: null
    })
  })

  it('parses bare UUIDs and lowercases them', () => {
    expect(parseTabReferenceQuery(SESSION_B.toUpperCase())).toEqual({
      hasExplicitPrefix: false,
      orcaTabId: SESSION_B,
      tabKind: null,
      orcaSessionId: SESSION_B,
      terminalTabId: SESSION_B,
      browserPageId: SESSION_B,
      filePath: null,
      bareUuid: SESSION_B
    })
  })

  it('parses terminal and browser references with extra fields', () => {
    expect(
      parseTabReferenceQuery('orcaTabId: unified-1\ntabKind: terminal\nterminalTabId: entity-1')
    ).toEqual({
      hasExplicitPrefix: true,
      orcaTabId: 'unified-1',
      tabKind: 'terminal',
      orcaSessionId: null,
      terminalTabId: 'entity-1',
      browserPageId: null,
      filePath: null,
      bareUuid: null
    })

    expect(
      parseTabReferenceQuery('orcaTabId: tab-1\ntabKind: browser\nbrowserPageId: page-9')
    ).toEqual({
      hasExplicitPrefix: true,
      orcaTabId: 'tab-1',
      tabKind: 'browser',
      orcaSessionId: null,
      terminalTabId: null,
      browserPageId: 'page-9',
      filePath: null,
      bareUuid: null
    })
  })

  it('returns null for normal search text and mid-sentence field names', () => {
    expect(parseTabReferenceQuery('')).toBeNull()
    expect(parseTabReferenceQuery('fix login bug')).toBeNull()
    expect(parseTabReferenceQuery('see orcaTabId: foo in logs')).toBeNull()
    expect(parseTabReferenceQuery('tabKind: chat')).toBeNull()
  })
})

describe('normalizeMultiLineTabReferencePaste', () => {
  it('flattens multi-line tab references to single spaces and ignores single-line or normal text', () => {
    expect(
      normalizeMultiLineTabReferencePaste(
        `orcaTabId: structured-agent-session-${SESSION_A}\r\ntabKind: chat\r\norcaSessionId: ${SESSION_A}`
      )
    ).toBe(
      `orcaTabId: structured-agent-session-${SESSION_A} tabKind: chat orcaSessionId: ${SESSION_A}`
    )
    expect(normalizeMultiLineTabReferencePaste(`orcaSessionId: ${SESSION_A}`)).toBeNull()
    expect(normalizeMultiLineTabReferencePaste('line one\nline two')).toBeNull()
  })
})
