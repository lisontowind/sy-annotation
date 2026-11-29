import { test } from "node:test";
import assert from "node:assert/strict";
import type { IProtyle } from "siyuan";
import {
  applyAnnotation,
  clearSelectionFormatting,
  focusAnnotation,
  readSelectionStyle,
  validateSelection,
} from "../src/editor";
import { STYLES, parseAnnotations } from "../src/model";
import { buildNativeTools, emptyNativeStyles } from "../src/native-styles";
import { installDOM, paragraph as p } from "./dom";

function editor(content: string) {
  installDOM(
    `<div id="editor"><div class="protyle-wysiwyg">${content}</div></div>`,
  );
  const calls: unknown[][] = [];
  const protyle = {
    element: document.querySelector("#editor"),
    disabled: false,
    wysiwyg: { element: document.querySelector(".protyle-wysiwyg") },
    toolbar: {
      element: document.createElement("div"),
      setInlineMark: (...args: unknown[]) => {
        calls.push(args);
        return [];
      },
    },
    getInstance: () => ({
      updateBatchTransaction: (
        blocks: HTMLElement[],
        callback: (block: HTMLElement) => void,
      ) => {
        const before = blocks.map((block) => block.outerHTML);
        blocks.forEach(callback);
        const after = blocks.map((block) => block.outerHTML);
        if (JSON.stringify(before) !== JSON.stringify(after))
          calls.push([
            blocks.map((block) => block.dataset.nodeId),
            before,
            after,
          ]);
      },
    }),
  } as unknown as IProtyle;
  return { protyle, calls };
}
function rangeIn(selector: string, start = 0, end?: number) {
  const node = document.querySelector(selector)!.firstChild!;
  const range = document.createRange();
  range.setStart(node, start);
  range.setEnd(node, end ?? node.textContent!.length);
  return range;
}

test("selection sampling preserves combined inline effects and native theme references without copying link identity", () => {
  const { protyle, calls } = editor(p("p", '<span data-type="a strong text" data-href="https://example.test" style="color:light-dark(#123, #def);background-color:var(--b3-font-background12);text-shadow:1px 1px var(--b3-theme-surface-lighter);-webkit-text-stroke:0.2px var(--b3-theme-on-background);-webkit-text-fill-color:transparent;font-size:20px"><em><span data-type="u block-ref" data-id="ref" style="text-decoration-style:wavy;text-decoration-color:var(--b3-font-color1)">选中样式</span></em></span>'));
  Object.assign(window, { siyuan: { storage: { "local-fontstyles": ["backgroundColor\u200bvar(--b3-font-background9)"] } } });
  const before = protyle.wysiwyg!.element.outerHTML;
  const style = readSelectionStyle({ protyle, range: rangeIn('[data-type="u block-ref"]', 1, 3) });
  assert.deepEqual(style.marks.sort(), ["em", "strong", "u"]);
  assert.equal(style.styles.color, "light-dark(#123, #def)");
  assert.equal(style.styles["background-color"], "var(--b3-font-background12)");
  assert.equal(style.styles["text-decoration-color"], "var(--b3-font-color1)");
  assert.equal(style.styles["text-decoration-style"], "wavy");
  assert.equal(style.styles["font-size"], "20px");
  assert.match(style.styles["text-shadow"], /var\(--b3-theme-/);
  assert.match(style.styles["-webkit-text-stroke"], /var\(--b3-theme-/);
  assert.equal(protyle.wysiwyg!.element.outerHTML, before);
  assert.equal(calls.length, 0);
});

test("selection sampling accepts uniform formatting across runs and rejects mixed or unstyled selections", () => {
  const { protyle } = editor(p("p", '<strong>前段</strong><span data-type="strong a" data-href="https://example.test">后段</span><span data-type="text" style="color:red">不同</span>普通'));
  const range = rangeIn("strong");
  range.setEnd(document.querySelector('[data-type="strong a"]')!.firstChild!, 2);
  assert.deepEqual(readSelectionStyle({ protyle, range }), { marks: ["strong"], styles: {} });
  range.setEnd(document.querySelector('[data-type="text"]')!.firstChild!, 2);
  assert.throws(() => readSelectionStyle({ protyle, range }), /多种样式/);
  range.selectNodeContents(document.querySelector('[contenteditable="true"]')!.lastChild!);
  assert.throws(() => readSelectionStyle({ protyle, range }), /没有可用于组合/);
  range.collapse();
  assert.throws(() => readSelectionStyle({ protyle, range }), /请先选中/);
  assert.throws(() => readSelectionStyle(), /请先选中/);
});

test("selection sampling checks only selected runs and retains CSS-only text effects", () => {
  const { protyle } = editor(p("p", '普通<span style="font-weight:700;font-style:italic;text-decoration-line:underline line-through">组合</span>普通'));
  const style = readSelectionStyle({ protyle, range: rangeIn("span") });
  assert.deepEqual(style.marks.sort(), ["em", "s", "strong", "u"]);
  assert.equal(style.styles["font-weight"], undefined);
  assert.equal(style.styles["font-style"], undefined);
});

test("painting makes one native batch and changes only the exact selected text", () => {
  const { protyle, calls } = editor(p("p", "高亮这一段文字"));
  const range = rangeIn('[contenteditable="true"]', 2, 5);
  assert.equal(applyAnnotation({ protyle, range }, STYLES[2]), true);
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0][0], ["p"]);
  assert.equal(
    document.querySelector('span[data-type="text"]')!.textContent,
    "这一段",
  );
  assert.equal(
    (document.querySelector('span[data-type="text"]') as HTMLElement).style
      .backgroundColor,
    "var(--b3-font-background3)",
  );
  assert.equal(protyle.toolbar!.range.toString(), "这一段");
});

