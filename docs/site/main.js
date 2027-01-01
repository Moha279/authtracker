/* Owner settings. Put the address where people can get AuthTracker here (for example a public repository).
   While it is empty, the main buttons lead to the "Run it yourself" section. */
const LINKS = { getIt: "https://github.com/Moha279/authtracker" };

{
  const $ = (s, r = document) => r.querySelector(s);
  const $$ = (s, r = document) => [...r.querySelectorAll(s)];
  document.documentElement.classList.add("js");

  if (/^https:\/\//.test(LINKS.getIt)) {
    for (const a of $$("[data-get]")) { a.href = LINKS.getIt; a.textContent = "Get AuthTracker"; }
  }

  const calm = matchMedia("(prefers-reduced-motion: reduce)");
  const motion = () => !!window.gsap && !calm.matches;

  /* ---------- The same steps as src/web/vault.ts in the app ---------- */
  const ITERATIONS = 600000;
  const toBase64 = (bytes) => btoa(String.fromCharCode(...bytes));
  const fromBase64 = (text) => Uint8Array.from(atob(text), (c) => c.charCodeAt(0));

  async function deriveKey(password, salt) {
    const material = await crypto.subtle.importKey("raw", new TextEncoder().encode(password.normalize("NFC")), "PBKDF2", false, ["deriveKey"]);
    return crypto.subtle.deriveKey({ name: "PBKDF2", hash: "SHA-256", salt, iterations: ITERATIONS }, material, { name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
  }
  async function encryptKey(key, plaintext) {
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const data = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, new TextEncoder().encode(plaintext));
    return `v1.${toBase64(iv)}.${toBase64(new Uint8Array(data))}`;
  }
  async function decryptKey(key, stored) {
    const [, iv, data] = stored.split(".");
    return new TextDecoder().decode(await crypto.subtle.decrypt({ name: "AES-GCM", iv: fromBase64(iv) }, key, fromBase64(data)));
  }
  const canEncrypt = !!window.crypto?.subtle;

  /* Letters settle from left to right, ending on the real text. */
  const NOISE = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
  const settling = new Map();
  function settle(el, text, duration) {
    settling.get(el)?.kill();
    if (!motion()) { el.textContent = text; return; }
    const s = { n: 0 };
    settling.set(el, gsap.to(s, {
      n: text.length, duration, ease: "power2.out",
      onUpdate() {
        const n = Math.floor(s.n);
        let t = text.slice(0, n);
        for (let i = n; i < text.length; i++) t += NOISE[(Math.random() * 64) | 0];
        el.textContent = t;
      },
      onComplete() { el.textContent = text; },
    }));
  }

  /* ---------- Hero: the line between your screen and the server ---------- */
  const story = $("#story"), view = $("#view"), hero = $("#hero"), split = $("#split"), range = $("#divider"), line = $("#line");
  const you = $(".side.you"), server = $(".side.server"), heroTop = $(".hero-top"), note = $(".split-note");
  const THUMB = 44; // same width as the slider thumb in styles.css, so the line sits under the pointer
  let engine = null, live = false;
  function placeLine() {
    range.setAttribute("aria-valuetext", `${Math.round(range.value / 10)}% shows what you see`);
    if (live) return; // story.js draws the line then
    const w = split.clientWidth, x = THUMB / 2 + (range.value / 1000) * (w - THUMB);
    server.style.clipPath = `inset(0 0 0 ${x}px)`;
    line.style.transform = `translateX(${x}px)`;
  }
  range.addEventListener("input", placeLine);
  new ResizeObserver(placeLine).observe(split);
  placeLine();

  async function lockRows() {
    const key = await crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, false, ["encrypt"]);
    const rows = [
      ["Secret key", "secret", "test", "7Qx2", "STRIPE_SECRET_KEY", "Webshop"],
      ["Secret key", "secret", "none", "31Kd", "OPENAI_API_KEY", "Support bot"],
      ["Secret key", "secret", "dev", "88Pq", "SUPABASE_SECRET_KEY", "Webshop"],
      ["Token", "token", "none", "72Hs", "GITHUB_TOKEN", "Release script"],
      ["API token", "token", "none", "05Vn", "CLOUDFLARE_API_TOKEN", "Deploys"],
    ];
    const cells = $$(".cipher");
    for (const [i, [label, kind, env, end, envName, usedIn]] of rows.entries()) {
      cells[i].textContent = await encryptKey(key, JSON.stringify({ label, kind, env, value: `demo_not_a_real_key_${end}`, envName, usedIn, notes: "", expires: "", rotated: "", previous: null }));
    }
    $("#closing-cipher").textContent = await encryptKey(key, "Right here.");
  }
  if (canEncrypt) lockRows().catch(() => { /* the static examples stay */ });

  /* ---------- The story: story.js draws it, this part feeds it real locked text ---------- */
  const el = (cls, ...children) => { const d = document.createElement("div"); d.className = cls; d.append(...children); return d; };
  const copyOf = (node) => { const c = node.cloneNode(true); c.inert = true; c.setAttribute("aria-hidden", "true"); return c; };
  const storyOk = () => !calm.matches && innerHeight >= 560 && innerWidth >= 340;

  /* Locked entries that all have the same length: cols characters, count of them. */
  async function lockedField(cols, count) {
    const key = await crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, false, ["encrypt"]);
    const size = ((cols - 20) / 4) * 3 - 16;
    const rows = await Promise.all(Array.from({ length: count }, (_, i) => encryptKey(key, `demo_not_a_real_key_${i}`.padEnd(size, " ").slice(0, size))));
    return rows.join("");
  }

  async function setUpStory() {
    if (!storyOk() || !window.AuthStory) return;
    const canvas = document.createElement("canvas");
    canvas.setAttribute("aria-hidden", "true");
    const plain = el("layer plain"), rim = el("layer rim"), base = el("layer base");
    engine = window.AuthStory({ canvas, story, view, range, line, steps: $$("#steps li"), counter: $("#counter"), handset: $("#handset"), closing: $("#closing"), closePlain: $("#closing-plain"), hero: { el: hero, plain, rim } });
    if (!engine) return;
    const phone = innerWidth < 768, cols = phone ? 48 : 108, count = phone ? 52 : 50;
    const sample = stored.textContent.trim();
    const field = canEncrypt ? await lockedField(cols, count) : $$(".cipher").map((c) => c.textContent.slice(0, cols)).join("").repeat(12);
    await Promise.all([document.fonts.load('600 40px "Red Hat Mono"'), document.fonts.ready]);
    engine.setData({ cols, field, key: DEFAULT_KEY, pass: DEFAULT_PASS, text: sample });

    function enter() {
      live = true;
      document.documentElement.classList.add("live");
      base.replaceChildren(heroTop, el("split", server), note);
      plain.replaceChildren(copyOf(heroTop), el("split", you), copyOf(note));
      for (const n of $$("[id]", plain)) n.removeAttribute("id");
      server.style.clipPath = "";
      split.remove();
      hero.append(base, rim, plain, range, line);
      view.prepend(canvas);
      engine.start();
      window.ScrollTrigger?.refresh();
    }
    function leave() {
      live = false;
      engine.stop();
      canvas.remove(); base.remove(); rim.remove(); plain.remove();
      for (const n of [plain, rim, $("#closing-plain")]) n.style.clipPath = "";
      document.documentElement.classList.remove("live");
      split.append(you, server, range, line);
      line.style.opacity = "";
      hero.append(heroTop, split, note);
      placeLine();
      window.ScrollTrigger?.refresh();
    }
    enter();
    let size = engine.size(), timer;
    const check = () => {
      if (live !== storyOk()) { live ? leave() : enter(); size = engine.size(); return; }
      const now = engine.size();
      if (live && (now[0] !== size[0] || now[1] !== size[1])) { size = now; engine.resize(); window.ScrollTrigger?.refresh(); }
    };
    addEventListener("resize", () => { clearTimeout(timer); timer = setTimeout(check, 120); });
    calm.addEventListener("change", check);
    canvas.addEventListener("webglcontextlost", () => { if (live) leave(); });

    // Lock the sample once for real, so the story can say how long it took on this computer.
    if (canEncrypt) {
      await new Promise((done) => setTimeout(done, 1500)); // after the page has settled, or the number would be too high
      const v = await lockIt(DEFAULT_KEY, DEFAULT_PASS);
      if (!vault) { vault = v; tellStory(DEFAULT_KEY, DEFAULT_PASS, v); showStored(v.text); }
    }
  }
  function tellStory(key, pass, { text, ms }) {
    if (!engine) return;
    engine.setData({ key, pass, text });
    $("#story-ms").textContent = `The rings are a picture of it. The real work took ${ms.toLocaleString("en")} ms in your browser.`;
  }

  /* ---------- Try the lock ---------- */
  const lockForm = $("#lock-form"), openForm = $("#open-form"), stored = $("#stored"), took = $("#took"), result = $("#open-result");
  const DEFAULT_KEY = $("#demo-key").defaultValue, DEFAULT_PASS = $("#demo-pass").defaultValue;
  let vault = null; // { salt, text, ms }, kept in memory only
  let busy = false;

  async function lockIt(key, pass) {
    const salt = crypto.getRandomValues(new Uint8Array(16));
    const t0 = performance.now();
    const text = await encryptKey(await deriveKey(pass, salt), key);
    return { salt, text, ms: Math.round(performance.now() - t0) };
  }
  function showStored(text) {
    const [, iv, data] = text.split(".");
    $(".p-iv", stored).textContent = iv;
    $(".p-data", stored).textContent = data;
  }

  /* The typed letters fly over the line. On the other side they are the locked text. */
  function flyKey(key, text) {
    const from = $("#demo-key").getBoundingClientRect(), wall = $("#vault").getBoundingClientRect();
    if (!motion() || from.bottom < 64 || from.top > innerHeight) return 0;
    const layer = el("flying"), letters = [...key].slice(0, 26), data = $(".p-data", stored).firstChild, stacked = wall.left < 40;
    layer.setAttribute("aria-hidden", "true");
    document.body.append(layer);
    const spot = document.createRange();
    letters.forEach((c, i) => {
      const s = document.createElement("span"), at = { x: from.left + 24 + i * Math.min(20, (from.width - 40) / letters.length), y: from.top + 27 };
      spot.setStart(data, i); spot.setEnd(data, i + 1);
      const to = spot.getBoundingClientRect(), end = { x: to.left + to.width / 2, y: to.top + to.height / 2 };
      s.textContent = c;
      layer.append(s);
      gsap.set(s, at);
      gsap.to(s, { x: end.x, duration: 0.95, delay: i * 0.022, ease: "power2.inOut" });
      gsap.to(s, { y: end.y, duration: 0.95, delay: i * 0.022, ease: "back.inOut(1.6)",
        onUpdate() {
          const over = stacked ? gsap.getProperty(s, "y") > wall.top : gsap.getProperty(s, "x") > wall.left;
          if (over && !s.className) { s.className = "locked"; s.textContent = text.split(".")[2][i]; }
        } });
    });
    gsap.to(stored, { opacity: 1, duration: 0.25, delay: 0.95 + letters.length * 0.022, startAt: { opacity: 0.12 }, onComplete() { layer.remove(); } });
    return 0.6;
  }
  function working(form, on) { busy = on; $("button", form).disabled = on; }
  function setResult(kind, ...content) { result.className = `open-result ${kind}`; result.replaceChildren(...content); }

  if (!canEncrypt) {
    took.textContent = "Your browser only allows this demo on a secure (https) page. The text above is a real example.";
    for (const b of $$("#lock-form button, #open-form button")) b.disabled = true;
  }

  lockForm.addEventListener("submit", async (e) => {
    e.preventDefault();
    if (busy) return;
    working(lockForm, true);
    took.textContent = "Doing 600,000 rounds…";
    try {
      vault = await lockIt($("#demo-key").value, $("#demo-pass").value);
      showStored(vault.text);
      if (!flyKey($("#demo-key").value, vault.text)) settle($(".p-data", stored), vault.text.split(".")[2], 0.8);
      tellStory($("#demo-key").value, $("#demo-pass").value, vault);
      $("#follow").hidden = !live;
      took.textContent = `Locked in ${vault.ms.toLocaleString("en")} ms, after 600,000 rounds. Lock it again and the text comes out different.`;
      setResult("", "Now try a wrong password, then the right one.");
    } catch {
      took.textContent = "Your browser could not lock it. Try another browser.";
    }
    working(lockForm, false);
  });

  openForm.addEventListener("submit", async (e) => {
    e.preventDefault();
    if (busy) return;
    working(openForm, true);
    setResult("", "Trying that password…");
    try {
      if (!vault) {
        // Nothing locked yet: lock the sample first, so there is something real to open.
        vault = await lockIt(DEFAULT_KEY, DEFAULT_PASS);
        showStored(vault.text);
      }
      const plain = await decryptKey(await deriveKey($("#open-pass").value, vault.salt), vault.text);
      const code = document.createElement("code");
      setResult("", "Open. Your key is ", code);
      settle(code, plain, 0.8);
    } catch {
      setResult("bad", "Wrong vault password. The text stays locked.");
      if (motion()) gsap.fromTo("#open-pass", { x: -7 }, { x: 0, duration: 0.45, ease: "elastic.out(1.4, 0.25)" });
    }
    working(openForm, false);
  });

  /* ---------- Logins ---------- */
  const LOGINS = [
    ["Figma", "Google", "sam.work@example.com", "None yet", "Not noted", "Northlight Studio"],
    ["GitHub", "email or passkey", "sam@example.com", "Security key", "Safe at home", "Personal"],
    ["Notion", "Apple", "sam@example.com", "None yet", "Not noted", "Personal"],
    ["Cloudflare", "email", "sam@example.com", "Authenticator app", "Password manager", "Personal"],
    ["Stripe", "Google", "sam@example.com", "Authenticator app", "Password manager", "Northlight Studio"],
    ["Vercel", "GitHub", "sam@example.com", "None yet", "Not noted", "Personal"],
  ];
  const site = $("#site"), sites = $("#sites"), said = $(".said"), factList = $("#answer dl"), facts = $$("#answer dd");
  const ways = $$("#ways li");
  let shown = "Figma";
  let typing; // the one-time typing demo, stopped as soon as the visitor takes over

  function bold(text) { const b = document.createElement("b"); b.textContent = text; return b; }
  function showLogin(login) {
    for (const b of $$("button", sites)) b.setAttribute("aria-pressed", String(b.dataset.site === login?.[0]));
    if (shown === login?.[0]) return;
    shown = login?.[0];
    for (const w of ways) w.classList.toggle("lit", !!login && login[1].split(" or ").includes(w.textContent));
    factList.hidden = !login;
    if (login) {
      said.replaceChildren("You sign in to ", bold(login[0]), " with ", bold(login[1]), ", as ", bold(login[2]), ".");
      facts.forEach((dd, i) => { dd.textContent = login[i + 3]; });
    } else {
      said.textContent = "Nothing saved for that site. Maybe you never signed up.";
    }
    if (motion()) gsap.fromTo(said, { clipPath: "inset(0 100% 0 0)" }, { clipPath: "inset(0 0% 0 0)", duration: 0.55, ease: "power3.out", clearProps: "clipPath", overwrite: true });
  }
  function filterSites(q) {
    const hits = LOGINS.filter((l) => l[0].toLowerCase().includes(q));
    for (const b of $$("button", sites)) b.hidden = !hits.some((l) => l[0] === b.dataset.site);
    return hits;
  }
  function search() {
    const q = site.value.trim().toLowerCase(), hits = filterSites(q);
    if (q) showLogin(hits[0]);
  }
  for (const login of LOGINS) {
    const b = document.createElement("button"), av = document.createElement("i");
    b.type = "button";
    b.dataset.site = login[0];
    b.setAttribute("aria-pressed", String(login[0] === shown));
    av.className = `av ${login[0].toLowerCase()}`;
    av.textContent = login[0][0];
    av.setAttribute("aria-hidden", "true");
    b.append(av, login[0]);
    b.addEventListener("click", () => { typing?.kill(); site.value = ""; filterSites(""); showLogin(login); });
    sites.append(b);
  }
  site.addEventListener("input", () => { typing?.kill(); search(); });
  site.addEventListener("focus", () => typing?.kill());

  /* ---------- Clipboard lines and the 60 seconds ---------- */
  const ENV = {
    test: ["demo_not_a_real_key_pub_1Ab9", "demo_not_a_real_key_7Qx2", "demo_not_a_real_key_44Lm"],
    live: ["demo_not_a_real_key_pub_5Rc8", "demo_not_a_real_key_9Zt4", "demo_not_a_real_key_60Wd"],
  };
  const envButtons = $$("[data-env]"), values = $$("#env-lines i"), copySay = $("#copy-say"), ring = $("#ring"), secs = $("#secs");
  /* A copy of the lines lifts off the paper and drops into the clipboard. */
  function flyLines() {
    const a = $("#env-lines").getBoundingClientRect(), b = $(".ring").getBoundingClientRect();
    if (!motion() || b.top > innerHeight) return;
    const ghost = document.createElement("pre");
    ghost.className = "ghost"; ghost.setAttribute("aria-hidden", "true");
    ghost.textContent = $$(".el").map((l) => l.textContent).join("\n");
    document.body.append(ghost);
    const w = ghost.offsetWidth, h = ghost.offsetHeight;
    gsap.set(ghost, { x: a.left, y: a.top, scale: Math.min(1, a.width / w), transformOrigin: "0 0" });
    gsap.timeline({ onComplete() { ghost.remove(); } })
      .to(ghost, { y: "-=26", rotation: -3, duration: 0.2, ease: "power2.out" })
      .to(ghost, { x: b.left + b.width / 2 - w * 0.09, y: b.top + b.height / 2 - h * 0.09, scale: 0.18, rotation: 0, duration: 0.5, ease: "power3.in" })
      .fromTo("#secs", { scale: 1.25 }, { scale: 1, duration: 0.4, ease: "back.out(2)" });
  }
  let env = "test";
  for (const b of envButtons) b.addEventListener("click", () => {
    if (b.dataset.env === env) return;
    env = b.dataset.env;
    for (const o of envButtons) o.setAttribute("aria-pressed", String(o === b));
    const write = () => values.forEach((v, i) => { v.textContent = ENV[env][i]; });
    write();
    if (motion()) gsap.fromTo(values, { yPercent: 130 }, { yPercent: 0, duration: 0.32, stagger: 0.05, ease: "power3.out", overwrite: true });
  });

  let tick;
  $("#copy-env").addEventListener("click", async () => {
    clearInterval(tick);
    ring.style.strokeDashoffset = "0";
    secs.textContent = "60";
    try {
      await navigator.clipboard.writeText($$(".el").map((l) => l.textContent + "\n").join(""));
    } catch {
      copySay.textContent = "Your browser blocked the copy. Select the lines above instead.";
      return;
    }
    flyLines();
    const end = performance.now() + 60000;
    copySay.setAttribute("aria-live", "off"); // a screen reader should not hear every second
    const paint = () => {
      const left = Math.max(0, Math.ceil((end - performance.now()) / 1000));
      ring.style.strokeDashoffset = String(1 - left / 60);
      secs.textContent = left;
      copySay.textContent = `Copied. The app would clear it in ${left} seconds.`;
      if (left === 0) {
        clearInterval(tick);
        copySay.removeAttribute("aria-live");
        copySay.textContent = "In the app, your clipboard would be empty now. This page leaves it alone.";
      }
    };
    paint();
    tick = setInterval(paint, 1000);
  });

  /* ---------- Run tabs and copy buttons ---------- */
  const tabs = $$("[role=tab]");
  if (tabs.length) {
    function pick(tab) {
      for (const t of tabs) {
        const on = t === tab;
        t.setAttribute("aria-selected", String(on));
        t.tabIndex = on ? 0 : -1;
        document.getElementById(t.getAttribute("aria-controls")).hidden = !on;
      }
      window.ScrollTrigger?.refresh();
    }
    tabs.forEach((t, i) => {
      t.addEventListener("click", () => pick(t));
      t.addEventListener("keydown", (e) => {
        if (e.key !== "ArrowRight" && e.key !== "ArrowLeft") return;
        e.preventDefault();
        const delta = e.key === "ArrowRight" ? 1 : -1;
        const next = tabs[(i + delta + tabs.length) % tabs.length];
        pick(next);
        next.focus();
      });
    });
    pick(tabs[0]);
  }

  for (const b of $$("[data-copy]")) b.addEventListener("click", async () => {
    try {
      await navigator.clipboard.writeText($("pre", b.parentElement).textContent);
      b.textContent = "Copied";
    } catch { b.textContent = "Select and copy"; }
    setTimeout(() => { b.textContent = "Copy"; }, 2000);
  });

  /* ---------- AI: the way of the secrets, past the terminal ---------- */
  const flow = $("#flow"), route = $("#route-line"), cargo = $("#cargo");
  let routeLength = 0;
  function drawRoute() {
    const box = (s) => { const e = $(s, flow); return { l: e.offsetLeft, t: e.offsetTop, r: e.offsetLeft + e.offsetWidth, b: e.offsetTop + e.offsetHeight, cx: e.offsetLeft + e.offsetWidth / 2, cy: e.offsetTop + e.offsetHeight / 2 }; };
    const v = box(".source"), a = box(".term"), f = box(".file"), q = 22;
    if (a.l > v.r) {
      const y = 36;
      route.setAttribute("d", `M${v.cx} ${v.t} V${y + q} Q${v.cx} ${y} ${v.cx + q} ${y} H${f.cx - q} Q${f.cx} ${y} ${f.cx} ${y + q} V${f.t}`);
      $("#route-in").setAttribute("d", `M${v.r} ${a.cy} H${a.l}`);
    } else {
      const x = v.r + 26;
      route.setAttribute("d", `M${v.r} ${v.cy} H${x - q} Q${x} ${v.cy} ${x} ${v.cy + q} V${f.cy - q} Q${x} ${f.cy} ${x - q} ${f.cy} H${f.r}`);
      $("#route-in").setAttribute("d", `M${v.cx} ${v.b} V${a.t}`);
    }
    $("#route-edge").setAttribute("d", route.getAttribute("d"));
    routeLength = route.getTotalLength();
    sendCargo(cargoAt);
  }
  let cargoAt = 0.5; // 0 is still in the vault, 1 is on the disk
  function sendCargo(p) {
    cargoAt = p;
    const text = cargo.getComputedTextLength() || 470;
    cargo.setAttribute("startOffset", -text + p * (routeLength + text));
  }
  new ResizeObserver(drawRoute).observe(flow);

  /* Headings unlock as they come in: words keep their place, letters settle in under half a second. */
  function unlockHeading(h) {
    const text = h.textContent, words = text.split(" ");
    const sr = document.createElement("span"), show = document.createElement("span");
    sr.className = "sr"; sr.textContent = text; show.setAttribute("aria-hidden", "true");
    words.forEach((w, i) => { const s = document.createElement("span"); s.textContent = w; show.append(s, i < words.length - 1 ? " " : ""); });
    h.replaceChildren(sr, show);
    const spans = [...show.children];
    spans.map((s) => s.getBoundingClientRect().width).forEach((w, i) => { spans[i].style.cssText = `display:inline-block;width:${w + 0.5}px;white-space:nowrap`; });
    const s = { n: 0 };
    gsap.to(s, { n: 1, duration: 0.45, ease: "none",
      onUpdate() { spans.forEach((el, i) => { const w = words[i], keep = Math.ceil(w.length * (0.3 + 0.7 * s.n)); el.textContent = w.slice(0, keep) + [...w.slice(keep)].map(() => NOISE[26 + ((Math.random() * 26) | 0)]).join(""); }); },
      onComplete() { h.textContent = text; } });
  }

  /* ---------- Scroll motion. Without it, every section already shows its final state. ---------- */
  const storyReady = setUpStory().catch((e) => { console.warn("Story not available", e); });
  if (window.gsap && window.ScrollTrigger) {
    gsap.registerPlugin(ScrollTrigger);
    gsap.matchMedia().add({
      ok: "(prefers-reduced-motion: no-preference)",
      phone: "(max-width: 767px)",
      roomy: "(min-width: 1024px) and (min-height: 760px)",
    }, (ctx) => {
      const { ok, phone, roomy } = ctx.conditions;
      if (!ok) return;
      const hidden = "inset(0 100% 0 0)", full = "inset(0 0% 0 0)";

      // Lock: the server half slides in from the right, its edge is the line.
      gsap.fromTo("#vault", phone ? { yPercent: 0 } : { xPercent: 100 }, { xPercent: 0, yPercent: 0, ease: "power1.out", scrollTrigger: { trigger: "#lock", start: "top 95%", end: "top 20%", scrub: true } });
      $$("h2").filter((h) => !h.closest("#story, #closing, .warn")).forEach((h) => ScrollTrigger.create({ trigger: h, start: "top 88%", once: true, onEnter: () => unlockHeading(h) }));

      // Logins: the page types a search once, unless the visitor is already using it.
      ScrollTrigger.create({ trigger: ".ask", start: "top 62%", once: true, onEnter() {
        if (site.value || document.activeElement === site) return;
        const word = "git", c = { n: 0 };
        typing = gsap.to(c, { n: word.length, duration: 0.9, delay: 0.5, ease: "none", onUpdate() {
          const t = word.slice(0, Math.round(c.n));
          if (site.value !== t) { site.value = t; search(); }
        } });
      } });

      // Keys: the paper turns to face you, its lines print, then the 7 days run out.
      gsap.fromTo("#paper", { rotationY: phone ? 0 : 34, rotationX: 10, scale: 0.94 }, { rotationY: phone ? 0 : 7, rotationX: 0, scale: 1, ease: "power1.out", scrollTrigger: { trigger: "#paper", start: "top bottom", end: "top 25%", scrub: 0.4 } });
      gsap.fromTo(".el", { clipPath: hidden }, { clipPath: full, duration: 0.8, stagger: 0.14, ease: "power3.inOut", scrollTrigger: { trigger: ".paper", start: "top 70%", once: true } });
      gsap.timeline({ defaults: { ease: "none" }, scrollTrigger: { trigger: ".lanes", start: "top 88%", end: "top 45%", scrub: 0.6 } })
        .fromTo(".lane.new", { clipPath: hidden }, { clipPath: full, duration: 1 })
        .fromTo(".lane.old", { clipPath: hidden }, { clipPath: full, duration: 0.58 }, 0);

      // AI session: pinned only when the whole stage fits on the screen.
      const stage = $("#stage");
      stage.classList.toggle("pinned", roomy);
      const pin = roomy && stage.offsetHeight <= innerHeight - 64;
      if (!pin) stage.classList.remove("pinned");
      const tl = gsap.timeline({ defaults: { ease: "none" }, scrollTrigger: pin
        ? { trigger: stage, start: "top 64px", end: "+=1900", pin: true, scrub: 0.4 }
        : { trigger: "#flow", start: "top 70%", end: "bottom 75%", scrub: 0.4 } });
      const lines = $$(".term-in p"), adds = $$(".fl.add"), trip = { p: 0 };
      const show = (target, vars, at) => tl.fromTo(target, { clipPath: hidden }, { clipPath: full, duration: 0.7, ...vars }, at);
      lines.slice(1, 6).forEach((l) => show(l, {}, ">0.1"));
      tl.fromTo(trip, { p: 0 }, { p: 1, duration: 4.2, onUpdate() { sendCargo(trip.p); } }, ">0.1");
      show(adds, { duration: 0.8, stagger: 0.5 }, "<2.3");
      show(lines.slice(6), { stagger: 0.6 });
      tl.to({}, { duration: 0.8 });

      // Table: the readable entry turns into what the server holds.
      const entry = (o) => JSON.stringify(o);
      const before = [entry({ label: "Secret key", env: "test", value: "demo_not_a_real_key_7Qx2", envName: "STRIPE_SECRET_KEY", usedIn: "Webshop" }), entry({ login: "sam@example.com", organisation: "Northlight Studio", dashboard: "https://dashboard.stripe.com" })];
      $$(".locked code").forEach((c, i) => {
        const after = c.dataset.text ??= c.textContent, s = { n: 0 }, len = 190;
        const paint = () => { const k = Math.round(s.n * len); c.textContent = after.slice(0, k) + before[i].padEnd(len, " ").slice(k); };
        paint();
        gsap.to(s, { n: 1, ease: "none", onUpdate: paint, scrollTrigger: { trigger: c, start: "top 82%", end: "top 42%", scrub: 0.3 } });
      });
      // The line itself opens and becomes the warning.
      gsap.fromTo(".warn-fill", { clipPath: phone ? "inset(0 0 99% 0)" : `inset(0 ${innerWidth / 2 - 4}px 0 ${innerWidth / 2}px)` }, { clipPath: phone ? "inset(0 0 0% 0)" : "inset(0 0px 0 0px)", ease: "power2.in", scrollTrigger: { trigger: "#warn", start: "top 90%", end: phone ? "top 60%" : "top 38%", scrub: true } });
      // Devices: the desktop lies back, the phone steps out in front of it.
      gsap.fromTo(".desk", { rotationX: 38, rotationZ: phone ? 0 : -5, scale: 0.9 }, { rotationX: 0, rotationZ: 0, scale: 1, ease: "power1.out", transformOrigin: "50% 100%", scrollTrigger: { trigger: "#shots", start: "top 95%", end: "top 20%", scrub: 0.4 } });
      gsap.fromTo(".phone", { xPercent: phone ? 0 : -70, yPercent: 40, z: 260, rotationY: -28 }, { xPercent: 0, yPercent: 0, z: 0, rotationY: 0, ease: "power1.out", scrollTrigger: { trigger: "#shots", start: "top 75%", end: "bottom 95%", scrub: 0.4 } });
      gsap.from("#code span", { rotationX: -95, transformOrigin: "50% 0%", duration: 0.6, stagger: 0.18, ease: "back.out(1.6)", scrollTrigger: { trigger: "#code", start: "top 85%", once: true } });
    });
    storyReady.then(() => {
      ScrollTrigger.refresh();
      for (const img of $$(".devices img")) { img.loading = "eager"; img.decode().catch(() => {}); } // ready before the visitor gets there
    });
  }
}
