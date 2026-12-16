/**
 * 正式 Catalog 资源解析适配器（发版侧只读，无宿主写入副作用）：
 * - 优先走可选 `localOverride`（如本地代理或用户自备镜像包）；
 * - 缺失时按 `data/generated/*_catalog.json` 的条目 `online` 与 `onlineRules` 模板自动回退 PRTS Wiki 线上资源；
 * - 未注册条目按 PRTS 官方标准静态路由兜底，确保新章素材开箱可播。
 */

import {
  isCustomPortraitUrl,
  normalizeCustomPortraitUrl,
} from '../core/compile/annotation-normalize';
import type {
  BackgroundCatalogFile,
  BgmCatalogFile,
  CgCatalogFile,
  PortraitLayoutsFile,
  SfxCatalogFile,
} from '../core/data/catalogs';
import type { AssetKind, AssetResolver } from '../ui/asset-loader';

export interface CatalogAssetResolverSources {
  readonly backgrounds?: BackgroundCatalogFile;
  readonly cgs?: CgCatalogFile;
  readonly bgm?: BgmCatalogFile;
  readonly sfx?: SfxCatalogFile;
  readonly portraitLayouts?: PortraitLayoutsFile;
  readonly storyVariables?: Readonly<Record<string, string>>;
  readonly localOverride?: AssetResolver;
  /** 是否允许未在 catalog 中命中的 ID 按默认 PRTS 模板拼接兜底 URL（默认 true）。 */
  readonly allowPrtsTemplateFallback?: boolean;
}

const DEFAULT_PRTS_ORIGIN = 'https://torappu.prts.wiki/assets';

function lookupCI<T>(record: Readonly<Record<string, T>> | undefined, key: string): T | undefined {
  if (record === undefined) {
    return undefined;
  }
  if (Object.hasOwn(record, key)) {
    return record[key];
  }
  const lower = key.toLowerCase();
  for (const [k, v] of Object.entries(record)) {
    if (k.toLowerCase() === lower) {
      return v;
    }
  }
  return undefined;
}

