/**
 * Lightweight DOM stage renderer (`mountStage`).
 *
 * Renders the Stack/Pane/custom node subset into the
 * `.nl-root > .nl-background + .nl-canvas > .nl-layer` structure.
 */
import {
  canvasCameraForRect,
  canvasFrameForLayer,
  clampCanvasCamera,
  type CanvasBounds,
  type CanvasCamera,
} from "../canvas.ts";
import {
  computeStageGeometry,
  type StageGeometry,
  type StageStackItemGeometry,
} from "../geometry.ts";
import {
  isLayerInteractive,
  isLayerLive,
  isLayerVisible,
  isLayerWindowMaximized,
  isLayerWindowMinimized,
  resolveLayerFollow,
  resolveLayerOpacity,
  resolveLayerPointerEvents,
  resolveLayerWindow,
  resolveLayerWorld,
  resolveStackItemFollow,
  resolveStackItemWorld,
} from "../primitives.ts";
import {
  getNodeChildIds,
  getNodeSpec,
  isPaneNode,
  isStackNode,
  type CustomLayoutNode,
  type Layer,
  type LayerId,
  type LayerWorld,
  type LayoutDoc,
  type NodeId,
  type NodeSpec,
  type NodeSpecMap,
  type NodeSpecRect,
  type Pane,
  type PaneId,
  type StackCommand,
  type StackItem,
  type StackNode,
} from "../types.ts";
import {
  ensureStageStyles,
  resolveDensity,
  resolveTheme,
  type DensityMode,
  type DensityName,
  type ThemeMode,
  type ThemeName,
} from "./styles.ts";

export interface StagePaneContext {
  pane: Pane;
  paneId: PaneId;
  layerId: LayerId;
  layer: Layer;
  /** The `.nl-stage-pane` root element. */
  root: HTMLElement;
  /** Alias of `root`. */
  element: HTMLElement;
  /** The `.nl-stage-pane-body` content slot. */
  body: HTMLElement;
  /** Alias of `body`. */
  slot: HTMLElement;
  stackId?: NodeId;
  itemId?: LayerId;
}

export interface StageRenderUpdate<TContext> {
  update?(context: TContext): void;
}

export type StagePaneRenderResult =
  | HTMLElement
  | (() => void)
  | StageRenderUpdate<StagePaneContext>
  | void;

export type StageNodeRenderResult =
  | HTMLElement
  | (() => void)
  | StageRenderUpdate<StageNodeContext>
  | void;

export interface StageHost {
  toWorld(clientX: number, clientY: number): { x: number; y: number };
  readonly overlayRoot: HTMLElement;
  getCamera(): CanvasCamera;
  postCommit(fn: () => void): void;
  dispatch(command: StackCommand | readonly StackCommand[]): void;
}

export interface StageNodeContext {
  node: CustomLayoutNode;
  nodeId: NodeId;
  kind: string;
  layerId: LayerId;
  layer: Layer;
  /** The `.nl-custom-node` root element. */
  root: HTMLElement;
  /** Alias of `root`. */
  element: HTMLElement;
  /** The `.nl-custom-node-body` content slot. */
  body: HTMLElement;
  /** Alias of `body`. */
  slot: HTMLElement;
  host: StageHost;
  spec?: NodeSpec;
  /** Register a cleanup callback invoked when the node is removed or stage destroyed. */
  onDestroy(fn: () => void): void;
  /** Alias of `onDestroy`. */
  registerCleanup(fn: () => void): void;
}

export interface StageBackgroundContext {
  root: HTMLElement;
}

export interface StageOptions {
  onCommand?: (command: StackCommand | readonly StackCommand[]) => void;
  renderPane?: (pane: Pane, context: StagePaneContext) => StagePaneRenderResult;
  /** Custom node kinds metadata for traversal and labeling. */
  nodeSpecs?: NodeSpecMap;
  /** Renderer for custom node kinds outside `"pane"` / `"stack"`. */
  renderNode?: (ctx: StageNodeContext) => StageNodeRenderResult;
  renderBackground?: (
    slot: HTMLElement,
    context: StageBackgroundContext,
  ) => (() => void) | void;
  theme?: ThemeMode;
  density?: DensityMode;
  /** Inject the stage stylesheet once. Default `true`. */
  injectStyles?: boolean;
  styleNonce?: string;
  /** Minimum floating window width while resizing. Default 160. */
  windowMinWidth?: number;
  /** Minimum floating window height while resizing. Default 120. */
  windowMinHeight?: number;
}

export interface StageControls {
  getCamera(): CanvasCamera;
  setCamera(camera: CanvasCamera, options?: { animate?: boolean }): void;
  panCamera(deltaX: number, deltaY: number, options?: { animate?: boolean }): void;
  fitCamera(options?: { animate?: boolean }): void;
  revealLayer(layerId: LayerId, options?: { animate?: boolean }): void;
  getCanvasBounds(): CanvasBounds | null;
  setTheme(mode: ThemeMode): void;
  readonly themeMode: ThemeMode;
  readonly theme: ThemeName;
  setDensity(mode: DensityMode): void;
  readonly densityMode: DensityMode;
  readonly density: DensityName;
  getViewport?(): { width: number; height: number };
}

export interface StageHandle {
  /** The mounted root container. */
  readonly element: HTMLElement;
  readonly root: HTMLElement;
  readonly controls: StageControls;
  readonly host: StageHost;
  readonly doc: LayoutDoc;
  readonly geometry: StageGeometry;
  getLayerElement(layerId: LayerId): HTMLElement | null;
  getPaneElement(paneId: PaneId): HTMLElement | null;
  getCustomNodeElement(nodeId: NodeId): HTMLElement | null;
  update(doc: LayoutDoc): void;
  destroy(): void;
}

interface LayerRecord {
  id: LayerId;
  el: HTMLElement;
  track: HTMLElement;
  bar: HTMLElement | null;
  barTitle: HTMLElement | null;
  body: HTMLElement | null;
  handles: HTMLElement[];
  windowMode: boolean;
}

interface PaneRecord {
  kind: "pane";
  id: PaneId;
  el: HTMLElement;
  body: HTMLElement;
  titleEl: HTMLElement;
  pane: Pane;
  layerId: LayerId;
  stackId: NodeId | undefined;
  itemId: LayerId | undefined;
  context: StagePaneContext | null;
  update: ((context: StagePaneContext) => void) | null;
  cleanup: (() => void) | null;
  disposed: boolean;
}

interface ItemRecord {
  el: HTMLElement;
  bar: HTMLElement | null;
  barTitle: HTMLElement | null;
  body: HTMLElement | null;
  contentEl: HTMLElement;
  windowMode: boolean;
}

interface StackRecord {
  kind: "stack";
  id: NodeId;
  el: HTMLElement;
  items: Map<LayerId, ItemRecord>;
}

interface CustomRecord {
  kind: "custom";
  id: NodeId;
  el: HTMLElement;
  body: HTMLElement;
  node: CustomLayoutNode;
  layerId: LayerId;
  context: StageNodeContext | null;
  update: ((context: StageNodeContext) => void) | null;
  cleanups: Array<() => void>;
  disposed: boolean;
}

interface ModeState<T> {
  pointerId: number | undefined;
  startClientX: number;
  startClientY: number;
  grabEl: HTMLElement;
  moved: boolean;
  value: T;
}

interface PanGesture extends ModeState<{ startCamera: CanvasCamera }> {}
interface DragGesture extends ModeState<{
  layerId: LayerId;
  layerEl: HTMLElement;
  startWorldX: number;
  startWorldY: number;
  x: number;
  y: number;
}> {}
interface ResizeGesture extends ModeState<{
  layerId: LayerId;
  layerEl: HTMLElement;
  trackEl: HTMLElement;
  direction: "e" | "s" | "se";
  startWidth: number;
  startHeight: number;
  width: number;
  height: number;
}> {}

