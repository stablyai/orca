// Production renderer with mocked native APIs; reload injects state, not SQLite persistence.
const path = require('node:path')
const fs = require('node:fs')
const assert = require('node:assert/strict')
function assertWrites(actual, expected) {
  assert.deepEqual(
    actual.map(({ botSidebarView: v }) => ({ sortBy: v.sortBy, pins: v.pinnedBotIds })),
    expected
  )
}
if (process.argv.includes('--self-test-assertions')) {
  assert.throws(() =>
    assertWrites([{ botSidebarView: { sortBy: 'manual', pinnedBotIds: [] } }], [])
  )
  assert.throws(() => assertWrites([], [{ sortBy: 'manual', pins: ['local/triage'] }]))
  assert.throws(() =>
    assertWrites(
      [{ botSidebarView: { sortBy: 'name', pinnedBotIds: ['local/triage'] } }],
      [{ sortBy: 'manual', pins: ['local/triage'] }]
    )
  )
  console.log('Negative write assertion controls rejected extra, missing and wrong-order writes')
  process.exit(0)
}
const root = path.resolve(__dirname, '../../..')
const output = process.argv[2] && path.resolve(process.argv[2])
if (!output || !path.isAbsolute(process.argv[2])) {
  throw new Error('Pass an absolute evidence output directory')
}
fs.mkdirSync(output, { recursive: true })
process.chdir(root)
process.env.ORCA_BACKGROUND_LAUNCH = '1'
const r = require('node:module').createRequire(path.join(root, 'package.json'))

