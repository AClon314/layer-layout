/**
 * Global layer-manager data source and pure stack-layer planners.
 *
 * Every planner returns a validated `StackCommand` (or `null`) so the same
 * interactive-active-layer / hidden-entity / stack invariants are enforced in
 * one place.
 */
import {
  applyStackCommand,
  validateStackCommand,
} from "./commands.ts";
import {
  cloneNodeWithSpecs,
  getNodeChildIds,
  getNodeSpec,
  isPaneNode,
  isStackNode,
  type CustomLayoutNode,
  type NodeSpecMap,
  type StackCommand,
  type StackItemPatch,
} from "./types.ts";
import {
  createPane,
  createStack,
  firstPaneInSubtree,
  getLayer,
  getNode,
  getStack,
  isHiddenId,
  isLayerInteractive,
  isLayerLive,
  isLayerWindowMinimized,
  isStackItemVisible,
  resolveLayerPointerEvents,
  resolveLayerWorld,
  sanitizeLayerAttributes,
  sanitizePaneRecord,
  sanitizeStackRecord,
  type Layer,
  type LayerId,
  type LayerPointerEvents,
  type LayerWorld,
  type LayoutDoc,
  type LayoutNode,
  type NodeId,
  type PaneId,
  type StackItem,
  type StackNode,
} from "./primitives.ts";

const NODE_KEY_PREFIX = "no" + "de:";

export const DEFAULT_LAYER_VIEWPORT = { width: 1280, height: 720 } as const;
export const NEW_LAYER_WORLD_GAP = 64;
export const DEFAULT_LAYER_MANAGER_PAGE_LIMIT = 60;
export const DEFAULT_LAYER_VIEWPORT_WIDTH = DEFAULT_LAYER_VIEWPORT.width;
export const DEFAULT_LAYER_VIEWPORT_HEIGHT = DEFAULT_LAYER_VIEWPORT.height;

function collectUsedIds(doc: Pick<LayoutDoc, "layers" | "nodes">): Set<string> {
  const used = new Set<string>([
    ...doc.layers.map((layer) => layer.id),
    ...Object.keys(doc.nodes),
  ]);
  for (const node of Object.values(doc.nodes)) {
    if (isStackNode(node)) {
      for (const item of node.items) used.add(item.id);
    }
  }
  return used;
}

function allocateUniqueId(prefix: string, used: Set<string>): string {
  let index = 1;
  while (used.has(`${prefix}-${index}`)) index += 1;
  const id = `${prefix}-${index}`;
  used.add(id);
  return id;
}

export function visualLayers(
  doc: Pick<LayoutDoc, "layers">,
  showHidden = true,
): Layer[] {
  const layers = showHidden ? doc.layers : doc.layers.filter((layer) => !isHiddenId(layer.id));
  return [...layers].reverse();
}

export function newLayerInsertionIndex(doc: Pick<LayoutDoc, "layers">): number {
  let index = doc.layers.length;
  while (index > 0 && isHiddenId(doc.layers[index - 1]!.id)) index -= 1;
  return index;
}

export function layerDisplayName(layer: Pick<Layer, "id" | "name">): string {
  const name = typeof layer.name === "string" ? layer.name.trim() : "";
  return name.length > 0 ? name : layer.id;
}

export function normalizeLayerNameInput(raw: string): string | null {
  const trimmed = raw.trim();
  return trimmed.length > 0 ? trimmed : null;
}

export function opacityToPercent(opacity: number | null | undefined): number {
  const value = typeof opacity === "number" && Number.isFinite(opacity) ? opacity : 1;
  return Math.max(0, Math.min(100, Math.round(value * 100)));
}

export function parseOpacityPercent(raw: string): number | null {
  const trimmed = raw.trim();
  if (trimmed.length === 0) return null;
  const value = Number(trimmed);
  if (!Number.isFinite(value)) return null;
  return Math.max(0, Math.min(100, Math.round(value)));
}

export function opacityCommandValue(percent: number): number | null {
  const clamped = Math.max(0, Math.min(100, Math.round(percent)));
  return clamped >= 100 ? null : clamped / 100;
}

export function copyLayerId(
  doc: Pick<LayoutDoc, "layers" | "nodes">,
  sourceId: LayerId,
): LayerId {
  const used = new Set<string>([
    ...doc.layers.map((layer) => layer.id),
    ...Object.keys(doc.nodes),
  ]);
  const base = `${sourceId}-copy`;
  if (!used.has(base)) return base;
  let index = 2;
  while (used.has(`${base}-${index}`)) index += 1;
  return `${base}-${index}`;
}

// --- strain layer planners ------------------------------------------------

export interface NewStackLayerPlan {
  layerId: LayerId;
  rootId: NodeId;
  world: LayerWorld;
  activePaneId: PaneId | null;
  command: Extract<StackCommand, { type: "insertLayer" }>;
}

export interface DuplicateStackLayerPlan {
  layerId: LayerId;
  rootId: NodeId;
  activePaneId: PaneId | null;
  command: Extract<StackCommand, { type: "insertLayer" }>;
}

export interface NewStackLayerOptions {
  viewportWidth?: number;
  viewportHeight?: number;
  gap?: number;
  rootKind?: "stack" | "pane";
  title?: string;
  name?: string;
}

