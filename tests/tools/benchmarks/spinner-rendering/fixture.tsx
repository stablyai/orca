import React from 'react'
import { flushSync } from 'react-dom'
import { createRoot } from 'react-dom/client'
import { AgentStateDot } from '../../../../src/renderer/src/components/agent/status/AgentStateDot'
import { AgentWorkingSpinner } from '../../../../src/renderer/src/components/agent/status/AgentWorkingSpinner'
import { getDefaultSettings } from '../../../../src/shared/orca-profiles/constants'
import { ignoreAnimationIterationEvents } from '../../../../src/renderer/src/app-shell/startup/ignore-animation-iteration-events'
import { useAppStore } from '../../../../src/renderer/src/store'
import {
  UI_ZOOM_MIN,
  UI_ZOOM_MAX
} from '../../../../src/shared/app-lifecycle/windows/ui-zoom-level'
import './fixture.css'

type FixtureOptions = {
  count: number
  baseline?: boolean
  offset?: number
  paired?: boolean
  /** Draws the 7px badge size, which AgentStateDot never uses. */
  badge?: boolean
  /** Turns the "New agent loader" setting on; the pixel baseline matches the ring it replaces. */
  braille?: boolean
}

function anchorBaseline(event: React.AnimationEvent<HTMLSpanElement>): void {
  const animation = event.currentTarget.getAnimations()[0]
  if (animation) {
    animation.startTime = 0
  }
}

function Fixture({
  count,
  baseline = false,
  offset = 0,
  paired = false,
  badge = false
}: Omit<FixtureOptions, 'braille'>) {
  return (
    <div id="scroller" style={{ height: 700, overflow: 'auto', overflowAnchor: 'none' }}>
      <div style={{ height: offset }} />
      <div id="grid" style={{ display: 'grid', gridTemplateColumns: 'repeat(20, 32px)' }}>
        {Array.from({ length: count }, (_, index) => {
          const size = index % 4 < 2 ? 'size-2' : 'size-1.5'
          return (
            <div
              className="spinner-cell"
              key={index}
              style={{
                width: 32,
                height: 32,
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center'
              }}
            >
              {badge ? (
                <AgentWorkingSpinner size={7} />
              ) : baseline || (paired && index % 2 === 0) ? (
                <span
                  className={`inline-flex shrink-0 items-center justify-center ${size === 'size-2' ? 'h-3 w-3' : 'h-2.5 w-2.5'}`}
                >
                  <span
                    data-baseline=""
                    onAnimationStart={anchorBaseline}
                    className={`spinner-benchmark-baseline block shrink-0 rounded-full border-solid border-agent-working-text/25 border-t-agent-working-text ${size === 'size-2' ? 'size-[12px] border-[1.75px]' : 'size-[10px] border-[1.5px]'}`}
                  />
                </span>
              ) : (
                <AgentStateDot
                  state="working"
                  size={size === 'size-2' ? 'md' : 'sm'}
                  title={null}
                />
              )}
            </div>
          )
        })}
      </div>
      <div style={{ height: 1000 }} />
    </div>
  )
}

function setBraille(on: boolean): void {
  useAppStore.setState({
    settings: { ...getDefaultSettings('/home/test'), experimentalNewAgentLoader: on }
  })
}

// As the app does before its first root; without it every loop round wakes the page.
ignoreAnimationIterationEvents()
const root = createRoot(document.getElementById('root')!)
Object.assign(window, {
  spinnerBenchmark: {
    zoomExtremes: [1.2 ** UI_ZOOM_MIN, 1.2 ** UI_ZOOM_MAX],
    setBraille: (on: boolean) => flushSync(() => setBraille(on)),
    render({ braille = false, ...options }: FixtureOptions) {
      // Unmount first so every render starts fresh mounts.
      flushSync(() => root.render(null))
      setBraille(braille)
      flushSync(() => root.render(<Fixture {...options} />))
    }
  }
})
