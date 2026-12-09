#!/usr/bin/env node

/**
 * esbuild 多形态构建脚本（不使用 webpack / vite）：
 * 1) dist/index.js                                  —— 生产压缩 IIFE，供 SillyTavern 原生扩展加载
 * 2) dist/style.css + manifest.json + runtime-catalogs.json —— 原生扩展静态资产与精简目录
 * 3) dist/tavernhelper/index.js                     —— ESM，供本地预览服务与脚本复用
 * 4) dist/tavernhelper/ark-story-player.bundle.js   —— 单体自包含 IIFE（内嵌压缩 CSS + gzip+Base64 目录，零外部请求）
 * 5) dist/tavernhelper/ark-story-player.tavernhelper.json —— 酒馆助手（JS-Slash-Runner）标准可导入脚本包
 */

import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { watch } from 'node:fs';
import { copyFile, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { gzipSync } from 'node:zlib';
import * as esbuild from 'esbuild';
import { extractChangelogSection } from './release-utils.mjs';

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const distDir = path.join(rootDir, 'dist');
const generatedDir = path.join(rootDir, 'data', 'generated');
const overridesDir = path.join(rootDir, 'data', 'overrides');
const entryFile = path.join(rootDir, 'src', 'index.ts');
const tavernHelperEntryFile = path.join(rootDir, 'src', 'tavernhelper-entry.ts');
const styleFile = path.join(rootDir, 'src', 'ui', 'style.css');
const manifestFile = path.join(rootDir, 'manifest.json');
const changelogFile = path.join(rootDir, 'docs', 'CHANGELOGS.md');

const REPO_SLUG = 'TonyDG233/ST_Ark_StoryPlayer';
const RELEASE_BRANCH = 'release';
const TAVERN_HELPER_FILENAME = 'ark-story-player.tavernhelper.json';
const TAVERN_HELPER_SCRIPT_ID = '8b4c9a1e-4f2d-4c8b-9a3e-1f6d7c8a0100';
const isWatch = process.argv.includes('--watch');
const skipPromptDump = process.argv.includes('--no-prompt-dump') || process.env.CI === 'true';
const extDir = process.env.ST_EXT_DIR ?? '';

/**
 * 裁剪 Zod v4 冗余多语种 locale（仅保留 en 与 zh-CN），
 * 将浏览器主包体积减少约 300+ KB 且不影响任何校验行为。
 */
const stripUnusedZodLocalesPlugin = {
  name: 'ark-strip-unused-zod-locales',
  setup(build) {
    build.onLoad({ filter: /[\\/]zod[\\/]v4[\\/]locales[\\/][^\\/]+\.js$/ }, (args) => {
      if (/[\\/](?:en|zh-CN|index)\.js$/u.test(args.path)) {
        return null;
      }
      return {
        contents: 'export default function(){return {localeError:()=>""};}\n',
        loader: 'js',
      };
    });
  },
};

function createEmbeddedAssetsPlugin(payload) {
  return {
    name: 'ark-embedded-assets',
    setup(build) {
      build.onResolve({ filter: /^ark:embedded-assets$/ }, () => ({
        path: 'ark:embedded-assets',
        namespace: 'ark-embedded',
      }));
      build.onLoad({ filter: /.*/, namespace: 'ark-embedded' }, () => ({
        contents: [
          `export const EMBEDDED_INLINE_CSS = ${JSON.stringify(payload.inlineCss)};`,
          `export const EMBEDDED_RUNTIME_CATALOGS_GZIP_B64 = ${JSON.stringify(payload.runtimeCatalogsGzipB64)};`,
          `export const EMBEDDED_FACE_EMOTIONS_GZIP_B64 = ${JSON.stringify(payload.faceEmotionsGzipB64)};`,
          `export const EMBEDDED_BG_SEMANTICS_GZIP_B64 = ${JSON.stringify(payload.backgroundSemanticsGzipB64)};`,
          `export const EMBEDDED_BGM_SEMANTICS_GZIP_B64 = ${JSON.stringify(payload.bgmSemanticsGzipB64)};`,
          `export const EMBEDDED_GENERIC_NPC_SEMANTICS_GZIP_B64 = ${JSON.stringify(payload.genericNpcSemanticsGzipB64)};`,
          `export const EMBEDDED_SFX_SEMANTICS_GZIP_B64 = ${JSON.stringify(payload.sfxSemanticsGzipB64)};`,
          `export const EMBEDDED_WORLDBOOK_PORTRAIT_MAP_GZIP_B64 = ${JSON.stringify(payload.worldbookPortraitMapGzipB64)};`,
        ].join('\n'),
        loader: 'js',
      }));
    },
  };
}

async function readOptionalJson(filePath) {
  try {
    return JSON.parse(await readFile(filePath, 'utf8'));
  } catch {
    return null;
  }
}

async function readOptionalBuffer(filePath) {
  try {
    return await readFile(filePath);
  } catch {
    return null;
  }
}

/**
 * 从 `data/generated/*.json` 提炼极简在线运行时分发包 `dist/runtime-catalogs.json`：
 * 剔除 chapters/observedSpeakers/本地路径等离线审计字段，仅保留导演索引、立绘几何与 PRTS 在线规则。
 */
async function buildRuntimeCatalogPackage(version) {
  const [
    charDoc,
    bgDoc,
    bgSemDoc,
    bgmDoc,
    sfxDoc,
    layoutDoc,
    entitiesOverride,
    statesOverride,
    namesOverride,
    faceEmotionsDoc,
    bgmSemDoc,
    genericNpcSemDoc,
    sfxSemDoc,
    worldbookMapDoc,
  ] = await Promise.all([
    readOptionalJson(path.join(generatedDir, 'character_catalog.json')),
    readOptionalJson(path.join(generatedDir, 'background_catalog.json')),
    readOptionalJson(path.join(generatedDir, 'background_semantics.json')),
    readOptionalJson(path.join(generatedDir, 'bgm_catalog.json')),
    readOptionalJson(path.join(generatedDir, 'sfx_catalog.json')),
    readOptionalJson(path.join(generatedDir, 'portrait_layouts.json')),
    readOptionalJson(path.join(overridesDir, 'character_entities.json')),
    readOptionalJson(path.join(overridesDir, 'character_states.json')),
    readOptionalJson(path.join(overridesDir, 'character_names.json')),
    readOptionalJson(path.join(generatedDir, 'face_emotions.json')),
    readOptionalJson(path.join(generatedDir, 'bgm_semantics.json')),
    readOptionalJson(path.join(generatedDir, 'generic_npc_semantics.json')),
    readOptionalJson(path.join(generatedDir, 'sfx_semantics.json')),
    readOptionalJson(path.join(generatedDir, 'worldbook_portrait_map.json')),
  ]);

  // 旁路只读合流：父包仅挂基准组 g0 的 shortLabel（非 g0 多组由目录层自动派生独立 @gN 子形态，绝不混拼到父包制造假象）
  const groupLabelsByPack = new Map();
  if (statesOverride?.groups && typeof statesOverride.groups === 'object') {
    for (const [groupKey, groupVal] of Object.entries(statesOverride.groups).sort(([a], [b]) =>
      a < b ? -1 : a > b ? 1 : 0,
    )) {
      const pipe = groupKey.indexOf('|');
      const packId = pipe > 0 ? groupKey.slice(0, pipe) : groupKey;
      const groupSuffix = pipe > 0 ? groupKey.slice(pipe + 1).toLowerCase() : 'g0';
      if (groupSuffix !== 'g0' && groupSuffix !== '0') continue;
      const shortLabel = typeof groupVal?.shortLabel === 'string' ? groupVal.shortLabel.trim() : '';
      const rawUsage =
        typeof groupVal?.sceneUsage === 'string'
          ? groupVal.sceneUsage.replace(/\s+/gu, '').trim()
          : '';
      const conciseUsage = rawUsage.length > 14 ? `${rawUsage.slice(0, 14)}` : rawUsage;
      const combined =
        shortLabel.length > 0
          ? conciseUsage.length > 0 && !conciseUsage.includes(shortLabel)
            ? `${shortLabel}(${conciseUsage})`
            : shortLabel
          : conciseUsage;
      if (combined.length === 0) continue;
      const list = groupLabelsByPack.get(packId) ?? [];
      if (!list.includes(combined)) {
        list.push(combined);
        groupLabelsByPack.set(packId, list);
      }
    }
  }
  const statePacks =
    statesOverride?.packs && typeof statesOverride.packs === 'object' ? statesOverride.packs : {};
  const entityPackOverrides =
    entitiesOverride?.packOverrides && typeof entitiesOverride.packOverrides === 'object'
      ? entitiesOverride.packOverrides
      : {};
  const entityMergeMap = new Map();
  if (Array.isArray(entitiesOverride?.merges)) {
    for (const item of entitiesOverride.merges) {
      if (
        typeof item?.fromEntityId === 'string' &&
        item.fromEntityId.trim().length > 0 &&
        typeof item?.entityId === 'string' &&
        item.entityId.trim().length > 0
      ) {
        entityMergeMap.set(item.fromEntityId.trim(), item.entityId.trim());
      }
    }
  }
  const verifiedNames =
    namesOverride?.names && typeof namesOverride.names === 'object' ? namesOverride.names : {};

  /** 判定立绘包最终是否属于通用路人池：override 显式写 generic:false 或赋予具名 name 时自动晋升出池。 */
  const isPackGeneric = (entry, nameOv) => {
    if (nameOv?.generic === true) return true;
    if (nameOv?.generic === false) return false;
    if (typeof nameOv?.name === 'string' && nameOv.name.trim().length > 0) return false;
    return Boolean(entry?.isGenericNpc);
  };

  const extractBaseSpriteName = (basePath) => {
    if (typeof basePath !== 'string') return '';
    const trimmed = basePath.trim();
    if (!trimmed) return '';
    const slashIdx = trimmed.lastIndexOf('/');
    return slashIdx >= 0 ? trimmed.slice(slashIdx + 1).trim() : trimmed;
  };

  const encodeOnlineSpriteName = (name) => encodeURIComponent(name);

  const normalizeOnlinePortraitPack = (p) => {
    if (!p || typeof p !== 'object' || !Array.isArray(p.sprites)) return p;
    if (!Array.isArray(p.groups) || p.groups.length === 0) return p;

    const needsBodySprite = !p.bodySprite;
    const needsFaceOverlayBase = p.groups.some((group, groupIndex) => {
      if (group?.mode !== 'face_overlay') return false;
      const baseName = extractBaseSpriteName(group?.base);
      return !p.sprites.some(
        (s) =>
          s?.isBody === true && (s.groupIndex === groupIndex || (baseName && s.name === baseName)),
      );
    });
    if (!needsBodySprite && !needsFaceOverlayBase) return p;

    const existingByName = new Map();
    for (const s of p.sprites) {
      if (s && typeof s.name === 'string' && !existingByName.has(s.name)) {
        existingByName.set(s.name, s);
      }
    }

    const mergedSprites = [];
    const seenNames = new Set();
    let resolvedBodySprite =
      typeof p.bodySprite === 'string' && p.bodySprite ? p.bodySprite : undefined;

    for (let groupIndex = 0; groupIndex < p.groups.length; groupIndex += 1) {
      const group = p.groups[groupIndex];
      const isFaceOverlay = group?.mode === 'face_overlay';
      const baseName = extractBaseSpriteName(group?.base);
      const fr = group?.faceRect;
      const face =
        fr &&
        typeof fr.x === 'number' &&
        typeof fr.y === 'number' &&
        typeof fr.w === 'number' &&
        typeof fr.h === 'number' &&
        fr.w > 0 &&
        fr.h > 0
          ? [fr.x, fr.y, fr.x + fr.w, fr.y + fr.h]
          : undefined;

      if (isFaceOverlay) {
        if (baseName && !seenNames.has(baseName)) {
          const existing = existingByName.get(baseName);
          const resolvedFace = face ?? existing?.face;
          mergedSprites.push({
            ...(existing ?? {}),
            name: baseName,
            alias: existing?.alias ?? '',
            onlineName: existing?.onlineName ?? encodeOnlineSpriteName(baseName),
            availability: existing?.availability ?? 'online-only',
            isBody: true,
            isWholeBody: false,
            groupIndex,
            ...(resolvedFace ? { face: resolvedFace } : {}),
          });
          seenNames.add(baseName);
          if (!resolvedBodySprite) {
            resolvedBodySprite = baseName;
          }
        }
        const groupSprites = Array.isArray(group?.sprites) ? group.sprites : [];
        for (const gs of groupSprites) {
          const spName = typeof gs?.name === 'string' ? gs.name.trim() : '';
          if (!spName || seenNames.has(spName)) continue;
          const existing = existingByName.get(spName);
          mergedSprites.push({
            ...(existing ?? {}),
            name: spName,
            alias: existing?.alias ?? gs?.alias ?? '',
            onlineName: existing?.onlineName ?? encodeOnlineSpriteName(spName),
            availability: existing?.availability ?? 'online-only',
            isBody: false,
            isWholeBody: false,
            groupIndex,
            geometrySource: 'face-rect',
          });
          seenNames.add(spName);
        }
      } else {
        if (baseName && !seenNames.has(baseName)) {
          const existing = existingByName.get(baseName);
          mergedSprites.push({
            ...(existing ?? {}),
            name: baseName,
            alias: existing?.alias ?? '',
            onlineName: existing?.onlineName ?? encodeOnlineSpriteName(baseName),
            availability: existing?.availability ?? 'online-only',
            isBody: true,
            isWholeBody: true,
            groupIndex,
          });
          seenNames.add(baseName);
          if (!resolvedBodySprite) {
            resolvedBodySprite = baseName;
          }
        }
        const groupSprites = Array.isArray(group?.sprites) ? group.sprites : [];
        for (const gs of groupSprites) {
          const spName = typeof gs?.name === 'string' ? gs.name.trim() : '';
          if (!spName || seenNames.has(spName)) continue;
          const existing = existingByName.get(spName);
          mergedSprites.push({
            ...(existing ?? {}),
            name: spName,
            alias: existing?.alias ?? gs?.alias ?? '',
            onlineName: existing?.onlineName ?? encodeOnlineSpriteName(spName),
            availability: existing?.availability ?? 'online-only',
            isBody: existing?.isBody ?? true,
            isWholeBody: true,
            groupIndex,
          });
          seenNames.add(spName);
          if (!resolvedBodySprite) {
            resolvedBodySprite = spName;
          }
        }
      }
    }

    for (const s of p.sprites) {
      if (s && typeof s.name === 'string' && !seenNames.has(s.name)) {
        mergedSprites.push(s);
        seenNames.add(s.name);
      }
    }

    return {
      ...p,
      ...(resolvedBodySprite ? { bodySprite: resolvedBodySprite } : {}),
      sprites: mergedSprites,
    };
  };

  const normalizedPortraits = {};
  if (layoutDoc?.portraits && typeof layoutDoc.portraits === 'object') {
    for (const [packId, p] of Object.entries(layoutDoc.portraits)) {
      normalizedPortraits[packId] = normalizeOnlinePortraitPack(p);
    }
  }

  const characters = [];
  const promotedNamedIdSet = new Set();
  if (charDoc?.characters && typeof charDoc.characters === 'object') {
    for (const [id, entry] of Object.entries(charDoc.characters).sort(([a], [b]) =>
      a < b ? -1 : a > b ? 1 : 0,
    )) {
      const nameOv = verifiedNames[id];
      const stateOv = statePacks[id];
      const entityPackOv = entityPackOverrides[id];
      if (entry?.nonCharacter || nameOv?.nonCharacter === true) {
        continue;
      }
      const isGeneric = isPackGeneric(entry, nameOv);
      const hasOverrideName =
        typeof nameOv?.name === 'string' && nameOv.name.trim().length > 0 && !isGeneric;
      if ((entry?.nameStatus !== 'mapped' && !hasOverrideName) || isGeneric) {
        continue;
      }
      promotedNamedIdSet.add(id);
      const rawEntityId =
        (typeof entityPackOv?.entityId === 'string' && entityPackOv.entityId.trim().length > 0
          ? entityPackOv.entityId.trim()
          : undefined) ??
        (typeof stateOv?.entityId === 'string' && stateOv.entityId.trim().length > 0
          ? stateOv.entityId.trim()
          : undefined) ??
        entry.entityId ??
        entry.baseCharId ??
        entry.charId ??
        id;
      const entityId = entityMergeMap.get(rawEntityId) ?? rawEntityId;
      const name =
        (hasOverrideName ? nameOv.name.trim() : undefined) ??
        entry.canonicalName ??
        entry.name ??
        id;
      const aliases = [
        ...new Set([
          ...(entry.aliases ?? []),
          ...(entry.extraAliases ?? []),
          ...(Array.isArray(nameOv?.extraAliases) ? nameOv.extraAliases : []),
        ]),
      ].filter((a) => typeof a === 'string' && a.trim().length > 0 && a !== name);
      const role =
        (typeof entityPackOv?.packRole === 'string' && entityPackOv.packRole.trim().length > 0
          ? entityPackOv.packRole.trim()
          : undefined) ??
        (typeof stateOv?.packRole === 'string' && stateOv.packRole.trim().length > 0
          ? stateOv.packRole.trim()
          : undefined) ??
        entry.packRole ??
        'story_default';
      const rawStateOvLabel =
        typeof stateOv?.stateLabel === 'string' && stateOv.stateLabel.trim().length > 0
          ? stateOv.stateLabel.trim()
          : undefined;
      const entityPackStateLabel =
        typeof entityPackOv?.stateLabel === 'string' && entityPackOv.stateLabel.trim().length > 0
          ? entityPackOv.stateLabel.trim()
          : undefined;
      const stateLabel =
        entityPackStateLabel ??
        (rawStateOvLabel !== undefined && rawStateOvLabel !== name ? rawStateOvLabel : undefined) ??
        rawStateOvLabel ??
        (typeof entry.stateLabel === 'string' && entry.stateLabel.trim().length > 0
          ? entry.stateLabel.trim()
          : undefined);
      const dupOf =
        typeof stateOv?.visualDuplicateOf === 'string' &&
        stateOv.visualDuplicateOf.trim().length > 0
          ? stateOv.visualDuplicateOf.trim()
          : undefined;
      const specialTags = Array.isArray(stateOv?.specialTags)
        ? stateOv.specialTags.filter((t) => typeof t === 'string' && t.trim().length > 0)
        : undefined;
      const visualEffect =
        typeof stateOv?.visualEffect === 'string' && stateOv.visualEffect.trim().length > 0
          ? stateOv.visualEffect.trim()
          : undefined;
      const groups = groupLabelsByPack.get(id);
      const layout = normalizedPortraits[id];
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
        role,
        ...(stateLabel ? { state: stateLabel } : {}),
        ...(dupOf ? { dupOf } : {}),
        ...(groups && groups.length > 0 ? { groups } : {}),
        ...(specialTags && specialTags.length > 0 ? { tags: specialTags } : {}),
        ...(visualEffect ? { vfx: visualEffect } : {}),
        freq: Number(entry.frequency ?? 0),
        ...(defaultSprite ? { defaultSprite } : {}),
      });
    }

    // 为多形态角色按原始 chapters 提炼极短主线章节归属提示（如「主线10章」vs「主线9-14章」），
    // 仅在同一实体拥有 ≥2 个非重复包且章节分布存在差异时写入，帮助导演在无世界书提示时区分不同时期形态。
    const formatMainChaptersHint = (chapters) => {
      if (!Array.isArray(chapters) || chapters.length === 0) return undefined;
      const nums = new Set();
      for (const ch of chapters) {
        if (typeof ch !== 'string') continue;
        const m = ch.match(/level_(?:main|st)_(\d{2})/iu);
        if (m) nums.add(Number(m[1]));
      }
      if (nums.size === 0) return undefined;
      const sorted = [...nums].sort((a, b) => a - b);
      const ranges = [];
      let start = sorted[0];
      let prev = sorted[0];
      for (let i = 1; i < sorted.length; i += 1) {
        if (sorted[i] === prev + 1) {
          prev = sorted[i];
        } else {
          ranges.push(start === prev ? `${start}` : `${start}-${prev}`);
          start = sorted[i];
          prev = sorted[i];
        }
      }
      ranges.push(start === prev ? `${start}` : `${start}-${prev}`);
      return `主线${ranges.join('/')}章`;
    };
    const packsByEntity = new Map();
    for (const item of characters) {
      if (item.dupOf) continue;
      let list = packsByEntity.get(item.entityId);
      if (!list) {
        list = [];
        packsByEntity.set(item.entityId, list);
      }
      list.push(item);
    }
    for (const list of packsByEntity.values()) {
      if (list.length < 2) continue;
      const hints = list.map((item) =>
        formatMainChaptersHint(charDoc.characters[item.id]?.chapters),
      );
      const distinct = new Set(hints.filter(Boolean));
      if (distinct.size < 2) continue;
      for (let i = 0; i < list.length; i += 1) {
        if (hints[i]) {
          list[i].ch = hints[i];
        }
      }
    }
  }

  const portraits = {};
  for (const [packId, p] of Object.entries(normalizedPortraits).sort(([a], [b]) =>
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
        ...(s.isBody === true ? { ib: true } : {}),
        ...(typeof s.groupIndex === 'number' ? { gi: s.groupIndex } : {}),
        ...(s.geometrySource === 'face-rect' ? { fr: true } : {}),
        ...(s.isWholeBody ? { wb: true } : {}),
      })),
    };
  }

  const backgrounds = [];
  const bgSemMap =
    bgSemDoc && typeof bgSemDoc === 'object' && !Array.isArray(bgSemDoc) ? bgSemDoc : {};
  if (bgDoc?.backgrounds && typeof bgDoc.backgrounds === 'object') {
    for (const [id, entry] of Object.entries(bgDoc.backgrounds).sort(([a], [b]) =>
      a < b ? -1 : a > b ? 1 : 0,
    )) {
      const hasSem = Object.hasOwn(bgSemMap, id);
      const hasOnlineUrl = typeof entry?.online === 'string' && entry.online.trim().length > 0;
      if (entry?.kind === 'solid') continue;
      if (entry?.kind !== 'scene' && !(hasSem && hasOnlineUrl)) continue;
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

  const sfx = [];
  if (sfxDoc?.sfx && typeof sfxDoc.sfx === 'object') {
    for (const [k, entry] of Object.entries(sfxDoc.sfx).sort(([a], [b]) =>
      a < b ? -1 : a > b ? 1 : 0,
    )) {
      if (!entry?.online) continue;
      const single = typeof entry.online.single === 'string' ? entry.online.single : undefined;
      const loop = typeof entry.online.loop === 'string' ? entry.online.loop : undefined;
      const intro = typeof entry.online.intro === 'string' ? entry.online.intro : undefined;
      if (!single && !loop && !intro) continue;
      const freq =
        typeof entry.frequency === 'number' ? entry.frequency : Number(entry.frequency?.key ?? 0);
      const dur = Number(entry.durationMs ?? 0);
      sfx.push({
        k,
        freq,
        dur,
        ...(single ? { single } : {}),
        ...(loop ? { loop } : {}),
        ...(intro ? { intro } : {}),
      });
    }
  }

  const makeDomainStat = (id, label, total, agentTagged, verified) => {
    const safeTotal = Math.max(0, total);
    const safeVerified = Math.min(safeTotal, Math.max(0, verified));
    const safeAgent = Math.min(Math.max(0, safeTotal - safeVerified), Math.max(0, agentTagged));
    const untagged = Math.max(0, safeTotal - safeVerified - safeAgent);
    const covered = safeVerified + safeAgent;
    return {
      id,
      label,
      total: safeTotal,
      untagged,
      agentTagged: safeAgent,
      verified: safeVerified,
      semanticCoveragePct: safeTotal > 0 ? Number(((covered / safeTotal) * 100).toFixed(1)) : 0,
      verifiedPct: safeTotal > 0 ? Number(((safeVerified / safeTotal) * 100).toFixed(1)) : 0,
    };
  };

  const countSemanticMap = (keys, semMap) => {
    let agentTagged = 0;
    let verified = 0;
    const mapObj = semMap && typeof semMap === 'object' && !Array.isArray(semMap) ? semMap : {};
    for (const key of keys) {
      const entry = mapObj[key];
      if (!entry || typeof entry !== 'object') continue;
      if (entry.reviewStatus === 'verified') verified += 1;
      else agentTagged += 1;
    }
    return { agentTagged, verified };
  };

  const nonSolidBgIds = Object.entries(bgDoc?.backgrounds ?? {})
    .filter(([, b]) => b && b.kind !== 'solid')
    .map(([id]) => id);
  const bgCov = countSemanticMap(nonSolidBgIds, bgSemDoc);

  const allCharEntries = Object.entries(charDoc?.characters ?? {});
  const namedCandidatePacks = allCharEntries.filter(([id, c]) => {
    const ov = verifiedNames[id];
    if (!c || c.nonCharacter || ov?.nonCharacter === true) return false;
    if (isPackGeneric(c, ov)) return false;
    return true;
  });
  let nameVerified = 0;
  let nameAgent = 0;
  for (const [id, c] of namedCandidatePacks) {
    const ov = verifiedNames[id];
    if (ov?.reviewStatus === 'verified') {
      nameVerified += 1;
    } else if (
      c.nameStatus === 'mapped' ||
      (typeof ov?.name === 'string' && ov.name.trim().length > 0)
    ) {
      nameAgent += 1;
    }
  }

  const mappedNamedIds = namedCandidatePacks
    .filter(([id, c]) => {
      const ov = verifiedNames[id];
      return (
        c.nameStatus === 'mapped' || (typeof ov?.name === 'string' && ov.name.trim().length > 0)
      );
    })
    .map(([id]) => id);
  const stateCov = countSemanticMap(mappedNamedIds, statePacks);
  const faceCov = countSemanticMap(mappedNamedIds, faceEmotionsDoc?.faces ?? {});

  const bgmKeys = Object.keys(bgmDoc?.bgm ?? {});
  const bgmCov = countSemanticMap(bgmKeys, bgmSemDoc);

  const genericNpcIdSet = new Set([
    ...allCharEntries
      .filter(
        ([id, c]) =>
          c &&
          !c.nonCharacter &&
          verifiedNames[id]?.nonCharacter !== true &&
          isPackGeneric(c, verifiedNames[id]),
      )
      .map(([id]) => id),
    ...Object.keys(
      genericNpcSemDoc && typeof genericNpcSemDoc === 'object' ? genericNpcSemDoc : {},
    ).filter((id) => !promotedNamedIdSet.has(id)),
  ]);
  const npcCov = countSemanticMap([...genericNpcIdSet], genericNpcSemDoc);

  const sfxKeys = Object.keys(sfxDoc?.sfx ?? {});
  const sfxCov = countSemanticMap(sfxKeys, sfxSemDoc);

  const wbEntries = Array.isArray(worldbookMapDoc?.entries) ? worldbookMapDoc.entries : [];
  let wbVerified = 0;
  let wbAgent = 0;
  for (const item of wbEntries) {
    if (!item || typeof item !== 'object' || item.matchStatus === 'unmatched') continue;
    if (item.reviewStatus === 'verified') wbVerified += 1;
    else wbAgent += 1;
  }

  const coverageStats = {
    schemaVersion: 1,
    domains: [
      makeDomainStat(
        'backgrounds',
        '场景背景',
        nonSolidBgIds.length,
        bgCov.agentTagged,
        bgCov.verified,
      ),
      makeDomainStat(
        'characterNames',
        '具名角色名',
        namedCandidatePacks.length,
        nameAgent,
        nameVerified,
      ),
      makeDomainStat(
        'characterStates',
        '多形态状态',
        mappedNamedIds.length,
        stateCov.agentTagged,
        stateCov.verified,
      ),
      makeDomainStat(
        'faceEmotions',
        '微表情差分',
        mappedNamedIds.length,
        faceCov.agentTagged,
        faceCov.verified,
      ),
      makeDomainStat('bgm', 'BGM 语义', bgmKeys.length, bgmCov.agentTagged, bgmCov.verified),
      makeDomainStat(
        'genericNpcs',
        '通用 NPC',
        genericNpcIdSet.size,
        npcCov.agentTagged,
        npcCov.verified,
      ),
      makeDomainStat('sfx', 'SFX 语义', sfxKeys.length, sfxCov.agentTagged, sfxCov.verified),
      makeDomainStat('worldbookMap', '世界书映射', wbEntries.length, wbAgent, wbVerified),
    ],
  };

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
        sfxDoc?.onlineRules?.sfx ??
        bgmDoc?.onlineRules?.sfx ??
        'https://torappu.prts.wiki/assets/audio/{resource}.mp3',
    },
    characters,
    portraits,
    backgrounds,
    bgms,
    sfx,
    coverageStats,
  };
}

