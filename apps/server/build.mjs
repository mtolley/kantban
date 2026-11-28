// Builds the distributable server: one bundled file, the built web app beside it, and the embedded database's
// own files. The container image and the zipped distributions are both made from this directory.
import { build } from "esbuild";
import { cp, mkdir, readFile, realpath, rm, writeFile, chmod } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, "../..");
const out = resolve(root, "dist/kantban");
const { version } = JSON.parse(await readFile(resolve(root, "package.json"), "utf8"));

await rm(out, { recursive: true, force: true });
await mkdir(out, { recursive: true });
await build({
  entryPoints: [resolve(here, "src/main.ts")],
  outfile: resolve(out, "server.mjs"),
  bundle: true,
  platform: "node",
  format: "esm",
  target: "node22",
  // The embedded database loads its WebAssembly from its own directory, so it is shipped whole, not bundled.
  external: ["@electric-sql/pglite", "@electric-sql/pglite/*", "pg-native"],
  // Some dependencies are CommonJS and call require() for Node's built-in modules.
  banner: { js: "import { createRequire as __createRequire } from 'node:module'; const require = __createRequire(import.meta.url);" },
  define: { "process.env.KANTBAN_VERSION": JSON.stringify(version) },
  legalComments: "none",
  logLevel: "warning",
});
const pglite = await realpath(resolve(here, "node_modules/@electric-sql/pglite"));
await cp(pglite, resolve(out, "node_modules/@electric-sql/pglite"), { recursive: true, dereference: true, filter: (path) => !path.endsWith(".map") });
await cp(resolve(root, "apps/web/dist"), resolve(out, "web"), { recursive: true });
await cp(resolve(root, "LICENSE"), resolve(out, "LICENSE"));
await writeFile(resolve(out, "package.json"), `${JSON.stringify({ name: "kantban", version, private: true, type: "module" }, null, 2)}\n`);

// Launch scripts for the zipped distribution: they use the Node runtime shipped beside them, if there is one.
await writeFile(
  resolve(out, "kantban"),
  `#!/bin/sh
# Starts kantban. With no --database-url it runs on its embedded database, for evaluation only.
DIR="$(cd "$(dirname "$0")" && pwd)"
NODE="$DIR/node/bin/node"
[ -x "$NODE" ] || NODE=node
exec "$NODE" "$DIR/server.mjs" --embedded "$@"
`,
);
await chmod(resolve(out, "kantban"), 0o755);
await writeFile(
  resolve(out, "kantban.cmd"),
  `@echo off\r
rem Starts kantban. With no --database-url it runs on its embedded database, for evaluation only.\r
set "DIR=%~dp0"\r
set "NODE=%DIR%node\\node.exe"\r
if not exist "%NODE%" set "NODE=node"\r
"%NODE%" "%DIR%server.mjs" --embedded %*\r
`,
);
console.log(`Built kantban ${version} in ${out}`);
