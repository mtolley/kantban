/// <reference types="vite/client" />
import { describe, expect, test } from "vitest";

// Vite reads the domain's own source at test time; the test itself needs no Node APIs.
const sources = import.meta.glob<string>(["./*.ts", "!./*.test.ts", "!./testing.ts"], { query: "?raw", import: "default", eager: true });

/** Every module a source file imports, from `import … from "x"` and `export … from "x"`. */
const importsOf = (source: string) => [...source.matchAll(/(?:import|export)[^"';]*?from\s+["']([^"']+)["']/g)].map((m) => m[1]!);

describe("ADR 0004: the domain depends on nothing", () => {
  test("domain code imports only other domain modules", () => {
    const outside = Object.entries(sources).flatMap(([file, source]) =>
      importsOf(source)
        .filter((module) => !/^\.\/[a-z-]+\.ts$/.test(module))
        .map((module) => `${file} imports ${module}`),
    );
    expect(Object.keys(sources).length).toBeGreaterThan(5);
    expect(outside).toEqual([]);
  });
});
