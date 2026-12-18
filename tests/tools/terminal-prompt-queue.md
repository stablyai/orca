# Terminal prompt queue acceptance scenarios

These manual checks describe the proposed behavior in [#71830](https://github.com/stablyai/orca/issues/71830).
They cover the desktop Terminal view. Run them when the queue is available, using disposable agent
sessions and a scratch workspace. Record the OS, CLI version, and whether the session is local or on
an SSH host. Repeat with Claude Code and Codex where supported.

## Leave a plan running

1. Start a long turn in pane A. Open a second agent in pane B.
2. While A is working, press `Ctrl+Shift+L` in A. Add each of the following as a separate entry with
   Enter, using a CLI that supports both commands.

   - `/compact`
   - `/rename search-fix`
   - `Run the search tests and summarize any failures.`

3. Collapse the queue with Esc. Switch to B and keep working there. Leave A connected without
   interacting with it. For this run, use a task that needs no approval.

**Expected** — A finishes the original turn before receiving the first command. It finishes compaction
before the rename, then receives the test request exactly once. Verify the changed session name and
the test report. B receives none of A’s inputs and can make progress throughout.

Check the order at the CLI as well as on the queue cards. A terminal write only proves that input
was sent. The next item needs evidence that the CLI handled the previous input and is ready again.
A slash command can finish without a new chat turn. An old idle signal or a gap in output is
insufficient.

## Change a pending plan

- **Order.** During a long turn, pause the queue and add `Summarize the fix`, `Check formatting`
  and `Run tests`. Move the last item to the front. The queue stays paused, the current turn
  continues, and the summary still precedes the formatting check. The row actions are **Delete**,
  **Edit**, **Move to front**. The last action is disabled on the first row.
- **Editing.** Delete the formatting check. Resume while the current turn is busy and edit
  `Run tests` to say `Run only the search tests`. Let the turn finish before saving. Nothing
  should be sent while editing. Save and verify that the revised request runs once, followed
  by the summary. Repeat with Cancel and expect the original request.
- **Keyboard.** Use Shift+Enter for a newline and Enter to enqueue a single multiline prompt.
  Type an unsent draft, toggle the queue closed and open with `Ctrl+Shift+L`, and verify the draft
  survives. Collapsing returns focus to the terminal without changing the pause state.

## Check when delivery must wait

| Condition                                                               | Expected result                                                                                            |
| ----------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| An approval, trust dialog or question appears                           | No queued input or Enter reaches the dialog. Continue only after the user handles it and the CLI is ready. |
| The terminal input line already contains text                           | Preserve the user's text. Never clear it, append to it or submit it.                                       |
| The user stops the active turn                                          | Retain the pending items and wait for explicit resume.                                                     |
| A connection drops after submission but before confirmation             | Mark the outcome as uncertain. Hold later items for review and avoid replay on reconnect.                  |
| The agent exits to a shell or a different agent starts in the same pane | Keep the old text available for review. Never deliver it to the new process.                               |

Repeat the background and disconnect cases with a remote session. Check that a second client or a
repeated completion event cannot submit the same entry twice. If the host cannot establish session
identity or readiness, the queue should explain why it is waiting.