async function readPackageVersion() {
  const pkgRaw = await readFile(path.join(rootDir, 'package.json'), 'utf8');
  const pkg = JSON.parse(pkgRaw);
  return typeof pkg.version === 'string' ? pkg.version : '0.0.0';
}

function buildOptions(outfile, format, version, extraPlugins = []) {
  return {
    entryPoints: [entryFile],
    outfile,
    bundle: true,
    format,
    ...(format === 'iife' ? { globalName: 'ArkStoryPlayer' } : {}),
    platform: 'browser',
    target: 'es2022',
    jsx: 'automatic',
    jsxImportSource: 'preact',
    minify: !isWatch,
    sourcemap: true,
    charset: 'utf8',
    logLevel: 'silent',
    legalComments: 'none',
    plugins: [stripUnusedZodLocalesPlugin, ...extraPlugins],
    define: {
      __ARK_VERSION__: JSON.stringify(version),
    },
  };
}

/** 读取世界书立绘映射表并合流可选用户覆写层（data/overrides/worldbook_portrait_overrides.json），绝不修改原表。 */
async function buildMergedWorldbookMapBuffer() {
  const baseDoc = await readOptionalJson(path.join(generatedDir, 'worldbook_portrait_map.json'));
  if (baseDoc === null || typeof baseDoc !== 'object') {
    return null;
  }
  const ovDoc = await readOptionalJson(
    path.join(overridesDir, 'worldbook_portrait_overrides.json'),
  );
  const ovEntries =
    ovDoc?.entries && typeof ovDoc.entries === 'object' && !Array.isArray(ovDoc.entries)
      ? ovDoc.entries
      : null;
  if (ovEntries === null || !Array.isArray(baseDoc.entries)) {
    return Buffer.from(JSON.stringify(baseDoc), 'utf8');
  }
  const mergedEntries = baseDoc.entries.map((entry) => {
    const patch = typeof entry?.id === 'string' ? ovEntries[entry.id] : undefined;
    if (!patch || typeof patch !== 'object') {
      return entry;
    }
    const next = { ...entry };
    if (patch.packId !== undefined) next.packId = patch.packId;
    if (patch.fallbackPackId !== undefined) next.fallbackPackId = patch.fallbackPackId;
    if (typeof patch.matchReason === 'string' && patch.matchReason.trim().length > 0) {
      next.matchReason = patch.matchReason.trim();
    }
    if (typeof patch.reviewStatus === 'string' && patch.reviewStatus.trim().length > 0) {
      next.reviewStatus = patch.reviewStatus.trim();
    }
    return next;
  });
  return Buffer.from(JSON.stringify({ ...baseDoc, entries: mergedEntries }), 'utf8');
}

