import assert from "node:assert/strict";
import { chromium } from "playwright";
import { mkdir, writeFile } from "node:fs/promises";
import { startPreview } from "./preview.mjs";

const { server, url } = await startPreview(0);
await mkdir("test-results", { recursive: true });
const browser = await chromium.launch({ channel: process.env.PLAYWRIGHT_CHANNEL || "msedge", headless: true });
const report = [];
try {
  for (const frontend of ["mobile", "browser-mobile"]) {
    const page = await browser.newPage({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
    page.setDefaultTimeout(10000);
    const errors = []; page.on("pageerror", error => errors.push(error.message));
    await page.goto(`${url}/?frontend=${frontend}`);
    const count = async n => page.waitForFunction(n => document.querySelector(".sya-document__count")?.textContent === String(n) && !document.querySelector('.sya-tree[aria-busy="true"]'), n);
    const filtered = async n => page.waitForFunction(n => document.querySelector(".sya-tree-label")?.textContent === `找到 ${n} 处标注` && !document.querySelector('.sya-tree[aria-busy="true"]'), n);
    await count(6);
    assert.equal(await page.locator(".sya-panel.sya-readonly").count(), 1);
    const forbidden = ".sya-tools, .sya-show-toolbar, .sya-open-bulk, .sya-card-context, .sya-manage-tools, .sya-new-combination, .sya-manage-native-colors";
    assert.equal(await page.locator(forbidden).count(), 0);
    assert.equal(await page.evaluate(() => window.annotationPreview.plugin.commands.length), 0);
    assert.equal(await page.evaluate(() => localStorage.getItem("tools.json")), null, "mobile startup must not migrate/write tool config");
    const sourceBefore = await page.evaluate(() => window.annotationPreview.sourceDOM);
    const search = page.locator(".sya-search__input");
    await search.fill("问题像一根线"); await filtered(1);
    await search.fill(""); await count(6);
    const picker = page.locator(".sya-style-filter");
    await picker.locator("summary").click();
    assert.equal(await picker.locator(".sya-manage-native-colors").count(), 0);
    await picker.locator('[data-tool-id="underline"]').click(); await filtered(1);
    await picker.locator("summary").click(); await picker.locator('[data-style-choice-id="all"]').click(); await count(6);
    await page.locator(".sya-more-filters").click();
    await page.locator(".sya-add-condition").click();
    assert.equal(await page.locator(".sya-filter-dialog .sya-manage-native-colors").count(), 0);
    await page.locator(".sya-rule-field").selectOption("heading");
    await page.locator(".sya-rule-value").selectOption("20261113090009-heading");
    await page.locator(".sya-filter-apply").click(); await filtered(2);
    await page.locator(".sya-more-filters").click();
    await page.getByRole("button", { name: "清空筛选规则", exact: true }).click();
    await page.locator(".sya-filter-apply").click(); await count(6);
    await page.getByRole("button", { name: "折叠全部标题", exact: true }).click();
    assert.ok(await page.locator('.sya-heading__toggle[aria-expanded="false"]').count() > 0);
    await page.getByRole("button", { name: "展开全部标题", exact: true }).click();
    await page.locator(".sya-card").first().dispatchEvent("contextmenu");
    assert.equal(await page.locator(".sya-card-context").count(), 0);
    await page.locator(".sya-card").first().tap();
    await page.waitForFunction(() => document.body.classList.contains("preview-reading"));
    assert.deepEqual(await page.evaluate(() => window.annotationPreview.mobileJumps[0].action), ["cb-get-hl"]);
    assert.equal(await page.evaluate(() => getSelection().toString()), "");
    await page.evaluate(() => window.annotationPreview.reopenDock()); await count(6);
    assert.equal(await page.evaluate(() => window.annotationPreview.plugin.panels.size), 1);
    // A long document is indexed in full while the editor mounts only its first 12 blocks.
    await page.evaluate(() => {
      const html = Array.from({ length: 180 }, (_, i) => `<div data-node-id="mobile-${i}" data-type="NodeParagraph"><div contenteditable="true"><span data-type="mark">长文标注 ${i}</span></div></div>`).join("");
      window.annotationPreview.setVirtualDocument(html);
    });
    await count(180); await search.fill("长文标注 179"); await filtered(1);
    await page.locator(".sya-card").tap();
    await page.waitForFunction(() => !!document.querySelector('[data-node-id="mobile-179"]'));
    assert.equal(await page.evaluate(() => getSelection().toString()), "");
    await page.evaluate(() => window.annotationPreview.reopenDock()); await count(180);
    // Mobile reuses its Protyle object when switching documents.
    await page.evaluate(() => {
      const api = window.annotationPreview;
      api.protyle.block.rootID = "mobile-second-document";
      api.protyle.title.editElement.textContent = "第二篇手机文档";
      api.bus.emit("switch-protyle", { protyle: api.protyle });
    });
    await page.waitForFunction(() => document.querySelector(".sya-panel")?.dataset.rootId === "mobile-second-document"); await count(180);
    // Ignore a slow previous document even when its request cannot be aborted by the host.
    await page.evaluate(() => {
      const api = window.annotationPreview, originalFetch = window.fetch;
      window.fetch = (input, init) => {
        if (input === "/api/block/getBlockDOM" && JSON.parse(init.body).id === "mobile-slow") {
          return new Promise(resolve => { window.finishMobileSlow = () => resolve(new Response(JSON.stringify({ code: 0, data: { dom: '<div data-node-id="stale" data-type="NodeParagraph"><span data-type="mark">过期文档</span></div>' } }))); });
        }
        return originalFetch(input, init);
      };
      api.protyle.block.rootID = "mobile-slow"; api.bus.emit("switch-protyle", { protyle: api.protyle });
      api.protyle.block.rootID = "mobile-fast"; api.bus.emit("switch-protyle", { protyle: api.protyle });
      window.fetch = originalFetch;
    });
    await count(180);
    await page.evaluate(() => window.finishMobileSlow());
    await page.waitForFunction(() => window.annotationPreview.plugin.rootId === "mobile-fast" && window.annotationPreview.plugin.index.annotations.length === 180);
    assert.equal(await page.locator(".sya-card").filter({ hasText: "过期文档" }).count(), 0);
    const toggle = page.locator(".sya-outline-toggle"); await toggle.click();
    assert.equal(await page.locator(".sya-card").count(), 0);
    await toggle.click(); await count(180);
    // Exercise every public action and internal write boundary even though no UI exposes them.
    const unchanged = await page.evaluate(async () => {
      const api = window.annotationPreview, plugin = api.plugin, before = api.sourceDOM;
      plugin.annotateOnce(); plugin.clearFormatting(); plugin.setContinuous(true); plugin.showToolbar();
      plugin.openManager(); plugin.chooseTool("yellow"); plugin.paint(false); plugin.openBulk({});
      await plugin.openColorRepair(); await plugin.commitTools([]); await plugin.commitReplacement({});
      await plugin.actions.replaceAnnotation({}, "yellow", "replace"); plugin.actions.createToolFromSelection();
      await plugin.actions.deleteTool("yellow"); await plugin.preferences;
      return { same: before === api.sourceDOM, transactions: api.transactions, savedTools: localStorage.getItem("tools.json") };
    });
    assert.deepEqual(unchanged, { same: true, transactions: 0, savedTools: null });
    assert.equal(await page.locator(forbidden).count(), 0);
    for (const viewport of [{ width: 320, height: 640 }, { width: 844, height: 390 }]) {
      await page.setViewportSize(viewport);
      const bounds = await page.locator(".sya-panel").evaluate(node => ({ width: node.clientWidth, scroll: node.scrollWidth, tree: node.querySelector(".sya-tree").clientHeight, tap: node.querySelector(".sya-refresh").getBoundingClientRect().height }));
      assert.ok(bounds.scroll <= bounds.width + 1); assert.ok(bounds.tree > 60); assert.ok(bounds.tap >= 44);
      await page.locator(".sya-more-filters").click(); await page.locator(".sya-add-condition").click();
      const dialog = await page.locator(".sya-filter-dialog").evaluate(node => ({ width: node.clientWidth, scroll: node.scrollWidth, top: node.getBoundingClientRect().top, bottom: node.getBoundingClientRect().bottom }));
      assert.ok(dialog.scroll <= dialog.width + 1); assert.ok(dialog.top >= 0 && dialog.bottom <= viewport.height);
      await page.screenshot({ path: `test-results/${frontend}-${viewport.width}.png` });
      await page.getByRole("button", { name: "取消筛选", exact: true }).click();
    }
    await page.setViewportSize({ width: 390, height: 844 });
    await page.locator(".sya-more-filters").click();
    await page.evaluate(() => {
      window.originalMobileViewport = window.visualViewport;
      const viewport = new EventTarget();
      Object.assign(viewport, { height: 320, width: 390, offsetTop: 40, offsetLeft: 0 });
      Object.defineProperty(window, "visualViewport", { configurable: true, value: viewport });
      viewport.dispatchEvent(new Event("resize"));
    });
    // Reopen so the dialog subscribes to the simulated keyboard-sized viewport.
    await page.getByRole("button", { name: "取消筛选", exact: true }).click();
    await page.locator(".sya-more-filters").click();
    const keyboardBounds = await page.locator(".sya-filter-dialog").evaluate(node => ({ top: node.getBoundingClientRect().top, bottom: node.getBoundingClientRect().bottom }));
    assert.ok(keyboardBounds.top >= 40 && keyboardBounds.bottom <= 360);
    await page.getByRole("button", { name: "取消筛选", exact: true }).click();
    await page.evaluate(() => Object.defineProperty(window, "visualViewport", { configurable: true, value: window.originalMobileViewport }));
    await page.locator("#theme-toggle").click();
    await page.screenshot({ path: `test-results/${frontend}-dark.png` });
    assert.equal(await page.evaluate(() => window.annotationPreview.transactions), 0);
    assert.deepEqual(errors, []);
    await page.evaluate(() => window.annotationPreview.plugin.onunload());
    assert.equal(await page.locator(".sya-panel, .sya-filter-dialog").count(), 0);
    report.push({ frontend, zeroWrites: true, longDocumentCount: 180, errors, initialDocumentRead: sourceBefore.length });
    await page.close();
  }
  const english = await browser.newPage({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  await english.goto(`${url}/?frontend=browser-mobile&lang=en-US`);
  await english.locator(".sya-card").first().waitFor();
  await english.getByRole("button", { name: "More filters", exact: true }).click();
  assert.equal(await english.locator(".sya-filter-dialog").getAttribute("aria-label"), "More filters");
  await english.getByRole("button", { name: "Cancel filters", exact: true }).click();
  await english.locator(".sya-outline-toggle").click();
  assert.equal(await english.locator(".sya-outline-paused p").textContent(), "Turn on the switch above to view the outline.");
  await english.close();
  await writeFile("test-results/browser-mobile.json", JSON.stringify(report, null, 2));
  console.log("Mobile outline: native/browser modes, read-only boundaries, filters, navigation, layout and lifecycle passed");
} finally { await browser.close(); server.close(); }
