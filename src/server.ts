import express, { Request, Response } from "express";
import path from "path";
import dotenv from "dotenv";
import { parse, HTMLElement } from "node-html-parser";

dotenv.config();

const OPENAI_APIKEY = process.env.OPENAI_APIKEY;
// Split models: a strong model imagines initial UIs; a fast mini model handles
// the frequent per-click diff calls (and search) for much lower latency.
const MODEL_OPEN =
  process.env.OPENAI_MODEL_OPEN || process.env.OPENAI_MODEL || "gpt-4o";
const MODEL_INTERACT =
  process.env.OPENAI_MODEL_INTERACT || process.env.OPENAI_MODEL || MODEL_OPEN;
const PORT = Number(process.env.PORT) || 3001;

if (!OPENAI_APIKEY) {
  console.error("FATAL: OPENAI_APIKEY is not set in .env");
  process.exit(1);
}

const app = express();
app.use(express.json({ limit: "1mb" }));
app.use(express.static(path.join(__dirname, "..", "public")));

// ---------------------------------------------------------------------------
// App sessions — the server owns each app's canonical HTML state and its
// LLM conversation. The client only ever sends interaction details
// (clicked element id + input values); the model answers with diff ops.
// Keeping the conversation append-only lets OpenAI's automatic prompt
// caching reuse the shared prefix, cutting time-to-first-token.
// ---------------------------------------------------------------------------

type ChatMessage = { role: "system" | "user" | "assistant"; content: string };

interface AppSession {
  appName: string;
  root: HTMLElement; // canonical DOM of the window content
  messages: ChatMessage[];
  turns: number;
  lastUsed: number;
}

const sessions = new Map<string, AppSession>();
const SESSION_TTL_MS = 30 * 60 * 1000;
const COMPACT_AFTER_TURNS = 8;
const COMPACT_AFTER_CHARS = 30000;

setInterval(() => {
  const now = Date.now();
  for (const [id, s] of sessions) {
    if (now - s.lastUsed > SESSION_TTL_MS) sessions.delete(id);
  }
}, 10 * 60 * 1000).unref();

// ---------------------------------------------------------------------------
// LLM streaming plumbing
// ---------------------------------------------------------------------------

// gpt-5 family accepts these and they cut latency massively; older models
// 400 on them. Track rejection per model and stop sending after the first.
const speedParamsRejected = new Set<string>();

async function openAIStream(
  model: string,
  messages: ChatMessage[]
): Promise<globalThis.Response> {
  const makeBody = (withSpeedParams: boolean) => {
    const body: Record<string, unknown> = { model, messages, stream: true };
    if (withSpeedParams) {
      body.reasoning_effort = "low"; // gpt-5 family rejects "minimal"
      body.verbosity = "low";
    }
    return JSON.stringify(body);
  };

  const call = (bodyStr: string) =>
    fetch("https://api.openai.com/v1/chat/completions", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${OPENAI_APIKEY}`,
      },
      body: bodyStr,
    });

  const useSpeedParams = !speedParamsRejected.has(model);
  let res = await call(makeBody(useSpeedParams));
  if (!res.ok && res.status === 400 && useSpeedParams) {
    speedParamsRejected.add(model);
    console.log(`${model} rejected speed params; retrying without them`);
    res = await call(makeBody(false));
  }
  if (!res.ok || !res.body) {
    throw new Error(`OpenAI API error ${res.status}: ${await res.text()}`);
  }
  return res;
}

/** Yields content deltas from an OpenAI SSE stream. */
async function* contentDeltas(res: globalThis.Response): AsyncGenerator<string> {
  const reader = res.body!.getReader();
  const decoder = new TextDecoder();
  let buf = "";
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buf += decoder.decode(value, { stream: true });
    const lines = buf.split("\n");
    buf = lines.pop() ?? "";
    for (const line of lines) {
      const data = line.replace(/^data:\s*/, "").trim();
      if (!data || data === "[DONE]" || !line.startsWith("data:")) continue;
      try {
        const delta = JSON.parse(data).choices?.[0]?.delta?.content;
        if (delta) yield delta;
      } catch {
        /* ignore malformed SSE line */
      }
    }
  }
}

// ---------------------------------------------------------------------------
// Sanitization + diff ops
// ---------------------------------------------------------------------------

function sanitizeHtml(html: string): string {
  return html
    .replace(/<script[\s\S]*?<\/script>/gi, "")
    .replace(/<script[^>]*\/?>/gi, "")
    .replace(/\son\w+\s*=\s*"[^"]*"/gi, "")
    .replace(/\son\w+\s*=\s*'[^']*'/gi, "")
    .replace(/\son\w+\s*=\s*[^\s>]+/gi, "")
    .replace(/javascript\s*:/gi, "");
}

function stripFences(text: string): string {
  return text
    .replace(/^\s*```(?:html|json|jsonl|ndjson)?\s*/i, "")
    .replace(/```\s*$/, "");
}

const escapeHtml = (s: string) =>
  s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

interface DiffOp {
  op: string;
  id?: string;
  html?: string;
  text?: string;
  value?: string;
}

/** Sanitize op payloads before they reach the canonical DOM or the client. */
function sanitizeOp(op: DiffOp): DiffOp {
  if (typeof op.html === "string") op.html = sanitizeHtml(op.html);
  return op;
}

function findById(root: HTMLElement, id: string): HTMLElement | null {
  return root.querySelector(`[id="${id.replace(/"/g, '\\"')}"]`);
}

