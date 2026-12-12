import { expect, it, vi } from 'vitest'
import { directRouteNetwork, normalizeDirectAddress } from './direct-route-address'
import { runRouteCommand } from './route-commands'
import { DirectRouteController } from './direct-route-controller'
import { editDirectRoutes } from './edit-direct-routes'
import { mergeDirectRoutes } from './merge-direct-routes'
import {
  routePreferences,
  RouteError,
  RoutePreferencesSchema,
  type RoutePreferences,
  routeRows
} from './route-preferences'

const paired = 'ws://100.86.1.1:6768'
const lan = 'ws://192.168.5.4:6768'
const other = 'wss://remote.example:443'
const discovered = () =>
  mergeDirectRoutes(routePreferences(paired), paired, [other, lan, paired], 'paired')

it('uses one canonical authority and never inherits a secret, scheme downgrade or path', () => {
  expect(normalizeDirectAddress('WSS://HOST.Example/')).toBe('wss://host.example:443')
  expect(directRouteNetwork('ws://10.1.2.example.com:6768')).toBe('custom')
  expect(directRouteNetwork('ws://10.1.2.3:6768')).toBe('lan')
  expect(normalizeDirectAddress('[fd00:0::12]:80', paired)).toBe('ws://[fd00::12]:80')
  expect(normalizeDirectAddress('LAN.local', 'wss://name:9000/a?secret')).toBe(
    'wss://lan.local:9000'
  )
  for (const input of [
    'ftp://host',
    'ws://0.0.0.0',
    'ws://127.1',
    '0177.0.0.1',
    '169.254.0.2',
    'ws://[::ffff:7f00:1]',
    '224.0.0.1',
    'ws://[ff02::1]',
    '[fe80::1]',
    '::',
    'localhost',
    'ws://a:b@host',
    'ws://host?',
    'ws://host:0',
    'host:65536',
    'ws://host/a/..',
    'ws://host/#',
    'orca://pair?x'
  ]) {
    expect(normalizeDirectAddress(input), input).toBeNull()
  }
  const proxy = 'wss://proxy:443/secret?token'
  const prefs = mergeDirectRoutes(routePreferences(proxy), proxy, [lan, other], 'paired')
  expect(JSON.stringify([prefs, routeRows(prefs, proxy)])).not.toContain('secret')
  expect(prefs.routes.map((r) => r.url)).toEqual([undefined, other])
  expect(() => editDirectRoutes(prefs, proxy, { kind: 'save', address: lan }, null)).toThrow(
    'route_insecure'
  )
})

it('preserves order and deletions across discovery, reload and DHCP changes', () => {
  const initial = discovered()
  expect(initial.routes.map((r) => r.url ?? paired)).toEqual([lan, paired, other])
  const ids = initial.routes.map((r) => r.id).toReversed()
  const ordered = editDirectRoutes(initial, paired, { kind: 'reorder', ids }, 'paired').prefs
  const sameAddress = { kind: 'save' as const, id: ids[0]!, address: 'wss://REMOTE.example/' }
  expect(editDirectRoutes(ordered, paired, sameAddress, ids[0]!)).toEqual({
    prefs: ordered,
    paired
  })
  expect(() =>
    editDirectRoutes(
      initial,
      paired,
      { kind: 'reorder', ids: ['paired', 'paired', 'paired'] },
      null
    )
  ).toThrow('route_conflict')
  const saved = editDirectRoutes(ordered, paired, { kind: 'remove', id: ids[0]! }, 'paired').prefs
  const next = mergeDirectRoutes(
    RoutePreferencesSchema.parse(saved),
    paired,
    ['wss://REMOTE.example/', lan, 'ws://10.0.0.1'],
    'paired'
  )
  expect(next.routes.map((r) => r.url ?? paired)).toEqual([paired, lan, 'ws://10.0.0.1:80'])
  expect(mergeDirectRoutes(next, paired, [], null)).toBe(next)
  const manual = editDirectRoutes(next, paired, { kind: 'save', address: other }, null).prefs
  expect(manual.hiddenKeys).toEqual([])
  expect(manual.routes.at(-1)?.source).toBe('manual')
  const remove = { kind: 'remove' as const, id: manual.routes.at(-1)!.id }
  expect(editDirectRoutes(manual, paired, remove, null).prefs.hiddenKeys).toEqual([])
  const alsoReported = mergeDirectRoutes(manual, paired, [other, lan], 'paired')
  expect(editDirectRoutes(alsoReported, paired, remove, null).prefs.hiddenKeys).toEqual([other])
  expect(() =>
    editDirectRoutes(manual, paired, { kind: 'save', address: 'wss://remote.example/' }, null)
  ).toThrow('route_duplicate')
})

