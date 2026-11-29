import { chromium } from "playwright";
import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { startPreview } from "./preview.mjs";
import { selectStyle } from "./style-picker-test-helpers.mjs";

const { server, url } = await startPreview(0);
let browser;
try {
  browser = await chromium.launch({ channel: process.env.PLAYWRIGHT_CHANNEL || "msedge", headless: true });
  const page = await browser.newPage({ viewport: { width: 1100, height: 900 } });
  const errors = []; page.on("pageerror", error => errors.push(error.message));
  await page.addInitScript(() => {
    const workers = { active: 0, created: 0, terminated: 0, messages: 0 };
    const OriginalWorker = window.Worker;
    window.Worker = class extends OriginalWorker {
      stopped = false;
      constructor(...args) { super(...args); workers.created++; workers.active++; }
      postMessage(...args) { workers.messages++; return super.postMessage(...args); }
      terminate() {
        if (!this.stopped) { this.stopped = true; workers.terminated++; workers.active--; }
        return super.terminate();
      }
    };
    const listeners = new Map([ ["scroll", new Set()], ["wheel", new Set()] ]);
    const add = document.addEventListener.bind(document), remove = document.removeEventListener.bind(document);
    document.addEventListener = (name, callback, options) => { listeners.get(name)?.add(callback); return add(name, callback, options); };
    document.removeEventListener = (name, callback, options) => { listeners.get(name)?.delete(callback); return remove(name, callback, options); };
    window.outlineTest = { workers, listeners: () => Object.fromEntries([...listeners].map(([name, callbacks]) => [name, callbacks.size])) };
  });
  const ready = () => page.waitForFunction(() => {
    const p = window.annotationPreview?.plugin;
    return p?.outlineEnabled && p.index && !p.loading && !p.patching && !p.queued.length && !document.querySelector('.sya-tree[aria-busy="true"]');
  });
  const metrics = () => page.evaluate(() => ({
    reads: window.annotationPreview.fullReads,
    ...window.outlineTest.workers,
    listeners: window.outlineTest.listeners(),
  }));
  const suspended = async () => {
    assert.deepEqual(await page.evaluate(() => {
      const p = window.annotationPreview.plugin;
      return {
        enabled: p.outlineEnabled, worker: !!p.indexer, index: !!p.index,
        queued: p.queued.length, loading: p.loading, patching: p.patching, pendingRefresh: p.needsRefresh,
        cachedContent: p.contentKey, follow: p.follow,
        panelCache: [...p.panels].some(panel => panel.virtual || panel.filter || panel.cachedOutline || panel.outlineSource ||
          panel.annotations.length || panel.filtered.length || panel.headings.length || panel.readingStates.size || panel.collapsed.size || panel.filteredCollapsed.size ||
          panel.allHeadingIds.size || panel.filteredHeadingIds.size || panel.filteredAnnotationKeys.size),
      };
    }), { enabled: false, worker: false, index: false, queued: 0, loading: false, patching: false, pendingRefresh: false, cachedContent: "", follow: false, panelCache: false });
    const data = await metrics(); assert.equal(data.active, 0); assert.deepEqual(data.listeners, { scroll: 0, wheel: 0 });
    assert.equal(await page.locator(".sya-outline-paused").isVisible(), true);
    assert.equal(await page.locator(".sya-refresh").isVisible(), false);
    assert.equal(await page.locator(".sya-filters").isVisible(), false);
    assert.equal(await page.locator(".sya-card").count(), 0);
    assert.equal(await page.locator(".sya-panel .sya-apply").isVisible(), true);
  };
  const toggle = page.getByRole("switch", { name: "启用标注大纲", exact: true });
  await page.goto(url); await ready();
  assert.equal(await toggle.getAttribute("aria-checked"), "true");
  assert.equal((await metrics()).active, 1);
  assert.deepEqual((await metrics()).listeners, { scroll: 1, wheel: 1 });
  // A populated index and virtual list must both release their document-sized caches.
  await page.evaluate(() => {
    const { protyle, bus } = window.annotationPreview;
    protyle.block.rootID = "large-outline";
    protyle.wysiwyg.element.innerHTML = Array.from({ length: 1000 }, (_, i) => `<div data-node-id="large-${i}" data-type="NodeParagraph"><div contenteditable="true"><span data-type="mark">标注 ${i}</span></div></div>`).join("");
    bus.emit("switch-protyle", { protyle });
  });
  await ready();
  assert.equal(await page.locator(".sya-document__count").textContent(), "1000");
  await page.locator(".sya-locate").dblclick();
  await toggle.focus(); await toggle.press("Space"); await suspended();
  await page.waitForFunction(() => JSON.parse(localStorage.getItem("settings.json"))?.outlineEnabled === false);
  const asleep = await metrics();
  await page.evaluate(async () => {
    const { plugin, protyle, bus } = window.annotationPreview;
    protyle.block.rootID = "paused-document"; protyle.title.editElement.textContent = "停用期间切换的文档";
    protyle.wysiwyg.element.innerHTML = '<div data-node-id="a" data-type="NodeParagraph"><div contenteditable="true"><span data-type="mark">已有标注</span></div></div>' +
      '<div data-node-id="b" data-type="NodeParagraph"><div contenteditable="true">暂停时也能标注</div></div>';
    bus.emit("switch-protyle", { protyle });
    for (const cmd of ["transactions", "refresh", "syncFinish", "update", "reloadProtyle", "reloadInlineStyles"]) bus.emit("ws-main", { cmd });
    await plugin.refresh(); plugin.scheduleRefresh(); plugin.queueChanges([{ action: "update", id: "a", html: "ignored" }]);
    await plugin.commitTools(plugin.config.tools); plugin.showToolbar();
    document.dispatchEvent(new Event("scroll")); document.dispatchEvent(new WheelEvent("wheel"));
  });
  await selectStyle(page, ".sya-tools--floating .sya-palette", "blue");
  const selectText = () => page.evaluate(() => {
    const text = document.querySelector('[data-node-id="b"] [contenteditable]'); text.focus();
    const range = document.createRange(); range.selectNodeContents(text);
    getSelection().removeAllRanges(); getSelection().addRange(range);
  });
  await selectText(); const transactions = await page.evaluate(() => window.annotationPreview.transactions);
  await page.locator(".sya-tools--floating .sya-apply").click();
  assert.equal(await page.evaluate(() => window.annotationPreview.transactions), transactions + 1);
  assert.ok(await page.locator('[data-node-id="b"] [data-type~="text"]').count());
  await selectText(); await page.locator(".sya-tools--floating .sya-clear-formatting").click();
  assert.equal(await page.evaluate(() => window.annotationPreview.transactions), transactions + 2);
  assert.equal(await page.locator('[data-node-id="b"] [data-type~="text"]').count(), 0);
  await page.locator(".sya-tools--floating .sya-continuous").click();
  await selectText();
  await page.evaluate(() => document.querySelector('[data-node-id="b"] [contenteditable]').dispatchEvent(new PointerEvent("pointerup", { button: 0, bubbles: true })));
  await page.waitForFunction(value => window.annotationPreview.transactions === value, transactions + 3);
  assert.equal(await page.evaluate(() => window.annotationPreview.plugin.continuous), true);
  await page.keyboard.press("Escape");
  await page.waitForTimeout(450);
  const afterTools = await metrics();
  assert.equal(afterTools.reads, asleep.reads); assert.equal(afterTools.messages, asleep.messages); assert.equal(afterTools.created, asleep.created);
  await suspended();
  // Tool color repair remains available, but document repair requires the outline.
  await page.evaluate(() => window.annotationPreview.plugin.openColorRepair());
  assert.deepEqual(await page.locator(".sya-repair-scope option").evaluateAll(nodes => nodes.map(node => node.value)), ["tools"]);
  await page.getByRole("button", { name: "关闭颜色修复", exact: true }).click();
  await mkdir("test-results", { recursive: true });
  await page.locator("#dock").evaluate(node => node.style.width = "260px");
  assert.ok(await page.locator(".sya-header").evaluate(node => node.scrollWidth <= node.clientWidth));
  await page.screenshot({ path: "test-results/outline-disabled.png" });
  await toggle.focus(); await toggle.press("Enter"); await ready();
  assert.equal(await page.locator(".sya-document__count").textContent(), "2");
  assert.equal((await metrics()).reads, asleep.reads + 1);
  assert.equal(await page.locator(".sya-locate").getAttribute("aria-pressed"), "false");
  for (let i = 0; i < 3; i++) { await toggle.click(); await suspended(); await toggle.click(); await ready(); }
  assert.deepEqual((await metrics()).listeners, { scroll: 1, wheel: 1 });
  assert.equal((await metrics()).active, 1);

  // Ignore full-read results that finish after suspension, including rapid re-enabling.
  await page.evaluate(() => {
    const originalFetch = window.fetch;
    window.delayedOutline = {};
    window.fetch = async (input, init) => {
      if (input === "/api/block/getBlockDOM" && JSON.parse(String(init?.body)).id === window.annotationPreview.protyle.block.rootID && !window.delayedOutline.started) {
        window.delayedOutline.started = true;
        const response = await originalFetch(input, init);
        await new Promise(resolve => { window.delayedOutline.resolve = resolve; });
        return response;
      }
      return originalFetch(input, init);
    };
    void window.annotationPreview.plugin.refresh();
  });
  await page.waitForFunction(() => window.delayedOutline.resolve);
  await toggle.click(); await suspended();
  await toggle.click(); await ready();
  const beforeLate = await metrics();
  await page.evaluate(() => window.delayedOutline.resolve());
  await page.waitForTimeout(60);
  assert.equal((await metrics()).created, beforeLate.created);
  assert.equal((await metrics()).active, 1);
  assert.equal(await page.locator(".sya-document__count").textContent(), "2");

  // A real batch commit locks the switch until its write and verification finish.
  await page.evaluate(async () => {
    const p = window.annotationPreview.plugin;
    const controller = new AbortController();
    const plan = await p.prepareReplacement([p.index.annotations[0]], "blue", "replace", controller.signal, () => {});
    const instance = window.annotationPreview.protyle.getInstance();
    const getInstance = window.annotationPreview.protyle.getInstance;
    const flush = instance.flushPendingTransactions;
    instance.flushPendingTransactions = () => new Promise(resolve => { window.releaseBatchFlush = resolve; });
    window.annotationPreview.protyle.getInstance = () => instance;
    window.finishOutlineBatch = p.commitReplacement(plan, controller.signal, () => {}).finally(() => {
      instance.flushPendingTransactions = flush;
      window.annotationPreview.protyle.getInstance = getInstance;
    });
  });
  assert.equal(await toggle.isDisabled(), true);
  await page.evaluate(() => {
    const p = window.annotationPreview.plugin; p.setOutlineEnabled(false);
    window.releaseBatchFlush();
    window.annotationPreview.protyle.getInstance().flushPendingTransactions = async () => {};
  });
  assert.equal(await toggle.getAttribute("aria-checked"), "true");
  await page.evaluate(() => window.finishOutlineBatch); await ready();
  assert.equal(await toggle.isEnabled(), true);

  // Suspending also cancels a card's pending style change before it can write.
  const beforeCard = await page.evaluate(() => window.annotationPreview.transactions);
  await page.evaluate(() => {
    const p = window.annotationPreview.plugin, read = p.readReplacementBlocks;
    window.pendingCardChange = {};
    p.readReplacementBlocks = async (...args) => {
      await new Promise(resolve => { window.pendingCardChange.resolve = resolve; });
      return read.apply(p, args);
    };
    window.pendingCardChange.finished = p.actions.replaceAnnotation(p.index.annotations[0], "green", "replace")
      .finally(() => { p.readReplacementBlocks = read; });
  });
  await page.waitForFunction(() => window.pendingCardChange.resolve);
  await toggle.click(); await suspended(); await toggle.click(); await ready();
  await page.evaluate(async () => { window.pendingCardChange.resolve(); await window.pendingCardChange.finished; });
  assert.equal(await page.evaluate(() => window.annotationPreview.transactions), beforeCard);
  await toggle.click(); await suspended();
  await page.waitForFunction(() => JSON.parse(localStorage.getItem("settings.json"))?.outlineEnabled === false);
  await page.reload(); await page.waitForFunction(() => window.annotationPreview);
  await suspended(); assert.equal((await metrics()).created, 0);
  await toggle.click(); await ready();
  await page.waitForFunction(() => JSON.parse(localStorage.getItem("settings.json"))?.outlineEnabled === true);
  await page.reload(); await ready(); assert.equal((await metrics()).active, 1);

  // Invalid settings default to on; failed saves keep the current runtime state.
  await page.evaluate(() => localStorage.setItem("settings.json", JSON.stringify({ outlineEnabled: "false" })));
  await page.reload(); await ready();
  await page.evaluate(() => {
    const p = window.annotationPreview.plugin, save = p.saveData.bind(p);
    p.saveData = async (key, value) => { if (key === "settings.json") throw new Error("test save failure"); return save(key, value); };
  });
  await toggle.click(); await suspended();
  await page.waitForFunction(() => document.querySelector("#messages")?.textContent.includes("大纲开关保存失败"));
  const english = await browser.newPage(); english.on("pageerror", error => errors.push(error.message));
  await english.goto(`${url}?lang=en-US`); await english.waitForSelector(".sya-card");
  await english.getByRole("switch", { name: "Enable annotation outline", exact: true }).click();
  assert.match(await english.locator(".sya-outline-paused").textContent(), /Annotation outline is disabled/);
  assert.doesNotMatch(await english.locator(".sya-outline-paused").textContent(), /[\u4e00-\u9fff]/);
  await english.close();
  assert.deepEqual(errors, []);
  console.log("Outline toggle browser passed: Worker/cache release, no paused reads, painting/clear/continuous, restart persistence, late results, batch lock, keyboard, locale and repeated listener cleanup.");
} finally { await browser?.close(); await new Promise(resolve => server.close(resolve)); }
