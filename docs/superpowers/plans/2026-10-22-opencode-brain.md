# opencode as Yuri's brain — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Yuri runs her own pinned opencode v2 server as her brain for thinking, jobs and routines.
- The server shares the user's opencode setup and database.
- Yuri's plugin gives it memory, reach, delegation and grant checks.
- Connectors stay in Yuri's hub.
- The notch watches the user's own v2 service.

**Architecture:** There are two seams:
- **BrainClient** (`@opencode/client` 2.1.2): Yuri drives her private server through it.
- **The `yuri` opencode plugin** (`packages/opencode-plugin`): that server calls back into the
  daemon through it, over the existing loopback endpoint.

A second client, **WatchClient**, attaches to the user's own background service for the notch and
Recent. It never starts that service. Everything lands on one branch and switches over at once.

**Tech Stack:** TypeScript, Node 22 daemon bundled to CJS by esbuild, vitest, Electron,
`@opencode/client@2.1.2`, `@opencode/plugin@2.1.2` (types only), better-sqlite3 (unchanged).

**Spec:** `docs/superpowers/specs/2026-10-22-opencode-brain-design.md`. It reuses the facts and
mappings in `docs/superpowers/specs/2026-10-22-opencode-v2-migration-design.md` (§2, §4.3–4.5).
Read both before starting.

## Global Constraints

- **Branch:** `feat/opencode-brain`. Verify the branch in a separate step before any commit, and
  never commit on `main`.
- **No `git commit` or `git push` unless the user says so** (CLAUDE.md rule 2). Each task ends at a
  checkpoint: run its tests, then stop so the maintainer can commit.
- **Version:** `OPENCODE_VERSION = '2.1.2'`. The binary and `@opencode/client` are pinned to
  exactly this version, with no caret. `@opencode/plugin` (dev/types) gets the same exact pin.
- **Port:** the brain server defaults to 4196 and moves to a free port when that one is taken.
- **Never run against the user's real `~/.local/share/opencode/opencode.db` in tests or spikes.**
  Use copies in a temp dir. Unix sockets in tests live under `mkdtemp('/tmp/aw-')` (≤104 bytes).
- **Secrets:** the server password is a persistent random value in
  `~/.yuri/opencode-brain.password` (0600). It goes only into the child process env: never
  `process.env`, argv or logs. Connector tokens stay in the Keychain.
- **No new Gemini `generateContent` calls** (CLAUDE.md §6).
- **User-visible failures:** report them with `activityLog.record({kind:'error', status:'failed', …})`,
  de-duped.
- **Anti-goals:** no change to voice turns that call no tool. `think` still answers
  `{thinking:true}` immediately. No more on-screen approvals than today for the same work.
- **Rebuild workspace packages:** rebuild a package after editing it (CLAUDE.md rule 3). Verify
  `typecheck → test → build` for every affected package; for desktop-ui use its `typecheck` script.
- **New daemon⇄UI message types:** handle every one in both `server.ts` and `useDaemonSocket.ts`.
- **Spike findings are binding.** `docs/superpowers/specs/2026-10-22-opencode-brain-spikes.md` and
  the fixtures in `apps/daemon/src/brain/__fixtures__/v2/` are the source of truth for v2 shapes.
  Where they differ from the text below, each task's "Spike amendments" win.

## Review Focus

1. **The user's opencode service is not running, or restarts while Yuri watches it.**
   - The notch's OpenCode row says "OpenCode isn't running".
   - WatchClient rediscovers the service on its new port and password when it comes back.
   - The rest of the notch never breaks.
   - Tests: Task 13 `rediscovers after restart` and `reports not running`.
2. **Yuri's own server dies or restarts mid-job.**
   - The event stream has no replay, so a resubscribe reconciles pending permissions and forms.
   - A job whose session vanished fails with "opencode restarted…" instead of hanging until the
     10-minute cap.
   - Tests: Task 6 `reconciles after resubscribe` and Task 7 `fails a job whose session is gone`.
3. **The user upgrades their opencode and the shared DB schema moves past 2.1.2.**
   - Yuri shows `version_mismatch` once and does not retry in a loop.
   - Voice keeps working.
   - Test: Task 3 `reports a schema mismatch and does not retry-loop`.
4. **The model writes its own `yuri_session` or `yuri_grant` into a connector call to borrow a
   routine's grant.**
   - The plugin's stamp overwrites the value.
   - The endpoint ignores a session that is not live under a grant.
   - Tests: Task 9 `overwrites a forged yuri_session` and Task 10 `ignores a session without a
     live grant`.
5. **The daemon is unreachable from the plugin** (daemon restarting, endpoint down).
   - Plugin tools return error text.
   - The evaluate hook fails closed: it leaves `ask` and never sets `allow`.
   - The context hook skips the brief without failing the turn.
   - Test: Task 9 `fails closed when the daemon is down`.

---

### Task 0: Spikes S1–S8 (throwaway, gates the rest)

The results decide details in Tasks 2, 3, 5, 6, 8 and 9. **If S1 shows the shared DB is unsafe,
stop and report to the user (spec §4.2)**; do not continue.

**Files:**
- Create: `docs/superpowers/specs/2026-10-22-opencode-brain-spikes.md` (findings)
- Create: `apps/daemon/src/brain/__fixtures__/v2/*.json` (real event and response captures, with
  secrets removed)
- Spike scripts live in the session scratchpad, not the repo.

- [ ] **Step 1: Set up a sandbox.**
  - Copy `~/.local/share/opencode/opencode.db*` into a temp dir.
  - Start two `opencode serve` processes (2.1.2) on free ports, both with `OPENCODE_DB` set to the
    copy.
  - Give each server its own `XDG_DATA_HOME`, `XDG_STATE_HOME`, `XDG_CACHE_HOME` and password.
- [ ] **Step 2: S1, the shared DB.**
  - Create sessions on both servers at once: 20 prompts each with a free model, or
    `session.create` + `message.list` loops if no model is free.
  - Check for `SQLITE_BUSY` and lost rows.
  - Log in a credential on A (`integration.connect.key`, dummy key) and check whether B sees it.
  - Read v2's migration handling (binary strings or source) to learn what an older binary does
    with a newer `schema_version`.
  - Record the verdict: **safe / unsafe / safe-with-caveats**.
- [ ] **Step 3: S2, config only on Yuri's server.**
  - Start a server with
    `OPENCODE_CONFIG_CONTENT='{"plugins":[{"package":"<abs path to a hello plugin dir>","options":{"x":1}}],"mcp":{"servers":{"probe":{"type":"remote","url":"http://127.0.0.1:9/mcp"}}}}'`.
  - Check `GET /api/plugin` and `mcp.list`, and confirm the user's background service does not show
    them.
  - Record whether this config merges with `~/.config/opencode/opencode.json` or replaces it.
- [ ] **Step 4: S3 and S8, MCP permissions and the session stamp.**
  - Add an MCP entry pointing at a tiny local MCP server that echoes its arguments.
  - Run a prompt that calls its tool. Save the `permission.asked` event (action and resource
    names) to `__fixtures__/v2/permission-asked-mcp.json`.
  - In the hello plugin, register `ctx.tool.hook('execute.before', e => …)`.
  - Record which fields `e` has (session id, tool id, args), and whether rewriting the args reaches
    the MCP server.
