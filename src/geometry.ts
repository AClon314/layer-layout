/**
 * Stage geometry for the stack/layer kernel.
 *
 * Layers sit on the infinite world canvas; each live layer's world frame comes
 * from the shared `canvasFrameForLayer` helper. Inside a layer there is no
 * flow computation: StackNodes / StackItems / Panes inherit the layer's local
 * box (with StackItem world offsets applied) and carry visibility /
 * interactivity summaries. Custom nodes use their `NodeSpec.layoutChildren`.
 */
import {
  canvasFrameForLayer,
  computeCanvasBounds,
  type CanvasBounds,
  type CanvasRect,
} from "./canvas.ts";
import {
  collectSubtreePaneIds,
  isHiddenId,
  isLayerInteractive,
  isLayerLive,
  isLayerVisible,
  isLayerWindowMaximized,
  isLayerWindowMinimized,
  isStackItemInteractive,
  isStackItemVisible,
  resolveLayerFollow,
  resolveLayerOpacity,
  resolveLayerPointerEvents,
  resolveLayerWorld,
  resolveStackItemFollow,
  resolveStackItemOpacity,
  resolveStackItemPointerEvents,
  resolveStackItemWindow,
  resolveStackItemWorld,
  type Layer,
  type LayerId,
  type LayerPointerEvents,
  type LayerWindow,
  type LayerWorld,
  type LayoutDoc,
  type NodeId,
  type PaneId,
  type StackItem,
  type StackNode,
} from "./primitives.ts";
import {
  getNodeChildIds,
  getNodeSpec,
  isPaneNode,
  isStackNode,
  type CustomLayoutNode,
  type NodeSpecMap,
} from "./types.ts";

export interface StageViewport {
  width: number;
  height: number;
}

export interface StagePaneGeometry {
  kind: "pane";
  id: PaneId;
  paneId: PaneId;
  layerId: LayerId;
  /** Parent stack node id when nested inside a StackNode item. */
  stackId?: NodeId;
  /** Parent stack item id when nested inside a StackNode item. */
  itemId?: LayerId;
  parentId: NodeId | null;
  parentKind: "layer" | "pane" | "stack-item" | "custom";
  /** Layer-local box. */
  box: CanvasRect;
  /** World-space box (`layer.frame + box`). */
  frame: CanvasRect;
  depth: number;
  z: number;
  visible: boolean;
  interactive: boolean;
  hidden: boolean;
  active: boolean;
  opacity: number;
  title?: string;
  paneType?: string;
  closeable: boolean;
  overlayStackId?: NodeId;
}

export interface StageStackItemGeometry {
  kind: "stack-item";
  id: LayerId;
  itemId: LayerId;
  stackId: NodeId;
  layerId: LayerId;
  nodeId: NodeId;
  nodeKind: "pane" | "stack" | "custom" | "unknown";
  box: CanvasRect;
  frame: CanvasRect;
  depth: number;
  z: number;
  visible: boolean;
  interactive: boolean;
  hidden: boolean;
  active: boolean;
  opacity: number;
  pointerEvents: LayerPointerEvents;
  follow: boolean;
  world: LayerWorld;
  \u0077indow: LayerWindow | null;
  name?: string;
}

export interface StageCustomGeometry {
  kind: "custom";
  id: NodeId;
  \u006eode: CustomLayoutNode;
  layerId: LayerId;
  parentId: NodeId | null;
  parentKind: "layer" | "pane" | "stack-item" | "custom";
  box: CanvasRect;
  frame: CanvasRect;
  depth: number;
  visible: boolean;
  interactive: boolean;
  hidden: boolean;
  opacity: number;
  label?: string;
  childIds: NodeId[];
}

export interface StageStackGeometry {
  kind: "stack";
  id: NodeId;
  stackId: NodeId;
  layerId: LayerId;
  parentId: NodeId | null;
  parentKind: "layer" | "pane" | "stack-item" | "custom";
  box: CanvasRect;
  frame: CanvasRect;
  depth: number;
  visible: boolean;
  interactive: boolean;
  hidden: boolean;
  activeItemId: LayerId | null;
  itemIds: LayerId[];
  label?: string;
  size?: StackNode["size"];
  crossSize?: StackNode["crossSize"];
  minSize?: number;
}

