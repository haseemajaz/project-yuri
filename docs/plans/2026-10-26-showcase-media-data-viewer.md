# Showcase Media & Data Viewer Plan

## Overview
Give Yuri tools and rich UI components to present local files, PDFs, images, structured data (tables & charts), code, and markdown directly on the Yuri desktop app.

## Architecture Decisions
- **Unified Tooling**: Yuri can call `show_dashboard_modal` or `present_content`. Both auto-detect content types (PDF, image, data, markdown, code, text) or accept an explicit `type`.
- **Hybrid Presentation (Approach A)**:
  - Defaults to a centered **Modal** to immediately capture focus when Yuri presents something.
  - Includes a **Dock** button to transition smoothly to a side-panel beside Yuri without interrupting the voice session (Yuri's avatar shifts to `engaged`, mic and audio remain active).
  - Includes a **Minimize** button to tuck the viewer into a compact chip on the stage.
- **Electron Protocol**:
  - `yuri-file://` scheme registered in Electron main with `net.fetch(pathToFileURL)` to stream local binary files (PDFs, images) securely and efficiently without transferring large buffers over WebSocket.
  - `plugins: true` enabled in webPreferences for Chromium native PDF viewing.
  - Preload exposes `readLocalFile` (for data/text) and `openPath` (for "Open in Default App").
- **Interactive Data Viewer**:
  - Auto-parses CSV and JSON.
  - **Table View**: search, sortable headers, pagination.
  - **Chart View**: lightweight SVG bar & line charts for numerical columns.
  - **Raw View**: formatted JSON/CSV with copy button.

## Verification
- Unit tests for backend tool agent & browser dispatch.
- Unit tests for classifier and data parser.
- Unit tests for showcase store.
- Component tests for viewers.
- Typecheck, test, and build passing for daemon and desktop-ui.
