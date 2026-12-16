import { readFile, writeFile, mkdir } from "node:fs/promises";
import { dirname, resolve } from "node:path";

const root = process.cwd();
const packageJson = JSON.parse(await readFile(resolve(root, "package.json"), "utf8"));
const sourcePath = resolve(root, "index.html");
const outputPath = resolve(root, "www/index.html");

const buildId = process.env.GITHUB_SHA
  ? process.env.GITHUB_SHA.slice(0, 12)
  : `v${packageJson.version || "dev"}`;
const nativeCompatibility = String(Number(packageJson.nativeCompatibility) || 0);

let html = await readFile(sourcePath, "utf8");
html = html.replaceAll("__JIO_PLAY_BUILD_ID__", buildId);
html = html.replaceAll("__JIO_PLAY_NATIVE_COMPATIBILITY__", nativeCompatibility);

if (html.includes("__JIO_PLAY_BUILD_ID__") || html.includes("__JIO_PLAY_NATIVE_COMPATIBILITY__")) {
  throw new Error("JIO PLAY build placeholders were not replaced.");
}

await mkdir(dirname(outputPath), { recursive: true });
await writeFile(outputPath, html, "utf8");
console.log(`Prepared JIO PLAY web assets: ${buildId} (native compatibility ${nativeCompatibility})`);
