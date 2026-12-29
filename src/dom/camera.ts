/**
 * Reusable infinite-canvas camera DOM controller.
 *
 * Owns camera state, clamping, rAF motion and canvas transform writes while
 * the host keeps geometry, layer DOM synchronization and callbacks.
 */
import {
  canvasCameraForRect,
  canvasFrameForLayer,
  clampCanvasCamera,
  panCanvasCamera,
  type CanvasBounds,
  type CanvasCamera,
  type CanvasRect,
} from "../canvas.ts";
import { isLayerLive } from "../primitives.ts";
import type { Layer, LayerId } from "../types.ts";

export type CanvasCameraEasing = string | ((t: number) => number);

export interface CanvasCameraAnimationSettings {
  enabled?: boolean;
  duration?: number;
  easing?: CanvasCameraEasing;
}

export interface CanvasCameraMoveOptions {
  /** Animate the move; defaults to `true`. */
  animate?: boolean;
  /** Override whether motion is enabled for this move. */
  enabled?: boolean;
  /** Override animation duration in milliseconds. */
  duration?: number;
  /** Override easing (CSS timing string or function). */
  easing?: CanvasCameraEasing;
}

export interface CanvasCameraCenterOptions extends CanvasCameraMoveOptions {
  /** Explicit content bounds; omit to read `getCanvasBounds()`. */
  content?: CanvasBounds | null;
}

export interface CanvasCameraControllerOptions {
  canvasSlot: HTMLElement;
  /** Element used to map client coordinates into world space. */
  container?: HTMLElement;
  win?: Window;
  getViewport(): { width: number; height: number };
  getCanvasBounds(): CanvasBounds | null;
  getLayer?(layerId: LayerId): Layer | null;
  onCameraChange?(camera: CanvasCamera): void;
  getAnimationConfig?(): CanvasCameraAnimationSettings;
  isSuspended?(): boolean;
  clock?(): number;
}

export interface CanvasCameraController {
  getCamera(): CanvasCamera;
  clampToBounds(camera?: CanvasCamera): CanvasCamera;
  setImmediate(camera: CanvasCamera): void;
  panBy(deltaX: number, deltaY: number, options?: CanvasCameraMoveOptions): void;
  animateTo(target: CanvasCamera, options?: CanvasCameraMoveOptions): void;
  cancelAnimation(): void;
  centerOnRect(rect: CanvasRect, options?: CanvasCameraCenterOptions): void;
  focusLayer(layerId: LayerId, options?: CanvasCameraMoveOptions): void;
  writeTransform(canvasSlot?: HTMLElement | null, suspended?: boolean): void;
  toWorld(clientX: number, clientY: number): { x: number; y: number };
  destroy(): void;
}

function round(value: number): number {
  return Math.round(value * 1000) / 1000;
}

function cubicBezier(x1: number, y1: number, x2: number, y2: number): (t: number) => number {
  const sampleX = (u: number): number => {
    const inv = 1 - u;
    return 3 * inv * inv * u * x1 + 3 * inv * u * u * x2 + u * u * u;
  };
  const sampleY = (u: number): number => {
    const inv = 1 - u;
    return 3 * inv * inv * u * y1 + 3 * inv * u * u * y2 + u * u * u;
  };
  const slopeX = (u: number): number => {
    const inv = 1 - u;
    return 3 * inv * inv * x1 + 6 * inv * u * (x2 - x1) + 3 * u * u * (1 - x2);
  };
  return (t) => {
    if (t <= 0) return 0;
    if (t >= 1) return 1;
    let low = 0;
    let high = 1;
    let u = t;
    for (let i = 0; i < 6; i += 1) {
      const x = sampleX(u);
      if (Math.abs(x - t) < 1e-6) return sampleY(u);
      const slope = slopeX(u);
      if (Math.abs(slope) > 1e-6) {
        const next = u - (x - t) / slope;
        if (next > low && next < high) {
          u = next;
          continue;
        }
      }
      break;
    }
    for (let i = 0; i < 18; i += 1) {
      const x = sampleX(u);
      if (Math.abs(x - t) < 1e-6) break;
      if (x < t) low = u;
      else high = u;
      u = (low + high) / 2;
    }
    return sampleY(u);
  };
}

