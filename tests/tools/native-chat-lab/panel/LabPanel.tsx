import { useState } from 'react'
import { Pause, Play, RotateCcw, StepForward } from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from '@/components/ui/select'
import { Switch } from '@/components/ui/switch'
import { useAppStore } from '@/store/index'
import { selectActiveTabForWorktree } from '@/store/slices/tabs/active-tab-selection'
import { LAB_ACTIONS } from '../scenarios/lab-actions'
import type { LabAgentId, LabSpeed } from '../scenarios/lab-contract'
import { LAB_SCENARIOS } from '../scenarios/lab-scenarios'
import { openLabChat, reportLabError, runLabAction } from './lab-chats'
import { commandChat, setControls, useLabControls, useRunningAgent } from './lab-connection'
import { labOptions } from './lab-options'
import { recallPanel, rememberPanel } from './lab-panel-memory'
import { LabRunningItems } from './LabRunningItems'
import { LabRow, LabSection } from './LabSection'
import { useChatWidth } from './use-chat-width'

const AGENTS: readonly { id: LabAgentId; label: string }[] = [
  { id: 'claude', label: 'Claude' },
  { id: 'codex', label: 'Codex' },
  { id: 'grok', label: 'Grok (ACP)' }
]
const SPEEDS: readonly LabSpeed[] = [0.25, 0.5, 1, 2, 5, 'instant']
const WIDTHS = ['full', '900', '640', '480', '360'] as const
const THEMES = ['dark', 'light', 'system'] as const

function useActiveChatId(): string | null {
  return useAppStore((state) => {
    const worktreeId = state.activeWorktreeId
    const tabs = worktreeId ? state.unifiedTabsByWorktree[worktreeId] : undefined
    const chats = tabs?.filter((tab) => tab.contentType === 'agent-session') ?? []
    const focused = worktreeId ? selectActiveTabForWorktree(state, worktreeId) : null
    if (focused?.contentType === 'agent-session') {
      return focused.entityId
    }
    const active = new Set(
      (worktreeId ? (state.groupsByWorktree[worktreeId] ?? []) : []).map(
        (group) => group.activeTabId
      )
    )
    return (chats.find((tab) => active.has(tab.id)) ?? chats.at(-1))?.entityId ?? null
  })
}

