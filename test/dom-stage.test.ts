import { describe, expect, test } from "bun:test";
import { resolve } from "node:path";
import {
  applyStackCommand,
  applyStackCommands,
  createStackLayout,
  type LayoutDoc,
  type StackCommand,
} from "../src/index.ts";
import {
  DENSITY_NAMES,
  STAGE_STYLES,
  THEME_NAMES,
  createCanvasCameraController,
  ensureStageStyles,
  mountLayerManager,
  mountStackLayerManager,
  mountStage,
  resolveDensity,
  resolveTheme,
  type StageHandle,
} from "../src/dom/index.ts";

type Listener = EventListenerOrEventListenerObject;

class FakeClassList {
  readonly set = new Set<string>();
  add(...names: string[]): void {
    for (const name of names) if (name) this.set.add(name);
  }
  remove(...names: string[]): void {
    for (const name of names) this.set.delete(name);
  }
  toggle(name: string, force?: boolean): boolean {
    if (force === undefined) {
      if (this.set.has(name)) {
        this.set.delete(name);
        return false;
      }
      this.set.add(name);
      return true;
    }
    if (force) this.set.add(name);
    else this.set.delete(name);
    return force;
  }
  contains(name: string): boolean {
    return this.set.has(name);
  }
}

interface FakeEvent {
  type: string;
  target?: unknown;
  currentTarget?: unknown;
  defaultPrevented?: boolean;
  propagationStopped?: boolean;
  preventDefault?: () => void;
  stopPropagation?: () => void;
  [key: string]: unknown;
}

class FakeElement {
  tagName: string;
  ownerDocument!: FakeDocument;
  parentElement: FakeElement | null = null;
  children: FakeElement[] = [];
  dataset: Record<string, string> = {};
  attributes = new Map<string, string>();
  classList = new FakeClassList();
  style: Record<string, unknown> & {
    setProperty(name: string, value: string): void;
    removeProperty(name: string): void;
  };
  listeners = new Map<string, Set<Listener>>();
  private ownText = "";
  value = "";
  type = "";
  placeholder = "";
  spellcheck = false;
  autocomplete = "";
  title = "";
  tabIndex = -1;
  inert = false;
  hidden = false;
  disabled = false;
  clientWidth = 0;
  clientHeight = 0;
  scrollTop = 0;
  scrollLeft = 0;
  private captured = new Set<number>();

  constructor(tag = "div") {
    this.tagName = tag.toUpperCase();
    const style: Record<string, unknown> = {
      setProperty: (name: string, value: string) => {
        style[name] = value;
      },
      removeProperty: (name: string) => {
        delete style[name];
      },
    };
    this.style = style as FakeElement["style"];
  }

  get textContent(): string {
    if (this.children.length === 0) return this.ownText;
    return this.ownText + this.children.map((child) => child.textContent).join("");
  }
  set textContent(value: string) {
    this.ownText = value === null || value === undefined ? "" : String(value);
    for (const child of [...this.children]) child.parentElement = null;
    this.children = [];
  }
  get className(): string {
    return [...this.classList.set].join(" ");
  }
  set className(value: string) {
    this.classList.set.clear();
    for (const token of String(value).split(/\s+/).filter(Boolean)) this.classList.add(token);
  }
  get id(): string {
    return this.getAttribute("id") ?? "";
  }
  set id(value: string) {
    this.setAttribute("id", value);
  }
  get parentNode(): FakeElement | null {
    return this.parentElement;
  }
  get firstChild(): FakeElement | null {
    return this.children[0] ?? null;
  }
  get firstElementChild(): FakeElement | null {
    return this.children[0] ?? null;
  }
  get lastElementChild(): FakeElement | null {
    return this.children.at(-1) ?? null;
  }
  get childElementCount(): number {
    return this.children.length;
  }
  get isConnected(): boolean {
    let cursor: FakeElement | null = this;
    while (cursor) {
      if (cursor === this.ownerDocument.documentElement) return true;
      cursor = cursor.parentElement;
    }
    return false;
  }

  setAttribute(name: string, value: string): void {
    this.attributes.set(name, String(value));
    if (name.startsWith("data-")) {
      const key = name.slice(5).replace(/-([a-z])/g, (_, ch: string) => ch.toUpperCase());
      this.dataset[key] = String(value);
    }
    if (name === "id") this.attributes.set("id", String(value));
  }
  getAttribute(name: string): string | null {
    if (this.attributes.has(name)) return this.attributes.get(name)!;
    if (name.startsWith("data-")) {
      const key = name.slice(5).replace(/-([a-z])/g, (_, ch: string) => ch.toUpperCase());
      if (Object.prototype.hasOwnProperty.call(this.dataset, key)) return this.dataset[key]!;
    }
    return null;
  }
  hasAttribute(name: string): boolean {
    return this.getAttribute(name) !== null;
  }
  removeAttribute(name: string): void {
    this.attributes.delete(name);
    if (name.startsWith("data-")) {
      const key = name.slice(5).replace(/-([a-z])/g, (_, ch: string) => ch.toUpperCase());
      delete this.dataset[key];
    }
  }
  toggleAttribute(name: string, force?: boolean): boolean {
    const want = force === undefined ? !this.hasAttribute(name) : force;
    if (want) this.setAttribute(name, "");
    else this.removeAttribute(name);
    return want;
  }

  addEventListener(type: string, listener: Listener, options?: boolean | { capture?: boolean }): void {
    void options;
    let set = this.listeners.get(type);
    if (!set) {
      set = new Set();
      this.listeners.set(type, set);
    }
    set.add(listener);
  }
  removeEventListener(type: string, listener: Listener, options?: boolean | { capture?: boolean }): void {
    void options;
    this.listeners.get(type)?.delete(listener);
  }
  listenerCount(type: string): number {
    return this.listeners.get(type)?.size ?? 0;
  }

  appendChild(child: FakeElement): FakeElement {
    if (child.parentElement) {
      const index = child.parentElement.children.indexOf(child);
      if (index >= 0) child.parentElement.children.splice(index, 1);
    }
    child.parentElement = this;
    this.children.push(child);
    return child;
  }
  append(...nodes: FakeElement[]): void {
    for (const node of nodes) this.appendChild(node);
  }
  insertBefore(child: FakeElement, reference: FakeElement | null): FakeElement {
    if (!reference) return this.appendChild(child);
    if (child.parentElement) {
      const old = child.parentElement.children.indexOf(child);
      if (old >= 0) child.parentElement.children.splice(old, 1);
    }
    const index = this.children.indexOf(reference);
    child.parentElement = this;
    if (index < 0) this.children.push(child);
    else this.children.splice(index, 0, child);
    return child;
  }
  remove(): void {
    const parent = this.parentElement;
    if (!parent || this.ownerDocument?.activeElement === this) {
      this.parentElement = null;
      return;
    }
    const index = parent.children.indexOf(this);
    if (index >= 0) parent.children.splice(index, 1);
    this.parentElement = null;
  }
  replaceChildren(...nodes: FakeElement[]): void {
    for (const child of [...this.children]) child.parentElement = null;
    this.children = [];
    for (const node of nodes) this.appendChild(node);
  }
  contains(node: unknown): boolean {
    if (!(node instanceof FakeElement)) return false;
    let cursor: FakeElement | null = node;
    while (cursor) {
      if (cursor === this) return true;
      cursor = cursor.parentElement;
    }
    return false;
  }

