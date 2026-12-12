export type TabReferenceKind = 'terminal' | 'chat' | 'editor' | 'browser'

export type TabReference = {
  unifiedTabId: string
  kind: TabReferenceKind
  /** Page id accepted by `orca tab` `--page` (the remote page id for paired-server tabs). */
  browserPageId?: string | null
  filePath?: string | null
  /** Terminal entity id when it differs from `unifiedTabId`. */
  terminalTabId?: string | null
  /** Orca session id for native chat tabs, needed when reopened tab ids do not embed it. */
  orcaSessionId?: string | null
}

/** Keep `orcaTabId: <id>` on line 1 for backwards compatibility. */
export function formatTabReference(reference: TabReference): string {
  const lines = [`orcaTabId: ${reference.unifiedTabId}`, `tabKind: ${reference.kind}`]
  if (reference.kind === 'browser' && reference.browserPageId) {
    lines.push(`browserPageId: ${reference.browserPageId}`)
  }
  if (reference.kind === 'editor' && reference.filePath) {
    lines.push(`filePath: ${reference.filePath}`)
  }
  if (reference.kind === 'chat' && reference.orcaSessionId) {
    lines.push(`orcaSessionId: ${reference.orcaSessionId}`)
  }
  if (
    reference.kind === 'terminal' &&
    reference.terminalTabId &&
    reference.terminalTabId !== reference.unifiedTabId
  ) {
    lines.push(`terminalTabId: ${reference.terminalTabId}`)
  }
  return lines.join('\n')
}
