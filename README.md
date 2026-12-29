# @addonrpc/layer-layout

Zero-runtime-dependency layer / stack layout kernel, pure canvas & move planners, history, layer-manager data source, and an optional DOM stage renderer. Extracted from the zero-Pipe slice of `niri-layout-js` with no imports back to it.

## Exports

- `.` — types, primitives, commands, geometry, history, layer manager, canvas and move planners.
- `./canvas` — infinite-canvas geometry helpers (`canvasFrameForLayer`, camera bounds/clamp/pan, `computeCanvasBounds`).
- `./move` — pure `planMove` / `planCanvasPan` / `planElementsMove` planners.
- `./dom` — `mountStage`, `mountStackLayerManager` (alias `mountLayerManager`), stage styles helpers, DOM types.
- `./styles` — OKLCH `STAGE_STYLES`, `ensureStageStyles`, `resolveTheme`, `resolveDensity`.

## Quick start

```ts
import {
  createStackLayout,
  applyStackCommand,
  createStackHistory,
  computeStageGeometry,
  planMove,
  createStackLayerManagerDataSource,
} from "@addonrpc/layer-layout";

const doc = createStackLayout({
  layers: [
    {
      id: "L1",
      root: {
        kind: "stack",
        id: "s1",
        items: [{ id: "i1", node: { kind: "pane", id: "p1", title: "Hello" } }],
      },
    },
  ],
});
```

## NodeSpec extension seam

Custom node kinds are hosted through pure functional specs; the core never hardcodes custom fields such as `children`.

```ts
import type { CustomLayoutNode, LayoutDoc, NodeSpec, NodeSpecMap } from "@addonrpc/layer-layout";

interface GridNode extends CustomLayoutNode {
  readonly kind: "grid";
  readonly cells: string[];
}

const grid: NodeSpec<GridNode> = {
  kind: "grid",
  childIds: (node) => node.cells,
  clone: (node) => ({ ...node, cells: [...node.cells] }),
  validate: (node) => (node.cells.length > 0 ? null : "grid requires cells"),
  label: (node) => `Grid ${node.id}`,
  layoutChildren: (node, rect) => node.cells.map((nodeId) => ({ nodeId, rect })),
};
const nodeSpecs: NodeSpecMap = { grid };
```

Pass `nodeSpecs` to `validateStackLayoutDoc`, `collectReachable`, `cloneLayoutDoc`, `collectSubtreeIds`, `collectSubtreePaneIds`, `layerNodeIds`, `applyStackCommand`/`validateStackCommand`, `computeStageGeometry`, `planMove`/options, `createStackHistory`, `createStackLayerManagerDataSource`, `mountStage`, and `mountStackLayerManager`.

## DOM stage extension

```ts
import { mountStage } from "@addonrpc/layer-layout/dom";

const stage = mountStage(container, doc, {
  nodeSpecs,
  renderNode(ctx) {
    // ctx.root is `.nl-custom-node[data-node-kind="grid"]`
    // ctx.body/.slot is the content slot; ctx.host exposes toWorld/overlayRoot/getCamera/postCommit/dispatch
    const el = document.createElement("div");
    ctx.body.appendChild(el);
    return () => { /* cleanup on removal / destroy */ };
  },
});

stage.host.postCommit(() => { /* runs in a batch at the end of render() */ });
```

`stage.host.overlayRoot` is a top-level `.nl-stage-overlay` sibling outside `.nl-canvas`, unaffected by layer `inert`, clipping, or camera transforms.

## Runtime boundaries

- Core `src/*.ts` (everything outside `src/dom/`) runs in QuickJS with no host globals, timers, console, Node imports, or browser DOM globals.
- `src/dom/` is the only browser-DOM boundary.
- Styles use OKLCH/OKLab only.
- Zero third-party runtime dependencies and zero Pipe implementation/imports.

## Scripts

```bash
bun install
bun run typecheck   # tsc -p tsconfig.check.json
bun run build       # tsc -p tsconfig.json -> dist/
bun run test        # bun test test
```
