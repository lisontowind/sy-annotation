import assert from "node:assert/strict";
import { chromium, devices } from "playwright";
import { cp, mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";

// This script only uses the repository's isolated acceptance workspace.
const base = "http://127.0.0.1:6917";
const workspace = path.resolve("artifacts/acceptance-0.2.0/workspace");
const api = async (route, body = {}) => {
  // A newly created notebook may need a moment before its document metadata is queryable.
  for (let attempt = 0; ; attempt++) {
    const response = await fetch(base + route, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    const result = await response.json();
    if (route === "/api/filetree/createDocWithMd" && result.msg === "document metadata is not ready" && attempt < 10) {
      await new Promise(resolve => setTimeout(resolve, 100)); continue;
    }
    assert.equal(result.code, 0, `${route}: ${result.msg}`); return result.data;
  }
};
const active = (await api("/api/system/getWorkspaces")).filter(item => !item.closed);
assert.equal(active.length, 1); assert.equal(path.resolve(active[0].path), workspace);
const version = await api("/api/system/version");
await cp("dist", path.join(workspace, "data/plugins/sy-annotation"), { recursive: true });
await api("/api/setting/setBazaar", { trust: true });
await api("/api/petal/setPetalEnabled", { packageName: "sy-annotation", enabled: true });
let notebook = (await api("/api/notebook/lsNotebooks")).notebooks.find(item => item.name === "Annotation Mobile QA");
if (!notebook) {
  await api("/api/notebook/createNotebook", { name: "Annotation Mobile QA" });
  notebook = (await api("/api/notebook/lsNotebooks")).notebooks.find(item => item.name === "Annotation Mobile QA");
}
const notebookId = notebook.notebook?.id ?? notebook.id;
const suffix = Date.now();
const doc = await api("/api/filetree/createDocWithMd", { notebook: notebookId, path: `/mobile-outline-${suffix}`,
  markdown: "# 手机阅读验收\n\n" + Array.from({ length: 240 }, (_, i) => `${i % 40 === 0 ? `## 章节 ${i / 40}\n\n` : ""}段落 ${i}：<span data-type=\"mark\">手机标注 ${i}</span>\n\n`).join("") });
const otherDoc = await api("/api/filetree/createDocWithMd", { notebook: notebookId, path: `/mobile-other-${suffix}`, markdown: "# 另一篇文档\n\n<span data-type=\"u\">另一篇的标注</span>" });
const source = (await api("/api/block/getBlockDOM", { id: doc })).dom;
const toolPath = path.join(workspace, "data/storage/petal/sy-annotation/tools.json");
const beforeTools = await readFile(toolPath, "utf8").catch(() => null);
const browser = await chromium.launch({ channel: process.env.PLAYWRIGHT_CHANNEL || "msedge", headless: true });
await mkdir("test-results", { recursive: true });
const page = await browser.newPage({ ...devices["iPhone 13"], permissions: ["clipboard-read", "clipboard-write"] });
page.setDefaultTimeout(15000);
const errors = [], writes = [];
page.on("pageerror", error => errors.push(error.message));
page.on("request", request => {
  if (/\/api\/(transactions|block\/(updateBlock|insertBlock|deleteBlock|appendBlock|prependBlock)|storage\/setInlineStyles)$/.test(new URL(request.url()).pathname)) writes.push(request.url());
});
try {
  await page.goto(`${base}/?id=${doc}`);
  await page.waitForFunction(doc => window.siyuan?.ws?.app?.plugins?.find(p => p.name === "sy-annotation")?.rootId === doc, doc);
  await page.waitForFunction(() => !!document.querySelector('[data-type*="sy-annotation"]'));
  const changelog = page.locator('[data-key="dialog-changelog"] .b3-dialog__scrim');
  if (await changelog.isVisible()) await changelog.tap({ position: { x: 4, y: 4 } });
  const openDock = async () => {
    await page.locator("#toolbarSidebarRight").tap();
    await page.locator('[data-mobile-plugin-dock-tab="sy-annotationannotation-outline"]').tap();
    await page.locator(".sya-panel").waitFor({ state: "visible" });
  };
  const waitCount = n => page.waitForFunction(n => document.querySelector(".sya-document__count")?.textContent === String(n) && !document.querySelector('.sya-tree[aria-busy="true"]'), n);
  await openDock(); await waitCount(240);
  assert.equal(await page.locator(".sya-document__title").textContent(), `mobile-outline-${suffix}`);
  assert.equal(await page.locator(".sya-tools, .sya-show-toolbar, .sya-open-bulk, .sya-manage-native-colors").count(), 0);
  assert.equal(await page.evaluate(() => window.siyuan.ws.app.plugins.find(p => p.name === "sy-annotation").commands.length), 0);
  const search = page.locator(".sya-search__input");
  await search.fill("手机标注 239");
  await page.waitForFunction(() => document.querySelector(".sya-tree-label")?.textContent === "找到 1 处标注");
  await page.getByRole("button", { name: "复制当前结果为 Markdown" }).tap();
  const excerpt = await page.evaluate(() => navigator.clipboard.readText());
  assert.match(excerpt, /手机标注 239/);
  assert.equal((excerpt.match(/siyuan:\/\/blocks\//g) ?? []).length, 1);
  const target = await page.evaluate(() => {
    const plugin = window.siyuan.ws.app.plugins.find(p => p.name === "sy-annotation");
    const a = plugin.index.annotations.at(-1);
    return { id: a.blockId, loaded: !!plugin.active.wysiwyg.element.querySelector(`[data-node-id="${a.blockId}"]`) };
  });
  assert.equal(target.loaded, false, "the navigation fixture must include an unmounted block");
  assert.ok(excerpt.includes(`siyuan://blocks/${target.id}`));
  await page.screenshot({ path: "test-results/native-mobile-outline.png" });
  await page.locator(".sya-card").tap();
  await page.waitForFunction(id => !!window.siyuan.mobile.editor.protyle.wysiwyg.element.querySelector(`[data-node-id="${id}"]`), target.id);
  await page.waitForFunction(() => !window.siyuan.ws.app.plugins.find(p => p.name === "sy-annotation").pendingJump);
  assert.equal(await page.evaluate(() => getSelection().toString()), "");
  await page.waitForFunction(() => document.getElementById("sidebarRight").getBoundingClientRect().left >= innerWidth - 1);
  await page.screenshot({ path: "test-results/native-mobile-navigation.png" });
  await openDock(); await search.fill(""); await waitCount(240);
  await page.locator(".sya-more-filters").tap(); await page.locator(".sya-add-condition").tap();
  await page.locator(".sya-rule-field").selectOption("heading");
  const headingId = await page.evaluate(() => window.siyuan.ws.app.plugins.find(p => p.name === "sy-annotation").index.headings[2].id);
  await page.locator(".sya-rule-value").selectOption(headingId);
  await page.locator(".sya-filter-apply").tap();
  await page.waitForFunction(() => document.querySelector(".sya-tree-label")?.textContent === "找到 40 处标注");
  await page.locator(".sya-more-filters").tap();
  await page.getByRole("button", { name: "清空筛选规则", exact: true }).tap();
  await page.locator(".sya-filter-apply").tap(); await waitCount(240);
  const picker = page.locator(".sya-style-filter"); await picker.locator("summary").tap();
  assert.equal(await page.locator(".sya-manage-native-colors").count(), 0);
  await picker.locator('[data-style-choice-id="all"]').tap();
  const toggle = page.locator(".sya-outline-toggle"); await toggle.tap();
  assert.equal(await page.locator(".sya-card").count(), 0); await toggle.tap(); await waitCount(240);
  await page.setViewportSize({ width: 844, height: 390 });
  await page.locator(".sya-more-filters").tap(); await page.locator(".sya-add-condition").tap();
  const bounds = await page.locator(".sya-filter-dialog").evaluate(node => ({ width: node.clientWidth, scroll: node.scrollWidth, top: node.getBoundingClientRect().top, bottom: node.getBoundingClientRect().bottom }));
  assert.ok(bounds.scroll <= bounds.width + 1); assert.ok(bounds.top >= 0 && bounds.bottom <= 390);
  await page.screenshot({ path: "test-results/native-mobile-landscape.png" });
  await page.getByRole("button", { name: "取消筛选", exact: true }).tap();
  // Use the same native navigation boundary for a real document switch.
  await page.evaluate(id => window.siyuan.ws.app.plugins.find(p => p.name === "sy-annotation").actions.navigate(id), otherDoc);
  await page.waitForFunction(id => window.siyuan.ws.app.plugins.find(p => p.name === "sy-annotation").rootId === id, otherDoc);
  await openDock(); await waitCount(1);
  assert.ok((await page.locator(".sya-card").first().textContent()).includes("另一篇的标注"));
  assert.equal((await api("/api/block/getBlockDOM", { id: doc })).dom, source, "viewing must leave document content intact");
  assert.equal(await readFile(toolPath, "utf8").catch(() => null), beforeTools, "viewing must leave saved tools intact");
  assert.deepEqual(writes, []); assert.deepEqual(errors, []);
  const report = { host: `SiYuan ${version}`, frontend: "browser-mobile", doc, otherDoc, annotations: 240, unloadedTarget: target.id, markdownCopied: true, writes, errors, documentUnchanged: true, toolsUnchanged: true };
  await writeFile("test-results/native-mobile.json", JSON.stringify(report, null, 2));
  console.log(`Native mobile outline on SiYuan ${version}: 240 marks, Markdown copy, unloaded-block jump, filters, rotation, document switch and zero writes passed`);
} catch (error) {
  await page.screenshot({ path: "test-results/native-mobile-error.png" });
  console.error(await page.evaluate(() => ({ text: document.body.innerText.slice(0,1000), root: window.siyuan?.ws?.app?.plugins?.find(p => p.name === "sy-annotation")?.rootId } )).catch(() => errors), errors);
  throw error;
} finally { await browser.close(); }
