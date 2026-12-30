/**
 * Optional zero-dependency RPC plugin surface for the layer stage.
 *
 * Mirrors the addonRPC plugin shape structurally without importing the
 * runtime, so it can be mounted through `Symbol.for("addonrpc.v1")` or used
 * directly as a plain object.
 */
import { validateStackCommand } from "./commands.ts";
import { createStackHistory, type StackHistory, type StackHistoryOptions } from "./history.ts";
import { cloneLayoutDoc, createStackLayout, nextStackId } from "./primitives.ts";
import type {
  Layer,
  LayerId,
  LayoutDoc,
  NodeSpecMap,
  StackCommand,
  StackNode,
} from "./types.ts";

/** Capability key exposed by the layer stage plugin. */
export const LAYER_STAGE_CAPABILITY = "layer.stage@1";

/** Alias for the layout data accepted by the RPC plugin. */
export type LayerDoc = LayoutDoc;

export type LayerStageJsonPrimitive = string | number | boolean | null;
export interface LayerStageJsonObject {
  [key: string]: LayerStageJsonValue | undefined;
}
export type LayerStageJsonValue =
  | LayerStageJsonPrimitive
  | LayerStageJsonObject
  | LayerStageJsonValue[];

export interface LayerStageRpcSignal {
  readonly aborted: boolean;
  readonly reason?: unknown;
  addEventListener(
    type: "abort",
    listener: () => void,
    options?: { once?: boolean },
  ): void;
  removeEventListener?(type: "abort", listener: () => void): void;
}

export interface LayerStageRpcHost {
  readonly id?: string;
  readonly name?: string;
  readonly signal?: LayerStageRpcSignal;
  emit(capability: string, event: string, payload?: LayerStageJsonValue): void;
  onDispose?(undo: () => void): () => void;
}

export interface LayerStageRpcPeer {
  readonly capability?: string;
  readonly remoteId?: string;
  readonly remoteName?: string;
  readonly signal?: LayerStageRpcSignal;
  onDispose(undo: () => void): () => void;
}

export interface LayerStageRpcMethodContext {
  readonly peer: LayerStageRpcPeer;
  readonly signal?: LayerStageRpcSignal;
}

export type LayerStageNodeTypeRecord = {
  kind: string;
  label: string;
};

export interface LayerStageSnapshot {
  activeLayerId: LayerId;
  layerCount: number;
  layerIds: LayerId[];
  layers: Layer[];
  nodeTypes: LayerStageNodeTypeRecord[];
  doc: LayoutDoc;
}

export interface LayerStageDispatchResult {
  ok: boolean;
  changed: boolean;
  activeLayerId: LayerId;
  layerCount: number;
  error?: string;
}

export interface LayerStageAddLayerParams {
  name?: string;
  label?: string;
  visible?: boolean;
  locked?: boolean;
}

export interface LayerStageAddLayerResult {
  ok: boolean;
  layerId?: LayerId;
  activeLayerId: LayerId;
  layerCount: number;
  error?: string;
}

export interface LayerStageLayerParams {
  layerId: LayerId;
}

export interface LayerStageSetLayerVisibleParams {
  layerId: LayerId;
  visible: boolean;
}

export interface LayerStageSetLayerLockedParams {
  layerId: LayerId;
  locked: boolean;
}

export interface LayerStageRegisterNodeTypeParams {
  kind: string;
  label?: string;
}

export interface LayerStageListNodeTypesResult {
  nodeTypes: LayerStageNodeTypeRecord[];
}

export interface LayerStageRegisterNodeTypeResult {
  ok: boolean;
  kind: string;
  nodeTypes: LayerStageNodeTypeRecord[];
  error?: string;
}

export interface LayerStageExternalDispatchResult {
  ok?: boolean;
  changed?: boolean;
  doc?: LayoutDoc;
  error?: string;
}

export type LayerStageExternalDispatchReturn =
  | boolean
  | void
  | LayoutDoc
  | LayerStageExternalDispatchResult;

export type LayerStageDispatchCallback = (
  command: StackCommand,
) => LayerStageExternalDispatchReturn;