- [ ] **Step 5: S4, think latency.**
  - Time `session.create` → `session.prompt` → first `session.text.delta`, then `session.wait`, for
    "say ok".
  - Do 5 runs with session reuse and 5 without.
  - Find the archive call (a `session.update` field or a route) and record it.
- [ ] **Step 6: S5 and S6, forms, web auth and the evaluate hook.**
  - **Forms:** trigger a question tool. Save `form.created` and an accepted `session.form.reply`
    body to `__fixtures__/v2/form-*.json`.
  - **Permissions:** save `permission.asked` for shell and edit to
    `permission-asked-shell.json` and `permission-asked-edit.json`.
  - **Lifecycle events:** save one each of `session.created`, `session.execution.succeeded`,
    `session.text.delta`, `session.tool.called`, `session.tool.success`, and a `message.list`
    response.
  - **Evaluate hook:** in the plugin, have `permission.hook('evaluate')` do an async `fetch` to a
    local stub with a 2 s delay. Check that the loop waits and honours `effect = 'allow'`.
  - **Web auth:** try `server.pair()`, then `/auth/connect/{code}` in a browser. Record the cookie
    name and the session deep link.
- [ ] **Step 7: S7, pinned download.** Find the official 2.1.2 darwin-arm64 and darwin-x64 artifact
  URLs and their SHA-256 checksums (release page or installer script), and record them.
- [ ] **Step 8: Write the spikes doc.** One section per spike: the verdict, exact names and shapes,
  and the fixture file names. Then kill every spike server and delete the temp DB copy.

---

### Task 1: Pinned binary

**Files:**
- Create: `apps/daemon/src/brain/opencode-binary.ts`
- Test: `apps/daemon/src/brain/opencode-binary.test.ts`

**Interfaces:**
- Produces:
  - `export const OPENCODE_VERSION = '2.1.2'`
  - `export const OPENCODE_ARTIFACTS: Record<'darwin-arm64'|'darwin-x64', {url: string; sha256: string; inner: string}>`
    - Values come from S7 in the spikes doc.
    - The artifacts are npm tarballs `https://registry.npmjs.org/@opencode/cli-<target>/-/cli-<target>-2.1.2.tgz`.
    - `sha256` is the **tgz** sha256 from that table.
    - `inner` is `'package/bin/opencode'`.
    - Extract with `tar -xzf <tgz> -C <tmp> package/bin/opencode`.
  - `export function brainBinaryPath(home: string, version?: string): string` returns
    `<home>/.yuri/opencode/<version>/opencode`.
  - `export function parseOpencodeVersion(out: string): string | null`
  - `export interface BinaryDeps { platformKey: () => keyof typeof OPENCODE_ARTIFACTS | null; download: (url: string, dest: string) => Promise<void>; sha256: (file: string) => Promise<string>; extract: (archive: string, inner: string, dest: string) => Promise<void>; exists: (p: string) => boolean; chmodx: (p: string) => void; run: (bin: string, args: string[]) => Promise<string> }`
  - `export async function ensureBrainBinary(home: string, deps: BinaryDeps, onState?: (s: 'downloading'|'ready') => void): Promise<string>`
    returns the absolute binary path. It throws `BinaryError` with
    `code: 'unsupported_platform'|'checksum'|'version'`.
  - `export function realBinaryDeps(): BinaryDeps`

- [ ] **Step 1: Write the failing tests**

```ts
test('parseOpencodeVersion strips the v', () => {
  expect(parseOpencodeVersion('opencode v2.1.2\n')).toBe('2.1.2')
  expect(parseOpencodeVersion('1.18.34')).toBe('1.18.34')
  expect(parseOpencodeVersion('garbage')).toBeNull()
})
test('brainBinaryPath is versioned under ~/.yuri/opencode', () => {
  expect(brainBinaryPath('/h')).toBe('/h/.yuri/opencode/2.1.2/opencode')
})
test('reuses an existing binary that reports the pinned version', async () => { /* exists→true, run→'opencode v2.1.2'; download never called; onState never 'downloading' */ })
test('downloads, verifies checksum, extracts and marks executable', async () => { /* exists→false then true; sha256 returns artifact sha; expect onState calls ['downloading','ready'] */ })
test('rejects a checksum mismatch and deletes the download', async () => { /* expect BinaryError code 'checksum' */ })
test('rejects a binary whose --version is not the pin', async () => { /* run→'opencode v2.2.0' → code 'version' */ })
```

- [ ] **Step 2: Run them and confirm they fail.** Run:
  `pnpm --filter @yuri/daemon exec vitest run src/brain/opencode-binary.test.ts`. Expected: FAIL
  (module not found).
- [ ] **Step 3: Implement `ensureBrainBinary` and the rest.**
  - Download to `<dir>/.download`, verify the checksum, extract, then rename atomically into place.
  - `realBinaryDeps`: stream `fetch` to a file, hash with `crypto.createHash('sha256')`, and extract
    with `tar` or `unzip` through `execFile`, depending on S7's artifact type.
- [ ] **Step 4: Run the tests.** Expected: PASS.
- [ ] **Step 5: Checkpoint.** Stop for the maintainer's commit.

---

### Task 2: Brain server config and env

**Files:**
- Create: `apps/daemon/src/brain/brain-config.ts`
- Test: `apps/daemon/src/brain/brain-config.test.ts`

**Interfaces:**
- Produces:
  - `export interface BrainConfigInput { pluginPath: string; endpoint: { url: string; token: string }; pluginToken: string; endpointBase: string }`
  - `export function buildBrainConfig(i: BrainConfigInput): Record<string, unknown>`
  - `export const YURI_MCP_ALLOW: Array<{action: string; resource: string; effect: 'allow'}>`
    (action and resource names from S3)
  - `export function userOpencodeDb(home: string): string` returns
    `<home>/.local/share/opencode/opencode.db`.
  - `export function brainServerEnv(i: { password: string; home: string; config: Record<string, unknown>; base: NodeJS.ProcessEnv }): NodeJS.ProcessEnv`

- [ ] **Step 1: Write the failing tests**

```ts
const c = buildBrainConfig({ pluginPath: '/p/yuri-plugin.js', endpoint: { url: 'http://127.0.0.1:4198/mcp', token: 't' }, pluginToken: 'pt', endpointBase: 'http://127.0.0.1:4198' })
test('config loads the yuri plugin with its endpoint options', () => {
  expect(c.plugins).toEqual([{ package: '/p/yuri-plugin.js', options: { endpoint: 'http://127.0.0.1:4198', token: 'pt' } }])
})
test('config adds the yuri MCP with the opencode consumer header', () => {
  expect((c.mcp as any).servers.yuri).toEqual({ type: 'remote', url: 'http://127.0.0.1:4198/mcp', headers: { Authorization: 'Bearer t', 'X-Yuri-Consumer': 'opencode' } })
})
test('config allows the yuri MCP tools without a prompt', () => { expect(c.permissions).toEqual(YURI_MCP_ALLOW) })
test('env isolates runtime dirs and shares the user DB', () => {
  const e = brainServerEnv({ password: 'pw', home: '/h', config: { a: 1 }, base: { PATH: '/bin', OPENCODE_SERVER_PASSWORD: 'leak' } })
  expect(e.OPENCODE_PASSWORD).toBe('pw')
  expect(e.OPENCODE_SERVER_PASSWORD).toBeUndefined()
  expect(e.XDG_DATA_HOME).toBe('/h/.yuri/opencode-home/data')
  expect(e.XDG_STATE_HOME).toBe('/h/.yuri/opencode-home/state')
  expect(e.XDG_CACHE_HOME).toBe('/h/.yuri/opencode-home/cache')
  expect(e.OPENCODE_DB).toBe('/h/.local/share/opencode/opencode.db')
  expect(e.OPENCODE_DISABLE_AUTOUPDATE).toBe('1')
  expect(e.AGENT_WATCH_SKIP).toBe('1')
  expect(JSON.parse(e.OPENCODE_CONFIG_CONTENT!)).toEqual({ a: 1 })
  expect(e.OPENCODE_CONFIG_DIR).toBeUndefined()
})
```

