// Bundle the same two-document fixture into a local file. No service or CDN.
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { build } from "vite";

const frontend = resolve(import.meta.dirname, "../..");
const canvas = resolve(frontend, "../canvas");
const demo = join(canvas, "artifacts/canvas-sdk.html");
const template = await readFile(
  join(import.meta.dirname, "canvas-sdk.html"),
  "utf8",
);
const entry = '<script type="module" src="./canvas-sdk.tsx"></script>';
if (!template.includes(entry)) throw new Error("Missing demo entry");
const bundle = await build({
  root: frontend,
  configFile: false,
  resolve: { dedupe: ["react", "react-dom", "yjs"] },
  define: { "process.env.NODE_ENV": '"production"' },
  build: {
    write: false,
    minify: true,
    lib: {
      entry: join(import.meta.dirname, "canvas-sdk.tsx"),
      name: "CanvasDemo",
      formats: ["iife"],
    },
    license: { fileName: "licenses.md" },
  },
});
const files = [bundle].flat().flatMap((result) => result.output);
const script = files.find((file) => file.type === "chunk");
const licenses = files.find((file) => file.fileName === "licenses.md");
if (files.length !== 2 || !script || !licenses?.source)
  throw new Error("Expected one script and license notices");
const notice = [
  licenses.source,
  await readFile(join(canvas, "canvas-sources.md"), "utf8"),
  await readFile(join(canvas, "infinite-canvas.txt"), "utf8"),
]
  .join("\n\n")
  .replaceAll("&", "&amp;")
  .replaceAll("<", "&lt;");
const javascript = script.code.replace(/<\/script/gi, "<\\/script");
const html = template.replace(
  entry,
  () =>
    '<template id="licenses">' +
    notice +
    "</template>\n<script>" +
    javascript +
    "</script>",
);
await mkdir(join(canvas, "artifacts"), { recursive: true });
await writeFile(demo, html);
console.log(demo);
