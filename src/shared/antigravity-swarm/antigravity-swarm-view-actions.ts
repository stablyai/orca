// Safe action filtering, ref verification, and item clamping for untrusted Swarm view.json files.

import type {
  SwarmViewAction,
  SwarmViewRef,
  SwarmViewTextItem,
  SwarmViewThread
} from './antigravity-swarm-types'

export const SWARM_VIEW_ITEM_ID_RE = /^[a-z0-9-]{1,40}$/

export type SwarmViewSanitizeContext = {
  head: number
  members: readonly { name: string; conversationId: string }[]
  allowedFiles?: ReadonlySet<string>
  urlHosts?: readonly string[]
}

export function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

export function clampViewString(value: unknown, maxLen: number): string {
  if (typeof value === 'string') {
    return value.slice(0, maxLen).trim()
  }
  if (typeof value === 'number' && Number.isFinite(value)) {
    return String(value).slice(0, maxLen).trim()
  }
  return ''
}

export function positiveViewInt(value: unknown): number {
  return typeof value === 'number' && Number.isInteger(value) && value > 0 ? value : 0
}

export function viewRecordList(value: unknown, maxLen: number): Record<string, unknown>[] {
  if (!Array.isArray(value)) {
    return []
  }
  const out: Record<string, unknown>[] = []
  for (const item of value) {
    if (out.length >= maxLen) {
      break
    }
    if (isPlainRecord(item)) {
      out.push(item)
    }
  }
  return out
}

function isHostAllowed(host: string, urlHosts: readonly string[]): boolean {
  const lower = host.toLowerCase()
  return urlHosts.some((domain) => lower === domain || lower.endsWith(`.${domain}`))
}

export function sanitizeViewAction(
  raw: Record<string, unknown>,
  ctx: SwarmViewSanitizeContext,
  urlHosts: readonly string[]
): SwarmViewAction | null {
  const label = clampViewString(raw.label, 60)
  if (raw.type === 'open_conv' && typeof raw.target === 'string') {
    const member = ctx.members.find((m) => m.name === raw.target)
    return member?.conversationId
      ? { type: 'open_conv', target: member.name, label: label || `Open ${member.name}` }
      : null
  }
  if (raw.type === 'board_post') {
    const seq =
      typeof raw.target === 'string' && /^\d{1,9}$/.test(raw.target)
        ? Number(raw.target)
        : raw.target
    const validSeq = positiveViewInt(seq)
    return validSeq > 0 && validSeq <= ctx.head
      ? { type: 'board_post', target: validSeq, label: label || `#${validSeq}` }
      : null
  }
  if (raw.type === 'url' && typeof raw.target === 'string' && raw.target.length <= 2048) {
    try {
      const parsed = new URL(raw.target)
      if (
        parsed.protocol === 'https:' &&
        !parsed.username &&
        !parsed.password &&
        isHostAllowed(parsed.hostname, urlHosts)
      ) {
        return { type: 'url', target: parsed.href, label: label || parsed.hostname }
      }
    } catch {
      return null
    }
  }
  if (raw.type === 'file' && typeof raw.target === 'string' && ctx.allowedFiles?.has(raw.target)) {
    return {
      type: 'file',
      target: raw.target,
      label: label || (raw.target.split(/[\\/]/).at(-1) ?? raw.target)
    }
  }
  return null
}

export function sanitizeViewRefs(raw: unknown, ctx: SwarmViewSanitizeContext): SwarmViewRef[] {
  const out: SwarmViewRef[] = []
  for (const item of viewRecordList(raw, 12)) {
    const seq = positiveViewInt(item.seq)
    if (seq > 0) {
      out.push({ seq, unverified: seq > ctx.head })
    } else if (typeof item.member === 'string' && item.member.trim()) {
      const member = clampViewString(item.member, 60)
      if (member) {
        out.push({ member, unverified: !ctx.members.some((m) => m.name === member) })
      }
    }
  }
  return out
}

export function sanitizeViewBase(
  item: Record<string, unknown>,
  ctx: SwarmViewSanitizeContext,
  urlHosts: readonly string[]
): { id: string; refs: SwarmViewRef[]; uncited: boolean; actions: SwarmViewAction[] } {
  const id = typeof item.id === 'string' && SWARM_VIEW_ITEM_ID_RE.test(item.id) ? item.id : ''
  const refs = sanitizeViewRefs(item.refs, ctx)
  const actions = viewRecordList(item.actions, 6)
    .map((a) => sanitizeViewAction(a, ctx, urlHosts))
    .filter((a): a is SwarmViewAction => a !== null)
  return { id, refs, uncited: refs.length === 0, actions }
}

export function sanitizeViewTextItems(
  raw: unknown,
  ctx: SwarmViewSanitizeContext,
  urlHosts: readonly string[]
): SwarmViewTextItem[] {
  const out: SwarmViewTextItem[] = []
  for (const item of viewRecordList(raw, 30)) {
    const text = clampViewString(item.text, 300)
    if (text) {
      out.push({ ...sanitizeViewBase(item, ctx, urlHosts), text })
    }
  }
  return out
}

export function sanitizeViewThreads(raw: unknown): SwarmViewThread[] {
  const out: SwarmViewThread[] = []
  for (const item of viewRecordList(raw, 24)) {
    const title = clampViewString(item.title, 160)
    if (!title) {
      continue
    }
    out.push({
      id:
        typeof item.id === 'string' && SWARM_VIEW_ITEM_ID_RE.test(item.id)
          ? item.id
          : `t${out.length}`,
      title,
      goal: clampViewString(item.goal, 300),
      now: clampViewString(item.now, 200),
      workstreams: Array.isArray(item.workstreams)
        ? item.workstreams
            .slice(0, 40)
            .map((w) => clampViewString(w, 60))
            .filter(Boolean)
        : [],
      attention: Array.isArray(item.attention)
        ? item.attention
            .slice(0, 30)
            .map((a) => clampViewString(a, 40))
            .filter(Boolean)
        : []
    })
  }
  return out
}

export function collectRawViewFileTargets(raw: Record<string, unknown>, maxFiles = 64): string[] {
  const seen = new Set<string>()
  for (const listName of ['attention', 'workstreams', 'milestones', 'risks'] as const) {
    for (const item of viewRecordList(raw[listName], 40)) {
      for (const action of viewRecordList(item.actions, 6)) {
        if (
          action.type === 'file' &&
          typeof action.target === 'string' &&
          !seen.has(action.target)
        ) {
          seen.add(action.target)
          if (seen.size >= maxFiles) {
            return [...seen]
          }
        }
      }
    }
  }
  return [...seen]
}
