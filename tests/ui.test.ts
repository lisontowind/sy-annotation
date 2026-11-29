import { test } from "node:test";
import assert from "node:assert/strict";
import { AnnotationPanel, AnnotationToolbar, icon, type UIActions } from "../src/ui";
import { parseAnnotations, STYLES } from "../src/model";
import { installDOM, heading as h, paragraph as p } from "./dom";
import { buildNativeTools, emptyNativeStyles } from "../src/native-styles";

test("both toolbars use icon-only actions, accessible state hints and an independent clear action", () => {
  installDOM(); let cleared = 0;
  const actions: UIActions = { chooseStyle() {}, apply() {}, clearFormatting() { cleared++; }, toggleContinuous() {}, refresh() {}, navigate() {}, closeToolbar() {}, manageTool() {}, deleteTool() {}, locate() {}, toggleFollow() {} };
  for (const floating of [false, true]) {
    const toolbar = new AnnotationToolbar(actions, floating); document.body.append(toolbar.element);
    toolbar.update("yellow", false, 0);
    const buttons = [...toolbar.element.querySelectorAll<HTMLButtonElement>(".sya-tools__controls > button")];
    assert.equal(buttons.length, 3);
    assert.ok(buttons.every(button => !button.textContent?.trim() && button.querySelector("svg") && button.title && button.getAttribute("aria-label")));
    const toggle = buttons[1]; assert.equal(toggle.title, "连续标注");
    toolbar.update("yellow", true, 1); assert.equal(toggle.title, "结束标注"); assert.equal(toggle.getAttribute("aria-pressed"), "true");
    const activeIcon = toggle.innerHTML;
    toolbar.update("unavailable", false, 0, []);
    assert.notEqual(toggle.innerHTML, activeIcon); assert.equal(buttons[0].disabled, true);
    assert.equal(buttons[2].disabled, false); buttons[2].click();
    toolbar.destroy();
  }
  assert.equal(cleared, 2);
});

test("sidebar renders safe note text, nested headings, filtering, collapse and navigation", () => {
  installDOM();
  const jumps: string[] = [];
  const actions: UIActions = {
    chooseStyle() {},
    apply() {}, clearFormatting() {},
    toggleContinuous() {},
    refresh() {},
    navigate(id) {
      jumps.push(id);
    },
    closeToolbar() {},
    manageTool() {},
    deleteTool() {},
    locate() {},
    toggleFollow() {},
  };
  const panel = new AnnotationPanel(actions);
  document.body.append(panel.element);
  panel.setDocument("doc1", "测试文档");
  panel.setAnnotations(
    parseAnnotations(
      h("h1", 1, "第一章") +
        h("h3", 3, "细节") +
        p(
          "p1",
          '<span data-type="mark">&lt;img src=x onerror=alert(1)&gt;</span>',
        ) +
        h("h2", 2, "方法") +
        p(
          "p2",
          '<span data-type="u text" style="color:#b3344b;background-color:#f6ebbd;text-decoration-style:wavy">记住方法</span>',
        ),
    ).annotations,
  );
  assert.equal(panel.element.querySelectorAll(".sya-card").length, 2);
  assert.equal(panel.element.querySelectorAll("img").length, 0);
  assert.equal(panel.element.querySelectorAll(".sya-card__meta").length, 0);
  const cards = panel.element.querySelectorAll<HTMLElement>(".sya-card");
  assert.equal(
    cards[0].style.getPropertyValue("--sya-mark-foreground"),
    "#9aa0a6",
  );
  const sample = cards[1].querySelector<HTMLElement>(".sya-card__sample")!;
  assert.equal(sample.style.color, "rgb(179, 52, 75)");
  assert.equal(sample.style.backgroundColor, "rgb(246, 235, 189)");
  assert.equal(sample.style.textDecorationStyle, "wavy");
  assert.equal(sample.style.textDecorationLine, "underline");
  assert.equal(
    cards[1].style.getPropertyValue("--sya-mark-foreground"),
    "rgb(179,52,75)",
  );
  assert.equal(
    cards[1].style.getPropertyValue("--sya-mark-background"),
    "rgb(246,235,189)",
  );
  panel.setTools(
    STYLES.map((tool) => ({
      ...tool,
      styles: { color: "blue", "background-color": "white" },
    })),
  );
  assert.equal(
    sample.style.color,
    "rgb(179, 52, 75)",
    "historical cards display original formatting rather than an edited tool",
  );
  panel.setTools(STYLES);
  assert.equal(panel.element.querySelector(".sya-level")!.textContent, "H1");
  panel.element.querySelector<HTMLButtonElement>(".sya-card")!.click();
  assert.deepEqual(jumps, ["p1"]);
  panel.element
    .querySelector<HTMLButtonElement>(".sya-heading__toggle")!
    .click();
  assert.equal(panel.element.querySelectorAll(".sya-card").length, 0);
  panel.element
    .querySelector<HTMLButtonElement>('[aria-label="展开全部标题"]')!
    .click();
  const search = panel.element.querySelector("input")!;
  search.value = "方法";
  search.dispatchEvent(new window.Event("input"));
  assert.equal(panel.element.querySelectorAll(".sya-card").length, 1);
  assert.equal(
    panel.element.querySelector(".sya-card__text")!.textContent,
    "记住方法",
  );
  panel.element.querySelector<HTMLButtonElement>('.sya-style-filter [data-tool-id="yellow"]')!.click();
  assert.match(panel.element.textContent!, /没有匹配的标注/);
  panel.setDocument("doc2", "切换后");
  assert.equal(panel.element.querySelectorAll(".sya-card").length, 0);
  panel.destroy();
});

