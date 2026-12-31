// Plays a scenario in a running lab and scores how much of the live tool line the reader sees redrawn.
// node tests/tools/native-chat-lab/measure-stability.mjs <cdpUrl> ["Commands at a real pace"] [maxSeconds]
import { chromium } from '@playwright/test'

const [cdpUrl, scenario = 'Commands at a real pace', maxSeconds = '60'] = process.argv.slice(2)
if (!cdpUrl) {
  throw new Error('Pass the cdpUrl printed on the lab’s ORCA_DEV_INSTANCE line.')
}
const LINE_PX = 400
const FLASH_MS = 1000
const FLIP_MS = 15_000

/** One entry per change on screen: `{ t, rows: [{ y, parts: [{ slot, text, x, w }] }] }`. */
function watchLiveLine(limitMs) {
  const slotOf = (text) =>
    text.startsWith('Thinking')
      ? 'thinking'
      : /^\d+[smh]\b/.test(text)
        ? 'clock'
        : /^(Running|Ran) \d+ /.test(text)
          ? 'count'
          : 'label'
  const readRow = (element) => {
    const parts = new Map()
    const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT)
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const parent = node.parentElement
      if (
        !node.textContent.trim() ||
        parent.closest('[data-native-chat-find-skip],.sr-only,.invisible')
      ) {
        continue
      }
      let part = parent
      while (part.parentElement !== element && part.parentElement.tagName === 'SPAN') {
        part = part.parentElement
      }
      const range = document.createRange()
      range.selectNodeContents(node)
      const { x, width } = range.getBoundingClientRect()
      const known = parts.get(part)
      parts.set(part, {
        text: (known?.text ?? '') + node.textContent,
        x: known?.x ?? Math.round(x),
        w: (known?.w ?? 0) + width
      })
    }
    return [...parts.values()]
      .map((part) => ({ ...part, slot: slotOf(part.text.trim()) }))
      .filter(({ text }) => !/^(Sending to|Waiting for)/.test(text.trim()))
  }
  return new Promise((resolve) => {
    const start = performance.now()
    const frames = []
    let last = ''
    const tick = () => {
      const t = performance.now() - start
      const rows = [
        ...document.querySelectorAll(
          '#root [data-native-chat-tool-run-state=live], #root [data-native-chat-activity-line]'
        )
      ]
        .filter((element) => element.getBoundingClientRect().height > 0)
        .map((element) => ({
          y: Math.round(element.getBoundingClientRect().y),
          parts: readRow(element)
        }))
        .filter(({ parts }) => parts.length > 0)
      // A clock may tick without counting as a change.
      const key = JSON.stringify(rows, (name, value) =>
        name === 'w'
          ? undefined
          : typeof value === 'string'
            ? value.replace(/\d+[smh]\b/g, '#')
            : value
      )
      if (key !== last) {
        last = key
        frames.push({ t, rows })
      }
      const ended = document.querySelector('[data-lab-status]')?.dataset.labStatus === 'idle'
      if (ended || t > limitMs) {
        resolve({ frames, end: t })
      } else {
        requestAnimationFrame(tick)
      }
    }
    tick()
  })
}

function scoreFrames(frames, end) {
  const totals = { changes: 0, swappedPx: 0, movedPx: 0, flashes: 0, flips: 0, rowChanges: 0 }
  const born = new Map()
  const states = []
  let before
  for (const { t, rows } of frames) {
    const parts = new Map()
    for (const row of rows) {
      for (const part of row.parts) {
        let slot = part.slot
        for (let copy = 2; parts.has(slot); copy += 1) {
          slot = `${part.slot} ${copy}`
        }
        parts.set(slot, { ...part, y: row.y })
      }
    }
    const state = [...parts.keys()].filter((slot) => slot !== 'clock').join('+')
    if (state !== states.at(-1)?.state) {
      if (states.at(-2)?.state === state && t - states.at(-1).t < FLIP_MS) {
        totals.flips += 1
      }
      states.push({ state, t })
    }
    if (before) {
      totals.changes += 1
      totals.rowChanges += rows.length === before.rowCount ? 0 : 1
      for (const slot of new Set([...parts.keys(), ...before.parts.keys()])) {
        const now = parts.get(slot)
        const was = before.parts.get(slot)
        const ticks = slot === 'clock' || slot === 'thinking'
        if (!now || !was || (now.text !== was.text && !ticks)) {
          totals.swappedPx += Math.max(now?.w ?? 0, was?.w ?? 0)
        } else if (slot !== 'clock' && (Math.abs(now.x - was.x) > 2 || now.y !== was.y)) {
          totals.movedPx += now.w
        }
      }
    }
    for (const slot of new Set([...parts.keys(), ...born.keys()])) {
      const text = slot === 'thinking' && parts.has(slot) ? slot : parts.get(slot)?.text
      const known = born.get(slot)
      if (slot === 'clock' || known?.text === text) {
        continue
      }
      totals.flashes += known && t - known.t < FLASH_MS ? 1 : 0
      if (text === undefined) {
        born.delete(slot)
      } else {
        born.set(slot, { text, t })
      }
    }
    before = { parts, rowCount: rows.length }
  }
  const minutes = (end - frames[0].t) / 60_000
  const perMinute =
    (totals.swappedPx / LINE_PX +
      totals.movedPx / LINE_PX +
      (totals.flashes + totals.flips + totals.rowChanges) / 2) /
    minutes
  return { ...totals, changesPerMinute: totals.changes / minutes, instability: perMinute }
}

const browser = await chromium.connectOverCDP(cdpUrl)
try {
  const page = browser
    .contexts()
    .flatMap((context) => context.pages())
    .find((candidate) => candidate.url().includes('localhost'))
  await page.locator('#chat-lab').getByRole('button', { name: scenario, exact: true }).click()
  await page.waitForFunction(
    () => document.querySelector('[data-lab-status]')?.dataset.labStatus === 'working'
  )
  const { frames, end } = await page.evaluate(watchLiveLine, Number(maxSeconds) * 1000)
  const first = frames.findIndex(({ rows }) => rows.length > 0)
  if (first === -1) {
    throw new Error(`No live line appeared in "${scenario}".`)
  }
  // Prose between two runs hides the line for a while, so only the empty end is left out.
  const stop = frames.findLastIndex(({ rows }) => rows.length > 0) + 1
  const live = frames.slice(first, stop)
  for (const { t, rows } of live) {
    const line = rows.map(({ parts }) => parts.map(({ text }) => text.trim()).join(' | '))
    console.log((t / 1000).toFixed(2).padStart(6), line.join('  //  '))
  }
  const score = scoreFrames(live, frames[stop]?.t ?? end)
  console.log(
    Object.entries(score)
      .map(([name, value]) => `${name} ${Number(value.toFixed(1))}`)
      .join(', ')
  )
} finally {
  await browser.close()
}
