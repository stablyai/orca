import { describe, expect, it } from 'vitest'
import { KEYBINDING_DEFINITIONS } from '../../keybindings/definitions'
import { getEffectiveKeybindingsForDefinition } from '../../keybindings/effective'
import {
  BOT_PAGE_LAYOUT_MAX_ENTRIES,
  BOT_PAGE_MIN_CHAT_WIDTH,
  BOT_PAGE_PANEL_FALLBACK_MAX_WIDTH,
  BOT_PAGE_PANEL_MAX_SAVED_WIDTH,
  BOT_PAGE_PANEL_MIN_WIDTH,
  DEFAULT_BOT_PAGE_LAYOUT,
  botPageLayoutEqual,
  canToggleBotPageChatPaneShortcut,
  clampBotPagePanelWidth,
  clearBotPageChatHiddenOnSidePaneClose,
  isBotPageChatHidden,
  normalizeBotPageLayout,
  resolveBotPagePaneVisibility,
  toggleBotPageChatPaneInLayout,
  withBotPageChatHidden,
  withBotPagePanelWidth
} from './bot-page-layout'

describe('bot-page-layout', () => {
  describe('resolveBotPagePaneVisibility', () => {
    it('shows both chat pane and side/plugin pane by default when a side tab is open', () => {
      const visibility = resolveBotPagePaneVisibility({
        isBotPage: true,
        hasOpenSidePane: true,
        chatPaneHiddenPreference: false,
        activeSideTabIsPlugin: true
      })

      expect(visibility).toEqual({
        showChatPane: true,
        showSidePane: true,
        isSidePaneMaximized: false,
        isPluginTabMaximized: false,
        canToggleChatPane: true
      })
    })

    it('hides the chat pane and maximizes the plugin pane to full width when preferred', () => {
      const visibility = resolveBotPagePaneVisibility({
        isBotPage: true,
        hasOpenSidePane: true,
        chatPaneHiddenPreference: true,
        activeSideTabIsPlugin: true
      })

      expect(visibility).toEqual({
        showChatPane: false,
        showSidePane: true,
        isSidePaneMaximized: true,
        isPluginTabMaximized: true,
        canToggleChatPane: true
      })
    })

    it('maximizes a non-plugin bot side tab while keeping isPluginTabMaximized false', () => {
      const visibility = resolveBotPagePaneVisibility({
        isBotPage: true,
        hasOpenSidePane: true,
        chatPaneHiddenPreference: true,
        activeSideTabIsPlugin: false
      })

      expect(visibility).toEqual({
        showChatPane: false,
        showSidePane: true,
        isSidePaneMaximized: true,
        isPluginTabMaximized: false,
        canToggleChatPane: true
      })
    })

    it('always falls back to showing the chat pane when no side/plugin pane is open', () => {
      const visibility = resolveBotPagePaneVisibility({
        isBotPage: true,
        hasOpenSidePane: false,
        chatPaneHiddenPreference: true,
        activeSideTabIsPlugin: true
      })

      expect(visibility).toEqual({
        showChatPane: true,
        showSidePane: false,
        isSidePaneMaximized: false,
        isPluginTabMaximized: false,
        canToggleChatPane: false
      })
    })

    it('never hides the main workbench on a non-bot workspace even if preference is true', () => {
      const visibility = resolveBotPagePaneVisibility({
        isBotPage: false,
        hasOpenSidePane: true,
        chatPaneHiddenPreference: true,
        activeSideTabIsPlugin: true
      })

      expect(visibility).toEqual({
        showChatPane: true,
        showSidePane: true,
        isSidePaneMaximized: false,
        isPluginTabMaximized: false,
        canToggleChatPane: false
      })
    })

    it('guarantees at least one pane is visible across every input combination (anti-blank-screen invariant)', () => {
      const booleans = [false, true] as const
      for (const isBotPage of booleans) {
        for (const hasOpenSidePane of booleans) {
          for (const chatPaneHiddenPreference of booleans) {
            for (const activeSideTabIsPlugin of booleans) {
              const visibility = resolveBotPagePaneVisibility({
                isBotPage,
                hasOpenSidePane,
                chatPaneHiddenPreference,
                activeSideTabIsPlugin
              })
              expect(visibility.showChatPane || visibility.showSidePane).toBe(true)
              if (!isBotPage || !hasOpenSidePane) {
                expect(visibility.showChatPane).toBe(true)
                expect(visibility.isSidePaneMaximized).toBe(false)
                expect(visibility.canToggleChatPane).toBe(false)
              }
            }
          }
        }
      }
    })
  })

  describe('per-bot layout persistence helpers', () => {
    it('tracks chat-hidden state per bot workspace without affecting other bots', () => {
      const hiddenA = withBotPageChatHidden(DEFAULT_BOT_PAGE_LAYOUT, 'folder:bot-a', true)
      expect(isBotPageChatHidden(hiddenA, 'folder:bot-a')).toBe(true)
      expect(isBotPageChatHidden(hiddenA, 'folder:bot-b')).toBe(false)
      expect(isBotPageChatHidden(hiddenA, null)).toBe(false)

      // Returning the same preference preserves object identity.
      expect(withBotPageChatHidden(hiddenA, 'folder:bot-a', true)).toBe(hiddenA)
      expect(withBotPageChatHidden(hiddenA, 'folder:bot-b', false)).toBe(hiddenA)

      const restoredA = withBotPageChatHidden(hiddenA, 'folder:bot-a', false)
      expect(isBotPageChatHidden(restoredA, 'folder:bot-a')).toBe(false)
      expect(restoredA.hiddenChatWorkspaceKeys).toEqual([])
    })

    it('preserves remembered split panel width across hide/show toggles', () => {
      const resized = withBotPagePanelWidth(DEFAULT_BOT_PAGE_LAYOUT, 640)
      const hidden = withBotPageChatHidden(resized, 'folder:bot-a', true)
      const restored = withBotPageChatHidden(hidden, 'folder:bot-a', false)

      expect(hidden.panelWidth).toBe(640)
      expect(restored.panelWidth).toBe(640)
    })

    it('clears hidden chat state when explicitly closing the side pane so reopening restores split view', () => {
      const hidden = withBotPageChatHidden(DEFAULT_BOT_PAGE_LAYOUT, 'folder:bot-a', true)
      const afterClose = clearBotPageChatHiddenOnSidePaneClose(hidden, 'folder:bot-a')

      expect(isBotPageChatHidden(afterClose, 'folder:bot-a')).toBe(false)
      expect(clearBotPageChatHiddenOnSidePaneClose(afterClose, 'folder:bot-a')).toBe(afterClose)
      expect(clearBotPageChatHiddenOnSidePaneClose(hidden, null)).toBe(hidden)
    })

    it('caps stored hidden workspace keys to the configured bound keeping most recent entries', () => {
      let layout = DEFAULT_BOT_PAGE_LAYOUT
      for (let index = 0; index < BOT_PAGE_LAYOUT_MAX_ENTRIES + 5; index += 1) {
        layout = withBotPageChatHidden(layout, `folder:bot-${index}`, true)
      }

      expect(layout.hiddenChatWorkspaceKeys).toHaveLength(BOT_PAGE_LAYOUT_MAX_ENTRIES)
      expect(layout.hiddenChatWorkspaceKeys[0]).toBe('folder:bot-5')
      expect(layout.hiddenChatWorkspaceKeys.at(-1)).toBe(
        `folder:bot-${BOT_PAGE_LAYOUT_MAX_ENTRIES + 4}`
      )
    })
  })

  describe('clampBotPagePanelWidth', () => {
    it('clamps desired width between min panel width and available container space', () => {
      const result = clampBotPagePanelWidth({
        desiredWidth: 520,
        containerWidth: 1400,
        occupiedWidth: 260
      })

      expect(result).toEqual({
        maxWidth: 1400 - BOT_PAGE_MIN_CHAT_WIDTH - 260,
        renderedWidth: 520
      })
    })

    it('shrinks rendered width cleanly when the window narrows while preserving chat room', () => {
      const result = clampBotPagePanelWidth({
        desiredWidth: 900,
        containerWidth: 1000,
        occupiedWidth: 240
      })

      expect(result).toEqual({
        maxWidth: 440,
        renderedWidth: 440
      })
    })

    it('never produces a width below minimum panel width on extremely narrow windows', () => {
      const result = clampBotPagePanelWidth({
        desiredWidth: 100,
        containerWidth: 480,
        occupiedWidth: 240
      })

      expect(result).toEqual({
        maxWidth: BOT_PAGE_PANEL_MIN_WIDTH,
        renderedWidth: BOT_PAGE_PANEL_MIN_WIDTH
      })
    })

    it('uses fallback max width when container width is unavailable or non-finite', () => {
      expect(
        clampBotPagePanelWidth({
          desiredWidth: 600,
          containerWidth: null,
          occupiedWidth: 260
        })
      ).toEqual({
        maxWidth: BOT_PAGE_PANEL_FALLBACK_MAX_WIDTH,
        renderedWidth: 600
      })

      expect(
        clampBotPagePanelWidth({
          desiredWidth: 5000,
          containerWidth: Number.NaN,
          occupiedWidth: 0
        })
      ).toEqual({
        maxWidth: BOT_PAGE_PANEL_FALLBACK_MAX_WIDTH,
        renderedWidth: BOT_PAGE_PANEL_FALLBACK_MAX_WIDTH
      })
    })
  })

  describe('normalizeBotPageLayout', () => {
    it('returns default layout for missing, primitive, array, or malformed inputs', () => {
      expect(normalizeBotPageLayout(undefined)).toEqual(DEFAULT_BOT_PAGE_LAYOUT)
      expect(normalizeBotPageLayout(null)).toEqual(DEFAULT_BOT_PAGE_LAYOUT)
      expect(normalizeBotPageLayout('corrupt')).toEqual(DEFAULT_BOT_PAGE_LAYOUT)
      expect(normalizeBotPageLayout(42)).toEqual(DEFAULT_BOT_PAGE_LAYOUT)
      expect(normalizeBotPageLayout(['folder:a'])).toEqual(DEFAULT_BOT_PAGE_LAYOUT)
    })

    it('sanitizes valid and partially malformed stored preferences without throwing', () => {
      const normalized = normalizeBotPageLayout({
        hiddenChatWorkspaceKeys: [
          'folder:bot-a',
          '',
          '   ',
          123,
          null,
          'folder:bot-a',
          'folder:bot-b'
        ],
        panelWidth: 512.6
      })

      expect(normalized).toEqual({
        hiddenChatWorkspaceKeys: ['folder:bot-a', 'folder:bot-b'],
        panelWidth: 513
      })
    })

    it('rejects non-positive or non-finite panel widths and clamps extreme positive widths', () => {
      expect(normalizeBotPageLayout({ panelWidth: Number.NaN }).panelWidth).toBeNull()
      expect(normalizeBotPageLayout({ panelWidth: Number.POSITIVE_INFINITY }).panelWidth).toBeNull()
      expect(normalizeBotPageLayout({ panelWidth: 0 }).panelWidth).toBeNull()
      expect(normalizeBotPageLayout({ panelWidth: -200 }).panelWidth).toBeNull()
      expect(normalizeBotPageLayout({ panelWidth: '400' }).panelWidth).toBeNull()
      expect(normalizeBotPageLayout({ panelWidth: 80 }).panelWidth).toBe(BOT_PAGE_PANEL_MIN_WIDTH)
      expect(normalizeBotPageLayout({ panelWidth: 99999 }).panelWidth).toBe(
        BOT_PAGE_PANEL_MAX_SAVED_WIDTH
      )
    })

    it('compares normalized layouts structurally via botPageLayoutEqual', () => {
      const a = normalizeBotPageLayout({
        hiddenChatWorkspaceKeys: ['folder:bot-a'],
        panelWidth: 480
      })
      const b = normalizeBotPageLayout({
        hiddenChatWorkspaceKeys: ['folder:bot-a'],
        panelWidth: 480
      })
      const c = normalizeBotPageLayout({
        hiddenChatWorkspaceKeys: ['folder:bot-b'],
        panelWidth: 480
      })
      const d = normalizeBotPageLayout({
        hiddenChatWorkspaceKeys: ['folder:bot-a'],
        panelWidth: 500
      })

      expect(botPageLayoutEqual(a, b)).toBe(true)
      expect(botPageLayoutEqual(a, c)).toBe(false)
      expect(botPageLayoutEqual(a, d)).toBe(false)
    })
  })

  describe('keyboard shortcut gating and toggle', () => {
    it('enables shortcut only on an active bot page with an open side pane and no modal', () => {
      expect(
        canToggleBotPageChatPaneShortcut({
          isBotPage: true,
          workspaceChromeActive: true,
          hasOpenSidePane: true,
          hasModalOverlay: false
        })
      ).toBe(true)

      expect(
        canToggleBotPageChatPaneShortcut({
          isBotPage: false,
          workspaceChromeActive: true,
          hasOpenSidePane: true,
          hasModalOverlay: false
        })
      ).toBe(false)

      expect(
        canToggleBotPageChatPaneShortcut({
          isBotPage: true,
          workspaceChromeActive: true,
          hasOpenSidePane: false,
          hasModalOverlay: false
        })
      ).toBe(false)

      expect(
        canToggleBotPageChatPaneShortcut({
          isBotPage: true,
          workspaceChromeActive: false,
          hasOpenSidePane: true,
          hasModalOverlay: false
        })
      ).toBe(false)

      expect(
        canToggleBotPageChatPaneShortcut({
          isBotPage: true,
          workspaceChromeActive: true,
          hasOpenSidePane: true,
          hasModalOverlay: true
        })
      ).toBe(false)
    })

    it('toggles chat visibility when gated open and no-ops when gated off', () => {
      const blocked = toggleBotPageChatPaneInLayout(DEFAULT_BOT_PAGE_LAYOUT, {
        workspaceKey: 'folder:bot-a',
        isBotPage: true,
        workspaceChromeActive: true,
        hasOpenSidePane: false,
        hasModalOverlay: false
      })
      expect(blocked.changed).toBe(false)
      expect(blocked.layout).toBe(DEFAULT_BOT_PAGE_LAYOUT)

      const hidden = toggleBotPageChatPaneInLayout(DEFAULT_BOT_PAGE_LAYOUT, {
        workspaceKey: 'folder:bot-a',
        isBotPage: true,
        workspaceChromeActive: true,
        hasOpenSidePane: true,
        hasModalOverlay: false
      })
      expect(hidden.changed).toBe(true)
      expect(isBotPageChatHidden(hidden.layout, 'folder:bot-a')).toBe(true)

      const restored = toggleBotPageChatPaneInLayout(hidden.layout, {
        workspaceKey: 'folder:bot-a',
        isBotPage: true,
        workspaceChromeActive: true,
        hasOpenSidePane: true,
        hasModalOverlay: false
      })
      expect(restored.changed).toBe(true)
      expect(isBotPageChatHidden(restored.layout, 'folder:bot-a')).toBe(false)
    })

    it('registers botPage.chatPane.toggle with a conflict-free default shortcut across platforms', () => {
      const definition = KEYBINDING_DEFINITIONS.find((def) => def.id === 'botPage.chatPane.toggle')
      expect(definition).toBeDefined()
      expect(definition?.group).toBe('Bots')
      expect(definition?.scope).toBe('global')
      expect(definition?.defaultBindings).toEqual({
        darwin: ['Mod+Shift+L'],
        linux: ['Mod+Shift+L'],
        win32: ['Mod+Shift+L']
      })

      for (const platform of ['darwin', 'linux', 'win32'] as const) {
        const chord = getEffectiveKeybindingsForDefinition(definition!, platform)[0]
        const conflicting = KEYBINDING_DEFINITIONS.filter(
          (other) =>
            other.id !== 'botPage.chatPane.toggle' &&
            other.scope === 'global' &&
            getEffectiveKeybindingsForDefinition(other, platform).includes(chord)
        )
        expect(conflicting).toEqual([])
      }
    })
  })
})