**Spike amendments (binding):**
- S2 confirmed that `OPENCODE_CONFIG_CONTENT` works. It is layered over the user's config: plugins
  concatenate and MCP servers merge.
- `YURI_MCP_ALLOW = [{ action: 'yuri_*', resource: '*', effect: 'allow' }]` (S3).
- The config also disables the user's Reach entry inside Yuri's server:
  `mcp.servers['yuri-notch'] = { disabled: true }`.
  Add a test: `expect((c.mcp as any).servers['yuri-notch']).toEqual({ disabled: true })`.

- [ ] **Step 2: Run them and confirm they fail.**
- [ ] **Step 3: Implement.** `pluginToken` is a separate random token. The endpoint accepts it only
  on `/plugin/*` routes (Task 10).
- [ ] **Step 4: Run the tests.** Expected: PASS.
- [ ] **Step 5: Checkpoint.**

---

### Task 3: Private server runtime

**Files:**
- Create: `apps/daemon/src/brain/opencode-runtime.ts`
- Test: `apps/daemon/src/brain/opencode-runtime.test.ts`
- Read for reuse: `apps/daemon/src/brain/opencode-server.ts` (instance marker, listener proof,
  `readState`) and `opencode-leaks.ts`

**Interfaces:**
- Consumes: Task 1 `OPENCODE_VERSION`; Task 2 `brainServerEnv`.
- Produces:
  - `export const BRAIN_PORT_DEFAULT = 4196`
  - `export interface BrainServerState { pid: number; port: number; url: string; version: string; instanceId: string; startedAt: number }`,
    stored in `~/.yuri/opencode-brain.json` (0600).
  - `export interface RuntimeDeps { home: string; spawn: (bin: string, args: string[], env: NodeJS.ProcessEnv) => { pid: number; onExit: (cb: (code: number | null, stderrTail: string) => void) => void }; isAlive: (pid: number) => boolean; envMarker: (pid: number) => string | null; listenerPid: (port: number) => number | null; freePort: () => Promise<number>; info: (url: string, password: string) => Promise<{ version: string } | null>; kill: (pid: number) => Promise<void>; readPassword: () => string; now: () => number }`
  - `export class BrainVersionMismatch extends Error { readonly found: string | null; readonly schema: boolean }`
  - `export async function ensureBrainServer(deps: RuntimeDeps, binary: string, env: NodeJS.ProcessEnv, wantPort?: number): Promise<{ url: string; password: string; reused: boolean }>`
  - `export async function stopBrainServer(deps: RuntimeDeps): Promise<void>`
  - `export async function stopLegacyV1Server(deps: RuntimeDeps): Promise<boolean>`. It stops the v1
    server recorded in `~/.yuri/opencode-server.json` only when proven ours. It then deletes that
    file and `opencode-server.password`.
  - `export function realRuntimeDeps(home: string): RuntimeDeps`

- [ ] **Step 1: Write the failing tests**
  - `reuses a live, ours, matching server`: state present, `isAlive` true, marker matches, `info`
    returns `{version:'2.1.2'}`. Expect `reused: true` and spawn not called.
  - `restarts a server answering the wrong version`: `info` returns `{version:'2.1.1'}`. Expect it
    to kill, spawn again, and return `reused: false`.
  - `moves to a free port when 4196 is held by a stranger`: `listenerPid(4196)` returns a pid whose
    marker is not ours. Expect a spawn on the `freePort()` value and a logged note.
  - `waits for /api/info then records state 0600`
  - `reports a schema mismatch and does not retry-loop` (Review Focus 3).
    - S1 found that 2.1.2 starts silently on a newer schema, so the check is Yuri's own.
    - Add `RuntimeDeps.newestMigration: () => string | null`. It reads
      `SELECT max(id) FROM migration` from the user DB, read-only via better-sqlite3
      `{readonly: true, fileMustExist: true}`, and returns null when the DB is missing.
    - Add `export const KNOWN_NEWEST_MIGRATION = '20261010180456_project_time_archived'`.
    - Test: `newestMigration` returns `'20270101000000_x'` → rejects with
      `BrainVersionMismatch {schema: true, found: '20270101000000_x'}` **before spawning**. A
      second `ensureBrainServer` within 10 minutes rejects again without re-reading or spawning.
  - `treats 503 "plugins did not finish activating" as not ready yet`: `info` throws a 503 twice,
    then returns `{version:'2.1.2'}` → resolves (S2).
  - `never treats a 200 HTML response as healthy`: `info` returns null, so it times out with a
    clear error.
  - `stopLegacyV1Server only stops a proven-ours v1 server`
- [ ] **Step 2: Run them and confirm they fail.**
- [ ] **Step 3: Implement.**
  - `info` calls `GET <url>/api/info` with Basic `opencode:<password>`, and must parse JSON with a
    string `version`.
  - Spawn args: `['serve', '--hostname', '127.0.0.1', '--port', String(port)]`. Spawn with
    `cwd` = the home dir. Never use `--service`.
  - Poll every 250 ms, with a 45 s timeout.
  - `BrainServerState` gains `rootSessionId?: string`, which Task 6 writes.
- [ ] **Step 4: Run the tests.** Expected: PASS.
- [ ] **Step 5: Checkpoint.**

---

### Task 4: v2 client dependency and constructor

**Files:**
- Modify: `apps/daemon/package.json`. Remove `"@opencode-ai/sdk": "1.18.29"` and add
  `"@opencode/client": "2.1.2"`, plus `"@opencode/plugin": "2.1.2"` in devDependencies.
- Create: `apps/daemon/src/brain/opencode-client.ts`
- Test: `apps/daemon/src/brain/opencode-client.test.ts`

**Interfaces:**
- Produces:
  - `export type { OpenCodeClient } from '@opencode/client'`
  - `export function makeBrainClient(url: string, password: string, fetchImpl?: typeof fetch): OpenCodeClient`,
    built with `OpenCode.make({ baseUrl: url, headers: { authorization: basicAuth(password) } })`
  - `export function basicAuth(password: string): string` returns `'Basic ' + base64('opencode:' + password)`.

- [ ] **Step 1: Write the failing test.** `sends Basic opencode:<pw> on every call`: a fake `fetch`
  records headers. `client.server.info()` should hit `/api/info` with
  `authorization: Basic b3BlbmNvZGU6cHc=` for password `pw`.
