import type { RouteRow, RouteSnapshot } from './route-preferences'

/** Shared wording keeps desktop and native route actions consistent. */
export function directRouteCopy(t: (key: string, fallback: string) => string) {
  return {
    title: t('directRoutes.title', 'Connection addresses'),
    order: t('directRoutes.order', 'Orca tries these addresses in order. Drag to change priority.'),
    pinHint: t('directRoutes.pinHint', 'Only the pinned address will be used.'),
    temporaryHint: t(
      'directRoutes.temporaryHint',
      'Using this address until the connection drops.'
    ),
    active: t('directRoutes.active', 'In use'),
    first: t('directRoutes.first', 'Preferred'),
    pinned: t('directRoutes.pinned', 'Pinned'),
    connecting: t('directRoutes.connecting', 'Checking…'),
    stale: t('directRoutes.stale', 'Possibly outdated'),
    auto: t('directRoutes.auto', 'Resume automatic selection'),
    pin: t('directRoutes.pin', 'Use only this address'),
    connect: t('directRoutes.connect', 'Connect now'),
    test: t('directRoutes.test', 'Test connection'),
    add: t('directRoutes.add', 'Add address'),
    edit: t('directRoutes.edit', 'Edit address'),
    remove: t('directRoutes.remove', 'Remove address'),
    removeHint: t('directRoutes.removeHint', 'Remove this address from this device?'),
    refresh: t('directRoutes.refresh', 'Refresh addresses'),
    restore: t('directRoutes.restore', 'Restore hidden addresses'),
    actions: t('directRoutes.actions', 'Address options'),
    placeholder: t('directRoutes.placeholder', 'Host or ws://host:port'),
    save: t('directRoutes.save', 'Save'),
    cancel: t('directRoutes.cancel', 'Cancel'),
    allow: t('directRoutes.allow', 'Allow WS'),
    moveUp: t('directRoutes.moveUp', 'Move up'),
    moveDown: t('directRoutes.moveDown', 'Move down'),
    move: t('directRoutes.move', 'Reorder address'),
    manual: t('directRoutes.manual', 'Manual'),
    learned: t('directRoutes.learned', 'Discovered'),
    paired: t('directRoutes.paired', 'Paired'),
    lan: t('directRoutes.lan', 'LAN'),
    vpn: t('directRoutes.vpn', 'VPN'),
    custom: t('directRoutes.custom', 'Other'),
    invalid: t(
      'directRoutes.invalid',
      'Enter a host or WebSocket address without a path, query or credentials.'
    ),
    duplicate: t('directRoutes.duplicate', 'This address is already listed.'),
    last: t('directRoutes.last', 'Keep at least one address.'),
    limit: t('directRoutes.limit', 'Remove an address before adding another one.'),
    insecure: t(
      'directRoutes.insecure',
      'This server uses WSS. WS omits TLS. Orca will still verify the paired server and encrypt the session.'
    ),
    conflict: t('directRoutes.conflict', 'The address list changed. Review it and try again.'),
    unreachable: t('directRoutes.unreachable', 'Couldn’t reach this address.'),
    trust: t('directRoutes.trust', 'Couldn’t verify the server identity or certificate.'),
    authorization: t('directRoutes.authorization', 'Check pairing and server compatibility.'),
    cancelled: t('directRoutes.cancelled', 'Connection attempt cancelled.'),
    unsupported: t(
      'directRoutes.unsupported',
      'Address discovery is unavailable. Saved addresses are still available.'
    ),
    automaticOffline: t(
      'directRoutes.automaticOffline',
      'Automatic selection is on. Couldn’t connect right now.'
    ),
    restorePending: t(
      'directRoutes.restorePending',
      'Addresses are no longer hidden. Refresh when the server is available.'
    ),
    switchPending: t(
      'directRoutes.switchPending',
      'Address settings saved. Couldn’t switch connections.'
    ),
    unavailable: t('directRoutes.unavailable', 'Unreachable'),
    lastCheckFailed: t('directRoutes.lastCheckFailed', 'Last check failed'),
    untested: t('directRoutes.untested', 'Not yet tested'),
    replaceHint: t(
      'directRoutes.replaceHint',
      'Orca will verify a replacement before removing this address and switching to automatic selection.'
    ),
    relay: t('directRoutes.relay', 'Orca Relay'),
    relayLast: t('directRoutes.relayLast', 'Used if all direct addresses fail.')
  }
}

export function directRouteStatus(
  copy: ReturnType<typeof directRouteCopy>,
  row: RouteRow,
  snapshot: RouteSnapshot
): string | null {
  if (snapshot.tryingId === row.id) {
    return copy.connecting
  }
  if (row.problem === 'unreachable') {
    return row.id === snapshot.activeId ? copy.lastCheckFailed : copy.unavailable
  }
  if (row.problem) {
    return copy[row.problem]
  }
  if (row.elapsedMs !== undefined) {
    return `${row.elapsedMs} ms`
  }
  return row.id === snapshot.activeId ? null : copy.untested
}