function LabSelect<Value extends string>({
  label,
  value,
  options,
  disabled,
  onChange
}: {
  label: string
  value: Value
  options: readonly { value: Value; label: string }[]
  disabled?: boolean
  onChange: (value: Value) => void
}): React.JSX.Element {
  return (
    <LabRow label={label}>
      <Select
        value={value}
        disabled={disabled}
        onValueChange={(next) => {
          const option = options.find((entry) => entry.value === next)
          if (option) {
            onChange(option.value)
          }
        }}
      >
        <SelectTrigger size="xs" density="compact" className="w-40" aria-label={label}>
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {options.map((option) => (
            <SelectItem key={option.value} value={option.value}>
              {option.label}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </LabRow>
  )
}

export function LabPanel(): React.JSX.Element {
  const [agent, setAgent] = useState<LabAgentId>(() => recallPanel().agent ?? labOptions.agent)
  const [scenario, setScenario] = useState(() => recallPanel().scenario ?? labOptions.scenario)
  const [opening, setOpening] = useState(false)
  const [width, setWidth] = useChatWidth()
  const theme = useAppStore((state) => state.settings?.theme ?? 'dark')
  const chatId = useActiveChatId()
  const running = useRunningAgent(chatId)
  const controls = useLabControls()
  const working = running?.status === 'working'

  const open = (nextAgent: LabAgentId, nextScenario: string): void => {
    setAgent(nextAgent)
    setScenario(nextScenario)
    rememberPanel({ agent: nextAgent, scenario: nextScenario })
    setOpening(true)
    void openLabChat(nextAgent, nextScenario)
      .catch(reportLabError)
      .finally(() => setOpening(false))
  }
  const supported = (entry: { agents?: readonly LabAgentId[] }): boolean =>
    !entry.agents || entry.agents.includes(agent)
  const groups = [...new Set(LAB_ACTIONS.map((action) => action.group))]

  return (
    <div className="flex h-full flex-col border-l border-border bg-card text-card-foreground">
      <header className="flex items-center gap-2 border-b border-border px-3 py-2">
        <h1 className="text-sm font-medium">Native chat lab</h1>
        <Badge
          variant="secondary"
          className="ml-auto"
          data-lab-status={running?.status ?? 'off'}
          data-lab-playing={running?.scenario ?? ''}
        >
          {running ? (working ? 'Working' : running.scenario ? 'Playing' : 'Idle') : 'Not running'}
        </Badge>
      </header>
      <div className="scrollbar-sleek min-h-0 flex-1 overflow-y-auto">
        <LabSection title="Conversation">
          <LabSelect
            label="Agent"
            value={agent}
            options={AGENTS.map(({ id, label }) => ({ value: id, label }))}
            disabled={opening}
            onChange={(next) => open(next, scenario)}
          />
          <div className="grid grid-cols-2 gap-1">
            {LAB_SCENARIOS.map((entry) => (
              <Button
                key={entry.id}
                size="xs"
                variant={entry.id === scenario ? 'secondary' : 'ghost'}
                className="justify-start"
                aria-pressed={entry.id === scenario}
                disabled={opening || !supported(entry)}
                title={entry.description}
                onClick={() => open(agent, entry.id)}
              >
                <span className="truncate">{entry.label}</span>
              </Button>
            ))}
          </div>
          <Button
            size="xs"
            variant="outline"
            disabled={opening}
            onClick={() => open(agent, scenario)}
          >
            <RotateCcw />
            Restart scenario
          </Button>
        </LabSection>

        <LabSection title="Playback">
          <LabSelect
            label="Speed"
            value={String(controls.speed)}
            options={SPEEDS.map((speed) => ({
              value: String(speed),
              label: speed === 'instant' ? 'Instant' : `${speed}x`
            }))}
            onChange={(next) =>
              setControls(chatId, { speed: next === 'instant' ? 'instant' : Number(next) })
            }
          />
          <div className="flex gap-1">
            <Button
              size="xs"
              variant="outline"
              className="flex-1"
              onClick={() => setControls(chatId, { paused: !controls.paused })}
            >
              {controls.paused ? <Play /> : <Pause />}
              {controls.paused ? 'Resume' : 'Pause'}
            </Button>
            <Button
              size="xs"
              variant="outline"
              className="flex-1"
              disabled={!controls.paused || !running}
              onClick={() => chatId && commandChat(chatId, { kind: 'step' })}
            >
              <StepForward />
              Step
            </Button>
          </div>
          <LabRow label="Work ends by itself">
            <Switch
              size="compact"
              aria-label="Work ends by itself"
              checked={controls.autoFinish}
              onCheckedChange={(autoFinish) => setControls(chatId, { autoFinish })}
            />
          </LabRow>
          <LabRow label="Keep the turn open">
            <Switch
              size="compact"
              aria-label="Keep the turn open"
              checked={controls.holdTurn}
              onCheckedChange={(holdTurn) => setControls(chatId, { holdTurn })}
            />
          </LabRow>
        </LabSection>

        {groups.map((group) => (
          <LabSection key={group} title={group}>
            <div className="flex flex-wrap gap-1">
              {LAB_ACTIONS.filter((action) => action.group === group).map((action) => (
                <Button
                  key={action.id}
                  size="xs"
                  variant="outline"
                  data-lab-action={action.id}
                  disabled={!chatId || opening || !supported(action)}
                  onClick={() => chatId && void runLabAction(chatId, action).catch(reportLabError)}
                >
                  {action.label}
                </Button>
              ))}
            </div>
          </LabSection>
        ))}

        <LabSection title="Composer and view">
          <LabSelect
            label="Reply to me with"
            value={controls.replyWith}
            options={LAB_ACTIONS.filter(supported).map((action) => ({
              value: action.id,
              label: action.group === 'Reply' ? action.label : `${action.group}: ${action.label}`
            }))}
            onChange={(replyWith) => setControls(chatId, { replyWith })}
          />
          <LabSelect
            label="Chat width"
            value={width === null ? 'full' : String(width)}
            options={[
              ...WIDTHS.map((value) => ({
                value: String(value),
                label: value === 'full' ? 'Fill window' : `${value} px`
              })),
              ...(width === null || WIDTHS.some((value) => value === String(width))
                ? []
                : [{ value: String(width), label: `${width} px` }])
            ]}
            onChange={(next) => setWidth(next === 'full' ? null : Number(next))}
          />
          <LabSelect
            label="Theme"
            value={theme}
            options={THEMES.map((value) => ({
              value,
              label: `${value[0]?.toUpperCase()}${value.slice(1)}`
            }))}
            onChange={(next) => void useAppStore.getState().updateSettings({ theme: next })}
          />
        </LabSection>
        <p className="p-3 font-mono text-2xs break-words text-muted-foreground select-text">
          pnpm dev:chat-lab --agent {agent} --scenario {scenario}
          {width === null ? '' : ` --width ${width}`}
          {theme === 'dark' ? '' : ` --theme ${theme}`}
        </p>
      </div>
      <LabRunningItems chatId={chatId} running={running} />
    </div>
  )
}
