import { describe, expect, test } from "bun:test";
import { applyStackCommand } from "../src/commands.ts";
import { createStackLayout, type LayoutDoc } from "../src/primitives.ts";
import {
  LAYER_STAGE_CAPABILITY,
  createLayerStageRpcPlugin,
  type LayerStageJsonValue,
  type LayerStageRpcHost,
  type LayerStageRpcMethods,
  type LayerStageRpcPeer,
  type LayerStageRpcPlugin,
} from "../src/rpc.ts";

const RPC_SYMBOL = Symbol.for("addonrpc.v1");

interface RecordedEvent {
  capability: string;
  event: string;
  payload: LayerStageJsonValue | undefined;
}

function deepFreeze<T>(value: T): T {
  if (value === null || typeof value !== "object") return value;
  if (Array.isArray(value)) {
    for (const entry of value) deepFreeze(entry);
    Object.freeze(value);
    return value;
  }
  const record = value as Record<string, unknown>;
  for (const key of Object.keys(record)) deepFreeze(record[key]);
  Object.freeze(value);
  return value;
}

function createFakeHost(events: RecordedEvent[], freezePayloads = false): LayerStageRpcHost {
  return {
    id: "host-1",
    name: "test-host",
    emit(capability, event, payload) {
      if (freezePayloads && payload !== undefined) deepFreeze(payload);
      events.push({ capability, event, payload });
    },
    onDispose() {
      return () => {};
    },
  };
}

function createFakePeer(): {
  peer: LayerStageRpcPeer;
  dispose(): void;
  disposerCount(): number;
} {
  const callbacks = new Set<() => void>();
  return {
    peer: {
      onDispose(undo) {
        callbacks.add(undo);
        return () => {
          callbacks.delete(undo);
        };
      },
    },
    dispose() {
      for (const undo of Array.from(callbacks)) {
        callbacks.delete(undo);
        undo();
      }
    },
    disposerCount() {
      return callbacks.size;
    },
  };
}

function mountFactory(
  plugin: LayerStageRpcPlugin,
  host: LayerStageRpcHost,
): LayerStageRpcMethods {
  const factory = plugin[RPC_SYMBOL];
  if (factory === undefined) throw new Error("missing addonrpc.v1 factory");
  const spec = factory(host);
  const methods = spec.provides[LAYER_STAGE_CAPABILITY];
  if (methods === undefined) throw new Error("missing layer capability");
  return methods;
}