test("painting lifts selected scripts out of ancestors, stays idempotent and replaces conflicting scripts", () => {
  for (const script of ["sup", "sub"]) for (const tag of [script, `span data-type="${script}"`]) {
    const close = tag.startsWith("span") ? "span" : script;
    const { protyle, calls } = editor(p("p", `<${tag}>1234</${close}>`));
    assert.equal(applyAnnotation({ protyle, range: rangeIn(script === tag ? script : "span", 1, 3) }, STYLES[2]), true);
    const painted = document.querySelector<HTMLElement>(`[data-type~="${script}"][data-type~="text"]`)!;
    assert.equal(painted.textContent, "23");
    assert.equal(painted.parentElement!.getAttribute("contenteditable"), "true");
    assert.equal(document.querySelector('[contenteditable="true"]')!.textContent, "1234");
    assert.equal(protyle.toolbar!.range.toString(), "23");
    applyAnnotation({ protyle, range: protyle.toolbar!.range }, STYLES[2]);
    assert.equal(calls.length, 1, "repainting is a no-op");
    const other = script === "sup" ? "sub" : "sup";
    applyAnnotation({ protyle, range: protyle.toolbar!.range }, { ...STYLES[2], marks: [other] });
    const switched = document.querySelector(`[data-type~="${other}"]`)!;
    assert.equal(switched.textContent, "23");
    assert.equal(switched.parentElement!.getAttribute("contenteditable"), "true");
    assert.equal(calls.length, 2);
  }
});

test("painting repairs legacy nested scripts and overrides CSS script conflicts without widening identities", () => {
  const { protyle, calls } = editor(p("p", '<span data-type="sup"><span data-type="a sup text" data-href="https://example.test" style="background-color:var(--b3-font-background3)">1234</span></span><span style="vertical-align:super">5678</span>'));
  applyAnnotation({ protyle, range: rangeIn('[data-href]', 1, 3) }, STYLES[2]);
  assert.equal(calls.length, 1, "legacy nesting is repaired even with the same tool");
  const selected = protyle.toolbar!.range.startContainer.parentElement!;
  assert.equal(selected.parentElement!.getAttribute("contenteditable"), "true");
  assert.equal(selected.dataset.href, "https://example.test");
  const css = document.querySelector<HTMLElement>('[style="vertical-align:super"]')!;
  const range = document.createRange(); range.selectNodeContents(css);
  applyAnnotation({ protyle, range }, { ...STYLES[2], marks: ["sub"] });
  const sub = document.querySelector<HTMLElement>('[data-type~="sub"]')!;
  assert.equal(sub.style.verticalAlign, "");
  assert.equal(sub.textContent, "5678");
  assert.equal(sub.dataset.href, undefined);
});