export function planNewStackLayer(
  doc: Pick<LayoutDoc, "layers" | "nodes" | "activeLayerId">,
  options: NewStackLayerOptions = {},
): NewStackLayerPlan {
  const viewportWidth =
    typeof options.viewportWidth === "number" &&
    Number.isFinite(options.viewportWidth) &&
    options.viewportWidth > 0
      ? options.viewportWidth
      : DEFAULT_LAYER_VIEWPORT.width;
  const gap =
    typeof options.gap === "number" && Number.isFinite(options.gap)
      ? options.gap
      : NEW_LAYER_WORLD_GAP;

  const live = doc.layers.filter(isLayerLive);
  let world: LayerWorld = { x: 0, y: 0 };
  if (live.length > 0) {
    let right = Number.NEGATIVE_INFINITY;
    let top = Number.POSITIVE_INFINITY;
    for (const layer of live) {
      const origin = resolveLayerWorld(layer);
      const width = layer.\u0077indow?.width ?? viewportWidth;
      right = Math.max(right, origin.x + width);
      top = Math.min(top, origin.y);
    }
    if (Number.isFinite(right) && Number.isFinite(top)) {
      world = { x: Math.round(right + gap), y: Math.round(top) };
    }
  }

  const used = collectUsedIds(doc as Pick<LayoutDoc, "layers" | "nodes">);
  const layerId = allocateUniqueId("layer", used);
  const rootKind = options.rootKind === "pane" ? "pane" : "stack";
  let rootId: NodeId;
  let root: LayoutNode;
  let activePaneId: PaneId | null = null;
  if (rootKind === "pane") {
    rootId = allocateUniqueId("pane", used);
    root = createPane({
      id: rootId,
      ...(typeof options.title === "string" ? { title: options.title } : {}),
    });
    activePaneId = rootId;
  } else {
    rootId = allocateUniqueId("stack", used);
    root = createStack(rootId, [], {});
  }
  const rawLayer: Record<string, unknown> = {
    id: layerId,
    rootId,
    activePaneId,
  };
  if (typeof options.name === "string" && options.name.trim().length > 0) {
    rawLayer.name = options.name;
  }
  if (world.x !== 0 || world.y !== 0) rawLayer.world = { ...world };
  const layer = sanitizeLayerAttributes(
    { id: layerId, rootId, activePaneId },
    rawLayer,
  );
  const command: Extract<StackCommand, { type: "insertLayer" }> = {
    type: "insertLayer",
    layer,
    nodes: { [rootId]: root },
    index: newLayerInsertionIndex(doc),
  };
  return { layerId, rootId, world, activePaneId, command };
}

function remapLayerSubtree(
  doc: LayoutDoc,
  rootId: NodeId,
  reservedIds?: Iterable<NodeId>,
  nodeSpecs?: NodeSpecMap,
): {
  rootId: NodeId;
  nodes: Record<NodeId, LayoutNode>;
  idMap: Map<NodeId, NodeId>;
} {
  const used = new Set<string>([
    ...Object.keys(doc.nodes),
    ...doc.layers.map((layer) => layer.id),
  ]);
  if (reservedIds) for (const id of reservedIds) used.add(id);
  const counters = new Map<string, number>();
  const allocate = (kind: string): NodeId => {
    const prefix = kind === "pane" ? "copy-pane-" : kind === "stack" ? "copy-stack-" : `copy-${kind}-`;
    let index = counters.get(kind) ?? 0;
    let candidate = "";
    do {
      index += 1;
      candidate = `${prefix}${index}`;
    } while (used.has(candidate));
    counters.set(kind, index);
    used.add(candidate);
    return candidate;
  };
  const kindOf = (\u006eode: LayoutNode): string | null => {
    if (isPaneNode(node)) return "pane";
    if (isStackNode(node)) return "stack";
    return getNodeSpec(node.kind, nodeSpecs) ? node.kind : null;
  };
  const idMap = new Map<NodeId, NodeId>();
  const visit = (id: NodeId): void => {
    const node = doc.nodes[id];
    if (!node || idMap.has(id)) return;
    const kind = kindOf(node);
    if (!kind) return;
    idMap.set(id, allocate(kind));
    for (const childId of getNodeChildIds(node, nodeSpecs)) visit(childId);
  };
  visit(rootId);

  const nodes: Record<NodeId, LayoutNode> = {};
  for (const [oldId, newId] of idMap) {
    const node = doc.nodes[oldId];
    if (!node) continue;
    if (isStackNode(node)) {
      const items = node.items
        .map((item) => {
          const mappedNodeId = idMap.get(item.nodeId);
          return mappedNodeId ? { ...item, nodeId: mappedNodeId } : null;
        })
        .filter((item): item is StackItem => item !== null);
      nodes[newId] = sanitizeStackRecord(
        { ...node, id: newId, items } as unknown as Record<string, unknown>,
        newId,
      );
    } else if (isPaneNode(node)) {
      const mappedStackId = node.stackId ? idMap.get(node.stackId) : undefined;
      nodes[newId] = sanitizePaneRecord(
        {
          ...node,
          id: newId,
          ...(mappedStackId !== undefined ? { stackId: mappedStackId } : {}),
        } as unknown as Record<string, unknown>,
        newId,
      );
    } else {
      const spec = getNodeSpec(node.kind, nodeSpecs);
      if (!spec) continue;
      const cloned = spec.clone
        ? spec.clone(node as CustomLayoutNode)
        : cloneNodeWithSpecs(node, nodeSpecs);
      const remapped = spec.mapChildIds
        ? spec.mapChildIds(
            cloned as CustomLayoutNode,
            (childId) => idMap.get(childId) ?? null,
          )
        : cloned;
      nodes[newId] = {
        ...(remapped as unknown as Record<string, unknown>),
        id: newId,
      } as unknown as LayoutNode;
    }
  }
  return { rootId: idMap.get(rootId) ?? rootId, nodes, idMap };
}