export interface StageLayerGeometry {
  layerId: LayerId;
  layer: Layer;
  /** Layer-local box (`0,0,frame.width,frame.height`). */
  box: CanvasRect;
  /** World-space frame from `canvasFrameForLayer`. */
  frame: CanvasRect;
  live: boolean;
  visible: boolean;
  detached: boolean;
  minimized: boolean;
  maximized: boolean;
  interactive: boolean;
  follow: boolean;
  hidden: boolean;
  active: boolean;
  activePaneId: PaneId | null;
  activePaneVisible: boolean;
  opacity: number;
  pointerEvents: LayerPointerEvents;
  world: LayerWorld;
  \u0077indow: LayerWindow | null;
  rootKind: "pane" | "stack" | "custom" | "unknown";
  stacks: StageStackGeometry[];
  items: StageStackItemGeometry[];
  panes: StagePaneGeometry[];
  customs: StageCustomGeometry[];
  paneIds: PaneId[];
  visiblePaneIds: PaneId[];
}

export interface StageGeometry {
  viewport: StageViewport;
  /** Geometry for every layer in z-order (bottom → top). */
  layers: StageLayerGeometry[];
  /** Subset of `layers` that is live (visible, not detached, not minimized). */
  liveLayers: StageLayerGeometry[];
  /** World bounds of live following layers; `null` when empty. */
  canvasBounds: CanvasBounds | null;
  frames: Record<LayerId, CanvasRect>;
  layerById: Record<LayerId, StageLayerGeometry>;
  stacks: StageStackGeometry[];
  items: StageStackItemGeometry[];
  panes: StagePaneGeometry[];
  stacksById: Record<NodeId, StageStackGeometry>;
  panesById: Record<PaneId, StagePaneGeometry>;
  customs: StageCustomGeometry[];
  customsById: Record<NodeId, StageCustomGeometry>;
  /** Combined node geometry map keyed by node id (pane, stack or custom). */
  nodesById: Record<
    NodeId,
    StagePaneGeometry | StageStackGeometry | StageCustomGeometry
  >;
}

function sanitizeViewport(viewport: StageViewport): StageViewport {
  const width =
    typeof viewport?.width === "number" && Number.isFinite(viewport.width) && viewport.width > 0
      ? viewport.width
      : 0;
  const height =
    typeof viewport?.height === "number" && Number.isFinite(viewport.height) && viewport.height > 0
      ? viewport.height
      : 0;
  return { width, height };
}

function layerFrameOf(layer: Layer, viewport: StageViewport): CanvasRect {
  return canvasFrameForLayer(layer, viewport.width, viewport.height);
}

function worldRect(layerFrame: CanvasRect, box: CanvasRect): CanvasRect {
  return {
    x: layerFrame.x + box.x,
    y: layerFrame.y + box.y,
    width: box.width,
    height: box.height,
  };
}

interface VisitState {
  visible: boolean;
  interactive: boolean;
  hidden: boolean;
  opacity: number;
}

interface VisitContext {
  doc: LayoutDoc;
  layer: Layer;
  layerId: LayerId;
  layerFrame: CanvasRect;
  stacks: StageStackGeometry[];
  items: StageStackItemGeometry[];
  panes: StagePaneGeometry[];
  customs: StageCustomGeometry[];
  nodeSpecs?: NodeSpecMap;
  seen: Set<string>;
}

