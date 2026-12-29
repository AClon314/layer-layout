import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const packageRoot = fileURLToPath(new URL("..", import.meta.url));

function coreSourceFiles(): string[] {
  return readdirSync(join(packageRoot, "src"))
    .filter((name) => name.endsWith(".ts") && !name.endsWith(".d.ts"))
    .map((name) => `src/${name}`)
    .sort();
}

describe("QuickJS / zero-host-global source boundary", () => {
  test("core src/*.ts (excluding src/dom/) avoids all host globals and foreign imports", () => {
    const forbidden: Array<[string, RegExp]> = [
      ["node: specifier", /node:/],
      ["process global", /\bprocess\b/],
      ["Buffer global", /\bBuffer\b/],
      ["window global", /\bwindow\b/],
      ["document global", /\bdocument\b/],
      ["setTimeout global", /\bsetTimeout\b/],
      ["setInterval global", /\bsetInterval\b/],
      ["AbortController global", /\bAbortController\b/],
      ["AbortSignal global", /\bAbortSignal\b/],
      ["structuredClone global", /\bstructuredClone\b/],
      ["EventTarget global", /\bEventTarget\b/],
      ["CustomEvent global", /\bCustomEvent\b/],
      ["queueMicrotask global", /\bqueueMicrotask\b/],
      ["console global", /\bconsole\b/],
      ["flow-engine reference", /pipe/i],
    ];
    const files = coreSourceFiles();
    expect(files.length).toBeGreaterThanOrEqual(8);
    for (const relative of files) {
      const text = readFileSync(join(packageRoot, relative), "utf8");
      for (const [label, pattern] of forbidden) {
        expect(pattern.test(text), `${relative}: forbidden ${label}`).toBe(false);
      }
      const imports = [...text.matchAll(/(?:from|import)\s*\(?\s*["']([^"']+)["']/g)].map(
        (match) => match[1] ?? "",
      );
      for (const source of imports) {
        expect(
          source.startsWith("."),
          `${relative}: unexpected non-relative import ${source}`,
        ).toBe(true);
        expect(
          !source.includes("niri-layout"),
          `${relative}: must not import niri-layout-js (${source})`,
        ).toBe(true);
      }
    }
  });

  test("core and DOM sources contain no flow-engine identifiers", () => {
    const allSources: string[] = [...coreSourceFiles()];
    const domDir = join(packageRoot, "src/dom");
    for (const name of readdirSync(domDir)) {
      if (name.endsWith(".ts") && !name.endsWith(".d.ts")) {
        allSources.push(`src/dom/${name}`);
      }
    }
    for (const relative of allSources) {
      const text = readFileSync(join(packageRoot, relative), "utf8");
      expect(/pipe/i.test(text), `${relative}: unexpected flow-engine identifier`).toBe(false);
      expect(text.includes("niri-layout-js"), `${relative}: must not reference niri-layout-js`).toBe(
        false,
      );
    }
  });
});

async function bundle(relative: string, format: "esm" | "cjs"): Promise<string> {
  const result = await Bun.build({
    entrypoints: [join(packageRoot, relative)],
    format,
    target: "browser",
    minify: true,
    write: false,
  } as Parameters<typeof Bun.build>[0]);
  expect(result.success, `build failed for ${relative}`).toBe(true);
  const output = result.outputs[0];
  if (!output) throw new Error(`missing bundle output for ${relative}`);
  return await output.text();
}

describe("bundle purity", () => {
  test("Bun.build output for core and DOM entries has zero flow-engine symbols", async () => {
    const keywords = [
      "nl-pipe-strip",
      "nl-pipe-settings",
      "resolvePipeTraits",
      "fillMinLength",
      "equalizePipe",
      "createPipe",
      "mountLayout",
    ];
    for (const entry of ["src/index.ts", "src/dom/index.ts"]) {
      const text = await bundle(entry, "esm");
      for (const keyword of keywords) {
        expect(text.includes(keyword), `${entry}: unexpected ${keyword}`).toBe(false);
      }
      expect(/pipe/i.test(text), `${entry}: unexpected flow-engine symbol`).toBe(false);
      expect(text.length).toBeGreaterThan(0);
    }
  });

  test("bundled core executes with shadowed host globals (QuickJS-style sandbox)", async () => {
    const code = await bundle("src/index.ts", "cjs");
    const module = { exports: {} as Record<string, unknown> };
    const factory = new Function(
      "exports",
      "module",
      "require",
      "window",
      "document",
      "process",
      "Buffer",
      "setTimeout",
      "setInterval",
      "AbortController",
      "AbortSignal",
      "structuredClone",
      "EventTarget",
      "CustomEvent",
      "queueMicrotask",
      "console",
      `"use strict";\n${code}`,
    );
    factory(
      module.exports,
      module,
      () => {
        throw new Error("require is unavailable in sandbox");
      },
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
    );
    const core = module.exports;
    expect(typeof core.createStackLayout).toBe("function");
    const doc = (core.createStackLayout as (input?: unknown) => { version: string; layers: unknown[] })(
      {
        layers: [
          {
            id: "L1",
            root: { kind: "stack", id: "s1", items: [{ id: "i1", node: { kind: "pane", id: "p1" } }] },
          },
        ],
      },
    );
    expect(doc.version).toBe("0.1.0");
    expect(doc.layers).toHaveLength(1);
  });
});
