import type { IProtyle } from "siyuan";
import { t } from "../src/i18n";

class Bus {
  private target = new EventTarget();
  on(name: string, callback: EventListener) { this.target.addEventListener(name, callback); }
  off(name: string, callback: EventListener) { this.target.removeEventListener(name, callback); }
  emit(name: string, detail: unknown) { this.target.dispatchEvent(new CustomEvent(name, { detail })); }
}
export const bus = new Bus();
export let current: IProtyle;
export const setEditor = (editor: IProtyle) => { current = editor; };
export const getFrontend = () => new URLSearchParams(location.search).get("frontend") || "browser-desktop";
export const getActiveEditor = () => current ? { protyle: current } : undefined;
let dockOptions: { init: (dock: { element: HTMLElement }) => void; destroy?: (this: { element: HTMLElement }) => void; update?: () => void };
export class Plugin {
  app = {};
  eventBus = bus;
  name = "sy-annotation";
  displayName = "标注大纲";
  commands: { langKey: string; callback: () => void; hotkey?: string }[] = [];
  async loadData(key: string) { return JSON.parse(localStorage.getItem(key) ?? "null"); }
  async saveData(key: string, data: unknown) { localStorage.setItem(key, JSON.stringify(data)); }
  addIcons(svg: string) { const node = document.createElement("div"); node.innerHTML = `<svg style="display:none">${svg}</svg>`; document.body.append(node); }
  addDock(options: typeof dockOptions) { dockOptions = options; options.init({ element: document.querySelector<HTMLElement>("#dock")! }); }
  addCommand(command: { langKey: string; callback: () => void }) { this.commands.push(command); }
  addTopBar(options: { callback: () => void; title?: string }) { const button = document.createElement("button"); button.textContent = `✎ ${options.title ?? t("标注工具栏")}`; button.addEventListener("click", options.callback); document.querySelector("#topbar")!.append(button); return button; }
}
export const getAllEditor = () => [{ protyle: current }];
export const getActiveTab = () => {
  if (getFrontend().includes("mobile")) throw new Error("getActiveTab is unavailable on mobile");
  return { model: { editor: { protyle: current } } };
};
export const reopenDock = () => {
  const element = document.querySelector<HTMLElement>("#dock")!;
  dockOptions.destroy?.call({ element }); dockOptions.init({ element });
  document.body.classList.remove("preview-reading");
};
export const mobileJumps: { id: string; action?: string[] }[] = [];
export const openMobileFileById = (_app: unknown, id: string, action?: string[], _position?: string, _notebook?: string, afterOpen?: (protyle: IProtyle) => void) => {
  mobileJumps.push({ id, action });
  const api = (window as any).annotationPreview;
  if (!current.wysiwyg?.element.querySelector(`[data-node-id="${CSS.escape(id)}"]`)) {
    const source = document.createElement("div"); source.innerHTML = api.sourceDOM;
    const block = source.querySelector(`[data-node-id="${CSS.escape(id)}"]`);
    if (block) current.wysiwyg!.element.append(block);
  }
  document.body.classList.add("preview-reading");
  setTimeout(() => { afterOpen?.(current); bus.emit("loaded-protyle-dynamic", { protyle: current }); }, 0);
};
export const openTab = (options: { doc: { id: string } }) => { document.querySelector(`[data-node-id="${options.doc.id}"]`)?.scrollIntoView({ block: "center" }); bus.emit("loaded-protyle-dynamic", { protyle: current }); };
let messageTimer: ReturnType<typeof setTimeout>;
export const showMessage = (text: string) => {
  const node = document.querySelector<HTMLElement>("#messages")!;
  node.textContent = text;
  node.style.display = "block";
  clearTimeout(messageTimer);
  messageTimer = setTimeout(() => { node.style.display = "none"; }, 3500);
};

export const openSetting = (_app: unknown) => {
  const root = document.createElement("div"); root.className = "b3-dialog--open"; root.hidden = true;
  const side = document.createElement("div"); side.className = "config__side";
  const appearance = document.createElement("button"); appearance.dataset.name = "appearance"; side.append(appearance); root.append(side);
  for (const group of ["style1", "color", "backgroundColor"]) {
    const button = document.createElement("button"); button.id = `manageColors-${group}`;
    button.addEventListener("click", () => {
      const dialog = document.createElement("dialog"); dialog.className = "sya-manager b3-dialog--open sya-preview-native-colors"; dialog.dataset.nativeStyleGroup = group;
      const header = document.createElement("div"); header.className = "sya-manager__header";
      const title = document.createElement("strong"); title.textContent = t("管理颜色");
      const close = document.createElement("button"); close.className = "sya-icon-button"; close.textContent = "×"; close.setAttribute("aria-label", t("关闭颜色管理")); close.addEventListener("click", () => dialog.remove());
      header.append(title, close);
      const body = document.createElement("div"); body.className = "sya-dialog-body"; body.textContent = t("预览环境仅展示原生管理入口，请在思源中修改颜色。");
      dialog.append(header, body); dialog.addEventListener("cancel", event => { event.preventDefault(); dialog.remove(); });
      document.body.append(dialog); dialog.showModal();
    });
    root.append(button);
  }
  document.body.append(root);
  return { element: root, destroy: () => root.remove() };
};
