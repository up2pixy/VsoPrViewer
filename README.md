# VSO PR Viewer for GitHub (Phase 2)

Chrome extension (Manifest V3) to review GitHub pull requests using an Azure DevOps Pull Request UX, reusing your active browser session (no PAT or OAuth pre-auth required).

## Features (Phase 2)

- **ADO Files View inside Shadow DOM**: Isolated UI overlay over GitHub and `*.ghe.com` PR pages.
- **Nested, Compacted File Tree**: Collapsible folder hierarchy, path filter, status badges (`A`/`M`/`D`/`R`), `+add/-del`, comment thread badges, and local per-file "Viewed" progress tracking.
- **Resizable Split Pane**: Drag handle to resize or collapse the file tree.
- **CodeMirror 6 Diff Viewer (`@codemirror/merge`)**:
  - Side-by-side and Inline modes
  - Lazy-loaded full before/after file blobs via browser session cookies (with automatic fallback to diff hunks)
  - Collapse Unchanged / Full Context toggle, Word Wrap toggle, and syntax highlighting
  - Prev/Next Change chunk navigation + Prev/Next File navigation
  - Right-side ADO-style Diff Overview Ruler / Minimap with diff & thread markers
  - Inline review thread block widgets anchored to diff lines + file-level comments banner

## Build & Test

```bash
npm install
npm test
npm run build
```

## Load Unpacked in Chrome

1. Open `chrome://extensions/`
2. Enable **Developer mode** (top right)
3. Click **Load unpacked** and select `C:\Repos\playground\VsoPrViewer\dist`
4. Open any Pull Request on `https://github.com/*/*/pull/*` or `https://*.ghe.com/*/*/pull/*` and click **ADO PR View** in the PR header (or bottom-right fallback button).

## Custom GitHub Enterprise Server Domains (SSO)

`*.ghe.com` is enabled by default. For self-hosted GHES domains:

1. Click the extension icon in Chrome's toolbar.
2. Enter your GitHub Enterprise host (e.g. `github.mycompany.com`) and click **Add Host**.
3. Approve the host permission prompt and refresh your PR tab.
4. Open **ADO PR View** and check the **Session Spike** tab (plus the **Test Raw Blob Read** button on any file) to verify same-origin session reads under SAML SSO.
