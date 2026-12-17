import { createRequire } from "node:module";
const { chromium } = createRequire(import.meta.url)("playwright");
import fs from "fs";
const bridge = fs.readFileSync(new URL("../bridge.js", import.meta.url), "utf8");
const stub = `
window.__store = {};
window.__portMsgs = [];
window.chrome = {
  storage: { local: {
    get: async (k) => { const ks = Array.isArray(k) ? k : [k]; return Object.fromEntries(ks.filter(x => x in __store).map(x => [x, __store[x]])); },
    set: async (o) => Object.assign(__store, JSON.parse(JSON.stringify(o))),
    remove: async (k) => { delete __store[k]; },
  } },
  runtime: { connect: () => {
    const p = { _l: null, onMessage: { addListener: f => p._l = f }, onDisconnect: { addListener: () => {} }, postMessage: m => __portMsgs.push(m) };
    setTimeout(() => p._l && p._l({ type: "hello", paused: false, hasKeys: { soniox: true, translator: true },
      settings: { streams: { remote: { enabled: true, language: "ko", label: "Đối tác" }, mic: { enabled: true, language: "vi", label: "Tôi" } }, fontSource: 14, fontTarget: 18 } }), 10);
    window.__port = p; return p;
  } },
};`;
const browser = await chromium.launch({ headless: true, executablePath: process.env.CHROME_PATH });
const results = [];
const check = (name, ok, extra = "") => results.push(`${ok ? "OK  " : "FAIL"} ${name} ${extra}`);

