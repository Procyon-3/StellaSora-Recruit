// Static preview with byte ranges for mobile Safari's media player.
import {createReadStream, existsSync, readFileSync} from "node:fs";
import {stat} from "node:fs/promises";
import http from "node:http";
import {networkInterfaces} from "node:os";
import {basename, extname, resolve, sep} from "node:path";
import {pipeline} from "node:stream/promises";
import {fileURLToPath, pathToFileURL} from "node:url";
import {constants, createBrotliCompress, createGzip} from "node:zlib";

const projectRoot = fileURLToPath(new URL("./", import.meta.url));
const publicRoot = resolve(projectRoot, "public");
const defaultAssetsRoot = resolve(projectRoot, "assets");
const defaultRoot = resolve(projectRoot, process.env.PUBLIC_DIR || "public");
const packageMeta = JSON.parse(readFileSync(resolve(projectRoot, "package.json"), "utf8"));
export const REQUIRED_ASSETS_SCHEMA = Number(packageMeta.assetsSchemaVersion ?? 1);
const mime = {
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".woff2": "font/woff2",
  ".webp": "image/webp",
  ".avif": "image/avif",
  ".png": "image/png",
  ".mp4": "video/mp4",
  ".m4a": "audio/mp4"
};
const immutablePattern = /(?:^d_[0-9a-f]{12}\.webp$|\.[0-9a-f]{8,16}\.(?:js|css|bin|gz|webp|avif)$)/;
const mediaAssetExts = new Set([".webp", ".avif", ".png", ".m4a", ".mp4", ".woff2"]);

function cacheHeader(file, root, ext, cacheAssets, assetsRoot) {
  if (immutablePattern.test(basename(file))) return "public, max-age=31536000, immutable";
  if (cacheAssets && mediaAssetExts.has(ext) &&
      (file.startsWith(root + sep + "assets" + sep) || (assetsRoot && file.startsWith(assetsRoot + sep))))
    return "public, max-age=604800, stale-while-revalidate=86400";
  return "no-cache";
}

export function byteRange(header, size) {
  if (!header) return null;
  const match = /^bytes=(\d*)-(\d*)$/.exec(header);
  if (!match || !match[1] && !match[2] || !size) return false;
  const start = match[1] ? Number(match[1]) : Math.max(0, size - Number(match[2]));
  const end = match[1] && match[2] ? Math.min(Number(match[2]), size - 1) : size - 1;
  return Number.isSafeInteger(start) && start <= end ? {start, end} : false;
}
function textEncoding(header = "") {
  const weights = new Map(header.toLowerCase().split(",").map(entry => {
    const [coding, q] = entry.trim().split(/\s*;\s*q\s*=\s*/);
    return [coding, q === undefined ? 1 : Number(q)];
  }));
  const weight = coding => weights.get(coding) ?? weights.get("*") ?? 0;
  const coding = weight("br") >= weight("gzip") ? "br" : "gzip";
  return weight(coding) > 0 ? coding : null;
}

function acceptsAvif(header = "") {
  for (const entry of header.toLowerCase().split(",")) {
    const [type, ...params] = entry.trim().split(/\s*;\s*/);
    if (type !== "image/avif") continue;
    const qParam = params.find(p => p.startsWith("q="));
    const q = qParam ? Number(qParam.slice(2)) : 1;
    return q > 0;
  }
  return false;
}

async function precompressed(file, encoding) {
  if (!encoding) return null;
  const sidecar = file + "." + (encoding === "gzip" ? "gz" : encoding);
  try {
    const info = await stat(sidecar);
    if (info.isFile()) return {file: sidecar, info};
  } catch {}
  return null;
}

async function avifSidecar(file) {
  const sidecar = file + ".avif";
  try {
    const info = await stat(sidecar);
    if (info.isFile()) return {file: sidecar, info};
  } catch {}
  return null;
}

async function statFile(file) {
  try {
    const info = await stat(file);
    if (info.isFile()) return info;
  } catch {}
  return null;
}

