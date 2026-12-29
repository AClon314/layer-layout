/**
 * Shared pure DOM helpers for `.nl-layer` shell attributes, classes and frame
 * styles. Renderers supply their own container-specific flags.
 */
import {
  isLayerVisible,
  isLayerWindowMinimized,
  resolveLayerFollow,
  resolveLayerOpacity,
  resolveLayerPointerEvents,
  resolveLayerWindow,
  resolveLayerWorld,
} from "../primitives.ts";
import type {
  Layer,
  LayerPointerEvents,
  LayerWindow,
  LayerWorld,
} from "../types.ts";

export interface LayerShellStateOptions {
  /** Final z-index value written to the element. */
  zIndex?: number;
  /** Logical active state used by inert/aria defaults. */
  active?: boolean;
  /** Override the `is-active` class decision. */
  activeClass?: boolean;
  /** Override whether the layer is inert. */
  inert?: boolean;
  /** Override `aria-hidden`. */
  ariaHidden?: boolean;
  /** Whether the layer root is a stack group. */
  isGroup?: boolean;
  /** Embedded settings layers never receive `is-active`. */
  embedded?: boolean;
  /** Optional flow-axis metadata (`data-flow`). */
  flowAxis?: "x" | "y";
}

export interface ResolvedLayerShellState {
  visible: boolean;
  layerWindow: LayerWindow | null;
  minimized: boolean;
  active: boolean;
  activeClass: boolean;
  inert: boolean;
  ariaHidden: boolean;
  opacity: number;
  pointerEvents: LayerPointerEvents;
  follow: boolean;
  world: LayerWorld;
}

export interface LayerFrameBounds {
  x: number;
  y: number;
  width: number;
  height: number;
}

function round(value: number): number {
  return Math.round(value * 1000) / 1000;
}

function px(value: number): string {
  return `${round(value)}px`;
}

/** Sync `data-layer-world-x/y` attributes from a resolved layer world. */
export function applyLayerWorldPosition(element: HTMLElement, world: LayerWorld): void {
  if (world.x !== 0) element.dataset.layerWorldX = String(world.x);
  else delete element.dataset.layerWorldX;
  if (world.y !== 0) element.dataset.layerWorldY = String(world.y);
  else delete element.dataset.layerWorldY;
}

/** Apply layer frame position and size; optionally mirror width/height onto a track. */
export function applyLayerFrameGeometry(
  element: HTMLElement,
  frame: LayerFrameBounds,
  track?: HTMLElement | null,
): void {
  element.style.left = px(frame.x);
  element.style.top = px(frame.y);
  element.style.width = px(frame.width);
  element.style.height = px(frame.height);
  if (track) {
    track.style.width = px(frame.width);
    track.style.height = px(frame.height);
  }
}

/** Synchronize the shared `.nl-layer` shell state and DOM attributes. */
export function applyLayerShellState(
  element: HTMLElement,
  layer: Layer,
  options: LayerShellStateOptions = {},
): ResolvedLayerShellState {
  const visible = isLayerVisible(layer);
  const layerWindow = resolveLayerWindow(layer);
  const minimized = isLayerWindowMinimized(layer);
  const opacity = resolveLayerOpacity(layer);
  const pointerEvents = resolveLayerPointerEvents(layer);
  const follow = resolveLayerFollow(layer);
  const world = resolveLayerWorld(layer);
  const active = options.active ?? false;
  const embedded = options.embedded === true;
  const activeClass = options.activeClass ?? (active && !embedded);
  const inert = options.inert ?? (!visible || minimized || pointerEvents === "none");
  const ariaHidden = options.ariaHidden ?? inert;
  const isGroup = options.isGroup ?? false;

  if (options.zIndex !== undefined) element.style.zIndex = String(options.zIndex);
  if (options.flowAxis !== undefined) element.dataset.flow = options.flowAxis;
  element.style.opacity = String(opacity);
  element.dataset.layerOpacity = String(opacity);
  element.dataset.layerPointerEvents = pointerEvents;
  element.dataset.layerFollow = follow ? "true" : "false";
  element.classList.toggle("is-layer-pinned", !follow);
  applyLayerWorldPosition(element, world);

  if (layer.name !== undefined) {
    element.dataset.layerName = layer.name;
    element.setAttribute("aria-label", layer.name);
  } else {
    delete element.dataset.layerName;
    element.removeAttribute("aria-label");
  }

  if (layerWindow) {
    element.classList.add("is-window");
    element.dataset.layerWindow = "true";
    element.dataset.windowState = layerWindow.state ?? "normal";
  } else {
    element.classList.remove("is-window");
    delete element.dataset.layerWindow;
    delete element.dataset.windowState;
  }

  element.classList.toggle("is-layer-minimized", minimized);
  if (minimized) element.dataset.layerMinimized = "true";
  else delete element.dataset.layerMinimized;

  element.classList.toggle("is-layer-group", isGroup);
  if (isGroup) element.dataset.layerGroup = "true";
  else delete element.dataset.layerGroup;

  element.classList.toggle("is-active", activeClass);
  element.classList.toggle("is-layer-hidden", !visible);
  if (visible) delete element.dataset.layerHidden;
  else element.dataset.layerHidden = "true";

  element.toggleAttribute("inert", inert);
  element.setAttribute("aria-hidden", ariaHidden ? "true" : "false");

  return {
    visible,
    layerWindow,
    minimized,
    active,
    activeClass,
    inert,
    ariaHidden,
    opacity,
    pointerEvents,
    follow,
    world,
  };
}
