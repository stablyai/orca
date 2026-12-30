import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { I18nProvider } from '@/i18n/I18nProvider'
import { TooltipProvider } from '@/components/ui/tooltip'
import './lab-panel.css'
import { startLab } from './lab-chats'
import { labOptions } from './lab-options'
import { LabPanel } from './LabPanel'
import { applyChatWidth } from './use-chat-width'

const hot = import.meta.hot
const container = document.getElementById('chat-lab') ?? document.createElement('aside')
container.id = 'chat-lab'
container.setAttribute('aria-label', 'Native chat lab')
document.body.append(container)

if (labOptions.panel) {
  const root = createRoot(container)
  root.render(
    <StrictMode>
      <I18nProvider>
        <TooltipProvider>
          <LabPanel />
        </TooltipProvider>
      </I18nProvider>
    </StrictMode>
  )
  hot?.dispose(() => root.unmount())
} else {
  document.documentElement.dataset.chatLabPanel = 'hidden'
  applyChatWidth(labOptions.width)
}
void startLab()