test("settings and refresh use the host icon symbols when available", () => {
  installDOM(
    '<svg><symbol id="iconSettings" viewBox="0 0 24 24"><circle cx="12" cy="12" r="3"/></symbol><symbol id="iconRefresh" viewBox="0 0 24 24"><path d="M3 12h18"/></symbol></svg>',
  );
  const holder = document.createElement("div");
  for (const [name, id] of [["settings", "iconSettings"], ["refresh", "iconRefresh"]]) {
    holder.innerHTML = icon(name);
    assert.equal(holder.querySelector("use")!.getAttribute("href"), `#${id}`);
    assert.ok(holder.querySelector("svg")!.classList.contains("sya-icon--native"));
  }
});

test("location reveals the exact card, follows within a section and respects hidden targets", () => {
  installDOM();
  const panel = new AnnotationPanel({
    chooseStyle() {}, apply() {}, clearFormatting() {}, toggleContinuous() {}, refresh() {}, navigate() {}, closeToolbar() {}, manageTool() {}, deleteTool() {}, locate() {}, toggleFollow() {},
  });
  document.body.append(panel.element);
  panel.setDocument("doc", "当前位置");
  const annotations = parseAnnotations(h("h1", 1, "章节") + h("h2", 2, "小节") +
    p("p1", '<span data-type="mark">第一处</span>正文<span data-type="u">第二处</span>')).annotations;
  panel.setAnnotations(annotations);
  panel.element.querySelector<HTMLButtonElement>('[aria-label="折叠全部标题"]')!.click();
  const locate = (i: number) => panel.locate(annotations[i].headings, true, annotations[i]);
  assert.equal(locate(1), "located");
  assert.equal(panel.element.querySelector(".sya-card.is-current")?.textContent, "第二处");
  assert.equal(panel.element.querySelectorAll('.sya-heading__toggle[aria-expanded="false"]').length, 0);
  const first = panel.element.querySelector(".sya-card");
  assert.equal(locate(0), "located");
  assert.equal(panel.element.querySelector(".sya-card.is-current"), first, "following reuses mounted cards");
  assert.equal(panel.element.querySelectorAll('[aria-current="location"]').length, 1);
  assert.equal(panel.locate(annotations[0].headings, true, annotations[0], false), "located");
  assert.equal(panel.element.querySelectorAll(".sya-card.is-current, .sya-card[aria-current]").length, 0,
    "an unmarked position clears the previous card while keeping the nearby navigation target");
  assert.equal(locate(0), "located");
  assert.equal(panel.element.querySelector(".sya-card.is-current"), first,
    "returning to the same annotation restores its selection without replacing the card");
  const search = panel.element.querySelector("input")!;
  search.value = "第一处"; search.dispatchEvent(new window.Event("input"));
  assert.equal(locate(1), "filtered", "a visible heading cannot substitute for a hidden card");
  assert.equal(panel.element.querySelectorAll(".sya-card.is-current").length, 0,
    "a filtered target cannot leave another card selected");
  assert.equal(search.value, "第一处");
  panel.setDocument("plain", "无标题");
  const plain = parseAnnotations(p("p", '<span data-type="mark">无标题标注</span>')).annotations;
  panel.setAnnotations(plain);
  assert.equal(panel.locate([], false, plain[0]), "located");
  assert.equal(panel.element.querySelector(".sya-card.is-current")?.textContent, "无标题标注");
  assert.equal(panel.locate([], false, plain[0], false), "located");
  assert.equal(panel.element.querySelectorAll(".sya-card.is-current").length, 0);
  panel.destroy();
});

