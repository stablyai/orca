import { describe, expect, it } from 'vitest'
import { orcaCliInvocations, runsOrcaOrchestrationWait } from './orca-cli-invocations'
import { parseOrcaBrowserCommand } from '../browser/automation/orca-browser-cli-commands'

describe('orcaCliInvocations and runsOrcaOrchestrationWait', () => {
  it('keeps shell redirections (2>&1, &>) inside the same command segment and excludes redirection operands', () => {
    expect(runsOrcaOrchestrationWait('orca orchestration check 2>&1 --wait')).toBe(true)
    expect(runsOrcaOrchestrationWait('orca orchestration check &>out.log --wait')).toBe(true)
    expect(runsOrcaOrchestrationWait('orca orchestration check >"out.log" --wait')).toBe(true)
    expect(runsOrcaOrchestrationWait('orca >out".log" orchestration check --wait')).toBe(true)
    expect(runsOrcaOrchestrationWait('orca orchestration check &> --wait')).toBe(false)
    expect(runsOrcaOrchestrationWait('orca orchestration check > --wait')).toBe(false)
    expect(runsOrcaOrchestrationWait('orca orchestration check 2>&1 | tee log.txt --wait')).toBe(
      false
    )
    expect(runsOrcaOrchestrationWait('orca orchestration check --wait 2>&1 | tee log.txt')).toBe(
      true
    )
    expect(parseOrcaBrowserCommand('orca browser click 2>&1 --page p1')?.pageId).toBe('p1')
  })

  it('preserves quoted and escaped redirection-like arguments', () => {
    expect(parseOrcaBrowserCommand('orca type --input ">" --page p1')?.pageId).toBe('p1')
    expect(parseOrcaBrowserCommand("orca type --input '>' --page p1")?.pageId).toBe('p1')
    expect(orcaCliInvocations('orca type --input ">" --page p1')).toEqual([
      ['type', '--input', '>', '--page', 'p1']
    ])
    expect(orcaCliInvocations('orca type --input \\> --page p1')).toEqual([
      ['type', '--input', '>', '--page', 'p1']
    ])
    expect(orcaCliInvocations('orca type --input ">out.log" --page p1')).toEqual([
      ['type', '--input', '>out.log', '--page', 'p1']
    ])
    expect(orcaCliInvocations('orca type --input \\>out.log --page p1')).toEqual([
      ['type', '--input', '>out.log', '--page', 'p1']
    ])
  })

  it('respects backslash-escaped quotes, backslashes, and escaped redirection characters', () => {
    expect(runsOrcaOrchestrationWait('echo "say \\" ; orca orchestration check --wait"')).toBe(
      false
    )
    expect(runsOrcaOrchestrationWait('echo "dir\\\\" && orca orchestration check --wait')).toBe(
      true
    )
    expect(runsOrcaOrchestrationWait("echo 'dir\\' && orca orchestration check --wait")).toBe(true)
    expect(runsOrcaOrchestrationWait('echo foo\\;orca orchestration check --wait')).toBe(false)
    expect(runsOrcaOrchestrationWait('echo \\>& orca orchestration check --wait')).toBe(true)
  })

  it('preserves Windows executable paths without corrupting backslashes', () => {
    expect(orcaCliInvocations('C:\\Users\\dev\\orca.exe orchestration check --wait')).toEqual([
      ['orchestration', 'check', '--wait']
    ])
  })

  it('ignores unquoted shell comments starting a token while preserving quoted, escaped, and mid-word #', () => {
    expect(orcaCliInvocations('orca orchestration check # --wait')).toEqual([
      ['orchestration', 'check']
    ])
    expect(runsOrcaOrchestrationWait('orca orchestration check # --wait')).toBe(false)
    expect(runsOrcaOrchestrationWait('# fallback; orca orchestration check --wait')).toBe(false)
    expect(
      runsOrcaOrchestrationWait('# fallback; not a command\norca orchestration check --wait')
    ).toBe(true)
    expect(
      parseOrcaBrowserCommand('orca browser click --page p1 # --page p2')?.pageId
    ).toBe('p1')
    expect(
      orcaCliInvocations('orca browser click --url https://example.com#section --page p1')
    ).toEqual([['browser', 'click', '--url', 'https://example.com#section', '--page', 'p1']])
    expect(orcaCliInvocations('orca type --input "# --wait" --page p1')).toEqual([
      ['type', '--input', '# --wait', '--page', 'p1']
    ])
    expect(orcaCliInvocations("orca type --input '# --wait' --page p1")).toEqual([
      ['type', '--input', '# --wait', '--page', 'p1']
    ])
    expect(orcaCliInvocations('orca type --input \\# --page p1')).toEqual([
      ['type', '--input', '#', '--page', 'p1']
    ])
  })
})