it('stops on a definitive refusal, skips transport failures, and never publishes a failed swap', async () => {
  const routes = new DirectRouteController(paired, discovered(), {
    probe: async (endpoint) => {
      if (endpoint === lan) {
        throw new RouteError('unreachable')
      }
      if (endpoint === paired && refused) {
        throw new RouteError('authorization')
      }
      return { value: endpoint }
    },
    discover: async () => [],
    save: async () => {},
    changed: () => {}
  })
  let refused = true
  await expect(routes.select(true)).rejects.toThrow('route_authorization')
  expect(routes.activeId).toBeNull()
  refused = false
  await expect(routes.select(true)).resolves.toBe(paired)
  const before = routes.snapshot()
  await expect(
    routes.edit({ kind: 'pin', id: before.routes[0]!.id }, before.revision)
  ).rejects.toThrow('route_unreachable')
  expect(routes.snapshot()).toMatchObject({
    activeId: 'paired',
    pinnedId: null,
    revision: before.revision
  })
  await routes.edit({ kind: 'pin', id: 'paired' }, before.revision)
  await expect(routes.edit({ kind: 'pin', id: null }, before.revision)).rejects.toThrow(
    'route_conflict'
  )
  refused = true
  await expect(routes.select(false)).rejects.toThrow('route_authorization')
})

it('does not interrupt a healthy stream to pin its current address, even with concurrent status', async () => {
  const saving = Promise.withResolvers<void>()
  const pending = Promise.withResolvers<void>()
  const changes: string[] = []
  const routes = new DirectRouteController(paired, discovered(), {
    probe: async (endpoint) => ({
      value: endpoint,
      activate: async () => {
        changes.push(endpoint)
      }
    }),
    discover: async () => [],
    save: async () => {
      pending.resolve()
      await saving.promise
    },
    changed: () => {},
    switched: (endpoint) => {
      changes.push(endpoint)
    }
  })
  routes.connected('paired')
  const pin = routes.edit({ kind: 'pin', id: 'paired' }, 1)
  await pending.promise
  const status = routes.select(true)
  saving.resolve()
  await pin
  expect(await status).toBe(paired)
  await routes.edit({ kind: 'save', id: 'paired', address: '100.86.1.1' }, 2)
  expect(changes).toEqual([])
  await routes.edit({ kind: 'save', id: 'paired', address: 'ws://10.0.0.8:8080' }, 2)
  expect(routes.endpoint()).toBe('ws://10.0.0.8:8080')
  expect(changes).toHaveLength(2)
})

it('rechecks priority after a pending reorder before switching back to LAN', async () => {
  const clock = vi.spyOn(performance, 'now').mockReturnValue(0)
  const saving = Promise.withResolvers<void>()
  const persisted = Promise.withResolvers<void>()
  const prefs = discovered()
  const routes = new DirectRouteController(paired, prefs, {
    probe: async (value) => ({ value }),
    discover: async () => [],
    save: () => {
      saving.resolve()
      return persisted.promise
    },
    changed: () => {}
  })
  try {
    routes.connected('paired')
    await routes.considerReturn()
    clock.mockReturnValue(31_000)
    const ids = ['paired', ...prefs.routes.filter((r) => r.id !== 'paired').map((r) => r.id)]
    const edit = routes.edit({ kind: 'reorder', ids }, prefs.revision)
    await saving.promise
    const returning = routes.considerReturn()
    await new Promise<void>((resolve) => setImmediate(resolve))
    persisted.resolve()
    await Promise.all([edit, returning])
    expect(routes.activeId).toBe('paired')
  } finally {
    persisted.resolve()
    clock.mockRestore()
  }
})