export function planDuplicateStackLayer(
  doc: LayoutDoc,
  sourceLayerId: LayerId,
  options: { reservedIds?: Iterable<NodeId>; nodeSpecs?: NodeSpecMap } = {},
): DuplicateStackLayerPlan | null {
  const source = doc.layers.find((layer) => layer.id === sourceLayerId);
  if (!source) return null;
  const nodeSpecs = options.nodeSpecs;
  const sourceRoot = doc.nodes[source.rootId];
  if (
    !sourceRoot ||
    (!isPaneNode(sourceRoot) &&
      !isStackNode(sourceRoot) &&
      !getNodeSpec(sourceRoot.kind, nodeSpecs))
  ) {
    return null;
  }
  const { nodes, idMap } = remapLayerSubtree(
    doc,
    source.rootId,
    options.reservedIds,
    nodeSpecs,
  );
  const rootId = idMap.get(source.rootId);
  if (!rootId || !nodes[rootId]) return null;
  const mappedActive = source.activePaneId ? (idMap.get(source.activePaneId) ?? null) : null;
  const firstPane = [...idMap.entries()].find(([oldId]) => {
    const node = doc.nodes[oldId];
    return Boolean(node && isPaneNode(node));
  });
  const activePaneId = mappedActive ?? firstPane?.[1] ?? null;
  const layerId = copyLayerId(doc, sourceLayerId);
  const rawLayer: Record<string, unknown> = {
    id: layerId,
    rootId,
    activePaneId,
  };
  if (source.name && source.name.trim().length > 0) {
    rawLayer.name = `${source.name.trim()} copy`;
  }
  if (source.visible === false) rawLayer.visible = false;
  if (source.opacity !== undefined) rawLayer.opacity = source.opacity;
  if (source.pointerEvents === "none") rawLayer.pointerEvents = "none";
  if (source.follow === false) rawLayer.follow = false;
  if (source.world) rawLayer.world = { x: source.world.x, y: source.world.y };
  if (source.\u0077indow) rawLayer.\u0077indow = { ...source.\u0077indow };
  const nextLayer = sanitizeLayerAttributes(
    { id: layerId, rootId, activePaneId },
    rawLayer,
  );
  const sourceIndex = doc.layers.findIndex((layer) => layer.id === sourceLayerId);
  const command: Extract<StackCommand, { type: "insertLayer" }> = {
    type: "insertLayer",
    layer: nextLayer,
    nodes,
    index: sourceIndex + 1,
  };
  if (validateStackCommand(doc, command, nodeSpecs) !== null) return null;
  return { layerId, rootId, activePaneId, command };
}

export function planDeleteStackLayer(
  doc: LayoutDoc,
  layerId: LayerId,
  nodeSpecs?: NodeSpecMap,
): Extract<StackCommand, { type: "removeLayer" }> | null {
  const command: Extract<StackCommand, { type: "removeLayer" }> = {
    type: "removeLayer",
    layerId,
  };
  if (validateStackCommand(doc, command, nodeSpecs) !== null) return null;
  if (applyStackCommand(doc, command, nodeSpecs) === doc) return null;
  return command;
}

function resolvePlannerLabel(
  resolver: string | undefined,
  fallback: string,
): string {
  return typeof resolver === "string" && resolver.trim().length > 0 ? resolver.trim() : fallback;
}

export function planGroupStackLayers(
  doc: LayoutDoc,
  layerIds: readonly LayerId[],
  name?: string,
  nodeSpecs?: NodeSpecMap,
): Extract<StackCommand, { type: "groupLayers" }> | null {
  if (!Array.isArray(layerIds) || layerIds.length === 0) return null;
  const used = collectUsedIds(doc);
  const groupLayerId = allocateUniqueId("group", used);
  const stackId = allocateUniqueId("stack", used);
  const trimmedName = typeof name === "string" ? name.trim() : "";
  const command: Extract<StackCommand, { type: "groupLayers" }> = {
    type: "groupLayers",
    layerIds: [...layerIds],
    groupLayerId,
    stackId,
    ...(trimmedName.length > 0 ? { name: trimmedName } : {}),
  };
  return validateStackCommand(doc, command, nodeSpecs) === null ? command : null;
}

export function planUngroupStackLayer(
  doc: LayoutDoc,
  layerId: LayerId,
  nodeSpecs?: NodeSpecMap,
): Extract<StackCommand, { type: "ungroupLayers" }> | null {
  const command: Extract<StackCommand, { type: "ungroupLayers" }> = {
    type: "ungroupLayers",
    layerId,
  };
  return validateStackCommand(doc, command, nodeSpecs) === null ? command : null;
}

export function planReorderStackLayer(
  doc: LayoutDoc,
  layerId: LayerId,
  targetIndex: number,
  showHidden = true,
  nodeSpecs?: NodeSpecMap,
): Extract<StackCommand, { type: "moveLayer" }> | null {
  const visual = visualLayers(doc, showHidden);
  const fromVisual = visual.findIndex((layer) => layer.id === layerId);
  if (fromVisual < 0 || visual.length === 0) return null;
  const target = Math.max(
    0,
    Math.min(
      visual.length - 1,
      Math.trunc(Number.isFinite(targetIndex) ? targetIndex : fromVisual),
    ),
  );
  if (target === fromVisual) return null;
  const remaining = visual.filter((layer) => layer.id !== layerId);
  const stripped = doc.layers.filter((layer) => layer.id !== layerId);
  if (remaining.length === 0 || stripped.length === 0) return null;
  let index: number;
  if (target >= remaining.length) {
    const anchor = remaining[remaining.length - 1]!;
    index = stripped.findIndex((layer) => layer.id === anchor.id);
  } else {
    const anchor = remaining[target]!;
    const anchorIndex = stripped.findIndex((layer) => layer.id === anchor.id);
    index = anchorIndex < 0 ? -1 : anchorIndex + 1;
  }
  if (index < 0) return null;
  const command: Extract<StackCommand, { type: "moveLayer" }> = {
    type: "moveLayer",
    layerId,
    index,
  };
  if (validateStackCommand(doc, command, nodeSpecs) !== null) return null;
  if (applyStackCommand(doc, command, nodeSpecs) === doc) return null;
  return command;
}

// --- actions --------------------------------------------------------------

export type StackLayerActionType =
  | "newLayer"
  | "duplicateLayer"
  | "deleteLayer"
  | "groupLayers"
  | "ungroupLayers"
  | "reorderLayer"
  | "moveLayer"
  | "renameLayer"
  | "setLayerOpacity"
  | "layerOpacity"
  | "activateLayer"
  | "focusLayer"
  | "setLayerVisible"
  | "setLayerPointerEvents"
  | "setLayerFollow"
  | "attachOverlayStack"
  | "addStackItem"
  | "moveStackItem"
  | "removeStack"
  | "removeStackItem"
  | "setStackItem"
  | "focusNode"
  | "activateNode"
  | "focusPane"
  | "removeNode"
  | "closeNode"
  | (string & {});

export interface StackLayerAction {
  type: StackLayerActionType;
  layerId?: LayerId;
  sourceLayerId?: LayerId;
  layerIds?: readonly LayerId[];
  name?: string | null;
  index?: number;
  visualIndex?: number;
  showHidden?: boolean;
  percent?: number;
  opacity?: number | null;
  visible?: boolean;
  pointerEvents?: LayerPointerEvents;
  follow?: boolean;
  rootKind?: "stack" | "pane";
  title?: string;
  viewportWidth?: number;
  viewportHeight?: number;
  gap?: number;
  stackId?: NodeId;
  itemId?: string;
  paneId?: PaneId;
  nodeId?: NodeId;
  targetId?: NodeId;
  label?: string;
  direction?: 1 | -1;
  patch?: StackItemPatch;
}

