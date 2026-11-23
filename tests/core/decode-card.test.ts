import { describe, expect, it } from 'vitest';
import { CardDecodeError, decodeCardFromTextChunks } from '../../src/core/card/decode-card';
import { makeSyntheticCard, makeTextChunks } from '../fixtures/build-synthetic-card';

describe('decodeCardFromTextChunks', () => {
  it('只有 chara chunk 时能解码', () => {
    const card = makeSyntheticCard();
    const decoded = decodeCardFromTextChunks(makeTextChunks(card, 'chara'));

    expect(decoded.keyword).toBe('chara');
    expect((decoded.raw as { data: { name: string } }).data.name).toBe('合成干员');
    expect(decoded.warnings).toEqual([]);
  });

  it('只有 ccv3 chunk 时能解码', () => {
    const card = makeSyntheticCard();
    const decoded = decodeCardFromTextChunks(makeTextChunks(card, 'ccv3'));

    expect(decoded.keyword).toBe('ccv3');
    expect((decoded.raw as { spec: string }).spec).toBe('chara_card_v3');
  });

  it('ccv3 与 chara 都存在且不同时采用 ccv3 并给出警告', () => {
    const ccv3Card = makeSyntheticCard();
    const charaCard = {
      ...makeSyntheticCard(),
      data: { ...(makeSyntheticCard().data as Record<string, unknown>), name: '旧卡名' },
    };
    const chunks = [...makeTextChunks(charaCard, 'chara'), ...makeTextChunks(ccv3Card, 'ccv3')];

    const decoded = decodeCardFromTextChunks(chunks);

    expect(decoded.keyword).toBe('ccv3');
    expect((decoded.raw as { data: { name: string } }).data.name).toBe('合成干员');
    expect(decoded.warnings.join('')).toContain('已采用 ccv3');
  });

  it('ccv3 与 chara 都是非法 base64 时抛出 INVALID_BASE64', () => {
    const chunks = [
      { keyword: 'ccv3', text: '!!!not-base64!!!' },
      { keyword: 'chara', text: '@@@not-base64@@@' },
    ];

    expect(() => decodeCardFromTextChunks(chunks)).toThrow(CardDecodeError);
    try {
      decodeCardFromTextChunks(chunks);
    } catch (error) {
      expect(error).toBeInstanceOf(CardDecodeError);
      expect((error as CardDecodeError).code).toBe('INVALID_BASE64');
      expect((error as CardDecodeError).message).toContain('角色卡数据损坏');
    }
  });

  it('base64 合法但 JSON 非法时抛出 INVALID_JSON', () => {
    const invalidJsonBase64 = btoa('this is not json');
    const chunks = [{ keyword: 'ccv3', text: invalidJsonBase64 }];

    expect(() => decodeCardFromTextChunks(chunks)).toThrow(CardDecodeError);
    try {
      decodeCardFromTextChunks(chunks);
    } catch (error) {
      expect(error).toBeInstanceOf(CardDecodeError);
      expect((error as CardDecodeError).code).toBe('INVALID_JSON');
      expect((error as CardDecodeError).message).toContain('角色卡数据损坏');
    }
  });

  it('中文 UTF-8 可无损往返，keyword 大小写不敏感', () => {
    const decoded = decodeCardFromTextChunks([
      {
        keyword: 'CHARA',
        text: makeTextChunks({ data: { name: '明日方舟·测试' } }, 'chara')[0]!.text,
      },
    ]);

    expect((decoded.raw as { data: { name: string } }).data.name).toBe('明日方舟·测试');
    expect(decoded.keyword).toBe('CHARA');
  });
});
