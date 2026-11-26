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
const generatedDir = path.join(rootDir, 'data', 'generated');
const entryFile = path.join(rootDir, 'src', 'index.ts');
const styleFile = path.join(rootDir, 'src', 'ui', 'style.css');
const manifestFile = path.join(rootDir, 'manifest.json');

const isWatch = process.argv.includes('--watch');
const extDir = process.env.ST_EXT_DIR ?? '';

async function readOptionalJson(filePath) {
  try {
    return JSON.parse(await readFile(filePath, 'utf8'));
  } catch {
    return null;
  }
}

/**
 * 从 `data/generated/*.json` 提炼极简在线运行时分发包 `dist/runtime-catalogs.json`：
 * 剔除 chapters/observedSpeakers/本地路径等离线审计字段，仅保留导演索引、立绘几何与 PRTS 在线规则。
 */
async function buildRuntimeCatalogPackage(version) {
  const [charDoc, bgDoc, bgmDoc, layoutDoc] = await Promise.all([
    readOptionalJson(path.join(generatedDir, 'character_catalog.json')),
    readOptionalJson(path.join(generatedDir, 'background_catalog.json')),
    readOptionalJson(path.join(generatedDir, 'bgm_catalog.json')),
    readOptionalJson(path.join(generatedDir, 'portrait_layouts.json')),
  ]);

  const characters = [];
  if (charDoc?.characters && typeof charDoc.characters === 'object') {
    for (const [id, entry] of Object.entries(charDoc.characters).sort(([a], [b]) =>
      a < b ? -1 : a > b ? 1 : 0,
    )) {
      if (entry?.nameStatus !== 'mapped' || entry.isGenericNpc || entry.nonCharacter) {
        continue;
      }
      const entityId = entry.entityId ?? entry.baseCharId ?? entry.charId ?? id;
      const name = entry.canonicalName ?? entry.name ?? id;
      const aliases = [
        ...new Set([...(entry.aliases ?? []), ...(entry.extraAliases ?? [])]),
      ].filter((a) => typeof a === 'string' && a.trim().length > 0 && a !== name);
      const layout = layoutDoc?.portraits?.[id];
      const defaultSprite =
        layout?.bodySprite ??
        layout?.sprites?.find((s) => s.isBody || s.isWholeBody)?.name ??
        layout?.sprites?.[0]?.name ??
        entry.sprites?.[0]?.name;
      characters.push({
        id,
        entityId,
        name,
        ...(aliases.length > 0 ? { aliases } : {}),
        role: entry.packRole ?? 'story_default',
        ...(typeof entry.stateLabel === 'string' && entry.stateLabel.length > 0
          ? { state: entry.stateLabel }
          : {}),
        freq: Number(entry.frequency ?? 0),
        ...(defaultSprite ? { defaultSprite } : {}),
      });
    }
  }

  const portraits = {};
  if (layoutDoc?.portraits && typeof layoutDoc.portraits === 'object') {
    for (const [packId, p] of Object.entries(layoutDoc.portraits).sort(([a], [b]) =>
      a < b ? -1 : a > b ? 1 : 0,
    )) {
      if (!p || !Array.isArray(p.sprites)) continue;
      portraits[packId] = {
        ...(p.bodySprite ? { b: p.bodySprite } : {}),
        ob: p.onlineBase ?? packId.toLowerCase(),
        g: p.geometrySource ?? 'bbox-k',
        ...(typeof p.width === 'number' ? { w: p.width } : {}),
        ...(typeof p.height === 'number' ? { h: p.height } : {}),
        ...(typeof p.left === 'number' ? { l: p.left } : {}),
        ...(typeof p.top === 'number' ? { t: p.top } : {}),
        ...(p.pos && typeof p.pos.x === 'number' ? { px: p.pos.x, py: p.pos.y } : {}),
        ...(p.size && typeof p.size.x === 'number' ? { sx: p.size.x, sy: p.size.y } : {}),
        sp: p.sprites.map((s) => ({
          n: s.name,
          ...(s.onlineName && s.onlineName !== s.name.toLowerCase() ? { o: s.onlineName } : {}),
          ...(typeof s.rawWidth === 'number' ? { rw: s.rawWidth } : {}),
          ...(typeof s.rawHeight === 'number' ? { rh: s.rawHeight } : {}),
          ...(Array.isArray(s.face) && s.face.length === 4 ? { f: s.face } : {}),
          ...(s.isWholeBody ? { wb: true } : {}),
        })),
      };
    }
  }

  const backgrounds = [];
  if (bgDoc?.backgrounds && typeof bgDoc.backgrounds === 'object') {
    for (const [id, entry] of Object.entries(bgDoc.backgrounds).sort(([a], [b]) =>
      a < b ? -1 : a > b ? 1 : 0,
    )) {
      if (entry?.kind !== 'scene') continue;
      backgrounds.push({
        id,
        ...(entry.group ? { grp: entry.group } : {}),
        freq: Number(entry.frequency ?? 0),
        ...(typeof entry.online === 'string' && entry.online.length > 0
          ? { online: entry.online }
          : {}),
        ...(entry.label ? { label: entry.label } : {}),
        ...(entry.region ? { region: entry.region } : {}),
        ...(entry.setting ? { setting: entry.setting } : {}),
        ...(entry.timeOfDay ? { tod: entry.timeOfDay } : {}),
        ...(Array.isArray(entry.keywords) && entry.keywords.length > 0
          ? { kw: entry.keywords }
          : {}),
      });
    }
  }

  const bgms = [];
  if (bgmDoc?.bgm && typeof bgmDoc.bgm === 'object') {
    for (const [k, entry] of Object.entries(bgmDoc.bgm).sort(([a], [b]) =>
      a < b ? -1 : a > b ? 1 : 0,
    )) {
      if (!entry) continue;
      const freq =
        typeof entry.frequency === 'number' ? entry.frequency : Number(entry.frequency?.key ?? 0);
      bgms.push({
        k,
        ...(entry.displayName ? { dn: entry.displayName } : {}),
        ...(entry.bank ? { bank: entry.bank } : {}),
        freq,
        ...(entry.online?.loop ? { loop: entry.online.loop } : {}),
        ...(entry.online?.intro ? { intro: entry.online.intro } : {}),
        ...(entry.online?.single ? { single: entry.online.single } : {}),
      });
    }
  }

  return {
    schemaVersion: 1,
    version,
    layoutScaleK: Number(layoutDoc?.layoutScaleK ?? 0.72),
    onlineRules: {
      portraitTemplate:
        layoutDoc?.onlineRules?.portraitTemplate ??
        'https://torappu.prts.wiki/assets/avg/characters/{pack}/{name}.png',
      backgroundTemplate:
        bgDoc?.onlineRules?.template ?? 'https://torappu.prts.wiki/assets/avg/background/{id}.png',
      bgmTemplate:
        bgmDoc?.onlineRules?.bgm ?? 'https://torappu.prts.wiki/assets/audio/{resource}.mp3',
      sfxTemplate:
        bgmDoc?.onlineRules?.sfx ?? 'https://torappu.prts.wiki/assets/audio/{resource}.mp3',
    },
    characters,
    portraits,
    backgrounds,
    bgms,
  };
}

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

  const runtimeCatalog = await buildRuntimeCatalogPackage(version);
  const runtimeJson = JSON.stringify(runtimeCatalog);
  await writeFile(path.join(distDir, 'runtime-catalogs.json'), runtimeJson, 'utf8');

  // 旁路热插拔文件：若未来已落盘则自动随 dist/ 复制，缺失静默跳过零报错
  const optionalSidecarFiles = ['face_emotions.json', 'background_semantics.json'];
  const copiedOptional = [];
  for (const name of optionalSidecarFiles) {
    const srcPath = path.join(generatedDir, name);
    try {
      await copyFile(srcPath, path.join(distDir, name));
      copiedOptional.push(name);
    } catch {
      // 文件尚未生成属正常状态
    }
  }

  if (extDir.length > 0) {
    await mkdir(extDir, { recursive: true });
    await copyFile(path.join(distDir, 'index.js'), path.join(extDir, 'index.js'));
    await copyFile(path.join(distDir, 'style.css'), path.join(extDir, 'style.css'));
    await copyFile(
      path.join(distDir, 'runtime-catalogs.json'),
      path.join(extDir, 'runtime-catalogs.json'),
    );
    await writeFile(path.join(extDir, 'manifest.json'), rendered, 'utf8');
    for (const name of copiedOptional) {
      await copyFile(path.join(distDir, name), path.join(extDir, name));
    }
    try {
      await copyFile(path.join(distDir, 'index.js.map'), path.join(extDir, 'index.js.map'));
    } catch {
      /* sourcemap 可选 */
    }
    console.log(`[ark] synced -> ${extDir}`);
  }
}

/** 构建产物断言：版本一致、运行时 VERSION 一致、IIFE 产物无 Node 专属依赖、精简索引完整。 */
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

  const runtimeRaw = await readFile(path.join(distDir, 'runtime-catalogs.json'), 'utf8');
  const runtimePkg = JSON.parse(runtimeRaw);
  assert(runtimePkg.schemaVersion === 1, 'dist/runtime-catalogs.json schemaVersion 必须为 1');
  assert(Array.isArray(runtimePkg.characters), 'dist/runtime-catalogs.json 缺少 characters');
  assert(Array.isArray(runtimePkg.backgrounds), 'dist/runtime-catalogs.json 缺少 backgrounds');

  console.log(
    `[ark] verify ok: version=${version} runtime-catalogs=${Math.round(runtimeRaw.length / 1024)}KB`,
  );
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