function visitNode(
  ctx: VisitContext,
  nodeId: NodeId,
  box: CanvasRect,
  depth: number,
  parentId: NodeId | null,
  parentKind: "layer" | "pane" | "stack-item" | "custom",
  inherited: VisitState,
  stackId?: NodeId,
  itemId?: LayerId,
): void {
  const node = ctx.doc.nodes[nodeId];
  if (!node) return;
  const key = `n:${nodeId}`;
  if (ctx.seen.has(key)) return;
  ctx.seen.add(key);

  const hidden = inherited.hidden || isHiddenId(nodeId);
  const visible = inherited.visible;
  const interactive = inherited.interactive;

  if (isPaneNode(node)) {
    const paneZ = ctx.panes.length;
    const paneGeom: StagePaneGeometry = {
      kind: "pane",
      id: node.id,
      paneId: node.id,
      layerId: ctx.layerId,
      parentId,
      parentKind,
      ...(stackId !== undefined ? { stackId } : {}),
      ...(itemId !== undefined ? { itemId } : {}),
      box: { ...box },
      frame: worldRect(ctx.layerFrame, box),
      depth,
      z: paneZ,
      visible,
      interactive,
      hidden,
      active: ctx.layer.activePaneId === node.id,
      opacity: inherited.opacity,
      closeable: node.closeable !== false,
      ...(node.title !== undefined ? { title: node.title } : {}),
      ...(node.paneType !== undefined ? { paneType: node.paneType } : {}),
      ...(node.stackId !== undefined ? { overlayStackId: node.stackId } : {}),
    };
    ctx.panes.push(paneGeom);
    if (node.stackId) {
      visitStack(
        ctx,
        node.stackId,
        { ...box },
        depth + 1,
        node.id,
        "pane",
        {
          ...inherited,
          hidden: hidden || isHiddenId(node.stackId),
        },
      );
    }
    return;
  }

  if (isStackNode(node)) {
    visitStack(ctx, node.id, box, depth, parentId, parentKind, inherited);
    return;
  }

  const spec = getNodeSpec(node.kind, ctx.nodeSpecs);
  if (!spec) return;
  const custom = node as unknown as CustomLayoutNode;
  const childIds = getNodeChildIds(node, ctx.nodeSpecs);
  const customGeom: StageCustomGeometry = {
    kind: "custom",
    id: custom.id,
    \u006eode: custom,
    layerId: ctx.layerId,
    parentId,
    parentKind,
    box: { ...box },
    frame: worldRect(ctx.layerFrame, box),
    depth,
    visible,
    interactive,
    hidden,
    opacity: inherited.opacity,
    ...(spec.label ? { label: spec.label(custom) } : {}),
    childIds: [...childIds],
  };
  ctx.customs.push(customGeom);

  const laidOut = spec.layoutChildren?.(custom, { ...box }, ctx.doc);
  if (Array.isArray(laidOut)) {
    for (const entry of laidOut) {
      if (!entry || typeof entry.nodeId !== "string" || !entry.rect) continue;
      const childId = entry.nodeId;
      visitNode(
        ctx,
        childId,
        {
          x: entry.rect.x,
          y: entry.rect.y,
          width: entry.rect.width,
          height: entry.rect.height,
        },
        depth + 1,
        custom.id,
        "custom",
        {
          ...inherited,
          hidden: hidden || isHiddenId(childId),
        },
      );
    }
    return;
  }
  for (const childId of childIds) {
    visitNode(
      ctx,
      childId,
      { ...box },
      depth + 1,
      custom.id,
      "custom",
      {
        ...inherited,
        hidden: hidden || isHiddenId(childId),
      },
    );
  }
}

