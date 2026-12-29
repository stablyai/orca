import assert from 'node:assert/strict'
import { verifyPixels } from './verify-pixels.mjs'

async function waitForPhase(page) {
  await page
    .waitForFunction(() =>
      [...document.querySelectorAll('[data-agent-spinner]')].every((element) => {
        const animations = element.getAnimations({ subtree: true })
        // Offscreen rings must hold no animation; onscreen ones run on the shared phase.
        if (element.hasAttribute('data-animation-offscreen')) {
          return animations.length === 0
        }
        return (
          animations.length === 1 &&
          animations[0].startTime === 0 &&
          animations[0].playState === 'running'
        )
      })
    )
    .catch(async (error) => {
      console.log(
        await page.evaluate(() =>
          [...document.querySelectorAll('[data-agent-spinner]')].slice(0, 3).map((element) => ({
            html: element.outerHTML,
            width: getComputedStyle(element).width,
            state: document.visibilityState,
            animations: element.getAnimations({ subtree: true }).map((animation) => ({
              name: animation.animationName,
              start: animation.startTime,
              time: animation.currentTime
            }))
          }))
        )
      )
      throw error
    })
}

// Visibility comes from geometry, independent of the marker under test.
async function waitForScrollState(page, expectVisible) {
  await page.waitForFunction((wantVisible) => {
    const scroller = document.querySelector('#scroller').getBoundingClientRect()
    const rings = [...document.querySelectorAll('[data-agent-spinner]')]
    const visible = rings.filter((ring) => {
      const rect = ring.getBoundingClientRect()
      return rect.bottom > scroller.top && rect.top < scroller.bottom
    })
    if (visible.length > 0 !== wantVisible) {
      return false
    }
    return rings.every((ring) => {
      const animations = ring.getAnimations({ subtree: true })
      if (visible.includes(ring)) {
        return (
          !ring.hasAttribute('data-animation-offscreen') &&
          animations.length === 1 &&
          animations[0].startTime === 0 &&
          animations[0].playState === 'running'
        )
      }
      return ring.hasAttribute('data-animation-offscreen') && animations.length === 0
    })
  }, expectVisible)
}

// Through a whole 3-loop iteration (60 steps), into the next and hours in, the grid must sit exactly on cell step % 20.
async function verifyBrailleFrames(page) {
  const mismatches = await page.evaluate(() => {
    const frames = document.querySelector('.agent-working-braille-frames')
    const animation = frames.getAnimations()[0]
    animation.pause()
    const box = frames.getBoundingClientRect()
    const cellAt = (time) => {
      animation.currentTime = time
      const { m41, m42 } = new DOMMatrix(getComputedStyle(frames).transform)
      const [column, row] = [(-m41 * 5) / box.width, (-m42 * 4) / box.height]
      const whole = Math.abs(column - Math.round(column)) + Math.abs(row - Math.round(row)) < 0.01
      return whole ? Math.round(row) * 5 + Math.round(column) : `between cells: ${column}, ${row}`
    }
    const wrong = []
    for (const start of [0, 21_600 * 12]) {
      for (let step = start; step < start + 80; step++) {
        const time = (step * 1000) / 12
        // Mid-step, so rounding at the boundary cannot decide the result.
        const cell = cellAt(time + 500 / 12)
        if (cell !== step % 20) {
          wrong.push({ step, cell })
        }
        // At a seam either neighbour may show, never a blank or a half-moved grid.
        for (const offset of [0, 0.001, 0.002, 0.003, 0.004, 0.006]) {
          const seam = cellAt(time + offset)
          if (seam !== step % 20 && seam !== (step + 19) % 20) {
            wrong.push({ step, offset, seam })
          }
        }
      }
    }
    animation.play()
    animation.startTime = 0
    return wrong
  })
  assert.deepEqual(mismatches, [])
}