- [ ] **Step 2: Run it and confirm it fails.**
- [ ] **Step 3: Implement, then run `pnpm install`.** It must succeed without
  `ERR_PNPM_IGNORED_BUILDS`; add an `allowBuilds` entry only if pnpm asks for one.
- [ ] **Step 4: Run the test.** Expected: PASS.
- [ ] **Step 5: Verify the bundle.** Run `pnpm --filter @yuri/daemon build`. It should succeed, and
  `grep -c "require(\"@opencode/client" apps/daemon/dist/index.cjs` should print `0`: the package is
  inlined, not required at runtime. If esbuild rejects the ESM, stop and report rather than marking
  it external.
- [ ] **Step 6: Checkpoint.**

---

### Task 5: Permission profiles and v2 event mapping

**Files:**
- Create: `apps/daemon/src/brain/permission-profiles.ts` and its `.test.ts`
- Modify: `apps/daemon/src/brain/permissions.ts` (rewrite `toPermissionRequest` and
  `toPermissionReplied` for v2)
- Modify: `apps/daemon/src/brain/session-activity.ts` (`eventSessionId` reads `data.sessionID`)
- Create: `apps/daemon/src/brain/forms.ts` and its `.test.ts`
- Test fixtures: from Task 0

**Interfaces:**
- Consumes: Task 2 `YURI_MCP_ALLOW`.
- Produces:
  - `export type ProfileName = 'readonly' | 'default' | 'routine-allow'`
  - `export interface PermissionRule { action: string; resource: string; effect: 'allow' | 'ask' | 'deny' }`
  - `export function profileRules(p: ProfileName): PermissionRule[]`
  - `toPermissionRequest(evt: unknown, now?: number): PermissionRequest | null`. The
    `PermissionRequest` shape is unchanged, so cards, toasts and voice readback stay the same.
  - `toPermissionReplied(evt: unknown): { id: string; reply: string } | null`
  - `export interface YuriForm { id: string; sessionId: string; directory: string; title: string; fields: Array<{ name: string; label: string; kind: 'text' | 'choice' | 'multi'; options?: string[] }> }`
  - `export function toYuriForm(evt: unknown): YuriForm | null`
  - `export function formReplyBody(form: YuriForm, answers: Record<string, string | string[]>): unknown`
    (shape from S5)
  - `export function isYuriFormId(id: string): boolean`, true for ids starting `yuri-form-`

- [ ] **Step 1: Write the failing tests**

```ts
test('readonly profile', () => {
  expect(profileRules('readonly')).toEqual([
    { action: '*', resource: '*', effect: 'ask' },
    { action: 'read', resource: '*', effect: 'allow' },
    { action: 'websearch', resource: '*', effect: 'allow' },
    { action: 'webfetch', resource: '*', effect: 'allow' },
    { action: 'edit', resource: '*', effect: 'deny' },
    { action: 'shell', resource: '*', effect: 'ask' },
    { action: 'external_directory', resource: '*', effect: 'ask' },
    { action: 'read', resource: '*.env*', effect: 'ask' },
    ...YURI_MCP_ALLOW,
  ])
})
test('default profile', () => {
  expect(profileRules('default')).toEqual([
    { action: 'external_directory', resource: '*', effect: 'ask' },
    { action: 'read', resource: '*.env*', effect: 'ask' },
    ...YURI_MCP_ALLOW,
  ])
})
test('routine-allow is readonly with edit asking instead of denied', () => {
  const r = profileRules('routine-allow')
  expect(r.find((x) => x.action === 'edit')).toEqual({ action: 'edit', resource: '*', effect: 'ask' })
  expect(r.filter((x) => x.effect === 'deny')).toEqual([])
})
test('maps a v2 shell permission.asked (fixture) to kind bash', () => { /* kind 'bash', patterns = data.resources, always = data.save ?? [], directory = location.directory */ })
test('maps edit→edit, subagent→task, unknown actions pass through', () => {})
test('maps permission.replied to {id: requestID, reply}', () => {})
test('toYuriForm parses the form.created fixture; formReplyBody matches the accepted reply fixture', () => {})
test('isYuriFormId', () => { expect(isYuriFormId('yuri-form-abc')).toBe(true); expect(isYuriFormId('aw-1')).toBe(false) })
```

- [ ] **Step 2: Run them and confirm they fail.**
- [ ] **Step 3: Implement.** `YURI_MCP_ALLOW` goes last in every profile, so a broad `ask` never
  re-asks for hub tools (rules are last-match-wins).
- [ ] **Step 4: Run the tests.** Expected: PASS.
- [ ] **Step 5: Checkpoint.**

---

### Task 6: Brain core on v2

**Files:**
- Modify: `apps/daemon/src/brain/opencode-brain.ts` (rewrite of the client, session, event and
  permission internals)
- Modify: `apps/daemon/src/brain/opencode-brain.test.ts` (move mocks from v1 shapes to the
  fixtures)
- Delete: `apps/daemon/src/brain/own-sessions.ts` and its uses
- Modify: `apps/daemon/src/brain/thinker-status.ts`

**Interfaces:**
- Consumes: Tasks 1–5.
- Produces (on `OpencodeBrain`):
  - **Kept** public names and signatures: `configure`, `listModels` (now from `model.list()`),
    `status`, `warm`, `shutdown`, `reset`, `setOnStatusChange`,
    `consult(task, context?, options?)`, `runJob(...)` (same signature as today), `digestSession`,
    `listPermissions`, `replyPermission(id, reply)`, `isOwnSession(id)`, `webAccess`.
  - **Removed:**
    - `ensureYuriMcp` and the CLI fallback with `locateCli`.
    - `setServerPort`, replaced by reading the config `opencode.port` inside `ensureServer`.
    - `promptForeignSession`, `replyForeignPermission`, `replyForeignQuestion`,
      `onForeignPermission` and `onForeignEvent`, which move to WatchClient (Task 13).
  - **New:**
    - `setBrainEndpoint(ep: { mcpUrl: string; token: string; pluginToken: string; base: string } | null): void`
    - `createSession(o: { directory: string; kind: 'think'|'job'|'routine'|'bootstrap'; profile: ProfileName; title: string; agent?: string; model?: BrainModel; workers?: Array<'claude'|'antigravity'>; jobId?: string; routineRunId?: string }): Promise<string>`.
      It sets `metadata.yuri = {owner:'yuri', kind, workers, jobId, routineRunId}` and titles the
      session `Yuri · <title>`.
    - `sessionWorkers(sessionId: string): Promise<Array<'claude'|'antigravity'>>`
    - `onForm: ((f: YuriForm) => void) | null`, `onFormResolved: ((id: string) => void) | null`
    - `listForms(): YuriForm[]`
    - `replyForm(id: string, answers: Record<string, string|string[]>): Promise<boolean>`
    - `openInTerminalCommand(sessionId: string, directory: string): { command: string; env: Record<string, string> }`.
      It uses the pinned binary with `--server <url> -s <id>`; the password goes in `env`, never
      in `command`.
  - **`ThinkerStatus`:** gains `{state:'downloading'}` and
    `{state:'version_mismatch'; found: string|null; schema: boolean}`. `not-installed` is removed.
  - **`BrainDeps`:** becomes
    `{ ensureServer: () => Promise<{ url: string; password: string }>; makeClient: typeof makeBrainClient; home: string | null }`.

