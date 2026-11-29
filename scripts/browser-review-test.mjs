import assert from "node:assert/strict";
import { chromium } from "playwright";
import { startPreview } from "./preview.mjs";

const { server, url } = await startPreview(0);
const browser = await chromium.launch({ channel: process.env.PLAYWRIGHT_CHANNEL || "msedge", headless: true });
const waitForResults = (page, count) => page.waitForFunction((count) => {
  const tree = document.querySelector(".sya-tree");
  return tree && !tree.hasAttribute("aria-busy") &&
    document.querySelector(".sya-tree-label > span")?.textContent === count;
}, count);

try {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, permissions: ["clipboard-read", "clipboard-write"] });
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  const original = { version: 1, selectedId: "my-tool", tools: [{ id: "my-tool", label: "个人工具", color: "#ffe48c", marks: ["mark"], styles: {} }] };
  await page.addInitScript((config) => {
    const read = Storage.prototype.getItem;
    localStorage.setItem("tools.json", JSON.stringify(config));
    window.readSavedTools = () => JSON.parse(read.call(localStorage, "tools.json"));
    window.failToolRead = true;
    Storage.prototype.getItem = function (key) {
      if (key === "tools.json" && window.failToolRead) throw new Error("Temporary read failure");
      return read.call(this, key);
    };
  }, original);
  await page.goto(url);
  await waitForResults(page, "6 处标注");
  const retry = page.getByRole("button", { name: "重新读取标注工具配置" });
  await retry.waitFor();
  await page.evaluate(async () => {
    const { plugin } = window.annotationPreview;
    plugin.chooseTool("underline");
    await plugin.preferences;
  });
  await retry.click();
  assert.deepEqual(await page.evaluate(() => window.readSavedTools()), original);
  await page.evaluate(() => { window.failToolRead = false; });
  await retry.click();
  await retry.waitFor({ state: "hidden" });
  assert.equal(await page.evaluate(() => window.annotationPreview.plugin.config.selectedId), original.selectedId);

  const toggle = page.locator(".sya-heading__toggle").first();
  await toggle.focus();
  await page.keyboard.press("Enter");
  assert.equal(await toggle.getAttribute("aria-expanded"), "false");
  assert.equal(await toggle.evaluate((button) => button === document.activeElement), true);
  await page.keyboard.press("Enter");
  assert.equal(await toggle.getAttribute("aria-expanded"), "true");

  await page.evaluate(() => {
    const { indexer } = window.annotationPreview.plugin;
    const query = indexer.query.bind(indexer);
    window.searchTerms = [];
    indexer.query = (request) => {
      window.searchTerms.push(request.query.search);
      return query(request);
    };
    const input = document.querySelector(".sya-search__input");
    input.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true }));
    for (const term of ["w", "wen", "问题像一根线"]) {
      input.value = term;
      input.dispatchEvent(new InputEvent("input", { bubbles: true, isComposing: true }));
    }
  });
  await page.waitForTimeout(200);
  assert.deepEqual(await page.evaluate(() => window.searchTerms), []);
  const copy = page.getByRole("button", { name: "复制当前结果为 Markdown" });
  assert.equal(await copy.isDisabled(), true);
  await page.evaluate(() => {
    const input = document.querySelector(".sya-search__input");
    input.dispatchEvent(new CompositionEvent("compositionend", { bubbles: true }));
    input.dispatchEvent(new InputEvent("input", { bubbles: true }));
  });
  await waitForResults(page, "找到 1 处标注");
  assert.deepEqual(await page.evaluate(() => window.searchTerms), ["问题像一根线"]);
  await page.locator(".sya-search__input").fill("");

  const originalDocument = await page.evaluate(() => {
    const { protyle, setVirtualDocument } = window.annotationPreview;
    setVirtualDocument(Array.from({ length: 3 }, (_, section) => {
      const cards = Array.from({ length: 36 }, (_, row) => {
        const text = row === 35 ? "略过这条" : `摘录 ${section}.${row} [例]`;
        return `<div data-node-id="passage-${section}-${row}" data-type="NodeParagraph"><div contenteditable="true"><span data-type="mark">${text}</span></div></div>`;
      });
      return `<div data-node-id="heading-${section}" data-type="NodeHeading" data-subtype="h1"><div contenteditable="true">第 ${section} 章</div></div>` + cards.join("");
    }).join(""));
    return protyle.block.rootID;
  });
  await waitForResults(page, "108 处标注");
  await page.locator(".sya-search__input").fill("摘录");
  await waitForResults(page, "找到 105 处标注");
  await page.locator('[data-key="h:heading-0"] .sya-heading__toggle').click();
  assert.equal(await page.locator('[data-node-id="passage-0-34"]').count(), 0);
  await copy.click();
  const markdown = await page.evaluate(() => navigator.clipboard.readText());
  assert.equal((markdown.match(/siyuan:\/\/blocks\//g) ?? []).length, 105);
  assert.ok(markdown.includes("摘录 0\\.34 \\[例\\] · [原文](<siyuan://blocks/passage-0-34>)"));
  assert.ok(markdown.includes("siyuan://blocks/passage-2-34"));
  assert.ok(!markdown.includes("略过这条"));
  assert.ok(markdown.indexOf("# 第 0 章") < markdown.indexOf("# 第 2 章"));
  assert.equal(await page.evaluate(() => window.annotationPreview.transactions), 0);

  const key = await page.evaluate(() => {
    const { plugin } = window.annotationPreview;
    const [panel] = plugin.panels;
    const anchor = plugin.index.annotations.find(({ blockId }) => blockId === "passage-1-24").key;
    panel.virtual.scrollToKey(anchor);
    panel.virtual.viewport.scrollTop += 10;
    return anchor;
  });
  const waitForAnchor = () => page.waitForFunction((key) => {
    const [panel] = window.annotationPreview.plugin.panels;
    const list = panel.virtual;
    const anchor = list.getScrollAnchor();
    return list.viewportWidth === list.viewport.clientWidth &&
      anchor.key === key && Math.abs(anchor.offset - 10) < 2 && panel.filteredCollapsed.has("heading-0");
  }, key);
  await waitForAnchor();
  const switchDocument = (id) => page.evaluate((id) => {
    const { protyle, bus } = window.annotationPreview;
    protyle.block.rootID = id;
    bus.emit("switch-protyle", { protyle });
  }, id);
  await switchDocument("other-document");
  await waitForResults(page, "108 处标注");
  assert.equal(await page.locator(".sya-search__input").inputValue(), "");
  await switchDocument(originalDocument);
  await waitForResults(page, "找到 105 处标注");
  await waitForAnchor();
  assert.equal(await page.locator(".sya-search__input").inputValue(), "摘录");
  for (let reopen = 0; reopen < 3; reopen++) {
    await page.evaluate(() => window.annotationPreview.reopenDock());
    await waitForResults(page, "找到 105 处标注");
    await waitForAnchor();
  }
  assert.deepEqual(errors, []);
  await page.close();

  const mobile = await browser.newPage({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, permissions: ["clipboard-read", "clipboard-write"] });
  await mobile.goto(`${url}/?frontend=browser-mobile`);
  await waitForResults(mobile, "6 处标注");
  await mobile.evaluate(() => {
    window.readClipboard = navigator.clipboard.readText.bind(navigator.clipboard);
    Object.defineProperty(navigator, "clipboard", { value: undefined });
  });
  await mobile.getByRole("button", { name: "复制当前结果为 Markdown" }).tap();
  const mobileMarkdown = await mobile.evaluate(() => window.readClipboard());
  assert.equal((mobileMarkdown.match(/siyuan:\/\/blocks\//g) ?? []).length, 6);
  assert.equal(await mobile.evaluate(() => localStorage.getItem("tools.json")), null);
  await mobile.close();

  console.log("Browser review passed: configuration recovery, IME, keyboard focus, Markdown copy and reading state.");
} finally {
  await browser.close();
  await new Promise((resolve) => server.close(resolve));
}
