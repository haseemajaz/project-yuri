## What this changes

<!-- What does it do, and why? The why matters more than the what. -->

## Test plan

<!--
Paste what you RAN and what you SAW. "Should work" is not a test plan.
A change is done only when these pass for every package you touched.
-->

- [ ] `pnpm typecheck`
- [ ] `pnpm test`
- [ ] `pnpm build`

```
(paste output)
```

### Manual verification

<!--
Voice, screen, engagement, speaker ID and agent behaviour cannot be covered by
unit tests. If you touched one, say which walk in docs/ you ran and what you
observed. Write "not applicable" if the change cannot affect them.
-->

## Anything not done or not verified

<!--
State gaps here. A gap you declare is respected; one a reviewer finds is not.
Write "none" if there are none.
-->

## Checklist

- [ ] Commits are signed off (`git commit -s`) — see [CONTRIBUTING.md](../blob/main/CONTRIBUTING.md)
- [ ] I rebuilt any workspace package I edited before testing the daemon
- [ ] No API keys, tokens or secrets are in this diff
- [ ] If I added a daemon↔UI message type, I handled it on **both** sides
- [ ] If I added a Gemini call, I explained its quota story above