describe("layer stage rpc plugin", () => {
  test("exposes the addonrpc.v1 factory and pure JSON initial snapshot", () => {
    const events: RecordedEvent[] = [];
    const host = createFakeHost(events);
    const plugin = createLayerStageRpcPlugin();
    expect(plugin.name).toBe("layer-layout");
    expect(typeof plugin[RPC_SYMBOL]).toBe("function");

    const spec = plugin[RPC_SYMBOL]!(host);
    expect(spec.name).toBe("layer-layout");
    const methods = mountFactory(plugin, host);
    const snapshot = methods.getSnapshot();
    expect(snapshot.layerCount).toBe(1);
    expect(snapshot.layers).toHaveLength(1);
    expect(snapshot.layerIds).toEqual(snapshot.layers.map((layer) => layer.id));
    expect(snapshot.activeLayerId).toBe(snapshot.layerIds[0]!);
    expect(snapshot.nodeTypes).toEqual([]);
    expect(snapshot.doc.version).toBe("0.1.0");
    expect(snapshot.doc.activeLayerId).toBe(snapshot.activeLayerId);
    expect(JSON.parse(JSON.stringify(snapshot))).toEqual(snapshot);
  });

  test("supports layer commands, dispatch, undo/redo and changed events", () => {
    const events: RecordedEvent[] = [];
    const host = createFakeHost(events);
    const initial = createStackLayout({
      layers: [
        {
          id: "L1",
          name: "Main",
          root: {
            kind: "stack",
            id: "s1",
            items: [{ id: "i1", node: { kind: "pane", id: "p1", title: "P1" } }],
          },
        },
      ],
    });
    const plugin = createLayerStageRpcPlugin({ doc: initial });
    const api = mountFactory(plugin, host);

    const addA = api.addLayer({ name: "Tools", label: "Tools Stack", locked: false });
    expect(addA.ok).toBe(true);
    expect(addA.layerCount).toBe(2);
    expect(addA.layerId).toBeDefined();
    const layerA = addA.layerId!;
    expect(addA.activeLayerId).toBe(layerA);
    expect(events).toHaveLength(1);
    expect(events[0]).toEqual({
      capability: LAYER_STAGE_CAPABILITY,
      event: "changed",
      payload: {
        activeLayerId: layerA,
        layerCount: 2,
        layerIds: ["L1", layerA],
      },
    });

    const addB = api.addLayer({ name: "Hidden", label: "Hidden Stack", visible: true });
    expect(addB.ok).toBe(true);
    expect(addB.layerCount).toBe(3);
    const layerB = addB.layerId!;

    let snapshot = api.getSnapshot();
    const layerARecord = snapshot.layers.find((layer) => layer.id === layerA);
    expect(layerARecord?.name).toBe("Tools");
    expect(snapshot.doc.nodes[layerARecord!.rootId]).toMatchObject({
      kind: "stack",
      label: "Tools Stack",
    });

    const focusResult = api.focusLayer({ layerId: layerA });
    expect(focusResult).toEqual({
      ok: true,
      changed: true,
      activeLayerId: layerA,
      layerCount: 3,
    });
    expect(api.getSnapshot().activeLayerId).toBe(layerA);

    const hideResult = api.setLayerVisible({ layerId: layerB, visible: false });
    expect(hideResult.ok).toBe(true);
    expect(hideResult.changed).toBe(true);
    snapshot = api.getSnapshot();
    expect(snapshot.layers.find((layer) => layer.id === layerB)?.visible).toBe(false);
    expect(snapshot.activeLayerId).toBe(layerA);

    const lockResult = api.setLayerLocked({ layerId: layerA, locked: true });
    expect(lockResult.ok).toBe(true);
    expect(lockResult.activeLayerId).toBe("L1");
    snapshot = api.getSnapshot();
    expect(snapshot.layers.find((layer) => layer.id === layerA)?.pointerEvents).toBe("none");

    const unlockResult = api.setLayerLocked({ layerId: layerA, locked: false });
    expect(unlockResult.ok).toBe(true);
    expect(unlockResult.changed).toBe(true);

    const dispatchResult = api.dispatch({
      command: { type: "setLayerName", layerId: "L1", name: "Renamed Main" },
    });
    expect(dispatchResult).toEqual({
      ok: true,
      changed: true,
      activeLayerId: "L1",
      layerCount: 3,
    });
    expect(api.getSnapshot().layers.find((layer) => layer.id === "L1")?.name).toBe(
      "Renamed Main",
    );

    const beforeInvalid = events.length;
    const invalid = api.dispatch({
      command: { type: "focusLayer", layerId: "missing" },
    });
    expect(invalid.ok).toBe(false);
    expect(invalid.changed).toBe(false);
    expect(invalid.error).toBeDefined();
    expect(events).toHaveLength(beforeInvalid);

    const removeResult = api.removeLayer({ layerId: layerB });
    expect(removeResult).toEqual({
      ok: true,
      changed: true,
      activeLayerId: "L1",
      layerCount: 2,
    });
    expect(api.getSnapshot().layerCount).toBe(2);

    const beforeUndo = events.length;
    const undoResult = api.undo();
    expect(undoResult.ok).toBe(true);
    expect(undoResult.changed).toBe(true);
    expect(undoResult.layerCount).toBe(3);
    expect(api.getSnapshot().layerIds).toContain(layerB);
    expect(events).toHaveLength(beforeUndo + 1);
    expect(events.at(-1)?.event).toBe("changed");
    expect(events.at(-1)?.payload).toMatchObject({ layerCount: 3 });

    const redoResult = api.redo();
    expect(redoResult.ok).toBe(true);
    expect(redoResult.changed).toBe(true);
    expect(redoResult.layerCount).toBe(2);
    expect(api.getSnapshot().layerIds).not.toContain(layerB);
    expect(events.at(-1)?.event).toBe("changed");

    const noRedo = api.redo();
    expect(noRedo.ok).toBe(true);
    expect(noRedo.changed).toBe(false);
  });

  test("registers node types and retracts them through peer.onDispose", () => {
    const events: RecordedEvent[] = [];
    const host = createFakeHost(events);
    const plugin = createLayerStageRpcPlugin();
    const api = mountFactory(plugin, host);
    const first = createFakePeer();
    const second = createFakePeer();

    const registered = api.registerNodeType(
      { kind: "graph", label: "Graph" },
      { peer: first.peer },
    );
    expect(registered).toEqual({
      ok: true,
      kind: "graph",
      nodeTypes: [{ kind: "graph", label: "Graph" }],
    });
    expect(first.disposerCount()).toBe(1);
    expect(events.at(-1)).toEqual({
      capability: LAYER_STAGE_CAPABILITY,
      event: "nodeTypesChanged",
      payload: { nodeTypes: [{ kind: "graph", label: "Graph" }] },
    });
    expect(api.listNodeTypes()).toEqual({
      nodeTypes: [{ kind: "graph", label: "Graph" }],
    });

    const secondKind = api.registerNodeType(
      { kind: "table", label: "Table" },
      { peer: second.peer },
    );
    expect(secondKind.ok).toBe(true);
    expect(secondKind.nodeTypes).toHaveLength(2);

    // Overwriting a kind from another peer must not let the stale disposer remove it.
    api.registerNodeType({ kind: "graph", label: "Graph 2" }, { peer: second.peer });
    first.dispose();
    expect(api.listNodeTypes().nodeTypes).toEqual([
      { kind: "graph", label: "Graph 2" },
      { kind: "table", label: "Table" },
    ]);

    const beforeDispose = events.length;
    second.dispose();
    expect(api.listNodeTypes().nodeTypes).toEqual([]);
    expect(events.length).toBeGreaterThan(beforeDispose);
    expect(events.at(-1)).toEqual({
      capability: LAYER_STAGE_CAPABILITY,
      event: "nodeTypesChanged",
      payload: { nodeTypes: [] },
    });
  });

  test("snapshots remain isolated when frozen in place like strict addonRPC", () => {
    const events: RecordedEvent[] = [];
    const host = createFakeHost(events, true);
    const plugin = createLayerStageRpcPlugin();
    const api = mountFactory(plugin, host);
    const fakePeer = createFakePeer();

    const snapshot = api.getSnapshot();
    deepFreeze(snapshot);
    expect(Object.isFrozen(snapshot)).toBe(true);
    expect(Object.isFrozen(snapshot.layers)).toBe(true);
    expect(Object.isFrozen(snapshot.doc)).toBe(true);
    expect(Object.isFrozen(snapshot.nodeTypes)).toBe(true);

    const added = api.addLayer({ name: "AfterFreeze" });
    expect(added.ok).toBe(true);
    expect(added.layerCount).toBe(2);
    expect(added.layerId).toBeDefined();
    expect(added.activeLayerId).toBe(added.layerId!);

    const registered = api.registerNodeType(
      { kind: "panel", label: "Panel" },
      { peer: fakePeer.peer },
    );
    expect(registered.ok).toBe(true);
    expect(registered.nodeTypes).toEqual([{ kind: "panel", label: "Panel" }]);
    expect(api.listNodeTypes().nodeTypes).toEqual([{ kind: "panel", label: "Panel" }]);

    const nextSnapshot = api.getSnapshot();
    deepFreeze(nextSnapshot);
    expect(nextSnapshot.layerCount).toBe(2);
    expect(nextSnapshot.layers.some((layer) => layer.name === "AfterFreeze")).toBe(true);
    expect(nextSnapshot.nodeTypes).toEqual([{ kind: "panel", label: "Panel" }]);

    const afterFreeze = api.addLayer({ name: "StillWorks" });
    expect(afterFreeze.ok).toBe(true);
    expect(afterFreeze.layerCount).toBe(3);
    expect(events.every((entry) => entry.capability === LAYER_STAGE_CAPABILITY)).toBe(true);
  });

  test("supports external getDoc/dispatch integration", () => {
    const events: RecordedEvent[] = [];
    const host = createFakeHost(events, true);
    let externalDoc: LayoutDoc = createStackLayout({
      layers: [
        {
          id: "ext",
          root: {
            kind: "stack",
            id: "ext-stack",
            items: [{ id: "ext-item", node: { kind: "pane", id: "ext-pane" } }],
          },
        },
      ],
    });
    const seenCommands: string[] = [];
    const plugin = createLayerStageRpcPlugin({
      getDoc: () => externalDoc,
      dispatch(command) {
        seenCommands.push(command.type);
        const previous = externalDoc;
        externalDoc = applyStackCommand(externalDoc, command);
        return externalDoc !== previous;
      },
    });
    const api = mountFactory(plugin, host);
    expect(api.getSnapshot().activeLayerId).toBe("ext");
    const result = api.dispatch({
      command: { type: "setLayerName", layerId: "ext", name: "External" },
    });
    expect(result).toEqual({
      ok: true,
      changed: true,
      activeLayerId: "ext",
      layerCount: 1,
    });
    expect(seenCommands).toEqual(["setLayerName"]);
    expect(api.getSnapshot().layers[0]?.name).toBe("External");
    expect(events.at(-1)?.event).toBe("changed");
    expect(api.undo().ok).toBe(false);
  });
});
