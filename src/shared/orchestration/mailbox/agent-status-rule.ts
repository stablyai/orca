/** How to answer agent mail: only what it asks, repeatable for later results, with no acknowledgements. */
export const AGENT_MAIL_ANSWER_RULE =
  'When you answer agent mail, answer only what it asks (you can reply to the same message id again with a later result); never send acknowledgements or thanks; write plain sentences with normal spacing.'

export const MAIL_EXAMPLE_NOTE =
  '(in cmd.exe use --subject "Update" --body "Ready to review" for plain words. For bodies with apostrophes, quotes, trailing backslashes or shell syntax, use --body-file <path>)'

export const AGENT_MAIL_QUOTING_RULE = `Single-quote --body, --subject, --question and --note to keep backticks and $() literal. In fish, double literal backslashes first. Write an apostrophe as '\\'' in Bash, zsh or fish. In PowerShell double each apostrophe, including curly ones ('I''m ready' or 'I’’m ready'). In cmd.exe use double quotes for simple values, as in --subject "Blocked" --body "Need access", --question "Which host?" or --note "In progress". For embedded quotes or trailing backslashes in Windows PowerShell 5.1 or cmd.exe, or % or ! in cmd.exe, put the text in a file and pass --body-file <path> or --note-file <path>. Keep subjects and questions simple.`

/** The one rule for where work stands, said the same way in every help, preamble and guide. */
export const AGENT_STATUS_RULE = `Status never wakes: put where your work stands on your item (bot) or task (worker), and read theirs there. To answer an agent waiting on you, whether accepting or reporting the result, reply to its message (orca orchestration reply --id <msg>); to make one act, or to pass on your owner's decision or an instruction, send a question or handoff (--item <n> only for the recipient's item it is about). ${AGENT_MAIL_ANSWER_RULE}`

/** Antigravity ACP variant directing replies through the session-scoped native MCP tools. */
export function antigravityAgentStatusRule(role: 'worker' | 'bot'): string {
  const replyTool =
    role === 'worker'
      ? 'orca_worker_reply({ id: "<msg>", body: "<answer>" })'
      : 'orca_bot_reply_message({ id: "<msg>", body: "<answer>" })'
  const sendClause =
    role === 'bot'
      ? 'to make one act, or to pass on your owner decision or an instruction, send a question or handoff via orca_bot_send_message'
      : 'to make one act, or to pass on your owner decision or an instruction, send a question or handoff'
  return `Status never wakes: put where your work stands on your item (bot) or task (worker), and read theirs there. To answer an agent waiting on you, whether accepting or reporting the result, reply to its message (${replyTool}); ${sendClause}. ${AGENT_MAIL_ANSWER_RULE}`
}

/** AGENT_STATUS_RULE for orchestration help: where each kind of agent keeps its status, and the
 *  one worker status send that is recorded instead of delivered. */
export const ORCHESTRATION_STATUS_RULE = `${AGENT_STATUS_RULE} A worker's is task-update --note; a bot's is its item (orca bot item comment). An active worker's --type status (the default) to its own coordinator is recorded there too and wakes no one, unless it carries --thread-id.`