export interface LayerStageRpcPluginOptions {
  doc?: LayerDoc;
  getDoc?: () => LayerDoc;
  dispatch?: LayerStageDispatchCallback;
  name?: string;
  nodeSpecs?: NodeSpecMap;
  maxHistory?: number;
}

export type LayerStageRpcMethod = (
  params: any,
  context: LayerStageRpcMethodContext,
) => unknown;

export interface LayerStageRpcMethods {
  [method: string]: LayerStageRpcMethod;
  getSnapshot(): LayerStageSnapshot;
  dispatch(params: { command: StackCommand }): LayerStageDispatchResult;
  addLayer(params?: LayerStageAddLayerParams): LayerStageAddLayerResult;
  removeLayer(params: LayerStageLayerParams): LayerStageDispatchResult;
  focusLayer(params: LayerStageLayerParams): LayerStageDispatchResult;
  setLayerVisible(params: LayerStageSetLayerVisibleParams): LayerStageDispatchResult;
  setLayerLocked(params: LayerStageSetLayerLockedParams): LayerStageDispatchResult;
  registerNodeType(
    params: LayerStageRegisterNodeTypeParams,
    context: LayerStageRpcMethodContext,
  ): LayerStageRegisterNodeTypeResult;
  listNodeTypes(): LayerStageListNodeTypesResult;
  undo(): LayerStageDispatchResult;
  redo(): LayerStageDispatchResult;
}

export interface LayerStageRpcProvides {
  [capability: string]: LayerStageRpcMethods;
  [LAYER_STAGE_CAPABILITY]: LayerStageRpcMethods;
}

export interface LayerStageRpcPluginSpec {
  name: string;
  provides: LayerStageRpcProvides;
}

export type LayerStageRpcFactory = (
  host: LayerStageRpcHost,
) => LayerStageRpcPluginSpec;

export interface LayerStageRpcPlugin extends LayerStageRpcPluginSpec {
  [key: symbol]: LayerStageRpcFactory;
}

interface NodeTypeEntry {
  record: LayerStageNodeTypeRecord;
  cancelDispose?: () => void;
}

