// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest'
import {
  swipeLandingBotItemPaneId,
  swipeLandingIsExcluded,
  swipeLandingRemotePageId
} from './history-swipe-surface-targets'

describe('history swipe surface targets', () => {
  it('excludes horizontal-panning widgets while leaving ordinary app containers eligible', () => {
    const xterm = document.createElement('div')
    xterm.className = 'xterm'
    const xtermChild = document.createElement('span')
    xterm.appendChild(xtermChild)

    const board = document.createElement('div')
    board.setAttribute('data-workspace-board-sheet', '')

    const plain = document.createElement('div')

    expect(swipeLandingIsExcluded([xtermChild, xterm, document.body])).toBe(true)
    expect(swipeLandingIsExcluded([board, document.body])).toBe(true)
    expect(swipeLandingIsExcluded([plain, document.body])).toBe(false)
  })

  it('resolves a streamed remote browser page id only when the path crosses the remote frame', () => {
    const pane = document.createElement('div')
    pane.setAttribute('data-browser-annotate-page', 'remote-page-7')
    const frame = document.createElement('canvas')
    frame.setAttribute('data-testid', 'remote-browser-frame')
    pane.appendChild(frame)

    const htmlDocPreview = document.createElement('div')
    htmlDocPreview.setAttribute('data-browser-annotate-page', 'preview-doc-1')
    const previewChild = document.createElement('div')
    htmlDocPreview.appendChild(previewChild)

    expect(swipeLandingRemotePageId([frame, pane, document.body])).toBe('remote-page-7')
    expect(swipeLandingRemotePageId([previewChild, htmlDocPreview, document.body])).toBeNull()
  })

  it('resolves an open BotItemPane id from its ancestor attribute', () => {
    const itemPane = document.createElement('div')
    itemPane.setAttribute('data-bot-item-pane', 'item-pane-1')
    const commentRow = document.createElement('p')
    itemPane.appendChild(commentRow)

    expect(swipeLandingBotItemPaneId([commentRow, itemPane, document.body])).toBe('item-pane-1')
    expect(swipeLandingBotItemPaneId([document.body])).toBeNull()
  })
})