function round(value: number): number {
  return Math.round(value * 1000) / 1000;
}

function px(value: number): string {
  return `${round(value)}px`;
}

function setTranslate(node: HTMLElement, x: number, y: number): void {
  node.style.transform = `translate3d(${round(x)}px, ${round(y)}px, 0)`;
}

function createEl<K extends keyof HTMLElementTagNameMap>(
  doc: Document,
  tag: K,
  className?: string,
  attrs?: Record<string, string>,
): HTMLElementTagNameMap[K] {
  const node = doc.createElement(tag);
  if (className) node.className = className;
  if (attrs) {
    for (const [name, value] of Object.entries(attrs)) node.setAttribute(name, value);
  }
  return node;
}

function closestElement(target: EventTarget | null, selector: string): HTMLElement | null {
  if (!target) return null;
  const candidate = target as { closest?: (sel: string) => unknown };
  if (typeof candidate.closest !== "function") return null;
  const found = candidate.closest(selector);
  return (found as HTMLElement | null) ?? null;
}

function prevent(event: Event): void {
  const candidate = event as unknown as { preventDefault?: () => void };
  candidate.preventDefault?.();
}

function stop(event: Event): void {
  const candidate = event as unknown as { stopPropagation?: () => void };
  candidate.stopPropagation?.();
}

function isElementLike(value: unknown): value is HTMLElement {
  return (
    typeof value === "object" &&
    value !== null &&
    typeof (value as { appendChild?: unknown }).appendChild === "function"
  );
}

function isRenderUpdater<TContext>(
  value: unknown,
): value is StageRenderUpdate<TContext> {
  return (
    typeof value === "object" &&
    value !== null &&
    typeof (value as { update?: unknown }).update === "function"
  );
}

function runCleanupSafely(fn: () => void): void {
  try {
    fn();
  } catch {
    // cleanup callbacks are isolated from each other and from stage teardown
  }
}

function pointerMatches(state: { pointerId: number | undefined }, event: Event): boolean {
  const id = (event as PointerEvent).pointerId;
  return (
    state.pointerId === undefined ||
    id === undefined ||
    state.pointerId === id
  );
}

function resolveViewport(
  container: HTMLElement,
  win: Window | undefined,
): { width: number; height: number } {
  const cw = typeof container.clientWidth === "number" ? container.clientWidth : 0;
  const ch = typeof container.clientHeight === "number" ? container.clientHeight : 0;
  const ww = typeof win?.innerWidth === "number" ? win.innerWidth : 0;
  const wh = typeof win?.innerHeight === "number" ? win.innerHeight : 0;
  return {
    width: cw > 0 ? cw : ww > 0 ? ww : 0,
    height: ch > 0 ? ch : wh > 0 ? wh : 0,
  };
}

function itemKey(stackId: NodeId, itemId: LayerId): string {
  return `${stackId}:${itemId}`;
}