export interface StackLayerManagerPlan {
  command: StackCommand | null;
  commands: StackCommand[];
  label?: string;
  layerId?: LayerId;
  sourceLayerId?: LayerId;
  layerIds?: LayerId[];
  layer?: Layer;
  rootId?: NodeId;
  world?: LayerWorld;
  activePaneId?: PaneId | null;
  nodeId?: NodeId;
  paneId?: NodeId;
  stackId?: NodeId;
  itemId?: string;
  focusPaneId?: PaneId | null;
}

function planFromCommand(
  command: StackCommand | null,
  extras: Omit<StackLayerManagerPlan, "command" | "commands"> = {},
): StackLayerManagerPlan | null {
  if (!command) return null;
  return { ...extras, command, commands: [command] };
}

function commandChangesDoc(
  doc: LayoutDoc,
  command: StackCommand,
  nodeSpecs?: NodeSpecMap,
): boolean {
  if (validateStackCommand(doc, command, nodeSpecs) !== null) return false;
  return applyStackCommand(doc, command, nodeSpecs) !== doc;
}

function buildStackItemPatch(action: StackLayerAction): StackItemPatch | null {
  const patch: StackItemPatch = {};
  let hasField = false;
  if (action.patch) {
    Object.assign(patch, action.patch);
    hasField = true;
  }
  if (action.name !== undefined) {
    patch.name = action.name;
    hasField = true;
  }
  if (action.visible !== undefined) {
    patch.visible = action.visible;
    hasField = true;
  }
  if (action.opacity !== undefined) {
    patch.opacity = action.opacity;
    hasField = true;
  }
  if (action.pointerEvents !== undefined) {
    patch.pointerEvents = action.pointerEvents;
    hasField = true;
  }
  if (action.follow !== undefined) {
    patch.follow = action.follow;
    hasField = true;
  }
  return hasField ? patch : null;
}

function uniqueNodeId(doc: LayoutDoc, prefix: string): NodeId {
  let n = 1;
  while (doc.nodes[`${prefix}-${n}`]) n += 1;
  return `${prefix}-${n}`;
}

function uniqueItemId(doc: LayoutDoc, stack: StackNode, prefix: string): string {
  let n = 1;
  while (
    stack.items.some((entry) => entry.id === `${prefix}-${n}`) ||
    doc.nodes[`${prefix}-${n}`]
  ) {
    n += 1;
  }
  return `${prefix}-${n}`;
}