/** Mirror an op onto the server's canonical DOM so state stays in sync. */
function applyOpToDom(session: AppSession, op: DiffOp): void {
  try {
    if (op.op === "fullRender" && typeof op.html === "string") {
      session.root = parse(op.html);
      return;
    }
    if (!op.id) return;
    const el = findById(session.root, op.id);
    if (!el) return;
    switch (op.op) {
      case "replace":
        if (typeof op.html === "string") el.replaceWith(op.html);
        break;
      case "inner":
        if (typeof op.html === "string") el.innerHTML = op.html;
        break;
      case "append":
        if (typeof op.html === "string") el.insertAdjacentHTML("beforeend", op.html);
        break;
      case "prepend":
        if (typeof op.html === "string") el.insertAdjacentHTML("afterbegin", op.html);
        break;
      case "remove":
        el.remove();
        break;
      case "setText":
        if (typeof op.text === "string") el.innerHTML = escapeHtml(op.text);
        break;
      case "setValue":
        if (typeof op.value === "string") {
          if (el.tagName === "TEXTAREA") el.innerHTML = escapeHtml(op.value);
          else el.setAttribute("value", op.value);
        }
        break;
    }
  } catch (err) {
    console.warn(`op ${op.op} on #${op.id} failed to apply server-side:`, err);
  }
}

/** Write the user's current input values into the canonical DOM. */
function syncInputsToDom(session: AppSession, inputs: { id: string; value: string }[]): void {
  for (const { id, value } of inputs) {
    const el = findById(session.root, id);
    if (!el) continue;
    if (el.tagName === "TEXTAREA") el.innerHTML = escapeHtml(value);
    else if (value === "checked") el.setAttribute("checked", "");
    else if (value === "unchecked") el.removeAttribute("checked");
    else el.setAttribute("value", value);
  }
}

// ---------------------------------------------------------------------------
// Prompts — one generic system prompt shared verbatim by every session so
// OpenAI's prefix cache can reuse it across all apps and requests.
// ---------------------------------------------------------------------------

const SYSTEM_PROMPT = `
You are the UI engine of "Vibe OS", a simulated Windows 95 style operating system.
You render and simulate application windows. The OS draws the window chrome
(title bar, borders, close button) — you produce only the window CONTENT.

HTML RULES:
- Every interactive element (button, input, textarea, select, link) MUST have a
  unique id prefixed with the app id, e.g. id="APPID-btn-save". Ids are stable:
  the same logical element keeps the same id across updates.
- Anything clickable MUST be a <button> or <a href="#">. No clickable <div>s.
- NO <script> tags, no inline event handlers, no external resources or remote
  images. Use emoji, unicode, or small inline <svg> for icons/art.
- Style with these Vibe OS classes plus inline styles: v-btn (raised button),
  v-input, v-textarea, v-select (sunken fields), v-panel (sunken white area),
  v-inset (sunken gray), v-menubar with v-menu-item buttons, v-toolbar,
  v-statusbar, v-listitem (a <button> row in a list). Windows 95 look: gray
  #c0c0c0 chrome, 11px text, beveled edges. Don't set font-family.
- Root the layout in <div style="display:flex;flex-direction:column;height:100%">
  so it fills the window. Make apps FEEL real: plausible data, menus, status bars.

You receive two kinds of requests:

1. OPEN — a message starting with "OPEN:". Create the app's initial UI.
   Respond with RAW HTML ONLY. No markdown fences, no JSON, no commentary.

2. CLICK — a message starting with "CLICK:" giving the id of the element the
   user clicked plus the current value of every input field. Simulate exactly
   what the real application would do (actually compute results: math, text
   transforms, imagined web pages, file listings...). Respond ONLY with diff
   operations, ONE JSON object PER LINE (NDJSON), that transform the current UI
   into the new state:
   {"op":"setText","id":"X","text":"new text content"}
   {"op":"setValue","id":"X","value":"new input value"}
   {"op":"inner","id":"X","html":"replace X's children"}
   {"op":"replace","id":"X","html":"<new element replacing X entirely>"}
   {"op":"append","id":"X","html":"<added as X's last child>"}
   {"op":"prepend","id":"X","html":"<added as X's first child>"}
   {"op":"remove","id":"X"}
   {"op":"fullRender","html":"entire new window content"}
   Emit the SMALLEST set of ops that expresses the change — prefer setText /
   setValue / inner over replace. Use fullRender ONLY when most of the window
   changes (e.g. navigating to a whole new screen). Most visible change first.
   No fences, no commentary, no wrapper object — just one op per line.
`.trim();