export function mountStage(
  container: HTMLElement,
  doc: LayoutDoc,
  options: StageOptions = {},
): StageHandle {
  const ownerDoc = container.ownerDocument ?? document;
  const win: Window | undefined =
    ownerDoc.defaultView ?? (typeof window !== "undefined" ? window : undefined);
  if (options.injectStyles !== false) {
    ensureStageStyles(ownerDoc, options.styleNonce ? { nonce: options.styleNonce } : {});
  }

  const minWindowWidth =
    typeof options.windowMinWidth === "number" && Number.isFinite(options.windowMinWidth)
      ? Math.max(1, options.windowMinWidth)
      : 160;
  const minWindowHeight =
    typeof options.windowMinHeight === "number" && Number.isFinite(options.windowMinHeight)
      ? Math.max(1, options.windowMinHeight)
      : 120;

  let currentDoc = doc;
  let geometry: StageGeometry = computeStageGeometry(currentDoc, resolveViewport(container, win));
  let camera: CanvasCamera = { x: 0, y: 0 };
  let destroyed = false;
  let themeMode: ThemeMode = options.theme ?? currentDoc.ui?.theme ?? "auto";
  let runtimeThemeOverride = options.theme !== undefined;
  let resolvedTheme: ThemeName = resolveTheme(themeMode, win);
  let densityMode: DensityMode = options.density ?? currentDoc.ui?.density ?? "auto";
  let runtimeDensityOverride = options.density !== undefined;
  let resolvedDensity: DensityName = resolveDensity(densityMode, win);

  const layerRecords = new Map<LayerId, LayerRecord>();
  const paneRecords = new Map<PaneId, PaneRecord>();
  const stackRecords = new Map<NodeId, StackRecord>();
  const customRecords = new Map<NodeId, CustomRecord>();
  const worldPreviews = new Map<LayerId, LayerWorld>();
  let renderedPanes = new Set<PaneId>();
  let renderedStacks = new Set<NodeId>();
  let renderedCustoms = new Set<NodeId>();
  let postCommitQueue: Array<() => void> = [];

  let panGesture: PanGesture | null = null;
  let dragGesture: DragGesture | null = null;
  let resizeGesture: ResizeGesture | null = null;
  let backgroundCleanup: (() => void) | null = null;
  let resizeObserver: { observe(el: Element): void; disconnect(): void } | null = null;

  container.classList.add("nl-root");
  if (!container.hasAttribute("tabindex")) container.tabIndex = -1;
  if (!container.hasAttribute("role")) container.setAttribute("role", "group");
  container.replaceChildren();

  const backgroundSlot = createEl(ownerDoc, "div", "nl-background", {
    "aria-hidden": "true",
    "data-nl-part": "background",
  });
  container.appendChild(backgroundSlot);
  if (options.renderBackground) {
    const cleanup = options.renderBackground(backgroundSlot, { root: container });
    if (typeof cleanup === "function") backgroundCleanup = cleanup;
  }
  const canvasSlot = createEl(ownerDoc, "div", "nl-canvas", {
    "data-nl-part": "canvas",
  });
  container.appendChild(canvasSlot);
  const overlaySlot = createEl(ownerDoc, "div", "nl-stage-overlay", {
    "data-nl-part": "overlay",
  });
  container.appendChild(overlaySlot);

  function applyTheme(mode: ThemeMode): void {
    themeMode = mode;
    resolvedTheme = resolveTheme(mode, win);
    container.dataset.theme = resolvedTheme;
    container.dataset.themeMode = themeMode;
  }

  function applyDensity(mode: DensityMode): void {
    densityMode = mode;
    resolvedDensity = resolveDensity(mode, win);
    container.dataset.density = resolvedDensity;
    container.dataset.densityMode = densityMode;
  }

  applyTheme(themeMode);
  applyDensity(densityMode);

  function emit(command: StackCommand | readonly StackCommand[]): void {
    if (destroyed) return;
    options.onCommand?.(command);
  }

  const host: StageHost = {
    toWorld(clientX: number, clientY: number) {
      const rect =
        typeof (container as { getBoundingClientRect?: () => { left?: number; top?: number } }).getBoundingClientRect === "function"
          ? container.getBoundingClientRect()
          : { left: 0, top: 0 };
      const left = typeof rect.left === "number" && Number.isFinite(rect.left) ? rect.left : 0;
      const top = typeof rect.top === "number" && Number.isFinite(rect.top) ? rect.top : 0;
      return {
        x: clientX - left + camera.x,
        y: clientY - top + camera.y,
      };
    },
    overlayRoot: overlaySlot,
    getCamera() {
      return { x: camera.x, y: camera.y };
    },
    postCommit(fn: () => void) {
      if (destroyed) return;
      if (typeof fn === "function") postCommitQueue.push(fn);
    },
    dispatch(command: StackCommand | readonly StackCommand[]) {
      emit(command);
    },
  };

  function viewport(): { width: number; height: number } {
    return resolveViewport(container, win);
  }

  function findLayer(layerId: LayerId): Layer | null {
    return currentDoc.layers.find((layer) => layer.id === layerId) ?? null;
  }

  function createLayerRecord(layer: Layer): LayerRecord {
    const el = createEl(ownerDoc, "div", "nl-layer", { "data-layer-id": layer.id });
    const track = createEl(ownerDoc, "div", "nl-layer-track");
    const record: LayerRecord = {
      id: layer.id,
      el,
      track,
      bar: null,
      barTitle: null,
      body: null,
      handles: [],
      windowMode: false,
    };
    el.appendChild(track);
    canvasSlot.appendChild(el);
    layerRecords.set(layer.id, record);
    return record;
  }

  function ensureWindowSkeleton(record: LayerRecord, isWindow: boolean): void {
    if (isWindow) {
      if (!record.bar) {
        const bar = createEl(ownerDoc, "div", "nl-window-bar");
        bar.setAttribute("role", "presentation");
        const title = createEl(ownerDoc, "span", "nl-window-title");
        bar.appendChild(title);
        record.bar = bar;
        record.barTitle = title;
      }
      if (!record.body) {
        record.body = createEl(ownerDoc, "div", "nl-window-body");
      }
      if (record.handles.length === 0) {
        for (const direction of ["e", "s", "se"] as const) {
          const handle = createEl(ownerDoc, "div", "nl-window-resize", {
            "data-window-resize": direction,
            "data-nl-part": "window-resize",
            "aria-hidden": "true",
          });
          record.handles.push(handle);
        }
      }
      if (record.bar.parentElement !== record.el) {
        record.el.insertBefore(record.bar, record.el.firstChild);
      }
      if (record.body.parentElement !== record.el) {
        record.el.appendChild(record.body);
      }
      if (record.track.parentElement !== record.body) {
        record.body.appendChild(record.track);
      }
      for (const handle of record.handles) {
        if (handle.parentElement !== record.el) record.el.appendChild(handle);
      }
      record.windowMode = true;
    } else {
      if (record.track.parentElement !== record.el) {
        record.el.insertBefore(record.track, record.el.firstChild);
      }
      if (record.bar?.parentElement === record.el) record.bar.remove();
      if (record.body?.parentElement === record.el) record.body.remove();
      for (const handle of record.handles) {
        if (handle.parentElement === record.el) handle.remove();
      }
      record.windowMode = false;
    }
  }

  function disposePaneRecord(record: PaneRecord): void {
    record.disposed = true;
    if (record.cleanup) {
      const cleanup = record.cleanup;
      record.cleanup = null;
      runCleanupSafely(cleanup);
    }
    record.el.remove();
  }

  function addCustomCleanup(record: CustomRecord, fn: () => void): void {
    if (typeof fn !== "function") return;
    if (record.disposed) {
      runCleanupSafely(fn);
      return;
    }
    record.cleanups.push(fn);
  }

  function disposeCustomRecord(record: CustomRecord): void {
    record.disposed = true;
    const cleanups = record.cleanups;
    record.cleanups = [];
    for (const cleanup of cleanups) runCleanupSafely(cleanup);
    record.el.remove();
  }

  function disposeUnused(): void {
    for (const [paneId, record] of paneRecords) {
      if (renderedPanes.has(paneId)) continue;
      disposePaneRecord(record);
      paneRecords.delete(paneId);
    }
    for (const [nodeId, record] of customRecords) {
      if (renderedCustoms.has(nodeId)) continue;
      disposeCustomRecord(record);
      customRecords.delete(nodeId);
    }
    for (const [stackId, record] of stackRecords) {
      if (renderedStacks.has(stackId)) continue;
      record.el.remove();
      stackRecords.delete(stackId);
    }
    for (const [layerId, record] of layerRecords) {
      if (currentDoc.layers.some((layer) => layer.id === layerId && layer.detached !== true)) {
        continue;
      }
      record.el.remove();
      layerRecords.delete(layerId);
      worldPreviews.delete(layerId);
    }
  }

  function buildPaneContext(
    pane: Pane,
    layer: Layer,
    el: HTMLElement,
    body: HTMLElement,
    stackId: NodeId | undefined,
    itemId: LayerId | undefined,
  ): StagePaneContext {
    return {
      pane,
      paneId: pane.id,
      layerId: layer.id,
      layer,
      root: el,
      element: el,
      body,
      slot: body,
      ...(stackId !== undefined ? { stackId } : {}),
      ...(itemId !== undefined ? { itemId } : {}),
    };
  }

  function ensurePaneRecord(
    pane: Pane,
    layer: Layer,
    stackId?: NodeId,
    itemId?: LayerId,
  ): PaneRecord {
    renderedPanes.add(pane.id);
    let record = paneRecords.get(pane.id);
    if (!record) {
      const el = createEl(ownerDoc, "div", "nl-stage-pane", {
        "data-pane-id": pane.id,
        "data-node-id": pane.id,
        "data-layer-id": layer.id,
        "data-nl-part": "pane",
        role: "group",
      });
      const header = createEl(ownerDoc, "div", "nl-stage-pane-header");
      const titleEl = createEl(ownerDoc, "span", "nl-stage-pane-title");
      const body = createEl(ownerDoc, "div", "nl-stage-pane-body", {
        "data-nl-part": "pane-body",
      });
      header.appendChild(titleEl);
      el.append(header, body);
      const context = buildPaneContext(pane, layer, el, body, stackId, itemId);
      let cleanup: (() => void) | null = null;
      let update: ((context: StagePaneContext) => void) | null = null;
      const result = options.renderPane?.(pane, context);
      if (typeof result === "function") {
        cleanup = result;
      } else if (isElementLike(result)) {
        if (typeof body.contains === "function" && body.contains(result)) {
          // already inserted by host
        } else if (result.parentElement !== body) {
          body.appendChild(result);
        }
      } else if (isRenderUpdater<StagePaneContext>(result)) {
        const updater = result;
        update = (nextContext) => updater.update?.(nextContext);
      }
      record = {
        kind: "pane",
        id: pane.id,
        el,
        body,
        titleEl,
        pane,
        layerId: layer.id,
        stackId,
        itemId,
        context,
        update,
        cleanup,
        disposed: false,
      };
      paneRecords.set(pane.id, record);
      const onClick = (event: Event): void => {
        handlePaneClick(pane.id, event);
      };
      el.addEventListener("click", onClick);
    } else {
      const changed =
        record.pane !== pane ||
        record.layerId !== layer.id ||
        record.stackId !== stackId ||
        record.itemId !== itemId;
      record.pane = pane;
      record.layerId = layer.id;
      record.stackId = stackId;
      record.itemId = itemId;
      if (changed) {
        const nextContext =
          record.context ??
          buildPaneContext(pane, layer, record.el, record.body, stackId, itemId);
        nextContext.pane = pane;
        nextContext.paneId = pane.id;
        nextContext.layerId = layer.id;
        nextContext.layer = layer;
        if (stackId !== undefined) nextContext.stackId = stackId;
        else delete nextContext.stackId;
        if (itemId !== undefined) nextContext.itemId = itemId;
        else delete nextContext.itemId;
        record.context = nextContext;
        if (record.update) {
          try {
            record.update(nextContext);
          } catch {
            // updater failures must not break rendering
          }
        }
      }
    }
    record.el.dataset.layerId = layer.id;
    record.el.dataset.paneId = pane.id;
    record.el.dataset.nodeId = pane.id;
    record.titleEl.textContent = pane.title ?? pane.id;
    const active =
      currentDoc.activeLayerId === layer.id && layer.activePaneId === pane.id;
    record.el.classList.toggle("is-active", active);
    if (active) record.el.dataset.paneActive = "true";
    else delete record.el.dataset.paneActive;
    record.el.tabIndex = active ? 0 : -1;
    return record;
  }

  function handlePaneClick(paneId: PaneId, event: Event): void {
    const pane = currentDoc.nodes[paneId];
    if (!pane || pane.kind !== "pane") return;
    const layer = currentDoc.layers.find((entry) =>
      docContainsPane(currentDoc, entry, paneId),
    );
    if (!layer) return;
    const commands: StackCommand[] = [];
    if (
      currentDoc.activeLayerId !== layer.id &&
      isLayerInteractive(layer)
    ) {
      commands.push({ type: "focusLayer", layerId: layer.id });
    }
    if (layer.activePaneId !== paneId) {
      commands.push({ type: "focusPane", paneId });
    }
    if (commands.length === 1) emit(commands[0]!);
    else if (commands.length > 1) emit(commands);
    stop(event);
  }

  function docContainsPane(doc: LayoutDoc, layer: Layer, paneId: PaneId): boolean {
    const seen = new Set<NodeId>();
    const visit = (id: NodeId): boolean => {
      if (seen.has(id)) return false;
      seen.add(id);
      const node = doc.nodes[id];
      if (!node) return false;
      if (isPaneNode(node) && node.id === paneId) return true;
      for (const childId of getNodeChildIds(node, options.nodeSpecs)) {
        if (visit(childId)) return true;
      }
      return false;
    };
    return visit(layer.rootId);
  }

  function ensureStackRecord(stack: StackNode, parent: HTMLElement): StackRecord {
    renderedStacks.add(stack.id);
    let record = stackRecords.get(stack.id);
    if (!record) {
      const el = createEl(ownerDoc, "div", "nl-stack", {
        "data-node-id": stack.id,
        "data-nl-part": "stack",
        role: "group",
      });
      record = { kind: "stack", id: stack.id, el, items: new Map() };
      stackRecords.set(stack.id, record);
    }
    if (record.el.parentElement !== parent) parent.appendChild(record.el);
    return record;
  }

  function ensureItemRecord(record: StackRecord, item: StackItem): ItemRecord {
    let itemRecord = record.items.get(item.id);
    if (!itemRecord) {
      const el = createEl(ownerDoc, "div", "nl-stack-item", {
        "data-stack-item-id": item.id,
        "data-nl-part": "stack-item",
      });
      itemRecord = {
        el,
        bar: null,
        barTitle: null,
        body: null,
        contentEl: el,
        windowMode: false,
      };
      record.items.set(item.id, itemRecord);
      record.el.appendChild(el);
    }
    return itemRecord;
  }

  function syncItemStructure(
    itemRecord: ItemRecord,
    isWindow: boolean,
    title: string,
  ): void {
    if (isWindow) {
      if (!itemRecord.bar) {
        const bar = createEl(ownerDoc, "div", "nl-window-bar");
        const titleEl = createEl(ownerDoc, "span", "nl-window-title");
        bar.appendChild(titleEl);
        itemRecord.bar = bar;
        itemRecord.barTitle = titleEl;
      }
      if (!itemRecord.body) {
        itemRecord.body = createEl(ownerDoc, "div", "nl-window-body");
      }
      if (itemRecord.bar.parentElement !== itemRecord.el) {
        itemRecord.el.insertBefore(itemRecord.bar, itemRecord.el.firstChild);
      }
      if (itemRecord.body.parentElement !== itemRecord.el) {
        itemRecord.el.appendChild(itemRecord.body);
      }
      if (itemRecord.barTitle) itemRecord.barTitle.textContent = title;
      itemRecord.contentEl = itemRecord.body;
      itemRecord.windowMode = true;
    } else {
      itemRecord.contentEl = itemRecord.el;
      if (itemRecord.bar?.parentElement === itemRecord.el) itemRecord.bar.remove();
      if (itemRecord.body?.parentElement === itemRecord.el) itemRecord.body.remove();
      itemRecord.windowMode = false;
    }
  }

  function itemDisplayTitle(item: StackItem): string {
    if (item.name && item.name.trim().length > 0) return item.name;
    const child = currentDoc.nodes[item.nodeId];
    if (!child) return item.id;
    if (isPaneNode(child)) return child.title ?? child.id;
    if (isStackNode(child)) {
      if (child.label) return child.label;
      return child.id;
    }
    const spec = getNodeSpec(child.kind, options.nodeSpecs);
    if (spec?.label) {
      const label = spec.label(child as CustomLayoutNode);
      if (label) return label;
    }
    return item.id;
  }

  function renderPaneNode(
    layer: Layer,
    paneId: PaneId,
    parent: HTMLElement,
    stackId?: NodeId,
    itemId?: LayerId,
  ): void {
    const node = currentDoc.nodes[paneId];
    if (!isPaneNode(node)) return;
    const record = ensurePaneRecord(node, layer, stackId, itemId);
    if (record.el.parentElement !== parent) parent.appendChild(record.el);
  }

  function renderStackNode(
    layer: Layer,
    stackId: NodeId,
    parent: HTMLElement,
  ): void {
    const node = currentDoc.nodes[stackId];
    if (!isStackNode(node)) return;
    const stack = node;
    const record = ensureStackRecord(stack, parent);
    const stackGeom = geometry.stacksById[stack.id];
    const stackBoxX = stackGeom?.box.x ?? 0;
    const stackBoxY = stackGeom?.box.y ?? 0;
    const activeIds = new Set<LayerId>();
    const orderedEls: HTMLElement[] = [];
    const itemGeomByKey = new Map<string, StageStackItemGeometry>();
    for (const itemGeom of geometry.items) {
      itemGeomByKey.set(itemKey(itemGeom.stackId, itemGeom.id), itemGeom);
    }
    for (let index = 0; index < stack.items.length; index += 1) {
      const item = stack.items[index]!;
      activeIds.add(item.id);
      const itemRecord = ensureItemRecord(record, item);
      const itemGeom = itemGeomByKey.get(itemKey(stack.id, item.id));
      const windowInfo = itemGeom?.window ?? resolveLayerWindow(item);
      const isWindow = windowInfo !== null;
      syncItemStructure(itemRecord, isWindow, itemDisplayTitle(item));
      const el = itemRecord.el;
      const follow = itemGeom?.follow ?? resolveStackItemFollow(item);
      const world = itemGeom?.world ?? resolveStackItemWorld(item);
      const visible = itemGeom?.visible ?? item.visible !== false;
      const hidden = itemGeom?.hidden || false;
      const interactive = itemGeom?.interactive ?? (visible && !isWindow);
      const opacity = itemGeom?.opacity ?? 1;
      const pointerEvents =
        itemGeom?.pointerEvents ?? (item.pointerEvents === "none" ? "none" : "auto");
      const localX = (itemGeom?.box.x ?? stackBoxX) - stackBoxX;
      const localY = (itemGeom?.box.y ?? stackBoxY) - stackBoxY;
      const width = isWindow && windowInfo
        ? windowInfo.state === "maximized"
          ? (geometry.viewport.width || itemGeom?.box.width || windowInfo.width)
          : windowInfo.width
        : itemGeom?.box.width ?? Math.max(0, geometry.viewport.width - localX);
      const height = isWindow && windowInfo
        ? windowInfo.state === "maximized"
          ? (geometry.viewport.height || itemGeom?.box.height || windowInfo.height)
          : windowInfo.height
        : itemGeom?.box.height ?? Math.max(0, geometry.viewport.height - localY);
      el.style.left = px(localX);
      el.style.top = px(localY);
      el.style.width = px(width);
      el.style.height = px(height);
      el.style.zIndex = String(index + 1);
      el.style.opacity = String(opacity);
      el.dataset.layerOpacity = String(opacity);
      el.dataset.layerPointerEvents = pointerEvents;
      el.dataset.stackFollow = follow ? "true" : "false";
      el.dataset.layerFollow = follow ? "true" : "false";
      el.dataset.stackId = stack.id;
      el.dataset.stackItemId = item.id;
      el.dataset.nodeId = item.nodeId;
      if (world.x !== 0) el.dataset.layerWorldX = String(world.x);
      else delete el.dataset.layerWorldX;
      if (world.y !== 0) el.dataset.layerWorldY = String(world.y);
      else delete el.dataset.layerWorldY;
      el.classList.toggle("is-layer-pinned", !follow);
      el.classList.toggle("is-layer-hidden", !visible || hidden);
      if (!visible || hidden) el.dataset.layerHidden = "true";
      else delete el.dataset.layerHidden;
      const minimized = windowInfo?.state === "minimized";
      if (isWindow && windowInfo) {
        el.classList.add("is-window");
        el.dataset.layerWindow = "true";
        el.dataset.windowState = windowInfo.state ?? "normal";
      } else {
        el.classList.remove("is-window");
        delete el.dataset.layerWindow;
        delete el.dataset.windowState;
      }
      el.classList.toggle("is-layer-minimized", minimized);
      if (minimized) el.dataset.layerMinimized = "true";
      else delete el.dataset.layerMinimized;
      el.classList.toggle("is-active", stack.activeItemId === item.id);
      const itemInert = !interactive || hidden || !visible;
      el.toggleAttribute("inert", itemInert);
      el.setAttribute("aria-hidden", itemInert ? "true" : "false");
      orderedEls.push(el);
      const child = currentDoc.nodes[item.nodeId];
      if (child) {
        renderDocNode(layer, child.id, itemRecord.contentEl, stack.id, item.id);
      }
    }
    for (const [itemId, existing] of record.items) {
      if (activeIds.has(itemId)) continue;
      existing.el.remove();
      record.items.delete(itemId);
    }
    const actual = Array.from(record.el.children).filter(
      (child): child is HTMLElement =>
        Boolean((child as HTMLElement).classList?.contains("nl-stack-item")),
    );
    if (
      actual.length === orderedEls.length &&
      actual.some((el, index) => el !== orderedEls[index])
    ) {
      for (let index = 0; index < orderedEls.length; index += 1) {
        const desired = orderedEls[index]!;
        const reference = actual[index] ?? null;
        if (desired === reference) continue;
        const from = actual.indexOf(desired);
        record.el.insertBefore(desired, reference);
        if (from >= 0) {
          actual.splice(from, 1);
          actual.splice(index, 0, desired);
        }
      }
    }
  }

  function buildCustomContext(
    record: CustomRecord,
    node: CustomLayoutNode,
    layer: Layer,
  ): StageNodeContext {
    const spec = getNodeSpec(node.kind, options.nodeSpecs);
    const addCleanup = (fn: () => void): void => {
      addCustomCleanup(record, fn);
    };
    return {
      node,
      nodeId: node.id,
      kind: node.kind,
      layerId: layer.id,
      layer,
      root: record.el,
      element: record.el,
      body: record.body,
      slot: record.body,
      host,
      ...(spec !== undefined ? { spec } : {}),
      onDestroy: addCleanup,
      registerCleanup: addCleanup,
    };
  }

  function ensureCustomRecord(node: CustomLayoutNode, layer: Layer): CustomRecord {
    renderedCustoms.add(node.id);
    let record = customRecords.get(node.id);
    if (!record) {
      const el = createEl(ownerDoc, "div", "nl-custom-node", {
        "data-node-id": node.id,
        "data-node-kind": node.kind,
        "data-layer-id": layer.id,
        "data-nl-part": "custom-node",
      });
      const body = createEl(ownerDoc, "div", "nl-custom-node-body", {
        "data-nl-part": "custom-node-body",
      });
      el.appendChild(body);
      const cleanups: Array<() => void> = [];
      record = {
        kind: "custom",
        id: node.id,
        el,
        body,
        node,
        layerId: layer.id,
        context: null,
        update: null,
        cleanups,
        disposed: false,
      };
      customRecords.set(node.id, record);
      const context = buildCustomContext(record, node, layer);
      record.context = context;
      const result = options.renderNode?.(context);
      if (typeof result === "function") {
        cleanups.push(result);
      } else if (isElementLike(result)) {
        if (typeof body.contains === "function" && body.contains(result)) {
          // already inserted by host
        } else if (result.parentElement !== body) {
          body.appendChild(result);
        }
      } else if (isRenderUpdater<StageNodeContext>(result)) {
        const updater = result;
        record.update = (nextContext) => updater.update?.(nextContext);
      }
      el.addEventListener("click", (event) => {
        stop(event);
      });
    } else {
      const changed = record.node !== node || record.layerId !== layer.id;
      record.node = node;
      record.layerId = layer.id;
      record.el.dataset.nodeKind = node.kind;
      record.el.dataset.layerId = layer.id;
      if (changed) {
        const context = record.context ?? buildCustomContext(record, node, layer);
        context.node = node;
        context.nodeId = node.id;
        context.kind = node.kind;
        context.layerId = layer.id;
        context.layer = layer;
        const spec = getNodeSpec(node.kind, options.nodeSpecs);
        if (spec !== undefined) context.spec = spec;
        else delete context.spec;
        record.context = context;
        if (record.update) {
          try {
            record.update(context);
          } catch {
            // updater failures must not break rendering
          }
        }
      }
    }
    return record;
  }

  function renderedNodeElement(nodeId: NodeId): HTMLElement | null {
    return (
      paneRecords.get(nodeId)?.el ??
      stackRecords.get(nodeId)?.el ??
      customRecords.get(nodeId)?.el ??
      null
    );
  }

  function applyCustomChildRect(
    childEl: HTMLElement,
    rect: NodeSpecRect | undefined,
  ): void {
    if (rect) {
      childEl.style.position = "absolute";
      childEl.style.left = px(rect.x);
      childEl.style.top = px(rect.y);
      childEl.style.width = px(rect.width);
      childEl.style.height = px(rect.height);
      childEl.style.right = "auto";
      childEl.style.bottom = "auto";
      childEl.dataset.nlCustomPositioned = "true";
      return;
    }
    if (childEl.dataset.nlCustomPositioned !== "true") return;
    childEl.style.position = "";
    childEl.style.left = "";
    childEl.style.top = "";
    childEl.style.width = "";
    childEl.style.height = "";
    childEl.style.right = "";
    childEl.style.bottom = "";
    delete childEl.dataset.nlCustomPositioned;
  }

  function renderCustomNode(
    layer: Layer,
    node: CustomLayoutNode,
    parent: HTMLElement,
  ): void {
    const record = ensureCustomRecord(node, layer);
    if (record.el.parentElement !== parent) parent.appendChild(record.el);
    const spec = getNodeSpec(node.kind, options.nodeSpecs);
    const childRects = new Map<NodeId, NodeSpecRect>();
    let hasChildRects = false;
    if (spec?.layoutChildren) {
      const customGeom = geometry.customsById[node.id];
      const localRect: NodeSpecRect = customGeom
        ? { x: 0, y: 0, width: customGeom.box.width, height: customGeom.box.height }
        : { x: 0, y: 0, width: viewport().width, height: viewport().height };
      const laidOut = spec.layoutChildren(node, localRect, currentDoc);
      if (Array.isArray(laidOut)) {
        hasChildRects = true;
        for (const entry of laidOut) {
          if (!entry || typeof entry.nodeId !== "string" || !entry.rect) continue;
          childRects.set(entry.nodeId, entry.rect);
        }
      }
    }
    const childIds = getNodeChildIds(node, options.nodeSpecs);
    for (const childId of childIds) {
      renderDocNode(layer, childId, record.body);
      const childEl = renderedNodeElement(childId);
      if (!childEl) continue;
      if (hasChildRects) applyCustomChildRect(childEl, childRects.get(childId));
      else applyCustomChildRect(childEl, undefined);
    }
  }

  function renderDocNode(
    layer: Layer,
    nodeId: NodeId,
    parent: HTMLElement,
    stackId?: NodeId,
    itemId?: LayerId,
  ): void {
    const node = currentDoc.nodes[nodeId];
    if (!node) return;
    if (isPaneNode(node)) renderPaneNode(layer, node.id, parent, stackId, itemId);
    else if (isStackNode(node)) renderStackNode(layer, node.id, parent);
    else renderCustomNode(layer, node as CustomLayoutNode, parent);
  }

  function applyLayerAttributes(
    record: LayerRecord,
    layer: Layer,
    activeId: LayerId,
    zIndex: number,
  ): void {
    const el = record.el;
    const isWindow = resolveLayerWindow(layer) !== null;
    ensureWindowSkeleton(record, isWindow);
    el.style.zIndex = String(zIndex + 1);
    const opacity = resolveLayerOpacity(layer);
    el.style.opacity = String(opacity);
    el.dataset.layerOpacity = String(opacity);
    const pointerEvents = resolveLayerPointerEvents(layer);
    el.dataset.layerPointerEvents = pointerEvents;
    const follow = resolveLayerFollow(layer);
    el.dataset.layerFollow = follow ? "true" : "false";
    el.classList.toggle("is-layer-pinned", !follow);
    const world = resolveLayerWorld(layer);
    if (world.x !== 0) el.dataset.layerWorldX = String(world.x);
    else delete el.dataset.layerWorldX;
    if (world.y !== 0) el.dataset.layerWorldY = String(world.y);
    else delete el.dataset.layerWorldY;
    const visible = isLayerVisible(layer);
    const layerWindow = resolveLayerWindow(layer);
    const minimized = isLayerWindowMinimized(layer);
    if (layer.name !== undefined) {
      el.dataset.layerName = layer.name;
      el.setAttribute("aria-label", layer.name);
    } else {
      delete el.dataset.layerName;
      el.removeAttribute("aria-label");
    }
    if (layerWindow) {
      el.classList.add("is-window");
      el.dataset.layerWindow = "true";
      el.dataset.windowState = layerWindow.state ?? "normal";
      if (record.barTitle) record.barTitle.textContent = layer.name ?? layer.id;
    } else {
      el.classList.remove("is-window");
      delete el.dataset.layerWindow;
      delete el.dataset.windowState;
    }
    el.classList.toggle("is-layer-minimized", minimized);
    if (minimized) el.dataset.layerMinimized = "true";
    else delete el.dataset.layerMinimized;
    const root = currentDoc.nodes[layer.rootId];
    const isGroup = isStackNode(root);
    el.classList.toggle("is-layer-group", isGroup);
    if (isGroup) el.dataset.layerGroup = "true";
    else delete el.dataset.layerGroup;
    const active =
      layer.id === activeId &&
      isLayerVisible(layer) &&
      !minimized &&
      layer.detached !== true;
    el.classList.toggle("is-active", active);
    el.classList.toggle("is-layer-hidden", !visible);
    if (visible) delete el.dataset.layerHidden;
    else el.dataset.layerHidden = "true";
    const disabled = !visible || minimized || pointerEvents === "none";
    el.toggleAttribute("inert", disabled);
    el.setAttribute("aria-hidden", disabled ? "true" : "false");
  }

  function layerOrigin(
    layer: Layer,
  ): { x: number; y: number; pinned: boolean; width: number; height: number } {
    const vp = geometry.viewport;
    const layerWindow = resolveLayerWindow(layer);
    if (isLayerWindowMaximized(layer)) {
      return { x: camera.x, y: camera.y, pinned: true, width: vp.width, height: vp.height };
    }
    const world = worldPreviews.get(layer.id) ?? resolveLayerWorld(layer);
    const follow = resolveLayerFollow(layer);
    const width = layerWindow ? layerWindow.width : vp.width;
    const height = layerWindow ? layerWindow.height : vp.height;
    if (!follow) {
      return { x: camera.x + world.x, y: camera.y + world.y, pinned: true, width, height };
    }
    return { x: world.x, y: world.y, pinned: false, width, height };
  }

  function applyLayerFrame(record: LayerRecord, layer: Layer): void {
    const origin = layerOrigin(layer);
    record.el.style.left = px(origin.x);
    record.el.style.top = px(origin.y);
    record.el.style.width = px(origin.width);
    record.el.style.height = px(origin.height);
    record.track.style.width = px(origin.width);
    record.track.style.height = px(origin.height);
  }

  function syncStackPins(
    stackId: NodeId,
    originX: number,
    originY: number,
    ancestorPinned: boolean,
    visited: Set<NodeId>,
  ): void {
    if (visited.has(stackId)) return;
    visited.add(stackId);
    const stack = currentDoc.nodes[stackId];
    if (!isStackNode(stack)) return;
    const record = stackRecords.get(stack.id);
    if (!record) return;
    for (const item of stack.items) {
      const itemRecord = record.items.get(item.id);
      if (!itemRecord) continue;
      const follow = resolveStackItemFollow(item);
      const itemPinned = !ancestorPinned && !follow;
      if (itemPinned) {
        setTranslate(itemRecord.el, camera.x - originX, camera.y - originY);
      } else {
        itemRecord.el.style.transform = "";
      }
      const child = currentDoc.nodes[item.nodeId];
      if (child?.kind === "stack") {
        const world = resolveStackItemWorld(item);
        syncStackPins(
          child.id,
          originX + world.x,
          originY + world.y,
          ancestorPinned || itemPinned,
          visited,
        );
      }
    }
  }

  function writeCanvasTransform(): void {
    canvasSlot.style.transform = `translate3d(${round(-camera.x)}px, ${round(-camera.y)}px, 0)`;
  }

  function applyCameraAndPins(): void {
    writeCanvasTransform();
    for (const [layerId, record] of layerRecords) {
      const layer = findLayer(layerId);
      if (!layer) continue;
      applyLayerFrame(record, layer);
      const root = currentDoc.nodes[layer.rootId];
      if (root?.kind === "stack") {
        const origin = layerOrigin(layer);
        syncStackPins(root.id, origin.x, origin.y, origin.pinned, new Set());
      }
    }
  }

  function render(): void {
    if (destroyed) return;
    const vp = viewport();
    geometry = computeStageGeometry(currentDoc, vp, options.nodeSpecs);
    camera = clampCanvasCamera(camera, geometry.canvasBounds, vp);
    renderedPanes = new Set();
    renderedStacks = new Set();
    renderedCustoms = new Set();
    const orderedLayerEls: HTMLElement[] = [];
    for (let index = 0; index < currentDoc.layers.length; index += 1) {
      const layer = currentDoc.layers[index]!;
      if (layer.detached === true) continue;
      let record = layerRecords.get(layer.id);
      if (!record) record = createLayerRecord(layer);
      applyLayerAttributes(record, layer, currentDoc.activeLayerId, index);
      renderDocNode(layer, layer.rootId, record.track);
      orderedLayerEls.push(record.el);
    }
    disposeUnused();
    const actualLayerEls = Array.from(canvasSlot.children).filter(
      (child): child is HTMLElement =>
        Boolean((child as HTMLElement).classList?.contains("nl-layer")),
    );
    if (
      actualLayerEls.length === orderedLayerEls.length &&
      actualLayerEls.some((el, index) => el !== orderedLayerEls[index])
    ) {
      for (let index = 0; index < orderedLayerEls.length; index += 1) {
        const desired = orderedLayerEls[index]!;
        const reference = actualLayerEls[index] ?? null;
        if (desired === reference) continue;
        const from = actualLayerEls.indexOf(desired);
        canvasSlot.insertBefore(desired, reference);
        if (from >= 0) {
          actualLayerEls.splice(from, 1);
          actualLayerEls.splice(index, 0, desired);
        }
      }
    }
    applyCameraAndPins();
    if (postCommitQueue.length > 0) {
      const queue = postCommitQueue;
      postCommitQueue = [];
      for (const fn of queue) runCleanupSafely(fn);
    }
  }

  function setCameraInternal(next: CanvasCamera): void {
    camera = clampCanvasCamera(next, geometry.canvasBounds, viewport());
    applyCameraAndPins();
  }

  function releaseCapture(el: HTMLElement, pointerId: number | undefined): void {
    if (pointerId === undefined) return;
    try {
      if (el.hasPointerCapture?.(pointerId)) el.releasePointerCapture?.(pointerId);
    } catch {
      // best effort
    }
  }

  function clearPan(): void {
    const state = panGesture;
    if (!state) return;
    panGesture = null;
    releaseCapture(state.grabEl, state.pointerId);
    delete container.dataset.canvasPanning;
  }

  function finishDrag(commit: boolean): void {
    const state = dragGesture;
    if (!state) return;
    dragGesture = null;
    releaseCapture(state.grabEl, state.pointerId);
    delete container.dataset.windowDrag;
    worldPreviews.delete(state.value.layerId);
    applyCameraAndPins();
    if (!commit || !state.moved) return;
    const x = Math.round(state.value.x);
    const y = Math.round(state.value.y);
    if (x === Math.round(state.value.startWorldX) && y === Math.round(state.value.startWorldY)) {
      return;
    }
    emit({
      type: "setLayerWorld",
      layerId: state.value.layerId,
      world: { x, y },
    });
  }

  function finishResize(commit: boolean): void {
    const state = resizeGesture;
    if (!state) return;
    resizeGesture = null;
    releaseCapture(state.grabEl, state.pointerId);
    const layer = findLayer(state.value.layerId);
    if (layer) {
      const record = layerRecords.get(layer.id);
      if (record) applyLayerFrame(record, layer);
    }
    if (!commit || !state.moved) return;
    const width = Math.round(state.value.width);
    const height = Math.round(state.value.height);
    if (width === Math.round(state.value.startWidth) && height === Math.round(state.value.startHeight)) {
      return;
    }
    emit({
      type: "setLayerWindow",
      layerId: state.value.layerId,
      window: { width, height },
    });
  }

  function cancelGestures(): void {
    clearPan();
    finishDrag(false);
    finishResize(false);
  }

  function onPointerDown(event: Event): void {
    if (destroyed) return;
    const e = event as PointerEvent;
    const target = (event.target as EventTarget | null) ?? null;
    const button = typeof e.button === "number" ? e.button : 0;
    if (button === 1 && e.altKey === true) {
      if (panGesture || dragGesture || resizeGesture) return;
      if (closestElement(target, "input, textarea, select, button, a[href], [contenteditable='true']")) {
        return;
      }
      prevent(event);
      stop(event);
      panGesture = {
        pointerId: e.pointerId,
        startClientX: e.clientX ?? 0,
        startClientY: e.clientY ?? 0,
        grabEl: container,
        moved: false,
        value: { startCamera: { x: camera.x, y: camera.y } },
      };
      container.dataset.canvasPanning = "true";
      try {
        container.setPointerCapture?.(e.pointerId);
      } catch {
        // best effort
      }
      return;
    }
    if (button !== 0) return;
    if (panGesture || dragGesture || resizeGesture) return;

    const resizeHandle = closestElement(target, ".nl-window-resize");
    if (resizeHandle && !resizeHandle.closest(".nl-stack-item")) {
      const layerEl = closestElement(resizeHandle, ".nl-layer");
      const layerId = layerEl?.dataset.layerId;
      const layer = layerId ? findLayer(layerId) : null;
      const layerWindow = layer ? resolveLayerWindow(layer) : null;
      const direction = resizeHandle.dataset.windowResize;
      if (
        layer &&
        layerId &&
        layerEl &&
        layerWindow &&
        layerWindow.state === undefined &&
        (direction === "e" || direction === "s" || direction === "se")
      ) {
        prevent(event);
        stop(event);
        const trackEl = layerEl.querySelector<HTMLElement>(".nl-layer-track") ?? layerEl;
        resizeGesture = {
          pointerId: e.pointerId,
          startClientX: e.clientX ?? 0,
          startClientY: e.clientY ?? 0,
          grabEl: resizeHandle,
          moved: false,
          value: {
            layerId,
            layerEl,
            trackEl,
            direction,
            startWidth: layerWindow.width,
            startHeight: layerWindow.height,
            width: layerWindow.width,
            height: layerWindow.height,
          },
        };
        try {
          resizeHandle.setPointerCapture?.(e.pointerId);
        } catch {
          // best effort
        }
        return;
      }
    }

    const bar = closestElement(target, ".nl-window-bar");
    if (bar && !bar.closest(".nl-stack-item")) {
      if (closestElement(target, "button, input, textarea, select, a[href], [data-no-drag]")) {
        return;
      }
      const layerEl = closestElement(bar, ".nl-layer");
      const layerId = layerEl?.dataset.layerId;
      const layer = layerId ? findLayer(layerId) : null;
      const layerWindow = layer ? resolveLayerWindow(layer) : null;
      if (
        layer &&
        layerId &&
        layerEl &&
        layerWindow &&
        layerWindow.state === undefined &&
        isLayerInteractive(layer)
      ) {
        prevent(event);
        stop(event);
        const world = resolveLayerWorld(layer);
        dragGesture = {
          pointerId: e.pointerId,
          startClientX: e.clientX ?? 0,
          startClientY: e.clientY ?? 0,
          grabEl: layerEl,
          moved: false,
          value: {
            layerId,
            layerEl,
            startWorldX: world.x,
            startWorldY: world.y,
            x: world.x,
            y: world.y,
          },
        };
        container.dataset.windowDrag = "true";
        try {
          layerEl.setPointerCapture?.(e.pointerId);
        } catch {
          // best effort
        }
        if (currentDoc.activeLayerId !== layerId) {
          emit({ type: "focusLayer", layerId });
        }
      }
    }
  }

  function onPointerMove(event: Event): void {
    if (destroyed) return;
    const e = event as PointerEvent;
    if (panGesture && pointerMatches(panGesture, event)) {
      prevent(event);
      const dx = (e.clientX ?? 0) - panGesture.startClientX;
      const dy = (e.clientY ?? 0) - panGesture.startClientY;
      camera = clampCanvasCamera(
        { x: panGesture.value.startCamera.x - dx, y: panGesture.value.startCamera.y - dy },
        geometry.canvasBounds,
        viewport(),
      );
      applyCameraAndPins();
      return;
    }
    if (dragGesture && pointerMatches(dragGesture, event)) {
      prevent(event);
      const dx = (e.clientX ?? 0) - dragGesture.startClientX;
      const dy = (e.clientY ?? 0) - dragGesture.startClientY;
      const x = dragGesture.value.startWorldX + dx;
      const y = dragGesture.value.startWorldY + dy;
      dragGesture.value.x = x;
      dragGesture.value.y = y;
      if (Math.abs(dx) >= 0.5 || Math.abs(dy) >= 0.5) dragGesture.moved = true;
      worldPreviews.set(dragGesture.value.layerId, { x, y });
      applyCameraAndPins();
      return;
    }
    if (resizeGesture && pointerMatches(resizeGesture, event)) {
      prevent(event);
      const dx = (e.clientX ?? 0) - resizeGesture.startClientX;
      const dy = (e.clientY ?? 0) - resizeGesture.startClientY;
      const value = resizeGesture.value;
      const width =
        value.direction === "s"
          ? value.startWidth
          : Math.max(minWindowWidth, value.startWidth + dx);
      const height =
        value.direction === "e"
          ? value.startHeight
          : Math.max(minWindowHeight, value.startHeight + dy);
      value.width = width;
      value.height = height;
      if (Math.abs(width - value.startWidth) >= 0.5 || Math.abs(height - value.startHeight) >= 0.5) {
        resizeGesture.moved = true;
      }
      value.layerEl.style.width = px(width);
      value.layerEl.style.height = px(height);
      value.trackEl.style.width = px(width);
      value.trackEl.style.height = px(height);
    }
  }

  function onPointerUp(event: Event): void {
    if (destroyed) return;
    if (panGesture && pointerMatches(panGesture, event)) {
      clearPan();
      return;
    }
    if (dragGesture && pointerMatches(dragGesture, event)) {
      finishDrag(true);
      return;
    }
    if (resizeGesture && pointerMatches(resizeGesture, event)) {
      finishResize(true);
    }
  }

  function onPointerCancel(event: Event): void {
    if (destroyed) return;
    if (panGesture && pointerMatches(panGesture, event)) clearPan();
    if (dragGesture && pointerMatches(dragGesture, event)) finishDrag(false);
    if (resizeGesture && pointerMatches(resizeGesture, event)) finishResize(false);
  }

  function onKeyDown(event: Event): void {
    if (destroyed) return;
    const key = (event as KeyboardEvent).key;
    if (key !== "Escape") return;
    if (!panGesture && !dragGesture && !resizeGesture) return;
    prevent(event);
    cancelGestures();
  }

  function onWindowBlur(): void {
    if (destroyed) return;
    cancelGestures();
  }

  function onResize(): void {
    if (destroyed) return;
    render();
  }

  const listeners: Array<{
    target: EventTarget;
    type: string;
    handler: EventListener;
    capture?: boolean;
  }> = [];
  function listen(
    target: EventTarget | undefined | null,
    type: string,
    handler: (event: Event) => void,
    capture = false,
  ): void {
    if (!target || typeof target.addEventListener !== "function") return;
    const listener = handler as EventListener;
    target.addEventListener(type, listener, capture);
    listeners.push({ target, type, handler: listener, ...(capture ? { capture } : {}) });
  }

  listen(container, "pointerdown", onPointerDown);
  listen(container, "keydown", onKeyDown);
  if (win) {
    listen(win, "pointermove", onPointerMove);
    listen(win, "pointerup", onPointerUp);
    listen(win, "pointercancel", onPointerCancel);
    listen(win, "keydown", onKeyDown, true);
    listen(win, "blur", onWindowBlur);
    listen(win, "resize", onResize);
  } else if (ownerDoc.defaultView) {
    listen(ownerDoc.defaultView, "pointermove", onPointerMove);
  }

  const ResizeObserverCtor = (() => {
    const candidate = (globalThis as { ResizeObserver?: new (cb: () => void) => {
      observe(el: Element): void;
      disconnect(): void;
    } }).ResizeObserver;
    return typeof candidate === "function" ? candidate : undefined;
  })();
  if (ResizeObserverCtor) {
    try {
      const observer = new ResizeObserverCtor(() => {
        if (destroyed) return;
        render();
      });
      observer.observe(container);
      resizeObserver = observer;
    } catch {
      resizeObserver = null;
    }
  }

  render();

  const controls: StageControls = {
    getCamera() {
      return { x: camera.x, y: camera.y };
    },
    setCamera(next) {
      if (destroyed) return;
      setCameraInternal(next);
    },
    panCamera(deltaX, deltaY) {
      if (destroyed) return;
      setCameraInternal({ x: camera.x + deltaX, y: camera.y + deltaY });
    },
    fitCamera() {
      if (destroyed) return;
      const bounds = geometry.canvasBounds;
      if (!bounds) {
        setCameraInternal({ x: 0, y: 0 });
        return;
      }
      const vp = viewport();
      const target = canvasCameraForRect(
        {
          x: bounds.left,
          y: bounds.top,
          width: Math.max(0, bounds.right - bounds.left),
          height: Math.max(0, bounds.bottom - bounds.top),
        },
        vp,
        bounds,
      );
      setCameraInternal(target);
    },
    revealLayer(layerId) {
      if (destroyed) return;
      const layer = findLayer(layerId);
      if (!layer || !isLayerLive(layer)) return;
      const vp = viewport();
      const frame = canvasFrameForLayer(layer, vp.width, vp.height);
      if (frame.width <= 0 || frame.height <= 0) return;
      const view = camera;
      const inside =
        frame.x >= view.x - 0.5 &&
        frame.y >= view.y - 0.5 &&
        frame.x + frame.width <= view.x + vp.width + 0.5 &&
        frame.y + frame.height <= view.y + vp.height + 0.5;
      if (inside) return;
      const target = canvasCameraForRect(frame, vp, geometry.canvasBounds);
      setCameraInternal(target);
    },
    getCanvasBounds() {
      const bounds = geometry.canvasBounds;
      return bounds ? { ...bounds } : null;
    },
    setTheme(mode) {
      if (destroyed) return;
      runtimeThemeOverride = true;
      applyTheme(mode);
    },
    get themeMode() {
      return themeMode;
    },
    get theme() {
      return resolvedTheme;
    },
    setDensity(mode) {
      if (destroyed) return;
      runtimeDensityOverride = true;
      applyDensity(mode);
    },
    get densityMode() {
      return densityMode;
    },
    get density() {
      return resolvedDensity;
    },
    getViewport() {
      return viewport();
    },
  };

  const handle: StageHandle = {
    element: container,
    root: container,
    controls,
    host,
    get doc() {
      return currentDoc;
    },
    get geometry() {
      return geometry;
    },
    getLayerElement(layerId) {
      return layerRecords.get(layerId)?.el ?? null;
    },
    getPaneElement(paneId) {
      return paneRecords.get(paneId)?.el ?? null;
    },
    getCustomNodeElement(nodeId) {
      return customRecords.get(nodeId)?.el ?? null;
    },
    update(nextDoc) {
      if (destroyed) return;
      currentDoc = nextDoc;
      if (!runtimeThemeOverride) {
        const nextTheme = options.theme ?? currentDoc.ui?.theme ?? "auto";
        if (nextTheme !== themeMode) applyTheme(nextTheme);
      }
      if (!runtimeDensityOverride) {
        const nextDensity = options.density ?? currentDoc.ui?.density ?? "auto";
        if (nextDensity !== densityMode) applyDensity(nextDensity);
      }
      render();
    },
    destroy() {
      if (destroyed) return;
      destroyed = true;
      cancelGestures();
      for (const entry of listeners) {
        entry.target.removeEventListener(entry.type, entry.handler, entry.capture);
      }
      listeners.length = 0;
      resizeObserver?.disconnect();
      resizeObserver = null;
      for (const record of paneRecords.values()) disposePaneRecord(record);
      paneRecords.clear();
      for (const record of customRecords.values()) disposeCustomRecord(record);
      customRecords.clear();
      stackRecords.clear();
      postCommitQueue = [];
      layerRecords.clear();
      worldPreviews.clear();
      backgroundCleanup?.();
      backgroundCleanup = null;
      container.replaceChildren();
      container.classList.remove("nl-root");
      delete container.dataset.theme;
      delete container.dataset.themeMode;
      delete container.dataset.density;
      delete container.dataset.densityMode;
      delete container.dataset.windowDrag;
      delete container.dataset.canvasPanning;
    },
  };
  return handle;
}
