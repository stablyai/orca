import type { BotTemplate } from '../create/bot-templates'

export const BOT_TEMPLATES_PLANNING: readonly BotTemplate[] = [
  {
    id: 'briefing',
    category: 'planning',
    name: 'Project briefing',
    line: 'A weekly brief on the projects you pick.',
    firstChat:
      'Writes what changed, what’s blocked and what needs a decision for the projects you pick.',
    mascot: 'G1',
    watches: 'Linear projects and GitHub repos',
    does: 'Writes what changed, what’s blocked and what needs a decision.',
    reports: 'Here, Fridays at 3 PM',
    connectors: ['github', 'linear'],
    schedules: [
      {
        id: 'weekly-brief',
        when: 'Fridays at 3 PM',
        what: 'The brief',
        rrule: '0 15 * * 5',
        prompt:
          'Write this week’s brief on the projects my owner picked with the status-brief skill: changed, blocked, needs a decision.'
      }
    ],
    events: [],
    skills: ['status-brief', 'run-discipline'],
    example: [
      'Mobile v2: 6 issues closed, 2 waiting on design.',
      'Needs a decision: ORC-902, push permission copy.'
    ]
  },
  {
    id: 'docs-upkeep',
    category: 'planning',
    name: 'Docs upkeep',
    line: 'Flags docs that no longer match merged code.',
    firstChat:
      'Reads last week’s merged pull requests and lists docs pages that now say something wrong.',
    mascot: 'L2',
    watches: 'Merged pull requests and the docs in the repos you pick',
    does: 'Lists docs pages that no longer match what merged, with the line that is now wrong.',
    reports: 'Here, Wednesdays at 10 AM',
    connectors: ['github'],
    schedules: [
      {
        id: 'weekly-docs',
        when: 'Wednesdays at 10 AM',
        what: 'Docs to update',
        rrule: '0 10 * * 3',
        prompt:
          'Read last week’s merged pull requests in the repos my owner picked and list docs pages that now say something wrong, with the page, the line and what changed.'
      }
    ],
    events: [],
    skills: ['run-discipline'],
    example: [
      'docs/remote.md still says SSH needs a restart; #4108 removed that.',
      '1 more page mentions the old setting name.'
    ]
  },
  {
    id: 'spec-drafts',
    category: 'planning',
    name: 'Spec drafting',
    line: 'Turns a discussion into a short spec you can share.',
    firstChat:
      'Give it a Slack thread or a doc. It drafts a one-page spec and asks about anything left open.',
    mascot: 'T1',
    watches: 'Slack threads and docs you hand it',
    does: 'Drafts a one-page spec: problem, decision, scope, open questions.',
    reports: 'Here, when you ask',
    connectors: ['slack', 'google'],
    schedules: [],
    events: [],
    skills: ['spec-format', 'run-discipline'],
    example: [
      'Draft: “Bot sharing v2”. 3 decisions, 2 open questions.',
      'Saved to your Drive as a doc.'
    ]
  },
  {
    id: 'backlog-cleanup',
    category: 'planning',
    name: 'Backlog cleanup',
    line: 'Finds stale, duplicate and unowned issues.',
    firstChat:
      'Lists issues untouched for 60 days, likely duplicates and issues with no owner, for a team you pick.',
    mascot: 'P3',
    watches: 'Linear issues for the team you pick',
    does: 'Lists stale issues, likely duplicates and issues with no owner.',
    reports: 'Here, on the 1st of each month',
    connectors: ['linear'],
    schedules: [
      {
        id: 'monthly-list',
        when: '1st of each month at 9 AM',
        what: 'Cleanup list',
        rrule: '0 9 1 * *',
        prompt:
          'List the team’s Linear issues untouched for 60 days, likely duplicates (using the issue-triage skill) and issues with no owner. Change nothing until my owner says so.'
      }
    ],
    events: [],
    skills: ['issue-triage', 'run-discipline'],
    example: ['14 issues untouched since August.', 'ORC-511 and ORC-688 look like the same bug.']
  },
  {
    id: 'research-desk',
    category: 'planning',
    name: 'Research desk',
    line: 'Answers a research question with a short, sourced brief.',
    firstChat:
      'Asks what you want to know and what the answer is for, then posts a one-page brief here: the answer, what’s checked and what’s only reported, what’s disputed, what it couldn’t find, and every source with its date.',
    mascot: 'N1',
    watches: 'The questions you send',
    does: 'Reads primary sources and writes a short brief that keeps checked facts apart from claims.',
    reports: 'Here, when a brief is ready',
    connectors: [],
    schedules: [],
    events: [],
    skills: ['research-brief', 'run-discipline'],
    example: [
      'Answer: yes, both offer SSO, but only on the enterprise plan (pricing pages, read today).',
      'Not found: any public uptime numbers for the second one.'
    ]
  },
  {
    id: 'competitor-watch',
    category: 'planning',
    name: 'Competitor watch',
    line: 'Watches the public pages you pick and reports what changed.',
    firstChat:
      'Asks which pages to watch, like pricing, changelogs or docs, saves how each looks today, and from then on reports only changes a customer would notice, with before and after.',
    mascot: 'D1',
    watches: 'Public pages you pick, like pricing, changelogs and docs',
    does: 'Compares each page with the last saved copy and keeps only changes a customer would notice.',
    reports: 'Here, on Mondays',
    connectors: [],
    schedules: [
      {
        id: 'weekly-changes',
        when: 'Mondays at 9 AM',
        what: 'Changes on watched pages',
        rrule: '0 9 * * 1',
        prompt:
          'Check the pages my owner picked with the change-watch skill. Report new baselines, failed page loads and real changes with before and after. Otherwise, end quietly on scheduled runs and confirm no changes in one line when my owner asks.'
      }
    ],
    events: [],
    skills: ['change-watch', 'run-discipline'],
    example: [
      'Pricing: the team plan went from $20 to $25 a seat; the free plan now caps at 3 projects.',
      'Changelog: 2 new entries, both bug fixes.'
    ]
  },
  {
    id: 'publish-check',
    category: 'planning',
    name: 'Pre-publish check',
    line: 'Fact-checks a draft before it goes out: claims, numbers, commands and links.',
    firstChat:
      'Asks for the draft, a doc, a pull request or pasted text, then checks every claim, number, command and link and lists the problems here with a suggested fix. It never edits or publishes the draft.',
    mascot: 'F1',
    watches: 'The drafts you send, like posts, docs and release notes',
    does: 'Checks each claim, number, command and link, and suggests a fix for each problem.',
    reports: 'Here, when a draft is checked',
    connectors: ['github', 'google'],
    schedules: [],
    events: [],
    skills: ['fact-check', 'run-discipline'],
    example: [
      '"3x faster": the benchmark in #4180 shows 1.8x.',
      'The install command uses a flag that was removed in 2.0.'
    ]
  },
  {
    id: 'decision-journal',
    category: 'planning',
    name: 'Decision journal',
    line: 'Keeps a log of decisions and why, and asks later how each turned out.',
    firstChat:
      'Writes down each decision you tell it about: what you chose, the options, why, and what you expect. When a decision is due for review, it asks you how it turned out and adds your answer.',
    mascot: 'A1',
    watches: 'Decisions you tell it about',
    does: 'Logs each one with the options, the reasons and what you expect, then follows up.',
    reports: 'Here, on Fridays',
    connectors: [],
    schedules: [
      {
        id: 'weekly-review',
        when: 'Fridays at 11 AM',
        what: 'Decisions due for review',
        rrule: '0 11 * * 5',
        prompt:
          'With the decision-log skill, list the decisions that are due for review, with what my owner expected, and ask how each turned out. If none are due, end quietly.'
      }
    ],
    events: [],
    skills: ['decision-log', 'run-discipline'],
    example: [
      'Due: moving search to the new index (May 2). You expected half the query time.',
      'Due: dropping the free trial (May 9). You expected more paid sign-ups.'
    ]
  }
]