;(async () => {
  const { createServer, loadConfigFromFile } = await import(
    require('node:url').pathToFileURL(r.resolve('vite')).href
  )
  const loaded = await loadConfigFromFile(
    { command: 'serve', mode: 'development' },
    'config/vite.fixtures.config.ts'
  )
  loaded.config.optimizeDeps = {
    ...loaded.config.optimizeDeps,
    entries: [],
    noDiscovery: false,
    include: [
      'react',
      'react-dom/client',
      'react/jsx-runtime',
      'use-sync-external-store/shim',
      'use-sync-external-store/shim/with-selector'
    ]
  }
  loaded.config.server = {
    host: '127.0.0.1',
    port: 0,
    strictPort: true,
    warmup: { clientFiles: [] }
  }
  const server = await createServer({ ...loaded.config, configFile: false })
  await server.listen()
  const base = `http://127.0.0.1:${server.httpServer.address().port}`
  let b
  try {
    b = await r('playwright-core').chromium.launch({
      ...(process.env.ORCA_PIN_BROWSER_CHANNEL
        ? { channel: process.env.ORCA_PIN_BROWSER_CHANNEL }
        : {}),
      headless: true,
      chromiumSandbox: true
    })
    const page = await b.newPage({ viewport: { width: 1000, height: 800 } })
    page.on('pageerror', (e) => console.log('PAGEERROR', e.message))
    await page.goto(`${base}/fixtures.html?id=sidebar/SidebarBotsSplit:draggedMax&theme=dark`, {
      waitUntil: 'domcontentloaded',
      timeout: 240000
    })
    await page.getByText('Triage bot', { exact: true }).waitFor({ timeout: 180000 })
    fs.writeFileSync(path.join(output, 'real-renderer.txt'), await page.locator('body').innerText())
    await page.screenshot({ path: path.join(output, 'real-renderer.png') })
    console.log('REAL BOT LIST RENDERED')
    await page.evaluate(async () => {
      const { useAppStore } = await import('/src/store/index.ts')
      window.pinStore = useAppStore
      window.pinWrites = []
      window.api.ui.set = async (patch) => {
        window.pinWrites.push(patch)
        localStorage.setItem('pin-test-view', JSON.stringify(patch.botSidebarView))
      }
    })
    const before = await page.evaluate(() =>
      JSON.stringify(window.pinStore.getState().botSidebarView)
    )
    await page.getByText('Triage bot', { exact: true }).click({ button: 'right' })
    console.log(await page.getByRole('menu').innerText())
    if (
      (await page.evaluate(() => JSON.stringify(window.pinStore.getState().botSidebarView))) !==
      before
    ) {
      throw new Error('right click mutated pin state')
    }
    assertWrites(await page.evaluate(() => window.pinWrites), [])
    await page.getByRole('menu').evaluate(async (el) => {
      await Promise.all(el.getAnimations({ subtree: true }).map((a) => a.finished.catch(() => {})))
    })
    await page.screenshot({ path: path.join(output, 'real-menu.png') })
    await page.getByRole('menuitem', { name: /^(Pin to top|\u7f6e\u9876)$/ }).click()
    if (
      !(await page.evaluate(() =>
        window.pinStore.getState().botSidebarView.pinnedBotIds.includes('local/triage')
      ))
    ) {
      throw new Error('pin not saved')
    }
    assertWrites(await page.evaluate(() => window.pinWrites), [
      { sortBy: 'manual', pins: ['local/triage'] }
    ])
    console.log('RIGHT CLICK ZERO WRITES AND MENU PIN WRITE PASS')
    const names = ['Disk Space', 'Triage bot', 'Release manager', 'Builder bot']
    async function order() {
      const rows = await Promise.all(
        names.map(async (name) => ({
          name,
          y: (await page.getByText(name, { exact: true }).boundingBox()).y
        }))
      )
      return rows.sort((a, b) => a.y - b.y).map((x) => x.name)
    }
    async function expectOrder(expected, timeout = 10000) {
      await page.waitForFunction(
        ({ expected }) => {
          const labels = [...document.querySelectorAll('*')].filter(
            (e) => e.children.length === 0 && expected.includes(e.textContent)
          )
          const found = labels
            .sort((a, b) => a.getBoundingClientRect().y - b.getBoundingClientRect().y)
            .map((e) => e.textContent)
          return JSON.stringify(found) === JSON.stringify(expected)
        },
        { expected },
        { timeout }
      )
    }
    await assert.rejects(() =>
      expectOrder(['Builder bot', 'Release manager', 'Disk Space', 'Triage bot'], 250)
    )
    console.log('Negative DOM order control rejected wrong order')
    const observations = []
    for (const [mode, label] of [
      ['manual', '\u624b\u52a8'],
      ['name', '\u540d\u79f0'],
      ['recent', '\u6700\u8fd1'],
      ['smart', '\u667a\u80fd\u4f53\u6d3b\u52a8']
    ]) {
      if (mode === 'recent') {
        await page.evaluate(() => {
          const s = window.pinStore
          s.setState({
            folderWorkspaces: s.getState().folderWorkspaces.map((f) => ({
              ...f,
              lastActivityAt: f.id === 'fw-release' ? 1000 : 0
            }))
          })
        })
      }
      await page.getByRole('button', { name: 'Bot \u9009\u9879', exact: true }).click()
      await page.getByRole('menuitem').filter({ hasText: '\u6392\u5e8f\u65b9\u5f0f' }).hover()
      await page.getByRole('menuitemradio', { name: label, exact: true }).click()
      await page.keyboard.press('Escape')
      await page.keyboard.press('Escape')
      await page.mouse.move(900, 700)
      await page.waitForFunction(
        (mode) => window.pinStore.getState().botSidebarView.sortBy === mode,
        mode
      )
      const expected =
        mode === 'name'
          ? ['Triage bot', 'Builder bot', 'Disk Space', 'Release manager']
          : mode === 'manual'
            ? ['Triage bot', 'Disk Space', 'Release manager', 'Builder bot']
            : ['Triage bot', 'Release manager', 'Disk Space', 'Builder bot']
      await expectOrder(expected)
      await page.screenshot({ path: path.join(output, `sort-${mode}.png`) })
      observations.push({ mode, order: await order() })
    }
    await page.evaluate(() => {
      const s = window.pinStore
      s.setState({
        folderWorkspaces: s.getState().folderWorkspaces.map((f) => ({
          ...f,
          lastActivityAt: f.id === 'fw-builder' ? 2000 : f.lastActivityAt
        }))
      })
    })
    await expectOrder(['Triage bot', 'Builder bot', 'Release manager', 'Disk Space'])
    observations.push({ activity: 'builder', order: await order() })
    await page.screenshot({ path: path.join(output, 'pinned-activity.png') })
    const writes = await page.evaluate(() => window.pinWrites)
    assertWrites(
      writes,
      ['manual', 'manual', 'name', 'recent', 'smart'].map((sortBy) => ({
        sortBy,
        pins: ['local/triage']
      }))
    )
    await page.reload({ waitUntil: 'domcontentloaded', timeout: 240000 })
    await page.getByText('Triage bot', { exact: true }).waitFor({ timeout: 180000 })
    await page.evaluate(async () => {
      const { useAppStore } = await import('/src/store/index.ts')
      window.pinStore = useAppStore
      window.pinWrites = []
      useAppStore.setState({ botSidebarView: JSON.parse(localStorage.getItem('pin-test-view')) })
      window.api.ui.set = async (patch) => {
        window.pinWrites.push(patch)
        localStorage.setItem('pin-test-view', JSON.stringify(patch.botSidebarView))
      }
    })
    await expectOrder(['Triage bot', 'Disk Space', 'Release manager', 'Builder bot'])
    observations.push({
      reload: await order(),
      controlledStateRestore:
        'script injects localStorage into store; NOT persistence, native hydration or restart evidence'
    })
    fs.writeFileSync(
      path.join(output, 'menu-journey.json'),
      JSON.stringify({ observations, writes }, null, 2)
    )
    console.log('FOUR SORTS SMART ACTIVITY AND CONTROLLED STATE RESTORE PASS')
    await page.getByText('Triage bot', { exact: true }).click({ button: 'right' })
    assertWrites(await page.evaluate(() => window.pinWrites), [])
    await page.getByRole('menuitem', { name: /^(Unpin|\u53d6\u6d88\u7f6e\u9876)$/ }).click()
    if (
      (await page.evaluate(() => window.pinStore.getState().botSidebarView.pinnedBotIds)).length
    ) {
      throw new Error('unpin failed')
    }
    assertWrites(await page.evaluate(() => window.pinWrites), [{ sortBy: 'smart', pins: [] }])
    await page.mouse.move(900, 700)
    await expectOrder(['Disk Space', 'Triage bot', 'Release manager', 'Builder bot'])
    await page.screenshot({ path: path.join(output, 'unpinned-order.png') })
    observations.push({
      unpin: await order(),
      activityAfterReload: 'fixture resets timestamps to zero',
      sortBy: 'smart'
    })
    fs.writeFileSync(
      path.join(output, 'menu-journey.json'),
      JSON.stringify(
        { observations, writes, unpinWrites: await page.evaluate(() => window.pinWrites) },
        null,
        2
      )
    )
    console.log('MENU UNPIN WRITE AND DOM ORDER PASS')
    await page.evaluate(async () => {
      const catalog = await import('/src/lib/bot-catalog-snapshot.ts')
      window.pinCatalog = catalog
      window.pinStore.getState().setBotSidebarView({ sortBy: 'manual' })
      catalog.publishBots(
        catalog.readHostBots('local').map((bot) => ({ ...bot, sidebarOrder: undefined }))
      )
      catalog.setBotHostListing({
        hosts: [{ hostId: 'local', state: 'live' }],
        updateNeeded: []
      })
      window.pinRpcWrites = []
      window.api.runtime.call = async (request) => {
        window.pinRpcWrites.push(request)
        return { ok: true, result: {} }
      }
    })
    const start = await page.getByText('Disk Space', { exact: true }).boundingBox()
    const end = await page.getByText('Builder bot', { exact: true }).boundingBox()
    await page.mouse.move(start.x + 8, start.y + 8)
    await page.mouse.down()
    await page.mouse.move(end.x + 8, end.y + 20, { steps: 12 })
    await page.waitForFunction(
      () => document.querySelector('[data-bot-sidebar-entry].opacity-0'),
      null,
      { timeout: 3000 }
    )
    await page.evaluate(() =>
      window.pinCatalog.setBotHostListing({
        hosts: [{ hostId: 'local', state: 'offline' }],
        updateNeeded: []
      })
    )
    await page.mouse.up()
    await page.mouse.move(900, 700)
    await expectOrder(['Disk Space', 'Triage bot', 'Release manager', 'Builder bot'])
    const writesWhileOffline = await page.evaluate(() =>
      window.pinRpcWrites.filter(
        (r) => r.method === 'bots.update' || r.method === 'bots.groups.reorder'
      )
    )
    if (writesWhileOffline.length) {
      throw new Error('offline drag wrote partial order')
    }
    console.log('OFFLINE DRAG STARTED AND CANCELLED WITHOUT ORDER WRITES')
    await page.evaluate(
      async (root) => {
        const { toRuntimeExecutionHostId } = await import(
          `/@fs/${root}/src/shared/execution-host/execution-host.ts`
        )
        const shared =
          await import('/src/runtime/hosts/shared-bot-hosts/shared-bot-host-catalog.ts')
        const catalog = window.pinCatalog
        const hostId = toRuntimeExecutionHostId('pin-shared')
        window.pinSharedKey = `${hostId}/triage`
        window.api.sharedBotHosts = {
          list: async () => ({
            sharing: true,
            requests: [],
            hosts: [
              {
                environmentId: 'pin-shared',
                shareId: 'pin-share',
                botId: 'triage',
                botName: 'Shared triage',
                ownerName: 'Fixture owner',
                link: 'offline',
                accepting: false,
                placedAt: 10000,
                agentCard: { mascot: 'H1' },
                holds: false,
                held: []
              }
            ]
          }),
          onChanged: () => () => {}
        }
        shared.installSharedBotHostCatalog()
        await shared.sharedBotHostsAnswered()
        catalog.setBotHostListing({
          hosts: [
            { hostId: 'local', state: 'live' },
            { hostId, state: 'offline' }
          ],
          updateNeeded: []
        })
        const seed = catalog.readHostBots('local')[0]
        catalog.publishBots(
          catalog.readHostBots('local').map((bot, index) => ({ ...bot, sidebarOrder: index }))
        )
        catalog.publishBots(
          [
            {
              ...seed,
              id: 'triage',
              name: 'Shared triage',
              folderWorkspaceId: 'fw-shared-triage',
              sidebarOrder: 4,
              hostId
            }
          ],
          { threadReplies: false, webhooks: undefined },
          hostId
        )
      },
      root.replaceAll('\\', '/')
    )
    await page.getByText('Shared triage', { exact: true }).waitFor()
    const beforeShared = await page.evaluate(() => window.pinWrites.length)
    await page.getByText('Shared triage', { exact: true }).click({ button: 'right' })
    assert.equal(
      await page.getByRole('menuitem', { name: /^(Pin to top|\u7f6e\u9876)$/ }).count(),
      1
    )
    assert.equal(await page.evaluate(() => window.pinWrites.length), beforeShared)
    await page.getByRole('menuitem', { name: /^(Pin to top|\u7f6e\u9876)$/ }).click()
    const sharedView = await page.evaluate(() => ({
      key: window.pinSharedKey,
      view: window.pinStore.getState().botSidebarView
    }))
    assert.deepEqual(sharedView.view.pinnedBotIds, [sharedView.key])
    assert.equal(await page.evaluate(() => window.pinWrites.length), beforeShared + 1)
    await expectOrder([
      'Shared triage',
      'Disk Space',
      'Triage bot',
      'Release manager',
      'Builder bot'
    ])
    await page.screenshot({ path: path.join(output, 'shared-pinned.png') })
    await page.getByText('Shared triage', { exact: true }).click({ button: 'right' })
    await page.getByRole('menuitem', { name: /^(Unpin|\u53d6\u6d88\u7f6e\u9876)$/ }).click()
    assert.deepEqual(
      await page.evaluate(() => window.pinStore.getState().botSidebarView.pinnedBotIds),
      []
    )
    assert.equal(await page.evaluate(() => window.pinWrites.length), beforeShared + 2)
    await expectOrder([
      'Disk Space',
      'Triage bot',
      'Release manager',
      'Builder bot',
      'Shared triage'
    ])
    console.log('MOCKED SHARED OFFLINE MENU PIN/UNPIN HOST QUALIFICATION PASS')

    fs.writeFileSync(
      path.join(output, 'pin-writes.json'),
      JSON.stringify(await page.evaluate(() => window.pinWrites), null, 2)
    )
  } finally {
    if (b) {
      await b.close()
    }
    await server.close()
  }
})().catch((e) => {
  console.error(e)
  process.exitCode = 1
})
