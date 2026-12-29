import { describe, expect, test } from "bun:test";
import {
  LAYOUT_VERSION,
  applyStackCommand,
  cloneLayoutDoc,
  collectReachable,
  computeStageGeometry,
  createStackHistory,
  createStackLayerManagerDataSource,
  getNodeChildIds,
  isStackNode,
  layerNodeIds,
  layoutIndex,
  planDuplicateStackLayer,
  planMove,
  preserveHiddenEntities,
  stripHiddenFromDoc,
  validateStackLayoutDoc,
  type CustomLayoutNode,
  type LayoutDoc,
  type NodeId,
  type NodeSpec,
  type NodeSpecMap,
  type StackCommand,
} from "../src/index.ts";

/**
 * Custom node whose child list uses a non-standard property name (`cells`)
 * so the core can only traverse it through NodeSpec.childIds, never through
 * a hardcoded `node.children` field.
 */
interface GridNode extends CustomLayoutNode {
  readonly kind: "grid";
  readonly id: string;
  readonly cells: NodeId[];
  readonly columns?: number;
  readonly gap?: number;
  readonly pad?: number;
  readonly label?: string;
  readonly color?: string;
}

const gridSpec: NodeSpec<GridNode> = {
  kind: "grid",
  childIds(node) {
    return node.cells;
  },
  clone(node) {
    return { ...node, cells: [...node.cells] };
  },
  mapChildIds(node, map) {
    const cells: NodeId[] = [];
    for (const cell of node.cells) {
      const mapped = map(cell);
      if (mapped !== null) cells.push(mapped);
    }
    return { ...node, cells };
  },
  validate(node) {
    if (!Array.isArray(node.cells)) return "cells must be an array";
    if (node.cells.length === 0) return "grid requires at least one cell";
    return null;
  },
  label(node) {
    return `Grid ${node.id}`;
  },
  layoutChildren(node, rect) {
    const pad = typeof node.pad === "number" ? node.pad : 0;
    const columns = Math.max(1, node.columns ?? 1);
    const gap = typeof node.gap === "number" ? node.gap : 0;
    const innerX = rect.x + pad;
    const innerY = rect.y + pad;
    const innerWidth = Math.max(0, rect.width - pad * 2);
    const innerHeight = Math.max(0, rect.height - pad * 2);
    const rows = Math.max(1, Math.ceil(node.cells.length / columns));
    const cellWidth = Math.max(0, (innerWidth - gap * (columns - 1)) / columns);
    const cellHeight = Math.max(0, (innerHeight - gap * (rows - 1)) / rows);
    return node.cells.map((nodeId, index) => {
      const col = index % columns;
      const row = Math.floor(index / columns);
      return {
        nodeId,
        rect: {
          x: innerX + col * (cellWidth + gap),
          y: innerY + row * (cellHeight + gap),
          width: cellWidth,
          height: cellHeight,
        },
      };
    });
  },
};

const specs: NodeSpecMap = { grid: gridSpec };

function gridDoc(): LayoutDoc<GridNode> {
  return {
    version: LAYOUT_VERSION,
    activeLayerId: "L1",
    layers: [
      {
        id: "L2",
        name: "Other",
        rootId: "pother",
        activePaneId: "pother",
      },
      {
        id: "L1",
        name: "Grid Layer",
        rootId: "grid-1",
        activePaneId: "p1",
      },
    ],
    nodes: {
      "grid-1": {
        kind: "grid",
        id: "grid-1",
        cells: ["s1"],
        columns: 1,
        gap: 0,
        pad: 12,
        label: "s1",
        color: "s1",
      },
      s1: {
        kind: "stack",
        id: "s1",
        label: "Cell Stack",
        items: [{ id: "i1", nodeId: "p1", name: "Cell Item" }],
      },
      p1: { kind: "pane", id: "p1", title: "Cell Pane" },
      pother: { kind: "pane", id: "pother", title: "Other Pane" },
    },
  };
}

