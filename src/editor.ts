import { t } from "./i18n";
import type { IProtyle } from "siyuan";
import { browserColor } from "./theme-colors";
import { nativeDefaultGroup } from "./native-styles";
import { VISUAL_MARKS, visualSignature } from "./appearance";
import {
  cleanText,
  parseStyles,
  textNodes,
  type Annotation,
  type AnnotationStyle,
  type NativeMark,
} from "./model";

export interface EditorSelection {
  protyle: IProtyle;
  range: Range;
}

function closestElement(node: Node): Element | null {
  return node.nodeType === 1 ? (node as Element) : node.parentElement;
}

const EXCLUDED =
  '[data-type="NodeCodeBlock"], [data-type="NodeBlockQueryEmbed"], [data-type="NodeHTMLBlock"], [data-type="NodeAttributeView"], [data-type="NodeCustomBlock"], [data-type~="inline-math"], [contenteditable="false"]';

export function validateSelection(protyle: IProtyle, range: Range): boolean {
  const editor = protyle.wysiwyg?.element;
  if (
    !editor?.isConnected ||
    protyle.disabled ||
    !protyle.toolbar?.setInlineMark
  )
    return false;
  if (range.collapsed || !cleanText(range.toString()).trim()) return false;
  if (
    !editor.contains(range.startContainer) ||
    !editor.contains(range.endContainer)
  )
    return false;
  const start = closestElement(range.startContainer);
  const end = closestElement(range.endContainer);
  if (
    !start?.closest('[contenteditable="true"]') ||
    !end?.closest('[contenteditable="true"]')
  )
    return false;
  if (start.closest(EXCLUDED) || end.closest(EXCLUDED)) return false;
  // A drag across an embed/code block must not write any part of the unsupported selection.
  for (const excluded of editor.querySelectorAll(EXCLUDED)) {
    if (excluded.closest(".protyle-attr, .protyle-action")) continue;
    if (range.intersectsNode(excluded)) return false;
  }
  return true;
}

/** Sample authored inline formatting, keeping native references and theme expressions. */
export function readSelectionStyle(selection?: EditorSelection): Pick<AnnotationStyle, "marks" | "styles"> {
  if (!selection || !validateSelection(selection.protyle, selection.range))
    throw new Error(t("请先选中正文中有样式的文字，再点击组合样式区的加号"));
  const tags: Record<string, NativeMark> = {
    MARK: "mark", U: "u", STRONG: "strong", B: "strong", EM: "em", I: "em",
    S: "s", DEL: "s", SUP: "sup", SUB: "sub",
  };
  let sampled: Pick<AnnotationStyle, "marks" | "styles"> | undefined;
  let signature = "";
  for (const { node, start, end, block } of selectedSegments(selection.protyle, selection.range)) {
    if (!cleanText(node.data.slice(start, end)).trim()) continue;
    const ancestors: HTMLElement[] = [];
    for (let parent = node.parentElement; parent && parent !== block; parent = parent.parentElement)
      ancestors.unshift(parent);
    const marks = new Set<NativeMark>();
    const styles: Record<string, string> = {};
    for (const parent of ancestors) {
      for (const type of (parent.getAttribute("data-type") ?? "").split(/\s+/))
        if (VISUAL_MARKS.has(type)) marks.add(type as NativeMark);
      if (tags[parent.tagName]) marks.add(tags[parent.tagName]);
      Object.assign(styles, parseStyles(parent.getAttribute("style") ?? ""));
    }
    // Make CSS-only effects editable through the same controls as native inline marks.
    if (/^(bold|700)$/i.test(styles["font-weight"] ?? "")) { marks.add("strong"); delete styles["font-weight"]; }
    if (styles["font-style"] === "italic") { marks.add("em"); delete styles["font-style"]; }
    if (styles["vertical-align"] === "super") { marks.add("sup"); delete styles["vertical-align"]; }
    if (styles["vertical-align"] === "sub") { marks.add("sub"); delete styles["vertical-align"]; }
    const decoration = styles["text-decoration-line"] || styles["text-decoration"] || "";
    if (decoration.includes("underline")) marks.add("u");
    if (decoration.includes("line-through")) marks.add("s");
    const appearance = { marks: [...marks], styles };
    const currentSignature = visualSignature(appearance);
    if (sampled && signature !== currentSignature)
      throw new Error(t("选中文本包含多种样式，请选择样式一致的文字"));
    sampled ??= appearance;
    signature = currentSignature;
  }
  if (!sampled || (!sampled.marks.length && !Object.keys(sampled.styles).length))
    throw new Error(t("选中文本没有可用于组合的样式，请先设置颜色或文字效果"));
  return sampled;
}