export function createServe(rootDir = defaultRoot, options = {}) {
  const root = resolve(rootDir);
  const assetsRoot = options.assetsDir
    ? resolve(options.assetsDir)
    : (root === publicRoot ? defaultAssetsRoot : null);
  const dataRoot = assetsRoot ? resolve(assetsRoot, "data") : null;
  const manifestPath = assetsRoot ? resolve(assetsRoot, "manifest.json") : null;
  const envCache = process.env.CACHE_ASSETS;
  const cacheAssets = options.cacheAssets ??
      (envCache !== undefined ? envCache === "1" || envCache === "true" : root !== publicRoot);

  async function resolveAsset(pathname) {
    const primary = resolve(root, "." + (pathname === "/" ? "/index.html" : pathname));
    if (!primary.startsWith(root + sep)) return null;
    const primaryInfo = await statFile(primary);
    if (primaryInfo) return {file: primary, info: primaryInfo};
    if (!assetsRoot) return null;
    if (pathname.startsWith("/assets/")) {
      const candidate = resolve(assetsRoot, pathname.slice("/assets/".length));
      if (!candidate.startsWith(assetsRoot + sep)) return null;
      if (dataRoot && (candidate === dataRoot || candidate.startsWith(dataRoot + sep))) return null;
      if (manifestPath && candidate === manifestPath) return null;
      const info = await statFile(candidate);
      if (info) return {file: candidate, info};
      return null;
    }
    if (dataRoot && pathname.endsWith(".js") && !/[\\/]/.test(pathname.slice(1))) {
      const candidate = resolve(dataRoot, pathname.slice(1));
      if (!candidate.startsWith(dataRoot + sep)) return null;
      const info = await statFile(candidate);
      if (info) return {file: candidate, info};
    }
    return null;
  }

  return async function serve(req, res) {
    if (!["GET", "HEAD"].includes(req.method)) {
      res.writeHead(405, {Allow: "GET, HEAD"}).end();
      return;
    }
    try {
      const pathname = decodeURIComponent(new URL(req.url, "http://localhost").pathname);
      const resolved = await resolveAsset(pathname);
      if (!resolved) {
        res.writeHead(404).end();
        return;
      }
      const {file, info} = resolved;
      const ext = extname(file);
      const avif = ext === ".webp" ? await avifSidecar(file) : null;
      const useAvif = Boolean(avif && acceptsAvif(req.headers.accept));
      const targetFile = useAvif ? avif.file : file;
      const targetInfo = useAvif ? avif.info : info;
      // Our stat-based validators are weak. If-Range requires a strong validator to splice bytes.
      const range = req.headers["if-range"] ? null : byteRange(req.headers.range, targetInfo.size);
      const compressible = targetInfo.size >= 1024 && [".html", ".js", ".css", ".json", ".bin"].includes(ext);
      const encoding = compressible && !range && textEncoding(req.headers["accept-encoding"]);
      const sidecar = await precompressed(targetFile, encoding);
      const variant = useAvif ? "avif" : (encoding || "identity");
      const tag = `W/"${targetInfo.size}-${targetInfo.mtimeMs}-${variant}"`;
      const cacheControl = cacheHeader(file, root, ext, cacheAssets, assetsRoot);
      const headers = {"Content-Type": useAvif ? mime[".avif"] : (mime[ext] || "application/octet-stream"),
                       "Accept-Ranges": "bytes", "Cache-Control": cacheControl, ETag: tag};
      if (compressible) headers.Vary = "Accept-Encoding";
      else if (avif) headers.Vary = "Accept";
      const validators = (req.headers["if-none-match"] || "").split(",").map(t => t.trim().replace(/^W\//, ""));
      if (validators.includes("*") || validators.includes(tag.slice(2))) {
        res.writeHead(304, headers).end();
        return;
      }
      if (range === false) {
        res.writeHead(416, {"Content-Range": "bytes */" + targetInfo.size}).end();
        return;
      }
      if (encoding) {
        headers["Content-Encoding"] = encoding;
        if (sidecar) headers["Content-Length"] = sidecar.info.size;
      } else {
        headers["Content-Length"] = range ? range.end - range.start + 1 : targetInfo.size;
      }
      if (range) headers["Content-Range"] = "bytes " + range.start + "-" + range.end + "/" + targetInfo.size;
      res.writeHead(range ? 206 : 200, headers);
      if (req.method === "HEAD") {
        res.end();
        return;
      }
      if (sidecar) {
        await pipeline(createReadStream(sidecar.file), res).catch(error => res.destroy(error));
        return;
      }
      const stream = createReadStream(targetFile, range || {});
      const streams = [stream];
      if (encoding === "br") streams.push(createBrotliCompress({params: {[constants.BROTLI_PARAM_QUALITY]: 5}}));
      if (encoding === "gzip") streams.push(createGzip());
      await pipeline(...streams, res).catch(error => res.destroy(error));
    } catch (error) {
      res.writeHead(error instanceof URIError ? 400 : 404).end();
    }
  };
}

export const serve = createServe(defaultRoot);

export function lanAddresses(interfaces = networkInterfaces()) {
  const result = [];
  for (const entries of Object.values(interfaces)) {
    for (const info of entries || []) {
      if ((info.family === "IPv4" || info.family === 4) && !info.internal && !info.address.startsWith("169.254."))
        result.push(info.address);
    }
  }
  return [...new Set(result)];
}

export function formatListenLog(host, port, rootDir, addresses = lanAddresses()) {
  if (host === "0.0.0.0" || host === "::") {
    const lines = [
      `招募预览 (${rootDir})`,
      `  本机:   http://127.0.0.1:${port}`,
      ...addresses.map(ip => `  局域网: http://${ip}:${port}`)
    ];
    return lines.join("\n");
  }
  const displayHost = host.includes(":") ? `[${host}]` : host;
  return `招募预览 http://${displayHost}:${port} (${rootDir})`;
}

export function missingAssetNotice(rootDir = defaultRoot, assetsDir = defaultAssetsRoot) {
  if (resolve(rootDir) !== publicRoot) return null;
  const catalogFile = resolve(assetsDir, "data", "catalog.js");
  if (!existsSync(catalogFile)) {
    return `[提示] 未检测到资产包（缺少 ${catalogFile}）。请从 Releases 下载资产包并解压到 assets/ 目录后再访问。`;
  }
  const manifestFile = resolve(assetsDir, "manifest.json");
  if (existsSync(manifestFile)) {
    let manifest;
    try {
      manifest = JSON.parse(readFileSync(manifestFile, "utf8"));
    } catch {
      return `[提示] 资产包清单损坏（${manifestFile} 无法解析为 JSON）。请重新解压或从 Releases 更新资产包。`;
    }
    if (manifest?.schemaVersion !== REQUIRED_ASSETS_SCHEMA) {
      return `[提示] 资产包结构版本不匹配（当前 schemaVersion=${manifest?.schemaVersion ?? "未知"}，当前代码需要 ${REQUIRED_ASSETS_SCHEMA}）。请从 Releases 更新对应版本的资产包。`;
    }
  }
  return null;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const args = process.argv.slice(2);
  let rootDir = defaultRoot, port = 4173, host = "0.0.0.0", cacheAssets;
  const positional = [];
  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--root" && args[i + 1]) rootDir = resolve(projectRoot, args[++i]);
    else if (args[i] === "--cache") cacheAssets = true;
    else if (args[i] === "--no-cache") cacheAssets = false;
    else positional.push(args[i]);
  }
  if (positional[0]) port = Number(positional[0]);
  if (positional[1]) host = positional[1];
  const handler = createServe(rootDir, {cacheAssets});
  const server = http.createServer(handler);
  server.listen(port, host, () => {
    const boundPort = server.address()?.port ?? port;
    console.log(formatListenLog(host, boundPort, rootDir));
    const notice = missingAssetNotice(rootDir);
    if (notice) console.warn(notice);
  });
}