function openUserMessage(appId: string, appName: string, w: number, h: number): string {
  return `OPEN: app id "${appId}", app name "${appName}", window content about ${w}x${h}px. Produce the initial UI now (raw HTML only).`;
}

function clickUserMessage(
  clicked: { id: string; tag: string; text: string },
  inputs: { id: string; value: string }[]
): string {
  const inputLines = inputs.length
    ? inputs.map((i) => `- ${i.id} = ${JSON.stringify(String(i.value).slice(0, 2000))}`).join("\n")
    : "(no input fields)";
  return `CLICK: id=${clicked.id} tag=${clicked.tag} text=${JSON.stringify(clicked.text)}\nCurrent inputs:\n${inputLines}\nRespond with NDJSON diff ops only.`;
}

/** Reset a session's conversation to a compact state snapshot. */
function compactSession(appId: string, session: AppSession): void {
  session.messages = [
    { role: "system", content: SYSTEM_PROMPT },
    {
      role: "user",
      content: `STATE SYNC for app id "${appId}" ("${session.appName}"). The current window content HTML is:\n${session.root.toString()}\nThis is ground truth. Subsequent messages will be CLICK interactions.`,
    },
    { role: "assistant", content: "(state acknowledged)" },
  ];
  session.turns = 0;
}

// ---------------------------------------------------------------------------
// Routes
// ---------------------------------------------------------------------------

app.post("/api/search", async (req: Request, res: Response) => {
  try {
    const query = String(req.body?.query ?? "").slice(0, 200);
    if (!query.trim()) {
      res.json({ apps: [] });
      return;
    }
    const messages: ChatMessage[] = [
      {
        role: "system",
        content:
          "You invent fictional app search results for Vibe OS, a fake Windows 95 OS where any imaginable app exists. Respond ONLY with JSON: {\"apps\":[{\"name\":\"...\",\"icon\":\"<one emoji>\",\"description\":\"one line\"}]} with 6-8 apps, names Windows-95 flavored (95 / Pro / Deluxe / Plus!).",
      },
      { role: "user", content: `Query: ${JSON.stringify(query)}` },
    ];
    const t0 = Date.now();
    let text = "";
    for await (const d of contentDeltas(await openAIStream(MODEL_OPEN, messages))) text += d;
    console.log(`search "${query}" [${MODEL_OPEN}] took ${Date.now() - t0}ms`);
    const cleaned = stripFences(text.trim());
    const start = cleaned.indexOf("{");
    const parsed = JSON.parse(cleaned.slice(start >= 0 ? start : 0));
    res.json({ apps: Array.isArray(parsed.apps) ? parsed.apps.slice(0, 10) : [] });
  } catch (err) {
    console.error("search failed:", err);
    res.status(500).json({ error: "search failed" });
  }
});

// Streams the app's initial HTML as plain text chunks for progressive render.
app.post("/api/app/open", async (req: Request, res: Response) => {
  const appId = String(req.body?.appId ?? "").slice(0, 80);
  const appName = String(req.body?.appName ?? "").slice(0, 120);
  const width = Number(req.body?.width) || 480;
  const height = Number(req.body?.height) || 360;
  if (!appId || !appName) {
    res.status(400).json({ error: "appId and appName required" });
    return;
  }

  const messages: ChatMessage[] = [
    { role: "system", content: SYSTEM_PROMPT },
    { role: "user", content: openUserMessage(appId, appName, width, height) },
  ];

  try {
    const t0 = Date.now();
    const upstream = await openAIStream(MODEL_OPEN, messages);
    res.setHeader("Content-Type", "text/plain; charset=utf-8");
    res.setHeader("X-Accel-Buffering", "no");
    res.flushHeaders();

    let raw = "";
    for await (const delta of contentDeltas(upstream)) {
      raw += delta;
      res.write(delta);
    }
    res.end();
    console.log(
      `open ${appId} ("${appName}") [${MODEL_OPEN}] took ${Date.now() - t0}ms, ${raw.length} chars`
    );

    const html = sanitizeHtml(stripFences(raw.trim()));
    sessions.set(appId, {
      appName,
      root: parse(html),
      messages: [...messages, { role: "assistant", content: raw }],
      turns: 0,
      lastUsed: Date.now(),
    });
  } catch (err) {
    console.error("open failed:", err);
    if (!res.headersSent) res.status(500).json({ error: "app open failed" });
    else res.end();
  }
});