test("worker query results cannot overwrite a newer filter or document and filters restore per document", async () => {
  installDOM();
  const pending: { request: import("../src/filters").QueryRequest; resolve: (result: import("../src/filters").QueryResult) => void }[] = [];
  const panel = new AnnotationPanel({
    chooseStyle() {}, apply() {}, clearFormatting() {}, toggleContinuous() {}, refresh() {}, navigate() {}, closeToolbar() {}, manageTool() {}, deleteTool() {}, locate() {}, toggleFollow() {},
    queryAnnotations(request) { return new Promise((resolve) => pending.push({ request, resolve })); },
  });
  // jsdom has no global computed-style function; supply it for the Worker-facing query path.
  const previous = globalThis.getComputedStyle;
  Object.defineProperty(globalThis, "getComputedStyle", { configurable: true, value: window.getComputedStyle.bind(window) });
  try {
    document.body.append(panel.element); panel.setDocument("one", "一");
    const annotations = parseAnnotations(p("p", '<span data-type="u">甲</span>间隔<span data-type="u">乙</span>')).annotations;
    panel.setAnnotations(annotations);
    const search = panel.element.querySelector("input")!; search.value = "甲"; search.dispatchEvent(new window.Event("input"));
    search.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Enter" }));
    const initial = pending.pop()!;
    search.value = "乙"; search.dispatchEvent(new window.Event("input"));
    search.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Enter" }));
    const newer = pending.pop()!;
    newer.resolve({ rootId: "one", version: newer.request.version, keys: [annotations[1].key] }); await Promise.resolve();
    initial.resolve({ rootId: "one", version: initial.request.version, keys: annotations.map((a) => a.key) }); await Promise.resolve();
    assert.equal(panel.element.querySelectorAll(".sya-card").length, 1);
    assert.equal(panel.element.querySelector(".sya-card__text")?.textContent, "乙");
    panel.setDocument("two", "二"); panel.setAnnotations(annotations);
    search.value = "甲"; search.dispatchEvent(new window.Event("input"));
    search.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Enter" }));
    const obsolete = pending.pop()!;
    panel.setDocument("one", "一"); panel.setAnnotations(annotations);
    const restored = pending.pop()!;
    assert.equal(search.value, "乙");
    obsolete.resolve({ rootId: "two", version: obsolete.request.version, keys: [annotations[0].key] }); await Promise.resolve();
    restored.resolve({ rootId: "one", version: restored.request.version, keys: [annotations[1].key] }); await Promise.resolve();
    assert.equal(panel.element.querySelector(".sya-card__text")?.textContent, "乙");
  } finally { panel.destroy(); Object.defineProperty(globalThis, "getComputedStyle", { configurable: true, value: previous }); }
});

