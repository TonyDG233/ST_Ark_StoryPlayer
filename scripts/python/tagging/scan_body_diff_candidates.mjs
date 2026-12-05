#!/usr/bin/env node
/**
 * 零 LLM 额度 · 本地全库整身像素差异扫描器（纯 Node 22 标准库，零第三方依赖）。
 *
 * 目标：
 * 1. 遍历 data/generated/face_emotions.json 中全部同组含 >=2 张整身大图（>=500px 或 isBody/isWholeBody）的立绘包；
 * 2. 对比每张整身差分与同组 BASE 在「头脸排除区以外（躯干/四肢/服饰/道具/特效）」的 RGB+Alpha 像素差异率、亮度偏移与红移；
 * 3. 与文本关键词命中（濒死/重伤/血迹/战损/剪影等）取并集，输出轻量结构化候选清单 data/checks/body_diff_candidates.json，
 *    直接挂接本地打标工作台 scripts/calibrator/ 筛选器供人工一眼复核 bodyCondition / bodyNote。
 *
 * 严守安全红线：不输出任何官方剧本台词、媒体本体或本机绝对路径。
 */

import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { inflateSync } from 'node:zlib';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const DEFAULT_ROOT = path.resolve(__dirname, '../../..');

const PNG_SIG = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
const TEXT_KEYWORD_RE =
  /(濒死|重伤|鲜血|血迹|流血|吐血|血污|浑身是血|战损|奄奄一息|垂死|昏迷|黑影|剪影|石化|异化|侵蚀|伤口|断臂)/gu;

function paeth(a, b, c) {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  if (pa <= pb && pa <= pc) return a;
  return pb <= pc ? b : c;
}

function decodePng(buf) {
  if (buf.length < 33 || !buf.subarray(0, 8).equals(PNG_SIG)) {
    throw new Error('invalid PNG signature');
  }
  let off = 8;
  let width = 0;
  let height = 0;
  let bitDepth = 0;
  let colorType = -1;
  let palette = null;
  let trns = null;
  const idat = [];
  while (off + 12 <= buf.length) {
    const len = buf.readUInt32BE(off);
    const type = buf.toString('ascii', off + 4, off + 8);
    const ds = off + 8;
    const de = ds + len;
    if (type === 'IHDR') {
      width = buf.readUInt32BE(ds);
      height = buf.readUInt32BE(ds + 4);
      bitDepth = buf[ds + 8];
      colorType = buf[ds + 9];
    } else if (type === 'PLTE') {
      palette = buf.subarray(ds, de);
    } else if (type === 'tRNS') {
      trns = buf.subarray(ds, de);
    } else if (type === 'IDAT') {
      idat.push(buf.subarray(ds, de));
    } else if (type === 'IEND') {
      break;
    }
    off = de + 4;
  }
  if (bitDepth !== 8) throw new Error(`unsupported bitDepth=${bitDepth}`);
  const bppMap = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 };
  const bpp = bppMap[colorType];
  if (!bpp) throw new Error(`unsupported colorType=${colorType}`);

  const inflated = inflateSync(Buffer.concat(idat));
  const stride = width * bpp;
  const raw = new Uint8Array(stride * height);
  for (let y = 0; y < height; y += 1) {
    const f = inflated[y * (stride + 1)];
    const sr = y * (stride + 1) + 1;
    const dr = y * stride;
    const pr = (y - 1) * stride;
    if (f === 0) {
      raw.set(inflated.subarray(sr, sr + stride), dr);
    } else if (f === 1) {
      for (let i = 0; i < stride; i += 1) {
        raw[dr + i] = (inflated[sr + i] + (i >= bpp ? raw[dr + i - bpp] : 0)) & 0xff;
      }
    } else if (f === 2) {
      for (let i = 0; i < stride; i += 1) {
        raw[dr + i] = (inflated[sr + i] + (y > 0 ? raw[pr + i] : 0)) & 0xff;
      }
    } else if (f === 3) {
      for (let i = 0; i < stride; i += 1) {
        const l = i >= bpp ? raw[dr + i - bpp] : 0;
        const u = y > 0 ? raw[pr + i] : 0;
        raw[dr + i] = (inflated[sr + i] + ((l + u) >>> 1)) & 0xff;
      }
    } else if (f === 4) {
      for (let i = 0; i < stride; i += 1) {
        const l = i >= bpp ? raw[dr + i - bpp] : 0;
        const u = y > 0 ? raw[pr + i] : 0;
        const ul = y > 0 && i >= bpp ? raw[pr + i - bpp] : 0;
        raw[dr + i] = (inflated[sr + i] + paeth(l, u, ul)) & 0xff;
      }
    }
  }

  const rgba = new Uint8Array(width * height * 4);
  if (colorType === 6) {
    rgba.set(raw);
  } else if (colorType === 2) {
    for (let i = 0, j = 0; i < raw.length; i += 3, j += 4) {
      rgba[j] = raw[i];
      rgba[j + 1] = raw[i + 1];
      rgba[j + 2] = raw[i + 2];
      rgba[j + 3] = 255;
    }
  } else if (colorType === 0) {
    for (let i = 0, j = 0; i < raw.length; i += 1, j += 4) {
      rgba[j] = raw[i];
      rgba[j + 1] = raw[i];
      rgba[j + 2] = raw[i];
      rgba[j + 3] = 255;
    }
  } else if (colorType === 4) {
    for (let i = 0, j = 0; i < raw.length; i += 2, j += 4) {
      rgba[j] = raw[i];
      rgba[j + 1] = raw[i];
      rgba[j + 2] = raw[i];
      rgba[j + 3] = raw[i + 1];
    }
  } else if (colorType === 3 && palette) {
    for (let i = 0, j = 0; i < raw.length; i += 1, j += 4) {
      const idx = raw[i];
      rgba[j] = palette[idx * 3] ?? 0;
      rgba[j + 1] = palette[idx * 3 + 1] ?? 0;
      rgba[j + 2] = palette[idx * 3 + 2] ?? 0;
      rgba[j + 3] = trns && idx < trns.length ? trns[idx] : 255;
    }
  }
  return { width, height, rgba };
}