/** Plan one global stack-layer action against `doc`. */
export function planStackLayerAction(
  doc: LayoutDoc,
  action: StackLayerAction,
  nodeSpecs?: NodeSpecMap,
): StackLayerManagerPlan | null {
  if (!action || typeof action.type !== "string") return null;
  switch (action.type) {
    case "newLayer": {
      const plan = planNewStackLayer(doc, {
        ...(action.viewportWidth !== undefined ? { viewportWidth: action.viewportWidth } : {}),
        ...(action.viewportHeight !== undefined
          ? { viewportHeight: action.viewportHeight }
          : {}),
        ...(action.gap !== undefined ? { gap: action.gap } : {}),
        ...(action.rootKind !== undefined ? { rootKind: action.rootKind } : {}),
        ...(action.title !== undefined ? { title: action.title } : {}),
        ...(typeof action.name === "string" ? { name: action.name } : {}),
      });
      return {
        command: plan.command,
        commands: [plan.command],
        layerId: plan.layerId,
        rootId: plan.rootId,
        world: plan.world,
        activePaneId: plan.activePaneId,
        layer: plan.command.layer,
        label: `newLayer ${plan.layerId}`,
      };
    }
    case "duplicateLayer": {
      const sourceId = action.layerId ?? action.sourceLayerId;
      if (!sourceId) return null;
      const plan = planDuplicateStackLayer(doc, sourceId, {
        ...(nodeSpecs !== undefined ? { nodeSpecs } : {}),
      });
      if (!plan) return null;
      return {
        command: plan.command,
        commands: [plan.command],
        layerId: plan.layerId,
        sourceLayerId: sourceId,
        rootId: plan.rootId,
        activePaneId: plan.activePaneId,
        layer: plan.command.layer,
        label: `duplicateLayer ${plan.layerId}`,
      };
    }
    case "deleteLayer": {
      if (!action.layerId) return null;
      return planFromCommand(planDeleteStackLayer(doc, action.layerId, nodeSpecs), {
        layerId: action.layerId,
        label: `deleteLayer ${action.layerId}`,
      });
    }
    case "groupLayers": {
      const layerIds =
        action.layerIds ?? (action.layerId !== undefined ? [action.layerId] : []);
      const command = planGroupStackLayers(
        doc,
        layerIds,
        action.name === null ? undefined : action.name,
        nodeSpecs,
      );
      return planFromCommand(command, {
        layerIds: [...layerIds],
        ...(command ? { layerId: command.groupLayerId, nodeId: command.stackId } : {}),
      });
    }
    case "ungroupLayers": {
      if (!action.layerId) return null;
      return planFromCommand(planUngroupStackLayer(doc, action.layerId, nodeSpecs), {
        layerId: action.layerId,
      });
    }
    case "reorderLayer":
    case "moveLayer": {
      if (!action.layerId) return null;
      const target = action.visualIndex ?? action.index ?? 0;
      return planFromCommand(
        planReorderStackLayer(
          doc,
          action.layerId,
          target,
          action.showHidden ?? true,
          nodeSpecs,
        ),
        { layerId: action.layerId },
      );
    }
    case "renameLayer": {
      if (!action.layerId) return null;
      const raw = action.name === null ? "" : typeof action.name === "string" ? action.name : "";
      const command: StackCommand = {
        type: "setLayerName",
        layerId: action.layerId,
        name: normalizeLayerNameInput(raw),
      };
      return planFromCommand(commandChangesDoc(doc, command, nodeSpecs) ? command : null, {
        layerId: action.layerId,
      });
    }
    case "setLayerOpacity":
    case "layerOpacity": {
      if (!action.layerId) return null;
      let percent = action.percent;
      if (percent === undefined) {
        if (action.opacity === null || action.opacity === undefined) percent = 100;
        else percent = Math.round(action.opacity * 100);
      }
      const command: StackCommand = {
        type: "setLayerOpacity",
        layerId: action.layerId,
        opacity: opacityCommandValue(percent),
      };
      return planFromCommand(commandChangesDoc(doc, command, nodeSpecs) ? command : null, {
        layerId: action.layerId,
      });
    }
    case "activateLayer":
    case "focusLayer": {
      if (!action.layerId) return null;
      const layer = getLayer(doc, action.layerId);
      if (!layer) return null;
      if (isLayerLive(layer) && isLayerInteractive(layer)) {
        const command: StackCommand = { type: "focusLayer", layerId: layer.id };
        return planFromCommand(commandChangesDoc(doc, command, nodeSpecs) ? command : null, {
          layerId: layer.id,
        });
      }
      const canRestoreMinimized =
        isLayerWindowMinimized(layer) &&
        layer.visible !== false &&
        layer.detached !== true &&
        resolveLayerPointerEvents(layer) !== "none";
      if (!canRestoreMinimized) return null;
      const commands: StackCommand[] = [
        { type: "setLayerWindowState", layerId: layer.id, state: "normal" },
        { type: "focusLayer", layerId: layer.id },
      ];
      let current = doc;
      for (const command of commands) {
        if (validateStackCommand(current, command, nodeSpecs) !== null) return null;
        current = applyStackCommand(current, command, nodeSpecs);
      }
      return {
        command: commands[0]!,
        commands,
        layerId: layer.id,
        label: `activateLayer ${layer.id}`,
      };
    }
    case "setLayerVisible": {
      if (!action.layerId || typeof action.visible !== "boolean") return null;
      const command: StackCommand = {
        type: "setLayerVisible",
        layerId: action.layerId,
        visible: action.visible,
      };
      return planFromCommand(commandChangesDoc(doc, command, nodeSpecs) ? command : null, {
        layerId: action.layerId,
      });
    }
    case "setLayerPointerEvents": {
      if (
        !action.layerId ||
        (action.pointerEvents !== "auto" && action.pointerEvents !== "none")
      ) {
        return null;
      }
      const command: StackCommand = {
        type: "setLayerPointerEvents",
        layerId: action.layerId,
        pointerEvents: action.pointerEvents,
      };
      return planFromCommand(commandChangesDoc(doc, command, nodeSpecs) ? command : null, {
        layerId: action.layerId,
      });
    }
    case "setLayerFollow": {
      if (!action.layerId || typeof action.follow !== "boolean") return null;
      const command: StackCommand = {
        type: "setLayerFollow",
        layerId: action.layerId,
        follow: action.follow,
      };
      return planFromCommand(commandChangesDoc(doc, command, nodeSpecs) ? command : null, {
        layerId: action.layerId,
      });
    }
    case "attachOverlayStack": {
      const paneId = action.paneId ?? action.nodeId;
      if (!paneId) return null;
      const pane = getNode(doc, paneId);
      if (!pane || !isPaneNode(pane) || pane.stackId !== undefined) return null;
      const stackId = uniqueNodeId(doc, "overlay");
      const label = resolvePlannerLabel(action.label, "Overlay");
      const stack = createStack(stackId, [], { label });
      const command: StackCommand = { type: "insertStack", parentId: paneId, stack };
      return planFromCommand(commandChangesDoc(doc, command, nodeSpecs) ? command : null, {
        paneId,
        stackId,
      });
    }
    case "addStackItem": {
      const stackId = action.stackId;
      if (!stackId) return null;
      const stack = getStack(doc, stackId);
      if (!stack) return null;
      const paneId = uniqueNodeId(doc, "stack-pane");
      const itemId = uniqueItemId(doc, stack, "stack-item");
      const title = resolvePlannerLabel(action.title ?? action.label, "Item");
      const pane = createPane({ id: paneId, title });
      const command: StackCommand = {
        type: "insertStackItem",
        stackId,
        item: { id: itemId, nodeId: paneId },
        nodes: { [paneId]: pane },
      };
      return planFromCommand(commandChangesDoc(doc, command, nodeSpecs) ? command : null, {
        stackId,
        paneId,
        itemId,
      });
    }
    case "moveStackItem": {
      const stackId = action.stackId;
      const itemId = action.itemId;
      if (!stackId || !itemId) return null;
      const stack = getStack(doc, stackId);
      if (!stack) return null;
      if (action.index !== undefined) {
        const command: StackCommand = {
          type: "moveStackItem",
          stackId,
          itemId,
          index: action.index,
        };
        return planFromCommand(commandChangesDoc(doc, command, nodeSpecs) ? command : null, {
          stackId,
          itemId,
        });
      }
      if (action.direction !== undefined) {
        const from = stack.items.findIndex((entry) => entry.id === itemId);
        if (from < 0) return null;
        const target = Math.max(0, Math.min(stack.items.length - 1, from + action.direction));
        if (target === from) return null;
        const command: StackCommand = {
          type: "moveStackItem",
          stackId,
          itemId,
          index: target,
        };
        return planFromCommand(commandChangesDoc(doc, command, nodeSpecs) ? command : null, {
          stackId,
          itemId,
        });
      }
      return null;
    }
    case "removeStack": {
      if (!action.stackId) return null;
      const command: StackCommand = { type: "removeStack", stackId: action.stackId };
      return planFromCommand(commandChangesDoc(doc, command, nodeSpecs) ? command : null, {
        stackId: action.stackId,
      });
    }
    case "removeStackItem": {
      if (!action.stackId || !action.itemId) return null;
      const command: StackCommand = {
        type: "removeStackItem",
        stackId: action.stackId,
        itemId: action.itemId,
      };
      return planFromCommand(commandChangesDoc(doc, command, nodeSpecs) ? command : null, {
        stackId: action.stackId,
        itemId: action.itemId,
      });
    }
    case "setStackItem": {
      if (!action.stackId || !action.itemId) return null;
      const patch = buildStackItemPatch(action);
      if (!patch) return null;
      const command: StackCommand = {
        type: "setStackItem",
        stackId: action.stackId,
        itemId: action.itemId,
        patch,
      };
      return planFromCommand(commandChangesDoc(doc, command, nodeSpecs) ? command : null, {
        stackId: action.stackId,
        itemId: action.itemId,
      });
    }
    case "focusNode":
    case "activateNode":
    case "focusPane": {
      const nodeId = action.nodeId ?? action.targetId ?? action.paneId ?? action.stackId;
      if (!nodeId) return null;
      const node = getNode(doc, nodeId);
      if (!node) return null;
      if (isPaneNode(node)) {
        const command: StackCommand = { type: "focusPane", paneId: node.id };
        return planFromCommand(commandChangesDoc(doc, command, nodeSpecs) ? command : null, {
          nodeId: node.id,
          paneId: node.id,
          focusPaneId: node.id,
        });
      }
      const paneId = firstPaneInSubtree(doc, node.id, nodeSpecs);
      if (!paneId) return null;
      const command: StackCommand = { type: "focusPane", paneId };
      return planFromCommand(commandChangesDoc(doc, command, nodeSpecs) ? command : null, {
        nodeId: node.id,
        paneId,
        focusPaneId: paneId,
      });
    }
    case "removeNode":
    case "closeNode": {
      const nodeId = action.nodeId ?? action.targetId ?? action.paneId ?? action.stackId;
      if (!nodeId) return null;
      const node = getNode(doc, nodeId);
      if (!node || !isStackNode(node)) return null;
      const command: StackCommand = { type: "removeStack", stackId: node.id };
      return planFromCommand(commandChangesDoc(doc, command, nodeSpecs) ? command : null, {
        nodeId: node.id,
        stackId: node.id,
      });
    }
    default:
      return null;
  }
}

