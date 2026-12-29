/** Self-contained data model for the layer/stack layout kernel. */

export type NodeId = string;
export type PaneId = NodeId;
export type LayerId = string;

/** Schema version of {@link LayoutDoc}. */
export const LAYOUT_VERSION = "0.1.0";

/** Maximum CSS length token accepted for layout constraints. */
export type MaxLength = string;

/** Main-axis extent for a pane/stack child. */
export type Size = number | "fit" | "fill";

/** Cross-axis extent: a {@link Size} or a CSS length token. */
export type CrossSize = Size | MaxLength;

export interface Pane {
  kind: "pane";
  id: PaneId;
  title?: string;
  paneType?: string;
  minWidth?: number;
  minHeight?: number;
  size?: Size;
  crossSize?: CrossSize;
  stackId?: NodeId;
  closeable?: boolean;
  floatable?: boolean;
  popoutable?: boolean;
}

/** World-space position of a layer or stack item on the infinite canvas. */
export interface LayerWorld {
  x: number;
  y: number;
}

export type LayerPointerEvents = "auto" | "none";
export type LayerWindowState = "minimized" | "maximized";

export interface LayerWindow {
  width: number;
  height: number;
  state?: LayerWindowState;
}

export const DEFAULT_LAYER_OPACITY = 1;
export const DEFAULT_LAYER_POINTER_EVENTS: LayerPointerEvents = "auto";
export const DEFAULT_LAYER_FOLLOW = true;

export interface Layer {
  id: LayerId;
  rootId: NodeId;
  activePaneId: PaneId | null;
  visible?: boolean;
  detached?: boolean;
  name?: string;
  opacity?: number;
  pointerEvents?: LayerPointerEvents;
  world?: LayerWorld;
  \u0077indow?: LayerWindow;
  follow?: boolean;
}

export interface StackItem {
  id: LayerId;
  nodeId: NodeId;
  name?: string;
  visible?: boolean;
  opacity?: number;
  pointerEvents?: LayerPointerEvents;
  follow?: boolean;
  world?: LayerWorld;
  \u0077indow?: LayerWindow;
}

export interface StackNode {
  kind: "stack";
  id: NodeId;
  label?: string;
  size?: Size;
  crossSize?: CrossSize;
  minSize?: number;
  items: StackItem[];
  activeItemId?: LayerId | null;
}

/** Extension node shape hosted by the core through {@link NodeSpec}. */
export interface CustomLayoutNode {
  readonly kind: string;
  readonly id: NodeId;
}

export type BaseLayoutNode = Pane | StackNode;

export type LayoutNode<TExtra extends CustomLayoutNode = CustomLayoutNode> =
  | BaseLayoutNode
  | TExtra;

export interface LayoutDoc<TExtra extends CustomLayoutNode = CustomLayoutNode> {
  version: string;
  ui?: UiPreferences;
  layers: Layer[];
  nodes: Record<NodeId, LayoutNode<TExtra>>;
  activeLayerId: LayerId;
}

export type UiTheme = "auto" | "day" | "night" | "warm";
export type UiDensity = "auto" | "compact" | "default" | "touch";
export type UiDragPreview = "label" | "element";
export type UiShellEditor = "auto" | "plain";

export interface UiPreferences {
  theme?: UiTheme;
  density?: UiDensity;
  dragPreview?: UiDragPreview;
  shellEditor?: UiShellEditor;
  flush?: boolean;
  fullPage?: boolean;
}

export interface ResolvedUiPreferences {
  theme: UiTheme;
  density: UiDensity;
  dragPreview: UiDragPreview;
  shellEditor: UiShellEditor;
  flush: boolean;
  fullPage: boolean;
}

export const UI_PREFERENCE_KEYS = [
  "theme",
  "density",
  "dragPreview",
  "shellEditor",
  "flush",
  "fullPage",
] as const;

export type UiPreferenceKey = (typeof UI_PREFERENCE_KEYS)[number];

export const DEFAULT_UI_PREFERENCES: ResolvedUiPreferences = {
  theme: "auto",
  density: "auto",
  dragPreview: "label",
  shellEditor: "auto",
  flush: false,
  fullPage: false,
};

export interface NodePosition {
  parentId: NodeId;
  index: number;
}

export interface StackItemPatch {
  name?: string | null;
  visible?: boolean;
  opacity?: number | null;
  pointerEvents?: LayerPointerEvents;
  follow?: boolean;
  world?: LayerWorld | null;
  \u0077indow?: LayerWindow | null;
}