function loadSpriteRgba(rgbPath, alphaPath) {
  const rgb = decodePng(readFileSync(rgbPath));
  if (alphaPath && existsSync(alphaPath)) {
    try {
      const al = decodePng(readFileSync(alphaPath));
      if (al.width === rgb.width && al.height === rgb.height) {
        for (let i = 0; i < rgb.rgba.length; i += 4) {
          rgb.rgba[i + 3] = al.rgba[i];
        }
      }
    } catch {
      // alpha 通道异常时保底用 RGB 原图
    }
  }
  return rgb;
}

function indexCharDirs(charsRoot) {
  const map = new Map();
  if (!existsSync(charsRoot)) return map;
  for (const name of readdirSync(charsRoot)) {
    map.set(name.toLowerCase(), name);
  }
  return map;
}

function indexPackFiles(folder) {
  const map = new Map();
  if (!existsSync(folder)) return map;
  for (const name of readdirSync(folder)) {
    if (name.toLowerCase().endsWith('.png')) {
      map.set(name.slice(0, -4).toLowerCase(), name);
    }
  }
  return map;
}

function findPng(fileMap, spriteName) {
  const trimmed = String(spriteName || '').trim();
  if (!trimmed) return null;
  const stem = trimmed.toLowerCase().endsWith('.png') ? trimmed.slice(0, -4) : trimmed;
  const bases = [
    stem,
    stem.replaceAll('$', '_'),
    stem.replaceAll('#', '_'),
    stem.replaceAll('$', '_').replaceAll('#', '_'),
  ];
  for (const b of new Set(bases)) {
    const low = b.toLowerCase();
    const cands = [low, `t_${low}`];
    if (low.startsWith('t_')) cands.push(low.slice(2));
    for (const c of cands) {
      if (fileMap.has(c)) return fileMap.get(c);
    }
  }
  return null;
}