const EASING_POINTS: Record<string, [number, number, number, number]> = {
  ease: [0.25, 0.1, 0.25, 1],
  "ease-in": [0.42, 0, 1, 1],
  "ease-out": [0, 0, 0.58, 1],
  "ease-in-out": [0.42, 0, 0.58, 1],
};

function resolveEasing(easing: CanvasCameraEasing | undefined): (t: number) => number {
  if (typeof easing === "function") return easing;
  const raw = (easing ?? "").trim().toLowerCase();
  if (raw === "" || raw === "linear") return (t) => t;
  if (raw in EASING_POINTS) {
    const points = EASING_POINTS[raw]!;
    return cubicBezier(points[0], points[1], points[2], points[3]);
  }
  const bezier = /^cubic-bezier\(\s*([^)]*)\)$/.exec(raw);
  if (bezier) {
    const values = bezier[1]!.split(",").map((part) => Number.parseFloat(part.trim()));
    if (values.length === 4 && values.every(Number.isFinite)) {
      const [x1, y1, x2, y2] = values as [number, number, number, number];
      if (x1 >= 0 && x1 <= 1 && x2 >= 0 && x2 <= 1) {
        return cubicBezier(x1, y1, x2, y2);
      }
    }
  }
  const fallback = EASING_POINTS.ease!;
  return cubicBezier(fallback[0], fallback[1], fallback[2], fallback[3]);
}