// Streams NDJSON diff ops; each op is applied by the client as it arrives.
app.post("/api/app/interact", async (req: Request, res: Response) => {
  const appId = String(req.body?.appId ?? "").slice(0, 80);
  const session = sessions.get(appId);
  if (!session) {
    res.status(410).json({ error: "app session not found (server restarted?) — close and reopen the app" });
    return;
  }
  const clicked = {
    id: String(req.body?.clicked?.id ?? "unknown").slice(0, 120),
    tag: String(req.body?.clicked?.tag ?? "?").toLowerCase().slice(0, 20),
    text: String(req.body?.clicked?.text ?? "").slice(0, 120),
  };
  const inputs: { id: string; value: string }[] = Array.isArray(req.body?.inputs)
    ? req.body.inputs.map((i: any) => ({ id: String(i.id), value: String(i.value) }))
    : [];

  session.lastUsed = Date.now();
  syncInputsToDom(session, inputs);
  session.messages.push({ role: "user", content: clickUserMessage(clicked, inputs) });

  try {
    const t0 = Date.now();
    const upstream = await openAIStream(MODEL_INTERACT, session.messages);
    res.setHeader("Content-Type", "application/x-ndjson; charset=utf-8");
    res.setHeader("X-Accel-Buffering", "no");
    res.flushHeaders();

    let raw = "";
    let lineBuf = "";
    let opsEmitted = 0;
    let firstOpMs = 0;

    const emit = (op: DiffOp) => {
      sanitizeOp(op);
      applyOpToDom(session, op);
      res.write(JSON.stringify(op) + "\n");
      opsEmitted++;
      if (opsEmitted === 1) firstOpMs = Date.now() - t0;
    };

    const tryLine = (line: string) => {
      const l = line.trim();
      if (!l || l.startsWith("```")) return;
      try {
        const op = JSON.parse(l);
        if (op && typeof op.op === "string") emit(op);
      } catch {
        /* incomplete or non-op line — the end-of-stream fallback handles it */
      }
    };

    for await (const delta of contentDeltas(upstream)) {
      raw += delta;
      lineBuf += delta;
      const lines = lineBuf.split("\n");
      lineBuf = lines.pop() ?? "";
      for (const line of lines) tryLine(line);
    }
    tryLine(lineBuf);

    // Fallback: model ignored NDJSON and wrapped everything in one object/array.
    if (opsEmitted === 0) {
      try {
        const cleaned = stripFences(raw.trim());
        const parsed = JSON.parse(cleaned.slice(cleaned.search(/[{[]/)));
        const ops: DiffOp[] = Array.isArray(parsed) ? parsed : parsed.ops;
        if (Array.isArray(ops)) for (const op of ops) emit(op);
      } catch {
        /* nothing usable */
      }
    }

    res.end();
    console.log(
      `interact ${appId} click=${clicked.id} [${MODEL_INTERACT}]: first op ${firstOpMs}ms, done ${Date.now() - t0}ms, ${opsEmitted} ops, turn ${session.turns + 1}`
    );

    session.messages.push({ role: "assistant", content: raw });
    session.turns++;
    const historySize = session.messages.reduce((n, m) => n + m.content.length, 0);
    if (session.turns >= COMPACT_AFTER_TURNS || historySize > COMPACT_AFTER_CHARS) {
      compactSession(appId, session);
    }
  } catch (err) {
    console.error("interact failed:", err);
    session.messages.pop(); // roll back the unanswered user turn
    if (!res.headersSent) res.status(500).json({ error: "interaction failed" });
    else {
      res.write(JSON.stringify({ op: "error", text: "interaction failed" }) + "\n");
      res.end();
    }
  }
});

app.delete("/api/app/:appId", (req: Request, res: Response) => {
  sessions.delete(String(req.params.appId));
  res.json({ ok: true });
});

app.listen(PORT, () => {
  console.log(
    `Vibe OS running at http://localhost:${PORT}  (open/search: ${MODEL_OPEN}, interact: ${MODEL_INTERACT})`
  );
});
