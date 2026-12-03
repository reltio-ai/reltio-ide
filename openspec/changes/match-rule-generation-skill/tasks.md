## 1. Client

- [x] 1.1 `verifyMatches()` in `src/api/reltioClient.ts`: POST `/reltio/api/{tenant}/entities/_verifyMatches`, 30 s timeout, 401 → `ReltioApiError(401)`, other errors keep status and body.
- [x] 1.2 `ReltioApiError` gains an optional `responseBody`.

## 2. Verification bridge

- [x] 2.1 `src/workspace/matchVerification.ts`: request parsing and limits, workspace containment, identity from `resolveTenant`, sentinel-token guard.
- [x] 2.2 Result contract: `verified` / `not-verified` (4 reasons) / `failed` (4 kinds), exported as constants.
- [x] 2.3 Per-rule verdicts and pair outcome, including `no-shared-token`; strongest wins.
- [x] 2.4 401 → `tryRefresh` → one retry; unrefreshable → `signed-out`; stop at the first failure.
- [x] 2.5 Watcher: debounce, retry on partial write, serialized handling, output channel without tokens.
- [x] 2.6 Register in `extension.ts` with rescan + `locFromPath`, gated by `reltio.enableMatchVerification`.

## 3. Agent discovery

- [x] 3.1 `src/workspace/agentSkillDiscovery.ts`: frontmatter validation, `.claude/skills/<name>/` copies, three guides.
- [x] 3.2 Ownership in `.sync-state.json` (`ownedAgentFiles`): conflicts reported, retire, opt-out, per-path `.gitignore`.
- [x] 3.3 Wire into `syncReltioAgentAssets`; report conflicts, rejected skills and exceptions with a resync action; resync on setting change.
- [x] 3.4 `reltio.installAgentSkills` setting.
- [x] 3.5 `skills/workspace/` overrides overlaid file by file, override-only playbooks installed, renamed overrides reported (RP-201030).
- [x] 3.6 Converge managed folders on resolved content (write only what differs); watcher on `skills/workspace/**` re-syncs.

## 4. Skill content

- [x] 4.1 Rewrite `match-groups-from-concept/SKILL.md`.
- [x] 4.2 New `reference.md`, mined from the Velocity Packs and the schema.
- [x] 4.3 `skillsBundleVersion` 1 → 2; `skills/README.md` and the contributor pointer updated.

## 5. Tests and docs

- [x] 5.1 `scripts/test-match-rule-generation-skill.cjs`, registered in `run-unit-tests.cjs`; `scripts/lib/memory-fs.cjs` shared with the RP-200851 test; `ajv` as a dev dependency.
- [x] 5.2 Mutation-check the key assertions.
- [x] 5.3 `ARCHITECTURE.md`: modules, settings, network surface, workspace footprint.
- [ ] 5.4 Tier C manual QA (design.md Test plan).

## Bugfix Round 1

- [x] B1.1 Agent assets were not restored after the workspace folder was emptied and a tenant reconnected in the same window: the sync ran once per session. `createModeSyncTrigger` (in `reltioAgentSync.ts`) re-arms it whenever the workspace loses its mode. Found in Tier C testing on 2026-10-06; regression test `testModeSyncTrigger`, mutation-checked.

## Bugfix Round 3 (Windows tenant lookup, 2026-11-19)

- [x] B3.1 Match verification answered "not inside a connected tenant folder" on Windows although the tenant was connected: the bridge called `locFromPath(configFile.path)`, but the index is keyed on `.fsPath` (`/c:/...` never matches `c:/...`). Now `resolveTenantForConfigFile` passes `.fsPath`; regression test `testResolveTenantWindowsPath`, mutation-checked.
- [x] B3.2 PR review: the helper test could not catch `extension.ts` going back to `.path`. `ACT-013` in `scripts/test-extension-activation.cjs` drives the real `activate()` with a `C:\ws` workspace root and a `request.json`, and expects a verified result. Mutation-checked: reverting the `extension.ts` call to `locFromPath(configFile.path)` fails it.

## 6. Knowledge base alignment (2026-10-06)

- [x] 6.1 Compare the skill with Reltio's Match Rules Knowledge Base; fold in the missing classes, operators, patterns, cleansers and relevance details (design D11).
- [x] 6.2 `SKILL.md`: ask for entity type, exact/fuzzy, attributes and outcome when missing; relevance trigger; explicit mappings for every attribute; 2020 name dictionary.
- [x] 6.3 `useOvOnly` as a boolean: schema and model type accept `boolean | string`; examples write booleans (design D12).
- [x] 6.4 Note attribute-type default classes in the reference.
- [x] 6.5 Grounding test accepts packs or documented classes; no hosted URLs in guidance; boolean `useOvOnly` in examples; all mutation-checked.
- [x] 6.6 `skillsBundleVersion` 2 → 3.

## 7. Knowledge base examples (2026-10-09)

- [x] 7.1 Copy every error-free knowledge-base example into `examples.md` (46); exclude ten with errors and correct two labels (design D13).
- [x] 7.2 Replace customer references: hosted dictionary URLs, an RDM lookup name, a label prefix.
- [x] 7.3 Point `SKILL.md` and `reference.md` at `examples.md`.
- [x] 7.4 Test: every block validates; boolean `useOvOnly`; unique URIs; only `example.com` / `reltio.com` URLs; mutation-checked.
- [x] 7.5 `skillsBundleVersion` 3 → 4.

## 8. Field-test feedback (2026-10-12)

- [x] 8.1 Host-aware layout: `.claude/` everywhere plus `.cursor/` in Cursor or `.github/` in VS Code; another editor's copies and the folders they empty are removed (design D14).
- [x] 8.2 Ship `match-group.schema.json` with the skill, generated by `scripts/build-match-group-schema.cjs`; the skill no longer cites a repository-only path (design D15).
- [x] 8.3 Report: one row per pair with both records and all attributes; per-attribute scores only on request; bridge passes each rule's `explanation` through (design D16).
- [x] 8.4 Tests for host detection and layouts, folder pruning, the schema copy, the pass-through and the report format; mutation-checked.
- [x] 8.5 `skillsBundleVersion` 4 → 5.

## Bugfix Round 2 (Wiz SAST, PR #14, 2026-10-14)

- [x] B2.1 Skill-name validation used `^[a-z0-9]+(-[a-z0-9]+)*$`. Not exploitable (each repeat starts with `-`), but flagged as ReDoS. Now checks the 64-character limit first, then each hyphen-separated part with `^[a-z0-9]+$`; naming cases tested and mutation-checked.