export type StackCommand =
  | { type: "insertLayer"; layer: Layer; nodes: Record<NodeId, LayoutNode>; index?: number }
  | { type: "removeLayer"; layerId: LayerId }
  | { type: "moveLayer"; layerId: LayerId; index: number }
  | { type: "focusLayer"; layerId: LayerId }
  | { type: "setLayerVisible"; layerId: LayerId; visible: boolean }
  | { type: "setLayerDetached"; layerId: LayerId; detached: boolean }
  | { type: "setLayerName"; layerId: LayerId; name: string | null }
  | { type: "setLayerOpacity"; layerId: LayerId; opacity: number | null }
  | {
      type: "setLayerPointerEvents";
      layerId: LayerId;
      pointerEvents: LayerPointerEvents;
    }
  | { type: "setLayerWorld"; layerId: LayerId; world: LayerWorld | null }
  | { type: "setLayerWindow"; layerId: LayerId; \u0077indow: LayerWindow | null }
  | {
      type: "setLayerWindowState";
      layerId: LayerId;
      state: "normal" | "minimized" | "maximized";
    }
  | { type: "setLayerFollow"; layerId: LayerId; follow: boolean }
  | {
      type: "groupLayers";
      layerIds: LayerId[];
      groupLayerId: LayerId;
      stackId: NodeId;
      name?: string;
    }
  | { type: "ungroupLayers"; layerId: LayerId }
  | {
      type: "insertStack";
      parentId: NodeId;
      stack: StackNode;
      nodes?: Record<NodeId, LayoutNode>;
      index?: number;
    }
  | { type: "removeStack"; stackId: NodeId }
  | {
      type: "insertStackItem";
      stackId: NodeId;
      item: StackItem;
      nodes?: Record<NodeId, LayoutNode>;
      index?: number;
    }
  | { type: "removeStackItem"; stackId: NodeId; itemId: LayerId }
  | { type: "moveStackItem"; stackId: NodeId; itemId: LayerId; index: number }
  | {
      type: "setStackItem";
      stackId: NodeId;
      itemId: LayerId;
      patch: StackItemPatch;
    }
  | { type: "focusPane"; paneId: PaneId }
  | { type: "setUiPreferences"; patch: Partial<UiPreferences> }
  | { type: "resetLayout"; doc: LayoutDoc };

/** Alias kept for callers that prefer layer-oriented naming. */
export type LayerCommand = StackCommand;

export interface NodeSpecRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface NodeSpecChildRect {
  nodeId: NodeId;
  rect: NodeSpecRect;
}

/**
 * Pure functional extension seam for custom node kinds. Core traversals,
 * validation, cloning, geometry, history and layer management call these
 * hooks instead of hardcoding custom node fields.
 */
export interface NodeSpec<TNode extends CustomLayoutNode = CustomLayoutNode> {
  kind: TNode["kind"];
  childIds(\u006eode: TNode): readonly NodeId[];
  clone?(\u006eode: TNode): TNode;
  mapChildIds?(\u006eode: TNode, map: (id: NodeId) => NodeId | null): TNode;
  validate?(\u006eode: TNode, doc: LayoutDoc<TNode>): string | null;
  label?(\u006eode: TNode): string;
  layoutChildren?(
    \u006eode: TNode,
    rect: NodeSpecRect,
    doc: LayoutDoc<TNode>,
  ): ReadonlyArray<NodeSpecChildRect>;
}

// Per-entry shape is keyed by `kind`; the map itself stays permissive for heterogeneous specs.
// biome-ignore lint/suspicious/noExplicitAny: heterogeneous custom node specs
export type NodeSpecMap = Readonly<Record<string, NodeSpec<any>>>;

export function isPaneNode<TExtra extends CustomLayoutNode>(
  \u006eode: LayoutNode<TExtra> | null | undefined,
): node is Pane {
  return node !== null && node !== undefined && node.kind === "pane";
}

export function isStackNode<TExtra extends CustomLayoutNode>(
  \u006eode: LayoutNode<TExtra> | null | undefined,
): node is StackNode {
  return node !== null && node !== undefined && node.kind === "stack";
}

export function getNodeSpec(
  kind: string,
  nodeSpecs?: NodeSpecMap,
): NodeSpec | undefined {
  if (!nodeSpecs) return undefined;
  const spec = nodeSpecs[kind];
  if (!spec) return undefined;
  return spec.kind === kind ? spec : undefined;
}

export function getNodeChildIds<TExtra extends CustomLayoutNode>(
  \u006eode: LayoutNode<TExtra>,
  nodeSpecs?: NodeSpecMap,
): readonly NodeId[] {
  if (isStackNode(node)) return node.items.map((item) => item.nodeId);
  if (isPaneNode(node)) return node.stackId ? [node.stackId] : [];
  const spec = getNodeSpec(node.kind, nodeSpecs);
  if (!spec) return [];
  const childIds: unknown = spec.childIds(node as CustomLayoutNode);
  if (!Array.isArray(childIds)) return [];
  return childIds.filter((id): id is NodeId => typeof id === "string");
}

export function cloneNodeWithSpecs<TExtra extends CustomLayoutNode>(
  \u006eode: LayoutNode<TExtra>,
  nodeSpecs?: NodeSpecMap,
): LayoutNode<TExtra> {
  if (isPaneNode(node)) return { ...node } as LayoutNode<TExtra>;
  if (isStackNode(node)) {
    return {
      ...node,
      items: node.items.map((item) => ({
        ...item,
        ...(item.world !== undefined ? { world: { ...item.world } } : {}),
        ...(item.\u0077indow !== undefined ? { \u0077indow: { ...item.\u0077indow } } : {}),
      })),
    } as LayoutNode<TExtra>;
  }
  const spec = getNodeSpec(node.kind, nodeSpecs);
  if (spec?.clone) return spec.clone(node) as LayoutNode<TExtra>;
  return { ...node } as LayoutNode<TExtra>;
}
