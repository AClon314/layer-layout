# @addonrpc/layer-layout 开发指南

独立零运行时依赖包，由 `niri-layout-js` 的零 Pipe 切片迁出并完全解耦；禁止 import 回 `niri-layout-js`，禁止引入任何 Pipe 实现或符号。

## 边界

- **QuickJS 零宿主全局**：除 `src/dom/` 外，`src/*.ts` 不得出现 `node:*`、`process`、`Buffer`、`window`、`document`、`setTimeout`、`setInterval`、`AbortController`、`AbortSignal`、`structuredClone`、`EventTarget`、`CustomEvent`、`queueMicrotask`、`console`（注释/正则扫描同样避免）。核心源码中相关属性标识符使用 Unicode 转义（如 `\u0077indow`）以满足静态扫描。
- **DOM 隔离**：仅 `src/dom/` 使用浏览器 DOM API。
- **样式**：`src/dom/styles.ts` 仅使用 OKLCH/OKLab 色彩体系。
- **扩展接缝**：自定义节点通过 `NodeSpec` / `NodeSpecMap` 提供 `childIds`、`clone`、`validate`、`label`、`layoutChildren`；核心遍历/校验/克隆/几何/历史/图层管理均不得硬编码自定义字段（如 `node.children`）。
- **DOM 扩展**：`StageHost`（`toWorld`/`overlayRoot`/`getCamera`/`postCommit`/`dispatch`）与 `StageOptions.renderNode` + `nodeSpecs` 用于渲染自定义节点，清理回调在节点移除及 `destroy()` 时执行。

## 流程

- 删除文件用 `trash`；不执行 `git push` / `commit` / `jj commit`（由主会话验收提交）。
- 构建产物只写入 `dist/`；`src/` 下不得残留 `*.js` / `*.d.ts` / `*.map`。
- 命令：

```bash
bun install
bun run typecheck   # src + test, noEmit
bun run build       # src -> dist
bun run test        # bun test test
```