// Flipping the setting must swap mounted loaders in place, in the same boxes.
async function verifyLiveSwitch(page) {
  const read = () =>
    page.evaluate(() => ({
      braille: document.querySelectorAll('.agent-working-braille-frames').length,
      rings: document.querySelectorAll('.agent-working-spinner').length,
      boxes: [...document.querySelectorAll('.spinner-cell')].map((cell) => {
        const { x, y, width, height } = cell
          .querySelector('[data-agent-spinner]')
          .getBoundingClientRect()
        return [x, y, width, height]
      })
    }))
  // Reduced motion, so a turned ring's bounding box is not mistaken for a layout shift.
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await page.evaluate(() => window.spinnerBenchmark.render({ count: 4 }))
  const off = await read()
  await page.evaluate(() => window.spinnerBenchmark.setBraille(true))
  const on = await read()
  await page.evaluate(() => window.spinnerBenchmark.setBraille(false))
  const offAgain = await read()
  assert.deepEqual([off.rings, off.braille], [4, 0])
  assert.deepEqual([on.rings, on.braille], [0, 4])
  assert.deepEqual(on.boxes, off.boxes)
  assert.deepEqual(offAgain, off)
  await page.emulateMedia({ reducedMotion: 'no-preference' })
}

// At 7px the setting swaps the ring for a pulsing dot, centred in the same 7px box.
async function verifyBadgeDot(page) {
  const render = (options) =>
    page.evaluate((value) => window.spinnerBenchmark.render(value), { badge: true, ...options })
  await render({ count: 4, braille: false })
  assert.equal(await page.locator('.agent-working-spinner').count(), 4)
  assert.equal(await page.locator('.agent-working-pulse').count(), 0)
  await render({ count: 4, braille: true })
  await waitForPhase(page)
  const read = () =>
    page.evaluate(() =>
      [...document.querySelectorAll('.spinner-cell')].map((cell) => {
        const box = cell.firstElementChild.getBoundingClientRect()
        const dot = cell.querySelector('.agent-working-pulse')
        const rect = dot.getBoundingClientRect()
        return {
          box: [box.width, box.height],
          dot: [rect.x - box.x, rect.y - box.y, rect.width, rect.height],
          loaders: cell.querySelectorAll('.agent-working-spinner, .agent-working-braille-frames')
            .length
        }
      })
    )
  const expected = Array.from({ length: 4 }, () => ({
    box: [7, 7],
    dot: [1, 1, 5, 5],
    loaders: 0
  }))
  assert.deepEqual(await read(), expected)
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await page.waitForFunction(() =>
    [...document.querySelectorAll('.agent-working-pulse')].every(
      (dot) => dot.getAnimations().length === 0 && getComputedStyle(dot).opacity === '1'
    )
  )
  assert.deepEqual(await read(), expected)
  await page.emulateMedia({ reducedMotion: 'no-preference' })
  await render({ count: 200, offset: 5000, braille: true })
  await waitForScrollState(page, false)
  await page.evaluate(() => {
    document.querySelector('#scroller').scrollTop = 5000
  })
  await waitForScrollState(page, true)
  return true
}

export async function verifyRendering(app, page, outputDir) {
  await page.emulateMedia({ reducedMotion: 'no-preference' })
  await page.evaluate(() => window.spinnerBenchmark.render({ count: 4, paired: true }))
  await waitForPhase(page)
  const unzoomedRatio = await page.evaluate(() => window.devicePixelRatio)
  const pixelComparisons = await verifyPixels(app, page, outputDir, waitForPhase)
  await app.evaluate(({ BrowserWindow }) =>
    BrowserWindow.getAllWindows()[0].webContents.setZoomFactor(1)
  )
  // The zoom reaches the page late; boxes read before it settles are off by thousandths of a pixel.
  await page.waitForFunction((ratio) => window.devicePixelRatio === ratio, unzoomedRatio)
  await verifyLiveSwitch(page)
  const badgeDot = await verifyBadgeDot(page)
  const loaders = {}
  for (const loader of ['ring', 'braille']) {
    loaders[loader] = await verifyLoader(page, loader === 'braille')
  }
  assert.ok(
    await app.evaluate(({ BrowserWindow }) =>
      BrowserWindow.getAllWindows().every((window) => !window.isVisible() && !window.isFocused())
    )
  )
  return { pixelComparisons, liveSwitch: true, badgeDot, loaders, hiddenWindow: true }
}