// --- data source ----------------------------------------------------------

export type StackLayerRowKind = "layer" | "stack" | "stack-item" | "pane" | "custom";

export interface StackLayerManagerRow {
  key: string;
  kind: StackLayerRowKind;
  id: string;
  depth: number;
  parentKey: string | null;
  layerId: LayerId | null;
  stackId?: NodeId;
  paneId?: NodeId;
  nodeId?: NodeId;
  label: string;
  hasChildren: boolean;
  childCount: number;
  expanded: boolean;
  hiddenPrefix: boolean;
  closeable: boolean;
  ungroupable: boolean;
  active: boolean;
  activePath: boolean;
  visible: boolean;
  selected: boolean;
}

export interface StackLayerManagerState {
  selectedId?: string | null;
  expandedKeys?: ReadonlySet<string> | readonly string[];
  pageLimit?: number;
  query?: string;
  showHidden?: boolean;
}

export interface StackLayerManagerCapabilities {
  readonly scopeKind: "global";
  readonly layerActions: boolean;
  readonly globalLayerActions: boolean;
  readonly canManageLayers: boolean;
  readonly layers: boolean;
  readonly newLayer: boolean;
  readonly canNewLayer: boolean;
  readonly duplicateLayer: boolean;
  readonly canDuplicateLayer: boolean;
  readonly deleteLayer: boolean;
  readonly canDeleteLayer: boolean;
  readonly groupLayers: boolean;
  readonly canGroupLayers: boolean;
  readonly ungroupLayers: boolean;
  readonly canUngroupLayers: boolean;
  readonly reorderLayer: boolean;
  readonly canReorderLayer: boolean;
  readonly renameLayer: boolean;
  readonly canRenameLayer: boolean;
  readonly setLayerOpacity: boolean;
  readonly canSetLayerOpacity: boolean;
  readonly activateLayer: boolean;
  readonly canActivateLayer: boolean;
  readonly stackActions: boolean;
  readonly canManageStacks: boolean;
  readonly addStack: boolean;
  readonly canAddStack: boolean;
  readonly attachOverlayStack: boolean;
  readonly canAttachOverlayStack: boolean;
  readonly addStackItem: boolean;
  readonly canAddStackItem: boolean;
  readonly moveStackItem: boolean;
  readonly canMoveStackItem: boolean;
  readonly removeStack: boolean;
  readonly canRemoveStack: boolean;
  readonly removeStackItem: boolean;
  readonly canRemoveStackItem: boolean;
  readonly setStackItem: boolean;
  readonly canSetStackItem: boolean;
  readonly nodeActions: boolean;
  readonly focusNode: boolean;
  readonly canFocusNode: boolean;
  readonly removeNode: boolean;
  readonly canRemoveNode: boolean;
  readonly closeNode: boolean;
  readonly reorderNode: boolean;
  readonly float: boolean;
  readonly popout: boolean;
  readonly allowedActions: ReadonlySet<string>;
}

export interface StackLayerManagerDataSource {
  readonly scope: { kind: "global" };
  readonly capabilities: StackLayerManagerCapabilities;
  getRows(state?: StackLayerManagerState): {
    rows: StackLayerManagerRow[];
    hasMore: boolean;
    totalShown: number;
  };
  planAction(action: StackLayerAction): StackLayerManagerPlan | null;
  getSummary(): { count: number };
}

const STACK_LAYER_ACTION_TYPES = [
  "newLayer",
  "duplicateLayer",
  "deleteLayer",
  "groupLayers",
  "ungroupLayers",
  "reorderLayer",
  "moveLayer",
  "renameLayer",
  "setLayerOpacity",
  "layerOpacity",
  "activateLayer",
  "focusLayer",
  "setLayerVisible",
  "setLayerPointerEvents",
  "setLayerFollow",
  "attachOverlayStack",
  "addStackItem",
  "moveStackItem",
  "removeStack",
  "removeStackItem",
  "setStackItem",
  "focusNode",
  "activateNode",
  "focusPane",
  "removeNode",
  "closeNode",
] as const;