interface DispatchOutcome {
  ok: boolean;
  changed: boolean;
  doc: LayoutDoc;
  error?: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function recordOf(value: unknown): Record<string, unknown> {
  return isRecord(value) ? value : {};
}

function isLayoutDoc(value: unknown): value is LayoutDoc {
  return (
    isRecord(value) &&
    Array.isArray(value.layers) &&
    isRecord(value.nodes) &&
    typeof value.activeLayerId === "string"
  );
}

function cloneJson<T>(value: T): T {
  if (value === null || typeof value !== "object") return value;
  if (Array.isArray(value)) {
    return value.map((entry) => cloneJson(entry)) as unknown as T;
  }
  const source = value as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  for (const key of Object.keys(source)) {
    const entry = source[key];
    if (entry !== undefined) out[key] = cloneJson(entry);
  }
  return out as T;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function buildSnapshotSummary(doc: LayoutDoc): LayerStageJsonObject {
  return {
    activeLayerId: doc.activeLayerId,
    layerCount: doc.layers.length,
    layerIds: doc.layers.map((layer) => layer.id),
  };
}

export function createLayerStageRpcPlugin(
  options: LayerStageRpcPluginOptions = {},
): LayerStageRpcPlugin {
  const nodeSpecs = options.nodeSpecs;
  const pluginName = options.name ?? "layer-layout";
  const externalDispatch = options.dispatch;

  const initialInput =
    options.doc !== undefined
      ? options.doc
      : options.getDoc !== undefined
        ? options.getDoc()
        : createStackLayout();
  const fallbackDoc = cloneLayoutDoc(initialInput, nodeSpecs);

  let history: StackHistory | null = null;
  if (externalDispatch === undefined) {
    const historyConfig: StackHistoryOptions = {};
    if (options.maxHistory !== undefined) historyConfig.limit = options.maxHistory;
    if (nodeSpecs !== undefined) historyConfig.nodeSpecs = nodeSpecs;
    history = createStackHistory(fallbackDoc, historyConfig);
  }

  let localDoc = fallbackDoc;
  const nodeTypeEntries = new Map<string, NodeTypeEntry>();

  const currentDoc = (): LayoutDoc => {
    if (history !== null) return history.doc;
    if (options.getDoc !== undefined) return options.getDoc();
    return localDoc;
  };

  const cloneNodeTypes = (): LayerStageNodeTypeRecord[] =>
    Array.from(nodeTypeEntries.values(), (entry) => ({
      kind: entry.record.kind,
      label: entry.record.label,
    }));

  const emitEvent = (
    host: LayerStageRpcHost | undefined,
    event: string,
    payload: LayerStageJsonValue,
  ): void => {
    if (host === undefined) return;
    host.emit(LAYER_STAGE_CAPABILITY, event, payload);
  };

  const emitChanged = (
    host: LayerStageRpcHost | undefined,
    doc: LayoutDoc,
  ): void => {
    emitEvent(host, "changed", buildSnapshotSummary(doc));
  };

  const emitNodeTypesChanged = (host: LayerStageRpcHost | undefined): void => {
    emitEvent(host, "nodeTypesChanged", { nodeTypes: cloneNodeTypes() });
  };

  const makeDispatchResult = (
    doc: LayoutDoc,
    ok: boolean,
    changed: boolean,
    error?: string,
  ): LayerStageDispatchResult => ({
    ok,
    changed,
    activeLayerId: doc.activeLayerId,
    layerCount: doc.layers.length,
    ...(error !== undefined ? { error } : {}),
  });

  const failDispatch = (doc: LayoutDoc, error: string): LayerStageDispatchResult =>
    makeDispatchResult(doc, false, false, error);

  const validateCommand = (
    doc: LayoutDoc,
    command: StackCommand,
  ): string | null => {
    try {
      return validateStackCommand(doc, command, nodeSpecs);
    } catch (error) {
      return errorMessage(error);
    }
  };

  const runExternalDispatch = (
    command: StackCommand,
    before: LayoutDoc,
  ): DispatchOutcome => {
    if (externalDispatch === undefined) {
      return {
        ok: false,
        changed: false,
        doc: before,
        error: "dispatch is unavailable",
      };
    }
    let raw: LayerStageExternalDispatchReturn;
    try {
      raw = externalDispatch(command);
    } catch (error) {
      return { ok: false, changed: false, doc: before, error: errorMessage(error) };
    }

    let explicitOk: boolean | undefined;
    let explicitChanged: boolean | undefined;
    let explicitError: string | undefined;
    let returnedDoc: LayoutDoc | undefined;

    if (typeof raw === "boolean") {
      explicitChanged = raw;
    } else if (isLayoutDoc(raw)) {
      returnedDoc = raw;
    } else if (isRecord(raw)) {
      if (typeof raw.ok === "boolean") explicitOk = raw.ok;
      if (typeof raw.changed === "boolean") explicitChanged = raw.changed;
      if (typeof raw.error === "string") explicitError = raw.error;
      if (isLayoutDoc(raw.doc)) returnedDoc = raw.doc;
    }

    if (returnedDoc !== undefined) localDoc = returnedDoc;
    let after: LayoutDoc;
    if (returnedDoc !== undefined) {
      if (options.getDoc !== undefined) {
        const externalDoc = options.getDoc();
        after = externalDoc === before ? returnedDoc : externalDoc;
      } else {
        after = returnedDoc;
      }
    } else {
      after = options.getDoc !== undefined ? options.getDoc() : localDoc;
    }

    const ok = explicitOk ?? explicitError === undefined;
    const changed = explicitChanged ?? (ok && after !== before);
    return {
      ok,
      changed,
      doc: after,
      ...(explicitError !== undefined ? { error: explicitError } : {}),
    };
  };

  const executeCommand = (
    rawCommand: unknown,
    host: LayerStageRpcHost | undefined,
  ): LayerStageDispatchResult => {
    const before = currentDoc();
    if (!isRecord(rawCommand) || typeof rawCommand.type !== "string") {
      return failDispatch(before, "command must be an object with a type");
    }
    const command = rawCommand as unknown as StackCommand;
    const validationError = validateCommand(before, command);
    if (validationError !== null) return failDispatch(before, validationError);

    let outcome: DispatchOutcome;
    if (history !== null) {
      const changed = history.apply(command);
      outcome = { ok: true, changed, doc: history.doc };
    } else {
      outcome = runExternalDispatch(command, before);
    }

    const result = makeDispatchResult(
      outcome.doc,
      outcome.ok,
      outcome.changed,
      outcome.error,
    );
    if (outcome.ok && outcome.changed) emitChanged(host, outcome.doc);
    return result;
  };

  const allocateId = (
    prefix: string,
    doc: LayoutDoc,
    taken: (id: string) => boolean,
  ): string => {
    let id = nextStackId(prefix);
    while (taken(id) || doc.layers.some((layer) => layer.id === id)) {
      id = nextStackId(prefix);
    }
    return id;
  };

  const createMethods = (
    hostProvider: () => LayerStageRpcHost | undefined,
  ): LayerStageRpcMethods => {
    const methods: LayerStageRpcMethods = {
      getSnapshot(): LayerStageSnapshot {
        const doc = cloneJson(currentDoc());
        return {
          activeLayerId: doc.activeLayerId,
          layerCount: doc.layers.length,
          layerIds: doc.layers.map((layer) => layer.id),
          layers: cloneJson(doc.layers),
          nodeTypes: cloneNodeTypes(),
          doc,
        };
      },

      dispatch(params: { command: StackCommand }): LayerStageDispatchResult {
        const record = recordOf(params);
        return executeCommand(record.command, hostProvider());
      },

      addLayer(params?: LayerStageAddLayerParams): LayerStageAddLayerResult {
        const doc = currentDoc();
        const record = recordOf(params);
        const name = record.name;
        const label = record.label;
        const visible = record.visible;
        const locked = record.locked;
        const fail = (error: string): LayerStageAddLayerResult => ({
          ok: false,
          activeLayerId: doc.activeLayerId,
          layerCount: doc.layers.length,
          error,
        });
        if (name !== undefined && typeof name !== "string") {
          return fail("addLayer: name must be a string");
        }
        if (label !== undefined && typeof label !== "string") {
          return fail("addLayer: label must be a string");
        }
        if (visible !== undefined && typeof visible !== "boolean") {
          return fail("addLayer: visible must be boolean");
        }
        if (locked !== undefined && typeof locked !== "boolean") {
          return fail("addLayer: locked must be boolean");
        }

        const layerId = allocateId("layer", doc, (id) =>
          doc.layers.some((layer) => layer.id === id),
        );
        const stackId = allocateId("stack", doc, (id) =>
          Object.prototype.hasOwnProperty.call(doc.nodes, id),
        );
        const stack: StackNode = {
          kind: "stack",
          id: stackId,
          items: [],
          ...(label !== undefined && label.length > 0 ? { label } : {}),
        };
        const layer: Layer = {
          id: layerId,
          rootId: stackId,
          activePaneId: null,
          ...(name !== undefined ? { name } : {}),
          ...(visible !== undefined ? { visible } : {}),
          ...(locked === true ? { pointerEvents: "none" } : {}),
        };
        const command: StackCommand = {
          type: "insertLayer",
          layer,
          nodes: { [stackId]: stack },
        };
        const result = executeCommand(command, hostProvider());
        if (!result.ok) {
          return {
            ok: false,
            activeLayerId: result.activeLayerId,
            layerCount: result.layerCount,
            ...(result.error !== undefined ? { error: result.error } : {}),
          };
        }
        return {
          ok: true,
          layerId,
          activeLayerId: result.activeLayerId,
          layerCount: result.layerCount,
        };
      },

      removeLayer(params: LayerStageLayerParams): LayerStageDispatchResult {
        const record = recordOf(params);
        return executeCommand(
          { type: "removeLayer", layerId: record.layerId as LayerId },
          hostProvider(),
        );
      },

      focusLayer(params: LayerStageLayerParams): LayerStageDispatchResult {
        const record = recordOf(params);
        return executeCommand(
          { type: "focusLayer", layerId: record.layerId as LayerId },
          hostProvider(),
        );
      },

      setLayerVisible(
        params: LayerStageSetLayerVisibleParams,
      ): LayerStageDispatchResult {
        const record = recordOf(params);
        return executeCommand(
          {
            type: "setLayerVisible",
            layerId: record.layerId as LayerId,
            visible: record.visible as boolean,
          },
          hostProvider(),
        );
      },

      setLayerLocked(
        params: LayerStageSetLayerLockedParams,
      ): LayerStageDispatchResult {
        const record = recordOf(params);
        const doc = currentDoc();
        if (typeof record.locked !== "boolean") {
          return failDispatch(doc, "setLayerLocked: locked must be boolean");
        }
        return executeCommand(
          {
            type: "setLayerPointerEvents",
            layerId: record.layerId as LayerId,
            pointerEvents: record.locked ? "none" : "auto",
          },
          hostProvider(),
        );
      },

      registerNodeType(
        params: LayerStageRegisterNodeTypeParams,
        context: LayerStageRpcMethodContext,
      ): LayerStageRegisterNodeTypeResult {
        const host = hostProvider();
        const record = recordOf(params);
        const rawKind = record.kind;
        const rawLabel = record.label;
        const kind = typeof rawKind === "string" ? rawKind.trim() : "";
        if (kind.length === 0) {
          return {
            ok: false,
            kind: "",
            nodeTypes: cloneNodeTypes(),
            error: "registerNodeType: kind is required",
          };
        }
        if (rawLabel !== undefined && typeof rawLabel !== "string") {
          return {
            ok: false,
            kind,
            nodeTypes: cloneNodeTypes(),
            error: "registerNodeType: label must be a string",
          };
        }
        const label =
          typeof rawLabel === "string" && rawLabel.length > 0 ? rawLabel : kind;
        const previous = nodeTypeEntries.get(kind);
        if (previous?.cancelDispose !== undefined) {
          try {
            previous.cancelDispose();
          } catch {
            // Ignore cancellation failures from an outdated owner.
          }
        }
        const entry: NodeTypeEntry = {
          record: { kind, label },
        };
        nodeTypeEntries.set(kind, entry);
        const peer = context?.peer;
        if (peer !== undefined && typeof peer.onDispose === "function") {
          const cancel = peer.onDispose(() => {
            if (nodeTypeEntries.get(kind) !== entry) return;
            nodeTypeEntries.delete(kind);
            emitNodeTypesChanged(host);
          });
          if (typeof cancel === "function") entry.cancelDispose = cancel;
        }
        emitNodeTypesChanged(host);
        return {
          ok: true,
          kind,
          nodeTypes: cloneNodeTypes(),
        };
      },

      listNodeTypes(): LayerStageListNodeTypesResult {
        return { nodeTypes: cloneNodeTypes() };
      },

      undo(): LayerStageDispatchResult {
        const host = hostProvider();
        if (history === null) {
          return failDispatch(
            currentDoc(),
            "undo is unavailable without internal history",
          );
        }
        const changed = history.undo();
        const doc = history.doc;
        if (changed) emitChanged(host, doc);
        return makeDispatchResult(doc, true, changed);
      },

      redo(): LayerStageDispatchResult {
        const host = hostProvider();
        if (history === null) {
          return failDispatch(
            currentDoc(),
            "redo is unavailable without internal history",
          );
        }
        const changed = history.redo();
        const doc = history.doc;
        if (changed) emitChanged(host, doc);
        return makeDispatchResult(doc, true, changed);
      },
    };
    return methods;
  };

  let defaultHost: LayerStageRpcHost | undefined;
  const directMethods = createMethods(() => defaultHost);

  const plugin: LayerStageRpcPlugin = {
    name: pluginName,
    provides: {
      [LAYER_STAGE_CAPABILITY]: directMethods,
    },
    [Symbol.for("addonrpc.v1")](host: LayerStageRpcHost): LayerStageRpcPluginSpec {
      defaultHost = host;
      return {
        name: pluginName,
        provides: {
          [LAYER_STAGE_CAPABILITY]: createMethods(() => host),
        },
      };
    },
  };
  return plugin;
}