async function verifyLoader(page, braille) {
  const render = (options) =>
    page.evaluate((value) => window.spinnerBenchmark.render(value), { ...options, braille })
  await render({ count: 4, paired: true })
  await waitForPhase(page)
  if (braille) {
    await verifyBrailleFrames(page)
  }
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await page.waitForFunction(() =>
    [...document.querySelectorAll('[data-agent-spinner]')].every((element) => {
      if (element.getAnimations({ subtree: true }).length > 0) {
        return false
      }
      const frames = element.querySelector('.agent-working-braille-frames')
      if (frames) {
        const [lit, half, still] = [...frames.querySelectorAll('path')].map(
          (path) => getComputedStyle(path).display
        )
        return lit === 'none' && half === 'none' && still !== 'none'
      }
      const ring = getComputedStyle(element)
      return ring.borderTopColor === ring.borderLeftColor
    })
  )
  await page.emulateMedia({ reducedMotion: 'no-preference' })
  await waitForPhase(page)
  await render({ count: 200, offset: 5000 })
  await page.waitForFunction(
    () => document.querySelectorAll('[data-agent-spinner][data-animation-offscreen]').length === 200
  )
  await waitForPhase(page)
  for (const [scrollTop, expectVisible] of [
    [5000, true],
    [0, false],
    [5000, true]
  ]) {
    await page.evaluate((value) => {
      document.querySelector('#scroller').scrollTop = value
    }, scrollTop)
    await waitForScrollState(page, expectVisible)
  }
  // Track a ring that was running before the hide: it must stop, then restart on the shared phase.
  await page.evaluate(() => {
    const scroller = document.querySelector('#scroller').getBoundingClientRect()
    const ring = [...document.querySelectorAll('[data-agent-spinner]')].find((element) => {
      const rect = element.getBoundingClientRect()
      return rect.bottom > scroller.top && rect.top < scroller.bottom
    })
    ring.id = 'tracked-ring'
    document.querySelector('#grid').style.display = 'none'
  })
  await page.waitForFunction(() => {
    const ring = document.querySelector('#tracked-ring')
    return (
      ring.hasAttribute('data-animation-offscreen') &&
      ring.getAnimations({ subtree: true }).length === 0
    )
  })
  await page.evaluate(() => {
    document.querySelector('#grid').style.display = 'grid'
  })
  await page.waitForFunction(() => {
    const ring = document.querySelector('#tracked-ring')
    const animations = ring.getAnimations({ subtree: true })
    return (
      !ring.hasAttribute('data-animation-offscreen') &&
      animations.length === 1 &&
      animations[0].startTime === 0 &&
      animations[0].playState === 'running'
    )
  })
  await waitForPhase(page)
  await render({ count: 4, paired: true })
  await waitForPhase(page)
  const { candidateSteps, ...iterationEvents } = await page.evaluate(async () => {
    const events = { baseline: 0, candidate: 0, candidateSteps: 0 }
    // Read the live transform without seeking: the candidate must keep stepping.
    const candidate = document.querySelector(
      '.agent-working-braille-frames, .agent-working-spinner'
    )
    let lastTransform = getComputedStyle(candidate).transform
    const sampler = setInterval(() => {
      const transform = getComputedStyle(candidate).transform
      if (transform !== lastTransform) {
        events.candidateSteps++
        lastTransform = transform
      }
    }, 10)
    const count = (event) => {
      if (event.animationName === 'spinner-benchmark-spin') {
        events.baseline++
      }
      if (['agent-spinner-rotate', 'agent-working-braille-step'].includes(event.animationName)) {
        events.candidate++
      }
    }
    // The fixture, like the app, drops this event on nodes; count through the untouched original.
    EventTarget.prototype.addEventListener.call(document, 'animationiteration', count, true)
    try {
      await new Promise((resolve) => setTimeout(resolve, 1250))
    } finally {
      clearInterval(sampler)
      document.removeEventListener('animationiteration', count, true)
    }
    return events
  })
  assert.ok(iterationEvents.baseline >= 2)
  // The ring iterates once a day; each of the two braille marks at most once in the window (every 5 s).
  assert.ok(iterationEvents.candidate <= (braille ? 2 : 0))
  // 12 steps/s over 1.25 s is 15 steps; allow for three lost to scheduling.
  assert.ok(candidateSteps >= 12, `candidate stepped ${candidateSteps} times in 1.25 s`)
  return {
    offscreenPause: true,
    iterationEvents,
    candidateSteps,
    phases: true,
    ...(braille && { brailleFrames: true }),
    reducedMotion: true,
    scrollReveal: true,
    displayReveal: true
  }
}