function encodeSegmentIfNeeded(segment: string): string {
  return /%[0-9a-fA-F]{2}/u.test(segment)
    ? segment.replace(/#/gu, '%23')
    : encodeURIComponent(segment);
}

/**
 * 纠正 PRTS 大小写敏感立绘目录名：
 * `portrait_layouts.json` 中部分包的 `onlineBase` 目录段被统一转成了小写（如 `char_259_jessica_1/`），
 * 而 PRTS CDN 实际路径与 `bodySprite` 前缀大小写一致（如 `char_259_Jessica_1/`、`avg_502_Yato_1/`、`char_264_Mountain_1/`）。
 */
export function restorePrtsPortraitDirCasing(
  onlinePack: string,
  bodySprite: string | null | undefined,
  sprites?: ReadonlyArray<{ readonly name: string; readonly onlineName?: string | null }>,
): string {
  const trimmed = onlinePack.replace(/\/+$/u, '');
  const lastSlash = trimmed.lastIndexOf('/');
  const dirSeg = lastSlash >= 0 ? trimmed.slice(lastSlash + 1) : trimmed;
  if (dirSeg.length === 0) {
    return onlinePack;
  }
  const dirLower = dirSeg.toLowerCase();
  const tryCandidate = (raw: string | null | undefined): string | null => {
    if (typeof raw !== 'string' || raw.length < dirSeg.length) {
      return null;
    }
    const clean = raw.replace(/^\/+/u, '').replace(/\.png$/iu, '');
    if (clean.toLowerCase().startsWith(dirLower)) {
      const canonicalDir = clean.slice(0, dirSeg.length);
      if (canonicalDir !== dirSeg) {
        return lastSlash >= 0 ? `${trimmed.slice(0, lastSlash + 1)}${canonicalDir}` : canonicalDir;
      }
      return onlinePack;
    }
    return null;
  };

  const fromBody = tryCandidate(bodySprite);
  if (fromBody !== null) {
    return fromBody;
  }
  if (sprites !== undefined) {
    for (const item of sprites) {
      const fromName = tryCandidate(item.name);
      if (fromName !== null) {
        return fromName;
      }
      if (typeof item.onlineName === 'string' && item.onlineName.length > 0) {
        let decoded = item.onlineName;
        try {
          decoded = decodeURIComponent(item.onlineName);
        } catch {
          // 保留原串继续匹配
        }
        const fromOnline = tryCandidate(decoded) ?? tryCandidate(item.onlineName);
        if (fromOnline !== null) {
          return fromOnline;
        }
      }
    }
  }
  return onlinePack;
}

function encodePathSegments(raw: string): string {
  return raw
    .split('/')
    .map((part) => encodeSegmentIfNeeded(part))
    .join('/');
}

function resolveTemplate(template: string, params: Readonly<Record<string, string>>): string {
  return template.replace(/\{([a-zA-Z0-9_]+)\}/gu, (_full, key: string) => {
    const val = params[key];
    return val === undefined ? '' : encodePathSegments(val);
  });
}

function resolveAudioFromVariable(expanded: string, ruleTemplate?: string): string {
  const normalized = expanded.trim().replace(/\\/gu, '/').toLowerCase();
  const stripped = normalized.replace(/^sound_beta_2\//u, '');
  if (ruleTemplate?.includes('{resource}')) {
    return resolveTemplate(ruleTemplate, { resource: stripped });
  }
  return `${DEFAULT_PRTS_ORIGIN}/audio/${encodePathSegments(stripped)}.mp3`;
}

/** 创建支持「本地优先 → Catalog online/onlineRules → PRTS 标准路由」的只读资源解析器。 */
export function createCatalogAssetResolver(sources: CatalogAssetResolverSources): AssetResolver {
  const allowFallback = sources.allowPrtsTemplateFallback ?? true;

  function resolveOnline(logicalId: string, kind: AssetKind): string | null {
    const trimmed = logicalId.trim();
    if (trimmed.length === 0) {
      return null;
    }
    if (isCustomPortraitUrl(trimmed)) {
      return normalizeCustomPortraitUrl(trimmed);
    }

    if (kind === 'background') {
      const entry = lookupCI(sources.backgrounds?.backgrounds, trimmed);
      if (typeof entry?.online === 'string' && entry.online.length > 0) {
        return entry.online;
      }
      if (!allowFallback) {
        return null;
      }
      const tpl =
        sources.backgrounds?.onlineRules?.template ??
        `${DEFAULT_PRTS_ORIGIN}/avg/background/{id}.png`;
      return resolveTemplate(tpl, { id: trimmed.toLowerCase() });
    }

    if (kind === 'cg') {
      const entry = lookupCI(sources.cgs?.cgs, trimmed);
      if (typeof entry?.online === 'string' && entry.online.length > 0) {
        return entry.online;
      }
      if (!allowFallback) {
        return null;
      }
      const tpl =
        sources.cgs?.onlineRules?.template ?? `${DEFAULT_PRTS_ORIGIN}/avg/images/{id}.png`;
      return resolveTemplate(tpl, { id: trimmed.toLowerCase() });
    }

    if (kind === 'item') {
      if (!allowFallback) {
        return null;
      }
      return `${DEFAULT_PRTS_ORIGIN}/avg/items/${encodePathSegments(trimmed.toLowerCase())}.png`;
    }

    if (kind === 'portrait') {
      const slash = trimmed.indexOf('/');
      if (slash <= 0 || slash === trimmed.length - 1) {
        return null;
      }
      const rawPackId = trimmed.slice(0, slash);
      const packId = rawPackId.replace(/@g\d+$/iu, '');
      const spriteName = trimmed.slice(slash + 1);
      const pack = lookupCI(sources.portraitLayouts?.portraits, packId);
      const sprite = pack?.sprites.find(
        (item) => item.name.toLowerCase() === spriteName.toLowerCase(),
      );
      const rawOnlinePack = pack?.onlineBase ?? packId.toLowerCase();
      const onlinePack = restorePrtsPortraitDirCasing(
        rawOnlinePack,
        pack?.bodySprite,
        pack?.sprites,
      );
      const onlineName = sprite?.onlineName ?? sprite?.name ?? spriteName;
      if (!allowFallback && pack === undefined) {
        return null;
      }
      // portrait_layouts.json 中 onlineBase 常为完整 URL 前缀（如 https://torappu.prts.wiki/assets/avg/characters/avg_003_kalts_1/），
      // 须直接拼接已编码或待编码文件名，严禁再次套入 {pack} 模板造成双重域名与双重 %2524 编码。
      if (/^https?:\/\//iu.test(onlinePack)) {
        const base = onlinePack.replace(/\/+$/u, '');
        const cleanName = onlineName.replace(/^\/+/u, '').replace(/\.png$/iu, '');
        return `${base}/${encodePathSegments(cleanName)}.png`;
      }
      const tpl =
        sources.portraitLayouts?.onlineRules?.portraitTemplate ??
        `${DEFAULT_PRTS_ORIGIN}/avg/characters/{pack}/{name}.png`;
      return resolveTemplate(tpl, {
        pack: onlinePack.replace(/^\/+|\/+$/gu, ''),
        name: onlineName.replace(/^\/+/u, '').replace(/\.png$/iu, ''),
      });
    }

    if (kind === 'avatar') {
      const cleaned = trimmed.replace(/^\$/u, '');
      const expanded = lookupCI(sources.storyVariables, cleaned) ?? cleaned;
      if (!allowFallback) {
        return null;
      }
      return `${DEFAULT_PRTS_ORIGIN}/avg/avatars/${encodePathSegments(expanded.toLowerCase())}.png`;
    }

    if (kind === 'bgm') {
      const cleaned = trimmed.replace(/^\$/u, '');
      const expanded = lookupCI(sources.storyVariables, cleaned);
      const roleHint: 'intro' | 'loop' | null =
        /_intro$/iu.test(cleaned) || (expanded !== undefined && /_intro$/iu.test(expanded))
          ? 'intro'
          : /_loop$/iu.test(cleaned) || (expanded !== undefined && /_loop$/iu.test(expanded))
            ? 'loop'
            : null;
      const baseStem = (expanded ?? cleaned)
        .replace(/\\/gu, '/')
        .split('/')
        .pop()
        ?.replace(/_(intro|loop)$/iu, '');
      const candidates = [
        cleaned,
        cleaned.replace(/_(intro|loop)$/iu, ''),
        ...(baseStem === undefined
          ? []
          : [baseStem, baseStem.replace(/^m_(?:dia|avg|bat|sys)_/iu, '')]),
      ];
      for (const cand of candidates) {
        const entry = lookupCI(sources.bgm?.bgm, cand);
        if (entry?.online !== undefined && entry.online !== null) {
          const url =
            roleHint === 'intro'
              ? (entry.online.intro ?? entry.online.single ?? entry.online.loop)
              : roleHint === 'loop'
                ? (entry.online.loop ?? entry.online.single ?? entry.online.intro)
                : (entry.online.loop ?? entry.online.single ?? entry.online.intro);
          if (typeof url === 'string' && url.length > 0) {
            return url;
          }
        }
      }
      if (expanded !== undefined) {
        return resolveAudioFromVariable(expanded, sources.bgm?.onlineRules?.bgm);
      }
      return null;
    }

    if (kind === 'sfx') {
      const cleaned = trimmed.replace(/^\$/u, '');
      const expanded = lookupCI(sources.storyVariables, cleaned);
      const baseStem = (expanded ?? cleaned).replace(/\\/gu, '/').split('/').pop();
      const candidates = [cleaned, ...(baseStem === undefined ? [] : [baseStem])];
      for (const cand of candidates) {
        const entry = lookupCI(sources.sfx?.sfx, cand);
        if (entry?.online !== undefined && entry.online !== null) {
          const url = entry.online.single ?? entry.online.loop ?? entry.online.intro;
          if (typeof url === 'string' && url.length > 0) {
            return url;
          }
        }
      }
      if (expanded !== undefined) {
        return resolveAudioFromVariable(expanded, sources.sfx?.onlineRules?.sfx);
      }
      return null;
    }

    return null;
  }

  return {
    resolve(logicalId, kind) {
      if (sources.localOverride !== undefined) {
        const localUrl = sources.localOverride.resolve(logicalId, kind);
        if (localUrl !== null) {
          return localUrl;
        }
      }
      return resolveOnline(logicalId, kind);
    },
  };
}
