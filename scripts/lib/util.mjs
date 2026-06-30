// Shared helpers. Zero npm dependencies: Node 20+ has global fetch, fs/promises, etc.
import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const ROOT = path.resolve(fileURLToPath(import.meta.url), "..", "..", "..");

// ---- logging ----
const c = {
  dim: (s) => `\x1b[2m${s}\x1b[0m`,
  green: (s) => `\x1b[32m${s}\x1b[0m`,
  red: (s) => `\x1b[31m${s}\x1b[0m`,
  yellow: (s) => `\x1b[33m${s}\x1b[0m`,
  cyan: (s) => `\x1b[36m${s}\x1b[0m`,
};
export const log = {
  step: (s) => console.log(c.cyan("▸ " + s)),
  ok: (s) => console.log(c.green("✓ " + s)),
  warn: (s) => console.log(c.yellow("! " + s)),
  err: (s) => console.error(c.red("✗ " + s)),
  info: (s) => console.log(c.dim("  " + s)),
};

// ---- .env loader (no dependency) ----
let envLoaded = false;
export function loadEnv() {
  if (envLoaded) return process.env;
  const p = path.join(ROOT, ".env");
  if (fs.existsSync(p)) {
    for (const line of fs.readFileSync(p, "utf8").split(/\r?\n/)) {
      const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
      if (!m) continue;
      let v = m[2].trim();
      if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) {
        v = v.slice(1, -1);
      }
      if (!process.env[m[1]]) process.env[m[1]] = v;
    }
  }
  envLoaded = true;
  return process.env;
}

export function requireEnv(name) {
  loadEnv();
  const v = process.env[name];
  if (!v) throw new Error(`Missing ${name}. Add it to ad-animator/.env (copy from .env.example).`);
  return v;
}

// ---- config ----
export function loadProviders() {
  return JSON.parse(fs.readFileSync(path.join(ROOT, "config", "providers.json"), "utf8"));
}

// ---- fs ----
export async function ensureDir(d) {
  await fsp.mkdir(d, { recursive: true });
  return d;
}
export function exists(p) {
  return fs.existsSync(p);
}
export async function readJSON(p) {
  return JSON.parse(await fsp.readFile(p, "utf8"));
}
export async function writeJSON(p, obj) {
  await ensureDir(path.dirname(p));
  await fsp.writeFile(p, JSON.stringify(obj, null, 2));
}

// Convert a local image file to a data URI (fal accepts these as image_url / image_urls).
export function fileToDataUri(filePath) {
  const ext = path.extname(filePath).toLowerCase().replace(".", "");
  const mime = ext === "jpg" ? "jpeg" : ext === "svg" ? "svg+xml" : ext;
  const b64 = fs.readFileSync(filePath).toString("base64");
  return `data:image/${mime};base64,${b64}`;
}

// Download a remote url to a local path.
export async function download(url, outPath) {
  await ensureDir(path.dirname(outPath));
  const res = await fetch(url);
  if (!res.ok) throw new Error(`download failed ${res.status} for ${url}`);
  const buf = Buffer.from(await res.arrayBuffer());
  await fsp.writeFile(outPath, buf);
  return outPath;
}

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