function stackCapabilities(): StackLayerManagerCapabilities {
  return {
    scopeKind: "global",
    layerActions: true,
    globalLayerActions: true,
    canManageLayers: true,
    layers: true,
    newLayer: true,
    canNewLayer: true,
    duplicateLayer: true,
    canDuplicateLayer: true,
    deleteLayer: true,
    canDeleteLayer: true,
    groupLayers: true,
    canGroupLayers: true,
    ungroupLayers: true,
    canUngroupLayers: true,
    reorderLayer: true,
    canReorderLayer: true,
    renameLayer: true,
    canRenameLayer: true,
    setLayerOpacity: true,
    canSetLayerOpacity: true,
    activateLayer: true,
    canActivateLayer: true,
    stackActions: true,
    canManageStacks: true,
    addStack: true,
    canAddStack: true,
    attachOverlayStack: true,
    canAttachOverlayStack: true,
    addStackItem: true,
    canAddStackItem: true,
    moveStackItem: true,
    canMoveStackItem: true,
    removeStack: true,
    canRemoveStack: true,
    removeStackItem: true,
    canRemoveStackItem: true,
    setStackItem: true,
    canSetStackItem: true,
    nodeActions: true,
    focusNode: true,
    canFocusNode: true,
    removeNode: true,
    canRemoveNode: true,
    closeNode: true,
    reorderNode: false,
    float: false,
    popout: false,
    allowedActions: new Set<string>(STACK_LAYER_ACTION_TYPES),
  };
}

function normalizeExpandedKeys(value: StackLayerManagerState["expandedKeys"]): ReadonlySet<string> {
  if (value instanceof Set) return value;
  if (Array.isArray(value)) return new Set(value);
  return new Set();
}

function resolvePageLimit(value: number | undefined): number {
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) {
    return DEFAULT_LAYER_MANAGER_PAGE_LIMIT;
  }
  return Math.floor(value);
}

function labelForNode(
  doc: LayoutDoc,
  \u006eode: LayoutNode,
  nodeSpecs?: NodeSpecMap,
): string {
  if (isPaneNode(node)) return node.title ?? node.id;
  if (isStackNode(node)) {
    if (node.label !== undefined) return node.label;
    const paneId = firstPaneInSubtree(doc, node.id, nodeSpecs);
    if (paneId) {
      const pane = doc.nodes[paneId];
      return pane && isPaneNode(pane) ? (pane.title ?? paneId) : paneId;
    }
    return node.id;
  }
  const spec = getNodeSpec(node.kind, nodeSpecs);
  if (spec?.label) {
    const label = spec.label(node as CustomLayoutNode);
    if (typeof label === "string" && label.length > 0) return label;
  }
  return node.id;
}

function stackItemLabel(
  doc: LayoutDoc,
  item: StackItem,
  nodeSpecs?: NodeSpecMap,
): string {
  if (typeof item.name === "string" && item.name.trim().length > 0) return item.name.trim();
  const node = doc.nodes[item.nodeId];
  if (node) return labelForNode(doc, node, nodeSpecs);
  return item.id;
}

function rowMatchesQuery(doc: LayoutDoc, row: StackLayerManagerRow, query: string): boolean {
  const tokens = query.split(/\s+/).filter(Boolean);
  const node = row.paneId ? doc.nodes[row.paneId] : undefined;
  const paneType = node && isPaneNode(node) && node.paneType ? node.paneType : "";
  const haystack = `${row.label}\n${row.id}\n${paneType}`.toLowerCase();
  if (haystack.includes(query)) return true;
  return tokens.length > 0 && tokens.every((token) => haystack.includes(token));
}