export function applyAnnotation(
  { protyle, range }: EditorSelection,
  style: AnnotationStyle,
): boolean {
  if (!validateSelection(protyle, range)) return false;
  const defaultGroup = nativeDefaultGroup(style.nativeRef);
  if (defaultGroup) {
    protyle.toolbar!.range = range;
    window.getSelection()?.removeAllRanges(); window.getSelection()?.addRange(range);
    // Delegate removal to SiYuan so colors on nested inline ancestors cannot leak back in.
    protyle.toolbar!.setInlineMark(protyle, "text", "range", { type: defaultGroup, color: defaultGroup === "style1" ? "\u200b" : "" }, true);
    protyle.toolbar!.element?.classList.add("fn__none");
    return true;
  }
  return transformSelection({ protyle, range }, style);
}

/** Remove authored inline formatting without removing links, references or memos. */
export function clearSelectionFormatting(selection: EditorSelection): boolean {
  return transformSelection(selection);
}

const INLINE_TAGS: Record<string, string> = {
  MARK: "mark", U: "u", STRONG: "strong", B: "strong", EM: "em", I: "em",
  S: "s", DEL: "s", SUP: "sup", SUB: "sub", CODE: "code", KBD: "kbd", A: "a",
};
const FORMATTING_TYPES = new Set([...VISUAL_MARKS, "text", "code", "kbd"]);