test("clearing a partial selection removes all inherited effects, preserves identities and makes one cross-block batch", () => {
  const { protyle, calls } = editor(p("a", '<strong><sup><span data-type="a inline-memo text" data-href="https://example.test" data-inline-memo-content="note" style="color:red;font-size:20px;text-decoration:underline wavy blue;text-shadow:1px 1px black;-webkit-text-fill-color:transparent;-webkit-text-stroke:1px black">1234</span></sup></strong>') +
    p("b", '<span data-type="block-ref sub em u s mark text" data-id="ref" data-subtype="d" style="font-family:serif;background-color:yellow;vertical-align:sub"><code><kbd>5678</kbd></code></span>'));
  const range = rangeIn('[data-href]', 1, 4);
  range.setEnd(document.querySelector("kbd")!.firstChild!, 2);
  assert.equal(clearSelectionFormatting({ protyle, range }), true);
  assert.equal(calls.length, 1); assert.deepEqual(calls[0][0], ["a", "b"]);
  assert.equal(protyle.toolbar!.range.toString(), "23456");
  const link = [...document.querySelectorAll<HTMLElement>('[data-href]')].find(node => node.textContent === "234")!;
  assert.equal(link.dataset.inlineMemoContent, "note");
  assert.equal(link.dataset.type, "a inline-memo"); assert.equal(link.getAttribute("style"), null);
  assert.equal(link.parentElement!.getAttribute("contenteditable"), "true");
  const ref = [...document.querySelectorAll<HTMLElement>('[data-id="ref"]')].find(node => node.textContent === "56")!;
  assert.equal(ref.dataset.type, "block-ref"); assert.equal(ref.dataset.subtype, "d"); assert.equal(ref.getAttribute("style"), null);
  assert.equal(ref.parentElement!.getAttribute("contenteditable"), "true");
  assert.equal(document.querySelector("strong")!.textContent, "1");
  assert.equal(document.querySelector("kbd")!.textContent, "78");
  assert.equal(document.querySelector("#editor")!.textContent, "12345678");
  clearSelectionFormatting({ protyle, range: protyle.toolbar!.range });
  assert.equal(calls.length, 1, "clearing an already clean selection is a no-op");
});

test("clearing is independent of annotation tools and rejects invalid selections without writes", () => {
  const { protyle, calls } = editor(p("p", '<span data-type="u">1234</span>'));
  const range = rangeIn("span"); range.collapse();
  assert.equal(clearSelectionFormatting({ protyle, range }), false);
  range.selectNodeContents(document.querySelector("span")!); protyle.disabled = true;
  assert.equal(clearSelectionFormatting({ protyle, range }), false);
  protyle.disabled = false;
  assert.equal(clearSelectionFormatting({ protyle, range }), true);
  assert.equal(document.querySelector('[contenteditable="true"]')!.innerHTML, "1234");
  assert.equal(protyle.toolbar!.range.toString(), "1234"); assert.equal(calls.length, 1);
});

test("native scripts combined with CSS keep native sizing, and mixed clean/changed blocks keep valid selection anchors", () => {
  const { protyle, calls } = editor(p("a", '<span data-type="sup" style="vertical-align:super">1234</span>') + p("b", '<span data-type="sup text" style="background-color:var(--b3-font-background3)">5678</span>'));
  const range = rangeIn('[data-type="sup"]', 1, 4);
  range.setEnd(document.querySelector('[data-node-id="b"] span')!.firstChild!, 2);
  applyAnnotation({ protyle, range }, STYLES[2]);
  const first = protyle.toolbar!.range.startContainer.parentElement!;
  assert.equal(first.dataset.type, "sup text"); assert.equal(first.style.verticalAlign, "");
  assert.equal(protyle.toolbar!.range.toString(), "23456"); assert.deepEqual(calls[0][0], ["a"]);
  assert.ok(protyle.wysiwyg!.element.contains(protyle.toolbar!.range.endContainer));
});

test("empty, readonly, disconnected and external selections cannot write", () => {
  const { protyle, calls } = editor(p("p", "正文"));
  const range = rangeIn('[contenteditable="true"]');
  range.collapse();
  assert.equal(applyAnnotation({ protyle, range }, STYLES[0]), false);
  range.selectNodeContents(document.querySelector('[contenteditable="true"]')!);
  protyle.disabled = true;
  assert.equal(validateSelection(protyle, range), false);
  protyle.disabled = false;
  protyle.element.remove();
  assert.equal(validateSelection(protyle, range), false);
  assert.equal(calls.length, 0);
});