test("outline switch releases list caches, ignores late queries and restores an empty filter", async () => {
  installDOM();
  const previous = globalThis.getComputedStyle;
  Object.defineProperty(globalThis, "getComputedStyle", { configurable: true, value: window.getComputedStyle.bind(window) });
  let resolveQuery!: (result: import("../src/filters").QueryResult) => void;
  let request!: import("../src/filters").QueryRequest;
  let toggles = 0;
  const panel = new AnnotationPanel({
    chooseStyle() {}, apply() {}, clearFormatting() {}, toggleContinuous() {}, refresh() {}, navigate() {}, closeToolbar() {}, manageTool() {}, deleteTool() {}, locate() {}, toggleFollow() {},
    toggleOutline() { toggles++; },
    queryAnnotations(value) { request = value; return new Promise(resolve => { resolveQuery = resolve; }); },
  });
  try {
    document.body.append(panel.element);
    const toggle = panel.element.querySelector<HTMLButtonElement>('[role="switch"]')!;
    assert.equal(toggle.getAttribute("aria-label"), "启用标注大纲");
    assert.equal(toggle.getAttribute("aria-checked"), "true");
    toggle.click(); assert.equal(toggles, 1);
    panel.setOutlineBusy(true); toggle.click(); assert.equal(toggles, 1);
    panel.setOutlineBusy(false);
    panel.setDocument("one", "一");
    const annotations = parseAnnotations(h("h1", 1, "标题") + p("p", '<span data-type="u">甲</span>')).annotations;
    panel.setAnnotations(annotations);
    panel.setDocument("two", "二"); panel.setAnnotations(annotations);
    const search = panel.element.querySelector<HTMLInputElement>("input")!;
    search.value = "甲"; search.dispatchEvent(new window.Event("input"));
    search.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Enter" }));
    assert.equal(panel.element.querySelector(".sya-tree")?.getAttribute("aria-busy"), "true");
    panel.setOutlineEnabled(false);
    assert.equal(toggle.getAttribute("aria-checked"), "false");
    assert.equal(panel.element.querySelector<HTMLElement>(".sya-outline-paused")?.hidden, false);
    assert.equal(panel.element.querySelectorAll(".sya-card, .sya-style-filter, .sya-virtual-row").length, 0);
    assert.equal(search.value, "");
    panel.setLoading(); panel.setAnnotations(annotations); panel.setError("late error");
    resolveQuery({ rootId: request.rootId, version: request.version, keys: [annotations[0].key] });
    await Promise.resolve(); await Promise.resolve();
    assert.equal(panel.element.querySelector(".sya-tree")?.childNodes.length, 0);
    assert.equal(panel.element.querySelector(".sya-tree")?.hasAttribute("aria-busy"), false);
    assert.equal(panel.locate([], false, annotations[0]), "empty");
    panel.setDocument("one", "一"); panel.setOutlineEnabled(true); panel.setAnnotations(annotations);
    assert.equal(search.value, "", "per-document filters were released");
    assert.equal(panel.element.querySelectorAll(".sya-card").length, 1);
    assert.equal(panel.element.querySelectorAll(".sya-style-filter").length, 1);
    panel.setOutlineEnabled(false); panel.setOutlineEnabled(true); panel.setAnnotations(annotations);
    assert.equal(panel.element.querySelectorAll(".sya-style-filter").length, 1);
    assert.equal(panel.element.querySelectorAll(".sya-virtual-body").length, 1);
  } finally {
    panel.destroy(); Object.defineProperty(globalThis, "getComputedStyle", { configurable: true, value: previous });
  }
});

test("outline can start disabled while annotation tools remain available", () => {
  installDOM(); let applied = 0;
  const panel = new AnnotationPanel({
    chooseStyle() {}, apply() { applied++; }, clearFormatting() {}, toggleContinuous() {}, refresh() {}, navigate() {}, closeToolbar() {}, manageTool() {}, deleteTool() {}, locate() {}, toggleFollow() {},
  }, false);
  panel.toolbar!.update("yellow", false, 0);
  assert.equal(panel.element.querySelector('[role="switch"]')?.getAttribute("aria-checked"), "false");
  assert.equal(panel.element.querySelectorAll(".sya-virtual-body, .sya-style-filter").length, 0);
  panel.element.querySelector<HTMLButtonElement>(".sya-apply")!.click(); assert.equal(applied, 1);
  panel.setDocument("doc", "文档"); panel.setOutlineEnabled(true);
  assert.equal(panel.element.querySelector(".sya-document__title")?.textContent, "文档");
  panel.destroy();
});

