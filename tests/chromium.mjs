import {accessSync, constants, statSync} from "node:fs";
import {createRequire} from "node:module";

function skip(reason) {
  console.warn(`[警告] ${reason}，跳过浏览器测试（${process.argv[1]}）`);
  process.exit(0);
}

const require = createRequire(import.meta.url);
const moduleName = process.env.PLAYWRIGHT_CORE || "playwright-core";
let modulePath;
try {
  modulePath = require.resolve(moduleName);
} catch (error) {
  if (error.code !== "MODULE_NOT_FOUND") throw error;
  skip(`找不到 Playwright Core（${moduleName}）`);
}

export const {chromium} = require(modulePath);
export const executablePath = process.env.CHROMIUM || "/usr/bin/chromium";
try {
  accessSync(executablePath, constants.X_OK);
  if (!statSync(executablePath).isFile()) skip(`Chromium 路径无效（${executablePath}）`);
} catch (error) {
  skip(`Chromium 不可执行（${executablePath}，${error.code}）`);
}