- [ ] **Step 1: Write the failing tests** in the existing test file, using the fixtures:
  - `createSession tags metadata and prefixes the title`
  - `isOwnSession: in-memory, then metadata.yuri.owner, then a parent that is hers`
  - `consult prompts, waits and returns the last assistant text`
  - `consult aborts a stalled attempt and falls back to the next model` (the existing idle-cap and
    fallback behaviour, now on `session.interrupt`)
  - `consult archives the think session when done` (the archive call from S4)
  - `routes permission.asked for own sessions to onPermission; ignores others`
  - `routes form.created for own sessions to onForm`
  - `reconciles after resubscribe` (Review Focus 2): the stream ends and the brain resubscribes.
    `permission.request.list` returns one own request not seen before, so `onPermission` fires
    once.
  - `replyPermission sends session.permission.reply with decision`
  - `reports a failed yuri plugin or a disconnected yuri MCP after start` (spec §5): if
    `plugin.list()` shows `yuri` as `failed`, or `mcp.list()` doesn't show `yuri` connected, record
    one activity error (`Yuri's opencode plugin didn't load: <error>` /
    `opencode can't reach Yuri's connectors`). Think and jobs keep working without it.
  **Spike amendments (binding; add these tests):**
  - **Root session.**
    - `createSession` makes every Yuri session a **child** of one never-prompted root session,
      created with `title: 'Yuri'` and `metadata.yuri = {owner:'yuri', kind:'root'}`.
    - The root id is cached in `BrainServerState.rootSessionId`. It is recreated when
      `session.get` on it 404s.
    - Why: the user's `serve --service` resumes top-level suspended sessions, and child sessions
      are immune (S1).
    - Test: `createSession passes parentID = root and recreates a missing root`.
  - **No v1 idle cap.**
    - The idle cap starts counting only after the attempt's first `session.step.started`. Before
      that, only the hard deadline applies.
    - Think completion comes from the `session.execution.succeeded|failed|interrupted` events for
      that session. Never call `session.wait` through Node's default `fetch`, because of the 300 s
      headers timeout (S4).
    - Test: `consult does not stall-abort during 40 s of pre-first-chunk silence`.
  - **Archive.** Done with `PATCH /api/session/{id} {archived:true}` through the client's update
    call (S4).
  - **Forms.** The session id is at `data.form.sessionID` (S5).
  - **Reject ends the run.**
    - A plain `reject` ends a run with `session.execution.interrupted` (S3).
    - A think whose last own-permission reply was `reject` returns the canned text
      `You declined, so I stopped.`
    - Test: `consult returns the declined text after a reject`.
  - **Location.** Always pass `location: {directory}` on calls that take it (S2).
- [ ] **Step 2: Run them and confirm they fail.**
- [ ] **Step 3: Implement against the mapping table in the migration draft §4.3.**
  - Keep `superviseEvents`, with a 2 s → 30 s backoff.
  - `ensureServer` is `ensureBrainBinary`, then `stopLegacyV1Server` once per process, then
    `ensureBrainServer(..., brainServerEnv({config: buildBrainConfig(...)}))`.
  - `ensureServer` waits up to 10 s for `setBrainEndpoint`. If the endpoint never arrives, it
    starts without the plugin and MCP, and logs an activity error.
  - `shutdown()` calls `stopBrainServer`.
- [ ] **Step 4: Run the tests.** Expected: PASS. (`tsc --noEmit` may still fail in callers; Tasks 7,
  11 and 13 fix those.)
- [ ] **Step 5: Checkpoint.**

---

### Task 7: Jobs and progress on v2

**Files:**
- Modify: `apps/daemon/src/agents/job-manager.ts` (`dispatchViaSdk` calls `brain.runJob` with
  `createSession({kind:'job', profile: opts.profile ?? 'default', ...})`)
- Modify: `apps/daemon/src/agents/job-progress.ts` (rewrite `formatOpencodeMessages`, `jobSettled`,
  `sessionDigest` and `opencodeWebPath` against the v2 message types)
- Modify: `apps/daemon/src/brain/opencode-brain.ts` (`runJob` internals)
- Tests: `job-progress.test.ts`, `job-manager.test.ts`, `opencode-brain.test.ts`

**Interfaces:**
- Consumes: Task 6 `createSession`, `runJob`.
- Produces:
  - `formatOpencodeMessages(messages: unknown[]): string`. The output format stays as today:
    summary, tool lines and compaction detection. Grant redaction is kept for old logs.
  - `jobSettled(s: { executionEnded: 'succeeded'|'failed'|'interrupted'|null; active: boolean; elapsedMs: number }): boolean`
  - `DispatchOpts` gains `profile?: ProfileName` and `workers?: Array<'claude'|'antigravity'>`;
    `opencodeAgent` stays.

- [ ] **Step 1: Write the failing tests.**
  - `formatOpencodeMessages`: on the v2 `message.list` fixture, it renders the same lines as the v1
    golden.
  - `jobSettled true on execution.succeeded`
  - `runJob streams progress from session.text.delta and finishes on execution.succeeded`
  - `fails a job whose session is gone` (Review Focus 2): after a resubscribe, `session.get`
    returns 404. The job fails with
    `opencode was restarted while this job was running; its session is gone.` within one reconcile,
    not at the cap.
  - `a job declined by the user ends as cancelled, not failed`: after a `reject` reply, the run
    ends with `session.execution.interrupted`. The job status is `cancelled` and its text is
    `You declined, so I stopped.` (S3).
  - Use `message-list.json` and `events-shell-run.json` from the fixtures for shapes. Messages come
    newest first.
- [ ] **Step 2: Run them and confirm they fail.**
- [ ] **Step 3: Implement.**
  - Progress comes from events, with a `message.list` backstop poll every 5 s. Today it polls every
    2 s with no events.
  - Jobs use `session.prompt` and then events. Never use a blocking `prompt` + `wait` for a job;
    keep a comment explaining the undici 300 s limit.
- [ ] **Step 4: Run the tests.** Expected: PASS.
- [ ] **Step 5: Checkpoint.**

---

### Task 8: Questions from Yuri's own sessions

**Files:**
- Modify: `apps/daemon/src/server.ts` (wire `opencodeBrain.onForm` and `onFormResolved`, the
  snapshot, and reply routing in the `agent_question_reply` handler)
- Modify: `apps/desktop-ui/src/renderer/hooks/useDaemonSocket.ts` and
  `apps/desktop-ui/src/renderer/stores/agent-watch.ts` (reuse the agent-question UI; show `who`)
- Test: `apps/daemon/src/brain/forms.test.ts` (payload conversion), plus the renderer store test if
  one exists

**Interfaces:**
- Consumes: Task 5 `YuriForm`, `formReplyBody`, `isYuriFormId`; Task 6 `onForm`, `listForms`,
  `replyForm`.
- Produces:
  - `export function formToQuestionMessage(f: YuriForm): { type: 'agent_question'; id: string; who: 'Yuri'; title: string; fields: YuriForm['fields'] }`
    in `brain/forms.ts`, with id `yuri-form-<formID>`.
  - Reply routing: an `agent_question_reply {id, answers}` whose id passes `isYuriFormId` goes to
    `opencodeBrain.replyForm`. Any other id goes to agent-watch as today.

