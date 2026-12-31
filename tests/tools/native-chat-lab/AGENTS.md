# Native Chat Lab

A dev build of Orca with simulated agents and a panel beside the chat that puts it in any state. The chat, its host code, journal, store and rendering are the real ones, so chat edits hot-reload as in `pnpm dev`. Use it to check a native chat change, or to show the user one. To screenshot a single component, use [component fixtures](../../../docs/agents-md-refs/component-fixtures.md) instead.

## Check your own change

Always launch it hidden, and keep its output:

```bash
mkdir -p ~/.cache/my-task # use your task's name
ORCA_BACKGROUND_LAUNCH=1 pnpm dev:chat-lab --scenario everything > ~/.cache/my-task/lab.log 2>&1
```

- Connect Playwright to the `cdpUrl` on the log's `ORCA_DEV_INSTANCE` line. Do not read `out/dev-instance.json`: the newest launch overwrites it, so you could end up driving the user's window.
- Click `[data-lab-action="<action id>"]` to run an action. `[data-lab-status]` is `off`, `idle` or `working`; its `data-lab-playing` is empty once the scenario ends. `[data-lab-item]` lists running work.
- The chat is in `#root` and the panel is in `#chat-lab`.
- Stop it with SIGTERM to the `runnerPid` on that same line. The temporary profile is then deleted.

## Show the user

Never open the window yourself. Give the user a command that opens the exact state, including the directory:

```bash
cd <worktree> && pnpm dev:chat-lab --agent codex --scenario everything --theme light --width 480
```

If a state needs clicks after that, list them by button name.

| Option       | Values                                   | Default  |
| ------------ | ---------------------------------------- | -------- |
| `--agent`    | `claude`, `codex`, `grok` (ACP)          | `claude` |
| `--scenario` | see below                                | `short`  |
| `--theme`    | `dark`, `light`, `system`                | `dark`   |
| `--width`    | chat width in pixels, or `full`          | `full`   |
| `--speed`    | a multiplier such as `0.5`, or `instant` | `1`      |
| `--no-panel` | hides the panel, for clean screenshots   |          |
| `--keep`     | keeps the temporary profile after exit   |          |

Scenarios: `empty`, `short`, `long`, `very-long`, `images`, `rich`, `live-turn`, `command-run`, `real-pace`, `thought-run`, `long-command-run`, `everything`, `waiting`, `queued`, `idle-background`, `trouble`.

## Measure how steady the live line is

`node tests/tools/native-chat-lab/measure-stability.mjs <cdpUrl> "Commands at a real pace"` plays a scenario and prints each change a reader saw, then an `instability` score: lines of text replaced or moved per minute, plus half a point for each flash under 1 second, flip back and row change. Lower is steadier. Compare versions on the same scenario only.

## Panel

- A **conversation** opens a new chat and plays a scenario into it.
- An **action** joins the running turn, so actions stack: start sub-agents, then a background task, then a command. When the agent is idle, an action sends its own message first.
- Turn off **Work ends by itself** to keep work running until you finish or fail it under **Running now**.
- **Keep the turn open** stops a turn from ending when its script does.
- Typed messages get the **Reply to me with** action. Stop, approve, answer, queue and steer all work.

## Add a scenario or an action

Add a typed script to `LAB_SCENARIOS` in `scenarios/lab-scenarios.ts`. It appears in the panel and as a `--scenario` value:

```ts
{
  id: 'edit-while-building',
  label: 'Edit while building',
  description: 'A file edit during a background build',
  play: (chat) =>
    chat.user('Build it, and fix the total.', async (turn) => {
      await turn.background({ command: 'pnpm build', description: 'Full build', ms: 20_000 })
      await turn.tool({ tool: 'command', command: 'pnpm test' }, { ms: 3000, fails: true })
      await turn.say('One test fails. I will fix it.')
    })
}
```

Wrap calls in `Promise.all` to overlap them, and in `chat.instantly` to build history without waiting. Buttons are the same scripts, in the `scenarios/lab-*-actions.ts` files. `scenarios/lab-script.ts` lists everything a turn can do. A new chat picks up script and protocol changes without a restart.

## How it works

`launch/start-lab.mjs` starts the normal dev app with a temporary home and profile, and points Orca's agent commands at `agent/lab-agent-entry.ts`. That program speaks each agent's own protocol over stdio: Claude's stream-json, Codex's app-server and Grok's ACP. A Vite plugin in `launch/` adds the panel and relays its commands to the agent.

If the chat supports a new provider event, encode it in the matching `agent/*-wire.ts`, copying a recorded frame rather than inventing one.

Keep the lab out of production: nothing in `src/` may import it, and the packager leaves out `tests/`. Keep real agents, credentials and user data out of it too.

## Limits

- Not simulated: Codex plan approval, bot and connector cards, automation runs, paired servers and host outages, memory and import cards, MCP Apps and elicitation, Claude workflows, prompt suggestions, model fallback notices and inline visuals.
- Some actions are off for an agent that has no such event, for example Monitor outside Claude.
- Stop ends the Claude or Grok process, so the panel says "Not running" until the next message.
- Only macOS has been tried.
