# Paired remote-client layout wire fixtures

Append-only wire fixtures for paired-server `layout.subscribe`, `layout.apply`, and `layout.reportView`
across the `layout.intents.v1` (`v0-layout-intents`) and `layout.remoteClient.v1` (`v1-remote-client`)
contracts.

- **Append-only.** Never edit or delete a recorded version directory (`v0-*`, `v1-*`, ...). Add a new
  versioned directory whenever additive wire fields or command shapes are introduced.
- **Bidirectional checks.** `remote-client-wire-fixtures.test.ts` verifies that:
  1. Current parsers read every recorded version (`layout.subscribe` frames + incremental `records` folds,
     `layout.apply` commands, and `layout.reportView` requests).
  2. Stripping additive fields (`PublishedPane.terminalHandle`, `layout.reportView` `viewId`) preserves
     older-reader compatibility without errors or layout divergence.
