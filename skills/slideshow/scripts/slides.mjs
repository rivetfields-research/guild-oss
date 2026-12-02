#!/usr/bin/env node
// Render TikTok/Instagram-style photo carousels from a JSON spec.
// Photos come from image generation (or the user); every word of text is laid out here,
// so captions are crisp and spelled exactly as written.
//
//   slides.mjs render <spec.json> [--out DIR]    -> DIR/slide-01.png … + DIR/carousel.png
//   slides.mjs styles                            -> list styles and the fields each uses
//   slides.mjs example [style]                   -> print an example spec
import { existsSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));

const W = 1080;
const H = 1920;

const STYLES = {
  tiktok: {
    about: "TikTok's own caption look: bold white text with a dark outline, centred over a full-bleed photo.",
    fields: "image, title, subtitle?, position? (top|middle|bottom, default middle)",
  },
  highlight: {
    about: "Big outlined headline where chosen words are coloured, plus an optional short list. Study/tips carousels.",
    fields: "image, title, highlight? [words], subtitle?, list? [lines], position?",
  },
  labels: {
    about: "Small white tags pinned around the photo (+protein, +fibre). Food, outfits, desk setups.",
    fields: "image, title?, labels [{text, x, y}] with x/y as 0-100 percent of the slide",
  },
  editorial: {
    about: "Elegant serif title with a small line under it, centred. Calm, premium topics.",
    fields: "image, kicker?, title, subtitle?",
  },
  card: {
    about: "Clean white card: serif title and a grid of items (picture + name + note). Guides and checklists.",
    fields: "title, subtitle?, items [{image?, name, note?}] (3-6 items), image? as hero for a cover",
  },
};

const PALETTE = ["#c77dff", "#ff5fa2", "#53e0a8", "#ffd23f", "#5bc0ff", "#ff8a3d"];

