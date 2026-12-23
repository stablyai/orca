import { describe, expect, it } from 'vitest'
import {
  orcaCliInvocations,
  runsOrcaOrchestrationWait,
  runsOrcaOrchestrationWorkerStart
} from './orca-cli-invocations'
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
    expect(parseOrcaBrowserCommand('orca browser click 2>&1 --page p1')).toEqual({ pageId: 'p1' })
  })

  it('preserves quoted and escaped redirection-like arguments', () => {
    expect(parseOrcaBrowserCommand('orca type --input ">" --page p1')).toEqual({ pageId: 'p1' })
    expect(parseOrcaBrowserCommand("orca type --input '>' --page p1")).toEqual({ pageId: 'p1' })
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

  it('allows quoted values in leading environment assignments while rejecting quoted executables', () => {
    expect(runsOrcaOrchestrationWait('FOO="bar" orca orchestration check --wait')).toBe(true)
    expect(parseOrcaBrowserCommand('FOO="bar baz" orca browser click --page p1')).toEqual({
      pageId: 'p1'
    })
    expect(runsOrcaOrchestrationWait('"FOO=bar" orca orchestration check --wait')).toBe(false)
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

  it('recognizes global CLI flags before orchestration check --wait and excludes enabled --help', () => {
    expect(runsOrcaOrchestrationWait('orca --json orchestration check --wait')).toBe(true)
    expect(
      runsOrcaOrchestrationWait('orca --environment prod --json orchestration check --wait')
    ).toBe(true)
    expect(runsOrcaOrchestrationWait('orca --environment=prod orchestration check --wait')).toBe(
      true
    )
    expect(runsOrcaOrchestrationWait('orca --help orchestration check --wait')).toBe(false)
    expect(runsOrcaOrchestrationWait('orca orchestration check --wait --help')).toBe(false)
    expect(runsOrcaOrchestrationWait('orca --help=false orchestration check --wait')).toBe(true)
    expect(runsOrcaOrchestrationWait('orca worktree list orchestration check --wait')).toBe(false)
  })

  it('reads commands split over lines with a trailing backslash', () => {
    expect(runsOrcaOrchestrationWait('npm test && \\\n  orca orchestration check --wait')).toBe(
      true
    )
    expect(runsOrcaOrchestrationWait('orca \\\r\n  orchestration check --wait')).toBe(true)
  })

  it('recognizes worker-start with global flags, redirections and a timeout prefix', () => {
    expect(
      runsOrcaOrchestrationWorkerStart(
        'timeout -k 5 600 orca --json orchestration worker-start 2>&1'
      )
    ).toBe(true)
    expect(runsOrcaOrchestrationWorkerStart('orca --json orchestration check --wait')).toBe(false)
  })

  it('preserves Windows executable paths without corrupting backslashes', () => {
    expect(orcaCliInvocations('C:\\Users\\dev\\orca.exe orchestration check --wait')).toEqual([
      ['orchestration', 'check', '--wait']
    ])
  })
})
