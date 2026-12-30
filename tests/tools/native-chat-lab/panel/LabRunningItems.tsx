import { Check, X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import type { LabCommand, LabState } from '../scenarios/lab-contract'
import { commandChat } from './lab-connection'
import { LabHeading } from './LabSection'

const KINDS = {
  command: 'Command',
  tool: 'Tool',
  subagent: 'Sub-agent',
  background: 'Background',
  prompt: 'Waiting on you'
} as const

/** Everything the simulated agent has in progress, each with a way to end it now. */
export function LabRunningItems({
  chatId,
  running
}: {
  chatId: string | null
  running: LabState | null
}): React.JSX.Element {
  const tell = (command: LabCommand): void => {
    if (chatId) {
      commandChat(chatId, command)
    }
  }
  return (
    // A fixed height, so the buttons above stay put while work comes and goes.
    <section className="flex h-52 shrink-0 flex-col gap-2 border-t border-border px-3 py-2.5">
      <LabHeading>Running now</LabHeading>
      {running && running.items.length > 0 ? (
        <ul className="scrollbar-sleek flex min-h-0 flex-1 flex-col gap-0.5 overflow-y-auto">
          {running.items.map((item) => (
            <li key={item.id} className="flex items-center gap-1 text-xs" data-lab-item={item.kind}>
              <span className="min-w-0 flex-1 truncate">
                <span className="text-muted-foreground">{KINDS[item.kind]}</span> {item.label}
              </span>
              {item.kind === 'prompt' ? null : (
                <>
                  <Button
                    size="icon-xs"
                    variant="ghost"
                    aria-label={`Finish ${item.label}`}
                    onClick={() => tell({ kind: 'settle', itemId: item.id, outcome: 'done' })}
                  >
                    <Check />
                  </Button>
                  <Button
                    size="icon-xs"
                    variant="ghost"
                    aria-label={`Fail ${item.label}`}
                    onClick={() => tell({ kind: 'settle', itemId: item.id, outcome: 'failed' })}
                  >
                    <X />
                  </Button>
                </>
              )}
            </li>
          ))}
        </ul>
      ) : (
        <p className="flex-1 text-xs text-muted-foreground">
          {running ? 'Nothing' : 'The next message starts the agent.'}
        </p>
      )}
      <div className="flex gap-1">
        {(
          [
            ['completed', 'Finish turn'],
            ['failed', 'Fail turn'],
            ['interrupted', 'Interrupt']
          ] as const
        ).map(([outcome, label]) => (
          <Button
            key={outcome}
            size="xs"
            variant="outline"
            className="flex-1"
            disabled={running?.status !== 'working'}
            onClick={() => tell({ kind: 'end-turn', outcome })}
          >
            {label}
          </Button>
        ))}
      </div>
    </section>
  )
}
