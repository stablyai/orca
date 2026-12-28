const issue = {
  number: '42',
  title: 'CNB fixture issue',
  body: 'Investigate the workspace association.',
  state: 'open',
  author: 'fixture-maintainer',
  labels: 'desktop'
}
const pull = {
  number: '18',
  title: 'Persist the workspace association',
  body: 'Keep the selected issue attached after restart.',
  state: 'open',
  head: 'fix/association',
  base: 'main',
  sha: 'a'.repeat(40),
  author: 'fixture-maintainer',
  merge: 'mergeable',
  reviewers: 'fixture-reviewer · approved'
}
const failingPull = {
  ...pull,
  number: '82',
  title:
    'Release evidence: validate the workspace association across repositories, check every required pipeline and preserve the complete review history after restart'
}
export default function activate(orca) {
  let commentAttempt = 'first'
  let pendingId
  const comments = [{ title: 'fixture-maintainer', body: 'Ready for review.' }]
  orca.panels.handle('config', async () => {
    const protection = await orca.host.call('secrets.protection')
    const secure = protection.status === 'os-keyring'
    if ((await orca.storage.get('repo')) === null) {
      if (secure) {
        await orca.secrets.set('token', 'fixture-legacy-review-token')
      }
      await orca.storage.set('repo', 'fixture/workbench')
    }
    return {
      ok: true,
      value: {
        repo: await orca.storage.get('repo'),
        nativeVersion: 2,
        protected: secure,
        hasToken: secure && !!(await orca.secrets.get('token'))
      }
    }
  })
  orca.panels.handle('configure', async ({ repo }) => {
    await orca.storage.set('repo', repo)
    return { ok: true, value: repo }
  })
  const previewIdentity = async (q) => {
    const input = JSON.stringify([q.repo, q.kind, q.number, q.action, q.fields])
    const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(input))
    return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('')
  }
  orca.panels.handle('nativeTasks', async (q) => {
    let value
    if (q.mode === 'scopes') {
      value = { scopes: ['repo-issue:rw', 'repo-pr:rw', 'repo-notes:rw', 'repo-cnb-history:r'] }
    } else if (q.mode === 'preview') {
      value = {
        stamp: await previewIdentity(q),
        preview: `POST /fixture/workbench/-/${q.kind}/${q.number}/comments\n${q.fields.body}`
      }
    } else if (q.mode === 'releasePending') {
      if (!pendingId || q.pendingId !== pendingId || q.stamp !== (await previewIdentity(q))) {
        return { ok: false, message: 'Pending request differs' }
      }
      pendingId = undefined
      commentAttempt = 'released'
      value = {}
    } else if (q.mode === 'confirm') {
      if (q.stamp !== (await previewIdentity(q))) {
        return { ok: false, message: 'Preview differs from confirmed request' }
      }
      if (commentAttempt !== 'released') {
        pendingId ??= q.requestId
        return { ok: true, value: { pendingId } }
      }
      comments.push({ title: 'fixture-maintainer', body: q.fields.body })
      value = { message: 'CNB OK' }
    } else if (q.section === 'checks') {
      const failing = q.number === '82'
      value = {
        checkSummary: { state: failing ? 'failure' : 'success', sha: pull.sha },
        entries: [
          {
            title: 'quality',
            state: failing ? 'error' : 'success',
            duration: '2.3s',
            body: failing ? 'error [2.3s]' : 'Task association tests passed.',
            logUrl: 'https://cnb.cool/fixture/workbench/-/build/logs/fixture#001'
          }
        ]
      }
    } else if (q.section === 'builds' && q.number === '82') {
      return { ok: false, message: 'CNB HTTP 403 · repo-cnb-history:r' }
    } else if (q.section === 'list' || q.section === 'detail') {
      if (q.section === 'list' && (!q.page || !q.state)) {
        return { ok: false, message: 'List requires page and state' }
      }
      value = {
        rows:
          q.kind === 'issues'
            ? [issue]
            : q.section === 'list'
              ? [pull, failingPull]
              : [q.number === '82' ? failingPull : pull],
        more: false
      }
    } else {
      value = {
        entries:
          {
            comments: q.kind === 'issues' ? comments : [],
            files: [
              {
                title: 'src/association.ts · modify',
                body: '-return null\n+return workspace.issue'
              }
            ]
          }[q.section] ?? [],
        more: false
      }
    }
    return { ok: true, value }
  })
}
