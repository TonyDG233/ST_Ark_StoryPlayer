/**
 * 全演出效果全景演示集（原创测试脚本文案 + 正式解包资产 ID，零官方敏感正文入库）。
 * 同时服务于：
 * 1. 人工 5 分钟巡检（`pnpm preview` 顶部「全景演示」一键切换 + 预期效果提示）；
 * 2. Agent 自动化双检（Playwright 逐场景断言与截图 `reference/e2e_snapshots/showcase-*.png`）。
 */

export const SHOWCASE_SCENES = [
  {
    id: 'showcase-text-rich',
    group: '1. 文本与排版',
    title: '01 · 宏替换 / Unity 富文本打字机与分页 / Multiline',
    expected:
      '视觉预期：① Dr.博士 / {{user}} / {{char}} 均已展开，零原始宏残留；② <color=#d41f1f>、<i>、<b>、<size=28> 安全着色加粗斜体，打字机与长文分页绝不暴露 XML 源码；③ Multiline 逐段追加并在 LOG 中合并为同一条。',
    dsl: [
      '[Background(image="bg_rhodesroom", screenadapt="coverall")]',
      '[charslot(slot="m", name="char_002_amiya_1#1", focus="m")]',
      '[name="{{char}}"]欢迎回来，Dr.{@nickname}（酒馆宏用户：{{user}}），这是一段包含 <color=#d41f1f>绯红高亮</color>、<i>斜体强调</i>、<b>粗体关键字</b> 与 <size=28><color=#ffcf28>大号罗德岛金</color></size> 的富文本测试；即使字数超过单页上限，分页器也应严格按可见纯文本字数切页，绝不会把任何 XML 标签拦腰截断或暴露尖括号源码，请点击翻页验证后半段 <color=cyan>青色嵌套<i>斜体</i></color> 渲染是否完整。',
      '[multiline(name="阿米娅")]第一段台词先行呈现，',
      '[multiline(name="阿米娅")]紧接着以 <color=#ffcf28>Multiline</color> 原地追加第二段，',
      '[multiline(name="阿米娅", end=true)]最终在 LOG 历史面板中合并为完整的一整句。',
    ].join('\n'),
  },
  {
    id: 'showcase-sticker-subtitle',
    group: '1. 文本与排版',
    title: '02 · 多行追加 Sticker(\\n\\n) / 黑屏 Subtitle / AnimText',
    expected:
      '视觉预期：① 同 id="st1" + multi=true 连续三行在 x=300,y=210 垂直堆叠（\\n\\n 正确换行，坐标不跳回默认，旧行不被覆盖）；② 黑屏 Subtitle 居中显示含换行与富文本；③ AnimText 印章按 <p=1> 换行停靠左下。',
    dsl: [
      '[Background(image="60_g3_cvilizationtombstone", screenadapt="coverall")]',
      '[Blocker(a=0.45, r=0, g=0, b=0, fadetime=0.2, block=true)]',
      '[Sticker(id="st1", multi = true, text="第一行测试诗节：群星在远方静默燃烧，", x=300, y=210, alignment="center", size=24, delay=0.02, width=700, block = true)]',
      '[Sticker(id="st1", multi = true, text="\\n\\n第二行追加测试：<color=#ffcf28>坐标继承首次设定</color>，前文保持不动，", block = true)]',
      '[Sticker(id="st1", multi = true, text="\\n\\n第三行收束：\\n确认换行符已全部正确反转义。", block = true)]',
      '[Sticker(id="st1")]',
      '[Subtitle(text="居中黑屏字幕测试\\n<i>Dr.{@nickname}，准备进入下一幕。</i>", x=300, y=330, alignment="center", size=24, delay=0.02, width=680)]',
      '[Subtitle]',
      '[Blocker(a=0, r=0, g=0, b=0, fadetime=0.2, block=true)]',
      '[animtext(id="at1", pos="-420,-180")]罗德岛舰桥<p=1>晴 · 14:30',
      '[name="系统提示"]贴纸清除、黑屏字幕与左下角 AnimText 地点铭文验证完毕。',
    ].join('\n'),
  },
  {
    id: 'showcase-slots-actions',
    group: '2. 舞台与立绘',
    title: '03 · 单/双(400px)/三槽(m→l→r 外扩) / 局部换脸 / CharacterAction',
    expected:
      '视觉预期：① 单人居中(640) → 双人 440/840（间距 400px，左凯尔希 face-patch 换脸 vs 右凯尔希整身基体无缝对齐）→ 三人 m→l→r 叠放序 + posfrom/posto 外扩 ±100px；② CharacterAction 依次展示 jump / shake / zoom / move。',
    dsl: [
      '[Background(image="bg_rhodesroom", screenadapt="coverall")]',
      '[charslot(slot="m", name="char_002_amiya_1#3", focus="m")]',
      '[name="阿米娅"]单人基准站位（640px 居中，RGB+[alpha] 透明合成）。',
      '[charslot]',
      '[charslot(slot="l", name="avg_003_kalts_1#2$1")]',
      '[charslot(slot="r", name="avg_003_kalts_1", focus="l")]',
      '[name="凯尔希"]双人 440/840（400px 间距）：左侧为 face-rect 局部贴片合成，右侧为整身基体对照，非焦点亮度 0.5。',
      '[charslot]',
      '[charslot(slot="l", name="char_002_amiya_1#3", posfrom="-100,0", posto="-100,0")]',
      '[charslot(slot="m", name="avg_003_kalts_1#2$1")]',
      '[charslot(slot="r", name="char_010_chen_1#1", posfrom="100,0", posto="100,0", focus="m")]',
      '[characteraction(name="middle", type="jump", ypos=36, times=1, fadetime=0.35, block=true)]',
      '[characteraction(name="left", type="shake", power=12, times=3, fadetime=0.35, block=false)]',
      '[name="凯尔希"]三人同屏（固定叠放序 m→l→r + 左右外扩 ±100px）并触发中槽跳跃与左槽震动动作。',
    ].join('\n'),
  },
  {
    id: 'showcase-bg-cg-tweens',
    group: '3. 背景与 CG 运镜',
    title: '04 · BackgroundTween / ImageTween / ImageRotate / ShowItem / Cutin / Interlude',
    expected:
      '视觉预期：① 背景平滑推进缩放；② CG(49_i22) 缩放旋转且无溢出边；③ ShowItem 相框(32px 衬边) + CharacterCutin 窄条特写 + Interlude 画中画同时/依次清晰分层呈现。',
    dsl: [
      '[Background(image="bg_rhodesroom", screenadapt="coverall")]',
      '[BackgroundTween(xFrom=-30, xTo=30, xScaleFrom=1.08, xScaleTo=1.16, yScaleFrom=1.08, yScaleTo=1.16, duration=0.8, ease="OutQuad", block=true)]',
      '[name="凯尔希"]背景平滑平移与缩放完成（BackgroundTween）。',
      '[Image(image="49_i22", screenadapt="coverall", fadetime=0.25, block=true)]',
      '[ImageTween(xScaleFrom=1.18, yScaleFrom=1.18, xScaleTo=1.02, yScaleTo=1.02, duration=0.8, block=false)]',
      '[ImageRotate(angle=2, fadetime=0.4, block=true)]',
      '[name="旁白"]全屏 CG 运镜（49_i22，ImageTween + ImageRotate），四边被相机容器严密裁切。',
      '[Image]',
      '[ShowItem(image="item_36_eu1", fadestyle="photo", fadetime=0.2)]',
      '[CharacterCutin(widgetID="1", name="char_010_chen_1#1", width=200, offsetx=380, fadetime=0.2)]',
      '[Interlude(channel=1, size="260,440", offset="-390,0", name="char_002_amiya_1#3", a=1, duration=0.2)]',
      '[name="阿米娅"]相框道具（ShowItem）、右侧窄条特写（Cutin）与左侧画中画（Interlude）同步验收。',
    ].join('\n'),
  },
  {
    id: 'showcase-largebg-puzzle',
    group: '3. 背景与 CG 运镜',
    title: '05 · VerticalBg(四图纵拼) & LargeBg(横拼) 滚屏对齐验证',
    expected:
      '视觉预期：① verticalbg 四图（66_i18_4/3/2/1）纵向严丝合缝铺满 1280×720，从 y=1200 平滑滚至 y=0，底部零黑屏空洞；② 切换到 38_g17_2/1（非等高 1116.25/1117.5）同样全屏满幅无黑边。',
    dsl: [
      '[Blocker(a=1, r=0, g=0, b=0, fadetime=0.1, block=true)]',
      '[verticalbg(imagegroup="66_i18_4/66_i18_3/66_i18_2/66_i18_1", solidwidth=1280, solidheight="720/720/720/720", y=1200)]',
      '[largebgtween(duration = 8, yFrom = 1200, yTo = 0, block = false)]',
      '[Blocker(a=0, r=0, g=0, b=0, fadetime=0.4, block=true)]',
      '[name="系统验证"]VerticalBg 四图纵向拼接（66_i18_4..1）：初始 y=1200 向上平稳滚动，整幅画面 100% 铺满视口、底部零黑屏。',
      '[verticalbg(imagegroup="38_g17_2/38_g17_1", solidwidth=1280, solidheight="1116.25/1117.5", x=0, y=920)]',
      '[largebgtween(duration = 6, yFrom = 920, yTo = 0, block = false)]',
      '[name="系统验证"]第二组非等高 VerticalBg（38_g17_2/1）：对齐客户端 pivot=(w/2,(h0+h1)/2) 与 initOffset=(0,-h1/2)。',
      '[verticalbg]',
    ].join('\n'),
  },
  {
    id: 'showcase-camera-masks',
    group: '4. 相机、滤镜与遮罩',
    title: '06 · CameraShake / Grayscale / Focusout / 无缝 Blocker / 45° Curtain',
    expected:
      '视觉预期：① CameraShake 仅震舞台不震 HUD/字幕；② Grayscale 滤镜仅作用于相机内；③ Focusout 背景虚化而立绘清晰；④ Blocker(a=1) 100% 覆盖缩放 CG 边缘零 1px 亮缝；⑤ Curtain 呈上下黑幕与 45° 斜幕。',
    dsl: [
      '[Background(image="bg_rhodesroom", screenadapt="coverall")]',
      '[charslot(slot="m", name="avg_003_kalts_1#2$1", focus="m")]',
      '[CameraShake(duration=0.6, xstrength=22, ystrength=16, vibrato=24, randomness=90, fadeout=true, block=false)]',
      '[Focusout(type="bg", from=0, to=0.75, duration=0.3, block=true)]',
      '[CameraEffect(effect="Grayscale", amount=0.85, keep=true, fadetime=0.3, block=true)]',
      '[Curtain(direction=0, fillfrom=0, fillto=0.14, grad=true, fadetime=0.25)]',
      '[Curtain(direction=2, fillfrom=0, fillto=0.14, grad=true, fadetime=0.25)]',
      '[Curtain(direction=5, fillfrom=0, fillto=0.22, grad=true, fadetime=0.25)]',
      '[name="凯尔希"]灰度滤镜（仅相机内）、背景景深虚化（Focusout）、上下宽银幕黑条与 45° 斜幕（Curtain）叠加态。',
      '[Curtain]',
      '[CameraEffect(effect="Grayscale", amount=0, keep=false, fadetime=0.1)]',
      '[Focusout(type="bg", to=0, duration=0.1)]',
      '[Image(image="49_i22", screenadapt="coverall")]',
      '[ImageTween(xScaleFrom=1.2, yScaleFrom=1.2, xScaleTo=1.2, yScaleTo=1.2, duration=0.1)]',
      '[Blocker(a=1, r=0, g=0, b=0, fadetime=0.35, block=true)]',
      '[name="无缝验证"]此时 Blocker 满屏全黑盖在 1.2x 缩放 CG 之上，请目视四边确认 0px 亮缝溢出。',
      '[Blocker(a=0, r=0, g=0, b=0, fadetime=0.35, block=true)]',
      '[Image]',
    ].join('\n'),
  },
  {
    id: 'showcase-particles',
    group: '5. 粒子与屏幕特效',
    title: '07 · Canvas 2D bgeffect(雨/雪/余烬) + effect(猩红斩击/速度线/故障)',
    expected:
      '视觉预期：① 背景雨滴/余烬渲染于立绘后层(z=8)；② 猩红斩击、火花、速度线与故障扫描线渲染于立绘前层(z=26)；③ 特效严密限制在舞台内，绝不遮挡对白与 HUD。',
    dsl: [
      '[Background(image="60_g1_rhodescorridor_bc", screenadapt="coverall")]',
      '[bgeffect(name="$eb_rain", layer=1)]',
      '[bgeffect(name="$eb_ember", layer=1)]',
      '[charslot(slot="l", name="char_002_amiya_1#3")]',
      '[charslot(slot="r", name="char_010_chen_1#1", focus="r")]',
      '[name="陈"]大气气象特效验证：背景层（z=8）同时叠加暴雨与上升余烬粒子，位于立绘之后。',
      '[bgeffect]',
      '[bgeffect(name="$eb_snowstorm", layer=1)]',
      '[Effect(name="$e_slash_02_l", layer=2)]',
      '[Effect(name="$e_spark_01_mid", layer=2)]',
      '[name="陈"]战斗打击特效验证：暴风雪背景 + 前景层（z=26）猩红斜斩与高能电火花。',
      '[bgeffect]',
      '[bgeffect(name="$eb_speedline", layer=2)]',
      '[Effect(name="$e_glitch", layer=2)]',
      '[name="阿米娅"]高速冲刺速度线 + CRT 信号故障扫描特效验证完毕。',
    ].join('\n'),
  },
  {
    id: 'showcase-audio-fallback',
    group: '6. 音频与线上回退',
    title: '08 · 本地 intro→loop 无缝 BGM + 多声道 SFX + PRTS 线上回退',
    expected:
      '听觉与网络预期：① 首句点击后解锁 WebAudio 播放本地 $darkness01 intro→loop 无缝衔接 + 双声道并发 SFX；② 第二句切换本地缺失的新章曲目 $m_sys_act1mainss，经服务端从 PRTS Wiki 按需拉取并缓存到 reference/online_cache/ 同源返回（不报 CORS）。',
    dsl: [
      '[Background(image="60_g1_rhodescorridor_bc", screenadapt="coverall")]',
      '[charslot(slot="m", name="char_002_amiya_1#1", focus="m")]',
      '[playMusic(intro="$darkness01_intro", key="$darkness01_loop", volume=0.75)]',
      '[PlaySound(key="$d_gen_walk_n", channel="step", volume=0.7)]',
      '[PlaySound(key="$d_gen_transmissionget", channel="comm", volume=0.8)]',
      '[name="阿米娅"]第一段：已挂载本地双轨 BGM（$darkness01 intro→loop）与双声道并发音效；可打开左上设置抽屉拖动 BGM/SFX 滑块测试独立音量。',
      '[StopSound(channel="step", fadetime=0.2)]',
      '[playMusic(intro="$m_sys_act1mainss_intro", key="$m_sys_act1mainss_loop", volume=0.65, crossfade=0.8)]',
      '[name="阿米娅"]第二段：已切换至本地未解包的 17 章原曲（$m_sys_act1mainss），服务端会自动按 catalog onlineRules 回退 PRTS Wiki 并缓存同源返回。',
    ].join('\n'),
  },
  {
    id: 'showcase-montage-theater',
    group: '7. 时序与交互流程',
    title: '09 · 纯过场无对白蒙太奇时序 + Theater 剧场模式',
    expected:
      '行为预期：① 连续 Blocker + Image + ImageTween(block=false) + Delay + verticalbg + largebgtween 无对白自动按 block=true 节奏顺畅推进，且中途点「跳过」可立刻中断不卡死；② Theater 模式自动隐藏 HUD 并进入自动推进。',
    dsl: [
      '[Blocker(a=1, r=0, g=0, b=0, fadetime=0.1, block=true)]',
      '[image(image="49_i22", screenadapt="coverall")]',
      '[ImageTween(xScaleFrom=1.18, yScaleFrom=1.18, xScaleTo=1.0, yScaleTo=1.0, duration=6, block=false)]',
      '[Blocker(a=0, r=0, g=0, b=0, fadetime=0.6, block=true)]',
      '[Delay(time=0.8)]',
      '[Blocker(a=1, r=0, g=0, b=0, fadetime=0.5, block=true)]',
      '[image]',
      '[verticalbg(imagegroup="66_i18_4/66_i18_3/66_i18_2/66_i18_1", solidwidth=1280, solidheight="720/720/720/720", y=1200)]',
      '[largebgtween(duration=12, yFrom=1200, yTo=0, block=false)]',
      '[Blocker(a=0, r=0, g=0, b=0, fadetime=0.5, block=true)]',
      '[Delay(time=0.8)]',
      '[name="旁白"]纯过场无对白蒙太奇完整演完并准确停靠在本句对白。',
      '[verticalbg]',
      '[Background(image="bg_rhodesroom", screenadapt="coverall")]',
      '[Theater(mode=true)]',
      '[name="剧场模式"]此时已进入 Theater(mode=true)：顶栏 HUD 隐藏、手动点击被拦截，等待自动推进至下一句退出剧场。',
      '[Theater(mode=false)]',
      '[name="系统提示"]已退出 Theater 模式，顶栏 HUD 与手动交互恢复正常。',
    ].join('\n'),
  },
  {
    id: 'showcase-flow-history',
    group: '7. 时序与交互流程',
    title: '10 · Decision 分支 / 跳过停靠 / LOG 回跳全状态清理',
    expected:
      '行为预期：① 点「跳过」必定在未选 Decision 前自动停靠；② 选分支并进入带滤镜/景深/粒子/帘幕的后续帧后，再按「上一句」或打开 LOG 跳回第一句，所有滤镜、模糊、粒子、贴纸与帘幕均精准清除无残留。',
    dsl: [
      '[Background(image="bg_rhodesroom", screenadapt="coverall")]',
      '[charslot(slot="m", name="char_002_amiya_1#1", focus="m")]',
      '[name="阿米娅"]第一句（干净基准态）：无滤镜、无模糊、无帘幕、无粒子。',
      '[Decision(options="进入 <color=#ffcf28>演练分支 A</color>（含滤镜+粒子+帘幕）;进入 <i>演练分支 B</i>（含立绘切换）", values="1;2")]',
      '[Predicate(references="1")]',
      '[CameraEffect(effect="Grayscale", amount=0.9, keep=true, fadetime=0.2)]',
      '[Focusout(type="bg", to=0.7, duration=0.2)]',
      '[bgeffect(name="$eb_rain", layer=1)]',
      '[Curtain(direction=0, fillfrom=0, fillto=0.16, grad=true, fadetime=0.2)]',
      '[name="阿米娅"]分支 A 生效：已叠加灰度、景深模糊、雨滴粒子与上帘幕；现在请点击「上一句」或 LOG 跳回第一句检验零残留！',
      '[Predicate(references="2")]',
      '[charslot(slot="l", name="avg_003_kalts_1#2$1", focus="l")]',
      '[name="凯尔希"]分支 B 生效：凯尔希已于左槽入场。',
      '[Predicate]',
      '[CameraEffect(effect="Grayscale", amount=0, keep=false, fadetime=0.1)]',
      '[Focusout(type="bg", to=0, duration=0.1)]',
      '[bgeffect]',
      '[Curtain]',
      '[name="阿米娅"]分支汇合完毕，全部特效已清空。',
    ].join('\n'),
  },
  {
    id: 'showcase-presets-story-cinema',
    group: '8. 语义预设演示集 (Phase 2)',
    title: '11 · 语义预设 A：转场/回忆灰度/持续走位归位/暗幕多行独白/宽屏条+景深',
    expected:
      '视觉预期：① 单人居中(slot=1) + 默认350ms淡入；② stage.set 自动黑幕切场（官剧中位数）与 scene.flashback_in/out 白幕灰度回忆闭环；③ actor.step_closer + actor.lean_in 保持偏移、actor.reset_pos 归位；④ monologue.dim_open + 多行居中 Sticker + 左对齐档案 Sticker + Subtitle 卡 + dim_close 干净撤幕；⑤ camera.cinema_bars + zoom_in + blur_bg + bg_pan 无黑边露馅。',
    allowedAssets: {
      backgrounds: ['bg_rhodesroom', '60_g1_rhodescorridor_bc', '60_g3_cvilizationtombstone'],
      portraits: ['char_002_amiya_1', 'avg_003_kalts_1', 'char_010_chen_1'],
      bgms: ['darkness01'],
    },
    jsonl: [
      {
        op: 'stage.set',
        background: 'bg_rhodesroom',
        location: { title: '罗德岛舰桥', subtitle: '常规巡检 · 语义预设演练 A' },
        actors: [{ action: 'enter', slot: 1, portraitId: 'char_002_amiya_1' }],
        speaker: '阿米娅',
        text: '【1/9 开场单人居中】单名在场角色位于中槽 slot=1，入场自带默认 350ms 柔和淡入，不占多余槽位。',
      },
      {
        presets: [
          { name: 'actor.lean_in', slot: 1, level: 'strong', speed: 'fast' },
          { name: 'camera.blur_bg', on: true, level: 'subtle', speed: 'fast' },
        ],
        speaker: '阿米娅',
        text: '【2/9 持续贴近 + 背景虚化】actor.lean_in 放大压迫，同时 camera.blur_bg 虚化背景、立绘保持锐利清晰。',
      },
      {
        presets: [
          { name: 'actor.reset_pos', slot: 1, speed: 'fast' },
          { name: 'camera.blur_bg', on: false, speed: 'fast' },
        ],
        speaker: '阿米娅',
        text: '【3/9 平滑归位】actor.reset_pos 将立绘平滑退回基准倍率，camera.blur_bg(on:false) 恢复背景清晰。',
      },
      {
        op: 'stage.set',
        preset: { name: 'scene.flashback_in', speed: 'fast' },
        background: '60_g1_rhodescorridor_bc',
        actors: [{ action: 'enter', slot: 1, portraitId: 'avg_003_kalts_1' }],
        speaker: '凯尔希',
        text: '【4/9 白幕进入灰度回忆】scene.flashback_in 白幕切入并自动开启灰度滤镜（旧立绘/状态已自动清退）。',
      },
      {
        presets: [
          { name: 'monologue.dim_open', dim: 'mid', speed: 'fast' },
          { name: 'monologue.sticker_line', align: 'center' },
        ],
        sticker: '【5/9 暗幕多行居中独白】长廊尽头的灯光早已熄灭。',
      },
      {
        preset: { name: 'monologue.sticker_line', align: 'center' },
        sticker: '\n\n只有雨水顺着防爆玻璃缓慢滑落，前文保留不覆盖。',
      },
      {
        presets: ['monologue.clear_text', { name: 'monologue.sticker_line', align: 'left' }],
        sticker:
          '【档案记录 #042 · 左对齐】\n时间：1101年冬\n状态：暗幕保持不散，仅翻页切换左对齐档案排版。',
      },
      {
        preset: { name: 'monologue.dim_close', speed: 'fast' },
        speaker: '凯尔希',
        text: '【7/10 暗幕关闭回归对白】monologue.dim_close 清空浮字并平滑撤去暗幕，回到灰度回忆场景。',
      },
      {
        preset: { name: 'scene.flashback_out', speed: 'fast' },
        op: 'stage.set',
        background: '60_g3_cvilizationtombstone',
        location: { title: '荒原遗迹', subtitle: '现实回归 · 宽屏运镜' },
        bgeffect: { name: 'rain' },
        actors: [
          { action: 'enter', slot: 0, portraitId: 'char_002_amiya_1' },
          { action: 'enter', slot: 2, portraitId: 'char_010_chen_1' },
        ],
        speaker: '陈',
        text: '【8/10 退出回忆 + 暴雨双人对峙】白幕复彩回归现实，自动清退灰度滤镜并切换双人槽位 0/2。',
      },
      {
        presets: [
          { name: 'camera.cinema_bars', on: true, level: 'subtle', speed: 'fast' },
          { name: 'camera.zoom_in', level: 'subtle', speed: 'fast' },
          { name: 'camera.bg_pan', direction: 'right', level: 'subtle', speed: 'fast' },
        ],
        speaker: '陈',
        text: '【9/10 电影上下遮幅黑条 + 镜头推近 + 背景缓移】上下 20px 羽化黑条、1.08× 轻推镜头且背景无黑边露馅。',
      },
      {
        presets: [
          { name: 'camera.cinema_bars', on: false, speed: 'fast' },
          { name: 'camera.zoom_reset', speed: 'fast' },
          { name: 'monologue.subtitle_card', align: 'center', dim: 'mid' },
        ],
        subtitle: '—— 10/10 居中字幕卡 Subtitle Card 验收完毕 ——',
      },
    ]
      .map((beat) => {
        const clean = { ...beat };
        delete clean.presets_unused;
        return JSON.stringify(clean);
      })
      .join('\n'),
  },
  {
    id: 'showcase-presets-combat-react',
    group: '8. 语义预设演示集 (Phase 2)',
    title: '12 · 语义预设 B：侧滑进退/弹性反应(点头·惊跳·抖动·突进)/斩击·爆炸·红闪',
    expected:
      '视觉预期：① actor.slide_enter 两侧平滑滑入 + 淡入；② actor.nod / actor.startle / actor.shiver / actor.lunge 播完 100% 自动回正；③ impact.slash / impact.explosion / impact.thunder / impact.damage_red 依次呈现白闪/红闪衰减、前景粒子与震屏且绝不卡住遮罩；④ actor.slide_exit 侧滑淡出。',
    allowedAssets: {
      backgrounds: ['60_g1_rhodescorridor_bc', 'bg_rhodesroom'],
      portraits: ['char_002_amiya_1', 'char_010_chen_1', 'avg_003_kalts_1'],
      bgms: ['darkness01'],
    },
    jsonl: [
      {
        op: 'stage.set',
        background: '60_g1_rhodescorridor_bc',
        presets: [
          { name: 'actor.slide_enter', slot: 0, direction: 'left', distance: 'mid', speed: 'fast' },
          {
            name: 'actor.slide_enter',
            slot: 2,
            direction: 'right',
            distance: 'mid',
            speed: 'fast',
          },
        ],
        actors: [
          { action: 'enter', slot: 0, portraitId: 'char_010_chen_1' },
          { action: 'enter', slot: 2, portraitId: 'avg_003_kalts_1' },
        ],
        speaker: '陈',
        text: '【1/6 两侧滑入登场】actor.slide_enter 配合双人对峙槽位 0/2，先解码图像再平滑滑入。',
      },
      {
        presets: [
          { name: 'actor.nod', slot: 0, intensity: 'mid' },
          { name: 'actor.startle', slot: 2, intensity: 'mid' },
        ],
        speaker: '凯尔希',
        text: '【2/6 瞬时点头与惊跳】actor.nod（左）与 actor.startle（右）触发上弹动画，播完自动回正。',
      },
      {
        presets: [
          { name: 'actor.lunge', slot: 0, direction: 'right', intensity: 'mid' },
          { name: 'impact.slash', intensity: 'heavy' },
          { name: 'actor.shiver', slot: 2, intensity: 'heavy' },
        ],
        text: '【3/6 突进 + 猩红斩击 + 受击颤栗】左槽前冲弹回，叠加白闪衰减、猩红斩击特效、震屏与右槽高频抖动。',
      },
      {
        preset: { name: 'impact.explosion', intensity: 'mid' },
        text: '【4/6 重爆强闪冲击】impact.explosion 强白爆闪后平滑散去，触发爆炸前景粒子与重震屏，无遮罩残留。',
      },
      {
        presets: [
          { name: 'impact.damage_red', intensity: 'mid' },
          { name: 'audio.bgm_dip', level: 'low', speed: 'fast' },
        ],
        speaker: '陈',
        text: '【5/6 主角受创红闪 + 压低 BGM】血红遮罩瞬闪后自然褪去，不挡视线，同时平滑压低 BGM 音量。',
      },
      {
        presets: [
          { name: 'actor.slide_exit', slot: 2, direction: 'right', distance: 'mid', speed: 'fast' },
          { name: 'audio.bgm_restore', speed: 'fast' },
        ],
        actors: [{ action: 'exit', slot: 2 }],
        speaker: '陈',
        text: '【6/6 侧滑离场 + BGM 复原】右槽向右侧平滑滑出并渐隐消失，战斗语义预设验收完毕。',
      },
    ]
      .map((beat) => JSON.stringify(beat))
      .join('\n'),
  },
];

export const SHOWCASE_MAP = new Map(SHOWCASE_SCENES.map((scene) => [scene.id, scene]));
