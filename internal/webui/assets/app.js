/* fnOS 对象存储管理控制台。
   刻意使用原生 JS：无构建步骤、不依赖 CDN，可嵌入 fnOS 桌面
   iframe 运行，也支持离线使用。所有服务端数据在写入 DOM 前均已转义。 
   该项目使用古法编程历经33天，上线1.0版本
   起初只用于自己的博客，可预览 https://www.demo-bucket.site/post/104 该文章内，就是采用的当前项目构建的*/
(() => {
  "use strict";

  const app = document.getElementById("app");
  const boot = document.getElementById("boot");
  const pageEl = () => document.getElementById("page");
  const modalRoot = document.getElementById("modal-root");
  const toastRoot = document.getElementById("toast-root");

  const state = {
    session: null,
    route: "overview",
    buckets: [],
    keys: [],
    overview: null,
    settings: null,
    activity: [],
    revealedSecrets: new Set(),
    connectTab: "aws",
    // 客户端示例默认只展示占位符，避免真实 Secret Key 直接出现在页面/截图里。
    connectReveal: false,
    // Dismissal must survive new tabs and fnOS desktop sessions; sessionStorage
    // made the warning reappear every time the console was reopened.
    bannerDismissed: localStorage.getItem("fnos-oss-banner-dismissed") === "1",
    restore: null,
    prefixFilter: "",
    objects: [],
    preview: null,
  };

  // ------------------------------------------------------------- utilities
  const apiUrl = (p) => new URL(String(p).replace(/^\/+/, ""), document.baseURI).toString();
  // Feedback lives on the project page so the console never embeds a third-party
  // comment widget (fnOS WebView blocks most iframes and comment sites need login).
  const FEEDBACK_URL = "https://www.infowe.site/projects/11#comment-616";

  async function api(path, opts = {}) {
    const init = { ...opts, headers: { ...(opts.headers || {}) } };
    if (init.body && !(init.body instanceof FormData)) {
      init.headers["Content-Type"] = "application/json";
      if (typeof init.body !== "string") init.body = JSON.stringify(init.body);
    }
    const res = await fetch(apiUrl(path), init);
    let data = null;
    const text = await res.text();
    if (text) {
      try { data = JSON.parse(text); } catch { data = { raw: text }; }
    }
    if (!res.ok) {
      const err = new Error((data && (data.error || data.message)) || `请求失败（HTTP ${res.status}）`);
      err.status = res.status;
      err.data = data;
      throw err;
    }
    return data;
  }

  const esc = (v) => String(v == null ? "" : v)
    .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;").replace(/'/g, "&#39;");

  const enc = encodeURIComponent;

  function fmtBytes(n) {
    n = Number(n) || 0;
    if (n < 1024) return `${n} B`;
    const units = ["KB", "MB", "GB", "TB", "PB"];
    let v = n / 1024, i = 0;
    while (v >= 1024 && i < units.length - 1) { v /= 1024; i++; }
    return `${v >= 100 ? v.toFixed(0) : v >= 10 ? v.toFixed(1) : v.toFixed(2)} ${units[i]}`;
  }
  const fmtNum = (n) => (Number(n) || 0).toLocaleString("zh-CN");
  function fmtDate(v) {
    if (!v) return "—";
    const d = new Date(v);
    if (isNaN(d)) return "—";
    return d.toLocaleString("zh-CN", { year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" });
  }
  function fmtAgo(v) {
    if (!v) return "—";
    const s = Math.max(0, (Date.now() - new Date(v).getTime()) / 1000);
    if (s < 60) return "刚刚";
    if (s < 3600) return `${Math.floor(s / 60)} 分钟前`;
    if (s < 86400) return `${Math.floor(s / 3600)} 小时前`;
    return `${Math.floor(s / 86400)} 天前`;
  }
  function fmtUptime(sec) {
    sec = Number(sec) || 0;
    const d = Math.floor(sec / 86400), h = Math.floor((sec % 86400) / 3600), m = Math.floor((sec % 3600) / 60);
    if (d) return `${d} 天 ${h} 小时`;
    if (h) return `${h} 小时 ${m} 分`;
    return `${m} 分钟`;
  }
  function fmtMs(v) {
    if (v === undefined || v === null) return "—";
    const n = Number(v) || 0;
    return n > 0 ? `${Math.round(n / 1e6)} ms` : "<1 ms";
  }
  const q = (s) => new URLSearchParams(s);

  // Types the console can render inline. Kept in sync with previewableTypes
  // in internal/admin/admin.go: anything else downloads instead of rendering,
  // so an uploaded HTML page can never run in the console's origin.
  const PREVIEW_IMAGE_CT = /^image\/(png|jpe?g|gif|webp|avif|bmp|svg\+xml)$/;
  const PREVIEW_VIDEO_CT = /^video\/(mp4|webm|ogg)$/;

  function previewKind(o) {
    const ct = String((o && o.contentType) || "").split(";")[0].trim().toLowerCase();
    if (PREVIEW_IMAGE_CT.test(ct)) return "image";
    if (PREVIEW_VIDEO_CT.test(ct)) return "video";
    if (ct === "application/pdf") return "pdf";
    return "";
  }

  const HEIC_EXT = new Set(["heic", "heif"]);

  function fileExtension(key) {
    const name = String(key || "").split("/").pop() || "";
    const dot = name.lastIndexOf(".");
    return dot > 0 ? name.slice(dot + 1).toLowerCase() : "";
  }

  // HEIC cannot be decoded by Chrome/Edge/Firefox, and Windows uploads usually
  // arrive as application/octet-stream, so detect it by extension too. It is
  // clickable but opens an explanation instead of a broken <img>.
  function heicObject(o) {
    const ct = String((o && o.contentType) || "").split(";")[0].trim().toLowerCase();
    return ct === "image/heic" || ct === "image/heif" || HEIC_EXT.has(fileExtension(o && o.key));
  }

  function canPreview(o) {
    return !!previewKind(o) || heicObject(o);
  }

  // ------------------------------------------------------------- icons
  const ICONS = {
    overview: '<rect x="3" y="3" width="7" height="7" rx="1.5"/><rect x="14" y="3" width="7" height="7" rx="1.5"/><rect x="3" y="14" width="7" height="7" rx="1.5"/><rect x="14" y="14" width="7" height="7" rx="1.5"/>',
    bucket: '<path d="M4 7h16l-1.6 12.2a2 2 0 0 1-2 1.8H7.6a2 2 0 0 1-2-1.8L4 7Z"/><path d="M8 7V5a4 4 0 0 1 8 0v2"/><path d="M4 11h16"/>',
    key: '<circle cx="8" cy="15" r="4"/><path d="m11 12 9-9"/><path d="m17 6 3 3"/><path d="m14 9 2 2"/>',
    plug: '<path d="M9 2v6M15 2v6"/><path d="M6 8h12v3a6 6 0 0 1-6 6 6 6 0 0 1-6-6V8Z"/><path d="M12 17v5"/>',
    shield: '<path d="M12 3 5 6v6c0 4.4 3 7.7 7 9 4-1.3 7-4.6 7-9V6l-7-3Z"/><path d="m9.5 12 1.8 1.8L15 10"/>',
    settings: '<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.9l.1.1-2.8 2.8-.1-.1a1.7 1.7 0 0 0-1.9-.3 1.7 1.7 0 0 0-1 1.5V21h-4v-.1a1.7 1.7 0 0 0-1-1.5 1.7 1.7 0 0 0-1.9.3l-.1.1L4.2 17l.1-.1a1.7 1.7 0 0 0 .3-1.9 1.7 1.7 0 0 0-1.5-1H3v-4h.1a1.7 1.7 0 0 0 1.5-1 1.7 1.7 0 0 0-.3-1.9L4.2 7 7 4.2l.1.1a1.7 1.7 0 0 0 1.9.3 1.7 1.7 0 0 0 1-1.5V3h4v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.9-.3l.1-.1L19.8 7l-.1.1a1.7 1.7 0 0 0-.3 1.9 1.7 1.7 0 0 0 1.5 1H21v4h-.1a1.7 1.7 0 0 0-1.5 1Z"/>',
    plus: '<path d="M12 5v14M5 12h14"/>',
    refresh: '<path d="M20 11a8 8 0 1 0-2.3 5.7"/><path d="M20 4v7h-7"/>',
    trash: '<path d="M4 7h16"/><path d="M9 7V5a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2"/><path d="m6 7 1 13a1 1 0 0 0 1 .9h8a1 1 0 0 0 1-.9l1-13"/><path d="M10 11v6M14 11v6"/>',
    download: '<path d="M12 3v12"/><path d="m7 10 5 5 5-5"/><path d="M4 21h16"/>',
    archive: '<rect x="3" y="4" width="18" height="4" rx="1"/><path d="M5 8v11a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1V8"/><path d="M10 12h4"/>',
    upload: '<path d="M12 21V9"/><path d="m7 14 5-5 5 5"/><path d="M4 3h16"/>',
    copy: '<rect x="9" y="9" width="12" height="12" rx="2"/><path d="M5 15H4a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1h10a1 1 0 0 1 1 1v1"/>',
    eye: '<path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12Z"/><circle cx="12" cy="12" r="3"/>',
    eyeoff: '<path d="m3 3 18 18"/><path d="M10.6 5.2A10.9 10.9 0 0 1 12 5c6.5 0 10 7 10 7a17 17 0 0 1-3 3.8"/><path d="M6.1 6.1C3.4 8 2 12 2 12s3.5 7 10 7a10 10 0 0 0 4.3-1"/><path d="M9.9 9.9a3 3 0 0 0 4.2 4.2"/>',
    external: '<path d="M14 4h6v6"/><path d="M20 4 10 14"/><path d="M20 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1h5"/>',
    back: '<path d="M19 12H5"/><path d="m11 18-6-6 6-6"/>',
    next: '<path d="M5 12h14"/><path d="m13 6 6 6-6 6"/>',
    database: '<ellipse cx="12" cy="5" rx="8" ry="3"/><path d="M4 5v14c0 1.7 3.6 3 8 3s8-1.3 8-3V5"/><path d="M4 12c0 1.7 3.6 3 8 3s8-1.3 8-3"/>',
    disk: '<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M7 4v6h10V4"/><path d="M7 16h.01M11 16h6"/>',
    activity: '<path d="M3 12h4l2.5-7 5 14L17 12h4"/>',
    clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
    search: '<circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/>',
    folder: '<path d="M3 6a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V6Z"/>',
    file: '<path d="M14 3H6a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V9Z"/><path d="M14 3v6h6"/>',
    close: '<path d="M6 6l12 12M18 6 6 18"/>',
    check: '<path d="m4 12 5 5L20 6"/>',
    alert: '<path d="M12 3 2.5 20h19L12 3Z"/><path d="M12 9v5"/><path d="M12 17h.01"/>',
    lock: '<rect x="4" y="10" width="16" height="11" rx="2"/><path d="M8 10V7a4 4 0 0 1 8 0v3"/>',
    sun: '<circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/>',
    moon: '<path d="M20 14.5A8 8 0 0 1 9.5 4 8.5 8.5 0 1 0 20 14.5Z"/>',
    info: '<circle cx="12" cy="12" r="9"/><path d="M12 11v5"/><path d="M12 8h.01"/>',
    network: '<rect x="9" y="2" width="6" height="6" rx="1"/><rect x="3" y="16" width="6" height="6" rx="1"/><rect x="15" y="16" width="6" height="6" rx="1"/><path d="M12 8v4M6 16v-2h12v2"/>',
    terminal: '<rect x="3" y="4" width="18" height="16" rx="2"/><path d="m7 9 3 3-3 3"/><path d="M13 15h4"/>',
    book: '<path d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20"/><path d="M6.5 2H20v20H6.5A2.5 2.5 0 0 1 4 19.5v-15A2.5 2.5 0 0 1 6.5 2Z"/>',
    feedback: '<path d="M20 15a3 3 0 0 1-3 3H8l-5 3V6a3 3 0 0 1 3-3h11a3 3 0 0 1 3 3v9Z"/><path d="M8 9h8M8 13h5"/>',
    server: '<rect x="3" y="4" width="18" height="6" rx="2"/><rect x="3" y="14" width="18" height="6" rx="2"/><path d="M7 7h.01M7 17h.01"/>',
    link: '<path d="M10 13a5 5 0 0 0 7.1 0l2-2a5 5 0 0 0-7.1-7.1l-1 1"/><path d="M14 11a5 5 0 0 0-7.1 0l-2 2a5 5 0 0 0 7.1 7.1l1-1"/>',
    share: '<circle cx="18" cy="5" r="3"/><circle cx="6" cy="12" r="3"/><circle cx="18" cy="19" r="3"/><path d="m8.6 10.6 6.8-4.2M8.6 13.4l6.8 4.2"/>',
    arrowup: '<path d="m6 15 6-6 6 6"/>',
    menu: '<path d="M4 7h16M4 12h16M4 17h16"/>',
    ring: '<circle cx="11" cy="11" r="6.4"/><rect x="12.4" y="12.4" width="5.6" height="5.6" rx="1.6" fill="currentColor" stroke="none"/>',
  };
  const icon = (name, cls = "") =>
    `<svg class="${cls}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICONS[name] || ""}</svg>`;

  // ------------------------------------------------------------- theme
  // fnOS 1.2.0401+ exposes the theme through the open API:
  // getPlatformConfig().theme and the "os/theme" host event. "auto" prefers
  // those, falls back to sniffing a same-origin desktop iframe, then the OS
  // preference. A manual choice in the top bar or settings overrides all.
  const THEME_KEY = "fnos-oss-theme";
  const THEME_MODES = ["auto", "light", "dark"];
  let sdkTheme = "";

  function normalizeTheme(v) {
    const s = typeof v === "string" ? v.trim().toLowerCase() : "";
    if (s === "dark" || s === "night" || s === "30") return "dark";
    if (s === "light" || s === "day") return "light";
    return "";
  }

  function systemTheme() {
    return window.matchMedia && window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
  }

  function parentTheme() {
    try {
      const p = window.parent;
      if (!p || p === window || !p.document) return "";
      const nodes = [p.document.documentElement, p.document.body].filter(Boolean);
      // Semi Design (the fnOS desktop) puts theme-mode on html/body.
      for (const el of nodes) {
        const attr = normalizeTheme(el.getAttribute("theme-mode")) ||
          normalizeTheme(el.getAttribute("data-theme")) ||
          normalizeTheme(el.dataset && el.dataset.theme);
        if (attr) return attr;
      }
      // The Semi colour variables live on body, not documentElement.
      for (const el of nodes) {
        const style = p.getComputedStyle(el);
        const bg = style.getPropertyValue("--semi-color-bg-0") || style.getPropertyValue("--semi-color-bg-1");
        const m = /rgba?\((\d+)[,\s]+(\d+)[,\s]+(\d+)/.exec(bg || "");
        if (m) {
          const lum = 0.2126 * +m[1] + 0.7152 * +m[2] + 0.0722 * +m[3];
          return lum < 128 ? "dark" : "light";
        }
      }
      // Older fnOS stores the mode as a number string; 30 means dark.
      return normalizeTheme(p.localStorage.getItem("fnos-theme-mode")) ||
        normalizeTheme(p.localStorage.getItem("fnos-theme")) ||
        normalizeTheme(p.localStorage.getItem("theme-mode"));
    } catch (e) { /* cross-origin or detached parent */ }
    return "";
  }

  function themePreference() {
    const v = localStorage.getItem(THEME_KEY);
    return THEME_MODES.includes(v) ? v : "auto";
  }

  function resolvedTheme() {
    const pref = themePreference();
    if (pref === "light" || pref === "dark") return pref;
    // A live same-origin desktop reading wins over the SDK's startup snapshot;
    // the snapshot is what makes cross-origin hosts follow along too.
    return parentTheme() || sdkTheme || systemTheme();
  }

  // Three-state cycle for the top-bar button, matching the settings dropdown
  // order: auto -> light -> dark -> auto.
  function nextThemePreference() {
    const pref = themePreference();
    if (pref === "auto") return "light";
    if (pref === "light") return "dark";
    return "auto";
  }

  function applyTheme() {
    const theme = resolvedTheme();
    document.documentElement.dataset.theme = theme;
    document.documentElement.style.colorScheme = theme;
    applyThemeIcon();
  }

  function watchTheme() {
    const mq = window.matchMedia ? window.matchMedia("(prefers-color-scheme: dark)") : null;
    if (mq) mq.addEventListener("change", () => { if (themePreference() === "auto") applyTheme(); });
    window.addEventListener("storage", (e) => {
      if (e.key === THEME_KEY || e.key === "fnos-theme-mode" || e.key === "fnos-theme" || e.key === "theme-mode") applyTheme();
    });
    try {
      const p = window.parent;
      if (p && p !== window) {
        new MutationObserver(() => { if (themePreference() === "auto") applyTheme(); })
          .observe(p.document.documentElement, { attributes: true, attributeFilter: ["class", "style", "data-theme", "theme-mode"] });
        if (p.document.body) {
          new MutationObserver(() => { if (themePreference() === "auto") applyTheme(); })
            .observe(p.document.body, { attributes: true, attributeFilter: ["class", "style", "data-theme", "theme-mode"] });
        }
      }
    } catch (e) { /* cross-origin parent */ }
  }

  // Reads the host theme through fnOS' open API and keeps it in sync:
  // getPlatformConfig().theme for the current value, $on("os/theme") for
  // changes. The SDK is already vendored for the folder picker, so no extra
  // download. Both calls are no-ops outside the Web host.
  async function initHostTheme() {
    let sdk;
    try {
      sdk = await loadTrimSDK();
    } catch (e) { return; }

    const applyHost = (theme) => {
      const next = normalizeTheme(theme);
      if (!next) return;
      sdkTheme = next;
      if (themePreference() === "auto") applyTheme();
    };

    try {
      const cfg = await sdk.getPlatformConfig();
      applyHost(cfg && cfg.theme);
    } catch (e) { /* standalone browser or older fnOS */ }

    if (sdk.isWeb === true && sdk.isStandaloneWeb === false) {
      try {
        await sdk.$on("os/theme", applyHost);
      } catch (e) { /* $on is Web-host only */ }
    }
  }

  // ------------------------------------------------------------- shell
  function renderShell() {
    const s = state.session || {};
    const user = s.user || {};
    const name = user.name || "管理员";
    const initial = (name[0] || "A").toUpperCase();
    const nav = [
      ["overview", "概览", "overview"],
      ["buckets", "存储桶", "bucket"],
      ["keys", "访问密钥", "key"],
      ["connect", "连接配置", "plug"],
    ];
    const nav2 = [
      ["network", "网络安全", "shield"],
      ["proxy", "反向代理", "link"],
      ["settings", "通用设置", "settings"],
      ["guide", "使用说明", "info"],
      ["docs", "开发文档", "book"],
      ["docs?section=client", "对接案例", "plug"],
      ["feedback", "意见反馈", "feedback"],
    ];
    const item = ([r, label, ic]) =>
      `<a class="nav-item" href="#/${r}" data-nav="${r}">${icon(ic)}<span>${label}</span></a>`;
    app.innerHTML = `
      <div class="nav-scrim" data-act="nav-close" aria-hidden="true"></div>
      <aside class="sidebar" id="sidebar">
        <div class="side-head">
          <div class="side-brand">
            <span class="side-brand-mark">${icon("ring")}</span>
            <span class="side-brand-text"><b>轻量对象存储</b><i>fnOS OSS</i></span>
          </div>
          <button class="icon-btn side-close" data-act="nav-close" title="收起导航" aria-label="收起导航">${icon("close")}</button>
        </div>
        <nav class="nav">
          <div class="nav-label">存储管理</div>
          ${nav.map(item).join("")}
          <div class="nav-label">系统</div>
          ${nav2.map(item).join("")}
        </nav>
        <div class="side-foot">
          <div class="side-status">
            <div class="row"><span>服务状态</span><span style="display:flex;align-items:center;gap:6px"><i class="dot"></i><b>运行中</b></span></div>
            <div class="row"><span>S3 端口</span><b id="side-port">${esc(state.overview ? state.overview.port : "—")}</b></div>
          </div>
        </div>
      </aside>
      <div class="main">
        <header class="topbar">
          <div class="topbar-left">
            <button class="icon-btn nav-toggle" data-act="nav-open" title="打开导航" aria-label="打开导航" aria-controls="sidebar" aria-expanded="false">${icon("menu")}</button>
            <div class="crumb" id="crumb"></div>
          </div>
          <div class="top-actions">
            <button class="icon-btn" data-act="theme" title="切换外观">${icon("moon")}</button>
            <a class="icon-btn" href="#/docs" title="开发文档" aria-label="开发文档">${icon("book")}</a>
            <div class="user-chip">
              <div class="avatar">${esc(initial)}</div>
              <div class="user-meta"><b>${esc(name)}</b><span>${s.devMode ? "开发模式" : "飞牛管理员"}</span></div>
            </div>
          </div>
        </header>
        <div class="content"><div id="page" class="page"></div></div>
      </div>`;
    app.hidden = false;
    boot.hidden = true;
    applyThemeIcon();
    updateNav();
    setCrumb();
    updateSidePort();
    watchViewport();
  }

  function updateSidePort() {
    const el = document.getElementById("side-port");
    if (!el) return;
    const port = state.overview && state.overview.port;
    el.textContent = port ? String(port) : "—";
  }

  function updateNav() {
    // “对接案例”和“开发文档”都指向 #/docs，用 section 参数区分高亮。
    const onCases = state.route === "docs" && /[?&]section=client/.test(location.hash);
    app.querySelectorAll("[data-nav]").forEach((el) => {
      const nav = el.dataset.nav || "";
      const on = nav === "docs?section=client"
        ? onCases
        : nav === state.route && !(nav === "docs" && onCases);
      el.classList.toggle("active", on);
    });
  }

  // Mobile navigation is an off-canvas drawer: the toggle opens it, the scrim,
  // the close button, Esc and picking a destination all dismiss it.
  function setNavOpen(open) {
    app.classList.toggle("nav-open", open);
    document.body.classList.toggle("nav-lock", open);
    const toggle = app.querySelector('[data-act="nav-open"]');
    if (toggle) toggle.setAttribute("aria-expanded", open ? "true" : "false");
  }

  function closeNav() {
    if (app.classList.contains("nav-open")) setNavOpen(false);
  }

  function watchViewport() {
    const mq = window.matchMedia ? window.matchMedia("(min-width: 901px)") : null;
    if (mq) mq.addEventListener("change", (e) => { if (e.matches) closeNav(); });
  }

  function setCrumb(extra) {
    const labels = {
      overview: "概览", buckets: "存储桶", keys: "访问密钥",
      connect: "连接配置", network: "网络安全", proxy: "反向代理", settings: "通用设置", guide: "使用说明", docs: "开发文档",
    };
    const crumb = document.getElementById("crumb");
    if (!crumb) return;
    crumb.innerHTML = extra
      ? `<span>${esc(labels[state.route] || "")}</span><span class="sep">/</span><b>${esc(extra)}</b>`
      : `<b>${esc(labels[state.route] || "轻量对象存储")}</b>`;
    document.title = labels[state.route] ? `${labels[state.route]} · 轻量对象存储` : "轻量对象存储";
  }

  function applyThemeIcon() {
    const btn = app.querySelector('[data-act="theme"]');
    if (!btn) return;
    const pref = themePreference();
    const dark = document.documentElement.dataset.theme === "dark";
    const label = dark ? "深色" : "浅色";
    const next = nextThemePreference();
    const state = pref === "auto" ? `跟随飞牛桌面（当前${label}）`
      : pref === "light" ? "浅色（已固定）" : "深色（已固定）";
    const action = next === "auto" ? "恢复跟随飞牛桌面" : `切换为${next === "light" ? "浅色" : "深色"}`;
    btn.innerHTML = icon(dark ? "sun" : "moon");
    btn.title = `${state} · 点击${action}`;
    btn.setAttribute("aria-label", btn.title);
  }

  // ------------------------------------------------------------- gate
  function renderGate(title, message, code) {
    app.innerHTML = `<div class="gate"><div class="gate-card">
      <div class="gate-icon">${icon("lock")}</div>
      <h1>${esc(title)}</h1>
      <p>${esc(message)}</p>
      ${code ? `<div class="code">${esc(code)}</div>` : ""}
      <div class="pill-row" style="justify-content:center">
        <button class="btn" data-act="reload">重新连接</button>
        <a class="btn btn-primary" href="${esc(location.pathname)}">刷新页面</a>
      </div>
    </div></div>`;
    app.hidden = false;
    boot.hidden = true;
  }

  // ------------------------------------------------------------- overview
  async function renderOverview() {
    page("");
    const [ov, act] = await Promise.all([
      api("/api/overview"),
      api("/api/activity?limit=10"),
    ]);
    state.overview = ov;
    state.activity = act.items || [];
    const st = ov.stats || {};
    const total = Number(st.storageTotal) || 0;
    const used = Number(st.size) || 0;
    const pct = total > 0 ? Math.min(100, (used / total) * 100) : 0;
    const settings = state.settings || {};
    const endpoint = settings.publicEndpoint || ov.endpoint;
    const preview = ov.bucketsPreview || [];

    page(`
      <div class="page-head">
        <div><h1>概览</h1><p>本地 S3 对象存储的运行状态、容量与访问入口。</p></div>
        <div class="head-actions">
          <button class="btn" data-act="refresh">${icon("refresh")}刷新</button>
          <button class="btn btn-primary" data-act="new-bucket">${icon("plus")}新建存储桶</button>
        </div>
      </div>
      ${state.bannerDismissed ? "" : banner()}
      <div class="stack" style="margin-top:16px">
        <div class="stat-grid">
          ${stat("存储桶", fmtNum(st.buckets), "个", "bucket")}
          ${stat("对象总数", fmtNum(st.objects), "个", "file", `未完成的分段上传 ${fmtNum(st.uploads)} 个`)}
          ${stat("已用容量", fmtBytes(used), "", "database", `共 ${fmtNum(st.buckets)} 个存储桶`)}
          ${stat("运行时长", fmtUptime(ov.uptimeSeconds), "", "clock", `v${esc(ov.version)}`)}
        </div>
        <div class="grid2">
          <div class="card">
            <div class="card-head"><h2>存储容量</h2><span class="badge">${total ? "本地存储空间" : "仅统计对象"}</span></div>
            <div class="card-body">
              <div style="display:flex;justify-content:space-between;align-items:flex-end;margin-bottom:10px">
                <div><div class="muted tiny">对象占用</div><div style="font-size:24px;font-weight:650;letter-spacing:-.02em">${fmtBytes(used)}</div></div>
                <div style="text-align:right"><div class="muted tiny">${total ? "可用空间" : "对象数量"}</div><div class="strong">${total ? fmtBytes(st.storageFree) : fmtNum(st.objects) + " 个"}</div></div>
              </div>
              <div class="progress"><i style="width:${total ? Math.max(pct, 0.6) : 0}%"></i></div>
              <div class="legend"><span>${total ? `已使用 ${pct.toFixed(1)}%` : "数据目录位于应用数据卷"}</span><span>${total ? `总容量 ${fmtBytes(total)}` : ""}</span></div>
              <div class="divider"></div>
              <div class="kv">
                <div class="row"><span class="k">${icon("server")}S3 Endpoint</span><span class="v"><code class="mono">${esc(endpoint)}</code><span class="badge ${ov.publicEndpoint ? "ok" : "warn"}">${ov.publicEndpoint ? "反向代理" : "局域网直连"}</span><button class="icon-btn" data-act="copy" data-copy="${esc(endpoint)}" title="复制">${icon("copy")}</button></span></div>
                <div class="row"><span class="k">${icon("network")}区域 Region</span><span class="v mono">${esc(ov.region)}</span></div>
                <div class="row"><span class="k">${icon("shield")}管理入口</span><span class="v"><span class="badge ok">飞牛统一网关</span><code class="mono">${esc(ov.gatewayPrefix)}</code></span></div>
              </div>
            </div>
          </div>
          <div class="card">
            <div class="card-head"><h2>服务状态</h2><span class="badge ok"><i class="dot"></i>运行中</span></div>
            <div class="card-body">
              <div class="kv">
                <div class="row"><span class="k">${icon("server")}TCP 端口</span><span class="v"><b>${esc(ov.port)}</b><span class="badge outline">仅 S3 API</span></span></div>
                <div class="row"><span class="k">${icon("database")}数据目录</span><span class="v mono">${esc(ov.dataDir || "")}</span></div>
                <div class="row"><span class="k">${icon("key")}访问密钥</span><span class="v">${fmtNum(ov.keys.total)} 个 <span class="badge ${ov.keys.enabled ? "ok" : "warn"}">${fmtNum(ov.keys.enabled)} 启用</span></span></div>
                <div class="row"><span class="k">${icon("activity")}最近一小时请求</span><span class="v">${fmtNum(ov.requestsLastHour)} 次</span></div>
                <div class="row"><span class="k">${icon("clock")}启动时间</span><span class="v">${fmtDate(ov.startedAt)}</span></div>
              </div>
            </div>
          </div>
        </div>
        <div class="grid2-even">
          <div class="card">
            <div class="card-head"><h2>存储桶</h2><a class="btn btn-sm btn-ghost" href="#/buckets">全部 ${icon("external")}</a></div>
            ${preview.length ? `<div class="table-wrap"><table class="table"><thead><tr><th>名称</th><th>策略</th><th>创建时间</th></tr></thead><tbody>
              ${preview.map((b) => `<tr class="clickable" data-act="open-bucket" data-bucket="${esc(enc(b.name))}">
                <td><div class="name-cell"><span class="ico">${icon("bucket")}</span><div class="txt"><b>${esc(b.name)}</b><span title="${esc(b.rootPath || "s3://" + b.name)}">${b.rootPath ? "目录 · " + esc(b.rootPath) : "s3://" + esc(b.name)}</span></div></div></td>
                <td>${policyBadge(b.policy)}</td><td class="dim nowrap">${fmtDate(b.created)}</td></tr>`).join("")}
            </tbody></table></div>` : empty("还没有存储桶", "创建一个存储桶开始存放对象。", "新建存储桶", "new-bucket")}
          </div>
          <div class="card">
            <div class="card-head"><h2>最近活动</h2><span class="hint tiny">仅保留最近 500 条</span></div>
            ${state.activity.length ? `<div class="table-wrap"><table class="table activity-table"><thead><tr><th>时间</th><th>请求</th><th>状态</th><th class="hide-sm" style="text-align:right">耗时</th></tr></thead><tbody>
              ${state.activity.map(activityRow).join("")}
            </tbody></table></div>` : `<div class="empty"><div class="e-icon">${icon("activity")}</div><b>暂无请求</b><p>使用 S3 客户端连接后，请求会显示在这里。</p></div>`}
          </div>
        </div>
      </div>`);
    setCrumb();
  }

  function banner() {
    return `<div class="banner warn">
      <div class="b-icon">${icon("shield")}</div>
      <div class="b-body">
        <b>TCP 端口未经过飞牛网关，请勿直接暴露到公网</b>
        <p>S3 服务监听在 TCP ${esc(state.overview ? state.overview.port : "")} 端口，仅建议在局域网内使用。如需公网访问，请优先在“反向代理”启用内置 HTTPS 入口；也可以使用 Lucky / Nginx 或 frp / nps，并叠加访问控制。不要在路由器上直接映射该端口。</p>
        <div class="b-actions">
          <a class="btn btn-sm" href="#/network">${icon("shield")}查看公网访问方案</a>
          <button class="btn btn-sm btn-ghost" data-act="dismiss-banner">不再提示</button>
        </div>
      </div>
    </div>`;
  }

  function stat(label, value, unit, ic, sub) {
    return `<div class="stat">
      <div class="stat-top"><span class="stat-icon">${icon(ic)}</span>${esc(label)}</div>
      <div class="value">${esc(value)}${unit ? `<small>${esc(unit)}</small>` : ""}</div>
      <div class="sub">${sub ? esc(sub) : "&nbsp;"}</div>
    </div>`;
  }

  function policyBadge(p) {
    return p === "public-read"
      ? `<span class="badge warn">公共读</span>`
      : `<span class="badge">私有</span>`;
  }

  function activityRow(a) {
    const ok = Number(a.status) >= 200 && Number(a.status) < 400;
    const full = `${a.method || ""} ${a.path || ""}`.trim();
    return `<tr>
      <td class="dim nowrap">${fmtAgo(a.time)}</td>
      <td><div class="activity-req" title="${esc(full)}"><span class="method ${esc(a.method)}">${esc(a.method)}</span><span class="path-cell">${esc(a.path)}</span></div></td>
      <td><span class="activity-status ${ok ? "" : "err"}">${esc(a.status || "—")}</span></td>
      <td class="dim nowrap hide-sm" style="text-align:right">${fmtMs(a.duration)}</td>
    </tr>`;
  }

  function proxyEventRow(e) {
    const level = e.level === "err" ? "err" : e.level === "warn" ? "warn" : "ok";
    const label = level === "err" ? "故障" : level === "warn" ? "注意" : "正常";
    const badge = level === "err" ? "danger" : level;
    return `<div class="proxy-event">
      <span class="proxy-event-dot ${level}" aria-hidden="true"></span>
      <div class="proxy-event-main">
        <div class="proxy-event-title"><b>${esc(e.message)}</b><span class="badge ${badge}">${label}</span><span class="dim tiny" title="${esc(fmtDate(e.time))}">${fmtAgo(e.time)}</span></div>
        ${e.detail ? `<div class="proxy-event-detail mono">${esc(e.detail)}</div>` : ""}
      </div>
    </div>`;
  }

  function proxyEventsBody(items) {
    if (!items.length) {
      return `<div class="empty" style="padding:22px 8px">
        <div class="e-icon">${icon("activity")}</div>
        <b>暂无运行事件</b>
        <p>内置反向代理启用后，启动、证书加载与监听故障会记录在这里。</p>
      </div>`;
    }
    return `<div class="proxy-events">${items.map(proxyEventRow).join("")}</div>`;
  }

  function empty(title, text, actionLabel, action) {
    return `<div class="empty">
      <div class="e-icon">${icon("bucket")}</div>
      <b>${esc(title)}</b><p>${esc(text)}</p>
      ${actionLabel ? `<button class="btn btn-sm btn-soft" data-act="${esc(action)}">${icon("plus")}${esc(actionLabel)}</button>` : ""}
    </div>`;
  }

  // ------------------------------------------------------------- buckets
  async function renderBuckets() {
    page("");
    const data = await api("/api/buckets");
    state.buckets = data.items || [];
    const rows = state.buckets.map((b) => `
      <tr class="clickable" data-act="open-bucket" data-bucket="${esc(enc(b.name))}">
        <td><div class="name-cell"><span class="ico">${icon("bucket")}</span><div class="txt"><b>${esc(b.name)}</b><span title="${esc(b.rootPath || "s3://" + b.name)}">${b.rootPath ? "目录 · " + esc(b.rootPath) : "s3://" + esc(b.name)}</span></div></div></td>
        <td><button class="badge policy ${b.policy === "public-read" ? "warn" : ""}" data-act="toggle-policy" data-bucket="${esc(enc(b.name))}" data-policy="${esc(b.policy)}" title="点击切换访问策略">${b.policy === "public-read" ? "公共读" : "私有"}</button></td>
        <td>${fmtNum(b.objects)}</td>
        <td class="nowrap">${fmtBytes(b.size)}</td>
        <td class="dim nowrap hide-sm">${fmtDate(b.created)}</td>
        <td><div class="actions">
          <button class="icon-btn" data-act="download-bucket" data-bucket="${esc(enc(b.name))}" title="打包下载">${icon("archive")}</button>
          <button class="icon-btn" data-act="copy" data-copy="${esc("s3://" + b.name)}" title="复制路径">${icon("copy")}</button>
          <button class="icon-btn" data-act="delete-bucket" data-bucket="${esc(enc(b.name))}" title="删除">${icon("trash")}</button>
        </div></td>
      </tr>`).join("");

    page(`
      <div class="page-head">
        <div><h1>存储桶</h1><p>管理对象存储容器与访问策略。公共读桶允许匿名下载其中的对象。</p></div>
        <div class="head-actions"><button class="btn btn-primary" data-act="new-bucket">${icon("plus")}新建存储桶</button></div>
      </div>
      <div class="card">
        ${state.buckets.length ? `<div class="table-wrap"><table class="table">
          <thead><tr><th>名称</th><th>访问策略</th><th>对象数</th><th>占用空间</th><th class="hide-sm">创建时间</th><th></th></tr></thead>
          <tbody>${rows}</tbody></table></div>`
        : empty("还没有存储桶", "存储桶是对象的容器，名称需为 3-63 位小写字母、数字、点或连字符。", "新建存储桶", "new-bucket")}
      </div>
      <div class="banner info" style="margin-top:16px">
        <div class="b-icon">${icon("info")}</div>
        <div class="b-body"><b>路径风格寻址</b><p>本服务使用 path-style：<code class="mono">http://NAS:端口/存储桶/对象</code>。请在客户端开启 “force path style / 路径风格” 选项。</p></div>
      </div>`);
    setCrumb();
  }

  async function renderBucketDetail(rawName, params) {
    const name = decodeURIComponent(rawName);
    const prefix = params.get("prefix") || "";
    state.route = "buckets";
    updateNav();
    setCrumb(name);
    page("");
    const data = await api(`/api/buckets/${enc(name)}/objects?prefix=${enc(prefix)}&delimiter=/`);
    const bucketList = await api("/api/buckets");
    state.buckets = bucketList.items || [];
    const meta = state.buckets.find((b) => b.name === name) || { name, policy: "private", objects: 0, size: 0 };
    const qs = state.prefixFilter.toLowerCase();
    const objects = (data.items || []).filter((o) => !qs || o.key.toLowerCase().includes(qs));
    state.objects = objects;
    const prefixes = (data.prefixes || []).filter((p) => !qs || p.toLowerCase().includes(qs));
    const parts = prefix.split("/").filter(Boolean);
    const crumbs = [`<button data-act="crumb" data-prefix="">${esc(name)}</button>`];
    parts.forEach((part, i) => {
      const p = parts.slice(0, i + 1).join("/") + "/";
      crumbs.push(`<span class="sep">/</span><button data-act="crumb" data-prefix="${esc(enc(p))}">${esc(part)}</button>`);
    });
    crumbs.push(`<span class="sep">/</span><span class="current">${prefix ? "" : "根目录"}</span>`);

    page(`
      <div class="breadcrumb"><a class="crumb-back" href="#/buckets">${icon("back")}存储桶</a>${crumbs.join("")}</div>
      <div class="page-head">
        <div><h1 style="display:flex;align-items:center;gap:10px">${esc(name)} ${policyBadge(meta.policy)}</h1>
        <p>${fmtNum(meta.objects)} 个对象 · 已使用 ${fmtBytes(meta.size)} · ${prefix ? "当前前缀 " + esc(prefix) : "根目录"}${meta.rootPath ? ` · <span class="mono">${esc(meta.rootPath)}</span>` : ""}</p></div>
        <div class="head-actions">
          <button class="btn" data-act="toggle-policy" data-bucket="${esc(enc(name))}" data-policy="${esc(meta.policy)}">${icon("shield")}${meta.policy === "public-read" ? "设为私有" : "设为公共读"}</button>
          <button class="btn" data-act="download-bucket" data-bucket="${esc(enc(name))}" data-prefix="${esc(enc(prefix))}">${icon("archive")}打包下载</button>
          <button class="btn" data-act="bucket-root" data-bucket="${esc(enc(name))}" data-root="${esc(meta.rootPath || "")}" title="更换绑定的飞牛文件夹">${icon("folder")}存储位置</button>
          <button class="btn" data-act="refresh">${icon("refresh")}刷新</button>
          <button class="btn btn-primary" data-act="upload" data-bucket="${esc(enc(name))}">${icon("upload")}上传对象</button>
        </div>
      </div>
      <div class="card">
        <div class="filter-bar">
          <div class="search">${icon("search")}<input class="input" id="obj-filter" placeholder="筛选当前目录中的对象…" value="${esc(state.prefixFilter)}"></div>
          <span class="hint tiny">${prefix ? "支持前缀浏览；筛选仅作用于当前已加载列表" : "最多显示 500 项"}</span>
          <div class="grow"></div>
          <button class="btn btn-sm" data-act="delete-bucket" data-bucket="${esc(enc(name))}">${icon("trash")}删除存储桶</button>
        </div>
        <div class="table-wrap">
          <table class="table">
            <thead><tr><th>名称</th><th>大小</th><th class="hide-sm">修改时间</th><th>操作</th></tr></thead>
            <tbody>
              ${prefixes.map((p) => {
                const label = p.slice(prefix.length).replace(/\/$/, "");
                return `<tr class="clickable" data-act="crumb" data-prefix="${esc(enc(p))}">
                  <td><div class="name-cell"><span class="ico folder">${icon("folder")}</span><div class="txt"><b>${esc(label)}/</b></div></div></td>
                  <td class="dim">—</td><td class="dim hide-sm">—</td><td></td></tr>`;
              }).join("")}
              ${objects.map((o) => {
                const label = o.key.slice(prefix.length);
                const body = `<span class="ico">${icon("file")}</span><div class="txt"><b title="${esc(o.key)}">${esc(label)}</b><span>${esc(o.contentType || "")}</span></div>`;
                const cell = canPreview(o)
                  ? `<button type="button" class="name-cell file-link" data-act="preview-object" data-bucket="${esc(enc(name))}" data-key="${esc(enc(o.key))}" title="预览 ${esc(label)}">${body}</button>`
                  : `<div class="name-cell">${body}</div>`;
                return `<tr>
                  <td>${cell}</td>
                  <td class="nowrap">${fmtBytes(o.size)}</td>
                  <td class="dim hide-sm nowrap">${fmtDate(o.modified)}</td>
                  <td><div class="actions">
                    <button class="icon-btn" data-act="download-object" data-bucket="${esc(enc(name))}" data-key="${esc(enc(o.key))}" title="下载">${icon("download")}</button>
                    <button class="icon-btn" data-act="share-object" data-bucket="${esc(enc(name))}" data-key="${esc(enc(o.key))}" title="分享链接">${icon("share")}</button>
                    <button class="icon-btn" data-act="delete-object" data-bucket="${esc(enc(name))}" data-key="${esc(enc(o.key))}" title="删除">${icon("trash")}</button>
                  </div></td>
                </tr>`;
              }).join("")}
              ${(!prefixes.length && !objects.length) ? `<tr><td colspan="4"><div class="empty"><div class="e-icon">${icon("upload")}</div><b>${state.prefixFilter ? "没有匹配的对象" : "此目录为空"}</b><p>点击右上角“上传对象”，或将文件拖到本页面。</p></div></td></tr>` : ""}
            </tbody>
          </table>
        </div>
        ${data.truncated ? `<div class="card-foot tiny dim">列表已截断，仅显示前 ${data.items.length} 项。请使用前缀筛选继续浏览。</div>` : ""}
      </div>
      <div class="banner info" style="margin-top:16px">
        <div class="b-icon">${icon("link")}</div>
        <div class="b-body"><b>客户端路径</b><p>访问此存储桶：<code class="mono">s3://${esc(name)}/${esc(prefix)}</code> · Endpoint 见“连接配置”页面。</p></div>
      </div>`);

    const filter = document.getElementById("obj-filter");
    if (filter) {
      filter.addEventListener("input", (e) => {
        state.prefixFilter = e.target.value;
        clearTimeout(filter._t);
        filter._t = setTimeout(() => {
          renderBucketDetail(rawName, params).catch((err) => toast(err.message, "err"));
        }, 220);
      });
      filter.focus();
      filter.setSelectionRange(filter.value.length, filter.value.length);
    }
  }

  // ------------------------------------------------------------- keys
  async function renderKeys() {
    page("");
    const [data, bucketData] = await Promise.all([api("/api/keys"), api("/api/buckets")]);
    state.keys = data.items || [];
    state.buckets = bucketData.items || [];
    const scopeBadges = (k) => {
      const names = k.buckets || [];
      const readOnly = k.readOnly ? `<span class="badge warn">只读</span>` : "";
      if (!names.length) return `<span class="badge">全部桶</span>${readOnly}`;
      return `<span class="badge primary" title="${esc(names.join("、"))}">${esc(names[0])}</span>${readOnly}`;
    };
    const rows = state.keys.map((k) => {
      const revealed = state.revealedSecrets.has(k.accessKey);
      return `<tr>
        <td><div class="name-cell"><span class="ico">${icon("key")}</span><div class="txt"><b>${esc(k.label || "未命名")}</b><span>创建于 ${fmtDate(k.created)}</span></div></div></td>
        <td><div class="row-inline nowrap-cell"><code class="mono">${esc(k.accessKey)}</code><button class="icon-btn" data-act="copy" data-copy="${esc(k.accessKey)}" title="复制 Access Key">${icon("copy")}</button></div></td>
        <td class="hide-sm"><div class="row-inline nowrap-cell"><code class="mono">${revealed ? esc(k.secretKey) : "••••••••••••••••"}</code>
          <button class="icon-btn" data-act="reveal" data-access="${esc(k.accessKey)}" title="${revealed ? "隐藏" : "显示"} Secret">${icon(revealed ? "eyeoff" : "eye")}</button>
          <button class="icon-btn" data-act="copy" data-copy="${esc(k.secretKey)}" title="复制 Secret">${icon("copy")}</button></div></td>
        <td class="scope-cell">${scopeBadges(k)}</td>
        <td><button class="switch ${k.enabled ? "on" : ""}" data-act="toggle-key" data-access="${esc(k.accessKey)}" data-enabled="${k.enabled}" title="${k.enabled ? "停用" : "启用"}"></button></td>
        <td class="dim hide-sm nowrap">${k.lastUsed ? fmtAgo(k.lastUsed) : "从未使用"}</td>
        <td><div class="actions">
          <button class="icon-btn" data-act="edit-key-scope" data-access="${esc(k.accessKey)}" title="编辑范围">${icon("shield")}</button>
          <button class="icon-btn" data-act="delete-key" data-access="${esc(k.accessKey)}" title="删除">${icon("trash")}</button>
        </div></td>
      </tr>`;
    }).join("");

    const cards = state.keys.map((k) => {
      const revealed = state.revealedSecrets.has(k.accessKey);
      return `<div class="key-card">
        <div class="key-card-head">
          <div class="name-cell"><span class="ico">${icon("key")}</span><div class="txt"><b>${esc(k.label || "未命名")}</b><span>创建于 ${fmtDate(k.created)}</span></div></div>
          <button class="switch ${k.enabled ? "on" : ""}" data-act="toggle-key" data-access="${esc(k.accessKey)}" data-enabled="${k.enabled}" title="${k.enabled ? "停用" : "启用"}"></button>
        </div>
        <div class="key-card-scope">${scopeBadges(k)}</div>
        <div class="key-line"><span class="k">Access</span><code class="mono">${esc(k.accessKey)}</code><button class="icon-btn" data-act="copy" data-copy="${esc(k.accessKey)}" title="复制 Access Key">${icon("copy")}</button></div>
        <div class="key-line"><span class="k">Secret</span><code class="mono">${revealed ? esc(k.secretKey) : "••••••••••••••••"}</code>
          <button class="icon-btn" data-act="reveal" data-access="${esc(k.accessKey)}" title="${revealed ? "隐藏" : "显示"} Secret">${icon(revealed ? "eyeoff" : "eye")}</button>
          <button class="icon-btn" data-act="copy" data-copy="${esc(k.secretKey)}" title="复制 Secret">${icon("copy")}</button></div>
        <div class="key-card-foot">
          <span class="dim tiny">${k.lastUsed ? "最近使用 " + fmtAgo(k.lastUsed) : "从未使用"}</span>
          <div class="actions">
            <button class="icon-btn" data-act="edit-key-scope" data-access="${esc(k.accessKey)}" title="编辑范围">${icon("shield")}</button>
            <button class="icon-btn" data-act="delete-key" data-access="${esc(k.accessKey)}" title="删除">${icon("trash")}</button>
          </div>
        </div>
      </div>`;
    }).join("");

    page(`
      <div class="page-head">
        <div><h1>访问密钥</h1><p>S3 客户端使用 Access Key / Secret Key 进行 SigV4 签名认证。</p></div>
        <div class="head-actions"><button class="btn btn-primary" data-act="new-key">${icon("plus")}新建密钥</button></div>
      </div>
      <div class="banner warn" style="margin-bottom:16px">
        <div class="b-icon">${icon("lock")}</div>
        <div class="b-body"><b>Secret Key 等同密码，请妥善保管</b><p>建议为不同客户端分别创建密钥。可把密钥限制到指定存储桶并设为只读，泄露时影响范围更小。</p></div>
      </div>
      ${state.keys.length ? `
      <div class="card keys-desktop">
        <div class="table-wrap"><table class="table keys-table">
          <thead><tr><th>标签</th><th>Access Key</th><th class="hide-sm">Secret Key</th><th class="scope-cell">范围</th><th>启用</th><th class="hide-sm">最近使用</th><th></th></tr></thead>
          <tbody>${rows}</tbody></table></div>
      </div>
      <div class="keys-mobile">${cards}</div>` : `<div class="card">${empty("还没有访问密钥", "创建一对 Access Key 与 Secret Key，然后配置到 S3 客户端。", "新建密钥", "new-key")}</div>`}
      <div class="callout" style="margin-top:16px">S3 Signature Version 必须为 <b>v4</b>。Region 可填写 <code class="mono">us-east-1</code>（或保持服务端默认值），并使用路径风格寻址。</div>`);
    setCrumb();
  }

  // ------------------------------------------------------------- connect
  async function renderConnect() {
    page("");
    const [ov, keys] = await Promise.all([api("/api/overview"), api("/api/keys")]);
    state.overview = ov;
    state.keys = keys.items || [];
    const endpoint = ov.publicEndpoint || ov.endpoint;
    const enabled = state.keys.filter((k) => k.enabled);
    const k = enabled[0] || state.keys[0] || { accessKey: "", secretKey: "" };
    const region = ov.region || "us-east-1";
    // Secret Key 等同密码：示例默认只放占位符，用户主动点“显示密钥”才填入真实值，
    // 避免页面被截图、录屏或共享时把凭据一起带出去。
    const reveal = !!state.connectReveal && !!k.accessKey;
    const ak = reveal ? k.accessKey : "<ACCESS_KEY_ID>";
    const sk = reveal ? k.secretKey : "<SECRET_KEY>";
    const snippets = {
      aws: `# AWS CLI v2
export AWS_ACCESS_KEY_ID='${ak}'
export AWS_SECRET_ACCESS_KEY='${sk}'
export AWS_DEFAULT_REGION='${region}'

aws --endpoint-url ${endpoint} s3 ls
aws --endpoint-url ${endpoint} s3 mb s3://mybucket
aws --endpoint-url ${endpoint} s3 cp ./photo.jpg s3://mybucket/photos/photo.jpg
aws --endpoint-url ${endpoint} s3 presign s3://mybucket/photos/photo.jpg --expires-in 3600`,
      rclone: `# rclone.conf
[fnos-oss]
type = s3
provider = Other
access_key_id = ${ak}
secret_access_key = ${sk}
endpoint = ${endpoint}
region = ${region}
force_path_style = true

# 命令示例
rclone lsd fnos-oss:
rclone copy ./data fnos-oss:mybucket/data
rclone mount fnos-oss:mybucket Z: --vfs-cache-mode writes`,
      boto3: `import boto3
from botocore.config import Config

s3 = boto3.client(
    "s3",
    endpoint_url="${endpoint}",
    aws_access_key_id="${ak}",
    aws_secret_access_key="${sk}",
    region_name="${region}",
    config=Config(s3={"addressing_style": "path"}),
)

s3.create_bucket(Bucket="mybucket")
s3.upload_file("photo.jpg", "mybucket", "photos/photo.jpg")
print(s3.list_objects_v2(Bucket="mybucket", Prefix="photos/"))`,
      other: `# 通用 S3 客户端填写方式
Endpoint        ${endpoint}
Access Key      ${ak}
Secret Key      ${sk}
Region          ${region}
Signature       AWS Signature V4
Addressing      Path style / 路径风格
TLS             局域网 http，公网请使用 https 反代`,
    };
    const tabs = [["aws", "AWS CLI"], ["rclone", "rclone"], ["boto3", "Python boto3"], ["other", "其他客户端"]];

    page(`
      <div class="page-head">
        <div><h1>连接配置</h1><p>将下面的参数填入任意兼容 S3 的客户端即可开始使用。</p></div>
        <div class="head-actions"><button class="btn" data-act="copy" data-copy="${esc(snippetText(snippets[state.connectTab]))}">${icon("copy")}复制当前示例</button></div>
      </div>
      ${!enabled.length ? `<div class="banner warn" style="margin-bottom:16px"><div class="b-icon">${icon("alert")}</div><div class="b-body"><b>没有启用的访问密钥</b><p>示例中的密钥为占位符。请先到“访问密钥”页面创建并启用一对密钥。</p><div class="b-actions"><a class="btn btn-sm" href="#/keys">前往访问密钥</a></div></div></div>` : ""}
      ${ov.publicEndpoint ? "" : `<div class="banner info" style="margin-bottom:16px"><div class="b-icon">${icon("network")}</div><div class="b-body"><b>当前显示局域网地址</b><p>未配置公网 / 反向代理地址，Endpoint 使用本机局域网 IP 与 S3 端口，仅支持 HTTP。需要公网访问时，可直接在“反向代理”启用内置 HTTPS；也可以先用 Lucky / Nginx 反代，再到“通用设置”填写反代地址。</p><div class="b-actions"><a class="btn btn-sm" href="#/proxy">启用内置反代</a><a class="btn btn-sm" href="#/network">查看反代方案</a><a class="btn btn-sm btn-ghost" href="#/settings">去通用设置</a></div></div></div>`}
      <div class="stack">
        <div class="grid2-even">
          <div class="card"><div class="card-head"><h2>连接参数</h2><span class="badge primary">Path style</span></div><div class="card-body">
            ${copyRow("Endpoint", endpoint, "server")}
            ${copyRow("Region", region, "network")}
            ${k.accessKey
              ? copyRow("Access Key", k.accessKey, "key")
              : `<div class="kv"><div class="row"><span class="k">${icon("key")}Access Key</span><span class="v dim">尚未创建</span></div></div>`}
            <div class="kv" style="margin-top:4px">
              <div class="row"><span class="k">${icon("shield")}签名版本</span><span class="v">AWS Signature V4</span></div>
              <div class="row"><span class="k">${icon("link")}寻址方式</span><span class="v">Path style（必须）</span></div>
              <div class="row"><span class="k">${icon("network")}传输加密</span><span class="v">${endpoint.startsWith("https") ? '<span class="badge ok">HTTPS</span>' : '<span class="badge warn">HTTP（仅建议局域网）</span>'}</span></div>
            </div>
          </div></div>
          <div class="card"><div class="card-head"><h2>填写提示</h2></div><div class="card-body">
            <div class="steps">
              <div class="step"><div><b>开启路径风格寻址</b><p>不同客户端的名称不同：Force path style、Path-style access、Use path style 等。</p></div></div>
              <div class="step"><div><b>Region 使用 ${esc(region)}</b><p>本服务不校验区域，但多数客户端要求填写，建议保持默认。</p></div></div>
              <div class="step"><div><b>公网请使用 HTTPS</b><p>优先在“反向代理”启用内置 HTTPS；使用 Lucky / Nginx 时反代到本机 TCP 端口。不要在路由器直接映射明文端口。</p></div></div>
              <div class="step"><div><b>先创建存储桶</b><p>S3 客户端通常不会自动建桶，请先在“存储桶”页面创建。</p></div></div>
            </div>
          </div></div>
        </div>
        <div class="card">
          <div class="card-head"><h2>客户端示例</h2><div class="tabs">${tabs.map(([id, label]) => `<button class="tab ${state.connectTab === id ? "active" : ""}" data-act="connect-tab" data-tab="${id}">${label}</button>`).join("")}</div></div>
          <div class="card-body">
            <div class="code-note">
              <span class="help">示例默认使用 <code class="mono">&lt;ACCESS_KEY_ID&gt;</code> / <code class="mono">&lt;SECRET_KEY&gt;</code> 占位符，复制后请替换为自己的密钥${reveal ? "" : "；真实 Secret Key 不会默认显示在页面上"}。</span>
              ${k.accessKey ? `<button class="btn btn-sm" data-act="connect-reveal">${icon(reveal ? "eyeoff" : "eye")}${reveal ? "隐藏密钥" : "显示密钥"}</button>` : ""}
            </div>
            <div class="code-block"><button class="btn btn-sm btn-copy" data-act="copy" data-copy="${esc(snippetText(snippets[state.connectTab]))}">${icon("copy")}复制</button><pre>${esc(snippets[state.connectTab])}</pre></div>
          </div>
        </div>
      </div>`);
    setCrumb();
  }

  function snippetText(s) { return String(s || ""); }

  function copyRow(label, value, ic) {
    return `<div class="kv"><div class="row"><span class="k">${icon(ic)}${esc(label)}</span><span class="v" style="flex:1;justify-content:flex-end">
      <code class="mono" style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;max-width:100%">${esc(value)}</code>
      <button class="icon-btn" data-act="copy" data-copy="${esc(value)}" title="复制">${icon("copy")}</button></span></div></div>`;
  }

  // ------------------------------------------------------------- network
  async function renderNetwork() {
    page("");
    const [ov, settingsData] = await Promise.all([api("/api/overview"), api("/api/settings")]);
    state.overview = ov;
    const endpoint = settingsData.settings.publicEndpoint || ov.endpoint;
    const secureEndpoint = /^https:/i.test(endpoint);
    page(`
      <div class="page-head">
        <div><h1>网络安全</h1><p>先确认访问路径，再决定是否开放公网：S3 端口走数据，管理端只走飞牛网关。</p></div>
      </div>
      <div class="banner warn">
        <div class="b-icon">${icon("shield")}</div>
        <div class="b-body"><b>TCP ${esc(ov.port)} 端口只应暴露在可信网络</b>
        <p>S3 使用 Access Key / Secret Key 签名，但端口本身不包含登录态。公网访问必须经过 HTTPS 反向代理，并建议叠加来源 IP 限制或额外的访问认证。飞牛应用中心不负责该 TCP 端口的公网防护。</p></div>
      </div>
      <div class="stack" style="margin-top:16px">
        <div class="card">
          <div class="card-head"><h2>访问路径</h2><span class="badge">双通道</span></div>
          <div class="card-body">
            <div class="grid2-even">
              <div class="callout ok" style="border-radius:10px">
                <b style="display:block;margin-bottom:8px">S3 客户端 → ${secureEndpoint ? "HTTPS" : `TCP ${esc(ov.port)}`}</b>
                <div class="mono tiny" style="line-height:1.9">客户端 / SDK / rclone<br>↓<br>${esc(endpoint)}<br>↓<br>${secureEndpoint ? `反向代理 → 本机 ${esc(ov.port)} 端口` : `本机 ${esc(ov.port)} 端口`}</div>
                <div class="tiny dim" style="margin-top:8px">仅提供 S3 API，不提供管理页面。</div>
              </div>
              <div class="callout" style="border-radius:10px">
                <b style="display:block;margin-bottom:8px">管理员 → 飞牛统一网关</b>
                <div class="mono tiny" style="line-height:1.9">飞牛桌面 / 浏览器<br>↓<br>${esc(ov.gatewayPrefix)}<br>↓<br>Unix Socket（target/app.sock）</div>
                <div class="tiny dim" style="margin-top:8px">由飞牛校验登录态，仅管理员可进入。</div>
              </div>
            </div>
          </div>
        </div>
        <div class="grid2">
          <div class="card">
            <div class="card-head"><h2>公网访问入口</h2><span class="badge primary">内置反代优先</span></div>
            <div class="card-body">
              <p class="muted tiny" style="margin-top:0">S3 端口本身没有登录态，公网访问必须先加一层 HTTPS。三种常见做法：</p>
              <div class="kv">
                <div class="row"><span class="k"><b>内置反向代理</b></span><span class="v">选择飞牛证书即可，自动接管公网地址 <span class="badge ok">推荐</span></span></div>
                <div class="row"><span class="k">Lucky / Nginx</span><span class="v">已有反代设备时使用，Host 必须原样透传</span></div>
                <div class="row"><span class="k">frp / nps</span><span class="v">没有公网 IP 时，通过公网服务器中转</span></div>
              </div>
              <div class="b-actions" style="margin-top:12px">
                <a class="btn btn-primary" href="#/proxy">${icon("link")}打开反向代理</a>
                <a class="btn btn-ghost" href="#/guide">${icon("book")}查看使用说明</a>
              </div>
              <div class="callout warn" style="margin-top:14px">不要把 ${esc(ov.port)} 端口直接映射到公网：HTTP 明文会泄露签名与数据，且没有额外的访问控制。</div>
            </div>
          </div>
          <div class="card">
            <div class="card-head"><h2>上线前检查</h2></div>
            <div class="card-body">
              <div class="kv">
                ${checkRow("使用 HTTPS 访问", "防止凭据和对象内容在公网明文传输", true)}
                ${checkRow("限制来源 IP", "在反向代理或防火墙中只放行可信网络", true)}
                ${checkRow("使用独立密钥", "为每个客户端创建密钥，泄露后可单独停用", true)}
                ${checkRow("关闭匿名写入", "本服务不提供匿名 PUT；公共读桶仅允许匿名下载", true)}
                ${checkRow("定期轮换密钥", "在“访问密钥”页面删除旧密钥并创建新密钥", false)}
              </div>
            </div>
          </div>
        </div>
        <div class="card">
          <div class="card-head"><h2>端口修改</h2><span class="badge outline">应用中心</span></div>
          <div class="card-body">
            <div class="grid2-even">
              <div>
                <div class="kv">
                  <div class="row"><span class="k">${icon("server")}当前 S3 端口</span><span class="v"><b class="mono" style="font-size:15px">${esc(ov.port)}</b></span></div>
                  <div class="row"><span class="k">${icon("network")}监听地址</span><span class="v mono">0.0.0.0:${esc(ov.port)}</span></div>
                  <div class="row"><span class="k">${icon("shield")}管理端端口</span><span class="v">不占用 TCP 端口（使用飞牛网关）</span></div>
                </div>
              </div>
              <div>
                <div class="callout">
                  <b>安装时可自定义端口</b>：安装向导中填写 S3 TCP 端口。<br>
                  <b>安装后修改</b>：飞牛应用中心 → 轻量对象存储 → 应用设置 → 修改端口 → 保存。应用会自动重启并监听新端口。
                </div>
                <div class="tiny dim" style="margin-top:8px">修改端口后，请同步更新 S3 客户端、反向代理和防火墙规则。</div>
              </div>
            </div>
          </div>
        </div>
      </div>`);
    setCrumb();
  }

  async function renderFeedback() {
    page("");
    const [ov, settingsData] = await Promise.all([api("/api/overview"), api("/api/settings")]);
    state.overview = ov;
    state.settings = settingsData.settings;
    const info = [
      `版本：${state.session ? state.session.version : ov.version || "?"}`,
      `S3 端口：${ov.port || "?"}`,
      `Region：${ov.region || "?"}`,
      `Endpoint：${settingsData.settings.publicEndpoint || ov.endpoint || "?"}`,
      `数据目录：${ov.dataDir || "?"}`,
      `浏览器：${navigator.userAgent}`,
    ].join("\n");
    state.feedbackInfo = info;
    page(`
      <div class="page-head">
        <div><h1>意见反馈</h1><p>功能建议、问题与使用体验，欢迎到项目页评论区留言。</p></div>
        <div class="head-actions"><button class="btn btn-primary" data-act="open-feedback">${icon("external")}打开反馈区</button></div>
      </div>
      <div class="stack">
        <div class="card">
          <div class="card-head"><h2>如何反馈</h2><span class="badge">新窗口打开</span></div>
          <div class="card-body">
            <p class="muted">点击“打开反馈区”会在浏览器中新开窗口，进入项目页面的评论区。应用内不嵌入第三方页面，避免登录态、跨域与嵌入限制影响使用。</p>
            <div class="callout warn" style="margin-top:12px"><b>请勿公开敏感信息。</b>评论中不要粘贴 Access Key、Secret Key、访问令牌或公网地址。需要排查问题时，可复制下方环境信息，按需脱敏后再提供。</div>
          </div>
        </div>
        <div class="card">
          <div class="card-head"><h2>环境信息</h2><button class="btn btn-sm" data-act="copy-feedback-info">${icon("copy")}复制</button></div>
          <div class="card-body">
            <div class="code-block feedback-info"><pre>${esc(info)}</pre></div>
            <div class="help feedback-hint">这些信息有助于定位版本、端口和网络配置问题；复制前请确认不包含不希望公开的地址。</div>
          </div>
        </div>
      </div>`);
    setCrumb();
  }

  function restoreStatus(info, dataDir) {
    if (!info) return "";
    if (info.pending) {
      const p = info.pending;
      const label = p.scope === "full" ? "完整备份" : "仅元数据";
      return `<div class="callout warn" style="margin-top:12px">
        <b>待应用的恢复包</b>
        <p style="margin:4px 0">${esc(label)} · ${esc(p.source || "")}${p.size ? ` · ${fmtBytes(p.size)}` : ""}。重启应用后才会替换现有数据。</p>
        <div class="b-actions">
          ${info.restartAvailable ? `<button class="btn btn-sm btn-primary" data-act="restore-restart">立即重启并应用</button>` : `<span class="tiny dim" style="align-self:center">当前环境不支持自动重启，请手动重启应用。</span>`}
          <button class="btn btn-sm btn-ghost" data-act="restore-cancel">取消恢复</button>
        </div>
        ${info.error ? `<div class="tiny" style="margin-top:6px">${esc(info.error)}</div>` : ""}
      </div>`;
    }
    if (info.last) {
      return `<div class="callout" style="margin-top:12px">上次恢复：${info.last.scope === "full" ? "完整备份" : "仅元数据"}，${fmtDate(info.last.applied)} 已应用。旧数据保留在 <code class="mono">${esc(dataDir || "")}/.restore/${esc(info.last.backup || "")}</code>。</div>`;
    }
    return "";
  }

  function checkRow(title, text, done) {
    return `<div class="row"><span class="k">${icon(done ? "check" : "clock")}${esc(title)}</span><span class="v tiny dim" style="max-width:60%">${esc(text)}</span></div>`;
  }

  // ------------------------------------------------------------- proxy
  // The built-in listener terminates TLS with a certificate that fnOS already
  // manages. Users pick a domain and a port; PEM paths never enter the form.
  function proxyAddress(domain, port) {
    const host = String(domain || "").replace(/^\*\./, "").trim();
    if (!host) return "";
    const p = Number(port) || 9443;
    return p === 443 ? `https://${host}` : `https://${host}:${p}`;
  }

  function updateProxyPreview() {
    const input = document.getElementById("proxy-port");
    const out = document.getElementById("proxy-endpoint-preview");
    if (!out) return;
    const raw = Number(input && input.value);
    const port = raw >= 1 && raw <= 65535 ? raw : 9443;
    out.textContent = proxyAddress(state.proxy && state.proxy.certDomain, port) || "请先选择证书";
  }

  async function renderProxy() {
    page("");
    const [data, certData, logData] = await Promise.all([
      api("/api/settings"),
      api("/api/certificates").catch((err) => ({ certs: [], error: err.message })),
      api("/api/proxy-events?limit=50").catch(() => ({ items: [] })),
    ]);
    const settings = data.settings || {};
    const certs = (certData && certData.certs) || [];
    const logs = (logData && logData.items) || [];
    const usable = certs.filter((c) => c.readable && !c.expired);
    const fallback = usable.find((c) => c.used) || usable[0] || {};
    state.settings = settings;
    state.proxy = {
      enabled: !!settings.proxyEnabled,
      port: Number(settings.proxyPort) || 9443,
      certDomain: settings.proxyCertDomain || fallback.domain || "",
    };
    state.proxyUsable = new Set(usable.map((c) => c.domain));
    const draft = state.proxy;
    const network = data.network || {};
    const preview = proxyAddress(draft.certDomain, draft.port) || "请选择证书后自动生成";

    const certOption = (c) => {
      const on = c.domain === draft.certDomain;
      const bad = !c.readable || c.expired;
      const tags = [
        c.used ? `<span class="badge ok">系统正在使用</span>` : "",
        c.expired ? `<span class="badge danger">已过期</span>` : "",
        !c.readable ? `<span class="badge warn">不可读</span>` : "",
      ].filter(Boolean).join("");
      const meta = [];
      if (Array.isArray(c.sans) && c.sans.length) meta.push(`SAN ${c.sans.join(", ")}`);
      meta.push(`到期 ${c.expiresAt ? fmtDate(c.expiresAt) : "未知"}`);
      return `<button type="button" class="cert-option${on ? " selected" : ""}${bad ? " disabled" : ""}" data-act="pick-cert" data-domain="${esc(c.domain)}" role="radio" aria-checked="${on ? "true" : "false"}"${bad ? " disabled" : ""}>
        <span class="cert-radio" aria-hidden="true"></span>
        <span class="cert-main">
          <span class="cert-title"><b>${esc(c.domain)}</b>${tags}</span>
          <span class="cert-meta">${esc(meta.join(" · "))}</span>
          ${c.error ? `<span class="cert-error">${esc(c.error)}</span>` : ""}
        </span>
      </button>`;
    };

    const certBody = certs.length
      ? `<div class="cert-list" role="radiogroup" aria-label="飞牛证书">${certs.map(certOption).join("")}</div>`
      : `<div class="empty">
           <div class="e-icon">${icon("lock")}</div>
           <b>还没有可用的飞牛证书</b>
           <p>${esc((certData && certData.error) || "请先在飞牛系统设置 → 证书管理中添加并应用证书，然后刷新本页。")}</p>
         </div>`;

    page(`
      <div class="page-head">
        <div><h1>反向代理</h1><p>使用飞牛系统证书提供 HTTPS 入口，客户端可直接连接，无需额外的 Lucky / Nginx。</p></div>
        <div class="head-actions"><button class="btn btn-primary" data-act="save-proxy">${icon("check")}保存设置</button></div>
      </div>
      <div class="stack">
        <div class="card">
          <div class="card-head"><h2>HTTPS 入口</h2><span class="badge ${draft.enabled ? "ok" : ""}">${draft.enabled ? "已启用" : "未启用"}</span></div>
          <div class="card-body">
            <div class="grid2-even">
              <div class="field">
                <label class="check-row" for="proxy-enabled"><input type="checkbox" id="proxy-enabled"${draft.enabled ? " checked" : ""}><span>启用内置反向代理</span></label>
                <div class="help">关闭后只保留 S3 TCP ${esc(network.port)} 端口。</div>
              </div>
              <div class="field">
                <label for="proxy-port">HTTPS 端口</label>
                <input class="input" id="proxy-port" type="number" min="1" max="65535" inputmode="numeric" value="${draft.port}">
                <div class="help">默认 9443，不能与 S3 端口相同。使用 443 时链接会省略端口。</div>
              </div>
            </div>
            <div class="divider"></div>
            <div class="field">
              <span class="field-label">自动接管的公网地址</span>
              <div class="auto-address"><span class="mono" id="proxy-endpoint-preview">${esc(preview)}</span><span class="badge primary">${draft.enabled ? "已自动接管" : "启用后生效"}</span></div>
              <div class="help">启用后「公网 / 反向代理地址」会自动使用该地址，无需在通用设置页手填。</div>
            </div>
            <div class="callout" style="margin-top:14px">端口、证书或开关变更后需要重启应用才会重新监听；保存后按提示重启。</div>
          </div>
        </div>
        <div class="card">
          <div class="card-head"><h2>飞牛证书</h2><span class="badge">${usable.length ? `可选择 ${usable.length} 张` : "无可用证书"}</span></div>
          <div class="card-body">
            <p class="muted tiny" style="margin-top:0">证书来自飞牛 <b>系统设置 → 证书管理</b>。应用每 30 秒自动读取最新证书，续期后无需重新配置。</p>
            ${certBody}
            ${certs.length ? `<div class="help" style="margin-top:10px">灰色卡片表示证书已过期或当前运行用户无法读取私钥，修复后刷新即可选择。</div>` : ""}
          </div>
        </div>
        <div class="card">
          <div class="card-head"><h2>运行事件</h2><div class="log-tools"><span class="badge">${logs.length ? `最近 ${logs.length} 条` : "暂无事件"}</span><button class="btn btn-sm" data-act="refresh-proxy-events">${icon("refresh")}刷新</button></div></div>
          <div class="card-body">
            <p class="muted tiny" style="margin-top:0">只记录内置 HTTPS 入口的启动、证书加载与监听故障，不记录逐条访问请求。重启应用后重新开始记录。</p>
            <div id="proxy-events">${proxyEventsBody(logs)}</div>
          </div>
        </div>
        <div class="card">
          <div class="card-head"><h2>外部反向代理</h2><span class="badge">可选</span></div>
          <div class="card-body">
            <p class="muted tiny" style="margin-top:0">也可以继续使用 Lucky / Nginx 等外部工具。关键只有两点：Host 原样透传、请求体不设上限。</p>
            <div class="b-actions">
              <button class="btn" data-act="proxy-help">${icon("book")}查看配置教程</button>
              <a class="btn btn-ghost" href="#/settings">${icon("settings")}去通用设置填地址</a>
            </div>
            <div class="callout" style="margin-top:14px">响应头 <code class="mono">X-Debug-Host</code> 会返回服务端实际收到的 Host。预签名链接报 <code class="mono">SignatureDoesNotMatch</code> 时，先核对它是否与访问域名一致。</div>
          </div>
        </div>
        <div class="b-actions" style="justify-content:flex-end;padding-top:2px">
          <button class="btn btn-primary" data-act="save-proxy">${icon("check")}保存设置</button>
          <button class="btn" data-act="restart-proxy">${icon("refresh")}重启应用生效</button>
        </div>
      </div>`);
    document.getElementById("proxy-port")?.addEventListener("input", updateProxyPreview);
    setCrumb();
  }

  async function saveProxySettings() {
    const draft = state.proxy || {};
    const enabled = !!document.getElementById("proxy-enabled")?.checked;
    const port = Number(document.getElementById("proxy-port")?.value) || 0;
    const certDomain = draft.certDomain || "";
    if (port < 1 || port > 65535) {
      toast("HTTPS 端口需在 1-65535 之间", "err");
      return;
    }
    if (enabled && !certDomain) {
      toast("请先选择一张可用的飞牛证书", "err");
      return;
    }
    if (enabled && certDomain && state.proxyUsable && !state.proxyUsable.has(certDomain)) {
      toast("所选证书当前不可用，请重新选择", "err");
      return;
    }
    const prev = state.settings || {};
    const changed = enabled !== !!prev.proxyEnabled ||
      port !== (Number(prev.proxyPort) || 9443) ||
      certDomain !== (prev.proxyCertDomain || "");
    await api("/api/settings", {
      method: "PATCH",
      body: { proxyEnabled: enabled, proxyPort: port, proxyCertDomain: certDomain },
    });
    toast(changed ? "反向代理设置已保存，重启应用后生效" : "设置已保存", "ok");
    state.settings = null;
    await route();
  }

  // ------------------------------------------------------------- settings
  async function renderSettings() {
    page("");
    const [data, restoreData] = await Promise.all([
      api("/api/settings"),
      api("/api/restore").catch(() => null),
    ]);
    state.settings = data.settings;
    state.restore = restoreData;
    const network = data.network || {};
    page(`
      <div class="page-head">
        <div><h1>通用设置</h1><p>管理连接地址、跨域策略、上传限制、备份与界面外观。</p></div>
        <div class="head-actions"><button class="btn btn-primary" data-act="save-settings">${icon("check")}保存设置</button></div>
      </div>
      <div class="stack">
        <div class="card">
          <div class="card-head"><h2>连接与地址</h2><span class="badge">保存后生效</span></div>
          <div class="card-body">
            <div class="grid2-even">
              <div class="kv">
                <div class="row"><span class="k">S3 TCP 端口</span><span class="v"><b class="mono">${esc(network.port)}</b><a class="btn btn-sm btn-ghost" href="#/network">修改说明</a></span></div>
                <div class="row"><span class="k">区域 Region</span><span class="v mono">${esc(network.region)}</span></div>
                <div class="row"><span class="k">网关前缀</span><span class="v mono">${esc(network.gatewayPrefix)}</span></div>
              </div>
              <div class="field">
                <span class="field-label">公网 / 反向代理地址</span>
                ${state.settings.proxyEnabled
                  ? `<div class="auto-address"><span class="mono">${esc(state.settings.publicEndpoint || "—")}</span><span class="badge primary">内置反代接管</span></div>
                     <div class="help">已启用内置反向代理，分享链接会自动使用证书域名与 HTTPS 端口。修改请前往 <a href="#/proxy">反向代理</a>。</div>`
                  : `<input class="input" id="public-endpoint" placeholder="https://s3.example.com" value="${esc(state.settings.publicEndpoint || "")}">
                     <div class="help">用于页面展示和生成分享链接。留空时显示本机局域网 IP 与 S3 端口（仅 HTTP）；启用内置反代会自动填写，使用 Lucky / Nginx 时请填写对应的 HTTPS 地址。</div>
                     ${state.settings.publicEndpoint ? "" : `<div class="tiny dim" style="margin-top:6px">当前展示地址：<code class="mono">${esc(network.endpoint || "")}</code></div>`}`}
              </div>
            </div>
          </div>
        </div>
        <div class="grid2-even">
          <div class="card">
            <div class="card-head"><h2>跨域 CORS</h2><span class="badge">浏览器直传</span></div>
            <div class="card-body">
              <div class="field">
                <label for="cors-origins">允许的来源（每行一个）</label>
                <textarea class="textarea" id="cors-origins" placeholder="*">${esc((state.settings.corsOrigins || []).join("\n"))}</textarea>
                <div class="help">用于浏览器直传 / 直读对象。生产环境建议填写具体域名，不要使用 *。</div>
              </div>
            </div>
          </div>
          <div class="card">
            <div class="card-head"><h2>上传限制</h2></div>
            <div class="card-body">
              <div class="field">
                <label for="max-upload">单对象最大大小（MB）</label>
                <input class="input" id="max-upload" type="number" min="0" step="1" value="${state.settings.maxUploadSize ? Math.round(state.settings.maxUploadSize / (1024 * 1024)) : 0}">
                <div class="help">填 0 表示不限制。限制同时作用于 PUT 与分段上传的单个分段。</div>
              </div>
            </div>
          </div>
        </div>
        <div class="card">
          <div class="card-head"><h2>备份与恢复</h2><span class="badge">建议定期下载</span></div>
          <div class="card-body">
            <div class="grid2-even">
              <div>
                <div class="strong" style="margin-bottom:6px">完整备份</div>
                <p class="muted tiny" style="margin-top:0">包含元数据与所有存放在应用数据卷中的对象，适合整机迁移或灾备。绑定飞牛文件夹的桶不在其中，请单独备份对应目录。</p>
                <button class="btn" data-act="download-backup" data-scope="full">${icon("archive")}下载完整备份（.tar.gz）</button>
              </div>
              <div>
                <div class="strong" style="margin-bottom:6px">仅元数据</div>
                <p class="muted tiny" style="margin-top:0">只包含桶、对象索引、访问密钥与设置，体积很小，适合日常留档。恢复时停止应用、改名为 <code class="mono">meta.db</code>，覆盖 <code class="mono">${esc(network.dataDir || "数据目录")}/meta.db</code>。</p>
                <button class="btn" data-act="download-backup" data-scope="meta">${icon("database")}下载 meta.db</button>
              </div>
            </div>
            <div class="callout" style="margin-top:14px">备份在服务运行时流式生成，元数据来自一致性快照；对象较多时需要一段时间，期间读写不受影响。</div>
            <div class="divider"></div>
            <div class="strong" style="margin-bottom:6px">恢复备份</div>
            <p class="muted tiny" style="margin-top:0">上传管理端下载的备份文件。恢复包会先校验结构与 <code class="mono">meta.db</code>，通过后暂存，重启应用时才替换数据。</p>
            ${restoreStatus(state.restore, network.dataDir)}
            <div class="restore-upload">
              <div class="restore-pick" data-act="pick-restore-file" role="button" tabindex="0" aria-label="选择备份文件">
                ${icon("upload")}
                <span class="rp-text" id="restore-file-name">点击选择备份文件，或拖拽到此处</span>
              </div>
              <button class="btn btn-primary" data-act="restore-upload">${icon("archive")}上传并校验</button>
            </div>
            <div class="help feedback-hint"><code class="mono">.db</code> 只恢复元数据与索引；<code class="mono">.tar.gz</code> 同时恢复元数据和内部对象。</div>
            <input type="file" id="restore-file" accept=".db,.tar.gz,.tgz,application/gzip,application/octet-stream" hidden>
            <div class="callout" style="margin-top:12px"><b>恢复会覆盖现有数据。</b>应用会先把当前数据移动到数据目录下的 <code class="mono">.restore/backup-时间</code>，确认无误后可手动删除。绑定飞牛文件夹的桶不在备份中，需要单独恢复对应目录。</div>
          </div>
        </div>
        <div class="card">
          <div class="card-head"><h2>界面</h2></div>
          <div class="card-body">
            <div class="field" style="max-width:420px">
              <span class="field-label">外观</span>
              <div class="segmented" role="radiogroup" aria-label="外观">
                ${[["auto", "跟随飞牛桌面"], ["light", "浅色"], ["dark", "深色"]].map(([value, label]) => {
                  const on = themePreference() === value;
                  return `<button type="button" class="seg-btn${on ? " active" : ""}" data-act="theme-pick" data-theme="${value}" role="radio" aria-checked="${on ? "true" : "false"}">${label}</button>`;
                }).join("")}
              </div>
              <div class="help">默认跟随飞牛桌面的深色 / 浅色主题；手动选择后会保持该外观。</div>
            </div>
          </div>
        </div>
        <div class="card">
          <div class="card-head"><h2>关于</h2></div>
          <div class="card-body">
            <div class="grid3">
              <div><div class="tiny dim">版本</div><div class="strong">v${esc(state.session.version)}</div></div>
              <div><div class="tiny dim">数据位置</div><div class="mono">${esc(network.dataDir || "")}</div></div>
              <div><div class="tiny dim">管理入口</div><div class="mono">${esc(network.gatewayPrefix || "")}</div></div>
            </div>
            <div class="divider"></div>
            <div class="muted tiny">管理端通过飞牛统一网关访问，不额外占用 TCP 端口；S3 数据端口仅用于兼容 S3 协议的客户端。卸载应用前请备份应用数据卷。</div>
          </div>
        </div>
        <div class="b-actions" style="justify-content:flex-end;padding-top:2px">
          <button class="btn btn-primary" data-act="save-settings">${icon("check")}保存设置</button>
        </div>
      </div>`);
    setRestoreFile(state.restoreFile);
    const fileInput = document.getElementById("restore-file");
    fileInput?.addEventListener("change", (e) => setRestoreFile(e.target.files[0]));
    const pick = document.querySelector(".restore-pick");
    if (pick) {
      pick.addEventListener("dragover", (e) => { e.preventDefault(); pick.classList.add("drag-over"); });
      pick.addEventListener("dragleave", () => pick.classList.remove("drag-over"));
      pick.addEventListener("drop", (e) => {
        e.preventDefault();
        pick.classList.remove("drag-over");
        if (e.dataTransfer && e.dataTransfer.files.length) setRestoreFile(e.dataTransfer.files[0]);
      });
    }
    setCrumb();
  }

  // ------------------------------------------------------------- guide
  // Beginner-oriented handbook. It uses the real ports of this installation,
  // so the instructions stay accurate even without internet access.
  function outlineToc(items, act, key) {
    const mobile = typeof window.matchMedia === "function" && window.matchMedia("(max-width: 620px)").matches;
    return `<details class="guide-toc"${mobile ? "" : " open"}>
      <summary class="guide-toc-summary"><span>本页目录</span><span class="guide-toc-caret">${icon("next")}</span></summary>
      <nav class="guide-toc-list" aria-label="本页目录">
        ${items.map((s, i) => `<button data-act="${act}" data-${key}="${s.id}"><span>${String(i + 1).padStart(2, "0")}</span>${esc(s.title)}</button>`).join("")}
      </nav>
    </details>`;
  }

  // Keep the outline in sync with the visible section. Clicking an item marks
  // it immediately, then the spy waits until the smooth scroll arrives before
  // it starts following the page again.
  let tocSpy = null;

  function initTocSpy(key) {
    if (tocSpy) { tocSpy.cleanup(); tocSpy = null; }
    const buttons = Array.from(document.querySelectorAll(`.guide-toc-list button[data-${key}]`));
    if (!buttons.length) return;
    const sections = buttons
      .map((b) => ({ id: b.dataset[key], el: document.getElementById(`${key}-${b.dataset[key]}`) }))
      .filter((s) => s.el);
    if (!sections.length) return;

    let pending = "";
    let pendingAt = 0;
    const mark = (id) => {
      for (const b of buttons) {
        const on = b.dataset[key] === id;
        b.classList.toggle("active", on);
        if (on) b.setAttribute("aria-current", "true");
        else b.removeAttribute("aria-current");
      }
    };

    let raf = 0;
    const sync = () => {
      if (pending) {
        const target = sections.find((s) => s.id === pending);
        const atBottom = window.scrollY + window.innerHeight >= document.documentElement.scrollHeight - 8;
        // Still travelling to the clicked section: keep its highlight. When
        // the page is already at the bottom the target can never reach the
        // top, so release the lock instead of freezing the outline.
        if (target && target.el.getBoundingClientRect().top > 120 && !atBottom && Date.now() - pendingAt < 1500) return;
        pending = "";
      }
      let id = sections[0].id;
      for (const s of sections) {
        if (s.el.getBoundingClientRect().top <= 150) id = s.id;
      }
      if (window.scrollY + window.innerHeight >= document.documentElement.scrollHeight - 8) {
        id = sections[sections.length - 1].id;
      }
      mark(id);
    };
    const onScroll = () => {
      if (raf) return;
      raf = requestAnimationFrame(() => { raf = 0; sync(); });
    };

    window.addEventListener("scroll", onScroll, { passive: true });
    window.addEventListener("resize", onScroll, { passive: true });
    sync();
    tocSpy = {
      jump(id) {
        pending = id;
        pendingAt = Date.now();
        mark(id);
      },
      cleanup() {
        window.removeEventListener("scroll", onScroll);
        window.removeEventListener("resize", onScroll);
        if (raf) cancelAnimationFrame(raf);
      },
    };
  }

  function closeToc(el) {
    const toc = el.closest("details.guide-toc");
    if (toc && typeof window.matchMedia === "function" && window.matchMedia("(max-width: 620px)").matches) {
      toc.open = false;
    }
  }

  // 侧栏“对接案例”跳转到开发文档里的客户端案例章节。
  function scrollToDocSection(id) {
    const target = document.getElementById(`doc-${id}`);
    if (!target) return;
    if (tocSpy) tocSpy.jump(id);
    target.scrollIntoView({ behavior: "smooth", block: "start" });
  }

  async function renderGuide() {
    page("");
    const ov = state.overview || await api("/api/overview");
    state.overview = ov;
    const port = Number(ov.port) || 9100;
    const region = ov.region || "us-east-1";
    const code = (body) => `<div class="code-block"><button class="btn btn-sm btn-copy" data-act="copy" data-copy="${esc(body)}">${icon("copy")}复制</button><pre>${esc(body)}</pre></div>`;
    const link = (route, text) => `<a href="#/${route}">${esc(text)}</a>`;
    const sections = [
      {
        id: "basics",
        title: "先认识这些名词",
        badge: "零基础",
        body: `
          <p>fnOS OSS（轻量对象存储）是运行在飞牛 NAS 上的私有对象存储。你可以把它理解成一个“只负责存文件”的网盘后端：手机备份、电脑同步、图床、监控录像等程序，只要支持 S3 协议，就能把文件存到这里，而不必经过第三方云盘。</p>
          <div class="kv">
            <div class="row"><span class="k">管理端</span><span class="v">飞牛桌面里的图形界面，地址是 <code class="mono">/app/fnos-oss</code></span></div>
            <div class="row"><span class="k">S3 端口</span><span class="v"><b class="mono">${port}</b>，只传输文件，不提供管理界面</span></div>
            <div class="row"><span class="k">Region</span><span class="v mono">${region}</span></div>
            <div class="row"><span class="k">局域网 Endpoint</span><span class="v mono">http://NAS-IP:${port}</span></div>
          </div>
          <h4 class="guide-sub">必须搞懂的 6 个词</h4>
          <ul class="docs-list">
            <li><b>Endpoint（服务地址）</b>客户端要连接的地址。局域网是 <code class="mono">http://NAS-IP:${port}</code>；配好公网访问后是 <code class="mono">https://你的域名</code>。</li>
            <li><b>Bucket（存储桶）</b>存放对象的“大文件夹”。一个桶可以放无数文件，桶名全小写、3-63 位。</li>
            <li><b>Object（对象）</b>真正存进去的文件，用“对象键”定位，例如 <code class="mono">photos/2026/a.jpg</code>。</li>
            <li><b>Access Key / Secret Key</b>客户端的账号和密码。<b>Secret Key 只在创建时显示一次</b>，丢了只能重新创建。它等同于完整读写权限，绝对不要发到群里或截图。</li>
            <li><b>Path style（路径风格）</b>几乎所有第三方 S3 客户端都必须手动开启，否则会报 301。地址形态是 <code class="mono">域名/桶名/对象键</code>。</li>
            <li><b>反向代理</b>在 NAS 前面加一个“门卫”，替 NAS 完成 HTTPS 加密，并把公网请求转给 S3 端口。内置反代就是应用自带的门卫。</li>
          </ul>
          <div class="callout" style="margin-top:12px"><b>管理端不要暴露到公网。</b>管理端只能通过飞牛桌面或飞牛统一网关进入。下文所有反向代理、穿透方案都只转发 S3 端口，不要转发 <code class="mono">/app/fnos-oss</code>。</div>
        `,
      },
      {
        id: "quickstart",
        title: "5 分钟快速上手",
        badge: "第一次使用",
        body: `
          <p>第一次使用，按下面顺序做一遍即可。整个过程不需要命令行。</p>
          <ol class="docs-steps">
            <li><b>确认应用在运行。</b>左侧底部显示“服务状态：运行中”。如果刚安装，先在飞牛应用中心启动一次。</li>
            <li><b>新建存储桶。</b>左侧「存储桶」→「新建存储桶」，例如 <code class="mono">photos</code>。需要直接读写飞牛文件夹时，可在新建时绑定目录。</li>
            <li><b>准备访问密钥。</b>左侧「访问密钥」。可以复制默认密钥，也可以为每台设备单独新建一对，方便以后单独停用。</li>
            <li><b>测试连接。</b>左侧「连接配置」会按当前地址生成 AWS CLI、rclone、S3 Browser 等示例，复制即可使用。</li>
            <li><b>上传第一个文件。</b>在桶详情页点上传，或让客户端执行上传。成功后可在网页里预览、下载、生成分享链接。</li>
            <li><b>需要外网访问时</b>，继续看下面的“选哪种公网方案”，四选一即可。</li>
          </ol>
          ${code(`# 用 AWS CLI 验证（把密钥换成你自己的）
export AWS_ACCESS_KEY_ID='你的 Access Key'
export AWS_SECRET_ACCESS_KEY='你的 Secret Key'
export AWS_DEFAULT_REGION='${region}'

aws --endpoint-url http://NAS-IP:${port} s3 ls
aws --endpoint-url http://NAS-IP:${port} s3 mb s3://test-bucket
aws --endpoint-url http://NAS-IP:${port} s3 cp ./photo.jpg s3://test-bucket/photo.jpg`)}
          <p class="docs-note">第一次执行 <code class="mono">aws s3 ls</code> 没有任何输出是正常的，说明连接成功且还没有桶。报错请直接看文末的常见问题。</p>
        `,
      },
      {
        id: "lan",
        title: "局域网直连",
        badge: "同网段",
        body: `
          <p>手机、电脑和 NAS 在同一个路由器下时，不需要任何公网配置，直接连局域网地址即可。</p>
          <div class="kv">
            <div class="row"><span class="k">Endpoint</span><span class="v mono">http://NAS-IP:${port}</span></div>
            <div class="row"><span class="k">Region</span><span class="v mono">${region}</span></div>
            <div class="row"><span class="k">寻址方式</span><span class="v">Path style</span></div>
            <div class="row"><span class="k">签名</span><span class="v">AWS Signature V4</span></div>
          </div>
          <ol class="docs-steps">
            <li><b>找到 NAS 的局域网 IP。</b>飞牛桌面 → 系统设置 → 网络，形如 <code class="mono">192.168.1.20</code>。建议在路由器里给 NAS 绑定固定 IP。</li>
            <li><b>放行端口。</b>飞牛防火墙或路由器防火墙放行 TCP <b>${port}</b>，只对局域网放行即可。</li>
            <li><b>验证服务。</b>浏览器打开 <code class="mono">http://NAS-IP:${port}</code>，出现一段 S3 XML（通常是 AccessDenied）说明端口通了；打不开则是防火墙、端口或服务状态的问题。</li>
            <li><b>填写客户端。</b>Endpoint 不要写 <code class="mono">localhost</code>，手机与电脑都要写 NAS 的局域网 IP。</li>
          </ol>
          <div class="callout warn" style="margin-top:12px">局域网地址是 <b>HTTP 明文</b>，只适合可信家庭 / 办公网络。不要把 ${port} 端口直接映射到公网，密钥和数据都会被明文传输。</div>
        `,
      },
      {
        id: "choice",
        title: "选哪种公网方案",
        badge: "四选一",
        body: `
          <p>公网访问只有四种做法。先按自己的条件选一种，<b>不要同时开多个入口</b>，否则分享链接的域名和端口很容易对不上。</p>
          <div class="table-wrap"><table class="table">
            <thead><tr><th>方案</th><th>适合的情况</th><th>需要准备</th><th>最终地址</th></tr></thead>
            <tbody>
              <tr><td><b>内置反向代理</b><br><span class="tiny dim">最推荐</span></td><td>有公网 IP，或路由器能做端口映射；不想额外装软件</td><td>飞牛证书 + 一个域名 + 放行 9443</td><td><code class="mono">https://域名:9443</code></td></tr>
              <tr><td><b>Lucky / Nginx</b></td><td>已经有反代设备，或要和其他网站共用 443</td><td>反代软件 + 证书</td><td><code class="mono">https://域名</code></td></tr>
              <tr><td><b>frp</b></td><td>没有公网 IP，只有一台公网服务器</td><td>公网服务器 + 域名</td><td><code class="mono">https://域名:9443</code></td></tr>
              <tr><td><b>nps</b></td><td>已有现成的 nps 服务端，NAS 只跑客户端</td><td>公网服务器 + 域名</td><td><code class="mono">https://域名:9443</code></td></tr>
            </tbody>
          </table></div>
          <h4 class="guide-sub">一句话选择</h4>
          <ul class="docs-list">
            <li>能登录路由器做端口映射 → 用 <b>内置反向代理</b>，最省事，证书还能自动续期。</li>
            <li>家里已有一台跑 Lucky / Nginx 的设备 → 用 <b>自行反代</b>，把 S3 端口接进去。</li>
            <li>宽带没有公网 IP（大内网 / CGNAT），但有一台云服务器 → 用 <b>frp 或 nps</b>，二选一。</li>
          </ul>
          <div class="callout" style="margin-top:12px">不确定有没有公网 IP：在 NAS 上访问“我的 IP”类网站查到公网地址，再对比路由器 WAN 口地址。两者不一致，基本就是运营商大内网，端口映射不会生效，应选 frp / nps。</div>
        `,
      },
      {
        id: "builtin",
        title: "内置反向代理（推荐）",
        badge: "零额外软件",
        body: `
          <p>内置反向代理由应用自己监听 HTTPS，证书直接读取飞牛“证书管理”里的证书。不需要安装 Lucky / Nginx，也不会额外占用管理端端口。</p>
          <h4 class="guide-sub">第一步：准备一张飞牛证书</h4>
          <ol class="docs-steps">
            <li>打开飞牛桌面 → <b>系统设置 → 证书管理</b>（部分版本在“网络设置 → 证书”）。</li>
            <li>点“添加证书”。可以用 Let's Encrypt 免费申请，也可以上传已有的 <code class="mono">fullchain.pem</code> 与 <code class="mono">privkey.pem</code>。</li>
            <li>证书域名必须和以后访问用的域名完全一致，例如都给 <code class="mono">s3.example.com</code> 申请。域名不一致，浏览器会提示证书不受信任。</li>
            <li>申请完成后点“应用”，确认证书状态正常、未过期。</li>
          </ol>
          <p class="docs-note">Let's Encrypt 申请时如果 80 / 443 端口被占用或运营商封锁，请在飞牛里选择 DNS 验证方式。证书续期后应用会在 30 秒内自动读取，不需要回来重新导入。</p>
          <h4 class="guide-sub">第二步：在应用里启用</h4>
          <ol class="docs-steps">
            <li>打开左侧「反向代理」。</li>
            <li>勾选“启用内置反向代理”。</li>
            <li>在“飞牛证书”里点选刚准备好的证书。灰色卡片表示证书已过期或当前用户读不到私钥，不能选。</li>
            <li>填写 HTTPS 端口，默认 <b>9443</b>。不建议用 443，因为飞牛自己的网页很可能已经占用；9443 也更少被运营商封锁。</li>
            <li>点右上角“保存设置”，再点“重启应用生效”。端口和开关的变更必须重启才会重新监听。</li>
          </ol>
          <div class="kv">
            <div class="row"><span class="k">自动生成的公网地址</span><span class="v mono">https://证书域名:9443</span></div>
            <div class="row"><span class="k">端口填 443 时</span><span class="v mono">https://证书域名</span></div>
            <div class="row"><span class="k">证书检查间隔</span><span class="v">30 秒热重载，续期不用重启</span></div>
          </div>
          <h4 class="guide-sub">第三步：把入口开放到公网</h4>
          <ol class="docs-steps">
            <li><b>端口映射。</b>登录路由器，把公网 TCP <b>9443</b> 转发到 NAS 的局域网 IP 与 9443 端口。只映射这一个端口即可，${port} 不要映射。</li>
            <li><b>DDNS。</b>公网 IP 会变的话，在路由器或飞牛里开启 DDNS，把 <code class="mono">s3.example.com</code> 指向家里公网 IP。</li>
            <li><b>放行防火墙。</b>飞牛防火墙放行 9443；如果 NAS 前面还有光猫路由，光猫也要做桥接或再映射一层。</li>
            <li><b>验证。</b>用手机流量（不要连家里 Wi-Fi）执行下面的命令，或在浏览器打开地址。</li>
          </ol>
          ${code(`curl -sI "https://s3.example.com:9443/" | grep -i x-debug-host

# 返回示例：x-debug-host: s3.example.com:9443
# 能返回响应头就说明 HTTPS、端口、Host 都通了；403 是未签名请求的正常结果`)}
          <h4 class="guide-sub">启用后会发生什么</h4>
          <ul class="docs-list">
            <li>「通用设置 → 公网 / 反向代理地址」会自动变成 <code class="mono">https://证书域名:9443</code>，变成只读，不需要手填。</li>
            <li>网页里的分享链接、预签名下载链接会自动使用 HTTPS 域名，复制出去就能直接访问。</li>
            <li>局域网客户端仍可继续用 <code class="mono">http://NAS-IP:${port}</code>，两个入口可以并存。</li>
            <li>「反向代理 → 运行事件」会记录入口启动、证书加载与监听故障，可用来确认 HTTPS 入口是否正常。</li>
            <li>管理端不会被代理，仍只能从飞牛桌面进入。</li>
          </ul>
          <div class="callout warn" style="margin-top:12px"><b>常见坑：</b>证书域名与访问域名不一致；路由器只映射了 80 / 443 没映射 9443；光猫后面还有一层 NAT；运营商封锁 443。遇到打不开时按这四项逐一排查。</div>
        `,
      },
      {
        id: "external",
        title: "自行反向代理（Lucky / Nginx）",
        badge: "进阶",
        body: `
          <p>如果已有 Lucky、Nginx、宝塔或 1Panel，可以让它们负责 HTTPS，应用只保留 S3 端口。<b>请先关闭内置反向代理</b>，否则公网地址会被内置入口自动接管。</p>
          <h4 class="guide-sub">四条通用规则</h4>
          <ul class="docs-list">
            <li><b>后端地址：</b><code class="mono">http://127.0.0.1:${port}</code>（反代软件和 NAS 在同一台机器时）。</li>
            <li><b>Host 必须原样透传：</b>Nginx 用 <code class="mono">$http_host</code>，Lucky 关闭“使用目标地址 Host”。S3 签名包含 Host，改了就报 SignatureDoesNotMatch。</li>
            <li><b>不限制请求体：</b>Nginx 设 <code class="mono">client_max_body_size 0</code>，Lucky 把上传大小上限调到 0 或很大。</li>
            <li><b>调大超时：</b>大文件上传可能持续几十分钟，读写超时建议 3600 秒。</li>
          </ul>
          <h4 class="guide-sub">Lucky 配置步骤</h4>
          <ol class="docs-steps">
            <li>打开 Lucky → Web 服务 → 添加子规则，前端填写 <code class="mono">s3.example.com</code>，开启 HTTPS 并选择证书。</li>
            <li>后端地址填 <code class="mono">http://127.0.0.1:${port}</code>，开启路径透传。</li>
            <li>关闭“使用目标地址 Host 请求头”（不同版本叫法略有差异）。</li>
            <li>自定义 Nginx 配置里加入 <code class="mono">proxy_set_header Host $http_host;</code>。</li>
            <li>请求体上限设为 0（不限制），读写超时调到 3600 秒。</li>
            <li>保存后，在“通用设置 → 公网 / 反向代理地址”填 <code class="mono">https://s3.example.com</code>（端口不是 443 时带上端口）。</li>
          </ol>
          <h4 class="guide-sub">Nginx 配置示例</h4>
          ${code(`server {
    listen 443 ssl;
    listen [::]:443 ssl;
    server_name s3.example.com;

    ssl_certificate     /path/to/fullchain.pem;
    ssl_certificate_key /path/to/privkey.pem;

    client_max_body_size 0;
    proxy_http_version 1.1;
    proxy_request_buffering off;

    location / {
        proxy_pass http://127.0.0.1:${port};
        proxy_set_header Host $http_host;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_read_timeout 3600s;
        proxy_send_timeout 3600s;
        add_header X-Debug-Host $http_host always;
    }
}`)}
          <p><b>宝塔 / 1Panel：</b>新建网站并申请证书，再添加反向代理，目标 URL 填 <code class="mono">http://127.0.0.1:${port}</code>，发送域名填 <code class="mono">$http_host</code>，关闭缓存，请求体上限设为 0。</p>
          <h4 class="guide-sub">验证 Host 是否正确</h4>
          ${code(`curl -sI "https://s3.example.com/" | grep -i x-debug-host`)}
          <p>返回值应与浏览器访问的域名（带端口）完全一致。不一致时先改 Host 透传，再测试客户端；否则预签名链接一定失败。</p>
        `,
      },
      {
        id: "frp",
        title: "frp 内网穿透",
        badge: "无公网 IP",
        body: `
          <p>frp 由两部分组成：<b>frps</b> 跑在有公网 IP 的服务器上，<b>frpc</b> 跑在 NAS 上。frpc 主动向外连接，所以家里不需要公网 IP，也不用在路由器做端口映射。</p>
          <div class="callout" style="margin-top:12px"><b>推荐拓扑：</b>公网服务器只搬 TCP，不碰证书。NAS 的内置反代继续负责 HTTPS，frp 把 9443 原样映射到公网服务器的 9443。这样配置最少，证书和分享链接都能直接复用。</div>
          <h4 class="guide-sub">第一步：在公网服务器启动 frps</h4>
          ${code(`# frps.toml（frp v0.52 及以上使用 TOML）
bindPort = 7000
auth.token = "换成一段足够长的随机字符串"

# 只允许客户端使用 9443 这一个远程端口
allowPorts = [
  { start = 9443, end = 9443 }
]`)}
          ${code(`# 启动（前台试运行，确认无误后再做成系统服务）
./frps -c frps.toml`)}
          <ol class="docs-steps">
            <li>云服务器安全组和系统防火墙放行 <b>7000</b>（frpc 连接）与 <b>9443</b>（对外访问）。</li>
            <li>把域名 <code class="mono">s3.example.com</code> 的 A 记录指向这台服务器的公网 IP。</li>
          </ol>
          <h4 class="guide-sub">第二步：在 NAS 上启动 frpc</h4>
          ${code(`# frpc.toml
serverAddr = "47.100.0.10"        # 换成你的公网服务器 IP 或域名
serverPort = 7000
auth.token = "与 frps 完全一致"

[[proxies]]
name = "fnos-oss"
type = "tcp"
localIP = "127.0.0.1"
localPort = 9443                   # 内置反代的 HTTPS 端口
remotePort = 9443                  # 公网服务器上对外开放的端口`)}
          ${code(`# 在 NAS 上解压 frp 后执行
./frpc -c frpc.toml`)}
          <p>看到 <code class="mono">start proxy success</code> 就表示隧道建立成功。此时用手机流量访问：</p>
          ${code(`https://s3.example.com:9443`)}
          <h4 class="guide-sub">为什么端口必须一致</h4>
          <p>内置反代会按自己的 HTTPS 端口生成分享链接。如果 NAS 上是 9443，而 frp 的 <code class="mono">remotePort</code> 写成 19443，分享链接仍然是 <code class="mono">https://域名:9443</code>，外网当然打不开。<b>要么两边都保持 9443</b>，要么把内置反代端口和 frp 的 remotePort 一起改成 443。</p>
          <div class="callout warn" style="margin-top:12px"><b>不要直接穿透 ${port} 端口。</b>那是 HTTP 明文，Secret Key 和文件内容会裸奔在公网上。只有临时排错时才考虑，排错完立刻关闭。</div>
          <h4 class="guide-sub">开机自启</h4>
          <p>把 frpc 注册成 systemd 服务，NAS 重启后会自动重连：</p>
          ${code(`# /etc/systemd/system/frpc.service
[Unit]
Description=frp client
After=network-online.target
Wants=network-online.target

[Service]
ExecStart=/usr/local/bin/frpc -c /etc/frp/frpc.toml
Restart=always
RestartSec=5

[Install]
WantedBy=multi-user.target`)}
          ${code(`sudo systemctl daemon-reload
sudo systemctl enable --now frpc
sudo systemctl status frpc`)}
          <p class="docs-note">frpc 换成 Docker 运行时，需要加 <code class="mono">--network host</code>，否则容器里的 <code class="mono">127.0.0.1</code> 指向容器自己，连不到 NAS 的 9443。</p>
        `,
      },
      {
        id: "nps",
        title: "nps 内网穿透",
        badge: "客户端配置",
        body: `
          <p>如果公网服务器上已经运行 nps 服务端，NAS 这边只需要跑一个 npc 客户端。服务端和端口放行由 nps 管理员维护，这里只说明客户端如何配套使用。</p>
          <h4 class="guide-sub">第一步：在 nps 服务端新增客户端</h4>
          <ol class="docs-steps">
            <li>在 nps 服务端新增一个客户端，复制生成的 <b>vkey</b>。</li>
            <li>服务器放行 <b>8024</b>（npc 连接）和 <b>9443</b>（对外访问）。</li>
            <li>域名 <code class="mono">s3.example.com</code> 的 A 记录指向这台服务器。</li>
          </ol>
          <h4 class="guide-sub">第二步：在 NAS 运行 npc</h4>
          <p>使用 host 网络，npc 才能访问本机内置反代的 9443 端口。</p>
          ${code(`docker run -d --name npc --restart=always --network host \\
  ffdfgdfg/npc -server=服务器IP:8024 -vkey=你的vkey`)}
          <h4 class="guide-sub">第三步：新增 TCP 隧道</h4>
          <ol class="docs-steps">
            <li>在 nps 服务端新增 TCP 隧道。</li>
            <li>监听端口填 <b>9443</b>，目标地址填 <code class="mono">127.0.0.1:9443</code>。</li>
            <li>保存后状态变为“在线”，用手机流量访问 <code class="mono">https://s3.example.com:9443</code>。</li>
          </ol>
          <div class="callout" style="margin-top:12px"><b>域名代理模式（可选）：</b>nps 也能像 Nginx 一样按域名反代到 <code class="mono">127.0.0.1:${port}</code>。但必须在 nps 里保留原始 Host，否则 S3 签名会失败；不熟悉时优先用上面的 TCP 隧道，让 NAS 的内置反代处理 HTTPS。</div>
        `,
      },
      {
        id: "ports",
        title: "端口与方案速查",
        badge: "速查",
        body: `
          <h4 class="guide-sub">端口对照表</h4>
          <div class="table-wrap"><table class="table">
            <thead><tr><th>端口</th><th>用途</th><th>是否暴露公网</th></tr></thead>
            <tbody>
              <tr><td class="mono">${port}</td><td>S3 API（HTTP，内网直连）</td><td>不要</td></tr>
              <tr><td class="mono">9443</td><td>内置反代 HTTPS</td><td>只暴露这一个</td></tr>
              <tr><td class="mono">7000</td><td>frps 接收 frpc 连接</td><td>是（仅 frp）</td></tr>
              <tr><td class="mono">8024</td><td>nps 接收 npc 连接</td><td>是（仅 nps）</td></tr>
            </tbody>
          </table></div>
          <h4 class="guide-sub">推荐组合</h4>
          <ul class="docs-list">
            <li><b>有公网 IP：</b>路由器映射 9443 → NAS 9443，启用内置反代，结束。</li>
            <li><b>无公网 IP：</b>NAS 启用内置反代，frpc 把 9443 → 公网服务器 9443，结束。</li>
            <li><b>无公网 IP，且必须用 443 域名访问：</b>公网服务器装 Nginx / Lucky，frp 把 NAS 的 ${port} 穿透到服务器本地 19100，再由 Nginx 反代并配置证书，最后在通用设置填 <code class="mono">https://s3.example.com</code>。</li>
          </ul>
          <div class="callout" style="margin-top:12px">无论选哪种，最终只保留一个客户端入口。切换方案时先在「通用设置」确认“公网 / 反向代理地址”与新入口一致，再更新客户端的 Endpoint。</div>
        `,
      },
      {
        id: "security",
        title: "安全清单",
        badge: "必读",
        body: `
          <ul class="docs-list">
            <li><b>只开一个入口。</b>内置反代、外部反代、frp、nps 不要叠加暴露；分享链接只认真实使用的那个地址。</li>
            <li><b>公网必须 HTTPS。</b>HTTP 会让 Secret Key、对象内容和签名全部明文传输。</li>
            <li><b>密钥分开。</b>每台设备一对 Access Key，丢失时只停用那一对；Secret Key 不截图、不进聊天记录。</li>
            <li><b>CORS 不要长期用 *。</b>浏览器直传时在「通用设置」填写具体站点域名。</li>
            <li><b>限制上传大小。</b>按业务在「通用设置 → 上传限制」设置单对象上限，避免磁盘被意外占满。</li>
            <li><b>管理端不进反代。</b>只转发 S3 端口，<code class="mono">/app/fnos-oss</code> 由飞牛网关负责鉴权。</li>
            <li><b>定期备份。</b>「通用设置 → 备份与恢复」导出 <code class="mono">.tar.gz</code>；绑定飞牛文件夹的桶要单独备份目录。</li>
            <li><b>看日志。</b>分享链接异常、客户端 403 时先看“运行日志”或意见反馈页的诊断信息，再改配置。</li>
            <li><b>及时更新。</b>升级前先备份，升级后重新确认端口、证书和客户端连接。</li>
          </ul>
        `,
      },
      {
        id: "faq",
        title: "常见问题",
        badge: "排错",
        body: `
          <div class="docs-faq">
            <p><b>客户端报 403 SignatureDoesNotMatch</b>九成是 Host 或密钥不对。先核对 Access Key / Secret Key、Region 是否为 <code class="mono">${region}</code>、客户端是否 SigV4；反代场景用 <code class="mono">X-Debug-Host</code> 检查 Host 是否被改写；最后检查 NAS 与客户端时间是否准确。</p>
            <p><b>报 301 / PermanentRedirect</b>客户端没开 path style。rclone、S3 Browser、Cyberduck 等都要在高级设置里手动打开“路径风格 / Path style”。</p>
            <p><b>连接被拒绝 / 超时</b>按顺序检查：服务是否运行 → 端口 ${port} 是否被改过 → 飞牛防火墙 → 路由器映射 → 运营商是否封锁端口。局域网先通，再查公网。</p>
            <p><b>大文件上传 413 或中途断开</b>反向代理的请求体上限或超时太小。Nginx 设 <code class="mono">client_max_body_size 0</code>、<code class="mono">proxy_read_timeout 3600s</code>，并关闭请求缓冲。</p>
            <p><b>浏览器提示证书不受信任</b>证书域名与访问域名不一致、证书链不完整或证书已过期。回飞牛证书管理检查，并在内置反代页重新选择证书后重启。</p>
            <p><b>分享链接还是局域网地址</b>没有启用内置反代，也没有在通用设置填写公网地址。二选一配置后刷新页面。</p>
            <p><b>启用内置反代后公网地址不能编辑</b>这是正常行为，地址由证书域名与 HTTPS 端口自动生成。要手填地址，先关闭内置反代。</p>
            <p><b>frp / nps 显示在线但打不开</b>检查远端端口与内置反代端口是否一致、云安全组是否放行、域名是否解析到公网服务器、证书是否包含该域名。</p>
            <p><b>管理端打不开或提示需要飞牛管理员</b>管理端只接受飞牛网关注入的登录态，不能通过 S3 端口或反代域名访问，请从飞牛桌面图标进入。</p>
            <p><b>换了路由器或 NAS IP 变了</b>更新端口映射、DDNS 和客户端 Endpoint；局域网客户端改用新的 NAS IP。</p>
          </div>
        `,
      },
      {
        id: "more",
        title: "更多入口",
        badge: "",
        body: `
          <p>常用功能都集中在左侧：</p>
          <ul class="docs-list">
            <li>${link("connect", "连接配置")}：按当前地址生成 AWS CLI、rclone、S3 Browser 示例。</li>
            <li>${link("proxy", "反向代理")}：启用内置 HTTPS 入口、选择飞牛证书、查看外部反代教程。</li>
            <li>${link("settings", "通用设置")}：公网地址、CORS、上传限制、备份恢复与外观。</li>
            <li>${link("network", "网络安全")}：端口、访问路径与公网暴露前的安全检查。</li>
          </ul>
          <div class="b-actions" style="margin-top:14px">
            <a class="btn" href="#/proxy">${icon("link")}打开反向代理</a>
            <a class="btn" href="#/connect">${icon("plug")}去连接配置</a>
            <a class="btn btn-ghost" href="#/docs">${icon("book")}打开开发文档</a>
          </div>
          <p class="docs-note">本页内容与当前版本 v${esc((state.session || {}).version || "—")} 对应。配置界面若与文字略有差异，以飞牛系统和你使用的反代软件版本为准。</p>
        `,
      },
    ];
    page(`
      <div class="page-head">
        <div><h1>使用说明</h1><p>从零开始：局域网连接、内置反向代理、自行反代，以及 frp / nps 内网穿透。</p></div>
        <div class="head-actions"><a class="btn" href="#/connect">${icon("plug")}连接配置</a><a class="btn btn-primary" href="#/proxy">${icon("link")}反向代理</a></div>
      </div>
      <div class="guide-layout">
        ${outlineToc(sections, "guide-jump", "guide")}
        <div class="guide-main">
          ${sections.map((s, i) => `<section class="card guide-card" id="guide-${s.id}">
            <div class="card-head"><h2><span class="guide-num">${String(i + 1).padStart(2, "0")}</span>${esc(s.title)}</h2>${s.badge ? `<span class="badge">${esc(s.badge)}</span>` : ""}</div>
            <div class="card-body">${s.body}</div>
          </section>`).join("")}
        </div>
      </div>`);
    setCrumb();
    initTocSpy("guide");
  }

  // ------------------------------------------------------------- page helpers
  function page(html) {
    const el = pageEl();
    if (!el) return;
    if (html && tocSpy) { tocSpy.cleanup(); tocSpy = null; }
    el.innerHTML = html || `<div class="card"><div class="card-body"><div class="empty"><div class="e-icon">${icon("refresh")}</div><b>正在加载…</b></div></div></div>`;
  }

  // ------------------------------------------------------------- actions
  async function copyText(text) {
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      const ta = document.createElement("textarea");
      ta.value = text;
      ta.style.position = "fixed";
      ta.style.opacity = "0";
      document.body.appendChild(ta);
      ta.select();
      document.execCommand("copy");
      ta.remove();
    }
    toast("已复制到剪贴板", "ok");
  }

  function toast(message, type = "") {
    const el = document.createElement("div");
    el.className = `toast ${type}`;
    el.innerHTML = `${icon(type === "err" ? "alert" : "check")}<span>${esc(message)}</span>`;
    toastRoot.appendChild(el);
    setTimeout(() => { el.style.opacity = "0"; el.style.transition = "opacity .2s"; setTimeout(() => el.remove(), 220); }, 3200);
  }

  function modal(html, opts = {}) {
    closeModal();
    const mask = document.createElement("div");
    mask.className = "modal-mask";
    mask.innerHTML = `<div class="modal ${opts.wide ? "wide" : ""} ${opts.className || ""}" role="dialog" aria-modal="true">${html}</div>`;
    modalRoot.appendChild(mask);
    const first = mask.querySelector("input, textarea, select, button");
    if (first) setTimeout(() => first.focus(), 30);
    return mask;
  }
  function closeModal() {
    modalRoot.querySelectorAll(".modal-mask").forEach((el) => el.remove());
  }

  // ------------------------------------------------------------- preview
  function openPreview(bucket, key) {
    const all = state.objects || [];
    const target = all.find((o) => o.key === key);
    if (target && !previewKind(target) && heicObject(target)) {
      heicModal(bucket, target);
      return;
    }
    const items = all.filter((o) => previewKind(o));
    let index = items.findIndex((o) => o.key === key);
    if (index < 0) {
      const fallback = all.find((o) => o.key === key);
      if (!fallback || !previewKind(fallback)) {
        toast("该对象不支持预览，请下载后查看", "err");
        return;
      }
      items.push(fallback);
      index = items.length - 1;
    }
    state.preview = { bucket, items, index };
    renderPreview();
  }

  function stepPreview(dir) {
    const p = state.preview;
    if (!p || !p.items.length) return;
    p.index = (p.index + dir + p.items.length) % p.items.length;
    renderPreview();
  }

  function renderPreview() {
    const p = state.preview;
    if (!p) return;
    const o = p.items[p.index];
    const kind = previewKind(o);
    const src = apiUrl(`/api/buckets/${enc(p.bucket)}/object?key=${enc(o.key)}`);
    const label = String(o.key).split("/").pop() || o.key;
    let media;
    if (kind === "image") {
      media = `<img src="${esc(src)}" alt="${esc(label)}">`;
    } else if (kind === "video") {
      // preload=metadata keeps a multi-GB object from being fetched up front;
      // http.ServeContent answers the Range requests seeking needs.
      media = `<video src="${esc(src)}" controls playsinline preload="metadata"></video>`;
    } else {
      media = `<iframe src="${esc(src)}" title="${esc(label)}"></iframe>`;
    }
    const multi = p.items.length > 1;
    const mask = modal(`
      <div class="modal-head preview-head">
        <div class="preview-title"><h3 title="${esc(o.key)}">${esc(label)}</h3><p>${esc(o.contentType || "")}${o.size != null ? " · " + fmtBytes(o.size) : ""}</p></div>
        <button class="icon-btn" data-modal-cancel title="关闭" aria-label="关闭预览">${icon("close")}</button>
      </div>
      <div class="preview-stage">${media}</div>
      <div class="modal-foot preview-foot">
        ${multi ? `<button class="btn btn-sm" data-act="preview-step" data-dir="-1">${icon("back")}上一个</button>` : ""}
        <span class="hint tiny">${multi ? `${p.index + 1} / ${p.items.length}` : "预览"}</span>
        ${multi ? `<button class="btn btn-sm" data-act="preview-step" data-dir="1">下一个${icon("next")}</button>` : ""}
        <div class="grow"></div>
        <a class="btn btn-sm" href="${esc(src)}&download=1">${icon("download")}下载</a>
      </div>`, { className: "preview" });

    const mediaEl = mask && mask.querySelector(".preview-stage img, .preview-stage video");
    if (mediaEl) {
      mediaEl.addEventListener("error", () => {
        const stage = mask.querySelector(".preview-stage");
        if (stage) stage.innerHTML = `<div class="preview-fail"><b>无法预览此文件</b><p>浏览器不支持该格式，或对象内容已损坏。</p><button class="btn btn-sm" data-act="download-object" data-bucket="${esc(enc(p.bucket))}" data-key="${esc(enc(o.key))}">${icon("download")}下载</button></div>`;
      });
    }
  }

  function heicModal(bucket, o) {
    const src = apiUrl(`/api/buckets/${enc(bucket)}/object?key=${enc(o.key)}`);
    const label = String(o.key).split("/").pop() || o.key;
    modal(`
      <div class="modal-head preview-head">
        <div class="preview-title"><h3 title="${esc(o.key)}">${esc(label)}</h3><p>${esc(o.contentType || "HEIC")}${o.size != null ? " · " + fmtBytes(o.size) : ""}</p></div>
        <button class="icon-btn" data-modal-cancel title="关闭" aria-label="关闭">${icon("close")}</button>
      </div>
      <div class="modal-body">
        <div class="preview-fail">
          <b>浏览器无法在线预览 HEIC</b>
          <p>HEIC 是苹果设备常用的 HEIF 图像格式，Chrome / Edge / Firefox 不支持解码，Safari 可以直接打开。</p>
          <p>请下载后查看，或在上传前转换为 JPG / PNG。</p>
        </div>
      </div>
      <div class="modal-foot">
        <button class="btn" data-modal-cancel>关闭</button>
        <a class="btn btn-primary" href="${esc(src)}&download=1">${icon("download")}下载</a>
      </div>`, { className: "preview heic" });
  }

  function proxyHelpModal() {
    const port = (state.overview && state.overview.port) || 9100;
    const code = (body) => `<div class="code-block"><button class="btn btn-sm btn-copy" data-act="copy" data-copy="${esc(body)}">${icon("copy")}复制</button><pre>${esc(body)}</pre></div>`;
    modal(`
      <div class="modal-head"><div><h3>反向代理配置</h3><p>内置入口与外部 Lucky / Nginx 任选其一，Host 必须原样透传。</p></div><button class="icon-btn" data-modal-cancel title="关闭">${icon("close")}</button></div>
      <div class="modal-body docs-body"><div class="docs-main">
        <section>
          <h4>方式一：内置反向代理</h4>
          <p>打开左侧「反向代理」，选择一张飞牛系统证书、填写 HTTPS 端口后保存，重启应用生效。</p>
          <ul class="docs-list">
            <li>证书自动读取自飞牛「系统设置 → 证书管理」，无需手填 PEM 路径。</li>
            <li>应用每 30 秒自动重载证书，续期后无需重新配置。</li>
            <li>启用后「公网 / 反向代理地址」会自动使用证书域名与端口，例如 <code class="mono">https://s3.example.com:9443</code>。</li>
            <li>内置入口会返回 <code class="mono">X-Debug-Host</code>，值为服务端实际收到的 Host。</li>
            <li>只把内置入口或 S3 端口其中一个暴露到公网，不要同时映射。</li>
          </ul>
        </section>
        <section>
          <h4>方式二：Nginx 反向代理</h4>
          ${code(`server {
    listen 443 ssl;
    listen [::]:443 ssl;
    server_name s3.example.com;

    ssl_certificate     /path/to/fullchain.pem;
    ssl_certificate_key /path/to/privkey.pem;

    client_max_body_size 0;
    proxy_http_version 1.1;
    proxy_request_buffering off;

    location / {
        proxy_pass http://127.0.0.1:${port};
        proxy_set_header Host $http_host;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_read_timeout 3600s;
        proxy_send_timeout 3600s;
        add_header X-Debug-Host $http_host always;
    }
}`)}
          <p class="docs-note"><code class="mono">$http_host</code> 会保留客户端请求里的域名与端口。不要改成 <code class="mono">$host</code>（会丢掉端口），也不要开启“使用后端 Host”。</p>
        </section>
        <section>
          <h4>方式三：Lucky 反向代理</h4>
          <ol class="docs-steps">
            <li>Web 服务 → 新建子规则，前端填写域名并启用 HTTPS。</li>
            <li>子规则操作模式切到「定制模式」，关闭「使用目标地址 Host 请求头」。</li>
            <li>后端地址填写 <code class="mono">http://127.0.0.1:${port}</code>，开启路径透传。</li>
            <li>自定义配置加入 <code class="mono">proxy_set_header Host $http_host;</code>。</li>
            <li>调大请求体上限与读写超时，否则大文件上传会 413 或超时。</li>
            <li>需要排错时临时加入 <code class="mono">add_header X-Debug-Host $http_host always;</code>，确认后删除。</li>
          </ol>
        </section>
        <section>
          <h4>确认 Host 是否正确</h4>
          ${code(`curl -sI "https://s3.example.com/your-bucket/your-object" | grep -i x-debug-host`)}
          <p>返回的 <code class="mono">X-Debug-Host</code> 应该与客户端访问的域名和端口完全一致。S3 Signature V4 会签 Host，不一致时预签名链接或客户端请求会报 <code class="mono">SignatureDoesNotMatch</code>。</p>
          <p class="docs-note">管理端始终从飞牛桌面进入，任何反向代理都只应转发 S3 端口，不要代理 <code class="mono">/app/fnos-oss</code>。</p>
        </section>
      </div></div>
      <div class="modal-foot"><button class="btn" data-modal-cancel>关闭</button></div>`, { className: "docs" });
  }

  // Built-in documentation: connection recipes, hardening guidance and
  // troubleshooting, so the console stays useful on an offline NAS.
  async function renderDocs() {
    page("");
    const ov = state.overview || await api("/api/overview");
    state.overview = ov;
    const port = ov.port || 9100;
    const endpoint = String(ov.publicEndpoint || ov.endpoint || `http://<NAS-IP>:${port}`).replace(/\/+$/, "");
    const region = ov.region || "us-east-1";
    const dataDir = ov.dataDir || "${TRIM_PKGVAR}/data";
    const code = (body) => `<div class="code-block"><button class="btn btn-sm btn-copy" data-act="copy" data-copy="${esc(body)}">${icon("copy")}复制</button><pre>${esc(body)}</pre></div>`;
    const docs = [
      {
        id: "start",
        title: "快速开始",
        body: `
          <h4>快速开始</h4>
          <p>单机部署的 S3 兼容对象存储：管理端挂在飞牛统一网关内，S3 API 使用独立 TCP 端口 <b>${port}</b>。</p>
          <ol class="docs-steps">
            <li><b>确认服务在运行。</b>左侧状态卡显示“运行中”，端口可在“网络安全 → 端口修改”中查看和变更。</li>
            <li><b>准备访问密钥。</b>在“访问密钥”页面复制默认密钥，或为每个客户端单独新建。</li>
            <li><b>配置客户端。</b>Endpoint 填 <code class="mono">${esc(endpoint)}</code>，寻址方式必须为 path style，签名使用 AWS Signature V4。</li>
            <li><b>开始使用。</b>新建存储桶后即可上传、浏览和生成分享链接。</li>
          </ol>
          <p class="docs-note">管理端地址 <code class="mono">/app/fnos-oss</code> 只能通过飞牛桌面或统一网关进入；S3 端口不提供管理界面。</p>`,
      },
      {
        id: "clients",
        title: "连接客户端",
        body: `
          <h4>连接 S3 客户端</h4>
          <p>所有兼容 S3 的工具都使用同一组参数：</p>
          <div class="kv">
            <div class="row"><span class="k">Endpoint</span><span class="v mono">${esc(endpoint)}</span></div>
            <div class="row"><span class="k">Region</span><span class="v mono">${esc(region)}</span></div>
            <div class="row"><span class="k">寻址方式</span><span class="v">Path style（必须）</span></div>
            <div class="row"><span class="k">签名版本</span><span class="v">AWS Signature V4</span></div>
            <div class="row"><span class="k">传输加密</span><span class="v">${ov.publicEndpoint ? "由反向代理提供 HTTPS" : "HTTP，仅限可信局域网"}</span></div>
          </div>
          <h5>rclone</h5>
          ${code(`[fnos-oss]
type = s3
provider = Other
access_key_id = <Access Key>
secret_access_key = <Secret Key>
endpoint = ${endpoint}
region = ${region}
force_path_style = true`)}
          ${code(`rclone lsd fnos-oss:
rclone copy ./data fnos-oss:mybucket/data
rclone mount fnos-oss:mybucket /mnt/oss --vfs-cache-mode writes`)}
          <h5>AWS CLI</h5>
          ${code(`export AWS_ACCESS_KEY_ID='<Access Key>'
export AWS_SECRET_ACCESS_KEY='<Secret Key>'
export AWS_DEFAULT_REGION=${region}
aws --endpoint-url ${endpoint} s3 ls
aws --endpoint-url ${endpoint} s3 cp ./a.bin s3://mybucket/a.bin`)}
          <p>Windows PowerShell 用 <code class="mono">$env:AWS_ACCESS_KEY_ID = "&lt;Access Key&gt;"</code> 设置同名环境变量。</p>
          <h5>boto3</h5>
          ${code(`from botocore.config import Config
import boto3

s3 = boto3.client(
    "s3",
    endpoint_url="${endpoint}",
    aws_access_key_id="<Access Key>",
    aws_secret_access_key="<Secret Key>",
    region_name="${region}",
    config=Config(s3={"addressing_style": "path"}),
)
print(s3.list_buckets()["Buckets"])`)}`,
      },
      {
        id: "objects",
        title: "存储桶与分享",
        body: `
          <h4>存储桶、对象与分享</h4>
          <p>存储桶名称 3–63 位，只能包含小写字母、数字、点和连字符，创建后不可重命名。</p>
          <ul class="docs-list">
            <li><b>私有（private）：</b>默认策略，只有携带有效签名的请求可读写。</li>
            <li><b>公共读（public-read）：</b>匿名用户可以下载对象，但不能列出桶内容、上传或删除。</li>
            <li><b>分享链接：</b>在对象行点击“分享”生成预签名 URL，可选下载或上传并设置有效期。链接由当前启用的密钥签名，删除对象或停用密钥后立即失效。</li>
            <li><b>目录浏览：</b>以 <code class="mono">/</code> 作为分隔符模拟目录，支持 prefix + delimiter 前缀浏览。</li>
            <li><b>跨域（CORS）：</b>浏览器直传或直读需要在“通用设置”配置允许来源；生产环境请填写具体域名，不要使用 <code class="mono">*</code>。</li>
          </ul>`,
      },
      {
        id: "folder",
        title: "绑定飞牛文件夹",
        body: `
          <h4>把存储桶绑定到飞牛文件夹</h4>
          <p>默认情况下对象保存在应用数据卷里，按哈希分片，文件名和对象键无关。新建存储桶时把“存储位置”改为“飞牛文件夹”，对象就会按对象键写成真实文件，可以直接在文件管理器、SMB 或其他应用里访问。</p>
          <ol class="docs-steps">
            <li>点击“新建存储桶”，填写桶名称。</li>
            <li>“存储位置”选择“飞牛文件夹”，点击“选择目录”。</li>
            <li>在系统选择器中选中目标目录并确认授权。此操作需要管理员身份，系统会把该目录的访问权限授予本应用用户。</li>
            <li>创建后，对象键 <code class="mono">2024/a.jpg</code> 即对应 <code class="mono">目录/2024/a.jpg</code>。</li>
          </ol>
          <ul class="docs-list">
            <li><b>以文件系统为准：</b>通过 SMB 或文件管理器放进去的文件，S3 立即可见，无需重建索引。</li>
            <li><b>一个目录只能绑定一个桶：</b>重复绑定会被拒绝，避免两个桶互相覆盖文件。</li>
            <li><b>键即路径：</b>不允许空段、<code class="mono">.</code>、<code class="mono">..</code> 段和以 <code class="mono">/</code> 结尾的键；同一路径不能既是文件又是目录，冲突时返回 <code class="mono">409 KeyConflict</code>。</li>
            <li><b>元数据：</b>Content-Type、ETag 与自定义头仍记在 <code class="mono">meta.db</code>；文件在外部被修改后，这些记录会按大小与修改时间自动失效，Content-Type 回退为按扩展名推断。</li>
            <li><b>删除桶不会删除目录：</b>桶目录归用户所有，删除桶只移除记录；目录非空时不允许删除桶。</li>
            <li><b>已有桶不受影响：</b>升级前创建的桶继续使用内部存储，两种模式可以并存。</li>
          </ul>
          <h4>目录选择失败怎么办</h4>
          <p>选择器依赖飞牛开放 API：应用包必须在 <code class="mono">manifest</code> 中声明 <code class="mono">micro_app=true</code>、<code class="mono">disable_authorization_path=false</code>，并在 <code class="mono">config/resource</code> 中声明 Scope <code class="mono">trim.file.sharedAccess</code>；系统需要 1.2.0401 及以上。</p>
          <ul class="docs-list">
            <li><b>提示“应用鉴权异常”（code 1003103）：</b>通常是安装的包没有开启授权目录。升级到 1.0.1 并在应用中心重新安装后重试。</li>
            <li><b>提示“仅管理员可进行此操作”：</b>换用飞牛管理员账号，或改为手动输入已授权的路径。</li>
            <li><b>提示 Scope 不足（code 1000002）：</b><code class="mono">config/resource</code> 没有生效，重新安装应用包。</li>
            <li><b>兜底方式：</b>在飞牛“应用设置 → 授权目录”里手动添加目录，然后在建桶弹窗中直接输入这个绝对路径。管理端会在选择失败时自动查询已授权目录数量，便于判断是 Scope 问题还是权限问题。</li>
          </ul>`,
      },
      {
        id: "uploads",
        title: "上传与大文件",
        body: `
          <h4>上传与分段上传</h4>
          <p>单个 PUT 与分段上传的每个分段都受“通用设置 → 上传限制”约束，填 0 表示不限制；该限制针对单次请求体，不改变总容量。</p>
          <ul class="docs-list">
            <li>大文件交给 rclone、AWS CLI 或 SDK 自动分段，避免单个过大的请求体。</li>
            <li>支持 <code class="mono">aws-chunked</code> 流式上传与分块验签。</li>
            <li>上传先写临时文件，成功后才进入对象目录，中断的请求不会留下半截对象。</li>
            <li>未完成的分段上传通过 <code class="mono">ListMultipartUploads</code> 查看，可用 <code class="mono">AbortMultipartUpload</code> 清理。</li>
          </ul>`,
      },
      {
        id: "security",
        title: "密钥与安全",
        body: `
          <h4>访问密钥与安全</h4>
          <ul class="docs-list">
            <li>按客户端或用途分别创建密钥，泄露时只需停用对应的一条。</li>
            <li>密钥可限制到指定存储桶，并可设为只读；不选桶表示全部桶，兼容旧密钥。</li>
            <li>Secret Key 等同密码，不要写入前端代码、公开仓库或截图。</li>
            <li>停用密钥会立即拒绝所有使用该密钥的签名请求和分享链接。</li>
            <li>管理端依赖飞牛网关注入的登录态，仅管理员可进入；S3 TCP 端口不经过飞牛登录校验。</li>
            <li>建议定期轮换密钥，并在“访问密钥”页关注“最近使用”时间。</li>
          </ul>`,
      },
      {
        id: "public",
        title: "公网访问",
        body: `
          <h4>公网访问与反向代理</h4>
          <p>S3 端口 <b>${port}</b> 默认只适合可信局域网。需要公网访问时，优先在“反向代理”启用内置 HTTPS 入口，证书自动读取飞牛系统证书；也可以继续用 Lucky、frp 或 Nginx 反代到 <code class="mono">http://127.0.0.1:${port}</code>，并叠加 HTTPS、来源 IP 限制和访问控制。不要在路由器上直接映射该端口。</p>
          <h5>Nginx 示例</h5>
          ${code(`server {
    listen 443 ssl http2;
    server_name s3.example.com;

    ssl_certificate     /etc/ssl/s3.example.com.pem;
    ssl_certificate_key /etc/ssl/s3.example.com.key;

    client_max_body_size 0;
    proxy_request_buffering off;

    location / {
        proxy_pass http://127.0.0.1:${port};
        # $http_host 保留端口；$host 会丢掉非 443 端口，导致预签名链接失效
        proxy_set_header Host $http_host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_read_timeout 3600s;
    }
}`)}
          <h5>Lucky</h5>
          <p>新建 Web 服务：前端填 <code class="mono">https://s3.example.com</code> 与证书，后端填 <code class="mono">http://127.0.0.1:${port}</code>，调大请求体上限和超时。<b>Host 必须保留端口</b>，否则预签名链接会返回 <code class="mono">SignatureDoesNotMatch</code>。</p>
          <p>子规则操作模式切到「定制模式」，在「高级设置」里任选一种方式传递 Host：</p>
          <ul class="docs-list">
            <li><b>自定义配置</b>：填 <code class="mono">proxy_set_header Host $http_host;</code></li>
            <li><b>HTTP 后端请求头</b>：新增 Header，名称 <code class="mono">Host</code>，值 <code class="mono">$http_host</code></li>
          </ul>
          <p>同时确认「使用目标地址 Host 请求头」处于关闭状态（开启后 Host 会变成后端地址）。调试时可在自定义配置里临时加一行 <code class="mono">add_header X-Debug-Host $http_host always;</code>，用 <code class="mono">curl -sI</code> 检查响应头出现 <code class="mono">X-Debug-Host: 域名:端口</code> 后再删除。</p>
          <img class="docs-shot" src="assets/lucky-host.svg" alt="Lucky 高级设置：HTTP 后端请求头 Host 与自定义配置">
          <p class="docs-note">图中同时演示了「后端请求头」和「自定义配置」两种写法，实际配置任选一种即可。</p>
          <p>完成后在“通用设置 → 连接与地址”填写 <code class="mono">https://s3.example.com</code>，页面展示与分享链接会自动切换。管理端始终从飞牛桌面进入，不要通过反向代理暴露。</p>`,
      },
      {
        id: "private",
        title: "私有桶与网页显示",
        body: `
          <h4>私有桶如何在网页中显示</h4>
          <p>桶策略改为 <code class="mono">private</code> 后，裸链接返回 <code class="mono">403 AccessDenied</code>，网页必须使用后端签发的预签名 URL。签名在业务后端本地计算，不会额外访问 NAS。</p>
          <h5>1. 管理端临时验证</h5>
          <p>存储桶 → 文件 → “分享链接”会生成 1 小时有效的签名 URL。该接口需要飞牛管理员登录态，不能直接暴露给网页访客。</p>
          <h5>2. 业务后端签发</h5>
          ${code(`// Node.js + @aws-sdk/client-s3 + @aws-sdk/s3-request-presigner
const s3 = new S3Client({
  region: "us-east-1",
  endpoint: "https://s3.example.com:7755",
  forcePathStyle: true,
  credentials: { accessKeyId: AK, secretAccessKey: SK },
});

const url = await getSignedUrl(
  s3,
  new GetObjectCommand({ Bucket: "demo-bucket", Key: key }),
  { expiresIn: 600 }
);`)}
          <h5>3. 前端使用</h5>
          <p>向业务后端请求 <code class="mono">url</code>，拿到后直接赋给 <code class="mono">img.src</code>；链接过期或加载失败时重新请求。数据库只保存对象键，不要保存签名 URL。</p>
          <div class="callout warn" style="margin:10px 0">
            <b>三个必查项：</b>endpoint 必须包含浏览器访问的端口；SDK 必须开启 path-style；Region 与服务端设置一致。任何一项不对都会返回 <code class="mono">SignatureDoesNotMatch</code>。
          </div>
          <p>有效期范围为 1 秒 ~ 7 天，页面展示建议 5~15 分钟；Secret Key 只能保存在服务端。Node / Python / Go / PHP 完整示例、错误码与验收命令见页面右上角的“下载 Markdown”。</p>`,
      },
      {
        id: "client",
        title: "客户端案例",
        body: `
          <h4>客户端案例：Typecho 博客插件</h4>
          <p>开源插件 <a href="https://github.com/Contribuv/Typecho-fnos-oss" target="_blank" rel="noopener">Contribuv/Typecho-fnos-oss</a> 把 Typecho 的附件直接写入 fnos-oss，支持直链、预签名、代理三种访问方式，可作为 PHP 应用或图床对接的完整参考。</p>
          <ul class="docs-list">
            <li>适用 Typecho 1.3.x，PHP 7.4+，需要 <code class="mono">curl</code> 扩展。</li>
            <li>纯 PHP 实现 SigV4，不依赖 Composer 或 AWS SDK。</li>
            <li>支持删除、替换、大于 64 MB 的分段上传，上传失败可回退本地。</li>
          </ul>
          <h5>安装插件</h5>
          <ol class="docs-steps">
            <li>从插件仓库 Releases 下载 <code class="mono">FnosOss-1.0.0.zip</code>。</li>
            <li>解压后把 <code class="mono">FnosOss</code> 目录放到 Typecho 的 <code class="mono">usr/plugins/</code>。</li>
            <li>后台「控制台 → 插件」启用，进入设置填写 S3 参数，最后点「测试连接」自检。</li>
          </ol>
          <h5>fnos-oss 侧准备</h5>
          <ol class="docs-steps">
            <li>新建存储桶，例如 <code class="mono">typecho</code>。</li>
            <li>新建访问密钥并绑定该桶；如果插件开启「自动创建存储桶」，密钥需要保持全部桶。</li>
            <li>直链模式把桶设为公共读；预签名或代理模式保持私有。</li>
          </ol>
          <h5>配置要点</h5>
          <ul class="docs-list">
            <li><b>Endpoint：</b>服务器访问地址，例如 <code class="mono">http://192.168.1.10:9100</code>，不要带 <code class="mono">/app/fnos-oss</code>。</li>
            <li><b>公网 Endpoint：</b>浏览器访问地址，例如 <code class="mono">https://file.example.com:7755</code>；留空则用 Endpoint。</li>
            <li><b>Region：</b><code class="mono">us-east-1</code>，与 fnos-oss 设置一致。</li>
            <li><b>对象前缀：</b>默认 <code class="mono">typecho</code>，对象键形如 <code class="mono">typecho/2026/11/xxxx.png</code>。</li>
          </ul>
          <h5>三种访问方式</h5>
          <ul class="docs-list">
            <li><b>直链：</b>桶设为公共读，URL 永久有效，适合图片站，不消耗 PHP 流量。</li>
            <li><b>预签名：</b>私有桶，链接在有效期内可用；写进文章正文的链接过期后失效，不适合长期引用。</li>
            <li><b>代理：</b>由 <code class="mono">proxy.php</code> 转发，链接稳定、支持 Range，适合长期使用私有桶，但附件流量会经过 PHP。</li>
          </ul>
          <div class="callout warn" style="margin:10px 0">
            <b>注意：</b>切换访问方式后只有新附件使用新 URL，正文里的旧链接不会自动改写；停用插件后 <code class="mono">oss://</code> 附件将无法解析，卸载插件也不会删除桶内对象。
          </div>
          <p class="docs-note">完整配置项、常见问题与版本说明见插件仓库 README。</p>`,
      },
      {
        id: "data",
        title: "数据与备份",
        body: `
          <h4>数据、备份与恢复</h4>
          <p>数据目录：<code class="mono">${esc(dataDir)}</code>，包含 <code class="mono">meta.db</code>（bbolt 元数据）、<code class="mono">objects/</code>（对象内容）、<code class="mono">uploads/</code> 与 <code class="mono">tmp/</code>。</p>
          <ol class="docs-steps">
            <li>在应用中心停止“轻量对象存储”。</li>
            <li>整体复制上述数据目录，保持目录结构。</li>
            <li>恢复时先停止应用，再用备份覆盖目录，然后启动。</li>
          </ol>
          <h4>备份整个应用</h4>
          <p>“通用设置 → 备份与恢复”可以直接下载备份：完整备份是 <code class="mono">.tar.gz</code>，包含一致性快照的 <code class="mono">meta.db</code> 与全部内部存储对象；只下载元数据则得到一个很小的 <code class="mono">.db</code> 文件，足够恢复桶、密钥与设置。备份在服务运行时流式生成，不需要停机。</p>
          <h4>导出单个存储桶</h4>
          <p>“存储桶”列表每行的压缩包图标会把整个桶打包成 zip 下载；进入桶后点“打包下载”只导出当前目录。导出由服务端实时压缩，不占用额外磁盘空间，但不会显示进度条，超大桶请改用 <code class="mono">rclone</code> 或 <code class="mono">aws s3 sync</code>。</p>
          <h4>迁移到另一台飞牛</h4>
          <p>桶、密钥与对象索引都保存在 <code class="mono">meta.db</code> 中，可以随数据目录整体搬走；密钥为明文存储，迁移后无需重新创建。</p>
          <div class="callout" style="margin:10px 0 14px">
            <b>数据库放哪里：</b>旧机的数据库是 <code class="mono">${esc(dataDir)}/meta.db</code>。新机的固定位置是
            <code class="mono">/volX/@appdata/fnos-oss/data/meta.db</code>，其中 <code class="mono">X</code> 是应用安装所在的存储空间编号（一般是 <code class="mono">1</code>）。
            该目录在文件管理器里默认隐藏，可在“通用设置 → 关于 → 数据位置”核对当前机器的实际路径。
          </div>
          <ol class="docs-steps">
            <li><b>旧机</b>：应用中心停止“轻量对象存储”，再到“通用设置 → 备份与恢复”下载完整备份（<code class="mono">.tar.gz</code>）或 <code class="mono">meta.db</code>。</li>
            <li><b>新机</b>：安装同版本并启动一次，让系统建好数据卷与专用应用用户，然后再次停止。这一步不能省，否则目标目录不存在、属主也不对。</li>
            <li><b>恢复完整备份</b>：上传到新机后解包到<b>数据目录本身</b>，不要多套一层目录：
              <br><code class="mono">sudo tar -C /volX/@appdata/fnos-oss/data -xzf fnos-oss-backup-日期.tar.gz</code>
              <br>包内顶层就是 <code class="mono">meta.db</code>、<code class="mono">objects/</code>、<code class="mono">uploads/</code>。</li>
            <li><b>只恢复 meta.db</b>：把下载到的 <code class="mono">fnos-oss-meta-日期.db</code> 改名为 <code class="mono">meta.db</code>，覆盖
              <code class="mono">/volX/@appdata/fnos-oss/data/meta.db</code>。它只恢复桶、密钥与对象索引，对象文件仍需另外拷贝
              <code class="mono">objects/</code>，否则会出现“列表有对象、下载却 404”。</li>
            <li><b>修正属主</b>：
              <br><code class="mono">sudo chown -R --reference=/volX/@appdata/fnos-oss/data /volX/@appdata/fnos-oss/data</code>
              <br>属主不对时，表现为桶里是空的、或写入报权限错误。</li>
            <li><b>启动应用</b>，然后进入绑定了飞牛文件夹的桶，点击“存储位置”改成新机器上的实际目录。这里只改指向，不移动文件。</li>
          </ol>
          <p class="docs-note">应用运行时持有 <code class="mono">meta.db</code> 的写锁，必须在停止状态下覆盖，否则可能无效甚至损坏数据库。卸载应用会停止服务并删除应用文件；对象数据位于应用数据卷，请在卸载前确认是否需要备份。</p>`,
      },
      {
        id: "limits",
        title: "能力与限制",
        body: `
          <h4>能力与限制</h4>
          <p><b>已支持：</b>SigV4 Header 签名与预签名 URL（GET / PUT）、aws-chunked 流式上传、桶与对象 CRUD、ListObjects V1 / V2、前缀与分隔符浏览、Range 下载、CopyObject、DeleteObjects、CORS、分段上传（Create / UploadPart / Complete / Abort / ListParts / ListUploads）。</p>
          <p><b>不支持：</b>对象版本控制、生命周期、对象锁、静态网站托管、Bucket Notification、S3 Select、多租户 IAM / ACL、跨节点复制与纠删码。</p>
          <p>桶策略只有 <code class="mono">private</code> 与 <code class="mono">public-read</code>；服务本身不终止 TLS。</p>`,
      },
      {
        id: "trouble",
        title: "故障排查",
        body: `
          <h4>故障排查</h4>
          <div class="docs-faq">
            <p><b>403 SignatureDoesNotMatch</b>核对 Access Key / Secret Key、Region 是否为 <code class="mono">${region}</code>、客户端是否使用 SigV4，并检查 NAS 与客户端时钟。</p>
            <p><b>301 / PermanentRedirect</b>客户端没有开启 path style，请改为路径风格寻址。</p>
            <p><b>连接超时或被拒绝</b>确认端口 <b>${port}</b> 未被占用、防火墙已放行；修改端口后同步更新客户端、反向代理与安全组。</p>
            <p><b>413 或大文件失败</b>调大反向代理的请求体上限与超时，并检查“通用设置 → 上传限制”。</p>
            <p><b>管理端提示从飞牛桌面进入</b>管理端只接受飞牛网关注入的登录态，不能直连 Unix Socket 或通过 S3 端口访问。</p>
            <p><b>分享链接失效</b>对象已删除或签名密钥已停用，重新生成即可。</p>
          </div>`,
      },
    ];
    page(`
      <div class="page-head">
        <div><h1>开发文档</h1><p>连接、安全、反向代理、私有桶与排错的完整说明${(state.session || {}).version ? ` · v${esc(state.session.version)}` : ""}</p></div>
        <div class="head-actions">
          <a class="btn" href="#/guide">${icon("info")}使用说明</a>
          <a class="btn btn-primary" href="assets/developer-guide.md" download="fnos-oss-developer-guide.md">${icon("download")}下载 Markdown</a>
        </div>
      </div>
      <div class="guide-layout">
        ${outlineToc(docs, "doc-jump", "doc")}
        <div class="guide-main">
          ${docs.map((d, i) => `<section class="card guide-card" id="doc-${d.id}">
            <div class="card-head"><h2><span class="guide-num">${String(i + 1).padStart(2, "0")}</span>${esc(d.title)}</h2></div>
            <div class="card-body help-body"><div class="docs-main docs-embedded">${d.body.replace(/^\s*<h4[^>]*>[\s\S]*?<\/h4>\s*/, "")}</div></div>
          </section>`).join("")}
        </div>
      </div>`);
    setCrumb();
    initTocSpy("doc");
  }

  function confirmDialog({ title, text, confirmText = "确认删除", danger = true }) {
    return new Promise((resolve) => {
      const mask = modal(`
        <div class="modal-head"><div><h3>${esc(title)}</h3><p>${esc(text)}</p></div></div>
        <div class="modal-foot">
          <button class="btn" data-modal-cancel>取消</button>
          <button class="btn ${danger ? "btn-danger" : "btn-primary"}" data-modal-ok>${esc(confirmText)}</button>
        </div>`);
      const done = (v) => { mask.remove(); resolve(v); };
      mask.querySelector("[data-modal-cancel]").onclick = () => done(false);
      mask.querySelector("[data-modal-ok]").onclick = () => done(true);
      mask.addEventListener("click", (e) => { if (e.target === mask) done(false); });
    });
  }

  function newBucketModal() {
    modal(`
      <form data-form="new-bucket">
        <div class="modal-head"><div><h3>新建存储桶</h3><p>存储桶名称全局唯一，创建后不可重命名。</p></div></div>
        <div class="modal-body">
          <div class="field">
            <label for="bucket-name">名称</label>
            <input class="input" id="bucket-name" name="name" placeholder="例如 photos" autocomplete="off" required>
            <div class="help">3-63 位小写字母、数字、点或连字符，必须以字母或数字开头和结尾。</div>
          </div>
          <div class="field">
            <label for="bucket-storage">存储位置</label>
            <select class="input" id="bucket-storage" name="storage">
              <option value="internal">应用数据卷（默认，推荐）</option>
              <option value="folder">飞牛文件夹（对象存为真实文件）</option>
            </select>
          </div>
          <div class="field" id="bucket-folder-field" hidden>
            <label for="bucket-root">目标目录</label>
            <div class="row-inline">
              <input class="input mono" id="bucket-root" name="rootPath" placeholder="点击右侧按钮选择并授权目录" readonly>
              <button type="button" class="btn btn-sm" data-act="pick-folder">${icon("folder")}选择目录</button>
            </div>
            <div class="help">通过飞牛文件选择器授权（需要管理员）。对象键 <code class="mono">a/b.jpg</code> 会保存为 <code class="mono">目录/a/b.jpg</code>，在文件管理器里可以直接访问；已授权的目录不能同时绑定多个存储桶。</div>
          </div>
        </div>
        <div class="modal-foot"><button type="button" class="btn" data-modal-cancel>取消</button><button class="btn btn-primary" type="submit">创建</button></div>
      </form>`);
    const storage = document.getElementById("bucket-storage");
    const folderField = document.getElementById("bucket-folder-field");
    storage.addEventListener("change", () => {
      folderField.hidden = storage.value !== "folder";
    });
  }

  // Re-pointing a bucket is the migration path: after copying the data volume to
  // another NAS the folder path usually differs, and no file has to be moved.
  function bucketRootModal(name, current) {
    modal(`
      <form data-form="bucket-root" data-bucket="${esc(enc(name))}">
        <div class="modal-head"><div><h3>存储位置</h3><p>${esc(name)}</p></div></div>
        <div class="modal-body">
          <div class="field">
            <label for="bucket-root">目标目录</label>
            <div class="row-inline">
              <input class="input mono" id="bucket-root" name="rootPath" value="${esc(current)}" placeholder="留空表示存放于应用数据卷">
              <button type="button" class="btn btn-sm" data-act="pick-folder">${icon("folder")}选择目录</button>
            </div>
            <div class="help">只改变指向，不移动文件。迁移到另一台飞牛后，把这里改成新机器上的实际目录即可继续读写原有文件；留空则改回应用数据卷内的存储。</div>
          </div>
        </div>
        <div class="modal-foot"><button type="button" class="btn" data-modal-cancel>取消</button><button class="btn btn-primary" type="submit">保存</button></div>
      </form>`);
  }

  async function newKeyModal(existing) {
    let buckets = state.buckets || [];
    if (!buckets.length) {
      try { buckets = (await api("/api/buckets")).items || []; } catch { buckets = []; }
    }
    const isEdit = !!existing;
    const scope = existing && Array.isArray(existing.buckets) ? existing.buckets : [];
    const ro = existing ? !!existing.readOnly : false;
    modal(`
      <form data-form="${isEdit ? "edit-key-scope" : "new-key"}"${isEdit ? ` data-access="${esc(existing.accessKey)}"` : ""}>
        <div class="modal-head"><div><h3>${isEdit ? "编辑密钥范围" : "新建访问密钥"}</h3><p>${isEdit ? "调整该密钥可访问的存储桶与读写权限。" : "建议按客户端或用途命名，并按需限制存储桶。"}</p></div></div>
        <div class="modal-body">
          <div class="field">
            <label for="key-label">标签</label>
            <input class="input" id="key-label" name="label" value="${isEdit ? esc(existing.label || "") : ""}" placeholder="例如 备份脚本 / 手机相册" autocomplete="off" ${isEdit ? "readonly" : ""}>
          </div>
          <div class="field">
            <label for="key-bucket">绑定存储桶</label>
            <select class="input" id="key-bucket" name="bucket">
              <option value="">全部桶（不限制）</option>
              ${buckets.map((b) => `<option value="${esc(b.name)}" ${scope.includes(b.name) ? "selected" : ""}>${esc(b.name)}</option>`).join("")}
            </select>
            <div class="help">一个密钥只能绑定一个桶；选择“全部桶”则不限制。${buckets.length ? "" : "当前还没有存储桶。"}</div>
          </div>
          <div class="field">
            <label class="check-row"><input type="checkbox" name="readOnly" ${ro ? "checked" : ""}><span>只读：禁止上传、删除对象和修改桶</span></label>
          </div>
        </div>
        <div class="modal-foot"><button type="button" class="btn" data-modal-cancel>取消</button><button class="btn btn-primary" type="submit">${isEdit ? "保存" : "创建并生成"}</button></div>
      </form>`);
  }

  // fnOS only exposes the folder picker through its micro-app JS SDK. The SDK
  // is vendored into assets so an offline NAS never needs a CDN.
  let trimSDKPromise = null;
  function loadTrimSDK() {
    if (!trimSDKPromise) {
      const url = new URL("assets/trim-sdk.js", document.baseURI).href;
      trimSDKPromise = import(url).then((mod) => new mod.TrimApp());
    }
    return trimSDKPromise;
  }

  // When the host cannot open the picker (standalone browser, non-admin, old
  // fnOS) fall back to manual entry so the form never becomes a dead end.
  function allowManualRoot(msg) {
    const input = document.getElementById("bucket-root");
    if (!input) return;
    input.readOnly = false;
    input.focus();
    toast(msg, "err");
  }

  // fnOS 返回的是业务码，不是 HTTP 状态码。把常见的几种翻译成“该改什么”，
  // 否则用户只会看到一句笼统的“应用鉴权异常”。
  function describeSDKError(res) {
    const msg = res && res.msg ? res.msg : "目录授权失败";
    const code = Number(res && res.code);
    const detail = {
      1: "当前飞牛账号不是管理员，请用管理员账号登录飞牛桌面后重试",
      1000001: "飞牛登录状态已失效，请重新登录",
      1000002: "应用缺少文件授权 Scope，请升级到 1.0.1 后重新安装",
      1003103: "应用权限校验失败，请升级到 1.0.1 并在应用中心重新安装",
      1000030: "当前路径不支持该操作，请换一个目录",
      1000701: "目录不存在，请重新选择",
    }[code];
    const suffix = Number.isFinite(code) ? `（code ${code}）` : "";
    return (detail ? `${msg}：${detail}` : msg) + suffix;
  }

  // 飞牛宿主把“用户点了取消”也报成 code 1（msg 为 Operation failed），
  // 和真正的“非管理员”同码不同文。按 msg 区分，否则每次取消都会弹出误导性的权限报错。
  function isPickerCancel(res) {
    if (!res || Number(res.code) !== 1) return false;
    return !/管理员|admin|权限|permission/i.test(String(res.msg || ""));
  }

  // Ask the backend what the host actually granted. An empty list after a
  // failed picker call almost always means the declared api-scope never took
  // effect, which points at an old package rather than a bad directory.
  async function sharedAccessHint() {
    try {
      const diag = await api("/api/shared-folders");
      if (!diag.available) return "";
      if (!diag.paths || !diag.paths.length) {
        return "；当前应用未获得任何目录授权，请确认已安装 1.0.1 并在应用设置中授权目录";
      }
      return `；当前已授权 ${diag.paths.length} 个目录`;
    } catch (e) {
      return "";
    }
  }

  async function pickBucketFolder() {
    const input = document.getElementById("bucket-root");
    if (!input) return;
    try {
      const sdk = await loadTrimSDK();
      if (sdk.ready) await sdk.ready();
      if (sdk.isStandaloneWeb) {
        allowManualRoot("目录选择需要在飞牛桌面中打开本应用，可直接输入已授权的绝对路径");
        return;
      }
      const res = await sdk.pickSharedFile({ title: "选择存储目录", okText: "授权并选择" });
      if (!res) return;
      if (res.code !== 0) {
        if (isPickerCancel(res)) return;
        const extra = await sharedAccessHint();
        allowManualRoot(describeSDKError(res) + extra + "。也可直接输入已授权的绝对路径");
        return;
      }
      const picked = (res.data || [])[0];
      if (!picked) return;
      input.value = picked;
      toast("目录已授权", "ok");
    } catch (err) {
      const msg = err && err.message ? err.message : String(err);
      allowManualRoot("无法打开飞牛目录选择器：" + msg + "。可直接输入已授权的绝对路径。");
    }
  }

  async function uploadFiles(bucket, prefix, files) {
    if (!files || !files.length) return;
    const list = Array.from(files);
    toast(`正在上传 ${list.length} 个文件…`);
    let ok = 0;
    for (const file of list) {
      const fd = new FormData();
      fd.append("key", file.name);
      fd.append("file", file, file.name);
      try {
        await api(`/api/buckets/${enc(bucket)}/upload?prefix=${enc(prefix)}`, { method: "POST", body: fd });
        ok++;
      } catch (err) {
        toast(`${file.name}：${err.message}`, "err");
      }
    }
    if (ok) toast(`已上传 ${ok} 个文件`, "ok");
    route();
  }

  function setRestoreFile(file) {
    state.restoreFile = file || null;
    const label = document.getElementById("restore-file-name");
    if (!label) return;
    label.textContent = file ? file.name : "点击选择备份文件，或拖拽到此处";
    const pick = label.closest(".restore-pick");
    if (pick) pick.classList.toggle("has-file", !!file);
  }

  async function uploadRestore() {
    const file = state.restoreFile;
    if (!file) {
      toast("请先选择要恢复的备份文件", "err");
      return;
    }
    const metaOnly = /\.db$/i.test(file.name);
    const scope = metaOnly ? "meta" : "full";
    const ok = await confirmDialog({
      title: metaOnly ? "恢复元数据？" : "恢复完整备份？",
      text: metaOnly
        ? "将替换存储桶、对象索引、访问密钥与设置。对象文件不会被修改，索引指向的对象缺失时下载会失败。"
        : "将替换元数据与内部存储的全部对象。绑定飞牛文件夹的桶不受影响，需要单独恢复对应目录。",
      confirmText: "上传并校验",
    });
    if (!ok) return;
    const fd = new FormData();
    fd.append("file", file, file.name);
    toast("正在上传并校验恢复包…");
    try {
      const res = await api(`/api/restore?scope=${enc(scope)}`, { method: "POST", body: fd });
      state.restore = { pending: res.pending, restartAvailable: res.restartAvailable };
      setRestoreFile(null);
      toast("恢复包校验通过，重启应用后生效", "ok");
      await route();
    } catch (err) {
      toast(err.message, "err");
    }
  }

  async function restartApplication(opts = {}) {
    const ok = await confirmDialog({
      title: opts.title || "重启并应用恢复？",
      text: opts.text || "服务会短暂中断，恢复在启动时完成，页面随后自动刷新。",
      confirmText: "立即重启",
      danger: false,
    });
    if (!ok) return;
    try {
      await api("/api/restart", { method: "POST" });
      toast("服务正在重启，完成后页面会自动刷新…");
      setTimeout(() => location.reload(), 5000);
    } catch (err) {
      toast(err.message, "err");
    }
  }

  async function cancelRestore() {
    const ok = await confirmDialog({
      title: "取消待应用的恢复包？",
      text: "已上传的恢复文件会被删除，现有数据不受影响。",
      confirmText: "取消恢复",
    });
    if (!ok) return;
    try {
      await api("/api/restore", { method: "DELETE" });
      state.restore = null;
      toast("已取消恢复", "ok");
      await route();
    } catch (err) {
      toast(err.message, "err");
    }
  }

  async function shareModal(bucket, key) {
    const mask = modal(`
      <div class="modal-head"><div><h3>分享链接</h3><p>生成带签名的临时链接，无需暴露密钥。</p></div><button class="icon-btn" data-modal-cancel title="关闭" aria-label="关闭分享链接">${icon("close")}</button></div>
      <div class="modal-body"><div class="empty" style="padding:24px 8px"><b>正在生成…</b></div></div>`);
    try {
      const data = await api(`/api/buckets/${enc(bucket)}/presign`, {
        method: "POST", body: { key, method: "GET", expires: 3600 },
      });
      if (!mask.isConnected) return;
      mask.querySelector(".modal-body").innerHTML = `
        <div class="field">
          <label>下载链接（1 小时有效）</label>
          <div class="copy-field"><code title="${esc(data.url)}">${esc(data.url)}</code></div>
          <div class="copy-actions"><button class="btn btn-sm" data-act="copy" data-copy="${esc(data.url)}">${icon("copy")}复制链接</button></div>
          <div class="help">链接由当前启用的 Access Key 签名。对象删除或密钥停用后链接立即失效。</div>
        </div>
        <div class="divider" style="margin:2px 0"></div>
        <div class="tiny dim" style="display:flex;gap:8px;align-items:baseline;min-width:0">
          <span style="flex:none">对象</span><span class="mono" style="word-break:break-all;color:var(--text-3)">${esc(key)}</span>
        </div>`;
    } catch (err) {
      if (!mask.isConnected) return;
      mask.querySelector(".modal-body").innerHTML = `<div class="callout warn">${esc(err.message)}</div>`;
    }
  }

  // ------------------------------------------------------------- routing
  async function route() {
    const raw = location.hash.replace(/^#/, "") || "/overview";
    const [pathPart, query] = raw.split("?");
    const seg = pathPart.split("/").filter(Boolean);
    const r = seg[0] || "overview";
    state.route = r;
    updateNav();
    const params = q(query || "");
    try {
      if (r === "overview") await renderOverview();
      else if (r === "buckets" && seg[1]) await renderBucketDetail(seg[1], params);
      else if (r === "buckets") await renderBuckets();
      else if (r === "keys") await renderKeys();
      else if (r === "connect") await renderConnect();
      else if (r === "network") await renderNetwork();
      else if (r === "proxy") await renderProxy();
      else if (r === "settings") await renderSettings();
      else if (r === "guide") await renderGuide();
      else if (r === "docs") await renderDocs();
      else if (r === "feedback") await renderFeedback();
      else { location.hash = "#/overview"; return; }
      setCrumb(seg[1] && r === "buckets" ? decodeURIComponent(seg[1]) : undefined);
      updateSidePort();
      if (r === "docs" && params.get("section")) scrollToDocSection(params.get("section"));
    } catch (err) {
      if (err.status === 403) {
        renderGate("需要飞牛管理员权限", err.message, "admin_required");
        return;
      }
      page(`<div class="banner warn"><div class="b-icon">${icon("alert")}</div><div class="b-body"><b>加载失败</b><p>${esc(err.message)}</p><div class="b-actions"><button class="btn btn-sm" data-act="reload">重试</button></div></div></div>`);
    }
  }

  document.addEventListener("keydown", (e) => {
    const previewOpen = !!modalRoot.querySelector(".modal.preview");
    if (previewOpen) {
      if (e.key === "Escape") {
        closeModal();
        return;
      }
      if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
        // Let the native video controls keep arrow keys for seeking.
        if (e.target && e.target.closest("video, iframe, input, textarea, select")) return;
        const dir = e.key === "ArrowLeft" ? "-1" : "1";
        const btn = modalRoot.querySelector(`.modal.preview [data-act="preview-step"][data-dir="${dir}"]`);
        if (btn) {
          e.preventDefault();
          btn.click();
        }
        return;
      }
    }
    if (e.key === "Escape") closeNav();
  });

  // ------------------------------------------------------------- events
  document.addEventListener("click", async (e) => {
    const navLink = e.target.closest("[data-nav]");
    if (navLink) {
      closeNav();
      // 已经在目标页时 hashchange 不会触发，手动滚到章节（例如重复点击“对接案例”）。
      if (location.hash === navLink.getAttribute("href") && state.route === "docs") {
        e.preventDefault();
        scrollToDocSection("client");
        return;
      }
    }
    const el = e.target.closest("[data-act]");
    if (!el) {
      if (e.target.classList.contains("modal-mask")) closeModal();
      return;
    }
    const act = el.dataset.act;
    try {
      switch (act) {
        case "nav-open": setNavOpen(true); break;
        case "nav-close": closeNav(); break;
        case "doc-jump": {
          if (tocSpy) tocSpy.jump(el.dataset.doc);
          closeToc(el);
          const target = document.getElementById(`doc-${el.dataset.doc}`);
          if (target) target.scrollIntoView({ behavior: "smooth", block: "start" });
          break;
        }
        case "guide-jump": {
          if (tocSpy) tocSpy.jump(el.dataset.guide);
          closeToc(el);
          const target = document.getElementById(`guide-${el.dataset.guide}`);
          if (target) target.scrollIntoView({ behavior: "smooth", block: "start" });
          break;
        }
        case "refresh": await route(); break;
        case "reload": location.reload(); break;
        case "theme": {
          const next = nextThemePreference();
          localStorage.setItem(THEME_KEY, next);
          applyTheme();
          toast(next === "auto" ? "已恢复跟随飞牛桌面" : next === "dark" ? "已固定为深色外观" : "已固定为浅色外观");
          break;
        }
        case "theme-pick": {
          const pref = el.dataset.theme || "auto";
          localStorage.setItem(THEME_KEY, pref);
          applyTheme();
          document.querySelectorAll("[data-act='theme-pick']").forEach((n) => {
            const on = n.dataset.theme === pref;
            n.classList.toggle("active", on);
            n.setAttribute("aria-checked", on ? "true" : "false");
          });
          break;
        }
        case "pick-cert": {
          if (!state.proxy) break;
          state.proxy.certDomain = el.dataset.domain || "";
          document.querySelectorAll(".cert-option").forEach((n) => {
            const on = n.dataset.domain === state.proxy.certDomain;
            n.classList.toggle("selected", on);
            n.setAttribute("aria-checked", on ? "true" : "false");
          });
          updateProxyPreview();
          break;
        }
        case "save-proxy": await saveProxySettings(); break;
        case "refresh-proxy-events": {
          el.disabled = true;
          try {
            const data = await api("/api/proxy-events?limit=50");
            const body = document.getElementById("proxy-events");
            if (body) body.innerHTML = proxyEventsBody(data.items || []);
            const badge = el.parentElement && el.parentElement.querySelector(".badge");
            if (badge) badge.textContent = data.items && data.items.length ? `最近 ${data.items.length} 条` : "暂无事件";
          } catch (err) {
            toast(err.message, "err");
          } finally {
            el.disabled = false;
          }
          break;
        }
        case "restart-proxy": await restartApplication({
          title: "重启应用？",
          text: "服务会短暂中断，内置反向代理会在重启后按新配置监听。",
        }); break;
        case "proxy-help": proxyHelpModal(); break;
        case "copy": await copyText(el.dataset.copy || ""); break;
        case "dismiss-banner": state.bannerDismissed = true; localStorage.setItem("fnos-oss-banner-dismissed", "1"); await route(); break;
        case "new-bucket": newBucketModal(); break;
        case "bucket-root": bucketRootModal(decodeURIComponent(el.dataset.bucket), el.dataset.root || ""); break;
        case "download-backup": {
          const scope = el.dataset.scope || "full";
          toast(scope === "meta" ? "正在生成元数据快照…" : "正在生成完整备份…");
          window.location.href = apiUrl(`/api/backup?scope=${enc(scope)}`);
          break;
        }
        case "pick-restore-file": document.getElementById("restore-file")?.click(); break;
        case "restore-upload": await uploadRestore(); break;
        case "restore-restart": await restartApplication(); break;
        case "restore-cancel": await cancelRestore(); break;
        case "open-feedback": window.open(FEEDBACK_URL, "_blank", "noopener,noreferrer"); break;
        case "copy-feedback-info": await copyText(state.feedbackInfo || ""); break;
        case "pick-folder": await pickBucketFolder(); break;
        case "new-key": await newKeyModal(); break;
        case "edit-key-scope": {
          const key = state.keys.find((k) => k.accessKey === el.dataset.access);
          if (key) await newKeyModal(key);
          break;
        }
        case "open-bucket": location.hash = `#/buckets/${el.dataset.bucket}`; break;
        case "crumb": {
          const prefix = decodeURIComponent(el.dataset.prefix || "");
          const seg = location.hash.replace(/^#\/buckets\//, "").split("?")[0];
          location.hash = `#/buckets/${seg}${prefix ? "?prefix=" + enc(prefix) : ""}`;
          break;
        }
        case "toggle-policy": {
          const b = decodeURIComponent(el.dataset.bucket);
          const next = el.dataset.policy === "public-read" ? "private" : "public-read";
          await api(`/api/buckets/${enc(b)}/policy`, { method: "PATCH", body: { policy: next } });
          toast(next === "public-read" ? "已设为公共读：匿名用户可下载对象" : "已设为私有", "ok");
          await route();
          break;
        }
        case "delete-bucket": {
          const b = decodeURIComponent(el.dataset.bucket);
          if (!await confirmDialog({ title: `删除存储桶 ${b}？`, text: "只有空存储桶可以删除。该操作不可撤销。" })) break;
          await api(`/api/buckets/${enc(b)}`, { method: "DELETE" });
          toast("存储桶已删除", "ok");
          location.hash = "#/buckets";
          if (location.hash === "#/buckets") await route();
          break;
        }
        case "upload": {
          const bucket = decodeURIComponent(el.dataset.bucket);
          const hash = location.hash;
          const pm = /[?&]prefix=([^&]*)/.exec(hash);
          const prefix = pm ? decodeURIComponent(pm[1]) : "";
          const input = document.createElement("input");
          input.type = "file";
          input.multiple = true;
          input.onchange = () => uploadFiles(bucket, prefix, input.files);
          input.click();
          break;
        }
        case "preview-object": {
          const b = decodeURIComponent(el.dataset.bucket);
          const k = decodeURIComponent(el.dataset.key);
          openPreview(b, k);
          break;
        }
        case "preview-step": stepPreview(Number(el.dataset.dir) || 1); break;
        case "download-object": {
          const b = decodeURIComponent(el.dataset.bucket);
          const k = decodeURIComponent(el.dataset.key);
          window.location.href = apiUrl(`/api/buckets/${enc(b)}/object?key=${enc(k)}&download=1`);
          break;
        }
        case "download-bucket": {
          const b = decodeURIComponent(el.dataset.bucket);
          const prefix = el.dataset.prefix ? decodeURIComponent(el.dataset.prefix) : "";
          toast(prefix ? "正在打包当前目录…" : "正在打包整个存储桶…");
          window.location.href = apiUrl(`/api/buckets/${enc(b)}/archive${prefix ? `?prefix=${enc(prefix)}` : ""}`);
          break;
        }
        case "delete-object": {
          const b = decodeURIComponent(el.dataset.bucket);
          const k = decodeURIComponent(el.dataset.key);
          if (!await confirmDialog({ title: "删除对象？", text: k })) break;
          await api(`/api/buckets/${enc(b)}/object?key=${enc(k)}`, { method: "DELETE" });
          toast("对象已删除", "ok");
          await route();
          break;
        }
        case "share-object": {
          const b = decodeURIComponent(el.dataset.bucket);
          const k = decodeURIComponent(el.dataset.key);
          await shareModal(b, k);
          break;
        }
        case "reveal": {
          const a = el.dataset.access;
          if (state.revealedSecrets.has(a)) state.revealedSecrets.delete(a); else state.revealedSecrets.add(a);
          await renderKeys();
          break;
        }
        case "toggle-key": {
          const access = el.dataset.access;
          const enabled = el.dataset.enabled === "true";
          await api(`/api/keys/${enc(access)}`, { method: "PATCH", body: { enabled: !enabled } });
          toast(!enabled ? "密钥已启用" : "密钥已停用", "ok");
          await renderKeys();
          break;
        }
        case "delete-key": {
          const access = el.dataset.access;
          if (!await confirmDialog({ title: "删除访问密钥？", text: "使用该密钥的客户端将立即无法通过认证。" })) break;
          await api(`/api/keys/${enc(access)}`, { method: "DELETE" });
          toast("密钥已删除", "ok");
          await renderKeys();
          break;
        }
        case "connect-tab": state.connectTab = el.dataset.tab; await renderConnect(); break;
        case "connect-reveal": state.connectReveal = !state.connectReveal; await renderConnect(); break;
        case "save-settings": await saveSettings(); break;
        case "modal-close": closeModal(); break;
        default: break;
      }
    } catch (err) {
      toast(err.message || "操作失败", "err");
    }
  });

  document.addEventListener("click", (e) => {
    if (e.target.closest("[data-modal-cancel]")) closeModal();
  });

  document.addEventListener("change", (e) => {
    if (e.target && e.target.id === "theme-mode") {
      localStorage.setItem(THEME_KEY, e.target.value);
      applyTheme();
      toast("外观已更新");
    }
  });

  document.addEventListener("submit", async (e) => {
    const form = e.target.closest("form[data-form]");
    if (!form) return;
    e.preventDefault();
    const kind = form.dataset.form;
    const fd = new FormData(form);
    try {
      if (kind === "new-bucket") {
        const name = String(fd.get("name") || "").trim();
        if (!name) return;
        const storage = String(fd.get("storage") || "internal");
        const rootPath = storage === "folder" ? String(fd.get("rootPath") || "").trim() : "";
        if (storage === "folder" && !rootPath) {
          toast("请先选择并授权一个目录", "err");
          return;
        }
        await api("/api/buckets", { method: "POST", body: { name, rootPath } });
        closeModal();
        toast(rootPath ? `存储桶 ${name} 已绑定到 ${rootPath}` : `存储桶 ${name} 已创建`, "ok");
        await route();
      } else if (kind === "bucket-root") {
        const bucket = decodeURIComponent(form.dataset.bucket);
        const rootPath = String(fd.get("rootPath") || "").trim();
        const data = await api(`/api/buckets/${enc(bucket)}`, { method: "PATCH", body: { rootPath } });
        closeModal();
        toast(data.bucket && data.bucket.rootPath ? `已指向 ${data.bucket.rootPath}` : "已改回应用数据卷", "ok");
        await route();
      } else if (kind === "new-key") {
        const bucket = String(fd.get("bucket") || "");
        const readOnly = fd.get("readOnly") === "on";
        const data = await api("/api/keys", { method: "POST", body: { label: String(fd.get("label") || ""), buckets: bucket ? [bucket] : [], readOnly } });
        closeModal();
        state.revealedSecrets.add(data.key.accessKey);
        toast("密钥已创建，请复制并保存", "ok");
        await route();
      } else if (kind === "edit-key-scope") {
        const access = form.dataset.access;
        const bucket = String(fd.get("bucket") || "");
        const readOnly = fd.get("readOnly") === "on";
        await api(`/api/keys/${enc(access)}`, { method: "PATCH", body: { buckets: bucket ? [bucket] : [], readOnly } });
        closeModal();
        toast("密钥范围已更新", "ok");
        await route();
      } else if (kind === "settings") {
        await saveSettings();
      }
    } catch (err) {
      toast(err.message || "操作失败", "err");
    }
  });

  async function saveSettings() {
    const endpoint = document.getElementById("public-endpoint");
    const cors = document.getElementById("cors-origins");
    const max = document.getElementById("max-upload");
    if (!cors || !max) return;
    const origins = cors.value.split(/\n+/).map((s) => s.trim()).filter(Boolean);

    await api("/api/settings", {
      method: "PATCH",
      body: {
        // When the built-in proxy is enabled this input is replaced by a
        // read-only preview, and the backend derives the address itself.
        ...(endpoint ? { publicEndpoint: endpoint.value.trim() } : {}),
        corsOrigins: origins,
        maxUploadSize: Math.max(0, Number(max.value) || 0) * 1024 * 1024,
      },
    });
    toast("设置已保存", "ok");
    state.settings = null;
    await route();
  }

  // Drag & drop upload on bucket pages.
  document.addEventListener("dragover", (e) => {
    if (state.route !== "buckets" || !location.hash.includes("/buckets/")) return;
    e.preventDefault();
  });
  document.addEventListener("drop", (e) => {
    if (state.route !== "buckets" || !location.hash.includes("/buckets/")) return;
    e.preventDefault();
    const seg = location.hash.replace(/^#\/buckets\//, "").split("?")[0];
    const pm = /[?&]prefix=([^&]*)/.exec(location.hash);
    uploadFiles(decodeURIComponent(seg), pm ? decodeURIComponent(pm[1]) : "", e.dataTransfer.files);
  });

  window.addEventListener("hashchange", () => {
    state.prefixFilter = "";
    route();
  });

  // ------------------------------------------------------------- boot
  async function bootApp() {
    applyTheme();
    watchTheme();
    initHostTheme();
    try {
      const [session, overview] = await Promise.all([
        api("/api/session"),
        api("/api/overview").catch(() => null),
      ]);
      state.session = session;
      state.overview = overview;
      if (!session.gateway) {
        renderGate("请从飞牛桌面打开", "管理端仅允许通过飞牛统一网关访问。请回到飞牛 fnOS 桌面，点击“轻量对象存储”图标进入。", "gateway_required");
        return;
      }
      if (!session.isAdmin) {
        renderGate("需要飞牛管理员权限", "当前账号不是管理员，无法管理对象存储。请使用管理员账号登录飞牛后重试。", "admin_required");
        return;
      }
      renderShell();
      if (!location.hash) location.hash = "#/overview";
      await route();
    } catch (err) {
      renderGate("无法连接管理端", err.message || "请确认应用正在运行。", "connection_failed");
    }
  }

  bootApp();
})();