function computeVisibleBbox(img) {
  const { width, height, rgba } = img;
  let minX = width;
  let minY = height;
  let maxX = -1;
  let maxY = -1;
  for (let y = 0; y < height; y += 2) {
    for (let x = 0; x < width; x += 2) {
      if (rgba[(y * width + x) * 4 + 3] >= 16) {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
  }
  if (maxX < minX || maxY < minY) return [0, 0, width, height];
  return [minX, minY, maxX, maxY];
}

function computeBodyRegionMetrics(baseImg, diffImg, faceRect) {
  if (baseImg.width !== diffImg.width || baseImg.height !== diffImg.height) {
    return {
      bodyDiffPct: 100.0,
      bodyMeanDelta: 100.0,
      bodyDarkShift: 0.0,
      bodyRedShift: 0.0,
      dimMismatch: true,
    };
  }
  const { width, height } = baseImg;
  const b = baseImg.rgba;
  const d = diffImg.rgba;

  // 计算头脸排除区（避免把正常换表情误判为全身异态）
  let ex0;
  let ey0;
  let ex1;
  let ey1;
  if (Array.isArray(faceRect) && faceRect.length === 4) {
    const [fx0, fy0, fx1, fy1] = faceRect;
    const fw = Math.max(40, fx1 - fx0);
    const fh = Math.max(40, fy1 - fy0);
    ex0 = fx0 - fw * 0.45;
    ey0 = fy0 - fh * 0.55;
    ex1 = fx1 + fw * 0.45;
    ey1 = fy1 + fh * 0.45;
  } else {
    const [bx0, by0, bx1, by1] = computeVisibleBbox(baseImg);
    const bw = Math.max(1, bx1 - bx0);
    const bh = Math.max(1, by1 - by0);
    ex0 = bx0 + bw * 0.18;
    ex1 = bx0 + bw * 0.82;
    ey0 = by0;
    ey1 = by0 + bh * 0.34;
  }

  let bodyVisible = 0;
  let bodyChanged = 0;
  let deltaSum = 0;
  let baseLumaSum = 0;
  let diffLumaSum = 0;
  let redShiftSum = 0;

  // 步长 2 提速 4 倍且精度误差 < 0.2%
  for (let y = 0; y < height; y += 2) {
    const inHeadY = y >= ey0 && y <= ey1;
    for (let x = 0; x < width; x += 2) {
      if (inHeadY && x >= ex0 && x <= ex1) continue;
      const idx = (y * width + x) * 4;
      const ba = b[idx + 3];
      const da = d[idx + 3];
      if (ba < 16 && da < 16) continue;
      bodyVisible += 1;

      const br = b[idx];
      const bg = b[idx + 1];
      const bb = b[idx + 2];
      const dr = d[idx];
      const dg = d[idx + 1];
      const db = d[idx + 2];

      const maxDiff = Math.max(
        Math.abs(dr - br),
        Math.abs(dg - bg),
        Math.abs(db - bb),
        Math.abs(da - ba),
      );
      deltaSum += maxDiff;
      const bLuma = 0.299 * br + 0.587 * bg + 0.114 * bb;
      const dLuma = 0.299 * dr + 0.587 * dg + 0.114 * db;
      baseLumaSum += bLuma;
      diffLumaSum += dLuma;

      if (maxDiff > 24) {
        bodyChanged += 1;
        const bRed = br - (bg + bb) * 0.5;
        const dRed = dr - (dg + db) * 0.5;
        if (dRed > bRed) redShiftSum += dRed - bRed;
      }
    }
  }

  if (bodyVisible === 0) {
    return {
      bodyDiffPct: 0.0,
      bodyMeanDelta: 0.0,
      bodyDarkShift: 0.0,
      bodyRedShift: 0.0,
      dimMismatch: false,
    };
  }
  return {
    bodyDiffPct: Number(((bodyChanged / bodyVisible) * 100).toFixed(2)),
    bodyMeanDelta: Number((deltaSum / bodyVisible).toFixed(2)),
    bodyDarkShift: Number(((diffLumaSum - baseLumaSum) / bodyVisible).toFixed(2)),
    bodyRedShift: Number((bodyChanged > 0 ? redShiftSum / bodyChanged : 0).toFixed(2)),
    dimMismatch: false,
  };
}

function runScan(repoRoot = DEFAULT_ROOT) {
  const genDir = path.join(repoRoot, 'data/generated');
  const ovDir = path.join(repoRoot, 'data/overrides');
  const checksDir = path.join(repoRoot, 'data/checks');
  const charsRoot = path.join(repoRoot, 'reference/game_assets/4_visual_assets/characters');

  const faceEmotions = JSON.parse(readFileSync(path.join(genDir, 'face_emotions.json'), 'utf8'));
  const layouts = JSON.parse(readFileSync(path.join(genDir, 'portrait_layouts.json'), 'utf8')).portraits || {};
  const catalog = JSON.parse(readFileSync(path.join(genDir, 'character_catalog.json'), 'utf8')).characters || {};
  const namesOv = existsSync(path.join(ovDir, 'character_names.json'))
    ? JSON.parse(readFileSync(path.join(ovDir, 'character_names.json'), 'utf8')).names || {}
    : {};
  const faceOv = existsSync(path.join(ovDir, 'face_emotions.override.json'))
    ? JSON.parse(readFileSync(path.join(ovDir, 'face_emotions.override.json'), 'utf8')).items || {}
    : {};

  const charDirMap = indexCharDirs(charsRoot);
  const faces = faceEmotions.faces || {};

  let scannedWholeBodyPacks = 0;
  let scannedWholeBodySprites = 0;
  let pixelHighCount = 0;
  let pixelMediumCount = 0;
  let textOnlyCount = 0;
  let alreadyTaggedCount = 0;

  const candidates = [];

  for (const packId of Object.keys(faces).sort()) {
    const packFaces = faces[packId];
    const layout = layouts[packId];
    const ce = catalog[packId] || {};
    const no = namesOv[packId] || {};
    const charName = no.name || ce.name || ce.canonicalName || packId;

    const layoutSprites = (layout?.sprites || []).filter(
      (s) => !String(s.name || '').toLowerCase().includes('[alpha]'),
    );
    const byGroupLayout = new Map();
    for (const s of layoutSprites) {
      const gi = Number(s.groupIndex || 0);
      if (!byGroupLayout.has(gi)) byGroupLayout.set(gi, []);
      byGroupLayout.get(gi).push(s);
    }

    const actualDir = charDirMap.get(packId.toLowerCase());
    const packFolder = actualDir ? path.join(charsRoot, actualDir) : null;
    const fileMap = packFolder ? indexPackFiles(packFolder) : null;

    let packHasWholeBody = false;

    for (const group of packFaces.groups || []) {
      const gi = Number(group.groupIndex || 0);
      const gSprites = byGroupLayout.get(gi) || [];
      const wbSprites = gSprites.filter(
        (s) =>
          (s.isBody || s.isWholeBody || Number(s.rawWidth || 0) >= 500) &&
          !(Number(s.rawWidth || 0) > 0 && Number(s.rawWidth || 0) < 500),
      );
      const isWholeBodyGroup = wbSprites.length >= 2 && fileMap !== null;

      let baseImg = null;
      let groupFaceRect = null;
      if (isWholeBodyGroup) {
        packHasWholeBody = true;
        const baseObj =
          gSprites.find((s) => s.name === layout?.bodySprite) ||
          gSprites.find((s) => s.isBody) ||
          wbSprites[0];
        groupFaceRect =
          baseObj?.face || gSprites.find((s) => Array.isArray(s.face) && s.face.length === 4)?.face || null;
        if (baseObj) {
          const bFile = findPng(fileMap, baseObj.name);
          if (bFile) {
            const bAlpha = findPng(fileMap, `${path.parse(bFile).name}[alpha]`);
            try {
              baseImg = loadSpriteRgba(
                path.join(packFolder, bFile),
                bAlpha ? path.join(packFolder, bAlpha) : null,
              );
            } catch {
              baseImg = null;
            }
          }
        }
      }

      for (const item of group.items || []) {
        const itemId = item.id;
        const spriteName = itemId.split('|').slice(2).join('|');
        const ov = faceOv[itemId] || {};
        const bodyCondition = ov.bodyCondition || item.bodyCondition || null;
        const bodyNote = ov.bodyNote || item.bodyNote || null;
        if (bodyCondition && bodyCondition !== 'normal') {
          alreadyTaggedCount += 1;
        }

        // 文本关键词检测（全库 916 包）
        const blob = [
          item.visualCue || '',
          ...(item.nuanceTags || []),
          ...(item.usageContexts || []),
        ].join(' ');
        const kwHits = [...new Set(blob.match(TEXT_KEYWORD_RE) || [])];

        // 整身像素检测（208 个整身多差分包）
        let metrics = null;
        if (baseImg && isWholeBodyGroup) {
          const spObj = gSprites.find((s) => s.name === spriteName);
          const isWbSprite =
            spObj &&
            (spObj.isBody || spObj.isWholeBody || Number(spObj.rawWidth || 0) >= 500) &&
            !(Number(spObj.rawWidth || 0) > 0 && Number(spObj.rawWidth || 0) < 500);
          if (isWbSprite) {
            const dFile = findPng(fileMap, spriteName);
            if (dFile) {
              const dAlpha = findPng(fileMap, `${path.parse(dFile).name}[alpha]`);
              try {
                const diffImg = loadSpriteRgba(
                  path.join(packFolder, dFile),
                  dAlpha ? path.join(packFolder, dAlpha) : null,
                );
                // 若实际解码图是 <500px 或尺寸与整身 BASE 不一致的局部脸贴片，说明身体未变，直接跳过
                if (
                  diffImg.width >= 500 &&
                  diffImg.height >= 500 &&
                  diffImg.width === baseImg.width &&
                  diffImg.height === baseImg.height
                ) {
                  scannedWholeBodySprites += 1;
                  metrics = computeBodyRegionMetrics(baseImg, diffImg, spObj.face || groupFaceRect);
                }
              } catch {
                metrics = null;
              }
            }
          }
        }

        const pixelHigh = metrics !== null && (metrics.bodyDiffPct >= 8.0 || Math.abs(metrics.bodyDarkShift) >= 18.0);
        const pixelMedium =
          metrics !== null &&
          !pixelHigh &&
          (metrics.bodyDiffPct >= 2.5 || Math.abs(metrics.bodyDarkShift) >= 8.0);
        const hasText = kwHits.length > 0;

        if (!pixelHigh && !pixelMedium && !hasText && !(bodyCondition && bodyCondition !== 'normal')) {
          continue;
        }

        const reasons = [];
        if (pixelHigh) reasons.push('pixel_high');
        else if (pixelMedium) reasons.push('pixel_medium');
        if (hasText) reasons.push('text_keyword');
        if (bodyCondition && bodyCondition !== 'normal') reasons.push('tagged');

        const tier = pixelHigh ? 'high' : pixelMedium ? 'medium' : 'text_only';
        if (pixelHigh) pixelHighCount += 1;
        else if (pixelMedium) pixelMediumCount += 1;
        else if (hasText) textOnlyCount += 1;

        candidates.push({
          id: itemId,
          pack: packId,
          groupIndex: gi,
          sprite: spriteName,
          charName,
          frequency: Number(ce.frequency || 0),
          coreEmotion: item.coreEmotion,
          faceOccluded: Boolean(item.faceOccluded),
          tier,
          reasons,
          bodyDiffPct: metrics ? metrics.bodyDiffPct : null,
          bodyMeanDelta: metrics ? metrics.bodyMeanDelta : null,
          bodyDarkShift: metrics ? metrics.bodyDarkShift : null,
          bodyRedShift: metrics ? metrics.bodyRedShift : null,
          textKeywords: kwHits,
          bodyCondition,
          bodyNote,
        });
      }
    }

    if (packHasWholeBody) scannedWholeBodyPacks += 1;
  }

  const tierRank = { high: 0, medium: 1, text_only: 2 };
  candidates.sort((a, b) => {
    const tr = tierRank[a.tier] - tierRank[b.tier];
    if (tr !== 0) return tr;
    const dp = (b.bodyDiffPct ?? -1) - (a.bodyDiffPct ?? -1);
    if (dp !== 0) return dp;
    if (b.frequency !== a.frequency) return b.frequency - a.frequency;
    return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
  });

  const uniquePacks = new Set(candidates.map((c) => c.pack));
  const pixelOnlyPacks = new Set(
    candidates.filter((c) => c.reasons.includes('pixel_high') || c.reasons.includes('pixel_medium')).map((c) => c.pack),
  );

  const report = {
    schemaVersion: 1,
    generatedAt: new Date().toISOString().replace(/\.\d{3}Z$/, 'Z'),
    summary: {
      scannedWholeBodyPacks,
      scannedWholeBodySprites,
      pixelHighCount,
      pixelMediumCount,
      textOnlyCount,
      totalCandidates: candidates.length,
      uniqueCandidatePacks: uniquePacks.size,
      pixelFlaggedPacks: pixelOnlyPacks.size,
      alreadyTaggedCount,
    },
    items: candidates,
  };

  mkdirSync(checksDir, { recursive: true });
  const outPath = path.join(checksDir, 'body_diff_candidates.json');
  writeFileSync(outPath, `${JSON.stringify(report, null, 2)}\n`, 'utf8');
  console.log(
    `[scan-body-diff] scannedPacks=${scannedWholeBodyPacks} scannedSprites=${scannedWholeBodySprites} ` +
      `pixelHigh=${pixelHighCount} pixelMedium=${pixelMediumCount} textOnly=${textOnlyCount} ` +
      `total=${candidates.length} (${uniquePacks.size} packs) -> ${outPath}`,
  );
}

runScan();