test("cross-paragraph selections work while drags crossing a code block are rejected", () => {
  const { protyle } = editor(p("p1", "第一段") + p("p2", "第二段"));
  const range = rangeIn('[data-node-id="p1"] [contenteditable="true"]');
  range.setEnd(
    document.querySelector('[data-node-id="p2"] [contenteditable="true"]')!
      .firstChild!,
    3,
  );
  assert.equal(validateSelection(protyle, range), true);
  const code = document.createElement("div");
  code.dataset.type = "NodeCodeBlock";
  code.textContent = "代码";
  document.querySelector('[data-node-id="p2"]')!.before(code);
  assert.equal(validateSelection(protyle, range), false);
});

test("repainting an existing underline does not toggle it off", () => {
  const { protyle, calls } = editor(
    p("p", '<span data-type="u">已划线</span>'),
  );
  assert.equal(
    applyAnnotation({ protyle, range: rangeIn('[data-type="u"]') }, STYLES[4]),
    true,
  );
  assert.equal(calls.length, 0);
});

test("default color choices delegate removal on the saved range to the native editor", () => {
  const tools = buildNativeTools(emptyNativeStyles());
  for (const group of ["color", "backgroundColor"]) {
    const { protyle, calls } = editor(p("p", '<span data-type="strong text" style="color:#123456;background-color:#fedcba">恢复配色</span>'));
    const range = rangeIn('[data-type="strong text"]');
    assert.equal(applyAnnotation({ protyle, range }, tools.find(tool => tool.id === `native:${group}:default`)!), true);
    assert.equal(calls.length, 1); assert.equal(calls[0][0], protyle); assert.equal(calls[0][1], "text");
    assert.deepEqual(calls[0][3], { type: group, color: group === "style1" ? "\u200b" : "" });
    assert.equal(protyle.toolbar!.range, range); assert.equal(window.getSelection()!.toString(), "恢复配色");
  }
});

test("jump selects the second occurrence and accounts for editor zero-width characters", () => {
  const markup = p("p", '重复，<span data-type="mark">\u200b重复</span>');
  const { annotations } = parseAnnotations(markup);
  editor(markup);
  const block = document.querySelector<HTMLElement>('[data-node-id="p"]')!;
  block.scrollIntoView = () => undefined;
  focusAnnotation(block, annotations[0]);
  assert.equal(window.getSelection()!.toString(), "重复");
  assert.equal(
    window.getSelection()!.anchorNode!.parentElement!.dataset.type,
    "mark",
  );
});

test("reading-only navigation scrolls and highlights without changing the selection or document", () => {
  const markup = p("p", '<span data-type="mark">手机阅读</span>');
  editor(markup);
  const block = document.querySelector<HTMLElement>('[data-node-id="p"]')!;
  let scrolled = 0, highlighted = 0;
  block.scrollIntoView = () => { scrolled++; };
  block.animate = (() => { highlighted++; }) as unknown as typeof block.animate;
  const before = block.outerHTML;
  window.getSelection()!.removeAllRanges();
  focusAnnotation(block, parseAnnotations(markup).annotations[0], { select: false });
  assert.equal(scrolled, 1); assert.equal(highlighted, 1);
  assert.equal(window.getSelection()!.rangeCount, 0);
  assert.equal(block.outerHTML, before);
});

test("one cross-block batch preserves references and existing bold while adding a combination", () => {
  const { protyle, calls } = editor(
    p(
      "a",
      '<span data-type="a strong" data-href="https://example.com">链接文字</span>',
    ) + p("b", "另一段"),
  );
  const range = rangeIn('[data-href="https://example.com"]', 1, 4);
  range.setEnd(
    document.querySelector('[data-node-id="b"] [contenteditable="true"]')!
      .firstChild!,
    2,
  );
  const tool = { ...STYLES[5], marks: ["u", "em"] as const };
  assert.equal(
    applyAnnotation({ protyle, range }, { ...tool, marks: [...tool.marks] }),
    true,
  );
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0][0], ["a", "b"]);
  const annotated = document.querySelector<HTMLElement>(
    'span[data-type~="em"]',
  )!;
  assert.match(annotated.dataset.type!, /strong/);
  assert.equal(annotated.dataset.href, "https://example.com");
  assert.equal(annotated.style.textDecorationStyle, "wavy");
  assert.equal(protyle.wysiwyg!.element.textContent, "链接文字另一段");
});
