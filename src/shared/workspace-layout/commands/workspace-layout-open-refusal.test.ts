import { describe, expect, it } from 'vitest'
import { isLayoutOpenAbsenceRefusal } from './workspace-layout-open-refusal'

describe('a refused tab open', () => {
  it('shows no tab holds its ids only when main placed nothing for a reason not about the ids', () => {
    const absent = ['workspace_not_found', 'group_not_found', 'pane_not_found', 'invalid_params']
    expect(absent.filter(isLayoutOpenAbsenceRefusal)).toEqual(absent)
    expect(isLayoutOpenAbsenceRefusal('group_exists')).toBe(true)
  })

  it('never shows it when main already holds an id, or the call or code is unknown', () => {
    const held = ['tab_exists', 'page_exists', 'tab_closed', 'call_failed', 'host_not_owned']
    expect(held.filter(isLayoutOpenAbsenceRefusal)).toEqual([])
    expect(isLayoutOpenAbsenceRefusal('a_code_from_a_newer_host')).toBe(false)
  })
})