function transformSelection({ protyle, range }: EditorSelection, style?: AnnotationStyle): boolean {
  if (!validateSelection(protyle, range)) return false;
  const instance = protyle.getInstance?.();
  if (!instance?.updateBatchTransaction)
    throw new Error(t("当前思源编辑器缺少批量文字格式事务接口"));
  const segments = selectedSegments(protyle, range);
  if (!segments.length) return false;
  const anchors = segments.map(({ node, start, end }) => ({
    node,
    start,
    end,
  }));
  // Resolve each run once, then lift it out of its old inline ancestors. Merely
  // copying inherited marks into a child compounds native superscript sizing.
  const runs = segments.map((segment, index) => {
    const { node, block } = segment;
    const span = document.createElement("span");
    const ancestors: HTMLElement[] = [];
    for (
      let parent = node.parentElement;
      parent && parent !== block && parent.getAttribute("contenteditable") !== "true";
      parent = parent.parentElement
    )
      ancestors.unshift(parent);
    const types = new Set<string>();
    let scripts = 0;
    let formatted = false;
    const addType = (type: string) => {
      if (type === "sup" || type === "sub") {
        types.delete(type === "sup" ? "sub" : "sup");
        span.style.removeProperty("vertical-align");
      }
      types.add(type);
    };
    for (const parent of ancestors) {
      const parentTypes = (parent.getAttribute("data-type") ?? "").split(/\s+/).filter(Boolean);
      if (INLINE_TAGS[parent.tagName]) parentTypes.push(INLINE_TAGS[parent.tagName]);
      if (parentTypes.some(type => type === "sup" || type === "sub") || /^(super|sub)$/.test(parent.style.verticalAlign)) scripts++;
      formatted ||= parentTypes.some(type => FORMATTING_TYPES.has(type)) || !!parent.style.length;
      for (const type of parentTypes) if (!type.startsWith("Node")) addType(type);
      for (const attribute of parent.attributes)
        if (
          (attribute.name.startsWith("data-") &&
            attribute.name !== "data-type") ||
          attribute.name === "title"
        )
          span.setAttribute(attribute.name, attribute.value);
      if (parent.tagName === "A" && parent.hasAttribute("href")) span.dataset.href = parent.getAttribute("href")!;
      for (let i = 0; i < parent.style.length; i++) {
        const property = parent.style[i];
        if (property === "vertical-align" && /^(super|sub)$/.test(parent.style.verticalAlign)) {
          if (types.has("sup") || types.has("sub")) {
            addType(parent.style.verticalAlign === "super" ? "sup" : "sub");
            continue;
          }
        }
        span.style.setProperty(
          property,
          parent.style.getPropertyValue(property),
          parent.style.getPropertyPriority(property),
        );
      }
    }
    const beforeStyle = span.getAttribute("style");
    const beforeTypes = [...types].sort().join(" ");
    if (!style) {
      for (const type of FORMATTING_TYPES) types.delete(type);
      span.removeAttribute("style");
    } else {
      for (const mark of style.marks) addType(mark);
      for (const [property, value] of Object.entries(style.styles)) {
        if (property === "vertical-align") {
          if (/^(super|sub)$/.test(value) && (types.has("sup") || types.has("sub"))) {
            addType(value === "super" ? "sup" : "sub");
            continue;
          }
          types.delete("sup"); types.delete("sub");
        }
        span.style.setProperty(property, browserColor(value));
      }
    }
    if (
      style?.marks.includes("u") &&
      span.style.textDecorationStyle &&
      !style.styles["text-decoration-style"]
    )
      span.style.textDecorationStyle = "solid";
    if (span.style.textDecorationLine) {
      const lines = new Set(span.style.textDecorationLine.split(" "));
      if (types.has("u")) lines.add("underline");
      if (types.has("s")) lines.add("line-through");
      span.style.textDecorationLine = [...lines].join(" ");
    }
    if (span.style.length) types.add("text");
    else types.delete("text");
    if (types.size) span.dataset.type = [...types].join(" ");
    const changed = style ? scripts > 1 || beforeStyle !== span.getAttribute("style") || beforeTypes !== [...types].sort().join(" ") : formatted;
    return { segment, span, index, changed };
  });
  const blocks = [...new Set(runs.filter(run => run.changed).map(run => run.segment.block))];
  const jobs = blocks.map(block => {
    const selected = new Map(runs.filter(run => run.segment.block === block).map(run => [run.segment.node, run]));
    const paths = new Set<Node>();
    for (const node of selected.keys()) for (let parent: Node | null = node; parent && parent !== block; parent = parent.parentNode) paths.add(parent);
    type Piece = { node: Node; selected: boolean };
    const visit = (node: Node): Piece[] => {
      const run = selected.get(node as Text);
      if (run) {
        const { start, end } = run.segment;
        const raw = (node as Text).data;
        const pieces: Piece[] = [];
        if (start) pieces.push({ node: document.createTextNode(raw.slice(0, start)), selected: false });
        const text = document.createTextNode(raw.slice(start, end));
        const span = run.span;
        span.append(text);
        pieces.push({ node: span.attributes.length ? span : text, selected: true });
        anchors[run.index] = { node: text, start: 0, end: text.length };
        if (end < raw.length) pieces.push({ node: document.createTextNode(raw.slice(end)), selected: false });
        return pieces;
      }
      if (node !== block && !paths.has(node)) return [{ node: node.cloneNode(true), selected: false }];
      const pieces = [...node.childNodes].flatMap(visit);
      const structural = node === block || node instanceof HTMLElement && (node.hasAttribute("contenteditable") || /^(DIV|P|TABLE|TBODY|THEAD|TR|TD|TH|UL|OL|LI|BLOCKQUOTE)$/.test(node.tagName));
      if (structural) {
        const clone = node.cloneNode(false);
        pieces.forEach(piece => clone.appendChild(piece.node));
        return [{ node: clone, selected: false }];
      }
      const result: Piece[] = [];
      for (const piece of pieces) {
        if (piece.selected) { result.push(piece); continue; }
        let group = result[result.length - 1];
        if (!group || group.selected) { group = { node: node.cloneNode(false), selected: false }; result.push(group); }
        group.node.appendChild(piece.node);
      }
      return result;
    };
    return { block, next: visit(block)[0].node };
  }).filter(job => {
    if ((job.next as HTMLElement).innerHTML !== job.block.innerHTML) return true;
    for (const run of runs) if (run.segment.block === job.block) anchors[run.index] = run.segment;
    return false;
  });
  if (!jobs.length) {
    protyle.toolbar!.range = range;
    protyle.toolbar!.element?.classList.add("fn__none");
    return true;
  }
  // One native batch means a combination, including several paragraphs, is one undo step.
  instance.updateBatchTransaction(jobs.map(job => job.block), (block) => {
    const job = jobs.find(job => job.block === block)!;
    block.replaceChildren(...job.next.childNodes);
  });
  const painted = document.createRange();
  painted.setStart(anchors[0].node, anchors[0].start);
  painted.setEnd(
    anchors[anchors.length - 1].node,
    anchors[anchors.length - 1].end,
  );
  window.getSelection()?.removeAllRanges();
  window.getSelection()?.addRange(painted);
  protyle.toolbar!.range = painted;
  protyle.toolbar!.element?.classList.add("fn__none");
  return true;
}