function esc(value) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function colourWords(text, words = []) {
  const wanted = new Map(words.map((w, i) => [String(w).toLowerCase(), PALETTE[i % PALETTE.length]]));
  return String(text)
    .split(/(\s+)/)
    .map((part) => {
      const key = part.toLowerCase().replace(/[^\p{L}\p{N}'-]/gu, "");
      const colour = wanted.get(key);
      return colour ? `<span class="pop" style="color:${colour}">${esc(part)}</span>` : esc(part);
    })
    .join("");
}

async function imageUrl(file, baseDir) {
  if (!file) return "";
  if (/^(https?:|data:)/.test(file)) return file;
  const resolved = path.resolve(baseDir, file);
  if (!existsSync(resolved)) throw new Error(`Image not found: ${resolved}`);
  const ext = path.extname(resolved).slice(1).toLowerCase().replace("jpg", "jpeg");
  const data = await readFile(resolved);
  return `data:image/${ext || "png"};base64,${data.toString("base64")}`;
}

const BASE_CSS = `
*{box-sizing:border-box;margin:0;padding:0}
html,body{width:${W}px;height:${H}px;overflow:hidden;background:#111}
.slide{position:relative;width:${W}px;height:${H}px;overflow:hidden}
.photo{position:absolute;inset:0;width:100%;height:100%;object-fit:cover}
.sans{font-family:"TikTok Sans","Proxima Nova","SF Pro Display",-apple-system,"Helvetica Neue",Arial,sans-serif}
.serif{font-family:"New York","Didot","Bodoni 72","Playfair Display",Georgia,"Times New Roman",serif}
.outlined{color:#fff;-webkit-text-stroke:7px #000;paint-order:stroke fill;text-shadow:0 3px 10px rgba(0,0,0,.35)}
.pop{-webkit-text-stroke:7px #fff;paint-order:stroke fill;text-shadow:0 0 0 #000,0 4px 0 rgba(0,0,0,.85),0 6px 14px rgba(0,0,0,.4)}
.soft{color:#fff;text-shadow:0 1px 3px rgba(0,0,0,.75),0 0 12px rgba(0,0,0,.35)}
.stack{text-wrap:balance;position:absolute;left:70px;right:70px;display:flex;flex-direction:column;align-items:center;text-align:center;gap:22px}
.pos-top{top:210px}.pos-middle{top:50%;transform:translateY(-50%)}.pos-bottom{bottom:300px}
`;

function slideHtml(slide, style, img, items) {
  const pos = `pos-${slide.position || (style === "editorial" ? "middle" : "middle")}`;
  if (style === "tiktok") {
    return `<div class="slide">${img ? `<img class="photo" src="${img}">` : ""}
      <div class="stack ${pos}">
        <div class="sans outlined" style="font-size:${fit(slide.title, 96, 68)}px;font-weight:800;line-height:1.1">${esc(slide.title)}</div>
        ${slide.subtitle ? `<div class="sans outlined" style="font-size:46px;font-weight:650;line-height:1.22">${esc(slide.subtitle)}</div>` : ""}
      </div></div>`;
  }
  if (style === "highlight") {
    return `<div class="slide">${img ? `<img class="photo" src="${img}">` : ""}
      <div class="stack ${slide.position ? pos : "pos-top"}">
        <div class="sans outlined" style="font-size:${fit(slide.title, 108, 74)}px;font-weight:900;line-height:1.04;letter-spacing:-1px">${colourWords(slide.title, slide.highlight)}</div>
        ${slide.subtitle ? `<div class="sans outlined" style="font-size:46px;font-weight:700">${esc(slide.subtitle)}</div>` : ""}
        ${(slide.list || []).map((l) => `<div class="sans outlined" style="font-size:44px;font-weight:700;line-height:1.1">${esc(l)}</div>`).join("")}
      </div></div>`;
  }
  if (style === "labels") {
    const tags = (slide.labels || [])
      .map(
        (l) => `<div class="sans" style="position:absolute;left:${l.x}%;top:${l.y}%;transform:translate(-50%,-50%);
          color:#fff;font-size:40px;font-weight:600;white-space:nowrap;font-style:italic;
          text-shadow:0 1px 3px rgba(0,0,0,.8),0 0 12px rgba(0,0,0,.4)">${esc(l.text)}</div>`,
      )
      .join("");
    return `<div class="slide">${img ? `<img class="photo" src="${img}">` : ""}
      ${slide.title ? `<div class="stack pos-top" style="gap:6px"><div class="sans soft" style="font-size:${fit(slide.title, 84, 60)}px;font-weight:600;line-height:1.1">${esc(slide.title)}</div>
      ${slide.subtitle ? `<div class="sans soft" style="font-size:32px;font-weight:500">${esc(slide.subtitle)}</div>` : ""}</div>` : ""}
      ${tags}</div>`;
  }
  if (style === "editorial") {
    return `<div class="slide">${img ? `<img class="photo" src="${img}">` : ""}
      <div style="position:absolute;inset:0;background:radial-gradient(ellipse at center,rgba(0,0,0,.28),rgba(0,0,0,0) 65%)"></div>
      <div class="stack ${pos}" style="gap:14px">
        ${slide.kicker ? `<div class="serif" style="color:#fff;font-size:34px;letter-spacing:2px;text-shadow:0 1px 6px rgba(0,0,0,.6)">${esc(slide.kicker)}</div>` : ""}
        <div class="serif" style="color:#fff;font-size:${fit(slide.title, 112, 76)}px;line-height:1.02;text-shadow:0 2px 14px rgba(0,0,0,.55)">${esc(slide.title)}</div>
        ${slide.subtitle ? `<div class="serif" style="color:#fff;font-size:36px;font-style:italic;text-shadow:0 1px 8px rgba(0,0,0,.6)">${esc(slide.subtitle)}</div>` : ""}
      </div></div>`;
  }
  if (style === "card") {
    const grid = items
      .map(
        (it) => `<div style="display:flex;flex-direction:column;align-items:center;text-align:center;gap:12px">
          ${it.src ? `<img src="${it.src}" style="width:${items.length <= 4 ? 360 : 290}px;height:${items.length <= 4 ? 360 : 290}px;object-fit:contain;mix-blend-mode:multiply">` : ""}
          <div class="sans" style="font-size:34px;font-weight:700;color:#1b1b1b">${esc(it.name)}</div>
          ${it.note ? `<div class="sans" style="font-size:27px;line-height:1.25;color:#5a5a5a;max-width:300px">${esc(it.note)}</div>` : ""}
        </div>`,
      )
      .join("");
    const cols = items.length === 4 || items.length === 2 ? 2 : 3;
    return `<div class="slide" style="background:#fff;display:flex;flex-direction:column;padding:150px 64px 120px">
      <div style="text-align:center">
        <div class="serif" style="font-size:${fit(slide.title, 92, 64)}px;line-height:1.06;color:#141414;text-wrap:balance">${slide.titleHtml || esc(slide.title)}</div>
        ${slide.subtitle ? `<div class="serif" style="margin-top:16px;font-size:34px;font-style:italic;color:#666">${esc(slide.subtitle)}</div>` : ""}
      </div>
      ${items.length ? `<div style="flex:1;display:grid;grid-template-columns:repeat(${cols},1fr);align-content:space-evenly;gap:40px 24px;margin-top:40px">${grid}</div>` : ""}
      ${img && !items.length ? `<div style="flex:1;position:relative;margin-top:40px"><img src="${img}" style="position:absolute;inset:0;width:100%;height:100%;object-fit:contain;mix-blend-mode:multiply"></div>` : ""}
    </div>`;
  }
  throw new Error(`Unknown style "${style}". Run: slides.mjs styles`);
}

function fit(text, max, min) {
  const n = String(text || "").length;
  if (n <= 18) return max;
  if (n >= 70) return min;
  return Math.round(max - ((n - 18) / 52) * (max - min));
}

async function launchBrowser() {
  const { chromium } = await import("playwright-core");
  const attempts = [];
  const bundled = chromium.executablePath();
  if (bundled && existsSync(bundled)) attempts.push({ executablePath: bundled });
  attempts.push({ channel: "chrome" }, { channel: "msedge" });
  for (const p of [
    "/Applications/Brave Browser.app/Contents/MacOS/Brave Browser",
    "/Applications/Chromium.app/Contents/MacOS/Chromium",
    "C:/Program Files/BraveSoftware/Brave-Browser/Application/brave.exe",
    "/usr/bin/chromium",
    "/usr/bin/chromium-browser",
    "/usr/bin/google-chrome",
  ]) {
    if (existsSync(p)) attempts.push({ executablePath: p });
  }
  let last;
  for (const opts of attempts) {
    try {
      return await chromium.launch({ headless: true, ...opts });
    } catch (error) {
      last = error;
    }
  }
  throw new Error(`No Chromium-based browser found to render slides (${last?.message ?? "none tried"})`);
}

async function render(specPath, outDir) {
  const spec = JSON.parse(await readFile(specPath, "utf8"));
  const baseDir = path.dirname(path.resolve(specPath));
  const out = outDir ? path.resolve(outDir) : path.resolve(baseDir, spec.out || "slides");
  await mkdir(out, { recursive: true });
  const slides = spec.slides || [];
  if (!slides.length) throw new Error("Spec has no slides");
  const browser = await launchBrowser();
  const files = [];
  try {
    const page = await browser.newPage({ viewport: { width: W, height: H }, deviceScaleFactor: 1 });
    for (const [i, slide] of slides.entries()) {
      const style = slide.style || spec.style || "tiktok";
      const img = await imageUrl(slide.image, baseDir);
      const items = [];
      for (const it of slide.items || []) items.push({ ...it, src: await imageUrl(it.image, baseDir) });
      const html = `<!doctype html><html><head><meta charset="utf-8"><style>${BASE_CSS}</style></head><body>${slideHtml(slide, style, img, items)}</body></html>`;
      await page.setContent(html, { waitUntil: "load" });
      await page.evaluate(() => document.fonts.ready);
      const file = path.join(out, `slide-${String(i + 1).padStart(2, "0")}.png`);
      await page.screenshot({ path: file, type: "png" });
      files.push(file);
    }
    // One preview image with every slide side by side, for chat.
    const thumbs = await Promise.all(files.map((f) => imageUrl(f, out)));
    const tw = 360;
    const th = 640;
    const gap = 24;
    const sheetW = thumbs.length * tw + (thumbs.length + 1) * gap;
    await page.setViewportSize({ width: sheetW, height: th + gap * 2 });
    await page.setContent(
      `<!doctype html><html><body style="margin:0;background:#f4f3ef;display:flex;gap:${gap}px;padding:${gap}px">${thumbs
        .map((t) => `<img src="${t}" style="width:${tw}px;height:${th}px;border-radius:18px;object-fit:cover">`)
        .join("")}</body></html>`,
      { waitUntil: "load" },
    );
    const sheet = path.join(out, "carousel.png");
    await page.screenshot({ path: sheet, type: "png" });
    files.push(sheet);
  } finally {
    await browser.close();
  }
  spec.out = path.relative(baseDir, out) || ".";
  await writeFile(path.resolve(specPath), JSON.stringify(spec, null, 2));
  console.log(JSON.stringify({ ok: true, slides: files.slice(0, -1), carousel: files.at(-1) }, null, 2));
}

// Small JPEG data URL of an image, so widgets stay light (widgets only accept data: images).
async function thumb(page, file, w, h) {
  const src = await imageUrl(file, process.cwd());
  await page.setViewportSize({ width: w, height: h });
  await page.setContent(`<!doctype html><html><body style="margin:0"><img src="${src}" style="width:${w}px;height:${h}px;object-fit:cover;display:block"></body></html>`, { waitUntil: "load" });
  const buf = await page.screenshot({ type: "jpeg", quality: 78 });
  return `data:image/jpeg;base64,${buf.toString("base64")}`;
}

const WIDGET_CSS = `body{margin:0;font-family:-apple-system,"SF Pro Text","Helvetica Neue",Arial,sans-serif;color:#1d1d1f;background:transparent}
.head{display:flex;justify-content:space-between;align-items:baseline;margin:2px 2px 10px}
.title{font-weight:650;font-size:15px}.meta{color:#86868b;font-size:13px}
.row{display:flex;gap:10px;overflow-x:auto;padding-bottom:6px}
.row img{width:150px;height:267px;object-fit:cover;border-radius:12px;flex:none;box-shadow:0 1px 3px rgba(0,0,0,.12)}
.week{margin-top:14px}.wk{font-weight:650;font-size:14px;margin:0 2px 8px}
.days{display:grid;grid-template-columns:repeat(7,1fr);gap:8px}
.day{display:flex;flex-direction:column;gap:6px;min-width:0}
.dn{font-size:12px;color:#86868b}.dn b{color:#1d1d1f;font-weight:600}
.card{position:relative;aspect-ratio:9/16;border-radius:10px;overflow:hidden;background:#f2f2f4}
.card img{width:100%;height:100%;object-fit:cover;display:block}
.empty{border:1px dashed #d2d2d7;background:transparent}
.t{font-size:12px;color:#1d1d1f;display:flex;align-items:center;gap:5px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.dot{width:7px;height:7px;border-radius:50%;flex:none}
.posted{background:#34c759}.scheduled{background:#ff9f0a}.draft{background:#c7c7cc}
@media (prefers-color-scheme:dark){body{color:#f5f5f7}.dn b,.t{color:#f5f5f7}.card{background:#2c2c2e}.empty{border-color:#48484a}}`;

// widget: a row of slide thumbnails, ready for show_widget.
async function widget(specPath, outPath) {
  const spec = JSON.parse(await readFile(specPath, "utf8"));
  const baseDir = path.dirname(path.resolve(specPath));
  const outDir = path.resolve(baseDir, spec.out || "slides");
  const files = (spec.slides || []).map((_, i) => path.join(outDir, `slide-${String(i + 1).padStart(2, "0")}.png`)).filter((f) => existsSync(f));
  if (!files.length) throw new Error("Render the slides first (slides.mjs render)");
  const browser = await launchBrowser();
  let html;
  try {
    const page = await browser.newPage();
    const thumbs = [];
    for (const f of files) thumbs.push(await thumb(page, f, 300, 534));
    html = `<style>${WIDGET_CSS}</style><div class="head"><div class="title">${esc(spec.name || "Slideshow")}</div><div class="meta">${files.length} slides · 9:16</div></div>
<div class="row">${thumbs.map((t, i) => `<img src="${t}" alt="Slide ${i + 1}">`).join("")}</div>`;
  } finally {
    await browser.close();
  }
  const out = path.resolve(outPath || path.join(outDir, "widget.html"));
  await writeFile(out, html);
  console.log(JSON.stringify({ ok: true, widget: out, bytes: Buffer.byteLength(html) }));
}

// calendar: a two-week posting plan with thumbnails, ready for show_widget.
// plan.json: {name?, start?: "YYYY-MM-DD" (a Monday; default this week), posts:[{date,time,title,image?,status?}]}
async function calendar(planPath, outPath) {
  const plan = JSON.parse(await readFile(planPath, "utf8"));
  const baseDir = path.dirname(path.resolve(planPath));
  const posts = plan.posts || [];
  const first = plan.start ? new Date(plan.start + "T12:00:00") : new Date(posts.map((p) => p.date).sort()[0] + "T12:00:00");
  const monday = new Date(first);
  monday.setDate(first.getDate() - ((first.getDay() + 6) % 7));
  const iso = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  const names = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
  // Thumbnails: when a post has none, or repeats the previous post's, rotate through the other
  // finished slides and photos next to the images the plan already uses, so the grid looks like a real feed.
  const { readdir } = await import("node:fs/promises");
  const used = posts.map((p) => (p.image ? path.resolve(baseDir, p.image) : null)).filter(Boolean);
  const pool = [...new Set(used)];
  for (const dir of new Set(used.map((f) => path.dirname(f)).flatMap((d) => [d, path.join(path.dirname(d), "photos"), path.join(path.dirname(d), "slides")]))) {
    try {
      for (const name of (await readdir(dir)).sort()) {
        if (/\.(png|jpe?g|webp)$/i.test(name) && !/carousel|grid|calendar/i.test(name)) pool.push(path.join(dir, name));
      }
    } catch {}
  }
  const unique = [...new Set(pool)];
  const shown = new Set();
  let previous = null;
  for (const post of [...posts].sort((a, b) => String(a.date).localeCompare(String(b.date)))) {
    const current = post.image ? path.resolve(baseDir, post.image) : null;
    if (unique.length > 1 && (!current || shown.has(current))) {
      // Prefer an image not shown yet; once all are used, anything but yesterday's.
      const fresh = unique.find((f) => !shown.has(f) && f !== previous);
      post.image = fresh ?? unique.find((f) => f !== previous) ?? unique[0];
    }
    previous = post.image ? path.resolve(baseDir, post.image) : null;
    if (previous) shown.add(previous);
    if (shown.size >= unique.length) shown.clear();
  }
  const browser = await launchBrowser();
  let html;
  try {
    const page = await browser.newPage();
    const cache = new Map();
    const weeks = [];
    for (let w = 0; w < (plan.weeks || 2); w++) {
      const days = [];
      for (let d = 0; d < 7; d++) {
        const day = new Date(monday);
        day.setDate(monday.getDate() + w * 7 + d);
        const p = posts.find((x) => x.date === iso(day));
        let img = "";
        if (p?.image) {
          const file = path.resolve(baseDir, p.image);
          if (!cache.has(file)) cache.set(file, existsSync(file) ? await thumb(page, file, 180, 320) : "");
          img = cache.get(file);
        }
        const status = p?.status || "scheduled";
        days.push(`<div class="day"><div class="dn"><b>${names[d]}</b> ${day.getDate()}</div>
${p ? `<div class="card">${img ? `<img src="${img}" alt="${esc(p.title)}">` : ""}</div><div class="t"><span class="dot ${status}"></span>${esc(status === "posted" ? "Posted" : p.time || "")}</div><div class="t" title="${esc(p.title)}" style="color:#86868b">${esc(p.title)}</div>` : `<div class="card empty"></div>`}</div>`);
      }
      weeks.push(`<div class="week"><div class="wk">${w === 0 ? "This week" : w === 1 ? "Next week" : `Week ${w + 1}`}</div><div class="days">${days.join("")}</div></div>`);
    }
    const posted = posts.filter((p) => p.status === "posted").length;
    const scheduled = posts.filter((p) => (p.status || "scheduled") === "scheduled").length;
    html = `<style>${WIDGET_CSS}</style><div class="head"><div class="title">${esc(plan.name || "Posting calendar")}</div><div class="meta">${posted} posted · ${scheduled} scheduled</div></div>${weeks.join("")}`;
  } finally {
    await browser.close();
  }
  const out = path.resolve(outPath || path.join(baseDir, "calendar.html"));
  await writeFile(out, html);
  // Also a picture of it, which can be attached anywhere (chat, Telegram, email).
  const png = out.replace(/\.html$/i, "") + ".png";
  const shooter = await launchBrowser();
  try {
    const page = await shooter.newPage({ viewport: { width: 1100, height: 600 }, deviceScaleFactor: 2 });
    await page.setContent(`<!doctype html><html><head><meta charset="utf-8"></head><body style="margin:0;padding:28px;background:#fff">${html}</body></html>`, { waitUntil: "load" });
    await page.screenshot({ path: png, fullPage: true });
  } finally {
    await shooter.close();
  }
  console.log(JSON.stringify({ ok: true, widget: out, image: png, bytes: Buffer.byteLength(html) }));
}

// Photo recipe: the model writes only the scene; realism and "no text" rules are added here.
// cards: small "Scheduled for tomorrow, 09:00 · @handle" cards, one per post, as one PNG
// (transparent around the cards) so they sit in chat like a tool result.
// cards.json: {cards:[{title, image, status: "scheduled"|"posted"|"draft", when?: "tomorrow, 09:00", account?: "@stride"}]}
async function cards(cardsPath, outPath) {
  const data = JSON.parse(await readFile(cardsPath, "utf8"));
  const baseDir = path.dirname(path.resolve(cardsPath));
  const list = Array.isArray(data) ? data : data.cards || [];
  if (!list.length) throw new Error("cards.json needs at least one card");
  const browser = await launchBrowser();
  const out = path.resolve(outPath || path.join(baseDir, "post-cards.png"));
  try {
    const page = await browser.newPage();
    const items = [];
    for (const c of list) {
      const file = c.image ? path.resolve(baseDir, c.image) : null;
      const img = file && existsSync(file) ? await thumb(page, file, 84, 104) : "";
      const status = c.status || "scheduled";
      const label =
        status === "posted"
          ? `Posted ${c.when || "just now"}`
          : status === "draft"
            ? `Draft${c.when ? ` for ${c.when}` : ""}`
            : `Scheduled for ${c.when || "later"}`;
      items.push(`<div class="pc">${img ? `<img src="${img}" alt="">` : `<div class="ph"></div>`}<div class="tx"><div class="tt">${esc(c.title || "Untitled post")}</div><div class="st"><span class="dot ${status}"></span>${esc(label)}${c.account ? ` · ${esc(c.account)}` : ""}</div></div></div>`);
    }
    const css = `body{margin:0;font-family:-apple-system,"SF Pro Text","Helvetica Neue",Arial,sans-serif;background:transparent}
.wrap{display:inline-flex;flex-wrap:wrap;gap:10px;padding:6px;max-width:1000px}
.pc{display:flex;align-items:center;gap:12px;background:#fff;border:1px solid rgba(0,0,0,.09);border-radius:14px;padding:9px 18px 9px 9px;box-shadow:0 1px 3px rgba(0,0,0,.06)}
.pc img,.ph{width:42px;height:52px;object-fit:cover;border-radius:6px;flex:none;background:#f2f2f4}
.tt{font-size:15px;font-weight:600;color:#1d1d1f;max-width:330px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.st{margin-top:3px;font-size:13.5px;color:#6e6e73;display:flex;align-items:center;gap:6px;white-space:nowrap}
.dot{width:8px;height:8px;border-radius:50%}.posted,.scheduled{background:#34c759}.draft{background:#c7c7cc}`;
    const shot = await browser.newPage({ viewport: { width: 1012, height: 200 }, deviceScaleFactor: 2 });
    await shot.setContent(`<!doctype html><html><head><meta charset="utf-8"><style>${css}</style></head><body><div class="wrap">${items.join("")}</div></body></html>`, { waitUntil: "load" });
    await shot.locator(".wrap").screenshot({ path: out, omitBackground: true });
  } finally {
    await browser.close();
  }
  console.log(JSON.stringify({ ok: true, image: out, cards: list.length }));
}

const REALISM =
  "Candid iPhone photo, vertical 9:16, shot by a friend or on a timer. Natural light, real skin texture, " +
  "slight phone-camera grain, imperfect handheld framing, lived-in background details. " +
  "No text, no captions, no logos, no watermark, no signage text. Not a stock photo, not glossy, not an illustration, not 3D.";
const FLATLAY =
  "Real overhead iPhone photo, vertical 9:16, natural window light, natural shadows, slight grain, a little mess. " +
  "No text, no logos, no watermark. Not styled stock food photography.";
const CUTOUT =
  "Single real object photographed straight on, centered, cut out on a transparent background, soft even light, " +
  "realistic product photo, no shadow, no text, no logo.";

function photoPrompt(slide, spec) {
  const kind = slide.photoKind || "candid";
  const who = slide.withCharacter !== false && spec.character && kind === "candid" ? ` The same person in every photo: ${spec.character}.` : "";
  const base = kind === "flatlay" ? FLATLAY : kind === "cutout" ? CUTOUT : REALISM;
  return `${slide.photo}.${who} ${spec.look ? spec.look + ". " : ""}${base}`;
}

function cliPath() {
  if (process.env.OPENCLAW_CLI && existsSync(process.env.OPENCLAW_CLI)) return process.env.OPENCLAW_CLI;
  const candidate = path.resolve(SCRIPT_DIR, "../../../openclaw.mjs");
  if (existsSync(candidate)) return candidate;
  throw new Error("Can't find the openclaw CLI next to this skill. Set OPENCLAW_CLI to openclaw.mjs.");
}

function generateOne(prompt, out, size, transparent = false) {
  const args = [cliPath(), "infer", "image", "generate", "--json", "--quality", "high", "--size", size, "--output", out, "--prompt", prompt];
  if (transparent) args.push("--background", "transparent", "--output-format", "png");
  else if (process.env.SLIDES_IMAGE_MODEL) args.push("--model", process.env.SLIDES_IMAGE_MODEL);
  if (process.env.OPENCLAW_AGENT_ID) args.push("--agent", process.env.OPENCLAW_AGENT_ID);
  return new Promise((resolve) => {
    const child = spawn(process.execPath, args, { stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (d) => (stdout += d));
    child.stderr.on("data", (d) => (stderr += d));
    child.on("close", (code) => {
      let file = null;
      try {
        file = JSON.parse(stdout.slice(stdout.indexOf("{"))).outputs?.[0]?.path ?? null;
      } catch {}
      resolve(code === 0 && file ? { ok: true, file } : { ok: false, error: (stderr || stdout).trim().split("\n").slice(-3).join(" ") });
    });
  });
}

async function photos(specPath, concurrency = 4) {
  const spec = JSON.parse(await readFile(specPath, "utf8"));
  const baseDir = path.dirname(path.resolve(specPath));
  const dir = path.join(baseDir, "photos");
  await mkdir(dir, { recursive: true });
  const jobs = [];
  for (const [i, slide] of (spec.slides || []).entries()) {
    if (slide.photo && !slide.image) jobs.push({ slide, n: i + 1, out: path.join(dir, `slide-${String(i + 1).padStart(2, "0")}.png`) });
    for (const [j, item] of (slide.items || []).entries()) {
      if (item.photo && !item.image) {
        jobs.push({ slide: { photo: item.photo, photoKind: "cutout" }, item, n: `${i + 1}.${j + 1}`, out: path.join(dir, `slide-${String(i + 1).padStart(2, "0")}-item-${j + 1}.png`), size: "1024x1024" });
      }
    }
  }
  const started = Date.now();
  const results = [];
  let next = 0;
  async function worker() {
    while (next < jobs.length) {
      const job = jobs[next++];
      const result = await generateOne(photoPrompt(job.slide, spec), job.out, job.size || "2160x3840", job.slide.photoKind === "cutout");
      if (result.ok) {
        if (job.item) job.item.image = path.relative(baseDir, result.file);
        else job.slide.image = path.relative(baseDir, result.file);
      }
      results.push({ slide: job.n, ...result });
      console.error(`photo ${job.n}: ${result.ok ? "done" : "failed - " + result.error}`);
    }
  }
  await Promise.all(Array.from({ length: Math.min(concurrency, jobs.length) }, worker));
  await writeFile(specPath, JSON.stringify(spec, null, 2));
  const failed = results.filter((r) => !r.ok);
  console.log(JSON.stringify({ ok: failed.length === 0, generated: results.length - failed.length, failed, seconds: Math.round((Date.now() - started) / 1000), spec: path.resolve(specPath) }, null, 2));
  if (failed.length) process.exitCode = 1;
}

// Draw a 10% grid with numbers over a photo so a model can look at it and place labels precisely.
async function grid(imagePath, outPath) {
  const src = await imageUrl(imagePath, process.cwd());
  const out = path.resolve(outPath || imagePath.replace(/\.[a-z]+$/i, "") + "-grid.png");
  const browser = await launchBrowser();
  try {
    const page = await browser.newPage({ viewport: { width: W, height: H } });
    const lines = [];
    for (let i = 1; i < 10; i++) {
      lines.push(`<div style="position:absolute;left:${i * 10}%;top:0;bottom:0;border-left:2px solid rgba(255,40,40,.8)"></div>`);
      lines.push(`<div style="position:absolute;top:${i * 10}%;left:0;right:0;border-top:2px solid rgba(255,40,40,.8)"></div>`);
      lines.push(`<div style="position:absolute;left:${i * 10}%;top:6px;transform:translateX(-50%);font:700 30px Arial;color:#ff2828;background:#fff;padding:0 4px">${i * 10}</div>`);
      lines.push(`<div style="position:absolute;top:${i * 10}%;left:6px;transform:translateY(-50%);font:700 30px Arial;color:#ff2828;background:#fff;padding:0 4px">${i * 10}</div>`);
    }
    await page.setContent(`<!doctype html><html><body style="margin:0;position:relative;width:${W}px;height:${H}px"><img src="${src}" style="position:absolute;inset:0;width:100%;height:100%;object-fit:cover">${lines.join("")}</body></html>`, { waitUntil: "load" });
    await page.screenshot({ path: out, type: "png" });
  } finally {
    await browser.close();
  }
  console.log(JSON.stringify({ ok: true, grid: out, note: "x = number along the top (left to right), y = number down the side. Use these percents for labels." }));
}

const EXAMPLES = {
  tiktok: { style: "tiktok", slides: [{ image: "photo1.png", title: "\u201cyou look so healthy lately\u201d", subtitle: "thanks, I finally eat enough" }] },
  highlight: { style: "highlight", slides: [{ image: "desk.png", title: "Active recall", highlight: ["Active", "recall"], subtitle: "Works best for:", list: ["History", "Anatomy"] }] },
  labels: { style: "labels", slides: [{ image: "breakfast.png", title: "breakfast", labels: [{ text: "+protein", x: 68, y: 40 }, { text: "+vitamin c", x: 30, y: 55 }] }] },
  editorial: { style: "editorial", slides: [{ image: "plate.png", kicker: "Day 1-5", title: "Menstrual Phase", subtitle: "warm, iron-rich, easy on you" }] },
  card: { style: "card", slides: [{ title: "Follicular Phase (Days 6-13)", subtitle: "Reach for", items: [{ image: "avocado.png", name: "Avocado", note: "Good fats while energy climbs" }] }] },
};

const [cmd, ...rest] = process.argv.slice(2);
if (cmd === "render") {
  const spec = rest.find((a) => !a.startsWith("--"));
  const outIdx = rest.indexOf("--out");
  if (!spec) throw new Error("Usage: slides.mjs render <spec.json> [--out DIR]");
  await render(spec, outIdx >= 0 ? rest[outIdx + 1] : undefined);
} else if (cmd === "photos") {
  if (!rest[0]) throw new Error("Usage: slides.mjs photos <spec.json>");
  await photos(rest[0]);
} else if (cmd === "widget") {
  if (!rest[0]) throw new Error("Usage: slides.mjs widget <spec.json> [out.html]");
  await widget(rest[0], rest[1]);
} else if (cmd === "calendar") {
  if (!rest[0]) throw new Error("Usage: slides.mjs calendar <plan.json> [out.html]");
  await calendar(rest[0], rest[1]);
} else if (cmd === "cards") {
  if (!rest[0]) throw new Error("usage: slides.mjs cards cards.json [out.png]");
  await cards(rest[0], rest[1]);
} else if (cmd === "grid") {
  if (!rest[0]) throw new Error("Usage: slides.mjs grid <image> [out.png]");
  await grid(rest[0], rest[1]);
} else if (cmd === "styles") {
  for (const [name, s] of Object.entries(STYLES)) console.log(`${name}: ${s.about}\n  fields: ${s.fields}`);
} else if (cmd === "example") {
  console.log(JSON.stringify(EXAMPLES[rest[0]] || EXAMPLES, null, 2));
} else {
  console.log("Usage: slides.mjs photos <spec.json> | render <spec.json> [--out DIR] | widget <spec.json> | calendar <plan.json> | cards <cards.json> | grid <image> | styles | example [style]");
  process.exitCode = cmd ? 1 : 0;
}

export { STYLES, colourWords, fit, slideHtml, pathToFileURL };