it('requires repeat success and a cooldown before returning to LAN without stealing a manual choice', async () => {
  const clock = vi.spyOn(performance, 'now').mockReturnValue(0)
  const wall = vi.spyOn(Date, 'now').mockReturnValue(0)
  let online = true
  const routes = new DirectRouteController(paired, discovered(), {
    probe: async (endpoint) => {
      if (endpoint === lan && !online) {
        throw new RouteError('unreachable')
      }
      return { value: endpoint }
    },
    discover: async () => [],
    save: async () => {},
    changed: () => {}
  })
  try {
    routes.connected('paired')
    await routes.considerReturn()
    wall.mockReturnValue(60_000)
    await routes.considerReturn()
    expect(routes.endpoint()).toBe(paired)
    online = false
    clock.mockReturnValue(31_000)
    await routes.considerReturn()
    online = true
    await routes.considerReturn()
    expect(routes.endpoint()).toBe(paired)
    await routes.considerReturn()
    expect(routes.endpoint()).toBe(lan)
    await routes.connectVia('paired')
    clock.mockReturnValue(91_000)
    await routes.considerReturn()
    await routes.considerReturn()
    expect(routes.endpoint()).toBe(paired)
    expect(routes.snapshot()).toMatchObject({ activeId: 'paired', temporary: true })
    const replacement = 'ws://100.88.2.3:6768'
    await routes.edit({ kind: 'save', id: 'paired', address: replacement }, 1)
    await routes.considerReturn()
    await routes.considerReturn()
    expect(routes.endpoint()).toBe(replacement)
  } finally {
    clock.mockRestore()
    wall.mockRestore()
  }
})

it('never revives a superseded dial even if it eventually authenticates', async () => {
  const slow = Promise.withResolvers<string>()
  const routes = new DirectRouteController(paired, discovered(), {
    probe: async (endpoint) => ({ value: endpoint === lan ? await slow.promise : endpoint }),
    discover: async () => [],
    save: async () => {},
    changed: () => {}
  })
  const attempt = routes.select(true)
  await routes.connectVia('paired')
  slow.resolve(lan)
  await expect(attempt).rejects.toThrow('route_cancelled')
  expect(routes.snapshot()).toMatchObject({ activeId: 'paired', temporary: true })
})

it('verifies a working replacement before deleting the active and pinned pairing address', async () => {
  let online = false
  let stored = ''
  const routes = new DirectRouteController(
    paired,
    { ...discovered(), pinnedId: 'paired' },
    {
      probe: async (endpoint) => {
        if (!online || endpoint !== other) {
          throw new RouteError('unreachable')
        }
        return { value: endpoint }
      },
      save: async (prefs, endpoint) => {
        RoutePreferencesSchema.parse(prefs)
        stored = endpoint
      },
      changed: () => {},
      discover: async () => []
    }
  )
  routes.connected('paired')
  const edit = { kind: 'remove' as const, id: 'paired' }
  await expect(routes.edit(edit, 1)).rejects.toThrow('route_unreachable')
  expect(stored).toBe('')
  expect(routes.snapshot()).toMatchObject({ pinnedId: 'paired', activeId: 'paired', revision: 1 })
  online = true
  await routes.edit(edit, 1)
  expect(stored).toBe(other)
  expect(routes.endpoint()).toBe(other)
  expect(routes.snapshot()).toMatchObject({
    revision: 2,
    pinnedId: null,
    routes: [{ address: lan }, { address: other }]
  })
  expect(routes.prefs.hiddenKeys).toEqual([paired])
})

it('keeps selection alive during an independent test and ignores discovery from the previous route', async () => {
  const slow = Promise.withResolvers<string>()
  const report = Promise.withResolvers<string[]>()
  const prefs = discovered()
  prefs.routes.find((r) => r.url === other)!.missing = 2
  const routes = new DirectRouteController(paired, prefs, {
    probe: async (endpoint) => ({ value: endpoint === lan ? await slow.promise : endpoint }),
    discover: () => report.promise,
    save: async () => {},
    changed: () => {}
  })
  const selecting = routes.select(true)
  await routes.test('paired')
  slow.resolve(lan)
  await expect(selecting).resolves.toBe(lan)
  const refreshing = routes.refresh()
  const explicit = runRouteCommand(routes, { kind: 'refreshRoutes' })
  await routes.connectVia('paired')
  report.resolve([paired])
  await expect(refreshing).rejects.toMatchObject({ problem: 'cancelled' })
  await expect(explicit).resolves.toEqual({ ok: false, problem: 'cancelled' })
  expect(routes.snapshot().routes.map((r) => r.address)).toEqual([lan, paired, other])
})