export function selectedSegments(
  protyle: IProtyle,
  range: Range,
): { node: Text; start: number; end: number; block: HTMLElement }[] {
  const result: {
    node: Text;
    start: number;
    end: number;
    block: HTMLElement;
  }[] = [];
  const walker = document.createTreeWalker(
    protyle.wysiwyg!.element,
    NodeFilter.SHOW_TEXT,
  );
  let node: Node | null;
  while ((node = walker.nextNode())) {
    if (
      !range.intersectsNode(node) ||
      node.parentElement?.closest(
        '.protyle-attr, .protyle-action, [contenteditable="false"]',
      )
    )
      continue;
    const start = range.startContainer === node ? range.startOffset : 0;
    const end =
      range.endContainer === node ? range.endOffset : (node as Text).length;
    const block = node.parentElement?.closest<HTMLElement>("[data-node-id]");
    if (block && start < end && cleanText(node.textContent!.slice(start, end)))
      result.push({ node: node as Text, start, end, block });
  }
  return result;
}

/** Select the exact occurrence in a block when possible; fall back to the nearest matching text. */
export function focusAnnotation(
  block: HTMLElement,
  annotation?: Annotation,
  options: { select?: boolean } = {},
): void {
  block.scrollIntoView({ behavior: "smooth", block: "center" });
  block.animate?.(
    [
      { backgroundColor: "var(--b3-theme-primary-lightest, #e8f1ff)" },
      { backgroundColor: "transparent" },
    ],
    { duration: 1300 },
  );
  if (!annotation || options.select === false) return;
  const nodes = textNodes(block);
  const text = nodes.map((node) => cleanText(node.data)).join("");
  let start = annotation.start;
  if (text.slice(start, annotation.end) !== annotation.text) {
    start = text.indexOf(annotation.text);
    if (start < 0) return;
  }
  const end = start + annotation.text.length;
  const range = document.createRange();
  let offset = 0;
  let started = false;
  for (const node of nodes) {
    const length = cleanText(node.data).length;
    const rawOffset = (target: number) => {
      let visible = 0;
      for (let i = 0; i < node.length; i++) {
        if (/[\u200b\u2060\ufeff]/.test(node.data[i])) continue;
        if (visible === target) return i;
        visible++;
      }
      return node.length;
    };
    if (!started && offset + length > start) {
      range.setStart(node, rawOffset(start - offset));
      started = true;
    }
    if (started && offset + length >= end) {
      range.setEnd(node, rawOffset(end - offset));
      window.getSelection()?.removeAllRanges();
      window.getSelection()?.addRange(range);
      return;
    }
    offset += length;
  }
}