function visitStack(
  ctx: VisitContext,
  stackId: NodeId,
  box: CanvasRect,
  depth: number,
  parentId: NodeId | null,
  parentKind: "layer" | "pane" | "stack-item" | "custom",
  inherited: VisitState,
): void {
  const node = ctx.doc.nodes[stackId];
  if (!node || !isStackNode(node)) return;
  const stack: StackNode = node;
  const hidden = inherited.hidden || isHiddenId(stack.id);
  const key = `stack:${stack.id}`;
  if (ctx.seen.has(key)) return;
  ctx.seen.add(key);

  const stackGeom: StageStackGeometry = {
    kind: "stack",
    id: stack.id,
    stackId: stack.id,
    layerId: ctx.layerId,
    parentId,
    parentKind,
    box: { ...box },
    frame: worldRect(ctx.layerFrame, box),
    depth,
    visible: inherited.visible,
    interactive: inherited.interactive,
    hidden,
    activeItemId:
      typeof stack.activeItemId === "string"
        ? stack.activeItemId
        : (stack.activeItemId ?? null),
    itemIds: stack.items.map((item) => item.id),
    ...(stack.label !== undefined ? { label: stack.label } : {}),
    ...(stack.size !== undefined ? { size: stack.size } : {}),
    ...(stack.crossSize !== undefined ? { crossSize: stack.crossSize } : {}),
    ...(stack.minSize !== undefined ? { minSize: stack.minSize } : {}),
  };
  ctx.stacks.push(stackGeom);

  for (let index = 0; index < stack.items.length; index += 1) {
    const item: StackItem = stack.items[index]!;
    const itemHidden =
      hidden || isHiddenId(item.id) || isHiddenId(item.nodeId);
    const itemVisible = inherited.visible && isStackItemVisible(item);
    const itemInteractive = inherited.interactive && isStackItemInteractive(item);
    const itemOpacity = inherited.opacity * resolveStackItemOpacity(item);
    const itemWorld = resolveStackItemWorld(item);
    const itemBox: CanvasRect = {
      x: box.x + itemWorld.x,
      y: box.y + itemWorld.y,
      width: box.width,
      height: box.height,
    };
    const childNode = ctx.doc.nodes[item.nodeId];
    const nodeKind: StageStackItemGeometry["nodeKind"] = isPaneNode(childNode)
      ? "pane"
      : isStackNode(childNode)
        ? "stack"
        : childNode && getNodeSpec(childNode.kind, ctx.nodeSpecs)
          ? "custom"
          : "unknown";
    const itemGeom: StageStackItemGeometry = {
      kind: "stack-item",
      id: item.id,
      itemId: item.id,
      stackId: stack.id,
      layerId: ctx.layerId,
      nodeId: item.nodeId,
      nodeKind,
      box: { ...itemBox },
      frame: worldRect(ctx.layerFrame, itemBox),
      depth: depth + 1,
      z: index,
      visible: itemVisible,
      interactive: itemInteractive,
      hidden: itemHidden,
      active:
        typeof stack.activeItemId === "string" && stack.activeItemId === item.id,
      opacity: itemOpacity,
      pointerEvents: resolveStackItemPointerEvents(item),
      follow: resolveStackItemFollow(item),
      world: itemWorld,
      \u0077indow: resolveStackItemWindow(item),
      ...(item.name !== undefined ? { name: item.name } : {}),
    };
    ctx.items.push(itemGeom);

    const nextState: VisitState = {
      visible: itemVisible,
      interactive: itemInteractive,
      hidden: itemHidden,
      opacity: itemOpacity,
    };
    visitNode(
      ctx,
      item.nodeId,
      itemBox,
      depth + 2,
      stack.id,
      "stack-item",
      nextState,
      stack.id,
      item.id,
    );
  }
}

/**
 * Compute stage geometry (world frames, canvas bounds, layer-local StackNode /
 * StackItem / Pane boxes and visibility summaries). Flow-free.
 */