it('can discover a new interface immediately after changing the active connection', async () => {
  let advertised = [paired, lan]
  const routes = new DirectRouteController(paired, routePreferences(paired), {
    probe: async (value) => ({ value }),
    discover: async () => advertised,
    save: async () => {},
    changed: () => {}
  })
  routes.connected('paired')
  await routes.refresh()
  advertised = [lan, other]
  await routes.refresh()
  expect(routes.prefs.revision).toBe(1)
  await routes.connectVia(routes.prefs.routes[0]!.id)
  await routes.refresh()
  expect(routes.snapshot().routes.map((r) => r.address)).toContain(other)
})

it('keeps a failed replacement separate from the live session even if rollback fails', async () => {
  let reachable = false
  const offline = new RouteError('unreachable')
  const routes = new DirectRouteController(paired, routePreferences(paired), {
    probe: async (value) => {
      if (!reachable) {
        throw offline
      }
      return {
        value,
        activate: async () => {
          throw offline
        }
      }
    },
    discover: async () => [],
    save: async (_prefs, _paired, revision) => {
      if (revision > 0) {
        throw new Error('Storage unavailable')
      }
    },
    changed: () => {}
  })
  routes.connected('paired')
  const edit = { kind: 'save' as const, id: 'paired', address: lan }
  await expect(routes.edit(edit, 0)).rejects.toThrow('route_unreachable')
  expect(routes.snapshot().routes[0]!.problem).toBeUndefined()
  reachable = true
  await expect(routes.edit(edit, 0)).resolves.toBe('switchPending')
  expect(routes.endpoint()).toBe(paired)
  expect(routes.snapshot()).toMatchObject({ activeId: null, routes: [{ address: lan }] })
  routes.disconnected()
  expect(routes.endpoint()).toBe(lan)
})

it('finds a verified legacy address when removing the original while disconnected', async () => {
  let stored: string | undefined
  const routes = new DirectRouteController(paired, discovered(), {
    probe: async (value) => {
      if (value !== other) {
        throw new RouteError('unreachable')
      }
      return { value }
    },
    discover: async () => [],
    save: async (_prefs, endpoint) => {
      stored = endpoint
    },
    changed: () => {}
  })
  await routes.edit({ kind: 'remove', id: 'paired' }, 1)
  expect(stored).toBe(other)
  expect(routes.activeId).toBeNull()
  expect(routes.snapshot().routes.map((r) => r.address)).toEqual([lan, other])
})

it('restores the previous durable preference when a verified session drops during a pin', async () => {
  let stored = discovered()
  const routes = new DirectRouteController(paired, stored, {
    probe: async (value) => ({
      value,
      activate: async () => {
        throw new RouteError('unreachable')
      }
    }),
    discover: async () => [],
    save: async (next, _paired, revision) => {
      expect(revision).toBe(stored.revision)
      stored = RoutePreferencesSchema.parse(next)
    },
    changed: () => {}
  })
  routes.connected('paired')
  await expect(routes.edit({ kind: 'pin', id: stored.routes[0]!.id }, 1)).rejects.toThrow(
    'route_unreachable'
  )
  expect(routes.endpoint()).toBe(paired)
  expect(stored.pinnedId).toBeNull()
  expect(routes.snapshot()).toMatchObject({
    activeId: 'paired',
    pinnedId: null,
    revision: stored.revision
  })
})

it('persists Automatic and Restore even when their network follow-ups fail', async () => {
  let stored: RoutePreferences = {
    ...discovered(),
    pinnedId: 'paired',
    hiddenKeys: ['ws://10.8.8.8:6768']
  }
  const offline = async (): Promise<never> => {
    throw new RouteError('unreachable')
  }
  const routes = new DirectRouteController(paired, stored, {
    probe: offline,
    discover: offline,
    save: async (prefs) => {
      stored = prefs
    },
    changed: () => {}
  })
  expect(
    await runRouteCommand(routes, {
      kind: 'mutateRoutes',
      revision: 1,
      edit: { kind: 'pin', id: null }
    })
  ).toMatchObject({
    ok: true,
    notice: 'automaticOffline',
    snapshot: { pinnedId: null }
  })
  expect(
    await runRouteCommand(routes, { kind: 'mutateRoutes', revision: 2, edit: { kind: 'restore' } })
  ).toMatchObject({
    ok: true,
    notice: 'restorePending',
    snapshot: { hasHidden: false }
  })
  expect(stored).toMatchObject({ pinnedId: null, hiddenKeys: [] })
})
