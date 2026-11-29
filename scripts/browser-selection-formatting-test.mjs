import { chromium } from "playwright";
import assert from "node:assert/strict";
import { startPreview } from "./preview.mjs";
import { selectStyle } from "./style-picker-test-helpers.mjs";

const { server, url } = await startPreview(0);
const browser = await chromium.launch({ channel: process.env.PLAYWRIGHT_CHANNEL || "msedge", headless: true });
try {
  const page = await browser.newPage({ viewport: { width: 1100, height: 900 } });
  const errors = []; page.on("pageerror", error => errors.push(error.message));
  await page.goto(url); await page.waitForSelector(".sya-card");
  await page.evaluate(() => {
    const { plugin, protyle, bus } = window.annotationPreview;
    const p = (id, body) => `<div data-node-id="${id}" data-type="NodeParagraph"><div contenteditable="true">${body}</div></div>`;
    protyle.block.rootID = "selection-formatting";
    protyle.wysiwyg.element.innerHTML = p("sup", '<span data-type="sup">1234</span>') + p("sub", '<span data-type="sub">5678</span>') +
      p("clear", '<strong><sup><span data-type="a inline-memo text" data-href="https://example.test" data-inline-memo-content="note" style="color:red;text-shadow:1px 1px black;font-size:20px">ABCD</span></sup></strong>');
    bus.emit("switch-protyle", { protyle }); plugin.showToolbar();
  });
  const ready = () => page.waitForFunction(() => {
    const plugin = window.annotationPreview.plugin;
    return plugin.rootId === "selection-formatting" && !plugin.loading && !plugin.patching && !plugin.queued.length;
  });
  await ready();
  const select = (id, start = 0, end = 4) => page.evaluate(({ id, start, end }) => {
    const block = document.querySelector(`[data-node-id="${id}"] [contenteditable]`);
    block.focus();
    const walker = document.createTreeWalker(block, NodeFilter.SHOW_TEXT); let node, offset = 0;
    const range = document.createRange(); let started = false;
    while ((node = walker.nextNode())) {
      if (!started && offset + node.length > start) { range.setStart(node, start - offset); started = true; }
      if (started && offset + node.length >= end) { range.setEnd(node, end - offset); break; }
      offset += node.length;
    }
    getSelection().removeAllRanges(); getSelection().addRange(range);
  }, { id, start, end });
  const transactions = () => page.evaluate(() => window.annotationPreview.transactions);
  await selectStyle(page, ".sya-panel .sya-palette", "blue");
  for (const id of ["sup", "sub"]) {
    await select(id, 1, 3); const before = await transactions();
    await page.locator(".sya-panel .sya-apply").click(); await ready();
    assert.equal(await transactions(), before + 1);
    const structure = await page.locator(`[data-node-id="${id}"]`).evaluate(block => ({
      nested: !!block.querySelector('[data-type~="sup"] [data-type~="sup"], [data-type~="sub"] [data-type~="sub"]'),
      marked: [...block.querySelectorAll('[data-type~="text"]')].map(node => [node.textContent, node.dataset.type]),
    }));
    assert.equal(structure.nested, false); assert.deepEqual(structure.marked, [[id === "sup" ? "23" : "67", `${id} text`]]);
    await select(id, 1, 3); await page.locator(".sya-panel .sya-apply").click(); await ready();
    assert.equal(await transactions(), before + 1, "repainting does not add an undo step");
  }
  await select("clear", 1, 3); const before = await transactions();
  await page.locator(".sya-tools--floating .sya-clear-formatting").click(); await ready();
  assert.equal(await transactions(), before + 1);
  assert.equal(await page.evaluate(() => getSelection().toString()), "BC");
  const cleanLink = page.locator('[data-node-id="clear"] [data-href]').filter({ hasText: /^BC$/ });
  assert.equal(await cleanLink.getAttribute("data-type"), "a inline-memo");
  assert.equal(await cleanLink.getAttribute("data-inline-memo-content"), "note");
  assert.equal(await cleanLink.getAttribute("style"), null);
  await page.locator(".sya-panel .sya-clear-formatting").click(); assert.equal(await transactions(), before + 1);
  await page.evaluate(() => window.annotationPreview.undo()); await ready();
  assert.equal(await page.locator('[data-node-id="clear"] strong sup').textContent(), "ABCD");
  await page.evaluate(() => window.annotationPreview.redo()); await ready();
  assert.equal(await cleanLink.count(), 1);
  await page.locator(".sya-panel .sya-continuous").click();
  await page.evaluate(() => getSelection().removeAllRanges()); const noSelection = await transactions();
  await page.locator(".sya-panel .sya-clear-formatting").click();
  assert.equal(await transactions(), noSelection);
  assert.equal(await page.evaluate(() => window.annotationPreview.plugin.continuous || window.annotationPreview.plugin.singleShot), false);
  assert.match(await page.locator("#messages").textContent(), /请先选中/);
  for (const selector of [".sya-panel .sya-tools", ".sya-tools--floating"]) {
    const buttons = page.locator(`${selector} .sya-tools__controls > button`);
    assert.equal(await buttons.count(), 3);
    assert.ok((await buttons.evaluateAll(nodes => nodes.map(node => !node.textContent.trim() && !!node.title && !!node.getAttribute("aria-label")))).every(Boolean));
    assert.equal(await page.locator(`${selector} [data-tool-id="native:style1:default"]`).count(), 0);
  }
  await page.locator("#dock").evaluate(node => node.style.width = "260px");
  assert.ok(await page.locator(".sya-panel .sya-tools").evaluate(node => node.scrollWidth <= node.clientWidth));
  await page.screenshot({ path: "test-results/selection-formatting.png" });
  assert.deepEqual(errors, []);
  console.log("Selection formatting browser passed: scripts, idempotence, clear/undo/redo, semantic scopes, no selection, mode cancellation and compact icon toolbars.");
} finally { await browser.close(); await new Promise(resolve => server.close(resolve)); }
