// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest'
import { createBrowserClientPageCleanup } from '../../../src/main/browser/client-pages/lifecycle/browser-client-page-cleanup'
import { BrowserClientPageRetainedRegistry } from '../../../src/renderer/src/components/browser-pane/host-guest/client-pages/browser-client-page-retained-registry'

const RENDERER_ID = 11
const MAX_PAGES = 2
let nextGuestId = 100
let registry: BrowserClientPageRetainedRegistry
let tags: ReturnType<typeof createTag>[] = []

afterEach(() => {
  registry.dispose()
  tags = []
})

/** Like Electron's tag: once out of the DOM it has no guest id and hears no further events. */
function createTag() {
  const id = ++nextGuestId
  let attached = false
  let kill!: () => void
  const destroyed = new Promise<void>((resolve) => (kill = resolve))
  const webview = Object.assign(document.createElement('webview'), {
    getWebContentsId: () => {
      if (!attached || !webview.isConnected) {
        throw new Error('no guest')
      }
      return id
    }
  })
  const emit = (event: string): void => {
    if (webview.isConnected) {
      webview.dispatchEvent(new Event(event))
    }
  }
  return {
    id,
    webview,
    destroyed,
    attach: () => {
      attached = true
      emit('did-attach')
    },
    load: () => {
      emit('did-finish-load')
      emit('did-stop-loading')
    },
    crash: () => emit('render-process-gone'),
    die: () => {
      kill()
      emit('destroyed')
    }
  }
}

function setup(): void {
  registry = new BrowserClientPageRetainedRegistry({
    document,
    maxPagesPerPartition: MAX_PAGES,
    attachTimeoutMs: 10,
    createWebview: () => {
      const tag = createTag()
      tags.push(tag)
      return tag.webview
    }
  })
}

const pageId = (browserPageId: string, pageHostGeneration = 1) => ({
  partition: 'persist:orca-browser',
  browserPageId,
  pageHostGeneration
})

async function open(page: ReturnType<typeof pageId>) {
  const mounted = registry.mountPage(page)
  const tag = tags.at(-1)!
  tag.attach()
  tag.load()
  await mounted
  return tag
}

/** Main's real cleanup, wired straight to the real registry. */
function cleanupOf(
  tag: ReturnType<typeof createTag>,
  pages: ReturnType<typeof pageId>[],
  options: { claimed?: boolean; closeGuest?: () => void; onRetire?: () => void } = {}
) {
  const claimed = options.claimed ?? true
  return createBrowserClientPageCleanup(
    {
      beginGuestRetirement: () => {
        options.closeGuest?.()
        return tag.destroyed
      },
      retireObservedGuest: () => tag.destroyed
    },
    {
      guestMayExist: true,
      lifecycleClaim: claimed
        ? {
            registration: {
              ...pages[0]!,
              rendererWebContentsId: RENDERER_ID,
              webContentsId: tag.id
            },
            guestAuthority: Symbol('guest'),
            whenDestroyed: tag.destroyed,
            isCurrent: () => true
          }
        : null,
      renderer: {
        rendererWebContentsId: RENDERER_ID,
        isCurrent: () => true,
        mountPage: (page) => registry.mountPage(page),
        retirePage: async (page, destroyedGuestId) => {
          if (destroyedGuestId === undefined) {
            options.onRetire?.()
          }
          return registry.retirePage(page, destroyedGuestId)
        }
      },
      rendererPages: pages,
      routeSession: null,
      route: null
    }
  )
}

/** Opens a page that stays open, so a slot freed twice would let one page too many in. */
async function expectSlotFreedOnce(): Promise<void> {
  await open(pageId('fills-freed-slot'))
  await expect(registry.mountPage(pageId('one-too-many'))).rejects.toThrow(
    'browser_client_page_renderer_partition_capacity'
  )
}

type Tag = ReturnType<typeof createTag>
const orders: [string, (tag: Tag) => Promise<void>][] = [
  [
    'a normal close, which also hears destroyed',
    (tag) => cleanupOf(tag, [pageId('page')], { closeGuest: tag.die })()
  ],
  [
    'a retirement that removes the tag before its guest dies',
    (tag) => cleanupOf(tag, [pageId('page')], { onRetire: () => setTimeout(tag.die) })()
  ],
  [
    'a crash whose guest dies before main retires the page',
    (tag) => {
      tag.crash()
      tag.die()
      return cleanupOf(tag, [pageId('page')])()
    }
  ],
  [
    'a crash reported while main is closing the page',
    (tag) =>
      cleanupOf(tag, [pageId('page')], {
        onRetire: () => {
          tag.crash()
          tag.die()
        }
      })()
  ],
  [
    'a crash cleaned up twice',
    async (tag) => {
      tag.crash()
      tag.die()
      const cleanup = cleanupOf(tag, [pageId('page')])
      await cleanup()
      await cleanup()
    }
  ],
  [
    'a crash of a rekeyed page, retired under both keys',
    (tag) => {
      registry.rekeyPage(pageId('page'), pageId('page', 2))
      tag.crash()
      tag.die()
      return cleanupOf(tag, [pageId('page', 2), pageId('page')])()
    }
  ]
]

describe('client page slots', () => {
  it.each(orders)('frees the slot exactly once after %s', async (_order, run) => {
    setup()
    await open(pageId('stays-open'))
    await run(await open(pageId('page')))
    await expectSlotFreedOnce()
  })

  it('frees the slot exactly once when attaching times out after the guest attached', async () => {
    setup()
    await open(pageId('stays-open'))
    const mounted = registry.mountPage(pageId('page'))
    const tag = tags.at(-1)!
    tag.attach()
    await expect(mounted).rejects.toThrow('browser_client_page_renderer_attach_timeout')
    tag.die()
    await cleanupOf(tag, [pageId('page')], { claimed: false })()
    await expectSlotFreedOnce()
  })

  it('leaves a remounted page alone when its old guest is reported destroyed', async () => {
    setup()
    const old = await open(pageId('page'))
    old.crash()
    const current = await open(pageId('page'))

    registry.retirePage(pageId('page'), old.id)

    expect(registry.findAttachedWebview('page')).toBe(current.webview)
    expect(current.webview.isConnected).toBe(true)
  })
})