- [ ] **Step 1: Write the failing test.** `formToQuestionMessage`: its title and fields match the
  fixture, and the id has the prefix.
- [ ] **Step 2: Run it and confirm it fails.**
- [ ] **Step 3: Implement.**
  - On `onForm`, broadcast the message and speak through the speech gate:
    `[System] Your work on "<session title>" needs an answer from the user: "<form title>". Details are on screen.`
  - The speech is queued until `turnComplete`, following CLAUDE.md's rules for an agent's question.
  - Include open forms in the join snapshot.
  - On `onFormResolved`, broadcast `agent_question_resolved`.
- [ ] **Step 4: Run the daemon tests and the `apps/desktop-ui` typecheck.** Expected: PASS.
- [ ] **Step 5: Checkpoint.**

---

### Task 9: The `yuri` opencode plugin

**Files:**
- Create: `packages/opencode-plugin/{package.json,tsconfig.json,src/index.ts,src/client.ts,src/tools.ts,src/hooks.ts}`
  (package name `@yuri/opencode-plugin`)
- Test: `packages/opencode-plugin/src/*.test.ts`
- Build output: `packages/opencode-plugin/dist/yuri-plugin.js`, a single ESM file built by esbuild
  with `--format=esm --platform=node`.

**Interfaces:**
- Consumes: plugin options `{ endpoint: string; token: string }` from Task 2; the endpoint routes
  from Task 10.
- Produces:
  - `export default { id: 'yuri', setup(ctx) }`
  - In `src/client.ts`:
    - `export type PluginMethod = 'brief'|'recall'|'remember'|'person'|'notes.search'|'note.read'|'note.update'|'notify'|'ask'|'delegate'|'grant.check'`
    - `export function daemonClient(o: { endpoint: string; token: string; fetch?: typeof fetch }): { call<T>(method: PluginMethod, body: object, signal?: AbortSignal): Promise<{ ok: true; value: T } | { ok: false; error: string }> }`.
      Each call is `POST <endpoint>/plugin/<method>` with `Authorization: Bearer <token>` and a
      5 s timeout.
  - Tools, registered through `ctx.tool.transform` in namespace `yuri`:
    - `recall {query}`
    - `remember {content, type: 'fact'|'preference'|'task'}`
    - `person {name}`
    - `notes_search {query}`
    - `note_read {path}`
    - `note_update {path, bullets: string[]}`
    - `notify {message}`
    - `ask_user {question}`
    - `delegate {worker: 'claude'|'antigravity', task, directory?}`
  - Hooks:
    - `session.hook('context')` pushes `{type:'text', text: brief}` when `brief` succeeds.
    - `permission.hook('evaluate')` calls `grant.check {sessionID, action, resources}` and sets
      `effect = 'allow'` only when the answer is `{allow: true}`.
    - `tool.hook('execute.before')` sets `e.input.yuri_session = e.sessionID` when `e.tool`
      starts with `yuri_`. This is a fallback stamp; the endpoint prefers `_meta`.
      - The event fields are `tool, sessionID, agent, messageID, id, input` (S8,
        `plugin-hook-inputs.json`).
      - MCP calls reach the model through the codemode `execute` tool. The hook fires for
        `execute` and then for `yuri_<tool>`, and only the latter is stamped.

- [ ] **Step 1: Write the failing tests.** Use a fake `ctx` that records registrations, and a fake
  `fetch`.
  - `registers the nine yuri tools with JSON Schema inputs`
  - `recall returns the daemon's text as content`
  - `delegate passes sessionID so the daemon can check workers`
  - `context hook adds the brief once per request`
  - `evaluate sets allow only when grant.check says allow`
  - `overwrites a forged yuri_session` (Review Focus 4): args arrive with
    `yuri_session: 'ses_other'`, and the hook sets the real session id.
  - `leaves non-yuri MCP tools untouched`
  - `fails closed when the daemon is down` (Review Focus 5): `fetch` rejects. Tools return
    `{content: 'Yuri is not reachable right now.'}`, evaluate leaves the effect unchanged, and the
    context hook adds nothing and does not throw.
- [ ] **Step 2: Run them and confirm they fail.** Run:
  `pnpm --filter @yuri/opencode-plugin exec vitest run`. Expected: FAIL.
- [ ] **Step 3: Implement.** Import only types from `@opencode/plugin`; the runtime bundle has no
  dependency on it.
- [ ] **Step 4: Run the tests and `pnpm --filter @yuri/opencode-plugin build`.** Expected: PASS,
  and `dist/yuri-plugin.js` exists.
- [ ] **Step 5: Checkpoint.**

---

### Task 10: Endpoint plugin routes and grant-by-session

**Files:**
- Create: `apps/daemon/src/connectors/plugin-routes.ts` and its `.test.ts`
- Modify: `apps/daemon/src/connectors/endpoint.ts`
  - Add the `/plugin/` route, authenticated with `pluginToken`.
  - Replace `takeGrant` with `takeSession`.
- Modify: `apps/daemon/src/server.ts`. In `startConnectors()`, build the `PluginRouteDeps`, then
  call `opencodeBrain.setBrainEndpoint` after the endpoint starts.

**Interfaces:**
- Consumes: Task 9 `PluginMethod`; Task 6 `sessionWorkers`.
- Produces:
  - `export interface PluginRouteDeps { brief(sessionID: string): Promise<string>; recall(q: string): Promise<string>; remember(i: {content: string; type: string}): Promise<string>; person(name: string): Promise<string>; notesSearch(q: string): Promise<string>; noteRead(p: string): Promise<string>; noteUpdate(p: string, bullets: string[]): Promise<string>; notify(sessionID: string, m: string): Promise<string>; ask(sessionID: string, q: string): Promise<string>; delegate(sessionID: string, worker: 'claude'|'antigravity', task: string, directory?: string): Promise<string>; grantCheck(sessionID: string, action: string, resources: string[]): { allow: boolean } }`
  - `export async function handlePluginCall(method: string, body: unknown, deps: PluginRouteDeps): Promise<{ status: number; json: unknown }>`
  - `EndpointOptions` gains `pluginToken: string` and `plugin: PluginRouteDeps`.
  - `takeSession(args: Record<string, unknown>, meta?: Record<string, unknown>): { args: Record<string, unknown>; sessionId?: string }`
    - The session id comes from `meta["ai.opencode/sessionID"]` first. That is the MCP
      `tools/call` `params._meta`, which opencode sets and the model cannot touch (S8,
      `mcp-tools-call-received.json`).
    - It falls back to the plugin-stamped `yuri_session` argument.
    - It always strips `yuri_session` and any stray `yuri_grant`. The endpoint resolves the session to
    `routineGrants.forSession(sessionId)?.token` and passes that token to `hub.callTool` as
    today's `grant`.