/** 打包酒馆助手单体自包含产物（.bundle.js + .tavernhelper.json）。 */
async function buildTavernHelperSelfContained(version, runtimeJson, mergedWorldbookMapBuf) {
  const rawCss = await readFile(styleFile, 'utf8');
  const minifiedCss = (await esbuild.transform(rawCss, { loader: 'css', minify: true })).code;
  const runtimeGzipB64 = gzipSync(Buffer.from(runtimeJson, 'utf8'), { level: 9 }).toString(
    'base64',
  );

  const [faceBuf, bgSemBuf, bgmSemBuf, genericNpcSemBuf, sfxSemBuf] = await Promise.all([
    readOptionalBuffer(path.join(generatedDir, 'face_emotions.json')),
    readOptionalBuffer(path.join(generatedDir, 'background_semantics.json')),
    readOptionalBuffer(path.join(generatedDir, 'bgm_semantics.json')),
    readOptionalBuffer(path.join(generatedDir, 'generic_npc_semantics.json')),
    readOptionalBuffer(path.join(generatedDir, 'sfx_semantics.json')),
  ]);
  const worldbookMapBuf = mergedWorldbookMapBuf ?? (await buildMergedWorldbookMapBuffer());
  const faceEmotionsGzipB64 =
    faceBuf !== null ? gzipSync(faceBuf, { level: 9 }).toString('base64') : null;
  const backgroundSemanticsGzipB64 =
    bgSemBuf !== null ? gzipSync(bgSemBuf, { level: 9 }).toString('base64') : null;
  const bgmSemanticsGzipB64 =
    bgmSemBuf !== null ? gzipSync(bgmSemBuf, { level: 9 }).toString('base64') : null;
  const genericNpcSemanticsGzipB64 =
    genericNpcSemBuf !== null ? gzipSync(genericNpcSemBuf, { level: 9 }).toString('base64') : null;
  const sfxSemanticsGzipB64 =
    sfxSemBuf !== null ? gzipSync(sfxSemBuf, { level: 9 }).toString('base64') : null;
  const worldbookPortraitMapGzipB64 =
    worldbookMapBuf !== null ? gzipSync(worldbookMapBuf, { level: 9 }).toString('base64') : null;

  const bundlePath = path.join(distDir, 'tavernhelper', 'ark-story-player.bundle.js');
  await esbuild.build({
    entryPoints: [tavernHelperEntryFile],
    outfile: bundlePath,
    bundle: true,
    format: 'iife',
    globalName: 'ArkStoryPlayerTavernHelperBundle',
    platform: 'browser',
    target: 'es2022',
    jsx: 'automatic',
    jsxImportSource: 'preact',
    minify: true,
    sourcemap: false,
    charset: 'utf8',
    logLevel: 'silent',
    legalComments: 'none',
    plugins: [
      stripUnusedZodLocalesPlugin,
      createEmbeddedAssetsPlugin({
        inlineCss: minifiedCss,
        runtimeCatalogsGzipB64: runtimeGzipB64,
        faceEmotionsGzipB64,
        backgroundSemanticsGzipB64,
        bgmSemanticsGzipB64,
        genericNpcSemanticsGzipB64,
        sfxSemanticsGzipB64,
        worldbookPortraitMapGzipB64,
      }),
    ],
    define: {
      __ARK_VERSION__: JSON.stringify(version),
    },
  });

  const bundleContent = await readFile(bundlePath, 'utf8');
  const tavernHelperScript = {
    type: 'script',
    enabled: true,
    id: TAVERN_HELPER_SCRIPT_ID,
    name: `方舟剧情播放器 (Ark Story Player v${version})`,
    content: bundleContent,
    info:
      `SillyTavern 零侵入《明日方舟》视觉小说剧情播放器 v${version}（酒馆助手单体自包含版）。` +
      '内置样式与压缩运行目录，自动穿透同源 iframe 挂载到酒馆主页面；卸载或重载脚本自动清理无残留。' +
      '启用后可点击输入栏「Ark播放器」按钮或最新角色回复底部快捷栏开启全屏剧场；设置抽屉含「AI 导演配置」与「运行诊断」实时日志。',
    button: {
      enabled: true,
      buttons: [
        {
          name: 'Ark播放器',
          visible: true,
        },
      ],
    },
    data: {},
    export_with: {
      data: false,
      button: true,
    },
  };

  const jsonPath = path.join(distDir, 'tavernhelper', TAVERN_HELPER_FILENAME);
  const jsonRaw = `${JSON.stringify(tavernHelperScript, null, 2)}\n`;
  await writeFile(jsonPath, jsonRaw, 'utf8');
  return {
    jsonPath,
    tavernHelperBuf: Buffer.from(jsonRaw, 'utf8'),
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

  // 旁路热插拔文件：若已落盘则自动随 dist/ 复制，缺失静默跳过零报错（含 §17 sfx_semantics / §18 worldbook_portrait_map + 用户覆写合流）
  const optionalSidecarFiles = [
    'face_emotions.json',
    'background_semantics.json',
    'bgm_semantics.json',
    'generic_npc_semantics.json',
    'sfx_semantics.json',
  ];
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
  const mergedWorldbookMapBuf = await buildMergedWorldbookMapBuffer();
  if (mergedWorldbookMapBuf !== null) {
    await writeFile(path.join(distDir, 'worldbook_portrait_map.json'), mergedWorldbookMapBuf);
    copiedOptional.push('worldbook_portrait_map.json');
  }

  const { tavernHelperBuf } = await buildTavernHelperSelfContained(
    version,
    runtimeJson,
    mergedWorldbookMapBuf,
  );

  const tavernHelperSha256 = createHash('sha256').update(tavernHelperBuf).digest('hex');
  let changelogEntries = [];
  try {
    const changelogMd = await readFile(changelogFile, 'utf8');
    changelogEntries = extractChangelogSection(changelogMd, version).entries;
  } catch {
    // docs/CHANGELOGS.md 缺失时静默回退空数组
  }
  const versionMeta = {
    schemaVersion: 1,
    version,
    releasedAt: new Date().toISOString(),
    repo: REPO_SLUG,
    releaseBranch: RELEASE_BRANCH,
    releaseUrl: `https://github.com/${REPO_SLUG}/releases/tag/v${version}`,
    tavernHelperFilename: TAVERN_HELPER_FILENAME,
    tavernHelperSha256,
    tavernHelperBytes: tavernHelperBuf.byteLength,
    changelog: changelogEntries,
  };
  await writeFile(
    path.join(distDir, 'version.json'),
    `${JSON.stringify(versionMeta, null, 2)}\n`,
    'utf8',
  );

  if (extDir.length > 0) {
    await mkdir(extDir, { recursive: true });
    await copyFile(path.join(distDir, 'index.js'), path.join(extDir, 'index.js'));
    await copyFile(path.join(distDir, 'style.css'), path.join(extDir, 'style.css'));
    await copyFile(
      path.join(distDir, 'runtime-catalogs.json'),
      path.join(extDir, 'runtime-catalogs.json'),
    );
    await copyFile(path.join(distDir, 'version.json'), path.join(extDir, 'version.json'));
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

/** 构建产物断言：版本一致、无 Node 专属依赖、精简目录与酒馆助手单体导入包完整。 */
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

  const thBundle = await readFile(
    path.join(distDir, 'tavernhelper', 'ark-story-player.bundle.js'),
    'utf8',
  );
  assert(!thBundle.includes('node:fs'), 'ark-story-player.bundle.js 不应包含 node:fs');
  assert(
    thBundle.includes('ark-story-player-style'),
    'ark-story-player.bundle.js 应包含内嵌样式穿透逻辑',
  );

  const thJsonRaw = await readFile(
    path.join(distDir, 'tavernhelper', TAVERN_HELPER_FILENAME),
    'utf8',
  );
  const thJson = JSON.parse(thJsonRaw);
  assert(thJson.type === 'script', 'tavernhelper.json type 必须为 "script"');
  assert(thJson.enabled === true, 'tavernhelper.json enabled 必须为 true');
  assert(typeof thJson.id === 'string' && thJson.id.length > 0, 'tavernhelper.json 缺少 id');
  assert(
    typeof thJson.content === 'string' && thJson.content === thBundle,
    'tavernhelper.json content 必须与 ark-story-player.bundle.js 一致',
  );

  const versionJsonRaw = await readFile(path.join(distDir, 'version.json'), 'utf8');
  const versionMeta = JSON.parse(versionJsonRaw);
  assert(versionMeta.schemaVersion === 1, 'dist/version.json schemaVersion 必须为 1');
  assert(
    versionMeta.version === version,
    `dist/version.json 版本 ${versionMeta.version} 与 package.json ${version} 不一致`,
  );
  assert(
    typeof versionMeta.tavernHelperSha256 === 'string' &&
      /^[0-9a-f]{64}$/u.test(versionMeta.tavernHelperSha256),
    'dist/version.json 缺少合法 64 位小写 SHA-256 摘要',
  );
  assert(
    versionMeta.tavernHelperBytes === Buffer.byteLength(thJsonRaw, 'utf8'),
    'dist/version.json tavernHelperBytes 与实际文件字节数不一致',
  );
  assert(Array.isArray(versionMeta.changelog), 'dist/version.json changelog 必须为数组');

  console.log(
    `[ark] verify ok: version=${version} index.js=${Math.round(iife.length / 1024)}KB runtime-catalogs=${Math.round(runtimeRaw.length / 1024)}KB th-bundle=${Math.round(thBundle.length / 1024)}KB th-json=${Math.round(thJsonRaw.length / 1024)}KB version.json=ok`,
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
  if (skipPromptDump) {
    console.log('[ark] prompt preview skipped (CI / --no-prompt-dump)');
  } else {
    try {
      const dumpUrl = pathToFileURL(path.join(rootDir, 'scripts', 'dump-director-prompt.mjs')).href;
      const { generateDirectorPromptPreview } = await import(dumpUrl);
      const { summary } = await generateDirectorPromptPreview();
      console.log(
        `[ark] prompt preview ok -> reference/prompt_preview/director_prompt_preview.txt (d0=${summary.d0.totalWithToolsTokens} tok, full=${summary.full.totalWithToolsTokens} tok, deduped=${summary.catalogStats.dedupedDuplicatePacks}, bgs=${summary.catalogStats.semanticTaggedBackgrounds}/${summary.catalogStats.sceneBackgrounds})`,
      );
    } catch (error) {
      console.warn(
        `[ark] prompt preview skipped: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }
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
    ...buildOptions(path.join(distDir, 'index.js'), 'iife', version, [plugin]),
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
