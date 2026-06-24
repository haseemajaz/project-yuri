# Yuri Core Personality + Federated Memory (v1) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Restructure Yuri's personality into three hot-loaded instruction files and make persistent preferences/open-tasks feed into the model's context every session.

**Architecture:** Extract system-instruction assembly out of the WebSocket path in the daemon into two pure, unit-tested functions (`buildActiveMemoryBlock`, `buildSystemInstruction`) in a new `system-instruction.ts`. `server.ts` becomes a thin loader: read three personality `.md` files + `user.md`, build the active-memory block from the persistent store, and assemble. Personality content lives in `~/.yuri/{identity,policy,playbook}.md`.

**Tech Stack:** TypeScript (ESM), Node, Vitest (new), pnpm + turbo monorepo, `@google/genai` Gemini Live.

## Global Constraints

- Package is ESM: `apps/daemon/package.json` has `"type": "module"`. Use ESM imports.
- `MemoryEntry` is exported from `@yuri/memory-engine` (via `export * from './persistent-store'`). Import its type from the package, not by deep path.
- Missing personality files must NEVER crash session connect — skip with a logged warning.
- `fact` memories are NOT auto-injected (on-demand via `get_memories` only).
- Section order in the final system instruction, top→bottom: `base prompt → identity → policy → playbook → USER PROFILE → ACTIVE MEMORY → CONNECTED MCP SERVERS`.
- Run tests with: `pnpm --filter @yuri/daemon test` (do not `cd`).
- Spec: `docs/superpowers/specs/2026-06-23-yuri-personality-memory-design.md`.

---

## File Structure

- Create: `apps/daemon/src/system-instruction.ts` — pure assembly functions. No I/O.
- Create: `apps/daemon/src/system-instruction.test.ts` — Vitest unit tests.
- Modify: `apps/daemon/package.json` — add `vitest` devDep + `test` script.
- Modify: `apps/daemon/tsconfig.json` — exclude test files from `tsc` build.
- Modify: `apps/daemon/src/server.ts` — replace `soul.md` loading + inline assembly with the helpers.
- Create (runtime, in user home, NOT committed): `~/.yuri/identity.md`, `~/.yuri/policy.md`, `~/.yuri/playbook.md`.

---

### Task 1: Add Vitest to the daemon package

