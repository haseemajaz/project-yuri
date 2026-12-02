# Security policy

Yuri runs on your machine with a lot of trust: a microphone, screen capture,
platform credentials in the macOS Keychain, and the ability to spawn coding
agents that edit files and run shell commands. Security reports matter here
more than in a typical desktop app. Thank you for taking the time.

## Reporting a vulnerability

**Do not open a public issue for a security problem.**

Report privately through GitHub:

1. Go to the repository's **Security** tab.
2. Choose **Report a vulnerability** (private vulnerability reporting).
3. Describe the issue, how to reproduce it, and what an attacker gains.

You should get an acknowledgement within **7 days**, and an assessment with a
fix plan or a reasoned rejection within **30 days**. Yuri is maintained by one
person in their own time; if a deadline slips you will be told, not ignored.

Please give a fix a reasonable window before publishing. There is no bounty
programme — only credit in the release notes, unless you would rather not be
named.

## What is in scope

The areas below are where Yuri's trust boundaries actually live. A report that
demonstrates a break in one of these is always in scope.

**Credential handling**
- Platform tokens leaking out of the macOS Keychain into `config.json`, logs,
  argv, the activity log, temp files, or a spawned process's environment.
- A Gemini API key reaching a brain, agent, or connector subprocess. The daemon
  deliberately strips `YURI_*`, `GEMINI_*` and `GOOGLE_API_KEY` from every child
  environment; a hole in that is a vulnerability.
- Built-in OAuth client secrets (`YURI_*_CLIENT_SECRET`) surviving in an
  environment the daemon spawns something from.

**The loopback endpoint and the WebSocket**
- Reaching the daemon's WebSocket (default port 9600) from a web page or any
  origin other than the renderer. It is guarded by an Origin allowlist plus a
  per-launch token; a bypass is a vulnerability.
- Using the connector endpoint's bearer tokens across runs, or a per-run brain
  bearer (`YURI_BRAIN_TOKEN`) outliving its run or escaping to a file or log.
- A caller claiming a consumer identity it does not hold — in particular
  anything that lets a non-opencode caller borrow a live routine's grant.

**Approvals and grants**
- Getting a write, shell command, or file edit executed without the approval
  card that should have gated it.
- A routine's allow-mode grant auto-approving something outside that one run:
  another session, a sub-agent, or a shell command. Shell is *never* covered by
  a grant and must always ask on screen.
- Persisting an "Always" rule from a pattern that should have been answered
  once only. Rules are exact-match by design; a glob or injection that widens
  one is a vulnerability.
- Escaping a specialist's permission level, declared folders, or allowed
  connectors.

**Prompt injection with real consequences**
Yuri reads untrusted content constantly — emails, web pages, agent output,
screen text. Injection that merely changes what she *says* is expected and is
not a vulnerability. Injection that causes a **side effect without the user's
approval** is. For example: content that silently enables a routine's allow
mode, raises a specialist to `edits`, approves its own card, or exfiltrates
memory through a connector.

**Agent and process isolation**
- A think escaping its workspace, or reading another run's files under
  `~/.yuri/brain-runs/`.
- A read-only run (`readonly` profile, a project study, a `plan` job) making
  edits.
- A spawned process surviving shutdown, or a kill that misses the process group.

## What is out of scope

- Anything requiring physical access to an unlocked Mac that is already signed
  in. Yuri is a local-user application and trusts that user.
- The free-tier Gemini quota, rate limits, or denial of service against your
  own API key.
- Vulnerabilities in third-party agents (opencode, Claude Code, Antigravity),
  their models, or MCP servers you installed. Report those upstream. If Yuri
  *invokes* one unsafely, that is in scope.
- Missing hardening that cannot be exploited — e.g. a file at 0644 that holds
  nothing sensitive.
- Yuri doing something harmful that you asked her to do and approved on screen.

## For contributors

If you are changing anything in these areas, the invariants are documented in
`CLAUDE.md` (see "Safety invariants, as enforced" and "Approvals share one
channel"). Every one of them has a test. Do not weaken one without reading the
rule behind it in `docs/thinkers/adapter-playbook.md` first, and say plainly in
your pull request that you are doing so.
