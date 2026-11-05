# Design: Memory Page Redesign (Floating Command Deck & Harness Integration)

**Date:** 2026-10-26  
**Status:** Approved  
**Goal:** Redesign the Yuri desktop Memory page with modern spatial knowledge graph standards (Floating Command Deck layout) and native integration with the new Harness system (skills, tips, and run provenance).

---

## 1. Problem Statement

The previous Memory page displayed:
- A force graph floating in a dark canvas.
- Two dense, wrapping rows of pill buttons for projects and entity types without entity count indicators.
- A side panel that pushed and squashed the 3D canvas viewport, resetting or constraining camera framing.
- Complete isolation from the new Harness system (skills, learned tips, and think run provenance were absent from the knowledge graph).

---

## 2. Solution: Floating Command Deck

### 2.1 Fullscreen Spatial Canvas
- `MemoryGraphCanvas` occupies 100% of the viewport width and height.
- OrbitControls with click-to-focus on nodes, camera zooming, and animated wikilink particle streams.
- Zero viewport compression on inspection.

### 2.2 Top Floating Command Island
- Glassmorphic floating island centered at the top:
  - Instant fuzzy search with `⌘K` or `/` shortcut.
  - Live metric capsule: total nodes, links, and active project.
  - Harness status pill: `Harness v{active} Active`.
  - Mode toggle: 3D Graph ⇄ Filterable List View.

### 2.3 Bottom Floating Filter Capsule
- Glassmorphic horizontal capsule floating near the bottom:
  - Project scope selector (`All`, `project-yuri`, etc.).
  - Entity category chips with count badges:
    - `Skills & Tips` (purple / `--plan`, active version skills & tips)
    - `Projects` (indigo / `--plan`)
    - `Notes` (emerald / `--good`)
    - `Facts` (warm cream / `--ink`)
    - `People` (ochre / `--warn`)
    - `Conversations` (dim / `--dim`)

### 2.4 Floating Glassmorphic Inspector Overlay
- Appears on the right side over the canvas when a node is selected:
  - Entity badge and project association.
  - Title and relative updated timestamp.
  - Quick action buttons: "Open in Editor" / "Open in Obsidian", "View in Harness", "Forget".
  - **Harness Provenance Card**: For skills, tips, or extracted facts, surfaces active version, origin think run ID (`run_...`), validation attempts, and link to Harness ledger.
  - Rendered Markdown body with wikilink navigation.
  - Connected Neighbors / Backlinks: Clickable pills of linked nodes to traverse the graph.

### 2.5 Canvas HUD Controls & Legend
- Floating HUD at bottom-left: Zoom In (`+`), Zoom Out (`-`), Fit to Screen (`⛶`), Camera Reset.
- Floating legend at top-left: semantic color tokens.

---

## 3. Data Flow & Integration

1. **`GraphNodeType` Extension**:
   - Add `'skill'` | `'tip'` to `GraphNodeType` in both `apps/daemon/src/memory-graph/graph.ts` and `apps/desktop-ui/src/renderer/stores/memoryGraph.ts`.
2. **Harness Integration in Daemon**:
   - `buildGraphPayload` in `server.ts` reads active skills (`~/.yuri/harness/versions/v{active}/skills/*.md`) and tips (`tips.md`).
   - Links skills to `yuri` and scoped projects.
   - `memoryNodeMessage` returns markdown and metadata for `skill:<name>` and `tip:<name>`, including provenance run ID.
3. **Strict Design Token Adherence**:
   - Every color is sourced from `apps/desktop-ui/src/renderer/styles/base.css` (`--bg`, `--panel`, `--panel2`, `--line`, `--line2`, `--ink`, `--mut`, `--dim`, `--acc`, `--plan`, `--good`, `--warn`, `--danger`).
   - Zero raw hardcoded hex values in component styles.

---

## 4. Verification Plan

1. Daemon tests: `pnpm --filter @yuri/daemon test`
2. Daemon typecheck: `pnpm --filter @yuri/daemon typecheck`
3. Desktop UI tests: `pnpm --filter @yuri/desktop-ui test`
4. Desktop UI typecheck: `pnpm --filter @yuri/desktop-ui typecheck`
5. Turbo build: `pnpm build`
