# Vibe OS

A Windows 95 style desktop in the browser where **every application is imagined
by an LLM in real time**. Click Start ("Vibe OS"), open Calculator, Notepad,
Paint — or search for any app you can dream of — and the LLM generates the UI
and simulates every click.

## How it works

- **Backend** (`src/server.ts`, Node + TypeScript + Express) loads
  `OPENAI_APIKEY` / `OPENAI_MODEL` from `.env` (the key never reaches the
  browser) and exposes three endpoints:
  - `POST /api/search` — the App Search box (800ms debounce) sends its text;
    the LLM invents 6–8 plausible app names with icons and descriptions.
  - `POST /api/app/open` — given an app id + name, the LLM produces the app's
    initial window HTML. Every button/input gets a unique id prefixed with the
    app id.
  - `POST /api/app/interact` — the frontend sends the app's current HTML, the
    id of the element the user clicked, and the ids + values of every input
    field in that app (only that app). The LLM simulates what the real app
    would do and returns the complete updated HTML, which replaces the old
    state (the "diff" is resolved as a full re-render, per design choice).
- **Frontend** (`public/`, plain HTML/CSS/JS):
  - `main.js` — boot sequence (BIOS text → splash + synthesized startup chime
    → desktop), start menu, desktop icons, taskbar clock.
  - `windows.js` — Win95 window manager: drag, resize, focus, minimize,
    maximize, close, taskbar buttons, loading overlays.
  - `apps.js` — the LLM app engine: opens apps, captures clicks + input values
    inside the interacted app's window, applies returned HTML. Also the
    built-in App Search launcher.
  - `sound.js` — Web Audio synthesized boot chime (no audio files; the real
    Win95 sound is copyrighted).
  - LLM HTML is sanitized server-side (script tags / inline handlers stripped).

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
OPENAI_MODEL=gpt-5.5
```

Then open http://localhost:3000, click to power on, and enjoy the boot
sequence. Each click inside an app is a round trip to the LLM, so apps take a
few seconds to respond — that's the vibe.
