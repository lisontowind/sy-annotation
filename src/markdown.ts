import { t } from "./i18n";
import type { OutlineNode } from "./model";

function markdownText(text: string): string {
  return text.replace(/\s*[\r\n]+\s*/g, " ").replace(/[\\`*_{}\[\]()#+.!|~><&$-]/g, "\\$&");
}

export function annotationMarkdown(outline: OutlineNode): string {
  const lines: string[] = [];
  const visit = (node: OutlineNode) => {
    if (node.heading) {
      lines.push(`${"#".repeat(node.heading.level)} ${markdownText(node.heading.text)}`, "");
    } else if (node.annotations.length && node.children.length) {
      lines.push(`## ${t("文档开头")}`, "");
    }
    for (const annotation of node.annotations) {
      const url = `siyuan://blocks/${encodeURIComponent(annotation.blockId)}`;
      lines.push(`- ${markdownText(annotation.text)} · [${t("原文")}](<${url}>)`);
    }
    if (node.annotations.length) lines.push("");
    for (const child of node.children) visit(child);
  };
  visit(outline);
  return lines.join("\n").trimEnd();
}

export async function copyAnnotationMarkdown(outline: OutlineNode): Promise<void> {
  const text = annotationMarkdown(outline);
  if (navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text);
      return;
    } catch {
      // The copy event is also available in hosts without Clipboard API access.
    }
  }
  let copied = false;
  const onCopy = (event: ClipboardEvent) => {
    if (!event.clipboardData) return;
    event.clipboardData.setData("text/plain", text);
    event.preventDefault();
    event.stopImmediatePropagation();
    copied = true;
  };
  document.addEventListener("copy", onCopy, true);
  try {
    if (document.execCommand?.("copy") && copied) return;
  } finally {
    document.removeEventListener("copy", onCopy, true);
  }
  throw new Error(t("无法复制标注，请检查浏览器的剪贴板权限后重试"));
}