export function createCanvasCameraController(
  options: CanvasCameraControllerOptions,
): CanvasCameraController {
  const canvasSlot = options.canvasSlot;
  const container = options.container ?? canvasSlot;
  const win: Window | undefined =
    options.win ??
    canvasSlot.ownerDocument?.defaultView ??
    (typeof window !== "undefined" ? window : undefined);
  let camera: CanvasCamera = { x: 0, y: 0 };
  let animFrame: number | null = null;
  let anim: {
    from: CanvasCamera;
    to: CanvasCamera;
    duration: number;
    startedAt: number;
    easing: (t: number) => number;
  } | null = null;
  let destroyed = false;

  const isSuspended = (): boolean => options.isSuspended?.() === true;
  const clock = (): number => {
    if (options.clock) return options.clock();
    if (typeof win?.performance?.now === "function") return win.performance.now();
    return Date.now();
  };

  function clampToBounds(next?: CanvasCamera): CanvasCamera {
    return clampCanvasCamera(
      next ?? camera,
      options.getCanvasBounds(),
      options.getViewport(),
    );
  }

  function cancelAnimation(): void {
    if (animFrame !== null) {
      win?.cancelAnimationFrame?.(animFrame);
      animFrame = null;
    }
    anim = null;
  }

  function writeTransform(
    slot: HTMLElement | null = canvasSlot,
    suspended: boolean = isSuspended(),
  ): void {
    if (!slot) return;
    if (suspended) {
      slot.style.transform = "none";
      return;
    }
    slot.style.transform = `translate3d(${round(-camera.x)}px, ${round(-camera.y)}px, 0)`;
  }

  function notify(): void {
    if (destroyed) return;
    options.onCameraChange?.({ x: camera.x, y: camera.y });
  }

  function commit(): void {
    writeTransform(canvasSlot, isSuspended());
    notify();
  }

  function setImmediate(next: CanvasCamera): void {
    if (destroyed) return;
    cancelAnimation();
    camera = clampToBounds(next);
    commit();
  }

  function animateTo(target: CanvasCamera, moveOptions: CanvasCameraMoveOptions = {}): void {
    if (destroyed) return;
    const clamped = clampToBounds(target);
    const current = { x: camera.x, y: camera.y };
    const animate = moveOptions.animate !== false;
    if (
      !animate ||
      (Math.abs(clamped.x - current.x) <= 0.5 &&
        Math.abs(clamped.y - current.y) <= 0.5)
    ) {
      setImmediate(clamped);
      return;
    }
    const config = options.getAnimationConfig?.() ?? {};
    const enabled = moveOptions.enabled ?? config.enabled ?? true;
    const duration = Math.max(0, moveOptions.duration ?? config.duration ?? 180);
    const easingSpec = moveOptions.easing ?? config.easing;
    if (
      !enabled ||
      duration <= 0 ||
      isSuspended() ||
      typeof win?.requestAnimationFrame !== "function"
    ) {
      setImmediate(clamped);
      return;
    }
    cancelAnimation();
    const easing = resolveEasing(easingSpec);
    anim = {
      from: current,
      to: clamped,
      duration,
      startedAt: clock(),
      easing,
    };
    const tick = (frameTime: number): void => {
      animFrame = null;
      const active = anim;
      if (destroyed || isSuspended() || !active) {
        anim = null;
        return;
      }
      const elapsed = Math.max(0, frameTime - active.startedAt);
      const progress = Math.min(1, elapsed / active.duration);
      const eased = active.easing(progress);
      camera = {
        x: active.from.x + (active.to.x - active.from.x) * eased,
        y: active.from.y + (active.to.y - active.from.y) * eased,
      };
      commit();
      if (progress < 1) {
        animFrame = win.requestAnimationFrame(tick);
      } else {
        camera = { x: active.to.x, y: active.to.y };
        anim = null;
        commit();
      }
    };
    animFrame = win.requestAnimationFrame(tick);
  }

  function panBy(
    deltaX: number,
    deltaY: number,
    moveOptions: CanvasCameraMoveOptions = {},
  ): void {
    if (destroyed) return;
    const target = panCanvasCamera(
      camera,
      deltaX,
      deltaY,
      options.getCanvasBounds(),
      options.getViewport(),
    );
    animateTo(target, moveOptions);
  }

  function centerOnRect(rect: CanvasRect, centerOptions: CanvasCameraCenterOptions = {}): void {
    if (destroyed) return;
    const content =
      centerOptions.content !== undefined
        ? centerOptions.content
        : options.getCanvasBounds();
    const target = canvasCameraForRect(rect, options.getViewport(), content);
    animateTo(target, centerOptions);
  }

  function focusLayer(layerId: LayerId, moveOptions: CanvasCameraMoveOptions = {}): void {
    if (destroyed) return;
    const layer = options.getLayer?.(layerId) ?? null;
    if (!layer || !isLayerLive(layer)) return;
    const viewport = options.getViewport();
    const frame = canvasFrameForLayer(layer, viewport.width, viewport.height);
    if (frame.width <= 0 || frame.height <= 0) return;
    const view = camera;
    const inside =
      frame.x >= view.x - 0.5 &&
      frame.y >= view.y - 0.5 &&
      frame.x + frame.width <= view.x + viewport.width + 0.5 &&
      frame.y + frame.height <= view.y + viewport.height + 0.5;
    if (inside) return;
    const target = canvasCameraForRect(frame, viewport, options.getCanvasBounds());
    animateTo(target, moveOptions);
  }

  function toWorld(clientX: number, clientY: number): { x: number; y: number } {
    const rect =
      typeof (container as { getBoundingClientRect?: () => { left?: number; top?: number } })
        .getBoundingClientRect === "function"
        ? container.getBoundingClientRect()
        : { left: 0, top: 0 };
    const left = typeof rect.left === "number" && Number.isFinite(rect.left) ? rect.left : 0;
    const top = typeof rect.top === "number" && Number.isFinite(rect.top) ? rect.top : 0;
    return {
      x: clientX - left + camera.x,
      y: clientY - top + camera.y,
    };
  }

  function destroy(): void {
    if (destroyed) return;
    cancelAnimation();
    destroyed = true;
  }

  return {
    getCamera: () => ({ x: camera.x, y: camera.y }),
    clampToBounds,
    setImmediate,
    panBy,
    animateTo,
    cancelAnimation,
    centerOnRect,
    focusLayer,
    writeTransform,
    toWorld,
    destroy,
  };
}
