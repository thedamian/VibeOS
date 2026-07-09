/* ============================================================
   Vibe OS — app engine (diff edition)
   The server owns each app's state and conversation. On a click
   we send ONLY the clicked element id + current input values;
   the LLM streams back NDJSON diff ops which we apply to the
   DOM as they arrive.
   ============================================================ */

const Apps = (() => {
  let appCounter = 0;
  const appState = new Map(); // appId -> { name, busy }

  const LOADING_LINES = [
    "Vibing...",
    "Imagining pixels...",
    "Consulting the mainframe...",
    "Reticulating splines...",
    "Downloading more RAM...",
    "Asking the vibes...",
  ];
  const randLine = () => LOADING_LINES[Math.floor(Math.random() * LOADING_LINES.length)];

  function slug(name) {
    return name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 24) || "app";
  }

  /* Client-side mirror of the server sanitizer — applied again before any
     LLM HTML touches the DOM (including partial streamed HTML). */
  function sanitize(html) {
    return html
      .replace(/<script[\s\S]*?<\/script>/gi, "")
      .replace(/<script[^>]*\/?>/gi, "")
      .replace(/\son\w+\s*=\s*"[^"]*"/gi, "")
      .replace(/\son\w+\s*=\s*'[^']*'/gi, "")
      .replace(/\son\w+\s*=\s*[^\s>]+/gi, "")
      .replace(/javascript\s*:/gi, "");
  }

  function stripFences(text) {
    return text.replace(/^\s*```(?:html|json|jsonl|ndjson)?\s*/i, "").replace(/```\s*$/, "");
  }

  async function post(url, payload) {
    const res = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    if (!res.ok) {
      let msg = `Server error ${res.status}`;
      try { msg = (await res.json()).error || msg; } catch {}
      const err = new Error(msg);
      err.status = res.status;
      throw err;
    }
    return res;
  }

  function showError(appId, msg) {
    const el = WM.getContentEl(appId);
    if (!el) return;
    const box = document.createElement("div");
    box.className = "win-error";
    box.innerHTML = `<b>⚠ Vibe OS</b><br>${msg}<br><br>`;
    const btn = document.createElement("button");
    btn.className = "v-btn";
    btn.textContent = "OK";
    btn.addEventListener("click", () => box.remove());
    box.appendChild(btn);
    el.prepend(box);
  }

  /** Gather every input/textarea/select (with an id) inside this app's window. */
  function collectInputs(appId) {
    const el = WM.getContentEl(appId);
    if (!el) return [];
    const out = [];
    el.querySelectorAll("input[id], textarea[id], select[id]").forEach((n) => {
      let value;
      if (n.type === "checkbox" || n.type === "radio") value = n.checked ? "checked" : "unchecked";
      else value = n.value;
      out.push({ id: n.id, value: String(value) });
    });
    return out;
  }

  /* ---------------- diff op application ---------------- */

  function applyOp(appId, op) {
    const content = WM.getContentEl(appId);
    if (!content) return;
    if (op.op === "fullRender" && typeof op.html === "string") {
      content.innerHTML = sanitize(op.html);
      return;
    }
    if (op.op === "error") {
      showError(appId, "That click confused the machine spirits. Try again.");
      return;
    }
    if (!op.id) return;
    const el = content.querySelector(`[id="${CSS.escape(op.id)}"]`) || document.getElementById(op.id);
    if (!el || !content.contains(el)) return;
    switch (op.op) {
      case "replace":
        if (typeof op.html === "string") el.outerHTML = sanitize(op.html);
        break;
      case "inner":
        if (typeof op.html === "string") el.innerHTML = sanitize(op.html);
        break;
      case "append":
        if (typeof op.html === "string") el.insertAdjacentHTML("beforeend", sanitize(op.html));
        break;
      case "prepend":
        if (typeof op.html === "string") el.insertAdjacentHTML("afterbegin", sanitize(op.html));
        break;
      case "remove":
        el.remove();
        break;
      case "setText":
        if (typeof op.text === "string") el.textContent = op.text;
        break;
      case "setValue":
        if (typeof op.value === "string") {
          if ("value" in el) el.value = op.value;
          else el.setAttribute("value", op.value);
        }
        break;
    }
  }

  /* ---------------- open (streamed progressive render) ---------------- */

  async function openLLMApp(name, icon = "🗔", width = 500, height = 380) {
    const appId = `app-${slug(name)}-${++appCounter}`;
    WM.createWindow({
      id: appId, title: name, icon, width, height,
      onClose: () => {
        appState.delete(appId);
        fetch(`/api/app/${appId}`, { method: "DELETE" }).catch(() => {});
      },
    });
    appState.set(appId, { name, busy: false });
    WM.setLoading(appId, true, randLine());

    try {
      const size = WM.contentSize(appId);
      const res = await post("/api/app/open", {
        appId, appName: name, width: size.width, height: size.height,
      });

      // Progressive render: paint the HTML as it streams in, old-web style.
      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let acc = "";
      let firstChunk = true;
      let renderQueued = false;

      const render = () => {
        renderQueued = false;
        const content = WM.getContentEl(appId);
        if (content) content.innerHTML = sanitize(stripFences(acc));
      };

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        acc += decoder.decode(value, { stream: true });
        if (firstChunk) {
          firstChunk = false;
          WM.setLoading(appId, false);
        }
        if (!renderQueued) {
          renderQueued = true;
          setTimeout(render, 80);
        }
      }
      render();
      if (!acc.trim()) throw new Error("empty response");
      wireApp(appId);
    } catch (err) {
      showError(appId, "This application failed to start. The vibes were off. Try again.");
      console.error(err);
    } finally {
      WM.setLoading(appId, false);
    }
  }

  /* ---------------- interact (streamed diff ops) ---------------- */

  async function interact(appId, clickedEl) {
    const state = appState.get(appId);
    if (!state || state.busy) return;
    state.busy = true;
    WM.setBusy(appId, true);

    const clicked = {
      id: clickedEl.id,
      tag: clickedEl.tagName,
      text: (clickedEl.textContent || clickedEl.value || "").trim().slice(0, 120),
    };

    try {
      const res = await post("/api/app/interact", {
        appId, clicked, inputs: collectInputs(appId),
      });

      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buf = "";
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buf += decoder.decode(value, { stream: true });
        const lines = buf.split("\n");
        buf = lines.pop() ?? "";
        for (const line of lines) {
          if (!line.trim()) continue;
          try { applyOp(appId, JSON.parse(line)); } catch {}
        }
      }
      if (buf.trim()) {
        try { applyOp(appId, JSON.parse(buf)); } catch {}
      }
    } catch (err) {
      if (err.status === 410) {
        showError(appId, "This app's memory was lost (server restarted). Close and reopen it.");
      } else {
        showError(appId, "That click confused the machine spirits. Try again.");
      }
      console.error(err);
    } finally {
      const s = appState.get(appId);
      if (s) s.busy = false;
      WM.setBusy(appId, false);
    }
  }

  /** Attach interaction listeners to an LLM app's content area. */
  function wireApp(appId) {
    const el = WM.getContentEl(appId);
    if (!el || el.dataset.wired) return;
    el.dataset.wired = "1";

    el.addEventListener("click", (e) => {
      const target = e.target.closest("button[id], a[id], [role='button'][id]");
      if (!target || !el.contains(target)) return;
      e.preventDefault();
      VibeSound.click();
      interact(appId, target);
    });

    // Enter inside a text field counts as an interaction on that field
    el.addEventListener("keydown", (e) => {
      if (e.key !== "Enter") return;
      const t = e.target;
      if (t.matches("input[id]") && t.type !== "checkbox" && t.type !== "radio") {
        e.preventDefault();
        interact(appId, t);
      }
    });
  }

  /* ==========================================================
     APP SEARCH — the built-in launcher with 800ms debounce.
     ========================================================== */
  function openAppSearch() {
    const appId = `app-search-${++appCounter}`;
    WM.createWindow({ id: appId, title: "App Search", icon: "🔎", width: 380, height: 420 });
    const el = WM.getContentEl(appId);

    el.innerHTML = `
      <div style="display:flex;flex-direction:column;height:100%;gap:6px;padding:8px;background:#c0c0c0">
        <div style="display:flex;gap:6px;align-items:center">
          <span style="font-size:18px">🔎</span>
          <input id="${appId}-query" class="v-input" style="flex:1" type="text"
                 placeholder="Type anything... any app you can imagine exists" autocomplete="off">
        </div>
        <div id="${appId}-status" style="padding:0 2px;color:#333">Search for any application you can dream of.</div>
        <div id="${appId}-results" class="v-panel" style="flex:1;padding:2px"></div>
      </div>`;

    const input = el.querySelector(`#${CSS.escape(appId + "-query")}`);
    const status = el.querySelector(`#${CSS.escape(appId + "-status")}`);
    const results = el.querySelector(`#${CSS.escape(appId + "-results")}`);
    let timer = null;
    let seq = 0;

    input.focus();
    input.addEventListener("input", () => {
      clearTimeout(timer);
      const q = input.value.trim();
      if (!q) {
        results.innerHTML = "";
        status.textContent = "Search for any application you can dream of.";
        return;
      }
      status.textContent = "Waiting for you to stop typing...";
      timer = setTimeout(() => search(q), 800);
    });

    async function search(q) {
      const mySeq = ++seq;
      status.textContent = `Imagining apps for "${q}"...`;
      results.innerHTML = `<div style="padding:8px">⏳ Searching the infinite software library...</div>`;
      try {
        const data = await (await post("/api/search", { query: q })).json();
        if (mySeq !== seq) return; // stale response
        results.innerHTML = "";
        const apps = data.apps || [];
        status.textContent = `${apps.length} application(s) found`;
        apps.forEach((app, i) => {
          const btn = document.createElement("button");
          btn.className = "v-listitem";
          btn.id = `${appId}-result-${i}`;
          const icon = document.createElement("span");
          icon.style.fontSize = "18px";
          icon.textContent = app.icon || "🗔";
          const txt = document.createElement("span");
          const nameEl = document.createElement("div");
          nameEl.innerHTML = `<b></b>`;
          nameEl.querySelector("b").textContent = app.name;
          const descEl = document.createElement("div");
          descEl.className = "appsearch-result-desc";
          descEl.textContent = app.description || "";
          txt.appendChild(nameEl);
          txt.appendChild(descEl);
          btn.appendChild(icon);
          btn.appendChild(txt);
          btn.addEventListener("click", () => {
            VibeSound.ding();
            openLLMApp(app.name, app.icon || "🗔");
          });
          results.appendChild(btn);
        });
        if (!apps.length) results.innerHTML = `<div style="padding:8px">No applications imagined. Try different words.</div>`;
      } catch (err) {
        if (mySeq !== seq) return;
        status.textContent = "Search failed.";
        results.innerHTML = `<div style="padding:8px">⚠ The imagination server hiccuped. Keep typing to retry.</div>`;
        console.error(err);
      }
    }
  }

  return { openLLMApp, openAppSearch };
})();
