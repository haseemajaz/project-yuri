# Specialists: coloured orbs, run drawer, Yuri-orchestrated groups

Follow-up to `2026-10-29-specialists-foundation.md` / `2026-10-30-specialists-judgment.md`. Decided with the
user on 2026-10-30:

- Every specialist is drawn as a small orb like Yuri's (same particle renderer, same state forms), in its
  own colour — on the Live constellation, around her orb (satellites), on In motion and on its card.
- Colour: assigned automatically from a fixed palette at creation, changeable in the specialist form.
- Clicking a specialist's run anywhere in the main window (satellite, In motion row, Live node) opens the
  run detail panel as a right-side drawer over the conversation column; closing it returns to the chat.
  The Team page keeps its own panel.
- Orchestration stays Yuri's: a specialist still cannot hand work to another specialist. Yuri may run
  several specialists on one request in parallel (one part each) and answers once when all are back.

## Tasks (codex implements, Claude reviews each)

| # | Task | Files (main) | Runs |
|---|------|--------------|------|
| T1 | Specialist colour: data, palette, auto-assign, form picker | shared-types `specialist.ts`, memory-engine `specialist-store.ts` + `db.ts`, daemon `specialists/{service,validate}.ts`, renderer `stores/specialists.ts`, `SpecialistForm.tsx`, `lib/team/specialist-ui.ts` | first, with T3 |
| T3 | Run drawer in the main window | new `components/shell/RunDrawer.tsx`, `Dashboard.tsx`/`shell` stage, `Satellites.tsx` click, `home/InMotionCard.tsx` click, `team/RunPanel.tsx` (made reusable), `stores/specialists.ts` (drawer state only) | with T1 |
| T2 | `SpecialistOrb`: mini particle orb per specialist colour + state; used by Live nodes, satellites, In motion, cards | new `components/shell/SpecialistOrb.tsx`, `lib/specialist-orb.ts`, `lib/orb.ts` (hue override only), `team/Constellation.tsx`, `Satellites.tsx`, `InMotionCard.tsx`, `SpecialistsTab.tsx`, CSS | after T1 + T3 |
| T4 | Yuri-orchestrated groups: roster instruction, `dispatch_subagent.group`, one combined announcement | daemon `specialists/roster.ts`, `agents/tool-agent.ts`, job-done announcement path in `server.ts`, tests | after T1 |

## Verification (lead, after each task)
`pnpm typecheck`, renderer + daemon + memory-engine + shared-types tests, `pnpm build`; read every diff.
Manual: Live tab with 2+ specialists running, satellites, drawer open/close from each entry point,
reduced motion, a grouped "review with the frontend and backend reviewers" request.
