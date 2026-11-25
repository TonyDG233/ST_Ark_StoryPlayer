#!/usr/bin/env node

/**
 * esbuild 双产物构建脚本（不使用 webpack / vite）。
 * 1) dist/index.js            —— IIFE，供 SillyTavern 扩展 <script> 直接加载
 * 2) dist/tavernhelper/index.js —— ESM，供酒馆助手脚本环境加载
 * 另外复制 style.css / manifest.json（manifest 的 version 取自 package.json）。
 */

import assert from 'node:assert/strict';
import { watch } from 'node:fs';
import { copyFile, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import * as esbuild from 'esbuild';

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const distDir = path.join(rootDir, 'dist');
const entryFile = path.join(rootDir, 'src', 'index.ts');
const styleFile = path.join(rootDir, 'src', 'ui', 'style.css');
const manifestFile = path.join(rootDir, 'manifest.json');

const isWatch = process.argv.includes('--watch');
const extDir = process.env.ST_EXT_DIR ?? '';

async function readPackageVersion() {
  const pkgRaw = await readFile(path.join(rootDir, 'package.json'), 'utf8');
  const pkg = JSON.parse(pkgRaw);
  return typeof pkg.version === 'string' ? pkg.version : '0.0.0';
}

function buildOptions(outfile, format, version) {
  return {
    entryPoints: [entryFile],
    outfile,
    bundle: true,
    format,
    ...(format === 'iife' ? { globalName: 'ArkStoryPlayer' } : {}),
    platform: 'browser',
    target: 'es2022',
    sourcemap: true,
    charset: 'utf8',
    logLevel: 'silent',
    legalComments: 'none',
    define: {
      __ARK_VERSION__: JSON.stringify(version),
    },
  };
}

async function copyAssets(version) {
  await copyFile(styleFile, path.join(distDir, 'style.css'));

  const manifestRaw = await readFile(manifestFile, 'utf8');
  const manifest = JSON.parse(manifestRaw);
  manifest.version = version;
  const rendered = `${JSON.stringify(manifest, null, 2)}\n`;
  await writeFile(path.join(distDir, 'manifest.json'), rendered, 'utf8');

  if (extDir.length > 0) {
    await mkdir(extDir, { recursive: true });
    await copyFile(path.join(distDir, 'index.js'), path.join(extDir, 'index.js'));
    await copyFile(path.join(distDir, 'style.css'), path.join(extDir, 'style.css'));
    await writeFile(path.join(extDir, 'manifest.json'), rendered, 'utf8');
    try {
      await copyFile(path.join(distDir, 'index.js.map'), path.join(extDir, 'index.js.map'));
    } catch {
      /* sourcemap 可选 */
    }
    console.log(`[ark] synced -> ${extDir}`);
  }
}

/** 构建产物断言：版本一致、运行时 VERSION 一致、IIFE 产物无 Node 专属依赖。 */
async function verifyDist(version) {
  const distManifest = JSON.parse(await readFile(path.join(distDir, 'manifest.json'), 'utf8'));
  assert(
    distManifest.version === version,
    `dist/manifest.json 版本 ${distManifest.version} 与 package.json ${version} 不一致`,
  );

  const esmPath = path.join(distDir, 'tavernhelper', 'index.js');
  const mod = await import(`${pathToFileURL(esmPath).href}?v=${Date.now()}`);
  assert(
    mod.VERSION === version,
    `dist/tavernhelper VERSION ${mod.VERSION} 与 package.json ${version} 不一致`,
  );

  const iife = await readFile(path.join(distDir, 'index.js'), 'utf8');
  assert(
    iife.includes('ArkStoryPlayer'),
    'dist/index.js 应暴露全局命名空间 ArkStoryPlayer 供本地与宿主装配',
  );
  assert(!iife.includes('node:fs'), 'dist/index.js 不应包含浏览器环境不可用的 node:fs');
  assert(!iife.includes('require("fs")'), 'dist/index.js 不应包含浏览器环境不可用的 require("fs")');

  console.log(`[ark] verify ok: version=${version}`);
}

async function runOnce() {
  const version = await readPackageVersion();
  await rm(distDir, { recursive: true, force: true });
  await mkdir(path.join(distDir, 'tavernhelper'), { recursive: true });

  await esbuild.build(buildOptions(path.join(distDir, 'index.js'), 'iife', version));
  await esbuild.build(buildOptions(path.join(distDir, 'tavernhelper', 'index.js'), 'esm', version));
  await copyAssets(version);
  await verifyDist(version);
  console.log('[ark] build ok -> dist/');
}

async function runWatch() {
  const version = await readPackageVersion();
  await rm(distDir, { recursive: true, force: true });
  await mkdir(path.join(distDir, 'tavernhelper'), { recursive: true });

  let firstReported = false;
  const afterBuild = async (result) => {
    if (result.errors.length > 0) {
      console.error(`[ark] build failed with ${result.errors.length} error(s)`);
      return;
    }
    try {
      await copyAssets(version);
      if (!firstReported) {
        firstReported = true;
        console.log('[ark] build ok -> dist/');
      }
    } catch (error) {
      console.error(`[ark] asset copy failed: ${String(error)}`);
    }
  };

  const plugin = {
    name: 'ark-after-build',
    setup(build) {
      build.onEnd(afterBuild);
    },
  };

  const iifeContext = await esbuild.context({
    ...buildOptions(path.join(distDir, 'index.js'), 'iife', version),
    plugins: [plugin],
  });
  const esmContext = await esbuild.context({
    ...buildOptions(path.join(distDir, 'tavernhelper', 'index.js'), 'esm', version),
  });

  await iifeContext.watch();
  await esmContext.watch();

  let timer = null;
  const scheduleAssetRefresh = () => {
    if (timer !== null) {
      clearTimeout(timer);
    }
    timer = setTimeout(() => {
      copyAssets(version).catch((error) => {
        console.error(`[ark] asset copy failed: ${String(error)}`);
      });
    }, 120);
  };

  watch(styleFile, scheduleAssetRefresh);
  watch(manifestFile, scheduleAssetRefresh);

  console.log('[ark] watching...');
}

async function main() {
  if (isWatch) {
    await runWatch();
    return;
  }
  await runOnce();
}

main().catch((error) => {
  console.error(`[ark] build error: ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
});
