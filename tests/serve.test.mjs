import assert from "node:assert/strict";
import {mkdirSync, mkdtempSync, rmSync, writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {Writable} from "node:stream";
import {finished} from "node:stream/promises";
import test from "node:test";
import {brotliCompressSync, brotliDecompressSync, gunzipSync, gzipSync} from "node:zlib";

import {byteRange, createServe, formatListenLog, lanAddresses, missingAssetNotice, REQUIRED_ASSETS_SCHEMA, serve} from "../server.mjs";

async function request(url, method, range, headers = {}, handler = serve) {
  const chunks = [];
  const response = new Writable({
    write(chunk, encoding, done) {
      chunks.push(chunk);
      done();
    }
  });
  response.writeHead = (status, headers = {}) => {
    response.status = status;
    response.headers = headers;
    return response;
  };
  const done = finished(response);
  await handler({url, method, headers: {range, ...headers}}, response);
  await done;
  return {body: Buffer.concat(chunks), status: response.status, headers: response.headers};
}
test("手机媒体请求支持起始、结尾及越界范围", async () => {
  assert.deepEqual(byteRange("bytes=-5", 20), {start: 15, end: 19});
  assert.equal(byteRange("bytes=20-", 20), false);
  const result = await request("/assets/media/Gacha_001.mp4", "GET", "bytes=0-31");
  assert.equal(result.status, 206);
  assert.equal(result.body.length, 32);
  assert.equal(result.body.toString("ascii", 4, 8), "ftyp");
  assert.match(result.headers["Content-Range"], /^bytes 0-31\//);
  assert.equal((await request("/assets/media/Gacha_001.mp4", "GET", "bytes=999999999-")).status, 416);
});
test("默认入口、HEAD 及缺失资源", async () => {
  const page = await request("/", "GET");
  assert.equal(page.status, 200);
  const html = page.body.toString();
  assert.match(html, /招募主页/);
  assert.match(html, /<title>星塔旅人招募模拟器<\/title>/);
  assert.match(html, /https:\/\/space\.bilibili\.com\/97214684/);
  assert.match(html, /https:\/\/github\.com\/Procyon-3\/StellaSora-Recruit/);
  assert.match(html, /id="changelogSwitch"/);
  assert.equal((await request("/changenote.js", "GET")).status, 200);
  assert.equal((await request("/style.css", "HEAD")).body.length, 0);
  assert.equal((await request("/missing.mp4", "GET")).status, 404);
  assert.equal((await request("/assets/data/catalog.js", "GET")).status, 404);
  assert.equal((await request("/assets/data", "GET")).status, 404);
  assert.equal((await request("/assets/manifest.json", "GET")).status, 404);
  assert.equal((await request("/assets/ui/../data/catalog.js", "GET")).status, 404);
  assert.equal((await request("/assets/../package.json", "GET")).status, 404);
});
test("文本可协商 Brotli 并重新验证缓存，范围请求仍使用原始字节", async () => {
  const url = "/catalog.js", br = {"accept-encoding": "gzip, br"};
  const raw = await request(url, "GET", undefined, {"accept-encoding":"br;q=0"});
  const encoded = await request(url, "GET", undefined, br);
  assert.deepEqual(brotliDecompressSync(encoded.body), raw.body);
  const gzip = await request(url, "GET", undefined, {"accept-encoding":"br;q=0.2, gzip"});
  assert.equal(gzip.headers["Content-Encoding"], "gzip");
  assert.deepEqual(gunzipSync(gzip.body), raw.body);
  assert.equal(encoded.headers.Vary, "Accept-Encoding");
  assert.equal(encoded.headers["Content-Encoding"], "br");
  assert.notEqual(encoded.headers.ETag, raw.headers.ETag);
  const cached = await request(url, "GET", undefined, {...br, "if-none-match":encoded.headers.ETag});
  assert.equal(cached.status, 304);
  assert.equal(cached.body.length, 0);
  const partial = await request(url, "GET", "bytes=10-20", br);
  assert.equal(partial.headers["Content-Encoding"], undefined);
  assert.deepEqual(partial.body, raw.body.subarray(10,21));
  const reloaded = await request(url, "GET", "bytes=10-20", {"if-range":raw.headers.ETag});
  assert.equal(reloaded.status, 200);
  assert.deepEqual(reloaded.body, raw.body);
  const head = await request(url, "HEAD", undefined, br);
  assert.equal(head.headers.ETag, encoded.headers.ETag);
  assert.equal(head.body.length, 0);
});
test("发布目录直出预压缩 Brotli/Gzip 并按分级策略下发缓存头，本地开发保持 no-cache", async () => {
  const dir = mkdtempSync(join(tmpdir(), "stella-serve-"));
  try {
    mkdirSync(join(dir, "assets/travelers/121"), {recursive: true});
    mkdirSync(join(dir, "assets/motion/10121"), {recursive: true});
    mkdirSync(join(dir, "assets/media"), {recursive: true});
    const payload = Buffer.from("console.log('ok');\n".repeat(120));
    const brPayload = brotliCompressSync(payload);
    const gzPayload = gzipSync(payload);
    writeFileSync(join(dir, "core.0123456789.js"), payload);
    writeFileSync(join(dir, "core.0123456789.js.br"), brPayload);
    writeFileSync(join(dir, "core.0123456789.js.gz"), gzPayload);
    writeFileSync(join(dir, "assets/travelers/121/idle.abcdef0123.bin"), payload);
    writeFileSync(join(dir, "assets/travelers/121/idle.abcdef0123.bin.br"), brPayload);
    writeFileSync(join(dir, "assets/travelers/121/atlas-0.abcdef0123.webp"), Buffer.from("RIFFxxxxWEBP"));
    writeFileSync(join(dir, "assets/travelers/121/scene.json"), Buffer.from("{}"));
    writeFileSync(join(dir, "assets/motion/10121/scene.js"), Buffer.from("CoverMotion.register(10121,[]);"));
    writeFileSync(join(dir, "assets/motion/10121/bg.webp"), Buffer.from("RIFFxxxxWEBP"));
    writeFileSync(join(dir, "assets/media/music0.m4a"), Buffer.from("ftypM4A "));
    writeFileSync(join(dir, "d_0123456789ab.webp"), Buffer.from("RIFFxxxxWEBP"));
    writeFileSync(join(dir, "index.html"), Buffer.from("<!doctype html>"));
    const handler = createServe(dir);

    const js = await request("/core.0123456789.js", "GET", undefined, {"accept-encoding": "br"}, handler);
    assert.equal(js.status, 200);
    assert.equal(js.headers["Content-Encoding"], "br");
    assert.equal(js.headers["Content-Length"], brPayload.length);
    assert.equal(js.headers["Cache-Control"], "public, max-age=31536000, immutable");
    assert.deepEqual(js.body, brPayload);

    const gz = await request("/core.0123456789.js", "GET", undefined, {"accept-encoding": "gzip"}, handler);
    assert.equal(gz.status, 200);
    assert.equal(gz.headers["Content-Encoding"], "gzip");
    assert.equal(gz.headers["Content-Length"], gzPayload.length);
    assert.deepEqual(gz.body, gzPayload);

    const bin = await request("/assets/travelers/121/idle.abcdef0123.bin", "GET", undefined, {"accept-encoding": "br"}, handler);
    assert.equal(bin.status, 200);
    assert.equal(bin.headers["Content-Encoding"], "br");
    assert.equal(bin.headers["Content-Length"], brPayload.length);
    assert.equal(bin.headers["Cache-Control"], "public, max-age=31536000, immutable");
    assert.deepEqual(bin.body, brPayload);

    const atlas = await request("/assets/travelers/121/atlas-0.abcdef0123.webp", "GET", undefined, {}, handler);
    assert.equal(atlas.headers["Cache-Control"], "public, max-age=31536000, immutable");

    const img = await request("/d_0123456789ab.webp", "GET", undefined, {}, handler);
    assert.equal(img.headers["Cache-Control"], "public, max-age=31536000, immutable");

    const mediaImg = await request("/assets/motion/10121/bg.webp", "GET", undefined, {}, handler);
    assert.equal(mediaImg.headers["Cache-Control"], "public, max-age=604800, stale-while-revalidate=86400");
    const mediaAud = await request("/assets/media/music0.m4a", "GET", undefined, {}, handler);
    assert.equal(mediaAud.headers["Cache-Control"], "public, max-age=604800, stale-while-revalidate=86400");

    const sceneJson = await request("/assets/travelers/121/scene.json", "GET", undefined, {}, handler);
    assert.equal(sceneJson.headers["Cache-Control"], "no-cache");
    const sceneJs = await request("/assets/motion/10121/scene.js", "GET", undefined, {}, handler);
    assert.equal(sceneJs.headers["Cache-Control"], "no-cache");
    const html = await request("/", "GET", undefined, {}, handler);
    assert.equal(html.headers["Cache-Control"], "no-cache");
    assert.equal((await request("/catalog.js", "GET", undefined, {}, handler)).status, 404);
    assert.equal((await request("/assets/data/catalog.js", "GET", undefined, {}, handler)).status, 404);

    // Local public/ dev server must remain no-cache for /assets/ media
    const localMedia = await request("/assets/media/music0.m4a", "HEAD");
    assert.equal(localMedia.headers["Cache-Control"], "no-cache");

    // Asset pack presence & manifest schema checks for dev startup warning
    assert.equal(missingAssetNotice(), null);
    assert.equal(missingAssetNotice(dir, join(dir, "missing-assets")), null);
    const notice = missingAssetNotice(undefined, join(dir, "missing-assets"));
    assert.match(notice, /未检测到资产包/);
    assert.match(notice, /data[\\/]catalog\.js/);

    const mockAssets = join(dir, "mock-assets");
    mkdirSync(join(mockAssets, "data"), {recursive: true});
    writeFileSync(join(mockAssets, "data", "catalog.js"), "globalThis.RECRUIT_CATALOG={};\n");
    assert.equal(missingAssetNotice(undefined, mockAssets), null);

    writeFileSync(join(mockAssets, "manifest.json"), JSON.stringify({schemaVersion: REQUIRED_ASSETS_SCHEMA, assetsVersion: "1.0.0"}));
    assert.equal(missingAssetNotice(undefined, mockAssets), null);

    writeFileSync(join(mockAssets, "manifest.json"), JSON.stringify({schemaVersion: REQUIRED_ASSETS_SCHEMA + 1, assetsVersion: "2.0.0"}));
    assert.match(missingAssetNotice(undefined, mockAssets), /结构版本不匹配/);

    writeFileSync(join(mockAssets, "manifest.json"), "{invalid json");
    assert.match(missingAssetNotice(undefined, mockAssets), /资产包清单损坏/);
  } finally {
    rmSync(dir, {recursive: true, force: true});
  }
});
test("WebP 请求支持 .webp.avif sidecar 透明内容协商与回退", async () => {
  const dir = mkdtempSync(join(tmpdir(), "stella-avif-"));
  try {
    mkdirSync(join(dir, "assets/travelers/121"), {recursive: true});
    mkdirSync(join(dir, "assets/backdrops"), {recursive: true});
    const webpBytes = Buffer.from("RIFF0000WEBPdata");
    const avifBytes = Buffer.from("\x00\x00\x00\x1cftypavif");
    writeFileSync(join(dir, "assets/travelers/121/atlas-0.abcdef0123.webp"), webpBytes);
    writeFileSync(join(dir, "assets/travelers/121/atlas-0.abcdef0123.webp.avif"), avifBytes);
    writeFileSync(join(dir, "assets/backdrops/bg.webp"), webpBytes);
    const handler = createServe(dir);

    const avif = await request("/assets/travelers/121/atlas-0.abcdef0123.webp", "GET", undefined,
                               {accept: "image/avif,image/webp,image/apng,*/*;q=0.8"}, handler);
    assert.equal(avif.status, 200);
    assert.equal(avif.headers["Content-Type"], "image/avif");
    assert.equal(avif.headers.Vary, "Accept");
    assert.equal(avif.headers["Cache-Control"], "public, max-age=31536000, immutable");
    assert.equal(avif.headers["Content-Length"], avifBytes.length);
    assert.deepEqual(avif.body, avifBytes);

    const fallback = await request("/assets/travelers/121/atlas-0.abcdef0123.webp", "GET", undefined,
                                   {accept: "image/webp,*/*;q=0.8"}, handler);
    assert.equal(fallback.status, 200);
    assert.equal(fallback.headers["Content-Type"], "image/webp");
    assert.equal(fallback.headers.Vary, "Accept");
    assert.notEqual(fallback.headers.ETag, avif.headers.ETag);
    assert.deepEqual(fallback.body, webpBytes);

    const qZero = await request("/assets/travelers/121/atlas-0.abcdef0123.webp", "GET", undefined,
                                {accept: "image/avif;q=0, image/webp"}, handler);
    assert.equal(qZero.headers["Content-Type"], "image/webp");
    assert.deepEqual(qZero.body, webpBytes);

    const notModified = await request("/assets/travelers/121/atlas-0.abcdef0123.webp", "GET", undefined,
                                      {accept: "image/avif,*/*", "if-none-match": avif.headers.ETag}, handler);
    assert.equal(notModified.status, 304);
    assert.equal(notModified.headers["Content-Type"], "image/avif");
    assert.equal(notModified.body.length, 0);

    const noSidecar = await request("/assets/backdrops/bg.webp", "GET", undefined,
                                    {accept: "image/avif,image/webp,*/*"}, handler);
    assert.equal(noSidecar.headers["Content-Type"], "image/webp");
    assert.equal(noSidecar.headers.Vary, undefined);
    assert.deepEqual(noSidecar.body, webpBytes);
  } finally {
    rmSync(dir, {recursive: true, force: true});
  }
});
test("局域网地址收集与启动日志输出", () => {
  const ips = lanAddresses({
    lo: [{address: "127.0.0.1", family: "IPv4", internal: true}],
    wlan0: [
      {address: "192.168.1.20", family: "IPv4", internal: false},
      {address: "fe80::1", family: "IPv6", internal: false}
    ],
    eth0: [
      {address: "169.254.1.2", family: "IPv4", internal: false},
      {address: "10.0.0.8", family: 4, internal: false},
      {address: "192.168.1.20", family: "IPv4", internal: false}
    ]
  });
  assert.deepEqual(ips, ["192.168.1.20", "10.0.0.8"]);
  assert.equal(
    formatListenLog("0.0.0.0", 4173, "/srv/public", ips),
    "招募预览 (/srv/public)\n  本机:   http://127.0.0.1:4173\n  局域网: http://192.168.1.20:4173\n  局域网: http://10.0.0.8:4173"
  );
  assert.equal(
    formatListenLog("127.0.0.1", 4173, "/srv/public", ips),
    "招募预览 http://127.0.0.1:4173 (/srv/public)"
  );
});
