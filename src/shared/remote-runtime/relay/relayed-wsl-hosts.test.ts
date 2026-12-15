import { describe, expect, it } from 'vitest'
import type { CopyTranslate } from '../../i18n/english-translate'
import {
  formatRelayedWslHostDetail,
  formatRelayedWslHostLabel,
  RELAYED_WSL_HOST_DETAIL
} from './relayed-wsl-hosts'

const zhHant: Record<string, string> = {
  'hosts.relayedWsl.label': '{{machine}} 上的 {{distro}}',
  'executionHost.detail.wslHost': 'WSL 主機'
}

const t: CopyTranslate = (key, fallback, values) =>
  (zhHant[key] ?? fallback).replace(/\{\{(\w+)\}\}/g, (_slot, name: string) =>
    String(values?.[name])
  )

describe('relayed WSL host formatters', () => {
  it('keeps English output byte-identical by default and translates with t', () => {
    expect(formatRelayedWslHostLabel('Ubuntu', 'Workstation')).toBe('Ubuntu on Workstation')
    expect(formatRelayedWslHostLabel('Ubuntu', 'Workstation', t)).toBe('Workstation 上的 Ubuntu')
    expect(formatRelayedWslHostDetail()).toBe(RELAYED_WSL_HOST_DETAIL)
    expect(formatRelayedWslHostDetail(t)).toBe('WSL 主機')
  })
})
