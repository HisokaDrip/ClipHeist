// npm run build → dist/ClipHeist.exe: Node.js, the app, its page and its fonts in one file.
// Works on Windows, macOS and Linux; it fetches the Windows Node.js that matches the one running it.
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { inject } from "postject";
import { NtExecutable, NtExecutableResource } from "pe-library";
import { Data, Resource } from "resedit";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), ".."), dist = path.join(root, "dist"), tmp = path.join(dist, "tmp");
const native = process.argv.includes("--native"); // a build for this machine, to test the packaging
const { version } = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8"));
const FUSE = "NODE_SEA_FUSE_fce680ab2cc467b6e072b8b5df1996b2";
fs.rmSync(dist, { recursive: true, force: true });
fs.mkdirSync(tmp, { recursive: true });

await build({ entryPoints: [path.join(root, "server.mjs")], outfile: path.join(tmp, "app.cjs"), bundle: true, platform: "node", target: "node22", format: "cjs", define: { "import.meta.url": "__here" }, banner: { js: "const __here = require('node:url').pathToFileURL(__filename).href;" } });
const files = ["public", "fonts"].flatMap((d) => fs.readdirSync(path.join(root, d), { recursive: true, withFileTypes: true }).filter((f) => f.isFile()).map((f) => path.relative(root, path.join(f.parentPath, f.name)).split(path.sep).join("/")));
fs.writeFileSync(path.join(tmp, "files.json"), JSON.stringify(files));
fs.writeFileSync(path.join(tmp, "sea.json"), JSON.stringify({ main: path.join(tmp, "app.cjs"), output: path.join(tmp, "app.blob"), disableExperimentalSEAWarning: true, assets: Object.fromEntries([["files.json", path.join(tmp, "files.json")], ...files.map((f) => [f, path.join(root, f)])]) }));
execFileSync(process.execPath, ["--experimental-sea-config", path.join(tmp, "sea.json")], { stdio: "inherit" });

let exe;
if (native) { exe = path.join(dist, "clipheist"); fs.copyFileSync(process.execPath, exe); fs.chmodSync(exe, 0o755); }
else {
  exe = path.join(dist, "ClipHeist.exe");
  let node = process.execPath;
  if (process.platform !== "win32") {
    execFileSync("npm", ["pack", `node-win-x64@${process.versions.node}`, "--silent"], { cwd: tmp });
    execFileSync("tar", ["-xzf", fs.readdirSync(tmp).find((f) => f.endsWith(".tgz"))], { cwd: tmp });
    node = path.join(tmp, "package", "bin", "node.exe");
  }
  // name, version and icon, as Windows shows them
  const pe = NtExecutable.from(fs.readFileSync(node), { ignoreCert: true }), res = NtExecutableResource.from(pe);
  const icons = Data.IconFile.from(fs.readFileSync(path.join(root, "build", "icon.ico"))).icons.map((i) => i.data);
  const group = Resource.IconGroupEntry.fromEntries(res.entries)[0];
  Resource.IconGroupEntry.replaceIconsForResource(res.entries, group.id, group.lang, icons);
  const vi = Resource.VersionInfo.fromEntries(res.entries)[0], lang = vi.getAllLanguagesForStringValues()[0];
  vi.setFileVersion(`${version}.0`); vi.setProductVersion(`${version}.0`);
  vi.setStringValues(lang, { ProductName: "ClipHeist", FileDescription: "ClipHeist", CompanyName: "ClipHeist", LegalCopyright: "", OriginalFilename: "ClipHeist.exe", InternalName: "ClipHeist" });
  vi.outputToResourceEntries(res.entries);
  // the app itself: Node looks for a resource with this name, and for the switch that says it's there
  const blob = fs.readFileSync(path.join(tmp, "app.blob"));
  res.entries.push({ type: 10, id: "NODE_SEA_BLOB", lang: 0, codepage: 0, bin: blob.buffer.slice(blob.byteOffset, blob.byteOffset + blob.byteLength) });
  res.outputResource(pe);
  const out = Buffer.from(pe.generate()), at = out.indexOf(`${FUSE}:0`);
  if (at < 0 || out.indexOf(`${FUSE}:0`, at + 1) >= 0) throw new Error("This Node.js can't be packed.");
  out[at + FUSE.length + 1] = 0x31;
  fs.writeFileSync(exe, out);
}
if (native) await inject(exe, "NODE_SEA_BLOB", fs.readFileSync(path.join(tmp, "app.blob")), { sentinelFuse: FUSE });
fs.rmSync(tmp, { recursive: true, force: true });
console.log(`${path.relative(root, exe)}  ${(fs.statSync(exe).size / 1e6).toFixed(0)} MB`);