function buildStackRows(
  doc: LayoutDoc,
  expandAll: boolean,
  expandedKeys: ReadonlySet<string>,
  showHidden: boolean,
  selectedId: string | null,
  nodeSpecs?: NodeSpecMap,
): StackLayerManagerRow[] {
  const rows: StackLayerManagerRow[] = [];
  const isExpanded = (key: string, id: string): boolean =>
    expandAll || expandedKeys.has(key) || expandedKeys.has(id);
  const hidden = (id: string, inherited: boolean): boolean =>
    inherited || isHiddenId(id);

  const makeRow = (
    base: Omit<StackLayerManagerRow, "selected">,
  ): StackLayerManagerRow => ({
    ...base,
    selected: selectedId !== null && (base.id === selectedId || base.key === selectedId),
  });

  const visitNode = (
    nodeId: NodeId,
    depth: number,
    parentKey: string | null,
    layerId: LayerId,
    inheritedHidden: boolean,
    inheritedVisible: boolean,
  ): void => {
    const node = doc.nodes[nodeId];
    if (!node) return;
    const hiddenNow = hidden(nodeId, inheritedHidden);
    if (hiddenNow && !showHidden) return;
    if (isPaneNode(node)) {
      const key = `${NODE_KEY_PREFIX}${node.id}`;
      const stackAllowed =
        node.stackId !== undefined &&
        Boolean(doc.nodes[node.stackId]) &&
        !(hidden(node.stackId, hiddenNow) && !showHidden);
      const expanded = stackAllowed && isExpanded(key, node.id);
      rows.push(
        makeRow({
          key,
          kind: "pane",
          id: node.id,
          depth,
          parentKey,
          layerId,
          paneId: node.id,
          label: labelForNode(doc, node, nodeSpecs),
          hasChildren: stackAllowed,
          childCount: stackAllowed ? 1 : 0,
          expanded,
          hiddenPrefix: hiddenNow,
          closeable: node.closeable !== false,
          ungroupable: true,
          active: doc.layers.find((layer) => layer.id === layerId)?.activePaneId === node.id,
          activePath: false,
          visible: inheritedVisible,
        }),
      );
      if (expanded && node.stackId) {
        visitNode(node.stackId, depth + 1, key, layerId, hiddenNow, inheritedVisible);
      }
      return;
    }
    if (isStackNode(node)) {
      const key = `${NODE_KEY_PREFIX}${node.id}`;
      const visibleItems = node.items.filter(
        (item) =>
          Boolean(doc.nodes[item.nodeId]) &&
          (showHidden || (!hidden(item.id, hiddenNow) && !hidden(item.nodeId, hiddenNow))),
      );
      const expanded = visibleItems.length > 0 && isExpanded(key, node.id);
      rows.push(
        makeRow({
          key,
          kind: "stack",
          id: node.id,
          depth,
          parentKey,
          layerId,
          stackId: node.id,
          label: labelForNode(doc, node, nodeSpecs),
          hasChildren: visibleItems.length > 0,
          childCount: visibleItems.length,
          expanded,
          hiddenPrefix: hiddenNow,
          closeable: true,
          ungroupable: true,
          active: false,
          activePath: false,
          visible: inheritedVisible,
        }),
      );
      if (!expanded) return;
      for (let index = node.items.length - 1; index >= 0; index -= 1) {
        const item = node.items[index]!;
        const childNode = doc.nodes[item.nodeId];
        if (!childNode) continue;
        const itemHidden =
          hiddenNow || hidden(item.id, false) || hidden(item.nodeId, false);
        if (itemHidden && !showHidden) continue;
        const itemKey = `stack-item:${node.id}:${item.id}`;
        const itemVisible = inheritedVisible && isStackItemVisible(item);
        const childAllowed = !(hidden(item.nodeId, itemHidden) && !showHidden);
        const itemExpanded = childAllowed && isExpanded(itemKey, item.id);
        rows.push(
          makeRow({
            key: itemKey,
            kind: "stack-item",
            id: item.id,
            depth: depth + 1,
            parentKey: key,
            layerId,
            stackId: node.id,
            ...(isPaneNode(childNode) ? { paneId: childNode.id } : {}),
            label: stackItemLabel(doc, item, nodeSpecs),
            hasChildren: childAllowed,
            childCount: childAllowed ? 1 : 0,
            expanded: itemExpanded,
            hiddenPrefix: itemHidden,
            closeable: isPaneNode(childNode) ? childNode.closeable !== false : true,
            ungroupable: true,
            active:
              isPaneNode(childNode) &&
              doc.layers.find((layer) => layer.id === layerId)?.activePaneId === childNode.id,
            activePath: false,
            visible: itemVisible,
          }),
        );
        if (itemExpanded) {
          visitNode(
            item.nodeId,
            depth + 2,
            itemKey,
            layerId,
            itemHidden,
            itemVisible,
          );
        }
      }
      return;
    }
    const spec = getNodeSpec(node.kind, nodeSpecs);
    if (spec) {
      const key = `${NODE_KEY_PREFIX}${node.id}`;
      const childIds = getNodeChildIds(node, nodeSpecs);
      const visibleChildIds = childIds.filter(
        (childId) =>
          Boolean(doc.nodes[childId]) &&
          (showHidden || !hidden(childId, hiddenNow)),
      );
      const expanded = visibleChildIds.length > 0 && isExpanded(key, node.id);
      rows.push(
        makeRow({
          key,
          kind: "custom",
          id: node.id,
          depth,
          parentKey,
          layerId,
          nodeId: node.id,
          label: labelForNode(doc, node, nodeSpecs),
          hasChildren: visibleChildIds.length > 0,
          childCount: visibleChildIds.length,
          expanded,
          hiddenPrefix: hiddenNow,
          closeable: true,
          ungroupable: true,
          active: false,
          activePath: false,
          visible: inheritedVisible,
        }),
      );
      if (!expanded) return;
      for (let index = childIds.length - 1; index >= 0; index -= 1) {
        const childId = childIds[index]!;
        const childNode = doc.nodes[childId];
        if (!childNode) continue;
        const childHidden = hiddenNow || hidden(childId, false);
        if (childHidden && !showHidden) continue;
        visitNode(
          childId,
          depth + 1,
          key,
          layerId,
          childHidden,
          inheritedVisible,
        );
      }
    }
  };

  for (let index = doc.layers.length - 1; index >= 0; index -= 1) {
    const layer = doc.layers[index]!;
    const layerHidden = isHiddenId(layer.id);
    if (layerHidden && !showHidden) continue;
    const root = doc.nodes[layer.rootId];
    const rootAllowed =
      Boolean(root) && !(hidden(layer.rootId, layerHidden) && !showHidden);
    const key = `layer:${layer.id}`;
    const expanded = rootAllowed && isExpanded(key, layer.id);
    const visible = layer.visible !== false;
    rows.push(
      makeRow({
        key,
        kind: "layer",
        id: layer.id,
        depth: 0,
        parentKey: null,
        layerId: layer.id,
        label: layerDisplayName(layer),
        hasChildren: rootAllowed,
        childCount: rootAllowed ? 1 : 0,
        expanded,
        hiddenPrefix: layerHidden,
        closeable: true,
        ungroupable: true,
        active: layer.id === doc.activeLayerId,
        activePath: false,
        visible,
      }),
    );
    if (expanded && rootAllowed) {
      visitNode(layer.rootId, 1, key, layer.id, layerHidden, visible);
    }
  }
  return rows;
}

export function createStackLayerManagerDataSource(
  getDoc: () => LayoutDoc,
  nodeSpecsOrOptions?: NodeSpecMap | { nodeSpecs?: NodeSpecMap },
): StackLayerManagerDataSource {
  const nodeSpecs: NodeSpecMap | undefined =
    nodeSpecsOrOptions && Object.prototype.hasOwnProperty.call(nodeSpecsOrOptions, "nodeSpecs")
      ? (nodeSpecsOrOptions as { nodeSpecs?: NodeSpecMap }).nodeSpecs
      : (nodeSpecsOrOptions as NodeSpecMap | undefined);
  const capabilities = stackCapabilities();
  return {
    scope: { kind: "global" },
    capabilities,
    getRows(state = {}) {
      const doc = getDoc();
      const pageLimit = resolvePageLimit(state.pageLimit);
      const showHidden = state.showHidden === true;
      const selectedId = state.selectedId ?? null;
      const queryRaw = typeof state.query === "string" ? state.query.trim().toLowerCase() : "";
      let rows = buildStackRows(
        doc,
        queryRaw.length > 0,
        normalizeExpandedKeys(state.expandedKeys),
        showHidden,
        selectedId,
        nodeSpecs,
      );
      if (queryRaw.length > 0) {
        rows = rows.filter((row) => rowMatchesQuery(doc, row, queryRaw));
      }
      const hasMore = rows.length > pageLimit;
      const pageRows = rows.slice(0, pageLimit);
      return { rows: pageRows, hasMore, totalShown: pageRows.length };
    },
    planAction(action) {
      return planStackLayerAction(getDoc(), action, nodeSpecs);
    },
    getSummary() {
      return { count: getDoc().layers.length };
    },
  };
}