test("reading-only outline keeps search, filters, folding and navigation without mutation controls", async () => {
  installDOM();
  const previous = globalThis.getComputedStyle;
  Object.defineProperty(globalThis, "getComputedStyle", { configurable: true, value: window.getComputedStyle.bind(window) });
  window.HTMLDialogElement.prototype.showModal = function () { this.open = true; };
  const jumps: string[] = []; let located = 0, followed = 0;
  const panel = new AnnotationPanel({
    chooseStyle() {}, apply() {}, clearFormatting() {}, toggleContinuous() {}, refresh() {},
    navigate(id) { jumps.push(id); }, closeToolbar() {}, manageTool() {}, deleteTool() {},
    locate() { located++; }, toggleFollow() { followed++; },
  }, true, { readOnly: true });
  try {
    document.body.append(panel.element);
    panel.setTools([...buildNativeTools(emptyNativeStyles()), ...STYLES]);
    panel.setDocument("doc", "阅读文档");
    panel.setAnnotations(parseAnnotations(h("h", 1, "章节") + p("a", '<span data-type="mark">甲</span>') + p("b", '<span data-type="u">乙</span>')).annotations);
    assert.equal(panel.toolbar, undefined);
    assert.equal(panel.element.querySelectorAll(".sya-tools, .sya-show-toolbar, .sya-open-bulk, .sya-manage-native-colors, .sya-manage-tools, .sya-new-combination").length, 0);
    const card = panel.element.querySelector<HTMLButtonElement>(".sya-card")!;
    card.dispatchEvent(new window.MouseEvent("contextmenu", { bubbles: true }));
    assert.equal(document.querySelectorAll(".sya-card-context").length, 0);
    card.click(); assert.deepEqual(jumps, ["a"]);
    const locate = panel.element.querySelector<HTMLButtonElement>(".sya-locate")!;
    locate.click(); locate.dispatchEvent(new window.MouseEvent("dblclick"));
    assert.equal(located, 1); assert.equal(followed, 0);
    assert.equal(locate.title, "定位当前位置");
    const search = panel.element.querySelector<HTMLInputElement>("input")!;
    search.value = "乙"; search.dispatchEvent(new window.Event("input"));
    assert.equal(panel.element.querySelectorAll(".sya-card").length, 1);
    assert.equal(panel.element.querySelector(".sya-card")?.textContent, "乙");
    search.value = ""; search.dispatchEvent(new window.Event("input"));
    panel.element.querySelector<HTMLButtonElement>(".sya-heading__toggle")!.click();
    assert.equal(panel.element.querySelectorAll(".sya-card").length, 0);
    panel.element.querySelector<HTMLButtonElement>(".sya-heading__toggle")!.click();
    panel.element.querySelector<HTMLButtonElement>(".sya-more-filters")!.click();
    document.querySelector<HTMLButtonElement>(".sya-add-condition")!.click();
    assert.ok(document.querySelector(".sya-filter-dialog.sya-readonly .sya-style-picker.sya-readonly"));
    assert.equal(document.querySelectorAll(".sya-filter-dialog .sya-manage-native-colors").length, 0);
    panel.setOutlineEnabled(false); panel.setOutlineEnabled(true);
    assert.equal(document.querySelectorAll(".sya-filter-dialog").length, 0);
    assert.equal(panel.element.querySelectorAll(".sya-manage-native-colors, .sya-tools").length, 0);
    assert.equal(panel.element.querySelector(".sya-outline-paused p")?.textContent, "开启顶部开关以查看大纲。");
  } finally { panel.destroy(); Object.defineProperty(globalThis, "getComputedStyle", { configurable: true, value: previous }); }
});