async function run(viewport, touch) {
  const ctx = await browser.newContext({ viewport, hasTouch: touch });
  const page = await ctx.newPage();
  await page.setContent("<html><body style='margin:0;height:100vh;background:#333'></body></html>");
  await page.addScriptTag({ content: stub });
  await page.addScriptTag({ content: bridge });
  await page.waitForTimeout(200);
  const box = (sel) => page.evaluate((s) => {
    const r = document.querySelector("div").shadowRoot.querySelector(s).getBoundingClientRect();
    return { x: r.left, y: r.top, w: r.width, h: r.height };
  }, sel);
  const label = `${viewport.width}x${viewport.height}${touch ? " cảm ứng" : ""}`;

  const before = await box(".panel");
  const g = await box(".grip.left");
  // kéo góc ◣ sang trái-xuống thêm 200×150
  await page.mouse.move(g.x + g.w / 2, g.y + g.h / 2);
  await page.mouse.down();
  await page.mouse.move(g.x + g.w / 2 - 100, g.y + g.h / 2 + 70, { steps: 5 });
  await page.mouse.move(g.x + g.w / 2 - 200, g.y + g.h / 2 + 150, { steps: 5 });
  await page.mouse.up();
  const after = await box(".panel");
  check(`[${label}] kéo góc ◣ to ra, mép phải đứng yên`, Math.abs(after.w - before.w - 200) < 3 && Math.abs(after.h - before.h - 150) < 3
        && Math.abs((after.x + after.w) - (before.x + before.w)) < 2, `${before.w}x${before.h} → ${after.w}x${after.h}`);
  const gr = await box(".grip:not(.left)");
  check(`[${label}] góc ◢ vẫn nằm trong màn hình`, gr.x + gr.w <= viewport.width + 1 && gr.y + gr.h <= viewport.height + 1);
  // kéo ◢ ra ngoài mép phải: khung không được tràn ra ngoài
  await page.mouse.move(gr.x + 10, gr.y + 10); await page.mouse.down();
  await page.mouse.move(viewport.width - 1, gr.y + 10, { steps: 4 }); await page.mouse.up();
  const edge = await box(".panel");
  check(`[${label}] không tràn ra ngoài mép phải`, edge.x + edge.w <= viewport.width + 1, `right=${edge.x + edge.w}`);
  const stored = await page.evaluate(() => __store.overlayGeom);
  check(`[${label}] lưu kích thước`, stored && Math.abs(stored.width - edge.w) < 2, JSON.stringify(stored));

  // thu nhỏ quá mức → chặn ở cỡ tối thiểu
  let g2 = await box(".grip:not(.left)");
  await page.mouse.move(g2.x + 10, g2.y + 10); await page.mouse.down();
  await page.mouse.move(g2.x + 10 - 250, g2.y + 10 - 150, { steps: 5 }); await page.mouse.up();
  const smaller = await box(".panel");
  check(`[${label}] kéo góc thu nhỏ`, Math.abs(smaller.w - (edge.w - 250)) < 3 && Math.abs(smaller.h - (edge.h - 150)) < 3, `${edge.w}x${edge.h} → ${smaller.w}x${smaller.h}`);
  g2 = await box(".grip:not(.left)");
  await page.mouse.move(g2.x + 10, g2.y + 10); await page.mouse.down();
  await page.mouse.move(smaller.x + 5, smaller.y + 5, { steps: 5 }); await page.mouse.up();
  const tiny = await box(".panel");
  check(`[${label}] không nhỏ hơn mức tối thiểu`, Math.abs(tiny.w - 280) < 2 && Math.abs(tiny.h - 150) < 2, `${tiny.w}x${tiny.h}`);

  // kéo khung bằng thanh tiêu đề
  const st = await box(".st");
  await page.mouse.move(st.x + 5, st.y + 5); await page.mouse.down();
  await page.mouse.move(st.x - 150, st.y + 100, { steps: 5 }); await page.mouse.up();
  const moved = await box(".panel");
  check(`[${label}] kéo di chuyển giữ nguyên cỡ`, Math.abs(moved.w - tiny.w) < 2 && Math.abs(moved.x - (tiny.x - 155)) < 8, `x ${tiny.x}→${moved.x}`);

  // menu ☰ → Dải ngang dưới màn hình
  const buttons = await page.evaluate(() => [...document.querySelector("div").shadowRoot.querySelectorAll(".head button")].map(b => b.textContent));
  const menuIdx = buttons.indexOf("☰");
  await page.evaluate((i) => document.querySelector("div").shadowRoot.querySelectorAll(".head button")[i].click(), menuIdx);
  const menuOk = await page.evaluate(() => {
    const m = document.querySelector("div").shadowRoot.querySelector(".menu");
    const r = m.getBoundingClientRect();
    const btn = [...m.querySelectorAll("button")].find(b => b.textContent.includes("Dải ngang"));
    const inside = r.top >= 0 && r.bottom <= innerHeight + 1 && r.left >= 0 && r.right <= innerWidth + 1;
    btn.click();
    return inside;
  });
  check(`[${label}] menu nằm gọn trong màn hình`, menuOk);
  const strip = await box(".panel");
  check(`[${label}] cỡ "Dải ngang dưới màn hình"`, strip.w >= viewport.width - 30 && strip.y + strip.h <= viewport.height + 1, `${strip.w}x${strip.h} @y=${strip.y}`);

  // xoay màn hình / thu cửa sổ: khung phải nằm trong màn hình
  await page.setViewportSize({ width: viewport.height, height: viewport.width });
  await page.waitForTimeout(100);
  const rot = await box(".panel");
  const vw = viewport.height, vh = viewport.width;
  check(`[${label}] sau khi xoay vẫn trong màn hình`, rot.x >= 0 && rot.w <= vw && rot.y + 40 <= vh, `${rot.w}x${rot.h} @(${rot.x},${rot.y})`);

  // tải lại trang → khôi phục kích thước đã lưu
  const saved = await page.evaluate(() => __store.overlayGeom);
  const page2 = await ctx.newPage();
  await page2.setViewportSize(viewport); // cùng hướng màn hình lúc lưu
  await page2.setContent("<html><body></body></html>");
  await page2.addScriptTag({ content: stub + `__store.overlayGeom = ${JSON.stringify(saved)};` });
  await page2.addScriptTag({ content: bridge });
  await page2.waitForTimeout(200);
  const restored = await page2.evaluate(() => { const r = document.querySelector("div").shadowRoot.querySelector(".panel").getBoundingClientRect(); return { w: r.width, h: r.height }; });
  check(`[${label}] mở lại trang giữ kích thước`, Math.abs(restored.w - saved.width) < 2 && Math.abs(restored.h - saved.height) < 2, `${restored.w}x${restored.h}`);

  // Ctrl + lăn chuột → cỡ chữ
  await page2.mouse.move(saved.left + 40, saved.top + 80);
  await page2.keyboard.down("Control"); await page2.mouse.wheel(0, -100); await page2.keyboard.up("Control");
  await page2.waitForTimeout(50);
  const font = await page2.evaluate(() => __store.settings && __store.settings.fontSource);
  check(`[${label}] Ctrl+lăn chuột tăng cỡ chữ`, font === 15, `fontSource=${font}`);
  await page2.evaluate(() => {
    __port._l({type:"item",item:{id:"remote-1",order:1,speaker:"Đối tác",stream:"remote",sourceLang:"ko",
      sourceText:"안녕하세요",translatedText:"Xin",targetLang:"vi",flags:[],final:false}});
    __port._l({type:"hello", settings:{streams:{remote:{enabled:true},mic:{enabled:true}},fontSource:14,fontTarget:18},
      paused:false, hasKeys:{soniox:true,translator:true}});
  });
  await page2.locator(".retry").click({timeout:3000});
  const retry = await page2.evaluate(() => __portMsgs.find(m => m.type === "retry_translation"));
  check(`[${label}] khôi phục câu bị ngắt, bỏ chữ dở và dịch lại đúng câu`, retry?.item.id === "remote-1" && !retry.item.translatedText);
  await ctx.close();
}

await run({ width: 1366, height: 768 }, false);
await run({ width: 1280, height: 800 }, true); // gần tỉ lệ Galaxy Tab
const options = await browser.newPage();
await options.route("https://test.invalid/**", async route => {
  const file = new URL(route.request().url()).pathname.slice(1);
  if (!["options.html", "options.js", "core/providers.js", "core/soniox.js"].includes(file)) return route.abort();
  await route.fulfill({ body:fs.readFileSync(new URL("../"+file, import.meta.url)), contentType:file.endsWith(".js")?"text/javascript":"text/html" });
});
await options.addInitScript({content:stub});
await options.goto("https://test.invalid/options.html");
await options.selectOption("#model","gemini-3.8-flash",{timeout:3000});
check("Nhắc nhập key Gemini", (await options.textContent("#modelHint")).includes("⚠"));
await options.fill("#geminiKey","fake-gemini");
await options.click("#save");
await options.waitForSelector("#geminiKey[placeholder*='đã lưu']", {timeout:3000});
const stored = await options.evaluate(() => __store);
check("Lưu Gemini riêng với cài đặt và không lưu đè key khác", stored.geminiKey==="fake-gemini" &&
  stored.settings.model==="gemini-3.8-flash" && !stored.anthropicKey && !stored.settings.geminiKey);
await browser.close();
console.log(results.join("\n"));
if (results.some(s=>s.startsWith("FAIL"))) process.exitCode=1;
