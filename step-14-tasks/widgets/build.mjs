import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { build } from "vite";
import { viteSingleFile } from "vite-plugin-singlefile";

const here = import.meta.dirname;
const out = join(here, "dist");
const names = readdirSync(here, { withFileTypes: true })
  .filter((entry) => entry.isDirectory() && existsSync(join(here, entry.name, "index.html")))
  .map((entry) => entry.name)
  .sort();

rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });
const manifest = {};

for (const name of names) {
  const temp = join(out, ".tmp-" + name);
  await build({
    configFile: false,
    root: join(here, name),
    logLevel: "warn",
    plugins: [viteSingleFile()],
    esbuild: { jsx: "automatic" },
    build: { outDir: temp, emptyOutDir: true, cssCodeSplit: false, assetsInlineLimit: 1000000 },
  });
  const html = readFileSync(join(temp, "index.html"), "utf8");
  if (/<script[^>]+src=|<link[^>]+rel="stylesheet"/i.test(html)) {
    throw new Error(name + " still loads a file from outside its HTML page.");
  }
  const bytes = Buffer.byteLength(html);
  if (bytes > 600000) throw new Error(name + " is " + bytes + " bytes; maximum is 600000.");
  renameSync(join(temp, "index.html"), join(out, name + ".html"));
  rmSync(temp, { recursive: true, force: true });
  manifest[name] = { version: createHash("sha256").update(html).digest("hex").slice(0, 8), bytes };
  console.log("widget " + name + ": " + Math.round(bytes / 1024) + " KB");
}

writeFileSync(join(out, "manifest.json"), JSON.stringify(manifest, null, 2) + "\n");
