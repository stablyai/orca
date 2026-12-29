import { createRoot } from 'react-dom/client'
import { flushSync } from 'react-dom'
import '@/assets/main.css'
import App from '@/App'
import { TitlebarLeftControls } from '@/app-shell/chrome/TitlebarLeftControls'
import { TitlebarMainStrip } from '@/app-shell/chrome/TitlebarMainStrip'
import { WindowControls } from '@/app-shell/chrome/WindowControls'
import { syncZoomCSSVar } from '@/app-shell/chrome/ui-zoom'
import { getTabRootStateClasses } from '@/components/tab-bar/strip/drop-indicator'

export function AppWorkspaceShell({ layout }) {
  return (
    <div className="app-shell-frame" data-shell-card="">
      <div className="titlebar">
        <div className="flex items-center shrink-0 mr-2">
          <TitlebarLeftControls layout={layout} />
        </div>
        <TitlebarMainStrip layout={layout} />
      </div>
    </div>
  )
}

// Older frameless checkouts have neither the native frame policy nor color sync.
const [frame] = Object.values(
  import.meta.glob('../../src/main/window/presentation/window-title-bar-overlay.ts', {
    eager: true
  })
)
const [theme] = Object.values(
  import.meta.glob('../../src/renderer/src/app-shell/chrome/sync-title-bar-overlay-colors.ts', {
    eager: true
  })
)
const zoom = Number(document.body.dataset.zoom)
const drawn = document.body.dataset.drawn === 'true'
const native = frame?.nativeTitleBarOptions('win32', false, false).titleBarOverlay
const overlay = native && !drawn
let options = native
window.api = {
  ui: {
    hasNativeTitleBarOverlay: Boolean(overlay),
    getZoomLevel: () => zoom,
    syncWindowChrome: (factor, colors) => {
      options = frame.titleBarOverlayOptions(false, factor, colors)
    },
    isMaximized: async () => false,
    onMaximizeChanged: () => () => {}
  }
}
syncZoomCSSVar()
theme?.syncTitleBarOverlayColors()
const factor = 1.2 ** zoom
Object.defineProperty(navigator, 'windowControlsOverlay', {
  value: Object.assign(new EventTarget(), {
    visible: Boolean(overlay),
    getTitlebarAreaRect: () => new DOMRect(0, 0, innerWidth - 138 / factor, options.height / factor)
  })
})

const root = createRoot(document.getElementById('root'))
// Exercise the drawn buttons separately when Windows defaults to a native frame.
flushSync(() =>
  root.render(
    <>
      <App />
      {native && drawn && <WindowControls closeOnly={false} />}
    </>
  )
)
const tab = document.createElement('button')
tab.className = getTabRootStateClasses(true)
tab.textContent = 'Terminal'
tab.role = 'tab'
document.getElementById('titlebar-tabs').append(tab)
if (overlay) {
  const controls = document.createElement('div')
  controls.id = 'overlay'
  Object.assign(controls.style, {
    position: 'fixed',
    top: 0,
    right: 0,
    display: 'flex',
    background: options.color,
    color: options.symbolColor,
    height: `${options.height / factor}px`
  })
  for (const symbol of ['−', '□', '×']) {
    const button = document.createElement('span')
    button.style.cssText = `display:grid;place-items:center;width:${46 / factor}px`
    button.textContent = symbol
    controls.append(button)
  }
  document.body.append(controls)
}
document.body.dataset.native = String(Boolean(native))
