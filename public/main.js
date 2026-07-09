/* ============================================================
   Vibe OS — boot sequence, desktop, start menu, taskbar clock
   ============================================================ */

(() => {
  const $ = (id) => document.getElementById(id);

  /* ---------------- Start menu / desktop app list ---------------- */
  const START_APPS = [
    { name: "My Computer",       icon: "💻" },
    { name: "Notepad",           icon: "📝" },
    { name: "Calculator",        icon: "🧮" },
    { name: "Internet Explorer", icon: "🌐" },
    { name: "Paint",             icon: "🎨" },
    { name: "App Search",        icon: "🔎", builtin: "search" },
    { name: "Settings",          icon: "⚙️" },
  ];

  const DESKTOP_ICONS = [
    { name: "My Computer",       icon: "💻" },
    { name: "Recycle Bin",       icon: "🗑️" },
    { name: "Internet Explorer", icon: "🌐" },
    { name: "App Search",        icon: "🔎", builtin: "search" },
  ];

  function launch(app) {
    if (app.builtin === "search") Apps.openAppSearch();
    else Apps.openLLMApp(app.name, app.icon);
  }

  /* ---------------- Boot sequence ---------------- */
  const BIOS_LINES = [
    "VibeBIOS (C) 1995 Vibe Megatrends, Inc.",
    "",
    "CPU : Imagination(tm) 486DX4 @ 100MHz",
    "Memory Test :  16384K OK",
    "",
    "Detecting IDE drives ...",
    "  Primary Master   : VIBE-DRIVE 850MB",
    "  Primary Slave    : CD-ROM DREAM-2X",
    "",
    "Loading VIBE.SYS .............. OK",
    "Loading HIMEM.SYS ............. OK",
    "Loading LLM.DRV ............... OK",
    "",
    "Starting Vibe OS...",
  ];

  async function typeBios() {
    const pre = $("boot-bios-text");
    for (const line of BIOS_LINES) {
      pre.textContent += line + "\n";
      await new Promise((r) => setTimeout(r, line ? 120 : 60));
    }
    await new Promise((r) => setTimeout(r, 500));
  }

  function showSplash() {
    return new Promise((resolve) => {
      $("boot-bios").classList.add("hidden");
      $("boot-splash").classList.remove("hidden");
      VibeSound.startup();
      setTimeout(resolve, 5200);
    });
  }

  function showDesktop() {
    $("boot-screen").classList.add("hidden");
    $("desktop").classList.remove("hidden");
  }

  async function boot() {
    // Browsers require a user gesture before audio can play — hence "click to start".
    $("boot-bios").classList.add("hidden");
    $("boot-click").classList.remove("hidden");
    await new Promise((r) => $("boot-click").addEventListener("click", r, { once: true }));
    $("boot-click").classList.add("hidden");
    $("boot-bios").classList.remove("hidden");
    await typeBios();
    await showSplash();
    showDesktop();
  }

  /* ---------------- Start menu ---------------- */
  function buildStartMenu() {
    const holder = $("start-menu-items");
    START_APPS.forEach((app, i) => {
      if (i === START_APPS.length - 2) {
        const sep = document.createElement("div");
        sep.className = "sm-sep";
        holder.appendChild(sep);
      }
      const btn = document.createElement("button");
      btn.className = "sm-item";
      btn.id = `startmenu-${app.name.toLowerCase().replace(/[^a-z0-9]+/g, "-")}`;
      const ic = document.createElement("span");
      ic.className = "sm-icon";
      ic.textContent = app.icon;
      const label = document.createElement("span");
      label.textContent = app.name;
      btn.appendChild(ic);
      btn.appendChild(label);
      btn.addEventListener("click", () => {
        toggleStartMenu(false);
        VibeSound.click();
        launch(app);
      });
      holder.appendChild(btn);
    });
  }

  function toggleStartMenu(force) {
    const menu = $("start-menu");
    const show = force !== undefined ? force : menu.classList.contains("hidden");
    menu.classList.toggle("hidden", !show);
    $("start-button").classList.toggle("active", show);
  }

  /* ---------------- Desktop icons ---------------- */
  function buildDesktopIcons() {
    const holder = $("desktop-icons");
    DESKTOP_ICONS.forEach((app) => {
      const div = document.createElement("div");
      div.className = "desk-icon";
      div.tabIndex = 0;
      div.innerHTML = `<div class="desk-icon-img">${app.icon}</div><div class="desk-icon-label"></div>`;
      div.querySelector(".desk-icon-label").textContent = app.name;
      div.addEventListener("click", () => {
        document.querySelectorAll(".desk-icon.selected").forEach((d) => d.classList.remove("selected"));
        div.classList.add("selected");
      });
      div.addEventListener("dblclick", () => {
        VibeSound.click();
        launch(app);
      });
      holder.appendChild(div);
    });
  }

  /* ---------------- Clock ---------------- */
  function tickClock() {
    const d = new Date();
    let h = d.getHours();
    const ampm = h >= 12 ? "PM" : "AM";
    h = h % 12 || 12;
    const m = String(d.getMinutes()).padStart(2, "0");
    $("tray-clock").textContent = `${h}:${m} ${ampm}`;
  }

  /* ---------------- Wire it up ---------------- */
  document.addEventListener("DOMContentLoaded", () => {
    buildStartMenu();
    buildDesktopIcons();
    tickClock();
    setInterval(tickClock, 5000);

    $("start-button").addEventListener("click", (e) => {
      e.stopPropagation();
      VibeSound.click();
      toggleStartMenu();
    });

    // Click anywhere else closes the start menu / deselects icons
    document.addEventListener("pointerdown", (e) => {
      if (!e.target.closest("#start-menu") && !e.target.closest("#start-button")) {
        toggleStartMenu(false);
      }
      if (!e.target.closest(".desk-icon")) {
        document.querySelectorAll(".desk-icon.selected").forEach((d) => d.classList.remove("selected"));
      }
    });

    $("tray-speaker").addEventListener("click", () => VibeSound.ding());

    boot();
  });
})();
