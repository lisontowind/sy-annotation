import { chromium } from "playwright";
import { JSDOM } from "jsdom";
import { cp, mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import assert from "node:assert/strict";
import { selectStyle } from "./style-picker-test-helpers.mjs";

const base = "http://127.0.0.1:6917";
const workspace = path.resolve("artifacts/acceptance-0.2.0/workspace");
async function api(route, body = {}) {
  const result = await (await fetch(base + route, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) })).json();
  assert.equal(result.code, 0, `${route}: ${result.msg}`); return result.data;
}
const active = (await api("/api/system/getWorkspaces")).filter(item => !item.closed);
assert.equal(active.length, 1); assert.equal(path.resolve(active[0].path), workspace, "Only the isolated acceptance workspace may be modified");
const version = await api("/api/system/version");
await cp("dist", path.join(workspace, "data/plugins/sy-annotation"), { recursive: true });
await api("/api/petal/setPetalEnabled", { packageName: "sy-annotation", enabled: true });
const notebook = (await api("/api/notebook/lsNotebooks")).notebooks.find(item => item.name === "Annotation v0.2 QA");
assert.ok(notebook);
const doc = await api("/api/filetree/createDocWithMd", { notebook: notebook.id, path: `/selection-formatting-${Date.now()}`, markdown: "# 引用目标\n\nnative sup\n\nplugin sup\n\nnative sub\n\nplugin sub\n\nclear one\n\nclear two\n\nswitch script" });
const parse = html => JSDOM.fragment(html);
const source = async () => (await api("/api/block/getBlockDOM", { id: doc })).dom;
const original = parse(await source());
const target = original.querySelector('[data-type="NodeHeading"]').dataset.nodeId;
const ids = [...original.querySelectorAll('[data-type="NodeParagraph"]')].map(node => node.dataset.nodeId);
const fixtures = [
  '<span data-type="sup">1234</span>', '<span data-type="sup">1234</span>',
  '<span data-type="sub">5678</span>', '<span data-type="sub">5678</span>',
  '<span data-type="strong sup a inline-memo text" data-href="https://example.test/clear" data-inline-memo-content="保留备注" style="color:red;background-color:yellow;font-size:22px;text-decoration:underline wavy blue;text-shadow:1px 1px black;-webkit-text-fill-color:transparent;-webkit-text-stroke:0.2px black">ABCD</span>',
  `<span data-type="block-ref sub em u s mark code text" data-id="${target}" data-subtype="s" style="color:blue;background-color:yellow;font-family:serif;text-decoration-style:wavy">EFGH</span>`,
  '<span data-type="sup">WXYZ</span>',
];
for (const [index, id] of ids.entries()) await api("/api/block/updateBlock", { id, dataType: "dom", data: `<div data-node-id="${id}" data-type="NodeParagraph"><div contenteditable="true">${fixtures[index]}</div></div>` });
const clean = text => text.replace(/[\u200b\u2060\ufeff]/g, "");
const semantics = html => [...parse(html).querySelectorAll('[data-type~="a"], [data-type~="block-ref"], [data-type~="inline-memo"]')].map(node => ({
  block: node.closest("[data-node-id]").dataset.nodeId, text: clean(node.textContent), href: node.dataset.href || "", id: node.dataset.id || "", subtype: node.dataset.subtype || "", memo: node.dataset.inlineMemoContent || "",
}));
// Splitting a semantic run must preserve its concatenated text and attributes.
const semanticScopes = html => {
  const result = new Map();
  for (const { text, ...identity } of semantics(html)) { const key = JSON.stringify(identity); result.set(key, (result.get(key) || "") + text); }
  return [...result];
};
const expectedSemantics = semanticScopes(await source());
const browser = await chromium.launch({ channel: process.env.PLAYWRIGHT_CHANNEL || "msedge", headless: true });
let page, originalConfig;
const phases = [], errors = [];
let writes = 0;
async function ready() {
  await page.waitForFunction(doc => {
    const plugin = window.siyuan?.ws?.app?.plugins?.find(item => item.name === "sy-annotation");
    return plugin?.rootId === doc && !plugin.loading && !plugin.patching && !plugin.queued.length;
  }, doc);
}
async function open() {
  page = await browser.newPage({ viewport: { width: 1440, height: 1080 } });
  page.on("pageerror", error => { if (error.stack?.includes("sy-annotation")) errors.push(error.message); });
  page.on("request", request => { if (request.url().endsWith("/api/transactions") && request.postDataJSON()?.transactions?.some(tx => tx.doOperations?.some(op => op.action !== "setDocTitle"))) writes++; });
  await page.goto(`${base}/?id=${doc}`); await ready();
  const dock = await page.evaluate(() => Object.keys(window.siyuan.ws.app.plugins.find(item => item.name === "sy-annotation").docks)[0]);
  if (!await page.locator(".sya-panel").isVisible()) await page.locator(`.dock__item[data-type="${dock}"]`).click();
}
const flush = () => page.evaluate(() => window.siyuan.ws.app.plugins.find(item => item.name === "sy-annotation").active.getInstance().flushPendingTransactions());
const select = (id, start, end, endId = id) => page.evaluate(({ id, start, end, endId }) => {
  const plugin = window.siyuan.ws.app.plugins.find(item => item.name === "sy-annotation");
  const range = document.createRange();
  const boundary = (blockId, offset) => {
    const block = plugin.active.wysiwyg.element.querySelector(`[data-node-id="${blockId}"] [contenteditable="true"]`);
    block.focus();
    const walker = document.createTreeWalker(block, NodeFilter.SHOW_TEXT); let node, count = 0;
    while ((node = walker.nextNode())) for (let i = 0; i < node.length; i++) {
      if (/[\u200b\u2060\ufeff]/.test(node.data[i])) continue;
      if (count === offset) return { node, offset: i };
      count++;
      if (count === offset) return { node, offset: i + 1 };
    }
    throw new Error(`Missing selection boundary ${blockId}:${offset}`);
  };
  const first = boundary(id, start), last = boundary(endId, end);
  range.setStart(first.node, first.offset); range.setEnd(last.node, last.offset);
  getSelection().removeAllRanges(); getSelection().addRange(range); plugin.active.toolbar.range = range;
}, { id, start, end, endId });
const metrics = id => page.locator(`[data-node-id="${id}"] [data-type~="text"]`).evaluateAll(nodes => nodes.filter(node => /background-color/.test(node.getAttribute("style") || "")).map(node => ({
  text: node.textContent.replace(/[\u200b\u2060\ufeff]/g, ""), size: getComputedStyle(node).fontSize, align: getComputedStyle(node).verticalAlign,
  background: getComputedStyle(node).backgroundColor, nested: !!node.parentElement.closest('[data-type~="sup"], [data-type~="sub"]'),
})));
try {
  await open();
  originalConfig = await page.evaluate(() => structuredClone(window.siyuan.ws.app.plugins.find(item => item.name === "sy-annotation").config));
  await selectStyle(page, ".sya-panel .sya-palette", "native:backgroundColor:3");
  for (const [native, plugin] of [[ids[0], ids[1]], [ids[2], ids[3]]]) {
    await select(native, 1, 3);
    await page.evaluate(() => { const protyle = window.siyuan.ws.app.plugins.find(item => item.name === "sy-annotation").active; protyle.toolbar.setInlineMark(protyle, "text", "range", { type: "backgroundColor", color: "var(--b3-font-background3)" }); });
    await flush(); await ready();
    const nativeMetrics = await metrics(native);
    await select(plugin, 1, 3); await page.locator(".sya-panel .sya-apply").click(); await flush(); await ready();
    assert.deepEqual(await metrics(plugin), nativeMetrics, "Plugin script size, position and highlight match native formatting");
    const before = writes;
    await select(plugin, 1, 3); await page.locator(".sya-panel .sya-apply").click(); await flush(); assert.equal(writes, before);
  }
  phases.push("superscript/subscript metrics match native partial annotation; repaint is a no-op");
  await page.evaluate(async () => { const plugin = window.siyuan.ws.app.plugins.find(item => item.name === "sy-annotation"); await plugin.commitTools([...plugin.config.tools, { id: "qa-sub", label: "QA subscript", color: "", marks: ["sub"], styles: {} }]); });
  await selectStyle(page, ".sya-panel .sya-palette", "qa-sub");
  await select(ids[6], 1, 3); await page.locator(".sya-panel .sya-apply").click(); await flush(); await ready();
  assert.equal(await page.locator(`[data-node-id="${ids[6]}"] [data-type~="sub"]`).allTextContents().then(texts => texts.map(clean).join("")), "XY");
  assert.equal(await page.locator(`[data-node-id="${ids[6]}"] [data-type~="sup"] [data-type~="sub"]`).count(), 0);
  phases.push("opposite script replaces the selected range without conflicting ancestors");
  const beforeClear = await source();
  await select(ids[4], 1, 2, ids[5]); const before = writes;
  await page.locator(".sya-panel .sya-clear-formatting").click(); await flush(); await ready();
  assert.equal(writes, before + 1, "Cross-block clear is one transaction");
  assert.equal(clean(await page.evaluate(() => getSelection().toString())).replace(/\n/g, ""), "BCDEF");
  const cleared = await source(); assert.deepEqual(semanticScopes(cleared), expectedSemantics);
  const parts = parse(cleared);
  const link = [...parts.querySelectorAll('[data-href]')].find(node => clean(node.textContent) === "BCD");
  const ref = [...parts.querySelectorAll('[data-type~="block-ref"]')].find(node => clean(node.textContent) === "EF");
  assert.ok(link && ref); assert.equal(link.getAttribute("style"), null); assert.equal(ref.getAttribute("style"), null);
  assert.deepEqual(link.dataset.type.split(" ").sort(), ["a", "inline-memo"]); assert.equal(ref.dataset.type, "block-ref");
  await page.locator(".sya-panel .sya-clear-formatting").click(); await flush(); assert.equal(writes, before + 1);
  await page.evaluate(() => { const p = window.siyuan.ws.app.plugins.find(item => item.name === "sy-annotation").active; p.undo.undo(p); });
  await page.waitForFunction(id => [...document.querySelectorAll(`[data-node-id="${id}"] [data-type~="strong"]`)].some(node => node.textContent.replace(/[\u200b\u2060\ufeff]/g, "") === "ABCD"), ids[4]);
  await flush(); await ready(); assert.equal(clean(await source()), clean(beforeClear), "One undo restores both blocks; native invisible edit markers may be normalized");
  await page.evaluate(() => { const p = window.siyuan.ws.app.plugins.find(item => item.name === "sy-annotation").active; p.undo.redo(p); });
  await page.waitForFunction(id => [...document.querySelectorAll(`[data-node-id="${id}"] [data-href]`)].some(node => node.textContent.replace(/[\u200b\u2060\ufeff]/g, "") === "BCD" && node.dataset.type === "a inline-memo"), ids[4]);
  await flush(); await ready(); assert.equal(clean(await source()), clean(cleared));
  phases.push("all formatting cleared over two blocks, semantic scopes and selection retained, one undo/redo");
  await page.screenshot({ path: "test-results/native-selection-formatting.png" });
  const expectedAnnotations = await page.evaluate(() => window.siyuan.ws.app.plugins.find(item => item.name === "sy-annotation").index.annotations.map(a => [a.blockId, a.text]));
  await page.close(); await open();
  assert.equal(clean(await source()), clean(cleared)); assert.deepEqual(semanticScopes(await source()), expectedSemantics);
  assert.deepEqual(await page.evaluate(() => window.siyuan.ws.app.plugins.find(item => item.name === "sy-annotation").index.annotations.map(a => [a.blockId, a.text])), expectedAnnotations);
  const info = await api("/api/block/getBlockInfo", { id: doc });
  const disk = path.resolve(workspace, "data", notebook.id, info.path.replace(/^[/\\]+/, ""));
  assert.ok(disk.startsWith(path.join(workspace, "data", notebook.id) + path.sep));
  const saved = JSON.parse(await readFile(disk, "utf8"));
  const nodes = []; const visit = node => { if ([ids[4], ids[5]].includes(node.ID)) nodes.push(node); for (const child of node.Children || []) visit(child); }; visit(saved);
  assert.equal(nodes.length, 2); assert.ok(JSON.stringify(nodes).includes("保留备注"));
  const runs = []; const collect = node => { if (node.Type === "NodeTextMark") runs.push(node); for (const child of node.Children || []) collect(child); }; nodes.forEach(collect);
  const diskLink = runs.find(node => clean(node.TextMarkTextContent || "") === "BCD");
  const diskRef = runs.find(node => clean(node.TextMarkTextContent || "") === "EF");
  assert.deepEqual(diskLink.TextMarkType.split(" ").sort(), ["a", "inline-memo"]);
  assert.equal(diskLink.TextMarkAHref, "https://example.test/clear"); assert.equal(diskLink.TextMarkInlineMemoContent, "保留备注");
  assert.equal(diskRef.TextMarkType, "block-ref"); assert.equal(diskRef.TextMarkBlockRefID, target);
  assert.ok(!diskLink.Properties?.style && !diskRef.Properties?.style, "Cleared styles must also be absent on disk");
  phases.push("fresh editor/Worker reopen, sidebar index and persisted .sy file");
  assert.deepEqual(errors, []); await mkdir("test-results", { recursive: true });
  await writeFile("test-results/native-selection-formatting.json", JSON.stringify({ version, doc, phases, errors }, null, 2));
  console.log(JSON.stringify({ version, doc, phases, errors }, null, 2));
} finally {
  if (page && !page.isClosed() && originalConfig) await page.evaluate(async config => { const plugin = window.siyuan?.ws?.app?.plugins?.find(item => item.name === "sy-annotation"); if (plugin) { plugin.config = config; await plugin.persist(); } }, originalConfig).catch(() => {});
  await browser.close();
}
