# Vibe OS

This is My interpretation of what the great Steve Sanderson presented at the last Microsoft Build 2026 conference.

A Windows 95 style desktop in the browser where **every application is imagined
by an LLM in real time**. Click Start ("Vibe OS"), open Calculator, Notepad,
Paint — or search for any app you can dream of — and the LLM generates the UI
and simulates every click.

## How it works

- **Backend** (`src/server.ts`, Node + TypeScript + Express) loads the API key
  and models from `.env` (the key never reaches the browser) and exposes:
  - `POST /api/search` — the App Search box (800ms debounce) sends its text;
    the LLM invents 6–8 plausible app names with icons and descriptions.
  - `POST /api/app/open` — the LLM produces the app's initial window HTML and
    **streams it as it generates**, so the window paints progressively like a
    slow-modem web page. The server keeps the app's canonical HTML and the
    LLM conversation in a per-app session.
  - `POST /api/app/interact` — the client sends ONLY the clicked element's id
    and the current input values for that app. The model answers with **diff
    operations** (NDJSON, one op per line): setText / setValue / inner /
    replace / append / prepend / remove / fullRender. The server forwards each
    op to the client the moment it completes and mirrors it onto its canonical
    DOM (via node-html-parser).
  - `DELETE /api/app/:id` — frees the session when a window closes.

### Why clicks are fast

1. **Diffs, not re-renders** — output tokens dominate LLM latency; a typical
   click now produces one ~60-char op instead of 2-3KB of HTML.
2. **Streaming end-to-end** — ops apply to the DOM as they arrive; the initial
   open renders progressively.
3. **Split models** — `.env` routes traffic: `OPENAI_MODEL_OPEN` (stronger,
   imagines initial UIs + search results) and `OPENAI_MODEL_INTERACT` (mini,
   handles the frequent per-click diffs).
4. **Server-side sessions** — the client never uploads the app HTML; the
   append-only conversation prefix hits OpenAI's automatic prompt cache. After
   8 turns (or 30K chars) the history is compacted to a state snapshot.
5. **`reasoning_effort: "low"` + `verbosity: "low"`** — sent to both models,
   auto-disabled per model on rejection.

Measured with gpt-5.4 / gpt-5.4-mini: app open ~5-7s (visible almost
immediately thanks to progressive render), clicks ~1-2.5s from click to
applied diff (was 16-20s with full re-render on a single big model).

- **Frontend** (`public/`, plain HTML/CSS/JS):
  - `main.js` — boot sequence (BIOS text → splash + synthesized startup chime
    → desktop), start menu, desktop icons, taskbar clock.
  - `windows.js` — Win95 window manager: drag, resize, focus, minimize,
    maximize, close, taskbar buttons, loading overlay + non-blocking busy
    state (wait cursor + title-bar hourglass while the model thinks).
  - `apps.js` — the LLM app engine: streams the open HTML, captures clicks +
    input values inside the interacted app's window, applies streamed diff
    ops. Also the built-in App Search launcher.
  - `sound.js` — Web Audio synthesized boot chime (no audio files; the real
    Win95 sound is copyrighted).
  - All LLM HTML is sanitized on the server AND again client-side (script
    tags / inline handlers stripped).

## Run it

```bash
npm install
npm run build   # compile TypeScript
npm start       # http://localhost:3000
```

or for development: `npm run dev` (tsx, no build step).

`.env` must contain:

```
OPENAI_APIKEY=sk-...
OPENAI_MODEL_OPEN=gpt-5.4        # imagines initial app UIs + search results
OPENAI_MODEL_INTERACT=gpt-5.4-mini  # simulates each click as diff ops
```

(`OPENAI_MODEL` alone also works as a fallback for both.)

Then open http://localhost:3000, click to power on, and enjoy the boot
sequence. Note: Chrome freezes hidden/minimized tabs, which pauses any
in-flight app opens until the tab is visible again.
