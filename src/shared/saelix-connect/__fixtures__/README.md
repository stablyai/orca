# Saelix Connect discovery manifest fixtures

Vendored from the specification in `Studio-Saelix/miotsu`:

- Merge commit `e7d2a7e5a3b05652bb16f0d020aeb6ec660f8f9e` (PR #23, `docs/saelix-connect-spec`).
- Spec content commit `6a9de4c4cbf037793243f0a9a6a4cb7b1b3d5d58`.
- Authentication-conditional fix `79c5869db206e30a942597a88b1604f13042e78e`,
  empty-capability fix `285a9891e719faeb3a4d62216e267f4f6816ad20`, and
  wildcard-scope fix `55dc7b19b1d97dfa1cdaa55fcbd434b639093b90`
  (PR #25, pending merge), which add the Level 1, auth-without-revocation and
  wildcard-scope fixtures, make `capabilities` empty for a discovery-only
  instance, and add the `^[^\s*]+$` scope pattern.
- Source directory `docs/dev/saelix-connect/fixtures/`.

`valid/discovery-manifest.json`, `valid/discovery-manifest-level1.json` and the
ten `invalid/discovery-manifest-*.json` files are byte copies of the
specification fixtures. Do not edit them here: a change belongs upstream in
miotsu first, then re-vendor.

The fixtures describe an instance served from `https://miotsu.example.test`, so
tests pass that origin as the manifest origin.

Kairo-specific cases added by slice S0B (not present upstream):

- `valid/discovery-manifest-mcp.json` — the same Planning Profile instance with
  a full `interfaces.mcp` object on the API origin.
- `valid/discovery-manifest-mcp-minimal.json` — the required MCP members only:
  `available`, `url`, `transport`.
- `valid/discovery-manifest-mcp-catalog.json` — the minimal object plus
  `catalog`, with no `oauthResourceMetadataUrl`.
- `valid/discovery-manifest-without-mcp.json` — the same instance with
  `interfaces` present and `interfaces.mcp` omitted.
- `invalid/discovery-manifest-missing-interfaces.json` — the same instance with
  the whole `interfaces` block omitted; the schema and `02-discovery.md` make it
  required.

The earlier Kairo-authored wildcard fixture was replaced by the spec-owned
`invalid/discovery-manifest-wildcard-scope.json` at `55dc7b19`; the scope
pattern now rejects whitespace and `*`.

Expected failure codes and paths live in `discovery-manifest.test.ts` next to
the case that asserts them.
