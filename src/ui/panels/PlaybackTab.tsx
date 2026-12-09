import type { SkinExtensionSettings, SkinPreferences } from '../skin/skin';
import { ChoiceRow } from './controls';
import type { SettingsStore } from './settings-store';

export interface PlaybackTabProps {
  readonly hidden: boolean;
  readonly store: SettingsStore;
  readonly onEmitPrefs: (patch: Partial<SkinPreferences>) => void;
  readonly onEmitExtSettings: (patch: Partial<SkinExtensionSettings>) => void;
}

export function PlaybackTab({ hidden, store, onEmitPrefs, onEmitExtSettings }: PlaybackTabProps) {
  const prefs = store.preferences.value;
  const ext = store.extensionSettings.value;
  const bgmPct = Math.round(prefs.bgmVolume * 100);
  const sfxPct = Math.round(prefs.sfxVolume * 100);

  return (
    <div className="ark-sp-settings-pane" data-ark-settings-pane="playback" hidden={hidden}>
      <ChoiceRow<20 | 24 | 28>
        title="字号"
        items={[
          { value: 20, label: '小 (20)' },
          { value: 24, label: '中 (24)' },
          { value: 28, label: '大 (28)' },
        ]}
        current={prefs.fontSize}
        onPick={(fontSize) => onEmitPrefs({ fontSize })}
      />
      <ChoiceRow<8 | 10 | 15>
        title="行距"
        items={[
          { value: 8, label: '窄 (8)' },
          { value: 10, label: '中 (10)' },
          { value: 15, label: '宽 (15)' },
        ]}
        current={prefs.lineSpace}
        onPick={(lineSpace) => onEmitPrefs({ lineSpace })}
      />
      <ChoiceRow<25 | 50 | 75 | 100>
        title="暗角不透明度"
        items={[
          { value: 25, label: '25%' },
          { value: 50, label: '50%' },
          { value: 75, label: '75%' },
          { value: 100, label: '100%' },
        ]}
        current={prefs.dialogAlpha}
        onPick={(dialogAlpha) => onEmitPrefs({ dialogAlpha })}
      />
      <ChoiceRow<60 | 40 | 16 | 0>
        title="打字速度"
        items={[
          { value: 60, label: '慢' },
          { value: 40, label: '标准' },
          { value: 16, label: '快' },
          { value: 0, label: '立即' },
        ]}
        current={prefs.typeDelayMs}
        onPick={(typeDelayMs) => onEmitPrefs({ typeDelayMs })}
      />
      <ChoiceRow<0 | 1 | 2>
        title="自动档位"
        items={[
          { value: 0, label: '1 档' },
          { value: 1, label: '2 档' },
          { value: 2, label: '3 档' },
        ]}
        current={prefs.autoSpeedLevel}
        onPick={(autoSpeedLevel) => onEmitPrefs({ autoSpeedLevel })}
      />
      <ChoiceRow<'on' | 'off'>
        title="音频静音"
        items={[
          { value: 'on', label: '声音开' },
          { value: 'off', label: '静音' },
        ]}
        current={prefs.muted ? 'off' : 'on'}
        onPick={(val) => onEmitPrefs({ muted: val === 'off' })}
      />
      <ChoiceRow<'on' | 'off'>
        title="进度角标"
        items={[
          { value: 'on', label: '显示' },
          { value: 'off', label: '隐藏' },
        ]}
        current={prefs.showProgress ? 'on' : 'off'}
        onPick={(val) => onEmitPrefs({ showProgress: val === 'on' })}
      />
      <ChoiceRow<'on' | 'off'>
        title="界面动效"
        items={[
          { value: 'on', label: '开启' },
          { value: 'off', label: '关闭' },
        ]}
        current={prefs.uiMotion ? 'on' : 'off'}
        onPick={(val) => onEmitPrefs({ uiMotion: val === 'on' })}
      />
      <ChoiceRow<'on' | 'off'>
        title="移动端自动横屏"
        items={[
          { value: 'on', label: '开启' },
          { value: 'off', label: '关闭' },
        ]}
        current={prefs.mobileAutoLandscape ? 'on' : 'off'}
        onPick={(val) => onEmitPrefs({ mobileAutoLandscape: val === 'on' })}
      />

      <label className="ark-sp-set-slider">
        <div className="ark-sp-set-label">
          <span>BGM 音量</span>
          <span>{`${bgmPct}%`}</span>
        </div>
        <input
          type="range"
          min="0"
          max="100"
          step="5"
          value={bgmPct}
          onInput={(event) => {
            onEmitPrefs({ bgmVolume: Number(event.currentTarget.value) / 100 });
          }}
        />
      </label>

      <label className="ark-sp-set-slider">
        <div className="ark-sp-set-label">
          <span>SFX 音量</span>
          <span>{`${sfxPct}%`}</span>
        </div>
        <input
          type="range"
          min="0"
          max="100"
          step="5"
          value={sfxPct}
          onInput={(event) => {
            onEmitPrefs({ sfxVolume: Number(event.currentTarget.value) / 100 });
          }}
        />
      </label>

      {ext !== null ? (
        <ChoiceRow<'on' | 'off'>
          title="启动提示 Toast"
          items={[
            { value: 'on', label: '开启' },
            { value: 'off', label: '关闭' },
          ]}
          current={ext.showBootToast !== false ? 'on' : 'off'}
          onPick={(val) => onEmitExtSettings({ showBootToast: val === 'on' })}
        />
      ) : null}
    </div>
  );
}