export function computeStageGeometry(
  doc: LayoutDoc,
  viewport: StageViewport,
  nodeSpecs?: NodeSpecMap,
): StageGeometry {
  const safeViewport = sanitizeViewport(viewport);
  const layers: StageLayerGeometry[] = [];
  const frames: Record<LayerId, CanvasRect> = {};
  const layerById: Record<LayerId, StageLayerGeometry> = {};

  for (const layer of doc.layers) {
    const frame = layerFrameOf(layer, safeViewport);
    frames[layer.id] = frame;
    const box: CanvasRect = { x: 0, y: 0, width: frame.width, height: frame.height };
    const root = doc.nodes[layer.rootId];
    const rootKind: StageLayerGeometry["rootKind"] = isPaneNode(root)
      ? "pane"
      : isStackNode(root)
        ? "stack"
        : root && getNodeSpec(root.kind, nodeSpecs)
          ? "custom"
          : "unknown";
    const live = isLayerLive(layer);
    const visible = isLayerVisible(layer);
    const interactive = isLayerInteractive(layer);
    const hidden = isHiddenId(layer.id);
    const ctx: VisitContext = {
      doc,
      layer,
      layerId: layer.id,
      layerFrame: frame,
      stacks: [],
      items: [],
      panes: [],
      customs: [],
      ...(nodeSpecs !== undefined ? { nodeSpecs } : {}),
      seen: new Set(),
    };

    const rootState: VisitState = {
      visible: live,
      interactive,
      hidden,
      opacity: resolveLayerOpacity(layer),
    };
    if (
      root &&
      (isPaneNode(root) ||
        isStackNode(root) ||
        getNodeSpec(root.kind, nodeSpecs))
    ) {
      visitNode(ctx, layer.rootId, box, 0, null, "layer", rootState);
    }

    const paneIds = collectSubtreePaneIds(doc.nodes, layer.rootId, nodeSpecs);
    const visiblePaneIds = ctx.panes
      .filter((pane) => pane.visible && !pane.hidden)
      .map((pane) => pane.paneId);

    const layerGeom: StageLayerGeometry = {
      layerId: layer.id,
      layer,
      box,
      frame,
      live,
      visible,
      detached: layer.detached === true,
      minimized: isLayerWindowMinimized(layer),
      maximized: isLayerWindowMaximized(layer),
      interactive,
      follow: resolveLayerFollow(layer),
      hidden,
      active: doc.activeLayerId === layer.id,
      activePaneId: layer.activePaneId ?? null,
      activePaneVisible: Boolean(layer.activePaneId && visiblePaneIds.includes(layer.activePaneId)),
      opacity: resolveLayerOpacity(layer),
      pointerEvents: resolveLayerPointerEvents(layer),
      world: resolveLayerWorld(layer),
      \u0077indow: normalizeWindow(layer.\u0077indow),
      rootKind,
      stacks: ctx.stacks,
      items: ctx.items,
      panes: ctx.panes,
      customs: ctx.customs,
      paneIds,
      visiblePaneIds,
    };
    layers.push(layerGeom);
    layerById[layer.id] = layerGeom;
  }

  const liveLayers = layers.filter((layer) => layer.live);
  const boundsFrames: CanvasRect[] = [];
  for (const layer of doc.layers) {
    if (!isLayerLive(layer)) continue;
    if (!resolveLayerFollow(layer)) continue;
    const frame = frames[layer.id];
    if (frame) boundsFrames.push(frame);
  }
  const canvasBounds = computeCanvasBounds(boundsFrames);

  const stacks = layers.flatMap((layer) => layer.stacks);
  const items = layers.flatMap((layer) => layer.items);
  const panes = layers.flatMap((layer) => layer.panes);
  const stacksById: Record<NodeId, StageStackGeometry> = {};
  for (const stack of stacks) stacksById[stack.stackId] = stack;
  const panesById: Record<PaneId, StagePaneGeometry> = {};
  for (const pane of panes) panesById[pane.paneId] = pane;
  const customs = layers.flatMap((layer) => layer.customs);
  const customsById: Record<NodeId, StageCustomGeometry> = {};
  for (const custom of customs) customsById[custom.id] = custom;
  const nodesById: Record<
    NodeId,
    StagePaneGeometry | StageStackGeometry | StageCustomGeometry
  > = {
    ...stacksById,
    ...panesById,
    ...customsById,
  };
  return {
    viewport: safeViewport,
    layers,
    liveLayers,
    canvasBounds,
    frames,
    layerById,
    stacks,
    items,
    panes,
    customs,
    customsById,
    stacksById,
    panesById,
    nodesById,
  };
}

function normalizeWindow(\u0077indow: LayerWindow | undefined): LayerWindow | null {
  if (!\u0077indow) return null;
  return \u0077indow.state === undefined
    ? { width: \u0077indow.width, height: \u0077indow.height }
    : { width: \u0077indow.width, height: \u0077indow.height, state: \u0077indow.state };
}
