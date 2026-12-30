import type { LabAction } from './lab-script.ts'
import { LAB_SESSION_ACTIONS } from './lab-session-actions.ts'
import { LAB_TASK_ACTIONS } from './lab-task-actions.ts'
import { LONG_REPLY, MEDIUM_REPLY, RICH_REPLY, SHORT_REPLY, THOUGHT } from './lab-texts.ts'
import { LAB_TOOL_ACTIONS } from './lab-tool-actions.ts'

/** Every button in the panel. An action joins the running turn, or starts one with `prompt`. */
export const LAB_ACTIONS: readonly LabAction[] = [
  {
    id: 'short-reply',
    label: 'Short reply',
    group: 'Reply',
    prompt: 'Is the rounding fixed?',
    run: async (turn) => {
      await turn.wait(700)
      await turn.say(SHORT_REPLY)
    }
  },
  {
    id: 'think-then-reply',
    label: 'Think, then reply',
    group: 'Reply',
    prompt: 'Why is the total wrong?',
    run: async (turn) => {
      await turn.think(THOUGHT)
      await turn.wait(500)
      await turn.say(MEDIUM_REPLY)
    }
  },
  {
    id: 'long-reply',
    label: 'Long reply',
    group: 'Reply',
    prompt: 'Explain the flush handler in detail.',
    run: (turn) => turn.say(LONG_REPLY)
  },
  {
    id: 'rich-reply',
    label: 'Rich content',
    group: 'Reply',
    prompt: 'Summarise the change with code and a table.',
    run: (turn) => turn.say(RICH_REPLY)
  },
  {
    id: 'silent-work',
    label: 'Work silently',
    group: 'Reply',
    prompt: 'Take your time.',
    run: (turn) => turn.wait(15_000)
  },
  {
    id: 'image-reply',
    label: 'Reply with images',
    group: 'Reply',
    prompt: 'Show me the screenshots.',
    run: (turn) =>
      turn.say(
        `Here is the wide one:\n\n![Wide screenshot](${turn.workspace}/images/wide.png)\n\nAnd the tall one:\n\n![Tall screenshot](${turn.workspace}/images/tall.png)`
      )
  },
  ...LAB_TOOL_ACTIONS,
  ...LAB_TASK_ACTIONS,
  ...LAB_SESSION_ACTIONS
]