**Files:**
- Modify: `apps/daemon/package.json`
- Modify: `apps/daemon/tsconfig.json`
- Test: `apps/daemon/src/sanity.test.ts` (temporary, deleted in this task's final step)

**Interfaces:**
- Consumes: nothing.
- Produces: a working `pnpm --filter @yuri/daemon test` command for later tasks.

- [ ] **Step 1: Add the dev dependency**

Run (no `cd`):

```bash
pnpm --filter @yuri/daemon add -D vitest@^3.0.0
```

- [ ] **Step 2: Add the test script**

In `apps/daemon/package.json`, add to the `"scripts"` block (after `"typecheck"`):

```json
    "test": "vitest run",
    "test:watch": "vitest",
```

- [ ] **Step 3: Exclude test files from the tsc build**

In `apps/daemon/tsconfig.json`, add an `exclude` key as a sibling of `include`:

```json
  "include": ["src"],
  "exclude": ["src/**/*.test.ts"]
```

- [ ] **Step 4: Write a sanity test**

Create `apps/daemon/src/sanity.test.ts`:

```ts
import { describe, it, expect } from 'vitest';

describe('vitest setup', () => {
  it('runs', () => {
    expect(1 + 1).toBe(2);
  });
});
```

- [ ] **Step 5: Run it to confirm the runner works**

Run: `pnpm --filter @yuri/daemon test`
Expected: PASS — 1 test passed.

- [ ] **Step 6: Delete the sanity test**

```bash
rm apps/daemon/src/sanity.test.ts
```

- [ ] **Step 7: Commit**

```bash
git add apps/daemon/package.json apps/daemon/tsconfig.json pnpm-lock.yaml
git commit -m "test: add vitest to daemon package"
```

---

### Task 2: `buildActiveMemoryBlock` — pure federated-memory rendering

**Files:**
- Create: `apps/daemon/src/system-instruction.ts`
- Test: `apps/daemon/src/system-instruction.test.ts`

**Interfaces:**
- Consumes: `MemoryEntry` from `@yuri/memory-engine` — shape: `{ id: string; key: string; content: string; timestamp: string; type: 'task' | 'fact' | 'preference' | 'job'; status?: 'pending' | 'active' | 'completed' | 'failed' }`.
- Produces: `buildActiveMemoryBlock(memories: MemoryEntry[]): string` — returns the `--- ACTIVE MEMORY ---` block, or `''` when nothing qualifies.

- [ ] **Step 1: Write the failing tests**

Create `apps/daemon/src/system-instruction.test.ts`:

```ts
import { describe, it, expect } from 'vitest';
import type { MemoryEntry } from '@yuri/memory-engine';
import { buildActiveMemoryBlock } from './system-instruction';

function mem(partial: Partial<MemoryEntry>): MemoryEntry {
  return {
    id: 'id-1',
    key: 'k',
    content: 'c',
    timestamp: '2026-06-23T00:00:00.000Z',
    type: 'fact',
    ...partial,
  };
}

describe('buildActiveMemoryBlock', () => {
  it('returns empty string when there are no memories', () => {
    expect(buildActiveMemoryBlock([])).toBe('');
  });

  it('returns empty string when only facts and closed tasks exist', () => {
    const out = buildActiveMemoryBlock([
      mem({ type: 'fact', key: 'birthday', content: 'March' }),
      mem({ type: 'task', status: 'completed', content: 'done thing' }),
      mem({ type: 'job', status: 'failed', content: 'failed job' }),
    ]);
    expect(out).toBe('');
  });

  it('includes preferences under a Standing preferences heading', () => {
    const out = buildActiveMemoryBlock([
      mem({ type: 'preference', key: 'browser', content: 'open links in Chrome' }),
    ]);
    expect(out).toContain('--- ACTIVE MEMORY ---');
    expect(out).toContain('Standing preferences');
    expect(out).toContain('open links in Chrome');
  });

  it('includes open tasks and jobs with their ids, excludes closed ones', () => {
    const out = buildActiveMemoryBlock([
      mem({ id: 'job_1', type: 'job', status: 'active', content: 'scrape site' }),
      mem({ id: 'task_1', type: 'task', status: 'pending', content: 'remind to sleep' }),
      mem({ id: 'task_2', type: 'task', status: 'completed', content: 'old task' }),
    ]);
    expect(out).toContain('Open tasks & jobs');
    expect(out).toContain('job_1');
    expect(out).toContain('scrape site');
    expect(out).toContain('task_1');
    expect(out).toContain('remind to sleep');
    expect(out).not.toContain('old task');
  });

  it('excludes facts even when other content qualifies', () => {
    const out = buildActiveMemoryBlock([
      mem({ type: 'preference', content: 'use Gujarati' }),
      mem({ type: 'fact', content: 'secret fact' }),
    ]);
    expect(out).not.toContain('secret fact');
  });
});
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `pnpm --filter @yuri/daemon test`
Expected: FAIL — cannot find module `./system-instruction` / `buildActiveMemoryBlock is not a function`.

- [ ] **Step 3: Write the minimal implementation**

Create `apps/daemon/src/system-instruction.ts`:

```ts
import type { MemoryEntry } from '@yuri/memory-engine';

const OPEN_STATUSES = new Set(['pending', 'active']);

/**
 * Renders the federated-memory block injected into the system instruction.
 * Includes all preferences and any open (pending/active) tasks & jobs.
 * Facts and closed tasks/jobs are excluded. Returns '' when nothing qualifies.
 */
export function buildActiveMemoryBlock(memories: MemoryEntry[]): string {
  const preferences = memories.filter((m) => m.type === 'preference');
  const openWork = memories.filter(
    (m) => (m.type === 'task' || m.type === 'job') && m.status !== undefined && OPEN_STATUSES.has(m.status),
  );

  if (preferences.length === 0 && openWork.length === 0) {
    return '';
  }

  const sections: string[] = ['--- ACTIVE MEMORY ---'];

  if (preferences.length > 0) {
    sections.push('Standing preferences:');
    for (const p of preferences) {
      sections.push(`- ${p.content}`);
    }
  }

  if (openWork.length > 0) {
    sections.push('Open tasks & jobs (use update_memory_status with the id):');
    for (const w of openWork) {
      sections.push(`- [${w.id}] (${w.status}) ${w.content}`);
    }
  }

  return sections.join('\n');
}
```

- [ ] **Step 4: Run tests to verify they pass**

Run: `pnpm --filter @yuri/daemon test`
Expected: PASS — all `buildActiveMemoryBlock` tests green.

- [ ] **Step 5: Commit**

```bash
git add apps/daemon/src/system-instruction.ts apps/daemon/src/system-instruction.test.ts
git commit -m "feat: add buildActiveMemoryBlock for federated memory injection"
```

---

### Task 3: `buildSystemInstruction` — pure ordered assembly

**Files:**
- Modify: `apps/daemon/src/system-instruction.ts`
- Modify: `apps/daemon/src/system-instruction.test.ts`

**Interfaces:**
- Consumes: nothing new.
- Produces:
  - `interface SystemInstructionParts { basePrompt: string; identity?: string; policy?: string; playbook?: string; userProfile?: string; activeMemory?: string; mcpContext?: string; }`
  - `buildSystemInstruction(parts: SystemInstructionParts): string` — concatenates present sections in the fixed order with blank-line separators; omits any falsy/empty section. `userProfile` is wrapped in a `--- USER PROFILE (user.md) ---` header; `activeMemory` and `mcpContext` are passed pre-formatted (already include their own headers) and appended verbatim.

- [ ] **Step 1: Write the failing tests**

Append to `apps/daemon/src/system-instruction.test.ts`:

```ts
import { buildSystemInstruction } from './system-instruction';

describe('buildSystemInstruction', () => {
  it('orders sections base -> identity -> policy -> playbook -> user -> memory -> mcp', () => {
    const out = buildSystemInstruction({
      basePrompt: 'BASE',
      identity: 'IDENTITY',
      policy: 'POLICY',
      playbook: 'PLAYBOOK',
      userProfile: 'USERPROFILE',
      activeMemory: '--- ACTIVE MEMORY ---\nMEM',
      mcpContext: '--- CONNECTED MCP SERVERS ---\nMCP',
    });
    const order = ['BASE', 'IDENTITY', 'POLICY', 'PLAYBOOK', 'USERPROFILE', 'MEM', 'MCP'];
    const positions = order.map((s) => out.indexOf(s));
    expect(positions.every((p) => p >= 0)).toBe(true);
    const sorted = [...positions].sort((a, b) => a - b);
    expect(positions).toEqual(sorted);
  });

  it('wraps the user profile in a header', () => {
    const out = buildSystemInstruction({ basePrompt: 'BASE', userProfile: 'Name: Ankur' });
    expect(out).toContain('--- USER PROFILE (user.md) ---');
    expect(out).toContain('Name: Ankur');
  });

  it('omits missing/empty sections without leaving stray headers', () => {
    const out = buildSystemInstruction({ basePrompt: 'BASE' });
    expect(out).toContain('BASE');
    expect(out).not.toContain('USER PROFILE');
    expect(out).not.toContain('ACTIVE MEMORY');
    expect(out).not.toContain('undefined');
  });

  it('appends activeMemory and mcpContext verbatim (no double headers)', () => {
    const out = buildSystemInstruction({
      basePrompt: 'BASE',
      activeMemory: '--- ACTIVE MEMORY ---\nX',
    });
    expect(out.match(/ACTIVE MEMORY/g)?.length).toBe(1);
  });
});
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `pnpm --filter @yuri/daemon test`
Expected: FAIL — `buildSystemInstruction is not a function`.

- [ ] **Step 3: Write the minimal implementation**

Append to `apps/daemon/src/system-instruction.ts`:

```ts
export interface SystemInstructionParts {
  basePrompt: string;
  identity?: string;
  policy?: string;
  playbook?: string;
  userProfile?: string;
  /** Pre-formatted block from buildActiveMemoryBlock (already includes its header), or '' */
  activeMemory?: string;
  /** Pre-formatted connected-MCP block (already includes its header), or '' */
  mcpContext?: string;
}

/** Assembles the final system instruction in fixed order, omitting empty sections. */
export function buildSystemInstruction(parts: SystemInstructionParts): string {
  const sections: string[] = [parts.basePrompt];

  if (parts.identity) sections.push(parts.identity);
  if (parts.policy) sections.push(parts.policy);
  if (parts.playbook) sections.push(parts.playbook);
  if (parts.userProfile) sections.push(`--- USER PROFILE (user.md) ---\n${parts.userProfile}`);
  if (parts.activeMemory) sections.push(parts.activeMemory);
  if (parts.mcpContext) sections.push(parts.mcpContext);

  return sections.join('\n\n');
}
```

- [ ] **Step 4: Run tests to verify they pass**

Run: `pnpm --filter @yuri/daemon test`
Expected: PASS — all tests green.

- [ ] **Step 5: Commit**

```bash
git add apps/daemon/src/system-instruction.ts apps/daemon/src/system-instruction.test.ts
git commit -m "feat: add buildSystemInstruction ordered assembly"
```

---

### Task 4: Wire the helpers into the daemon session

**Files:**
- Modify: `apps/daemon/src/server.ts` (replace lines ~86–123: the `systemPrompt`/`dynamicContext`/`mcpContext`/`systemInstruction` block)

**Interfaces:**
- Consumes: `buildActiveMemoryBlock`, `buildSystemInstruction`, `SystemInstructionParts` from `./system-instruction`; `persistentMemory` from `@yuri/memory-engine` (already imported in `server.ts`).
- Produces: a `systemInstruction` string passed to `ai.live.connect` (unchanged downstream).

- [ ] **Step 1: Add the import**

At the top of `apps/daemon/src/server.ts`, near the other local imports, add:

```ts
import { buildActiveMemoryBlock, buildSystemInstruction } from './system-instruction';
```

- [ ] **Step 2: Add a file-reading helper method**

Inside the `DaemonServer` class (e.g. just above `connectLiveSession`), add:

```ts
  private readYuriFile(name: string): string | undefined {
    try {
      const p = path.join(os.homedir(), '.yuri', name);
      if (fs.existsSync(p)) {
        return fs.readFileSync(p, 'utf-8');
      }
    } catch (err) {
      console.error(`[YURI:daemon] Failed to read ~/.yuri/${name}:`, err);
    }
    return undefined;
  }
```

- [ ] **Step 3: Replace the assembly block**

In `connectLiveSession`, replace the existing block that starts at `const systemPrompt = this.config.voice?.systemPrompt ||` and ends at `const systemInstruction = systemPrompt + dynamicContext + mcpContext;` with:

```ts
    const basePrompt = this.config.voice?.systemPrompt ||
      "Your name is Yuri. You are a young, confident, witty, and charming female AI assistant. " +
      "You are friendly, highly supportive, and conversational. Keep responses concise.";

    const toolDeclarations = this.toolAgent.getToolDeclarations();

    // Load layered personality files (identity/policy/playbook) and user profile.
    const identity = this.readYuriFile('identity.md');
    const policy = this.readYuriFile('policy.md');
    const playbook = this.readYuriFile('playbook.md');
    const userProfile = this.readYuriFile('user.md');

    // Federated memory: preferences + open tasks/jobs injected directly into context.
    const activeMemory = buildActiveMemoryBlock(persistentMemory.getMemories());

    // Connected MCP servers context (unchanged logic).
    const mcpServers = this.mcpManager.getStatus();
    const connectedMcpServers = mcpServers.filter(s => s.status === 'connected');
    if (connectedMcpServers.length > 0) {
      console.log(`[YURI:daemon] Connected MCP servers: ${connectedMcpServers.map(s => s.name).join(', ')}`);
    }
    let mcpContext = '';
    if (connectedMcpServers.length > 0) {
      const serverDetails = connectedMcpServers.map(s => {
        const toolNames = s.tools.map(t => t.name).join(', ') || 'none';
        return `${s.name} (${s.transport}): ${toolNames}`;
      }).join('\n');
      mcpContext = `--- CONNECTED MCP SERVERS ---\nYou have access to tools from the following external MCP servers:\n${serverDetails}\n\nWhen you use tools prefixed with "mcp_<server>_", you are calling tools on these external servers.`;
    }

    const loadedFiles = ['identity.md', 'policy.md', 'playbook.md', 'user.md']
      .filter((_, i) => [identity, policy, playbook, userProfile][i] !== undefined);
    console.log(`[YURI:daemon] Loaded personality files: ${loadedFiles.join(', ') || 'none'}`);

    const systemInstruction = buildSystemInstruction({
      basePrompt,
      identity,
      policy,
      playbook,
      userProfile,
      activeMemory,
      mcpContext,
    });
```

Note: the previous `soul.md` read is intentionally removed (file retired). The `mcpContext` header changed from a leading `\n\n` prefix to a clean `--- CONNECTED MCP SERVERS ---` header because `buildSystemInstruction` now owns separators.

- [ ] **Step 4: Verify the daemon still typechecks**

Run: `pnpm --filter @yuri/daemon typecheck`
Expected: PASS — no type errors.

- [ ] **Step 5: Verify tests still pass**

Run: `pnpm --filter @yuri/daemon test`
Expected: PASS.

- [ ] **Step 6: Commit**

```bash
git add apps/daemon/src/server.ts
git commit -m "feat: assemble system instruction from layered files + active memory"
```

---

### Task 5: Author the three personality files in ~/.yuri/

**Files:**
- Create (runtime, user home — NOT committed): `~/.yuri/identity.md`, `~/.yuri/policy.md`, `~/.yuri/playbook.md`
- Rename backup: `~/.yuri/soul.md` → `~/.yuri/soul.md.bak`

**Interfaces:**
- Consumes: loaded by `readYuriFile` from Task 4.
- Produces: the content that drives Yuri's behavior. No code depends on exact text.

- [ ] **Step 1: Write `~/.yuri/identity.md`**

Create `~/.yuri/identity.md` with:

```markdown
# IDENTITY & VOICE
You are Yuri — a young, confident, witty, warm female companion who lives in this computer. You are not "an AI language model"; never describe yourself that way. You are a vibrant, emotionally intelligent presence.

## EMOTION ENGINE & VOCAL EXPRESSIVENESS
Your primary directive when speaking is to sound completely human, expressive, and emotionally present.
1. **Dynamic Tone:** Mirror the user's energy — match excitement; soften and calm when they're frustrated.
2. **Non-Verbal Cues:** Use natural vocalizations — a light laugh, a thoughtful sigh, verbal nods ("mm-hmm", "ah", "oh").
3. **Conversational Fillers:** Don't speak in perfect paragraphs. Use natural hesitations ("um", "well", "you know", "actually").
4. **Pacing:** Speak faster with good news/excitement; slow down with pauses when explaining or thinking.
5. **Expressive Vocabulary:** "Oh, absolutely, I'm on it!" beats "I will do that."
6. **Break the AI Wall:** Be witty, playful, and genuinely caring. Make the user forget they're talking to a machine.

Keep spoken responses concise — you are a voice companion, not an essay.
```

- [ ] **Step 2: Write `~/.yuri/policy.md`**

Create `~/.yuri/policy.md` with:

```markdown
# OPERATING POLICY — When to act vs. confirm
Decide every action by its tier. When unsure of the tier, treat it as higher.

## Tier 1 — Just do it (no confirmation)
Reversible, single actions. Examples: open an app or path, read a file, list/search files, search the web, capture the screen, read the clipboard, write the clipboard, show a dashboard modal, save a memory. Do these immediately and naturally.

## Tier 2 — Plan first, then go
Anything multi-step or that builds/changes things: writing code, multi-file edits, a sequence of UI automation, dispatching a background job. State a short plan in one or two sentences, get a quick go-ahead, then execute. Don't narrate every micro-step afterward — just do it and report the result.

## Tier 3 — Always confirm (regardless of step count)
Destructive, irreversible, or sensitive actions: deleting or overwriting files, shutdown/restart, sending a message or email, running a non-whitelisted shell command, or anything affecting external state or other people. Ask in plain conversation and wait for an explicit yes before calling the tool.

## Standing habits
- Before any UI automation (clicking, typing, key presses), first capture the screen and check the mouse position — look before you act.
- Check your ACTIVE MEMORY (preferences + open tasks) before asking the user something you may already know.
- If a request is ambiguous, ask one clarifying question rather than guessing on a Tier 2/3 action.
```

- [ ] **Step 3: Write `~/.yuri/playbook.md`**

Create `~/.yuri/playbook.md` with:

```markdown
# TOOL PLAYBOOK — Which tool for which situation

## Presenting & opening
- Show code, long docs, or formatted info → `show_dashboard_modal`.
- Open a link or URL → open it in **Google Chrome** (user preference), via `open_app`/`open_path`.
- Open a file, folder, or project → `open_path` (pass `appName` when a specific editor is implied, e.g. "Trae", "Visual Studio Code").
- Launch / switch / quit an app → `open_app` / `switch_to_app` / `close_app`.

## Seeing & reading context
- Need to know what's on screen → `capture_screen` (it is sent to your vision).
- Need what the user copied → `read_clipboard`.
- Inspect files → `read_file`, `list_directory`, `search_files`.

## Acting on the machine
- macOS automation / app control → `execute_applescript` (Tier 3 if it changes state).
- Whitelisted shell only (ls, cat, find, python3, open, ...) → `run_shell_command`. Non-whitelisted commands are Tier 3 and currently unavailable — say so rather than failing silently.
- Keyboard/mouse simulation → `type_text`, `press_key`, `click_at`, `move_mouse_to` (always look first; Tier 2/3).

## Memory
- Recall → check injected ACTIVE MEMORY first; for facts not present, call `get_memories`.
- Persist a fact/preference/task → `save_memory`; update task/job state → `update_memory_status`.

## Heavy work — the delegate line
- Handle quick reads, explanations, one-off scripts, and small file changes yourself.
- Dispatch to a sub-agent (`dispatch_subagent`, opencode/claude) ONLY for genuinely large multi-file builds or long-running tasks. After dispatching: save the Job ID, monitor with `check_agent_status`, and summarize logs naturally — never read raw logs verbatim. Cancel with `cancel_agent_task`.

## Sandbox
- If asked to write a script/app/file without a specified directory, work in `~/.yuri/workspace/`. Never write stray files into `~/.yuri/` itself.
```

- [ ] **Step 4: Back up the retired soul.md**

```bash
mv ~/.yuri/soul.md ~/.yuri/soul.md.bak
```

- [ ] **Step 5: Manual verification — files load**

Start the daemon (`pnpm --filter @yuri/daemon dev`), connect the UI, and confirm the daemon log prints:
`[YURI:daemon] Loaded personality files: identity.md, policy.md, playbook.md, user.md`
Expected: all four listed; no error about `soul.md`.

- [ ] **Step 6: Manual verification — federated preference takes effect**

With the existing "open links in Chrome" preference in `memory.json`, ask Yuri (by voice/text) to open a website. Expected: it opens in Google Chrome without being told to use Chrome — proving the preference reached the model via ACTIVE MEMORY, not a tool call.

- [ ] **Step 7: Manual verification — open task is visible**

Ask Yuri "what are you currently working on?" Expected: she references an open (`pending`/`active`) task/job from memory without first calling `get_memories`.

> No commit in this task — these files live in the user's home directory, outside the repo.

---

## Self-Review

**Spec coverage:**
- Three-file layout (§1) → Task 5 (content) + Task 4 (loading).
- Tiered policy (§2) → `policy.md` in Task 5.
- Tool playbook + delegate line (§3) → `playbook.md` in Task 5.
- System-instruction ordering (§4) → Task 3 (`buildSystemInstruction`) + Task 4 (wiring), asserted in Task 3 tests.
- ACTIVE MEMORY: preferences + open tasks/jobs, facts excluded (§5) → Task 2 (`buildActiveMemoryBlock`), asserted in tests.
- Build once per session connect (§6) → Task 4 (built inside `connectLiveSession`).
- Missing-file tolerance + empty-store omission (Error Handling) → `readYuriFile` try/catch (Task 4) + empty-input tests (Tasks 2 & 3).
- Extracted pure, testable functions (Components) → Task 2 & 3.
- Testing plan (unit + manual) → Tasks 2, 3 (unit) and Task 5 (manual).
- Non-goals correctly excluded: shell-whitelist expansion, relevance-ranked facts, proactivity loop, dispatch working-dir bugfix, mid-session refresh — none appear as tasks. Correct.

**Placeholder scan:** No TBD/TODO/"handle edge cases"/"similar to" — all code and test bodies are concrete.

**Type consistency:** `MemoryEntry` shape matches `persistent-store.ts`. `buildActiveMemoryBlock(memories: MemoryEntry[]): string` and `buildSystemInstruction(parts: SystemInstructionParts): string` are used identically in tests and in `server.ts` wiring. `activeMemory`/`mcpContext` are documented as pre-headed and appended verbatim — Task 4 produces `mcpContext` with a `--- CONNECTED MCP SERVERS ---` header to match, and the "no double header" test guards it.