describe("NodeSpec extension seam", () => {
  test("validate and traverse custom nodes through spec hooks", () => {
    const doc = gridDoc();
    expect(validateStackLayoutDoc(doc, specs)).toEqual({ ok: true, errors: [] });
    // Without specs the unknown custom kind is rejected.
    const withoutSpecs = validateStackLayoutDoc(doc);
    expect(withoutSpecs.ok).toBe(false);
    expect(withoutSpecs.errors.some((error) => error.includes("nodes.grid-1.kind"))).toBe(true);

    expect(collectReachable(doc, specs)).toEqual(["pother", "grid-1", "s1", "p1"]);
    expect(collectReachable(doc)).toEqual(["pother", "grid-1"]);
    expect(layerNodeIds(doc, "L1", specs)).toEqual(["grid-1", "s1", "p1"]);

    const invalidCellDoc: LayoutDoc<GridNode> = {
      ...doc,
      layers: [
        { id: "L1", rootId: "grid-bad", activePaneId: null },
        { id: "L2", rootId: "pother", activePaneId: "pother" },
      ],
      nodes: {
        ...doc.nodes,
        "grid-bad": { kind: "grid", id: "grid-bad", cells: [] },
      },
    };
    const invalid = validateStackLayoutDoc(invalidCellDoc, specs);
    expect(invalid.ok).toBe(false);
    expect(invalid.errors.some((error) => error.includes("grid requires at least one cell"))).toBe(true);
  });

  test("cloneLayoutDoc clones custom nodes through NodeSpec.clone", () => {
    const doc = gridDoc();
    const cloned = cloneLayoutDoc(doc, specs);
    expect(cloned).not.toBe(doc);
    expect(cloned.layers).not.toBe(doc.layers);
    expect(cloned.nodes["grid-1"]).not.toBe(doc.nodes["grid-1"]);
    const grid = cloned.nodes["grid-1"] as GridNode;
    const original = doc.nodes["grid-1"] as GridNode;
    expect(grid.kind).toBe("grid");
    expect(grid.cells).toEqual(["s1"]);
    expect(grid.cells).not.toBe(original.cells);
    expect(validateStackLayoutDoc(cloned, specs)).toEqual({ ok: true, errors: [] });
  });

  test("removeLayer garbage-collects custom descendants with specs", () => {
    const doc = gridDoc();
    const removed = applyStackCommand(
      doc,
      { type: "removeLayer", layerId: "L1" },
      specs,
    );
    expect(removed).not.toBe(doc);
    expect(removed.layers.map((layer) => layer.id)).toEqual(["L2"]);
    expect(removed.nodes["grid-1"]).toBeUndefined();
    expect(removed.nodes.s1).toBeUndefined();
    expect(removed.nodes.p1).toBeUndefined();
    expect(removed.nodes.pother).toBeDefined();
    expect(validateStackLayoutDoc(removed, specs)).toEqual({ ok: true, errors: [] });
  });

  test("geometry recursively lays out custom children via NodeSpec.layoutChildren", () => {
    const doc = gridDoc();
    const geo = computeStageGeometry(doc, { width: 400, height: 300 }, specs);
    const custom = geo.customsById["grid-1"];
    expect(custom).toBeDefined();
    expect(custom?.kind).toBe("custom");
    expect(custom?.label).toBe("Grid grid-1");
    expect(custom?.childIds).toEqual(["s1"]);
    expect(custom?.box).toEqual({ x: 0, y: 0, width: 400, height: 300 });

    const pane = geo.panesById.p1;
    expect(pane).toBeDefined();
    expect(pane?.box).toEqual({ x: 12, y: 12, width: 376, height: 276 });
    expect(pane?.frame).toEqual({ x: 12, y: 12, width: 376, height: 276 });
    expect(geo.stacksById.s1?.box).toEqual({ x: 12, y: 12, width: 376, height: 276 });
    expect(geo.nodesById["grid-1"]?.kind).toBe("custom");
  });

  test("layerManager data source traverses and labels custom nodes", () => {
    const doc = gridDoc();
    const ds = createStackLayerManagerDataSource(() => doc, specs);
    const rows = ds.getRows({
      expandedKeys: new Set([
        "layer:L1",
        "node:grid-1",
        "node:s1",
        "stack-item:s1:i1",
      ]),
    }).rows;
    const customRow = rows.find((row) => row.kind === "custom" && row.id === "grid-1");
    expect(customRow).toBeDefined();
    expect(customRow?.label).toBe("Grid grid-1");
    expect(customRow?.childCount).toBe(1);
    expect(rows.some((row) => row.kind === "stack" && row.id === "s1")).toBe(true);
    expect(rows.some((row) => row.kind === "pane" && row.id === "p1")).toBe(true);

    const passthrough = ds.planAction({ type: "deleteLayer", layerId: "L1" });
    expect(passthrough).not.toBeNull();
  });

  test("planMove resolves node ownership through custom child traversal", () => {
    const doc = gridDoc();
    const seen: Array<{ nodeId: NodeId; layerId: string | null }> = [];
    const plan = planMove(
      doc,
      {
        action: "moveElements",
        targets: [{ kind: "node", nodeId: "p1" }],
        delta: { dx: 5, dy: 7 },
        options: {
          nodeSpecs: specs,
          nodeAdapter: ({ nodeId, layerId }) => {
            seen.push({ nodeId, layerId });
            return [];
          },
        },
      },
    );
    expect(plan.nodeTargets).toEqual(["p1"]);
    expect(seen).toEqual([{ nodeId: "p1", layerId: "L1" }]);

    // Third-argument specs override path works too.
    const seenSecond: Array<{ nodeId: NodeId; layerId: string | null }> = [];
    const plan2 = planMove(
      doc,
      {
        action: "moveElements",
        targets: [{ kind: "node", nodeId: "s1" }],
        delta: { dx: 1, dy: 1 },
        options: {
          nodeAdapter: ({ nodeId, layerId }) => {
            seenSecond.push({ nodeId, layerId });
            return [];
          },
        },
      },
      specs,
    );
    expect(plan2.nodeTargets).toEqual(["s1"]);
    expect(seenSecond).toEqual([{ nodeId: "s1", layerId: "L1" }]);

    // Without specs ownership cannot be resolved through the custom node.
    const seenWithout: Array<{ nodeId: NodeId; layerId: string | null }> = [];
    planMove(doc, {
      action: "moveElements",
      targets: [{ kind: "node", nodeId: "p1" }],
      delta: { dx: 1, dy: 1 },
      options: {
        nodeAdapter: ({ nodeId, layerId }) => {
          seenWithout.push({ nodeId, layerId });
          return [];
        },
      },
    });
    expect(seenWithout).toEqual([{ nodeId: "p1", layerId: null }]);
  });

  test("history undo/redo preserves custom nodes and supports custom insert commands", () => {
    const doc = gridDoc();
    const history = createStackHistory(doc, { nodeSpecs: specs });

    expect(
      history.apply({
        type: "setStackItem",
        stackId: "s1",
        itemId: "i1",
        patch: { visible: false },
      }),
    ).toBe(true);
    const stack = history.doc.nodes.s1;
    expect(isStackNode(stack) && stack.items[0]?.visible).toBe(false);
    expect(validateStackLayoutDoc(history.doc, specs).ok).toBe(true);
    expect(history.undo()).toBe(true);
    const restored = history.doc.nodes.s1;
    expect(isStackNode(restored) && restored.items[0]?.visible).toBeUndefined();
    expect(validateStackLayoutDoc(history.doc, specs).ok).toBe(true);

    const insertCustom = {
      type: "insertLayer",
      layer: { id: "L3", rootId: "grid-2", activePaneId: "p2" },
      nodes: {
        "grid-2": { kind: "grid", id: "grid-2", cells: ["s2"], pad: 4 },
        s2: {
          kind: "stack",
          id: "s2",
          items: [{ id: "i2", nodeId: "p2" }],
        },
        p2: { kind: "pane", id: "p2", title: "Pane 2" },
      },
    } as unknown as StackCommand;
    expect(history.apply(insertCustom)).toBe(true);
    expect(history.doc.nodes["grid-2"]).toBeDefined();
    expect(validateStackLayoutDoc(history.doc, specs)).toEqual({ ok: true, errors: [] });
    expect(history.undo()).toBe(true);
    expect(history.doc.nodes["grid-2"]).toBeUndefined();
    expect(history.redo()).toBe(true);
    expect(history.doc.nodes["grid-2"]).toBeDefined();
  });

  test("duplicating a custom-root layer remaps custom children and stays valid", () => {
    const doc = gridDoc();
    const plan = planDuplicateStackLayer(doc, "L1", { nodeSpecs: specs });
    expect(plan).not.toBeNull();
    const next = applyStackCommand(doc, plan!.command, specs);
    expect(next.layers.some((layer) => layer.id === plan!.layerId)).toBe(true);
    const clonedGrid = next.nodes[plan!.rootId] as GridNode;
    expect(clonedGrid.kind).toBe("grid");
    expect(clonedGrid.id).toBe(plan!.rootId);
    expect(clonedGrid.cells).toHaveLength(1);
    expect(clonedGrid.cells[0]).not.toBe("s1");
    expect(clonedGrid.label).toBe("s1");
    expect(clonedGrid.color).toBe("s1");
    expect(next.nodes[clonedGrid.cells[0]!]?.kind).toBe("stack");
    expect(validateStackLayoutDoc(next, specs)).toEqual({ ok: true, errors: [] });
  });

  test("getNodeChildIds defensively handles malformed spec output and validation flags dangling children", () => {
    interface LooseNode extends CustomLayoutNode {
      readonly kind: "loose";
      readonly id: string;
      readonly raw: unknown;
    }
    const looseSpec: NodeSpec<LooseNode> = {
      kind: "loose",
      childIds(node) {
        return node.raw as NodeId[];
      },
    };
    const looseSpecs: NodeSpecMap = { ...specs, loose: looseSpec };
    const node = { kind: "loose", id: "loose-1", raw: "not-an-array" } as LooseNode;
    expect(getNodeChildIds(node, looseSpecs)).toEqual([]);
    const mixed = {
      kind: "loose",
      id: "loose-1",
      raw: ["p1", 42, null, { id: "p2" }],
    } as unknown as LooseNode;
    expect(getNodeChildIds(mixed, looseSpecs)).toEqual(["p1"]);

    const danglingDoc: LayoutDoc<GridNode> = {
      ...gridDoc(),
      nodes: {
        ...gridDoc().nodes,
        "grid-1": { kind: "grid", id: "grid-1", cells: ["missing"] },
      },
    };
    const result = validateStackLayoutDoc(danglingDoc, specs);
    expect(result.ok).toBe(false);
    expect(
      result.errors.some((error) =>
        error.includes("nodes.grid-1.childIds: unknown child node missing"),
      ),
    ).toBe(true);
  });

  test("cloneLayoutDoc shallow-copies custom nodes without a spec", () => {
    const doc: LayoutDoc = {
      version: LAYOUT_VERSION,
      activeLayerId: "L1",
      layers: [{ id: "L1", rootId: "mystery-1", activePaneId: null }],
      nodes: {
        "mystery-1": { kind: "mystery", id: "mystery-1", extra: { value: 1 } } as unknown as CustomLayoutNode,
      },
    };
    const cloned = cloneLayoutDoc(doc);
    expect(cloned).not.toBe(doc);
    expect(cloned.nodes["mystery-1"]).not.toBe(doc.nodes["mystery-1"]);
    expect(cloned.nodes["mystery-1"]).toEqual(doc.nodes["mystery-1"]);
  });

  test("stripHiddenFromDoc and preserveHiddenEntities filter/restore custom child refs", () => {
    const source: LayoutDoc<GridNode> = {
      version: LAYOUT_VERSION,
      activeLayerId: "L1",
      layers: [{ id: "L1", rootId: "grid-1", activePaneId: "p1" }],
      nodes: {
        "grid-1": {
          kind: "grid",
          id: "grid-1",
          cells: ["s1", "_hidden-stack"],
          columns: 2,
          gap: 4,
          pad: 8,
          color: "teal",
        },
        s1: {
          kind: "stack",
          id: "s1",
          items: [{ id: "i1", nodeId: "p1" }],
        },
        p1: { kind: "pane", id: "p1", title: "Visible" },
        "_hidden-stack": {
          kind: "stack",
          id: "_hidden-stack",
          items: [{ id: "_hi", nodeId: "_hidden-pane" }],
        },
        "_hidden-pane": { kind: "pane", id: "_hidden-pane", title: "Hidden" },
      },
    };
    const stripped = stripHiddenFromDoc(source, specs);
    expect(stripped).not.toBe(source);
    const strippedGrid = stripped.nodes["grid-1"] as GridNode;
    expect(strippedGrid.cells).toEqual(["s1"]);
    expect(stripped.nodes["_hidden-stack"]).toBeUndefined();
    expect(stripped.nodes["_hidden-pane"]).toBeUndefined();
    expect(validateStackLayoutDoc(stripped, specs)).toEqual({ ok: true, errors: [] });

    const otherSource: LayoutDoc<GridNode> = {
      ...source,
      nodes: {
        ...source.nodes,
        "grid-1": { ...(source.nodes["grid-1"] as GridNode), columns: 5 },
      },
    };
    const restored = preserveHiddenEntities(stripped, otherSource, specs);
    const restoredGrid = restored.nodes["grid-1"] as GridNode;
    expect(restoredGrid.cells).toEqual(["s1", "_hidden-stack"]);
    expect(restoredGrid.columns).toBe(2);
    expect(restoredGrid.color).toBe("teal");
    expect(restored.nodes["_hidden-stack"]).toBeDefined();
    expect(restored.nodes["_hidden-pane"]).toBeDefined();
    expect(validateStackLayoutDoc(restored, specs)).toEqual({ ok: true, errors: [] });

    // A custom node without mapChildIds falls back to appending to the array returned by childIds.
    interface MutableNode extends CustomLayoutNode {
      readonly kind: "mutable";
      readonly id: string;
      readonly links: NodeId[];
    }
    const mutableSpec: NodeSpec<MutableNode> = {
      kind: "mutable",
      childIds: (node) => node.links,
      clone: (node) => ({ ...node, links: [...node.links] }),
    };
    const mutableSpecs: NodeSpecMap = { mutable: mutableSpec };
    const target: LayoutDoc<MutableNode> = {
      version: LAYOUT_VERSION,
      activeLayerId: "L1",
      layers: [{ id: "L1", rootId: "m1", activePaneId: "p1" }],
      nodes: {
        m1: { kind: "mutable", id: "m1", links: ["p1"] },
        p1: { kind: "pane", id: "p1" },
      },
    };
    const withHidden: LayoutDoc<MutableNode> = {
      version: LAYOUT_VERSION,
      activeLayerId: "L1",
      layers: [{ id: "L1", rootId: "m1", activePaneId: "p1" }],
      nodes: {
        m1: { kind: "mutable", id: "m1", links: ["p1", "_h"] },
        p1: { kind: "pane", id: "p1" },
        "_h": { kind: "pane", id: "_h" },
      },
    };
    const appended = preserveHiddenEntities(target, withHidden, mutableSpecs);
    expect((appended.nodes.m1 as MutableNode).links).toEqual(["p1", "_h"]);
    expect(appended.nodes["_h"]).toBeDefined();
  });

  test("tree indexes cache by WeakMap keyed by doc and spec identity", () => {
    const doc = gridDoc();
    const defaultIndex = layoutIndex(doc);
    expect(layoutIndex(doc)).toBe(defaultIndex);

    const specIndex = layoutIndex(doc, specs);
    expect(layoutIndex(doc, specs)).toBe(specIndex);
    expect(specIndex).not.toBe(defaultIndex);
    expect(defaultIndex.layerNodes.get("L1")).toEqual(["grid-1"]);
    expect(specIndex.layerNodes.get("L1")).toEqual(["grid-1", "s1", "p1"]);

    const tempSpecs: NodeSpecMap = { ...specs };
    const tempIndex = layoutIndex(doc, tempSpecs);
    expect(layoutIndex(doc, tempSpecs)).toBe(tempIndex);
    expect(tempIndex).not.toBe(specIndex);
  });
});