  private matchesCompound(compound: string): boolean {
    let rest = compound.trim();
    if (!rest) return false;
    const tag = /^[a-zA-Z][\w-]*/.exec(rest);
    if (tag) {
      if (this.tagName.toLowerCase() !== tag[0].toLowerCase()) return false;
      rest = rest.slice(tag[0].length);
    }
    for (const match of rest.matchAll(/\.([\w-]+)/g)) {
      if (!this.classList.contains(match[1]!)) return false;
    }
    for (const match of rest.matchAll(/#([\w-]+)/g)) {
      if (this.id !== match[1]) return false;
    }
    for (const match of rest.matchAll(/\[([^\]=]+)(?:=(?:"([^"]*)"|'([^']*)'|([^\]]*)))?\]/g)) {
      const name = match[1]!.trim();
      const wanted = match[2] ?? match[3] ?? match[4];
      if (wanted === undefined) {
        if (!this.hasAttribute(name)) return false;
      } else if (this.getAttribute(name) !== wanted) {
        return false;
      }
    }
    return true;
  }

  matches(selector: string): boolean {
    return selector.split(",").some((part) => {
      const trimmed = part.trim();
      if (!trimmed || trimmed.includes(">")) return false;
      const tokens = trimmed.split(/\s+/).filter(Boolean);
      if (tokens.length === 0) return false;
      if (!this.matchesCompound(tokens[tokens.length - 1]!)) return false;
      let cursor = this.parentElement;
      for (let i = tokens.length - 2; i >= 0; i -= 1) {
        const wanted = tokens[i]!;
        let matched = false;
        while (cursor) {
          if (cursor.matchesCompound(wanted)) {
            matched = true;
            cursor = cursor.parentElement;
            break;
          }
          cursor = cursor.parentElement;
        }
        if (!matched) return false;
      }
      return true;
    });
  }

  closest<T = HTMLElement>(selector: string): T | null {
    let cursor: FakeElement | null = this;
    while (cursor) {
      if (cursor.matches(selector)) return cursor as unknown as T;
      cursor = cursor.parentElement;
    }
    return null;
  }

  querySelectorAll<T = HTMLElement>(selector: string): T[] {
    const out: FakeElement[] = [];
    const visit = (node: FakeElement): void => {
      for (const child of node.children) {
        if (child.matches(selector)) out.push(child);
        visit(child);
      }
    };
    visit(this);
    return out as unknown as T[];
  }
  querySelector<T = HTMLElement>(selector: string): T | null {
    return this.querySelectorAll<T>(selector)[0] ?? null;
  }

  focus(): void {
    this.ownerDocument.activeElement = this;
  }
  blur(): void {
    if (this.ownerDocument.activeElement === this) this.ownerDocument.activeElement = null;
  }
  select(): void {}
  setPointerCapture(pointerId: number): void {
    this.captured.add(pointerId);
  }
  hasPointerCapture(pointerId: number): boolean {
    return this.captured.has(pointerId);
  }
  releasePointerCapture(pointerId: number): void {
    this.captured.delete(pointerId);
  }
}

class FakeWindow {
  listeners = new Map<string, Set<Listener>>();
  innerWidth = 1000;
  innerHeight = 800;
  document!: FakeDocument;
  matchMedia(query: string): { matches: boolean; media: string; addEventListener: () => void; removeEventListener: () => void } {
    void query;
    return { matches: false, media: query, addEventListener: () => undefined, removeEventListener: () => undefined };
  }
  addEventListener(type: string, listener: Listener, options?: boolean | { capture?: boolean }): void {
    void options;
    let set = this.listeners.get(type);
    if (!set) {
      set = new Set();
      this.listeners.set(type, set);
    }
    set.add(listener);
  }
  removeEventListener(type: string, listener: Listener, options?: boolean | { capture?: boolean }): void {
    void options;
    this.listeners.get(type)?.delete(listener);
  }
  listenerCount(type: string): number {
    return this.listeners.get(type)?.size ?? 0;
  }
  requestAnimationFrame(callback: (time: number) => void): number {
    return setTimeout(() => callback(0), 0) as unknown as number;
  }
  cancelAnimationFrame(id: number): void {
    clearTimeout(id as unknown as ReturnType<typeof setTimeout>);
  }
}

class FakeDocument {
  documentElement: FakeElement;
  body: FakeElement;
  head: FakeElement;
  activeElement: FakeElement | null = null;
  defaultView: FakeWindow;
  constructor(win: FakeWindow) {
    this.defaultView = win;
    this.documentElement = new FakeElement("html");
    this.documentElement.ownerDocument = this;
    this.head = new FakeElement("head");
    this.head.ownerDocument = this;
    this.head.parentElement = this.documentElement;
    this.documentElement.children.push(this.head);
    this.body = new FakeElement("body");
    this.body.ownerDocument = this;
    this.body.parentElement = this.documentElement;
    this.documentElement.children.push(this.body);
  }
  createElement(tag: string): FakeElement {
    const el = new FakeElement(tag);
    el.ownerDocument = this;
    return el;
  }
  getElementById(id: string): FakeElement | null {
    const visit = (node: FakeElement): FakeElement | null => {
      if (node.id === id) return node;
      for (const child of node.children) {
        const found = visit(child);
        if (found) return found;
      }
      return null;
    };
    return visit(this.documentElement);
  }
  addEventListener(): void {}
  removeEventListener(): void {}
}

class FakeResizeObserver {
  static instances: FakeResizeObserver[] = [];
  observed: FakeElement[] = [];
  disconnected = false;
  constructor(public callback: () => void) {
    FakeResizeObserver.instances.push(this);
  }
  observe(el: FakeElement): void {
    this.observed.push(el);
  }
  disconnect(): void {
    this.disconnected = true;
  }
}

function makeEvent(type: string, props: Record<string, unknown> = {}): FakeEvent {
  const event: FakeEvent = {
    type,
    ...props,
    preventDefault() {
      event.defaultPrevented = true;
    },
    stopPropagation() {
      event.propagationStopped = true;
    },
  };
  return event;
}

function fireOn(target: FakeElement, type: string, props: Record<string, unknown> = {}): FakeEvent {
  const event = makeEvent(type, props);
  event.target = target;
  let cursor: FakeElement | null = target;
  while (cursor) {
    event.currentTarget = cursor;
    const set = cursor.listeners.get(type);
    if (set) {
      for (const listener of [...set]) {
        if (event.propagationStopped) break;
        if (typeof listener === "function") listener(event as unknown as Event);
        else listener.handleEvent(event as unknown as Event);
      }
    }
    if (event.propagationStopped || props.bubbles === false) break;
    cursor = cursor.parentElement;
  }
  return event;
}

function fireWindow(win: FakeWindow, type: string, props: Record<string, unknown> = {}): FakeEvent {
  const event = makeEvent(type, props);
  const set = win.listeners.get(type);
  if (set) {
    for (const listener of [...set]) {
      if (typeof listener === "function") listener(event as unknown as Event);
      else listener.handleEvent(event as unknown as Event);
    }
  }
  return event;
}

interface Env {
  win: FakeWindow;
  doc: FakeDocument;
  container: FakeElement;
  restore: () => void;
}

function setupEnv(width = 800, height = 600): Env {
  const win = new FakeWindow();
  const doc = new FakeDocument(win);
  win.document = doc;
  const container = doc.createElement("div");
  container.clientWidth = width;
  container.clientHeight = height;
  doc.body.appendChild(container);
  const g = globalThis as Record<string, unknown>;
  const previous = {
    window: g.window,
    document: g.document,
    ResizeObserver: g.ResizeObserver,
  };
  g.window = win;
  g.document = doc;
  g.ResizeObserver = FakeResizeObserver;
  FakeResizeObserver.instances = [];
  return {
    win,
    doc,
    container,
    restore: () => {
      g.window = previous.window;
      g.document = previous.document;
      g.ResizeObserver = previous.ResizeObserver;
    },
  };
}

function asElement<T = FakeElement>(value: unknown): T {
  return value as unknown as T;
}

function pushCommands(
  sink: StackCommand[],
  command: StackCommand | readonly StackCommand[],
): void {
  if (Array.isArray(command)) sink.push(...(command as readonly StackCommand[]));
  else sink.push(command as StackCommand);
}

function makeBaseDoc(): LayoutDoc {
  return createStackLayout({
    activeLayerId: "L1",
    layers: [
      {
        id: "L1",
        name: "Base",
        activePaneId: "p1",
        world: { x: 10, y: 20 },
        root: {
          kind: "stack",
          id: "s1",
          label: "Root Stack",
          items: [
            {
              id: "i1",
              name: "One",
              world: { x: 5, y: 6 },
              node: { kind: "pane", id: "p1", title: "P1" },
            },
            {
              id: "i2",
              name: "Pinned",
              follow: false,
              world: { x: 15, y: 25 },
              opacity: 0.7,
              pointerEvents: "none",
              node: { kind: "pane", id: "p2", title: "P2" },
            },
            {
              id: "i3",
              name: "Hidden",
              visible: false,
              node: { kind: "pane", id: "p3", title: "P3" },
            },
            {
              id: "i4",
              name: "Item Window",
              window: { width: 220, height: 140 },
              node: { kind: "pane", id: "p4", title: "P4" },
            },
          ],
        },
      },
      {
        id: "L2",
        name: "Through",
        opacity: 0.5,
        pointerEvents: "none",
        root: { kind: "pane", id: "p5", title: "P5" },
      },
      {
        id: "L3",
        name: "Hidden Layer",
        visible: false,
        root: { kind: "pane", id: "p6", title: "P6" },
      },
    ],
  });
}

function makeWindowDoc(
  windowState?: "minimized" | "maximized",
  activeLayerId = "W",
): LayoutDoc {
  return createStackLayout({
    activeLayerId,
    layers: [
      {
        id: "B",
        name: "Base",
        root: { kind: "pane", id: "pb", title: "Base Pane" },
      },
      {
        id: "W",
        name: "Float",
        world: { x: 40, y: 30 },
        window: {
          width: 400,
          height: 300,
          ...(windowState !== undefined ? { state: windowState } : {}),
        },
        root: { kind: "pane", id: "pw", title: "Window Pane" },
      },
    ],
  });
}

describe("@addonrpc/layer-layout dom mountStage", () => {
  test("renders layers, z-stack, hidden DOM/inert, pointer-through, StackNode items and follow pinning", () => {
    const env = setupEnv();
    try {
      const doc = makeBaseDoc();
      const handle = mountStage(asElement<HTMLElement>(env.container), doc);
      expect(env.container.classList.contains("nl-root")).toBe(true);
      expect(env.container.querySelector(".nl-background")).not.toBeNull();
      expect(env.container.querySelector(".nl-canvas")).not.toBeNull();
      const styleEl = env.doc.getElementById("niri-layout-stage-styles");
      expect(styleEl).not.toBeNull();
      expect(styleEl!.textContent).toBe(STAGE_STYLES);

      const layerEls = env.container
        .querySelectorAll(".nl-layer")
        .map((el) => asElement(el).getAttribute("data-layer-id"));
      expect(layerEls).toEqual(["L1", "L2", "L3"]);
      const l1 = asElement(handle.getLayerElement("L1"));
      const l2 = asElement(handle.getLayerElement("L2"));
      const l3 = asElement(handle.getLayerElement("L3"));
      expect(l1.style.zIndex).toBe("1");
      expect(l2.style.zIndex).toBe("2");
      expect(l3.style.zIndex).toBe("3");
      expect(l1.classList.contains("is-active")).toBe(true);
      expect(l1.dataset.layerName).toBe("Base");
      expect(l2.dataset.layerPointerEvents).toBe("none");
      expect(l2.dataset.layerOpacity).toBe("0.5");
      expect(l2.style.opacity).toBe("0.5");
      expect(l3.dataset.layerHidden).toBe("true");
      expect(l3.classList.contains("is-layer-hidden")).toBe(true);
      expect(l3.hasAttribute("inert")).toBe(true);
      expect(l3.getAttribute("aria-hidden")).toBe("true");
      expect(l3.style.left).toBe("0px");

      // Hidden layer keeps DOM; unhide clears hidden/inert without recreating.
      const p6El = asElement(handle.getPaneElement("p6"));
      const next = applyStackCommand(doc, {
        type: "setLayerVisible",
        layerId: "L3",
        visible: true,
      });
      handle.update(next);
      expect(handle.getPaneElement("p6")).toBe(p6El as unknown as HTMLElement);
      expect(l3.dataset.layerHidden).toBeUndefined();
      expect(l3.classList.contains("is-layer-hidden")).toBe(false);
      expect(l3.hasAttribute("inert")).toBe(false);
      expect(l3.getAttribute("aria-hidden")).toBe("false");

      // StackNode nested rendering with item properties.
      const stackEl = l1.querySelector(".nl-stack");
      expect(stackEl).not.toBeNull();
      expect(stackEl!.getAttribute("data-node-id")).toBe("s1");
      const items = l1.querySelectorAll(".nl-stack-item");
      expect(items).toHaveLength(4);
      const item1 = asElement(l1.querySelector('[data-stack-item-id="i1"]'));
      expect(item1.style.left).toBe("5px");
      expect(item1.style.top).toBe("6px");
      expect(item1.style.zIndex).toBe("1");
      const p1 = asElement(handle.getPaneElement("p1"));
      expect(p1.classList.contains("nl-stage-pane")).toBe(true);
      expect(p1.classList.contains("is-active")).toBe(true);
      expect(p1.parentElement).toBe(item1);
      expect(p1.querySelector(".nl-stage-pane-title")?.textContent).toBe("P1");

      const item2 = asElement(l1.querySelector('[data-stack-item-id="i2"]'));
      expect(item2.dataset.stackFollow).toBe("false");
      expect(item2.classList.contains("is-layer-pinned")).toBe(true);
      expect(item2.dataset.layerPointerEvents).toBe("none");
      expect(item2.style.opacity).toBe("0.7");
      expect(item2.hasAttribute("inert")).toBe(true);
      // root layer world (10,20) vs camera (0,0): pinned item counter-offset.
      expect(item2.style.transform).toBe("translate3d(-10px, -20px, 0)");

      const item3 = asElement(l1.querySelector('[data-stack-item-id="i3"]'));
      expect(item3.dataset.layerHidden).toBe("true");
      expect(item3.hasAttribute("inert")).toBe(true);

      const item4 = asElement(l1.querySelector('[data-stack-item-id="i4"]'));
      expect(item4.classList.contains("is-window")).toBe(true);
      expect(item4.dataset.layerWindow).toBe("true");
      expect(item4.dataset.windowState).toBe("normal");
      expect(item4.style.width).toBe("220px");
      expect(item4.style.height).toBe("140px");
      expect(item4.querySelector(".nl-window-bar")).not.toBeNull();
      expect(item4.querySelector(".nl-window-body")).not.toBeNull();

      // Camera movement updates canvas transform + pinned stack item.
      handle.controls.setCamera({ x: 30, y: 40 });
      expect(handle.controls.getCamera()).toEqual({ x: 30, y: 40 });
      const canvas = asElement(env.container.querySelector(".nl-canvas"));
      expect(canvas.style.transform).toBe("translate3d(-30px, -40px, 0)");
      expect(item2.style.transform).toBe("translate3d(20px, 20px, 0)");

      handle.destroy();
      expect(env.container.children).toHaveLength(0);
      expect(env.container.classList.contains("nl-root")).toBe(false);
      expect(FakeResizeObserver.instances[0]?.disconnected).toBe(true);
    } finally {
      env.restore();
    }
  });

  test("renderPane hook supports returned DOM/cleanup, re-mount cleanup, renderBackground and destroy cleanup", () => {
    const env = setupEnv();
    try {
      const calls: string[] = [];
      const cleanups: string[] = [];
      let backgroundCalls = 0;
      let backgroundCleanup = 0;
      const doc = createStackLayout({
        activeLayerId: "L1",
        layers: [
          {
            id: "L1",
            root: {
              kind: "stack",
              id: "s1",
              items: [
                { id: "i1", node: { kind: "pane", id: "p1", title: "P1" } },
                { id: "i2", node: { kind: "pane", id: "p2", title: "P2" } },
                { id: "i3", node: { kind: "pane", id: "p3", title: "P3" } },
              ],
            },
          },
        ],
      });
      const handle = mountStage(asElement<HTMLElement>(env.container), doc, {
        styleNonce: "test-nonce",
        theme: "warm",
        density: "compact",
        renderBackground(slot, context) {
          backgroundCalls += 1;
          expect(context.root).toBe(asElement(env.container));
          const bg = env.doc.createElement("div");
          bg.className = "bg-marker";
          slot.appendChild(bg as unknown as Node);
          return () => {
            backgroundCleanup += 1;
          };
        },
        renderPane(pane, context) {
          calls.push(pane.id);
          expect(context.pane).toBe(pane);
          expect(context.paneId).toBe(pane.id);
          expect(context.layerId).toBe("L1");
          expect(context.layer.id).toBe("L1");
          expect(context.element).toBe(context.root);
          expect(context.slot).toBe(context.body);
          if (pane.id === "p1") {
            const node = env.doc.createElement("div");
            node.className = "custom-p1";
            node.textContent = "P1 CONTENT";
            return asElement<HTMLElement>(node);
          }
          if (pane.id === "p2") {
            context.body.textContent = "P2 CONTENT";
            return () => {
              cleanups.push(pane.id);
            };
          }
          const node = env.doc.createElement("div");
          node.className = "custom-p3";
          context.body.appendChild(node as unknown as Node);
          return () => {
            cleanups.push(pane.id);
          };
        },
      });
      expect(backgroundCalls).toBe(1);
      expect(calls).toEqual(["p1", "p2", "p3"]);
      expect(env.doc.getElementById("niri-layout-styles" as string)).toBeNull();
      const styleEl = env.doc.getElementById("niri-layout-stage-styles");
      expect(styleEl?.getAttribute("nonce")).toBe("test-nonce");
      expect(env.container.dataset.theme).toBe("warm");
      expect(env.container.dataset.density).toBe("compact");
      expect(env.doc.getElementById("niri-layout-stage-styles")?.textContent).toContain(
        "--layout-bg:",
      );
      expect(
        asElement(handle.getPaneElement("p1")).querySelector(".nl-stage-pane-body .custom-p1"),
      ).not.toBeNull();
      expect(handle.getPaneElement("p2")?.querySelector(".nl-stage-pane-body")?.textContent).toBe(
        "P2 CONTENT",
      );

      // Removing item i2 disposes pane p2 and calls its cleanup.
      const withoutP2 = applyStackCommand(doc, {
        type: "removeStackItem",
        stackId: "s1",
        itemId: "i2",
      });
      handle.update(withoutP2);
      expect(cleanups).toEqual(["p2"]);
      expect(handle.getPaneElement("p2")).toBeNull();

      handle.controls.setTheme("night");
      expect(handle.controls.themeMode).toBe("night");
      expect(handle.controls.theme).toBe("night");
      expect(env.container.dataset.theme).toBe("night");
      handle.controls.setDensity("touch");
      expect(handle.controls.densityMode).toBe("touch");
      expect(handle.controls.density).toBe("touch");
      expect(env.container.dataset.density).toBe("touch");

      handle.destroy();
      expect(cleanups).toEqual(["p2", "p3"]);
      expect(backgroundCleanup).toBe(1);
    } finally {
      env.restore();
    }
  });

  test("camera bounds, pan/set/fit/reveal and Alt+middle panning with cancellation", () => {
    const env = setupEnv();
    try {
      const doc = createStackLayout({
        activeLayerId: "L1",
        layers: [
          {
            id: "L1",
            name: "Canvas",
            world: { x: 100, y: 200 },
            root: { kind: "pane", id: "p1" },
          },
          {
            id: "L2",
            name: "Window",
            world: { x: 500, y: 400 },
            window: { width: 300, height: 200 },
            root: { kind: "pane", id: "p2" },
          },
        ],
      });
      const handle = mountStage(asElement<HTMLElement>(env.container), doc);
      expect(handle.controls.getCamera()).toEqual({ x: 0, y: 0 });
      const bounds = handle.controls.getCanvasBounds();
      expect(bounds).toEqual({ left: 100, top: 200, right: 900, bottom: 800 });
      // Returned bounds are copies.
      bounds!.left = -999;
      expect(handle.controls.getCanvasBounds()!.left).toBe(100);

      handle.controls.panCamera(50, 60);
      expect(handle.controls.getCamera()).toEqual({ x: 50, y: 60 });
      handle.controls.setCamera({ x: 5000, y: -5000 });
      expect(handle.controls.getCamera()).toEqual({ x: 900, y: -400 });
      handle.controls.fitCamera();
      expect(handle.controls.getCamera()).toEqual({ x: 100, y: 200 });
      expect(handle.controls.getViewport?.()).toEqual({ width: 800, height: 600 });

      // revealLayer moves only when the layer frame is not fully visible.
      handle.controls.setCamera({ x: 100, y: 200 });
      handle.controls.revealLayer("L1");
      expect(handle.controls.getCamera()).toEqual({ x: 100, y: 200 });
      handle.controls.setCamera({ x: -700, y: -400 });
      handle.controls.revealLayer("L2");
      expect(handle.controls.getCamera()).toEqual({ x: 250, y: 200 });
      handle.controls.revealLayer("missing");
      expect(handle.controls.getCamera()).toEqual({ x: 250, y: 200 });

      // Alt+middle pans the infinite canvas and clamps to content bounds.
      const down = fireOn(env.container, "pointerdown", {
        button: 1,
        altKey: true,
        clientX: 100,
        clientY: 100,
        pointerId: 7,
        target: env.container,
      });
      expect(down.defaultPrevented).toBe(true);
      expect(env.container.dataset.canvasPanning).toBe("true");
      fireWindow(env.win, "pointermove", {
        clientX: 130,
        clientY: 120,
        pointerId: 7,
      });
      expect(handle.controls.getCamera()).toEqual({ x: 220, y: 180 });
      fireWindow(env.win, "pointerup", { pointerId: 7 });
      expect(env.container.dataset.canvasPanning).toBeUndefined();
      expect(handle.controls.getCamera()).toEqual({ x: 220, y: 180 });

      // Escape / pointercancel / blur clean up the pan state.
      fireOn(env.container, "pointerdown", {
        button: 1,
        altKey: true,
        clientX: 100,
        clientY: 100,
        pointerId: 8,
      });
      expect(env.container.dataset.canvasPanning).toBe("true");
      fireWindow(env.win, "keydown", { key: "Escape" });
      expect(env.container.dataset.canvasPanning).toBeUndefined();

      fireOn(env.container, "pointerdown", {
        button: 1,
        altKey: true,
        clientX: 100,
        clientY: 100,
        pointerId: 9,
      });
      fireWindow(env.win, "pointercancel", { pointerId: 9 });
      expect(env.container.dataset.canvasPanning).toBeUndefined();

      fireOn(env.container, "pointerdown", {
        button: 1,
        altKey: true,
        clientX: 100,
        clientY: 100,
        pointerId: 10,
      });
      fireWindow(env.win, "blur", {});
      expect(env.container.dataset.canvasPanning).toBeUndefined();

      handle.destroy();
    } finally {
      env.restore();
    }
  });

  test("floating window layer renders bar/handles, drags/resizes with single commits, cancels and min/max", () => {
    const env = setupEnv();
    try {
      const commands: StackCommand[] = [];
      let doc = makeWindowDoc();
      const handle: StageHandle = mountStage(asElement<HTMLElement>(env.container), doc, {
        onCommand: (command) => pushCommands(commands, command),
      });
      let layerEl = asElement<FakeElement>(handle.getLayerElement("W"));
      expect(layerEl.classList.contains("is-window")).toBe(true);
      expect(layerEl.dataset.layerWindow).toBe("true");
      expect(layerEl.dataset.windowState).toBe("normal");
      expect(layerEl.style.left).toBe("40px");
      expect(layerEl.style.top).toBe("30px");
      expect(layerEl.style.width).toBe("400px");
      expect(layerEl.style.height).toBe("300px");
      const track = asElement(layerEl.querySelector(".nl-layer-track"));
      expect(track.style.width).toBe("400px");
      expect(track.style.height).toBe("300px");
      const bar = asElement(layerEl.querySelector(".nl-window-bar"));
      expect(bar.querySelector(".nl-window-title")?.textContent).toBe("Float");
      expect(layerEl.querySelector(".nl-window-body")).not.toBeNull();
      const handles = layerEl.querySelectorAll(".nl-window-resize");
      expect(handles.map((item) => asElement(item).getAttribute("data-window-resize"))).toEqual([
        "e",
        "s",
        "se",
      ]);

      // Drag bar: preview, single setLayerWorld on release, style restored.
      const down = fireOn(bar, "pointerdown", {
        button: 0,
        clientX: 100,
        clientY: 60,
        pointerId: 1,
      });
      expect(down.defaultPrevented).toBe(true);
      expect(env.container.dataset.windowDrag).toBe("true");
      fireWindow(env.win, "pointermove", { clientX: 130, clientY: 80, pointerId: 1 });
      expect(layerEl.style.left).toBe("70px");
      expect(layerEl.style.top).toBe("50px");
      fireWindow(env.win, "pointerup", { pointerId: 1 });
      expect(env.container.dataset.windowDrag).toBeUndefined();
      expect(layerEl.style.left).toBe("40px");
      expect(layerEl.style.top).toBe("30px");
      expect(commands).toEqual([
        { type: "setLayerWorld", layerId: "W", world: { x: 70, y: 50 } },
      ]);
      doc = applyStackCommands(doc, commands);
      handle.update(doc);
      layerEl = asElement(handle.getLayerElement("W"));
      expect(layerEl.style.left).toBe("70px");
      expect(layerEl.style.top).toBe("50px");

      // pointercancel restores without committing.
      fireOn(bar, "pointerdown", { button: 0, clientX: 200, clientY: 200, pointerId: 2 });
      fireWindow(env.win, "pointermove", { clientX: 220, clientY: 230, pointerId: 2 });
      expect(layerEl.style.left).toBe("90px");
      fireWindow(env.win, "pointercancel", { pointerId: 2 });
      expect(layerEl.style.left).toBe("70px");
      expect(commands).toHaveLength(1);

      // A non-active window requests focusLayer when dragging starts.
      const inactive = applyStackCommand(doc, { type: "focusLayer", layerId: "B" });
      handle.update(inactive);
      doc = inactive;
      fireOn(bar, "pointerdown", { button: 0, clientX: 200, clientY: 200, pointerId: 3 });
      expect(commands.at(-1)).toEqual({ type: "focusLayer", layerId: "W" });
      fireWindow(env.win, "pointerup", { pointerId: 3 });
      // Re-activate W for resize tests.
      doc = applyStackCommand(doc, { type: "focusLayer", layerId: "W" });
      handle.update(doc);
      layerEl = asElement(handle.getLayerElement("W"));
      const activeBar = asElement(layerEl.querySelector(".nl-window-bar"));
      const activeHandles = layerEl.querySelectorAll(".nl-window-resize");
      const handleE = asElement(activeHandles[0]);

      // Resize e previews width and commits once.
      const beforeResize = commands.length;
      fireOn(handleE, "pointerdown", { button: 0, clientX: 300, clientY: 150, pointerId: 4 });
      fireWindow(env.win, "pointermove", { clientX: 330, clientY: 150, pointerId: 4 });
      expect(layerEl.style.width).toBe("430px");
      expect(layerEl.style.height).toBe("300px");
      expect(track.style.width).toBe("430px");
      fireWindow(env.win, "pointerup", { pointerId: 4 });
      expect(layerEl.style.width).toBe("400px");
      expect(commands.slice(beforeResize)).toEqual([
        { type: "setLayerWindow", layerId: "W", window: { width: 430, height: 300 } },
      ]);
      doc = applyStackCommands(doc, commands.slice(beforeResize));
      handle.update(doc);
      layerEl = asElement(handle.getLayerElement("W"));

      // Clamp to min window size during preview and commit clamped value.
      const resizeHandles = layerEl.querySelectorAll(".nl-window-resize");
      const se = asElement(resizeHandles[2]);
      const beforeClamp = commands.length;
      fireOn(se, "pointerdown", { button: 0, clientX: 400, clientY: 300, pointerId: 5 });
      fireWindow(env.win, "pointermove", { clientX: -200, clientY: -200, pointerId: 5 });
      expect(layerEl.style.width).toBe("160px");
      expect(layerEl.style.height).toBe("120px");
      fireWindow(env.win, "pointerup", { pointerId: 5 });
      expect(commands.slice(beforeClamp)).toEqual([
        { type: "setLayerWindow", layerId: "W", window: { width: 160, height: 120 } },
      ]);

      // Maximized pins to visual viewport and tracks camera; minimized hides/inerts but keeps DOM.
      doc = applyStackCommand(doc, {
        type: "setLayerWindowState",
        layerId: "W",
        state: "maximized",
      });
      handle.update(doc);
      layerEl = asElement(handle.getLayerElement("W"));
      expect(layerEl.dataset.windowState).toBe("maximized");
      expect(layerEl.style.width).toBe("800px");
      expect(layerEl.style.height).toBe("600px");
      handle.controls.setCamera({ x: 40, y: -25 });
      expect(layerEl.style.left).toBe("40px");
      expect(layerEl.style.top).toBe("-25px");
      expect((layerEl.querySelector(".nl-layer-track") as FakeElement).style.width).toBe("800px");
      doc = applyStackCommand(doc, {
        type: "setLayerWindowState",
        layerId: "W",
        state: "minimized",
      });
      handle.update(doc);
      layerEl = asElement(handle.getLayerElement("W"));
      expect(layerEl.dataset.windowState).toBe("minimized");
      expect(layerEl.dataset.layerMinimized).toBe("true");
      expect(layerEl.classList.contains("is-layer-minimized")).toBe(true);
      expect(layerEl.dataset.layerHidden).toBeUndefined();
      expect(layerEl.hasAttribute("inert")).toBe(true);
      expect(layerEl.getAttribute("aria-hidden")).toBe("true");
      expect(layerEl.parentElement).not.toBeNull();
      void activeBar;

      handle.destroy();
    } finally {
      env.restore();
    }
  });

  test("pane clicks emit focusLayer/focusPane commands", () => {
    const env = setupEnv();
    try {
      const commands: StackCommand[] = [];
      const doc = createStackLayout({
        activeLayerId: "L1",
        layers: [
          {
            id: "L1",
            activePaneId: "p1",
            root: {
              kind: "stack",
              id: "s1",
              items: [
                { id: "i1", node: { kind: "pane", id: "p1" } },
                { id: "i2", node: { kind: "pane", id: "p2" } },
              ],
            },
          },
          {
            id: "L2",
            root: { kind: "stack", id: "s2", items: [{ id: "i3", node: { kind: "pane", id: "p3" } }] },
          },
        ],
      });
      const handle = mountStage(asElement<HTMLElement>(env.container), doc, {
        onCommand: (command) => pushCommands(commands, command),
      });
      const p2 = asElement(handle.getPaneElement("p2"));
      fireOn(p2, "click");
      expect(commands).toEqual([{ type: "focusPane", paneId: "p2" }]);
      const p3 = asElement(handle.getPaneElement("p3"));
      fireOn(p3, "click");
      expect(commands).toEqual([
        { type: "focusPane", paneId: "p2" },
        { type: "focusLayer", layerId: "L2" },
      ]);
      handle.destroy();
    } finally {
      env.restore();
    }
  });
});

describe("@addonrpc/layer-layout dom createCanvasCameraController", () => {
  test("clamp, immediate moves, pan, transform writes and world coordinates", () => {
    const env = setupEnv();
    try {
      const canvasSlot = env.doc.createElement("div");
      env.container.appendChild(canvasSlot);
      (
        env.container as unknown as {
          getBoundingClientRect?: () => { left: number; top: number };
        }
      ).getBoundingClientRect = () => ({ left: 10, top: 20 });
      const changes: Array<{ x: number; y: number }> = [];
      const controller = createCanvasCameraController({
        canvasSlot: asElement<HTMLElement>(canvasSlot),
        container: asElement<HTMLElement>(env.container),
        getViewport: () => ({ width: 800, height: 600 }),
        getCanvasBounds: () => ({ left: 100, top: 200, right: 900, bottom: 800 }),
        onCameraChange: (camera) => changes.push(camera),
      });
      expect(controller.getCamera()).toEqual({ x: 0, y: 0 });
      expect(controller.clampToBounds({ x: 5000, y: -5000 })).toEqual({ x: 900, y: -400 });
      controller.setImmediate({ x: 5000, y: -5000 });
      expect(controller.getCamera()).toEqual({ x: 900, y: -400 });
      expect(canvasSlot.style.transform).toBe("translate3d(-900px, 400px, 0)");
      expect(changes).toEqual([{ x: 900, y: -400 }]);

      controller.setImmediate({ x: 0, y: 0 });
      controller.panBy(50, 60, { animate: false });
      expect(controller.getCamera()).toEqual({ x: 50, y: 60 });
      controller.panBy(-5000, 5000, { animate: false });
      expect(controller.getCamera()).toEqual({ x: -700, y: 800 });

      controller.writeTransform(asElement<HTMLElement>(canvasSlot), true);
      expect(canvasSlot.style.transform).toBe("none");
      controller.writeTransform(asElement<HTMLElement>(canvasSlot), false);
      expect(canvasSlot.style.transform).toBe("translate3d(700px, -800px, 0)");
      expect(controller.toWorld(110, 220)).toEqual({ x: -600, y: 1000 });
      controller.destroy();
    } finally {
      env.restore();
    }
  });

  test("animateTo, cancelAnimation, centerOnRect, focusLayer and destroy", () => {
    const env = setupEnv();
    try {
      const canvasSlot = env.doc.createElement("div");
      env.container.appendChild(canvasSlot);
      const frames: Array<(time: number) => void> = [];
      const cancelled: number[] = [];
      let nextId = 0;
      let now = 0;
      env.win.requestAnimationFrame = (callback: (time: number) => void): number => {
        nextId += 1;
        frames.push(callback);
        return nextId;
      };
      env.win.cancelAnimationFrame = (id: number): void => {
        cancelled.push(id);
      };
      const doc = createStackLayout({
        layers: [
          {
            id: "L",
            world: { x: 500, y: 400 },
            root: { kind: "pane", id: "p1" },
          },
        ],
      });
      const changes: Array<{ x: number; y: number }> = [];
      const controller = createCanvasCameraController({
        canvasSlot: asElement<HTMLElement>(canvasSlot),
        getViewport: () => ({ width: 800, height: 600 }),
        getCanvasBounds: () => ({ left: 100, top: 200, right: 900, bottom: 800 }),
        getLayer: (layerId) => doc.layers.find((layer) => layer.id === layerId) ?? null,
        onCameraChange: (camera) => changes.push(camera),
        clock: () => now,
        getAnimationConfig: () => ({ enabled: true, duration: 100, easing: "linear" }),
      });

      controller.animateTo({ x: 150, y: 250 }, { animate: true });
      expect(frames).toHaveLength(1);
      frames.shift()!(50);
      expect(controller.getCamera()).toEqual({ x: 75, y: 125 });
      expect(frames).toHaveLength(1);
      controller.cancelAnimation();
      expect(cancelled).toEqual([2]);
      frames.shift()!(100);
      expect(controller.getCamera()).toEqual({ x: 75, y: 125 });

      frames.length = 0;
      now = 1000;
      controller.animateTo({ x: 150, y: 250 }, { animate: true, duration: 100, easing: "linear" });
      frames.shift()!(1100);
      expect(controller.getCamera()).toEqual({ x: 150, y: 250 });
      expect(frames).toHaveLength(0);

      controller.centerOnRect(
        { x: 300, y: 300, width: 200, height: 100 },
        { animate: false },
      );
      expect(controller.getCamera()).toEqual({ x: 0, y: 50 });

      controller.focusLayer("L", { animate: false });
      expect(controller.getCamera()).toEqual({ x: 500, y: 400 });
      controller.focusLayer("missing", { animate: false });
      expect(controller.getCamera()).toEqual({ x: 500, y: 400 });

      frames.length = 0;
      controller.animateTo({ x: 0, y: 0 }, { animate: true });
      expect(frames).toHaveLength(1);
      controller.destroy();
      expect(cancelled.length).toBeGreaterThan(0);
      frames.shift()!(2000);
      expect(controller.getCamera()).toEqual({ x: 500, y: 400 });
      controller.setImmediate({ x: 10, y: 20 });
      expect(controller.getCamera()).toEqual({ x: 500, y: 400 });
      expect(changes.length).toBeGreaterThan(0);
    } finally {
      env.restore();
    }
  });
});

describe("@addonrpc/layer-layout dom mountStackLayerManager", () => {
  function makeManagerDoc(): LayoutDoc {
    return createStackLayout({
      activeLayerId: "L2",
      layers: [
        {
          id: "L1",
          name: "Alpha",
          root: {
            kind: "stack",
            id: "s1",
            items: [{ id: "i1", name: "PanelItem", node: { kind: "pane", id: "p1", title: "PanelTarget" } }],
          },
        },
        {
          id: "L2",
          name: "Beta",
          root: {
            kind: "stack",
            id: "s2",
            items: [{ id: "i2", name: "BetaItem", node: { kind: "pane", id: "p2", title: "BetaPane" } }],
          },
        },
      ],
    });
  }

  test("renders rows/tree, toggles visibility/lock, creates/duplicates/deletes, renames, searches and destroys", () => {
    const env = setupEnv();
    try {
      let doc = makeManagerDoc();
      const commands: StackCommand[] = [];
      const selected: string[] = [];
      let handle: ReturnType<typeof mountStackLayerManager>;
      handle = mountStackLayerManager(asElement<HTMLElement>(env.container), {
        getDoc: () => doc,
        commit: (list) => {
          commands.push(...list);
          doc = applyStackCommands(doc, list);
        },
        onSelectLayer: (layerId) => selected.push(layerId),
      });
      expect(env.container.classList.contains("stack-layer-manager")).toBe(true);
      const search = asElement<HTMLInputElement>(env.container.querySelector("[data-layers-search]"));
      expect(search).not.toBeNull();
      const layerRows = env.container.querySelectorAll(".stack-layer-row[data-layer-id]");
      expect(layerRows.map((row) => asElement(row).dataset.layerId)).toEqual(["L2", "L1"]);
      // Stack-root layers auto-expand to show stack/items.
      expect(env.container.querySelector('[data-stack-id="s2"]')).not.toBeNull();
      expect(env.container.querySelector('[data-stack-item-id="i2"]')).not.toBeNull();
      expect(env.container.textContent).toContain("PanelItem");
      expect(env.container.textContent).toContain("BetaPane");

      const l2Row = env.container.querySelector('[data-layer-id="L2"]') as FakeElement;
      const l2Eye = l2Row.querySelector('[data-layer-action="visibility"]') as FakeElement;
      fireOn(l2Eye, "click");
      expect(commands.at(-1)).toEqual({ type: "setLayerVisible", layerId: "L2", visible: false });
      expect(doc.layers.find((layer) => layer.id === "L2")?.visible).toBe(false);
      const l2RowHidden = env.container.querySelector('[data-layer-id="L2"]') as FakeElement;
      fireOn(l2RowHidden.querySelector('[data-layer-action="visibility"]') as FakeElement, "click");
      expect(doc.layers.find((layer) => layer.id === "L2")?.visible).toBeUndefined();

      const l2RowLock = env.container.querySelector('[data-layer-id="L2"]') as FakeElement;
      fireOn(l2RowLock.querySelector('[data-layer-action="lock"]') as FakeElement, "click");
      expect(commands.at(-1)).toEqual({
        type: "setLayerPointerEvents",
        layerId: "L2",
        pointerEvents: "none",
      });
      expect(doc.layers.find((layer) => layer.id === "L2")?.pointerEvents).toBe("none");
      const l2RowUnlock = env.container.querySelector('[data-layer-id="L2"]') as FakeElement;
      fireOn(l2RowUnlock.querySelector('[data-layer-action="lock"]') as FakeElement, "click");
      expect(doc.layers.find((layer) => layer.id === "L2")?.pointerEvents).toBeUndefined();

      // Select/activate L2 (L1 became active when L2 was locked) and rename L1 inline.
      const l2Name = asElement(
        env.container.querySelector('[data-layer-id="L2"] .stack-layer-name'),
      );
      fireOn(l2Name, "click");
      expect(selected.at(-1)).toBe("L2");
      expect(commands.at(-1)).toEqual({ type: "focusLayer", layerId: "L2" });

      const l1Row = env.container.querySelector('[data-layer-id="L1"]') as FakeElement;
      const l1Name = l1Row.querySelector(".stack-layer-name") as FakeElement;
      fireOn(l1Name, "click");
      expect(selected.at(-1)).toBe("L1");
      expect(commands.at(-1)).toEqual({ type: "focusLayer", layerId: "L1" });
      expect(doc.activeLayerId).toBe("L1");
      const l1RowAgain = env.container.querySelector('[data-layer-id="L1"]') as FakeElement;
      fireOn(l1RowAgain.querySelector(".stack-layer-name") as FakeElement, "dblclick");
      const renameInput = env.container.querySelector(
        ".stack-layer-rename-input",
      ) as FakeElement;
      expect(renameInput).not.toBeNull();
      renameInput.value = "Renamed Alpha";
      fireOn(renameInput, "keydown", { key: "Enter" });
      expect(commands.at(-1)).toEqual({
        type: "setLayerName",
        layerId: "L1",
        name: "Renamed Alpha",
      });
      expect(doc.layers.find((layer) => layer.id === "L1")?.name).toBe("Renamed Alpha");
      expect(env.container.textContent).toContain("Renamed Alpha");

      // Escape cancels rename.
      const l1RowCancel = env.container.querySelector('[data-layer-id="L1"]') as FakeElement;
      fireOn(l1RowCancel.querySelector(".stack-layer-name") as FakeElement, "dblclick");
      const cancelInput = env.container.querySelector(".stack-layer-rename-input") as FakeElement;
      cancelInput.value = "Should Not Commit";
      const beforeCancel = commands.length;
      fireOn(cancelInput, "keydown", { key: "Escape" });
      expect(commands).toHaveLength(beforeCancel);
      expect(doc.layers.find((layer) => layer.id === "L1")?.name).toBe("Renamed Alpha");

      // New layer (selected automatically) / duplicate / delete.
      const beforeNew = doc.layers.length;
      fireOn(env.container.querySelector('[data-layer-action="new"]') as FakeElement, "click");
      expect(commands.at(-1)?.type).toBe("insertLayer");
      expect(doc.layers).toHaveLength(beforeNew + 1);
      expect(selected).toHaveLength(3);
      const createdId = selected.at(-1)!;
      expect(doc.layers.some((layer) => layer.id === createdId)).toBe(true);

      const beforeDup = doc.layers.length;
      fireOn(env.container.querySelector('[data-layer-action="duplicate"]') as FakeElement, "click");
      expect(commands.at(-1)?.type).toBe("insertLayer");
      expect(doc.layers).toHaveLength(beforeDup + 1);
      const duplicateId = selected.at(-1)!;
      expect(duplicateId).not.toBe(createdId);

      const beforeDelete = doc.layers.length;
      fireOn(env.container.querySelector('[data-layer-action="delete"]') as FakeElement, "click");
      expect(commands.at(-1)?.type).toBe("removeLayer");
      expect(doc.layers).toHaveLength(beforeDelete - 1);

      // Search filters rows and clearing restores them.
      search.value = "PanelTarget";
      fireOn(search as unknown as FakeElement, "input");
      const filteredText = env.container.textContent ?? "";
      expect(filteredText).toContain("PanelTarget");
      expect(filteredText).not.toContain("BetaPane");
      search.value = "";
      fireOn(search as unknown as FakeElement, "input");
      expect(env.container.textContent).toContain("BetaPane");

      // Stack item eye/lock actions use setStackItem.
      const itemRow = env.container.querySelector('[data-stack-item-id="i2"]') as FakeElement;
      expect(itemRow).not.toBeNull();
      const itemEye = itemRow.querySelector('[data-stack-item-action="toggleVisible"]') as FakeElement;
      fireOn(itemEye, "click");
      expect(commands.at(-1)).toEqual({
        type: "setStackItem",
        stackId: "s2",
        itemId: "i2",
        patch: { visible: false },
      });
      const itemRowLock = env.container.querySelector('[data-stack-item-id="i2"]') as FakeElement;
      fireOn(
        itemRowLock.querySelector('[data-stack-item-action="toggleLock"]') as FakeElement,
        "click",
      );
      expect(commands.at(-1)).toEqual({
        type: "setStackItem",
        stackId: "s2",
        itemId: "i2",
        patch: { pointerEvents: "none" },
      });

      // Tree toggle and pagination/load-more behavior are wired.
      const l1ToggleRow = env.container.querySelector('[data-layer-id="L1"]') as FakeElement;
      const toggle = l1ToggleRow.querySelector("[data-layer-tree-toggle]") as FakeElement;
      fireOn(toggle, "click");
      expect(env.container.querySelector('[data-stack-id="s1"]')).toBeNull();
      const l1ToggleRow2 = env.container.querySelector('[data-layer-id="L1"]') as FakeElement;
      fireOn(l1ToggleRow2.querySelector("[data-layer-tree-toggle]") as FakeElement, "click");
      expect(env.container.querySelector('[data-stack-id="s1"]')).not.toBeNull();

      handle.destroy();
      expect(env.container.children).toHaveLength(0);
      expect(env.container.classList.contains("stack-layer-manager")).toBe(false);
    } finally {
      env.restore();
    }
  });

  test("paginates large layer lists with data-layers-tree-more and protects the last layer from deletion", () => {
    const env = setupEnv();
    try {
      const layers = Array.from({ length: 65 }, (_, index) => ({
        id: `L${index + 1}`,
        name: `Layer ${index + 1}`,
        root: { kind: "stack" as const, id: `s${index + 1}`, items: [] },
      }));
      let doc = createStackLayout({ activeLayerId: "L1", layers });
      const commands: StackCommand[] = [];
      const handle = mountStackLayerManager(asElement<HTMLElement>(env.container), {
        getDoc: () => doc,
        commit: (list) => {
          commands.push(...list);
          doc = applyStackCommands(doc, list);
        },
      });
      // Stack-root layers auto-expand (layer + stack = 2 rows each); default page size 60 shows 30 layers (60 rows).
      expect(env.container.querySelectorAll(".stack-layer-row[data-layer-id]")).toHaveLength(30);
      const more = env.container.querySelector("[data-layers-tree-more]") as FakeElement;
      expect(more).not.toBeNull();
      fireOn(more, "click");
      expect(env.container.querySelectorAll(".stack-layer-row[data-layer-id]")).toHaveLength(60);
      fireOn(env.container.querySelector("[data-layers-tree-more]") as FakeElement, "click");
      expect(env.container.querySelectorAll(".stack-layer-row[data-layer-id]")).toHaveLength(65);
      expect(env.container.querySelector("[data-layers-tree-more]")).toBeNull();

      // Single-layer doc: delete is rejected (no command committed).
      let single = createStackLayout({
        activeLayerId: "Only",
        layers: [{ id: "Only", root: { kind: "stack", id: "sOnly", items: [] } }],
      });
      const singleCommands: StackCommand[] = [];
      const singleHandle = mountStackLayerManager(asElement<HTMLElement>(env.doc.createElement("div")), {
        getDoc: () => single,
        commit: (list) => {
          singleCommands.push(...list);
          single = applyStackCommands(single, list);
        },
      });
      const container2 = singleHandle.element as unknown as FakeElement;
      fireOn(container2.querySelector('[data-layer-action="delete"]') as FakeElement, "click");
      expect(singleCommands).toHaveLength(0);
      expect(single.layers).toHaveLength(1);
      singleHandle.destroy();
      handle.destroy();
    } finally {
      env.restore();
    }
  });
});

describe("@addonrpc/layer-layout dom extension seams", () => {
  test("renderNode + nodeSpecs render custom nodes, overlayRoot, toWorld, postCommit and cleanup", () => {
    const env = setupEnv(800, 600);
    try {
      // Give the container a client offset to test toWorld conversion.
      const container = asElement<HTMLElement>(env.container);
      (env.container as unknown as { getBoundingClientRect?: () => { left: number; top: number } }).getBoundingClientRect = () => ({
        left: 20,
        top: 10,
      });
      interface GridNode {
        readonly kind: "grid";
        readonly id: string;
        readonly cells: string[];
      }
      const nodeSpecs = {
        grid: {
          kind: "grid" as const,
          childIds(node: GridNode) {
            return node.cells;
          },
          label(node: GridNode) {
            return `Grid ${node.id}`;
          },
        },
      };
      const doc = {
        version: "0.1.0",
        activeLayerId: "L1",
        layers: [
          {
            id: "L1",
            name: "Grid Layer",
            rootId: "grid-1",
            activePaneId: "p1",
          },
          {
            id: "L2",
            name: "Other",
            rootId: "pother",
            activePaneId: "pother",
          },
          {
            id: "L3",
            name: "Inert",
            visible: false,
            rootId: "pinert",
            activePaneId: "pinert",
          },
        ],
        nodes: {
          "grid-1": { kind: "grid", id: "grid-1", cells: ["s1"] },
          s1: { kind: "stack", id: "s1", items: [{ id: "i1", nodeId: "p1" }] },
          p1: { kind: "pane", id: "p1", title: "Cell Pane" },
          pother: { kind: "pane", id: "pother", title: "Other" },
          pinert: { kind: "pane", id: "pinert", title: "Inert" },
        },
      } as unknown as LayoutDoc;

      const renderContexts: Array<{ nodeId: string; kind: string; root: HTMLElement; host: unknown }> = [];
      const cleanupCalls: string[] = [];
      let registeredCleanup = 0;
      const commands: StackCommand[] = [];

      const handle = mountStage(container, doc, {
        nodeSpecs,
        onCommand: (command) => {
          if (Array.isArray(command)) commands.push(...(command as StackCommand[]));
          else commands.push(command as StackCommand);
        },
        renderNode(ctx) {
          renderContexts.push({
            nodeId: ctx.nodeId,
            kind: ctx.kind,
            root: ctx.root,
            host: ctx.host,
          });
          expect(ctx.node.kind).toBe("grid");
          expect(ctx.kind).toBe("grid");
          expect(ctx.layerId).toBe("L1");
          expect(ctx.element).toBe(ctx.root);
          expect(ctx.slot).toBe(ctx.body);
          expect(ctx.host.overlayRoot).toBe(env.container.querySelector(".nl-stage-overlay") as unknown as HTMLElement);
          expect(ctx.spec?.kind).toBe("grid");
          ctx.onDestroy(() => {
            registeredCleanup += 1;
          });
          const marker = env.doc.createElement("div");
          marker.className = "grid-marker";
          marker.textContent = `Grid ${ctx.nodeId}`;
          return asElement<HTMLElement>(marker);
        },
      });

      expect(renderContexts).toHaveLength(1);
      expect(renderContexts[0]!.nodeId).toBe("grid-1");
      const customEl = handle.getCustomNodeElement("grid-1");
      expect(customEl).not.toBeNull();
      expect(customEl!.classList.contains("nl-custom-node")).toBe(true);
      expect(customEl!.getAttribute("data-node-kind")).toBe("grid");
      expect(customEl!.getAttribute("data-node-id")).toBe("grid-1");
      expect(customEl!.querySelector(".grid-marker")?.textContent).toBe("Grid grid-1");
      // Nested stack -> pane is rendered under the custom node body.
      expect(customEl!.querySelector('[data-node-id="p1"]')).not.toBeNull();
      expect(handle.geometry.customsById["grid-1"]).toBeDefined();

      // overlayRoot is a direct top-level child, outside canvas/layer transform/inert contexts.
      const overlay = container.querySelector(".nl-stage-overlay") as unknown as FakeElement;
      expect(overlay).not.toBeNull();
      expect(overlay.parentElement).toBe(env.container);
      expect(overlay.closest(".nl-canvas")).toBeNull();
      expect(overlay.closest(".nl-layer")).toBeNull();
      expect(handle.host.overlayRoot).toBe(overlay as unknown as HTMLElement);

      // toWorld uses container client origin + current camera.
      handle.controls.setCamera({ x: 30, y: 40 });
      expect(handle.host.toWorld(120, 90)).toEqual({ x: 130, y: 120 });
      expect(handle.host.getCamera()).toEqual({ x: 30, y: 40 });
      expect(handle.controls.getCamera()).toEqual({ x: 30, y: 40 });

      // dispatch routes commands through onCommand.
      handle.host.dispatch({ type: "focusPane", paneId: "p1" });
      expect(commands).toEqual([{ type: "focusPane", paneId: "p1" }]);

      // postCommit callbacks run in a batch at the end of the next render.
      const order: string[] = [];
      handle.host.postCommit(() => order.push("first"));
      handle.host.postCommit(() => order.push("second"));
      expect(order).toEqual([]);
      handle.update(applyStackCommand(doc, { type: "setLayerName", layerId: "L2", name: "Renamed" }));
      expect(order).toEqual(["first", "second"]);

      // Removing the custom node disposes it and runs registered cleanup callbacks.
      const withoutGrid = applyStackCommand(doc, { type: "removeLayer", layerId: "L1" });
      handle.update(withoutGrid);
      expect(handle.getCustomNodeElement("grid-1")).toBeNull();
      expect(registeredCleanup).toBe(1);
      expect(cleanupCalls).toEqual([]);

      // Re-add and destroy the stage: registered cleanup runs on destroy too.
      handle.update(doc);
      expect(handle.getCustomNodeElement("grid-1")).not.toBeNull();
      expect(registeredCleanup).toBe(1);
      handle.destroy();
      expect(registeredCleanup).toBe(2);
      expect(container.children).toHaveLength(0);
    } finally {
      env.restore();
    }
  });

  test("returned cleanup function from renderNode runs on removal and destroy", () => {
    const env = setupEnv();
    try {
      interface BoxNode {
        readonly kind: "box";
        readonly id: string;
        readonly cells: string[];
      }
      const nodeSpecs = {
        box: {
          kind: "box" as const,
          childIds(node: BoxNode) {
            return node.cells;
          },
        },
      };
      const doc = {
        version: "0.1.0",
        activeLayerId: "L1",
        layers: [{ id: "L1", rootId: "box-1", activePaneId: "p1" }],
        nodes: {
          "box-1": { kind: "box", id: "box-1", cells: ["p1"] },
          p1: { kind: "pane", id: "p1", title: "Pane" },
        },
      } as unknown as LayoutDoc;
      let cleanups = 0;
      const handle = mountStage(asElement<HTMLElement>(env.container), doc, {
        nodeSpecs,
        renderNode(ctx) {
          ctx.body.textContent = "box content";
          return () => {
            cleanups += 1;
          };
        },
      });
      expect(handle.getCustomNodeElement("box-1")?.textContent).toContain("box content");
      handle.destroy();
      expect(cleanups).toBe(1);
    } finally {
      env.restore();
    }
  });

  test("renderNode layoutChildren positions child wrappers and update callback receives refreshed nodes", () => {
    const env = setupEnv(800, 600);
    try {
      interface GridNode {
        readonly kind: "grid";
        readonly id: string;
        readonly cells: string[];
        readonly pad: number;
        readonly title: string;
      }
      const nodeSpecs = {
        grid: {
          kind: "grid" as const,
          childIds(node: GridNode) {
            return node.cells;
          },
          layoutChildren(node: GridNode) {
            return node.cells.map((nodeId, index) => ({
              nodeId,
              rect: {
                x: node.pad + index * 100,
                y: node.pad,
                width: 100,
                height: 40,
              },
            }));
          },
        },
      };
      const doc = {
        version: "0.1.0",
        activeLayerId: "L1",
        layers: [{ id: "L1", rootId: "grid-1", activePaneId: "p1" }],
        nodes: {
          "grid-1": { kind: "grid", id: "grid-1", cells: ["p1", "p2"], pad: 5, title: "A" },
          p1: { kind: "pane", id: "p1", title: "P1" },
          p2: { kind: "pane", id: "p2", title: "P2" },
        },
      } as unknown as LayoutDoc;
      const updates: Array<{ nodeId: string; cells: string[]; title: string }> = [];
      const handle = mountStage(asElement<HTMLElement>(env.container), doc, {
        nodeSpecs,
        renderNode(_ctx) {
          return {
            update(next) {
              const grid = next.node as unknown as GridNode;
              updates.push({ nodeId: next.nodeId, cells: grid.cells, title: grid.title });
            },
          };
        },
      });
      const p1 = asElement(handle.getPaneElement("p1"));
      const p2 = asElement(handle.getPaneElement("p2"));
      expect(p1.style.position).toBe("absolute");
      expect(p1.style.left).toBe("5px");
      expect(p1.style.top).toBe("5px");
      expect(p1.style.width).toBe("100px");
      expect(p1.style.height).toBe("40px");
      expect(p2.style.position).toBe("absolute");
      expect(p2.style.left).toBe("105px");
      expect(updates).toEqual([]);

      const nextGrid: GridNode = {
        kind: "grid",
        id: "grid-1",
        cells: ["p1"],
        pad: 10,
        title: "B",
      };
      const updatedDoc = {
        ...doc,
        nodes: {
          ...doc.nodes,
          "grid-1": nextGrid,
        },
      } as unknown as LayoutDoc;
      handle.update(updatedDoc);
      expect(updates).toEqual([{ nodeId: "grid-1", cells: ["p1"], title: "B" }]);
      expect(updates[0]!.title).toBe("B");
      expect(handle.getPaneElement("p1")).not.toBeNull();
      expect(handle.getPaneElement("p2")).toBeNull();
      const p1After = asElement(handle.getPaneElement("p1"));
      expect(p1After).toBe(p1);
      expect(p1After.style.left).toBe("10px");
      expect(p1After.style.top).toBe("10px");
      handle.destroy();
    } finally {
      env.restore();
    }
  });

  test("renderPane update callback receives refreshed pane references", () => {
    const env = setupEnv();
    try {
      const doc = {
        version: "0.1.0",
        activeLayerId: "L1",
        layers: [{ id: "L1", rootId: "p1", activePaneId: "p1" }],
        nodes: { p1: { kind: "pane", id: "p1", title: "P1" } },
      } as unknown as LayoutDoc;
      const updates: Array<{ paneId: string; title: string }> = [];
      const handle = mountStage(asElement<HTMLElement>(env.container), doc, {
        renderPane(_pane, _context) {
          return {
            update(next) {
              updates.push({ paneId: next.paneId, title: next.pane.title ?? "" });
            },
          };
        },
      });
      expect(updates).toEqual([]);
      const nextPane = { kind: "pane", id: "p1", title: "P1 next" };
      handle.update({
        ...doc,
        nodes: { ...doc.nodes, p1: nextPane },
      } as unknown as LayoutDoc);
      expect(updates).toEqual([{ paneId: "p1", title: "P1 next" }]);
      expect(asElement(handle.getPaneElement("p1")).querySelector(".nl-stage-pane-title")?.textContent).toBe(
        "P1 next",
      );
      handle.destroy();
    } finally {
      env.restore();
    }
  });

  test("postCommit isolates callback failures and becomes a no-op after destroy", () => {
    const env = setupEnv();
    try {
      const doc = createStackLayout({
        activeLayerId: "L1",
        layers: [{ id: "L1", name: "Base", root: { kind: "pane", id: "p1" } }],
      });
      const handle = mountStage(asElement<HTMLElement>(env.container), doc);
      const seen: string[] = [];
      handle.host.postCommit(() => {
        throw new Error("postCommit boom");
      });
      handle.host.postCommit(() => {
        seen.push("second");
      });
      expect(() =>
        handle.update(applyStackCommand(doc, { type: "setLayerName", layerId: "L1", name: "Renamed" })),
      ).not.toThrow();
      expect(seen).toEqual(["second"]);

      handle.destroy();
      let afterDestroy = 0;
      expect(() =>
        handle.host.postCommit(() => {
          afterDestroy += 1;
        }),
      ).not.toThrow();
      expect(() => handle.update(doc)).not.toThrow();
      expect(afterDestroy).toBe(0);
    } finally {
      env.restore();
    }
  });

  test("cleanup exceptions do not interrupt disposal and late cleanups run immediately", () => {
    const env = setupEnv();
    try {
      const doc = {
        version: "0.1.0",
        activeLayerId: "L1",
        layers: [{ id: "L1", rootId: "custom-1", activePaneId: "p1" }],
        nodes: {
          "custom-1": { kind: "box", id: "custom-1", cells: ["p1", "p2"] },
          p1: { kind: "pane", id: "p1", title: "P1" },
          p2: { kind: "pane", id: "p2", title: "P2" },
        },
      } as unknown as LayoutDoc;
      const nodeSpecs = {
        box: {
          kind: "box" as const,
          childIds(node: { id: string; cells: string[] }) {
            return node.cells;
          },
        },
      };
      const events: string[] = [];
      let savedContext: { onDestroy(fn: () => void): void } | null = null;
      const handle = mountStage(asElement<HTMLElement>(env.container), doc, {
        nodeSpecs,
        renderNode(ctx) {
          savedContext = ctx;
          ctx.onDestroy(() => {
            throw new Error("custom cleanup boom");
          });
          ctx.onDestroy(() => {
            events.push("custom-second");
          });
          return undefined;
        },
        renderPane(pane) {
          if (pane.id === "p1") {
            return () => {
              throw new Error("pane cleanup boom");
            };
          }
          return () => {
            events.push("pane-second");
          };
        },
      });
      expect(savedContext).not.toBeNull();
      expect(() => handle.destroy()).not.toThrow();
      expect(events).toContain("pane-second");
      expect(events).toContain("custom-second");
      expect(env.container.children).toHaveLength(0);

      let lateRuns = 0;
      expect(() => savedContext!.onDestroy(() => {
        lateRuns += 1;
        throw new Error("late cleanup boom");
      })).not.toThrow();
      expect(lateRuns).toBe(1);
      expect(() => savedContext!.onDestroy(() => events.push("late"))).not.toThrow();
      expect(events).toContain("late");
    } finally {
      env.restore();
    }
  });

  test("mountLayerManager alias and nodeSpecs passthrough are available", () => {
    expect(mountLayerManager).toBe(mountStackLayerManager);
  });
});

describe("@addonrpc/layer-layout dom bundle & styles", () => {
  test("stage styles use OKLCH/OKLab only and resolve theme/density helpers", () => {
    expect(THEME_NAMES).toEqual(["night", "day", "warm"]);
    expect(DENSITY_NAMES).toEqual(["compact", "default", "touch"]);
    expect(resolveTheme("auto")).toBe("day");
    expect(resolveTheme("night")).toBe("night");
    expect(resolveDensity("auto")).toBe("default");
    expect(resolveDensity("touch")).toBe("touch");
    expect(STAGE_STYLES).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
    expect(STAGE_STYLES).not.toMatch(/\b(?:rgba?|hsla?)\s*\(/i);
    expect(STAGE_STYLES).not.toMatch(/in srgb/i);
    expect(STAGE_STYLES).toContain(".nl-root .nl-canvas");
    expect(STAGE_STYLES).toContain(".nl-root .nl-layer");
    expect(STAGE_STYLES).toContain(".nl-layer:not(.is-active) .nl-custom-node");
    expect(STAGE_STYLES).toContain('.nl-layer[data-layer-pointer-events="none"] .nl-custom-node');
    expect(STAGE_STYLES).toContain('.nl-layer[data-layer-minimized="true"] .nl-custom-node');
    expect(STAGE_STYLES).not.toContain(".nl-pipe-strip");
    expect(STAGE_STYLES).not.toContain(".nl-pipe-settings");
    const env = setupEnv();
    try {
      ensureStageStyles(env.doc as unknown as Document, { nonce: "n" });
      const first = env.doc.getElementById("niri-layout-stage-styles");
      expect(first).not.toBeNull();
      expect(first!.getAttribute("nonce")).toBe("n");
      ensureStageStyles(env.doc as unknown as Document, { nonce: "n2" });
      expect(env.doc.getElementById("niri-layout-stage-styles")?.getAttribute("nonce")).toBe("n2");
    } finally {
      env.restore();
    }
  });

  test("Bun.build bundles DOM entry with zero flow-engine symbols", async () => {
    const result = await Bun.build({
      entrypoints: [resolve(import.meta.dir, "../src/dom/index.ts")],
      format: "esm",
      target: "browser",
      minify: true,
    });
    expect(result.success).toBe(true);
    const text = await result.outputs[0]!.text();
    for (const keyword of [
      "nl-pipe-strip",
      "nl-pipe-settings",
      "resolvePipeTraits",
      "fillMinLength",
      "equalizePipe",
      "mountLayout",
    ]) {
      expect(text.includes(keyword)).toBe(false);
    }
    expect(text.length).toBeGreaterThan(0);
  });
});