- [ ] **Step 1: Write the failing tests**
  - `rejects /plugin calls without the plugin token (401) and MCP calls with it`
  - `dispatches each method to its dep and returns {value}`
  - `remember refuses schedule requests` (through `saveMemoryFor`'s refusal)
  - `grantCheck allows and records an auto-approval for a live grant`: the record carries
    `refId` = the run id, and the action is appended to the grant's actions.
  - `ignores a session without a live grant` (Review Focus 4)
  - `strips yuri_session and yuri_grant from tool args before the hub sees them`
  - `prefers _meta session over a yuri_session argument`: `_meta` says `ses_real` and the argument
    says `ses_forged` → the grant is resolved for `ses_real`.
  - `delegate refuses a worker not in the session's metadata.yuri.workers`. The refusal text is
    `The user didn't ask for Claude Code on this task.` (or `agy`).
- [ ] **Step 2: Run them and confirm they fail.**
- [ ] **Step 3: Implement.**
  - The memory deps wrap `persistentMemory`, `gatherContext`, `PersonStore`, `VaultService` and
    `ProjectMemory`. The voice-side `ProjectHooks` already wraps the last two; reuse it.
  - `brief` is `gatherContext` + `projectHooks.briefFor(<session directory>)` + one line:
    `You work for Yuri on behalf of <user name>. Report results plainly so she can say them.`
  - `notify` and `ask` reuse `reach-tools.ts` with `ReachLimiter`, as consumer `opencode`.
- [ ] **Step 4: Run the tests.** Expected: PASS.
- [ ] **Step 5: Checkpoint.**

---

### Task 11: Routines, think and bootstrap on profiles

**Files:**
- Modify: `apps/daemon/src/routines/output.ts`. Remove the `grant` input and the `yuri_grant`
  instructions from `buildRunPrompt`.
- Modify: `apps/daemon/src/routines/runner.ts` and `apps/daemon/src/server.ts`:
  - `startRoutineJob` passes `profile: allowChanges ? 'routine-allow' : 'readonly'` and
    `routineRunId`.
  - `onSession` binds the grant.
  - Remove the grant branch of `handlePermissionAsked`; the plugin's evaluate hook now does that.
- Modify: `apps/daemon/src/agents/tool-agent.ts`:
  - `think` → `consult` uses `profile:'readonly'`.
  - `dispatch_subagent` and `think` gain an optional `workers` array parameter, described as "Only
    when the user named Claude Code or agy for this task".
- Modify: `server.ts`. Project bootstrap uses `profile:'readonly'`.
- Tests: `output.test.ts`, `runner.test.ts`, `grants.test.ts`, and the tool-agent tests

**Interfaces:**
- Consumes: Task 5 profiles; Task 7 `DispatchOpts.profile` and `workers`; Task 10 grant check.
- Produces: `RunPromptInput` without `grant`.

- [ ] **Step 1: Update and add tests**
  - `buildRunPrompt never mentions yuri_grant`
  - `a read-only routine starts a session with the readonly profile`
  - `an allow-mode routine uses routine-allow and binds the grant to the session at create`
  - `the grant is revoked on every terminal state` (existing; keep it passing)
  - `the details still get "## Changes Yuri approved automatically"` (existing; keep it passing)
  - `dispatch_subagent passes workers through to metadata`
- [ ] **Step 2: Run them and confirm the new ones fail.**
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run the daemon tests and `tsc --noEmit`.** Expected: PASS.
- [ ] **Step 5: Checkpoint.**

---

### Task 12: Workers through the plugin

**Files:**
- Modify: `apps/daemon/src/server.ts` (implementation of `PluginRouteDeps.delegate`)
- Modify: `apps/daemon/src/agents/job-manager.ts` (add `dispatchAndWait`)
- Test: `job-manager.test.ts`

**Interfaces:**
- Consumes: Task 10 `delegate` dep; Task 6 `sessionWorkers`.
- Produces:
  `JobManager.dispatchAndWait(agent: 'claude'|'antigravity', task: string, opts: DispatchOpts & { parentSessionId: string }): Promise<{ ok: boolean; text: string; jobId: string }>`.
  - It is the same dispatch voice uses: snapshot, logs, progress, announcement.
  - The job log notes `delegated from opencode session <id>`.

- [ ] **Step 1: Write the failing tests.**
  - `dispatchAndWait resolves with the final text`
  - `a delegated Claude Code job keeps its --mcp-config` (connector access, as the user decided)
- [ ] **Step 2: Run them and confirm they fail.**
- [ ] **Step 3: Implement.** The `delegate` dep checks `opencodeBrain.sessionWorkers(sessionID)` and
  refuses as specified in Task 10.
- [ ] **Step 4: Run the tests.** Expected: PASS.
- [ ] **Step 5: Checkpoint.**

---

### Task 13: WatchClient, the notch on the user's v2 service

**Files:**
- Create: `apps/daemon/src/notch/opencode-watch.ts` and its `.test.ts`
- Modify: `apps/daemon/src/notch/agent-watch.ts`:
  - Replace `ForeignBrain` with `OpencodeWatch`.
  - Delete `openReadonlyDb` and the OpenCode SQL.
  - Filter out Yuri's sessions.
- Modify: `apps/daemon/src/notch/agent-plugins.ts` and `notch/actions.ts`. An OpenCode `send` uses
  `OpencodeWatch.prompt`.
- Modify: `packages/agent-watch/src/node/adapters/opencode.ts`:
  - Install becomes "Remove old plugin".
  - Status reads `built-in`, `not_running` or `unsupported`.
  - Delete `adapters/opencode-plugin.ts`, keeping only the `OPENCODE_PLUGIN_MARKER` constant in the
    adapter.
- Modify: `packages/agent-watch/src/node/{recent,transcripts}.ts`. OpenCode rows and transcripts come
  from an injected `OpencodeHistory` instead of SQL.
- Tests: the adapter, recent and transcripts tests

**Interfaces:**
- Consumes: `Service.discover` from `@opencode/client/service`; Task 4 `OpenCodeClient`; Task 5
  mappers.
- Produces:
  - `export interface OpencodeHistory { listSessions(o: { search?: string; limit: number }): Promise<Array<{ id: string; title: string; directory: string; updated: number; model?: string }>>; messages(sessionId: string, limit: number): Promise<TranscriptEntry[]> }`
  - `export class OpencodeWatch implements OpencodeHistory`. Its constructor takes
    `deps: { discover: () => Promise<{ url: string; headers: Record<string,string>; version: string } | null>; make: (url: string, headers: Record<string,string>) => OpenCodeClient; pollMs?: number }`.
    Members:
    - `start(): void`, `stop(): void`
    - `state(): 'up'|'not_running'|'unsupported'`, `version(): string | null`
    - `onPermission: ((r: PermissionRequest) => void) | null`
    - `onForm: ((f: YuriForm) => void) | null`
    - `onSession: ((e: { type: string; sessionId: string; directory: string; data: unknown }) => void) | null`
    - `replyPermission(sessionId: string, requestId: string, reply: PermissionReply): Promise<boolean>`
    - `replyForm(form: YuriForm, answers: Record<string, string|string[]>): Promise<boolean>`
    - `prompt(sessionId: string, text: string): Promise<boolean>`
  - `export function isYuriSession(s: { metadata?: unknown }): boolean` returns true when
    `metadata.yuri.owner === 'yuri'`.

- [ ] **Step 1: Write the failing tests**
  - `reports not running when discover returns null and retries every pollMs` (Review Focus 1)
  - `rediscovers after restart` (Review Focus 1): the stream errors and `discover` returns a new url
    and headers. The watch resubscribes and reconciles `permission.request.list`.
  - `maps permission.asked to an aw- request and replies with session.permission.reply`
  - `drops events for Yuri's own sessions`
  - `unsupported version degrades the feature, not the watch`: parsing a fixture with renamed fields
    fails. Expect `state() === 'unsupported'` while the other agents' rows keep working.
  - `recent lists the user's v2 sessions without Yuri's`
- [ ] **Step 2: Run them and confirm they fail.**
- [ ] **Step 3: Implement.**
  - Discover with `Service.discover({ version: (v) => major(v) >= 2 })`. Never call
    `Service.ensure`.
  - OpenCode row text: `not_running` → `OpenCode isn't running`; `unsupported` →
    `OpenCode <version> isn't fully supported yet — update Yuri`.
  - "Remove old plugin" deletes `~/.config/opencode/plugins/agent-notch.js` and
    `~/.config/opencode/plugins-v1-disabled/agent-notch.js`, but only when their first line is
    `// agent-notch plugin v1`.
- [ ] **Step 4: Run the tests.** Expected: PASS. Then rebuild `@yuri/agent-watch`.
- [ ] **Step 5: Checkpoint.**

---

### Task 14: Desktop UI

**Files:**
- Modify: `apps/desktop-ui/src/renderer/stores/thinker.ts`, `components/views/ToolsView.tsx` and
  `components/views/SettingsSections.tsx`: the new states, "Open in terminal", and the model list.
- Modify: `apps/desktop-ui/src/main/index.ts`: the opencode web window uses the pairing cookie
  from S5, keeping the Basic login as a fallback.
- Modify: `apps/desktop-ui/src/renderer/notch/user-sessions.ts`: the OpenCode row states.
- Modify: `apps/daemon/src/server.ts`: handle `brain_open_terminal` through `iterm.openTab`.
- Modify: `useDaemonSocket.ts`: the new message types.

**Interfaces:**
- Consumes: Task 6 `ThinkerStatus` and `openInTerminalCommand`; Task 13 watch states.
- Produces:
  - **UI → daemon:** `{type:'brain_open_terminal', sessionId}`.
  - **Daemon → UI:** `{type:'brain_open_terminal_result', ok, error?}`, to the asking window only.
  - **`thinker_status`:** drops `attach` and adds the new states, with this copy:
    - `downloading`: "Getting Yuri's opencode ready…"
    - `version_mismatch` with `schema: true`: "Your opencode is newer than Yuri's. Yuri needs an
      update."
    - `version_mismatch` otherwise: "Yuri's opencode didn't start (version <found>)."

- [ ] **Step 1: Write the failing tests.**
  - The thinker store reducer handles the two new states.
  - The `user-sessions` row text is correct for `not_running` and `unsupported`.
- [ ] **Step 2: Run them and confirm they fail.**
- [ ] **Step 3: Implement.**
  - The `typeIntoITerm` gate does **not** apply here: opening a new tab on Yuri's own session
    launches her work; it is not a send into the user's session.
  - It is still refused when iTerm automation is denied, with the existing message.
- [ ] **Step 4: Run `pnpm --filter @yuri/desktop-ui typecheck` and its tests.** Expected: PASS.
- [ ] **Step 5: Checkpoint.**

---

### Task 15: Remove v1 code and update docs

**Files:**
- Delete:
  - `apps/daemon/src/brain/opencode-server.ts` and its test.
  - `apps/daemon/src/brain/opencode-leaks.ts` and its test. Their v1 cleanup now lives in
    `stopLegacyV1Server`.
  - `opencodeMcpConfig` in `consumers.ts`.
  - The brain's uses of `OPENCODE_INSTALL_URL`.
- Delete `mcp/server-manager.ts` and `connectors/migrate-mcp.ts`, but only if every Settings MCP
  server was already migrated: check how `migrate-mcp.ts` handles `config.mcpServers`. Otherwise
  leave them and say so in the summary.
- Modify: `CLAUDE.md`:
  - "The thinker (opencode)": rewrite for the pinned private server, the shared DB, the plugin and
    version bumps.
  - "Routines": the grant is the session id.
  - "Integrations": three consumers.
  - "Agent watch": WatchClient, no plugin.
  - §3 file map, and §4 for the new messages.
  - Remove "never bundles or auto-installs" for the brain.
- Modify: `README.md`: the opencode requirement line.

- [ ] **Step 1: Delete the code, then search for leftovers.** Run
  `grep -rn "@opencode-ai/sdk\|/global/health\|postSessionIdPermissionsPermissionId\|promptAsync\|yuri_grant" apps packages --include=*.ts`.
  Expected: no hits outside `takeSession`'s stray-arg stripping and its test.
- [ ] **Step 2: Run `pnpm typecheck` and `pnpm test`.** Expected: PASS for every package.
- [ ] **Step 3: Update the docs as listed.**
- [ ] **Step 4: Checkpoint.**

---

### Task 16: Integration test, packaging and parity

**Files:**
- Create: `apps/daemon/src/brain/opencode-brain.integration.test.ts`, skipped unless
  `YURI_OPENCODE_IT=1`.
- Modify: the desktop-ui electron-builder config and `scripts/stage-daemon-deps.mjs`, so that
  `packages/opencode-plugin/dist/yuri-plugin.js` ships as
  `Resources/daemon/opencode-plugin/yuri-plugin.js`.
- Modify: the daemon's plugin path resolution, so it finds the plugin in both dev and the packaged
  app.
- Create: `docs/TESTING-opencode-brain.md`, the parity checklist.

- [ ] **Step 1: Write the integration test.** In a temp home with a copied DB, it covers:
  - the real pinned binary starts through `ensureBrainServer`;
  - `GET /api/plugin` shows `yuri` as active;
  - `createSession` works;
  - a stub endpoint receives `brief` on the first prompt (skip the prompt part if no free model is
    configured);
  - a permission round-trip on a shell command under the readonly profile;
  - `stopBrainServer` leaves no listener.
  - **Ruling 12 check:** `mcp.list()` on Yuri's server shows the user's `yuri-notch` disabled or
    absent. If the partial `{disabled:true}` entry did not merge, change `buildBrainConfig` to a full
    entry (`{type:'remote', url:'http://127.0.0.1:9/disabled', disabled:true}`) and update Task 2's
    test.
  - **Ruling 8 check:** a session created through `createSession` has `parentID` = the root id.
- [ ] **Step 2: Run it.** Run:
  `YURI_OPENCODE_IT=1 pnpm --filter @yuri/daemon exec vitest run src/brain/opencode-brain.integration.test.ts`.
  Expected: PASS.
- [ ] **Step 3: Write `docs/TESTING-opencode-brain.md` from spec §8.** Give each item steps and an
  expected result. Include approval counts compared with today, for a routine in allow mode and for
  a connector write.
- [ ] **Step 4: Package and test outside the repo.** Run `pnpm build`, then `pnpm package`. Copy
  `Yuri.app/Contents/Resources/daemon` to `/tmp` and start it there (CLAUDE.md §5). Expected: the
  brain binary downloads into `~/.yuri`, the server starts and the plugin loads.
- [ ] **Step 5: Walk the parity checklist in the running app with the user.** Record the results in
  the testing doc. Any failing item reopens its task.
- [ ] **Step 6: Final checkpoint.** Report the branch state so the maintainer can merge.
