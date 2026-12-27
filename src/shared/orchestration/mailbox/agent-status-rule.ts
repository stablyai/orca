export const WORKER_ASK_ANSWER_RULE =
  "A worker's ask takes one answer. Send later results with orchestration send --to dispatch:<dispatchId> --subject 'Result' --body '...'. If the worker finished on a paired server, continuing requires a new worker there."

export const AGENT_MAIL_ANSWER_RULE = `Answer only what agent mail asks. You can reply again to a direct bot question or handoff. ${WORKER_ASK_ANSWER_RULE} Never send acknowledgements or thanks. Write plain sentences with normal spacing.`

export const MAIL_EXAMPLE_NOTE =
  '(in cmd.exe use --subject "Update" --body "Ready to review" for plain words. For bodies with apostrophes, quotes, trailing backslashes or shell syntax, use --body-file <path>)'

export const AGENT_MAIL_QUOTING_RULE = `Single-quote --body, --subject, --question and --note to keep backticks and $() literal. In fish, double literal backslashes first. Write an apostrophe as '\\'' in Bash, zsh or fish. In PowerShell double each apostrophe, including curly ones ('I''m ready' or 'I’’m ready'). In cmd.exe use double quotes for simple values, as in --subject "Blocked" --body "Need access", --question "Which host?" or --note "In progress". For embedded quotes or trailing backslashes in Windows PowerShell 5.1 or cmd.exe, or % or ! in cmd.exe, put the text in a file and pass --body-file <path> or --note-file <path>. Keep subjects and questions simple.`

/** The one rule for where work stands, said the same way in every help, preamble and guide. */
export const AGENT_STATUS_RULE = `Status never wakes: put where your work stands on your item (bot) or task (worker), and read theirs there. To answer an agent waiting on you, whether accepting or reporting the result, reply to its message (orca orchestration reply --id <msg>); to make one act, or to pass on your owner's decision or an instruction, send a question or handoff (--item <n> only for the recipient's item it is about). ${AGENT_MAIL_ANSWER_RULE}`

/** AGENT_STATUS_RULE for orchestration help: where each kind of agent keeps its status, and the
 *  one worker status send that is recorded instead of delivered. */
export const ORCHESTRATION_STATUS_RULE = `${AGENT_STATUS_RULE} A worker's is task-update --note; a bot's is its item (orca bot item comment). An active worker's --type status (the default) to its own coordinator is recorded there too and wakes no one, unless it carries --thread-id.`
