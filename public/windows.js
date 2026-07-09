/* ============================================================
   Vibe OS — window manager
   Draggable, resizable, focusable Win95 windows + taskbar sync.
   ============================================================ */

const WM = (() => {
  const windows = new Map(); // id -> record
  let zCounter = 100;
  let spawnOffset = 0;

  const layer = () => document.getElementById("windows-layer");
  const taskbarWins = () => document.getElementById("taskbar-windows");

  function focusWindow(id) {
    for (const [wid, rec] of windows) {
      const focused = wid === id;
      rec.el.classList.toggle("focused", focused);
      rec.taskBtn.classList.toggle("active", focused && !rec.el.classList.contains("minimized"));
      if (focused) rec.el.style.zIndex = String(++zCounter);
    }
  }

  function topVisibleWindow() {
    let best = null, bestZ = -1;
    for (const rec of windows.values()) {
      if (rec.el.classList.contains("minimized")) continue;
      const z = Number(rec.el.style.zIndex) || 0;
      if (z > bestZ) { bestZ = z; best = rec; }
    }
    return best;
  }

  function createWindow(opts) {
    const { id, title, icon = "🗔", width = 480, height = 360, onClose } = opts;

    const el = document.createElement("div");
    el.className = "win";
    el.dataset.winId = id;
    el.style.width = width + "px";
    el.style.height = height + "px";

    const area = layer().getBoundingClientRect();
    const x = Math.max(4, Math.min(30 + spawnOffset * 28, area.width - width - 8));
    const y = Math.max(4, Math.min(24 + spawnOffset * 24, area.height - height - 8));
    spawnOffset = (spawnOffset + 1) % 8;
    el.style.left = x + "px";
    el.style.top = y + "px";

    el.innerHTML = `
      <div class="win-titlebar">
        <div class="win-title"><span class="win-title-icon">${icon}</span><span class="win-title-text"></span></div>
        <div class="win-controls">
          <button class="v-btn wc-min" title="Minimize">&#9472;</button>
          <button class="v-btn wc-max" title="Maximize">&#9633;</button>
          <button class="v-btn wc-close" title="Close">&#10005;</button>
        </div>
      </div>
      <div class="win-body">
        <div class="win-content"></div>
        <div class="win-loading hidden">
          <div class="win-loading-box bevel-out">
            <span class="win-loading-hour">⏳</span>
            <span class="win-loading-text">Vibing...</span>
          </div>
        </div>
        <div class="win-resizer"></div>
      </div>`;
    el.querySelector(".win-title-text").textContent = title;
    layer().appendChild(el);

    // Taskbar button
    const taskBtn = document.createElement("button");
    taskBtn.className = "v-btn task-btn";
    taskBtn.innerHTML = `<span class="tb-icon">${icon}</span><span class="tb-label"></span>`;
    taskBtn.querySelector(".tb-label").textContent = title;
    taskbarWins().appendChild(taskBtn);

    const rec = { id, el, taskBtn, title, icon, onClose };
    windows.set(id, rec);

    // --- events ---
    el.addEventListener("pointerdown", () => focusWindow(id));

    taskBtn.addEventListener("click", () => {
      const minimized = el.classList.contains("minimized");
      const isTop = topVisibleWindow()?.id === id;
      if (minimized) {
        el.classList.remove("minimized");
        focusWindow(id);
      } else if (isTop && el.classList.contains("focused")) {
        el.classList.add("minimized");
        taskBtn.classList.remove("active");
      } else {
        focusWindow(id);
      }
    });

    el.querySelector(".wc-min").addEventListener("click", (e) => {
      e.stopPropagation();
      el.classList.add("minimized");
      taskBtn.classList.remove("active");
    });
    el.querySelector(".wc-max").addEventListener("click", (e) => {
      e.stopPropagation();
      el.classList.toggle("maximized");
      focusWindow(id);
    });
    el.querySelector(".wc-close").addEventListener("click", (e) => {
      e.stopPropagation();
      closeWindow(id);
    });

    // Dragging by titlebar
    const titlebar = el.querySelector(".win-titlebar");
    titlebar.addEventListener("pointerdown", (e) => {
      if (e.target.closest(".win-controls") || el.classList.contains("maximized")) return;
      e.preventDefault();
      const startX = e.clientX, startY = e.clientY;
      const origL = el.offsetLeft, origT = el.offsetTop;
      const move = (ev) => {
        el.style.left = origL + (ev.clientX - startX) + "px";
        el.style.top = Math.max(0, origT + (ev.clientY - startY)) + "px";
      };
      const up = () => {
        window.removeEventListener("pointermove", move);
        window.removeEventListener("pointerup", up);
      };
      window.addEventListener("pointermove", move);
      window.addEventListener("pointerup", up);
    });
    titlebar.addEventListener("dblclick", (e) => {
      if (e.target.closest(".win-controls")) return;
      el.classList.toggle("maximized");
    });

    // Resizing
    el.querySelector(".win-resizer").addEventListener("pointerdown", (e) => {
      if (el.classList.contains("maximized")) return;
      e.preventDefault();
      e.stopPropagation();
      const startX = e.clientX, startY = e.clientY;
      const origW = el.offsetWidth, origH = el.offsetHeight;
      const move = (ev) => {
        el.style.width = Math.max(220, origW + (ev.clientX - startX)) + "px";
        el.style.height = Math.max(120, origH + (ev.clientY - startY)) + "px";
      };
      const up = () => {
        window.removeEventListener("pointermove", move);
        window.removeEventListener("pointerup", up);
      };
      window.addEventListener("pointermove", move);
      window.addEventListener("pointerup", up);
    });

    focusWindow(id);
    return rec;
  }

  function closeWindow(id) {
    const rec = windows.get(id);
    if (!rec) return;
    rec.el.remove();
    rec.taskBtn.remove();
    windows.delete(id);
    if (rec.onClose) rec.onClose();
    const top = topVisibleWindow();
    if (top) focusWindow(top.id);
  }

  function setContent(id, html) {
    const rec = windows.get(id);
    if (rec) rec.el.querySelector(".win-content").innerHTML = html;
  }

  function getContentEl(id) {
    return windows.get(id)?.el.querySelector(".win-content") ?? null;
  }

  function setLoading(id, loading, text) {
    const rec = windows.get(id);
    if (!rec) return;
    const overlay = rec.el.querySelector(".win-loading");
    overlay.classList.toggle("hidden", !loading);
    if (text) overlay.querySelector(".win-loading-text").textContent = text;
  }

  function contentSize(id) {
    const el = getContentEl(id);
    return el ? { width: el.clientWidth, height: el.clientHeight } : { width: 480, height: 360 };
  }

  /** Lightweight thinking state: wait cursor + title hourglass, no overlay. */
  function setBusy(id, busy) {
    const rec = windows.get(id);
    if (rec) rec.el.classList.toggle("win-busy", busy);
  }

  return { createWindow, closeWindow, setContent, getContentEl, setLoading, setBusy, contentSize, focusWindow };
})();
