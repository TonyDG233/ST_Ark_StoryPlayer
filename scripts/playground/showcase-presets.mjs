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
    id: 'showcase-presets-scene-actor',
    group: '8. 语义预设演示集 (Phase 2-B 官剧中位数 + 真音画)',
    title: '11 · 语义预设 A：指南针铭牌 / 渐显渐隐 / 走位归位 / 剪影·全息·表情 / 黑白切场',
    expected:
      '音画预期（全片官剧 normal 节奏 + 本地 BGM path/mist + 脚步 SFX）：① 地点铭牌为上下对分指南针（上空心白框、下实心纯白）；② actor.fade_enter / actor.fade_exit 展示完整 1.0s 渐显与渐隐；③ actor.step_closer / step_back / lean_in / reset_pos 与 camera.blur_bg 1.0s 官剧缓动；④ actor.silhouette 黑影显容 + actor.hologram_ghost 半透明残影 + actor.emoji 气泡；⑤ stage.set 默认黑幕切场 + scene.crossfade + scene.flashback_in/out。',
    allowedAssets: {
      backgrounds: ['bg_rhodesroom', '60_g1_rhodescorridor_bc', '60_g3_cvilizationtombstone'],
      portraits: ['char_002_amiya_1', 'avg_003_kalts_1', 'char_010_chen_1'],
      bgms: ['path', 'mist'],
      sfx: ['d_gen_walk_n', 'd_avg_inspiration'],
    },
    jsonl: [
      {
        op: 'stage.set',
        background: 'bg_rhodesroom',
        bgm: 'path',
        location: { title: '罗德岛舰桥', subtitle: '1101年11月 · 指南针铭牌与日常节奏' },
        actors: [{ action: 'enter', slot: 1, portraitId: 'char_002_amiya_1' }],
        speaker: '阿米娅',
        text: '【1/12 指南针铭牌 + 官剧默认入场】请观察左中地点铭牌：中心为上下对分指南针（上空心、下实白）；单人居中默认 700ms 柔缓淡入，并同步挂载本地平和日常 BGM（path）。',
      },
      {
        preset: { name: 'actor.fade_exit', slot: 1 },
        actors: [{ action: 'exit', slot: 1 }],
        sfx: 'd_gen_walk_n',
        text: '【2/12 渐隐退场（1.0s）】actor.fade_exit 对齐官剧中位数 1.0s 原地渐隐退场，配本地脚步声 SFX（d_gen_walk_n）。',
      },
      {
        preset: { name: 'actor.fade_enter', slot: 1 },
        actors: [{ action: 'enter', slot: 1, portraitId: 'avg_003_kalts_1' }],
        speaker: '凯尔希',
        text: '【3/12 渐显入场（1.0s）】actor.fade_enter 以官剧 P50=1.0s 从完全透明平滑渐显入场，告别过去 350ms 的生硬瞬闪。',
      },
      {
        presets: [
          { name: 'actor.step_closer', slot: 1, distance: 'mid' },
          { name: 'camera.blur_bg', on: true, level: 'subtle' },
        ],
        sfx: 'd_gen_walk_n',
        speaker: '凯尔希',
        text: '【4/12 官剧 1.0s 缓步逼近 + 背景景深虚化】actor.step_closer 与 camera.blur_bg 同步以 1.0s 推进并保持偏移，前景立绘保持锐利。',
      },
      {
        presets: [
          { name: 'actor.step_back', slot: 1, direction: 'left', distance: 'mid' },
          { name: 'camera.blur_bg', on: false },
        ],
        speaker: '凯尔希',
        text: '【5/12 后撤拉开距离（1.0s）+ 恢复清晰】actor.step_back 平滑横移撤开，背景虚化同步消退。',
      },
      {
        presets: [
          { name: 'actor.reset_pos', slot: 1 },
          { name: 'actor.lean_in', slot: 1, level: 'strong' },
        ],
        speaker: '凯尔希',
        text: '【6/12 归位 + 压迫贴近】先归位再以 850ms 放大压迫，用于强调审视或逼问气氛。',
      },
      {
        presets: [
          { name: 'actor.reset_pos', slot: 1 },
          { name: 'actor.emoji', slot: 1, kind: 'question' },
        ],
        speaker: '凯尔希',
        text: '【7/12 归位 + 头顶轻喜剧气泡（自带强绑音效）】actor.reset_pos 平滑回正，头顶弹出问号气泡并自动触发强绑提示音（d_avg_inspiration）。',
      },
      {
        op: 'stage.set',
        background: '60_g1_rhodescorridor_bc',
        bgm: 'mist',
        location: { title: '舰体深层走廊', subtitle: '黑幕切场 · 悬疑黑影' },
        preset: { name: 'actor.silhouette', slot: 1, on: true },
        actors: [{ action: 'enter', slot: 1, portraitId: 'char_010_chen_1' }],
        speaker: '神秘身影',
        text: '【8/12 默认黑幕切场 + 黑影剪影态】stage.set 自动套用官剧黑幕切场（2.0s/1.5s），切至悬疑 BGM（mist），新人物以 actor.silhouette 纯黑剪影现身。',
      },
      {
        preset: { name: 'actor.silhouette', slot: 1, on: false },
        speaker: '陈',
        text: '【9/12 黑影显露真容】actor.silhouette(on: false) 平滑解除剪影遮黑，真容在灯光下浮现。',
      },
      {
        preset: { name: 'actor.hologram_ghost', slot: 0, on: true, level: 'subtle' },
        actors: [
          { action: 'exit', slot: 1, fadeMs: 250 },
          { action: 'enter', slot: 2, portraitId: 'char_010_chen_1', fadeMs: 350 },
          { action: 'enter', slot: 0, portraitId: 'char_002_amiya_1' },
        ],
        speaker: '阿米娅（全息残影）',
        text: '【10/12 让位双槽 + 半透明全息残影态】陈主动让位至右槽 slot=2，阿米娅以 actor.hologram_ghost（alpha=0.7）现身左槽，双人构图清爽零遮挡。',
      },
      {
        op: 'stage.patch',
        preset: { name: 'scene.crossfade' },
        background: 'bg_rhodesroom',
        speaker: '陈',
        text: '【11/12 无黑幕叠化换景（1.0s）】scene.crossfade 在同场内以 1.0s 平滑叠化背景，不打断人物站位与当前 BGM。',
      },
      {
        op: 'stage.set',
        preset: { name: 'scene.flashback_in' },
        background: '60_g3_cvilizationtombstone',
        actors: [{ action: 'enter', slot: 1, portraitId: 'avg_003_kalts_1' }],
        speaker: '凯尔希',
        text: '【12/12 白幕进入灰度回忆】scene.flashback_in 白幕切入并自动开启灰度滤镜（自动清退前场全息残影与黑影状态），演示 A 验收完毕。',
      },
    ]
      .map((beat) => JSON.stringify(beat))
      .join('\n'),
  },
  {
    id: 'showcase-presets-monologue-camera',
    group: '8. 语义预设演示集 (Phase 2-B 官剧中位数 + 真音画)',
    title: '12 · 语义预设 B：暗幕多行独白 / 光束·染色氛围 / 宽屏·侧幕·斜切幕 / 循环雨声包络',
    expected:
      '音画预期（本地 BGM mist/darkness01 + 循环倾盆大雨 d_avg_rainheavy_loop）：① monologue.dim_open + 多行居中/左对齐 Sticker + dim_close；② env.light_ray 日光/圣光光束 + env.tint(warm_sepia / cold_blue / off)；③ audio.sfx_volume 渐轻雨声与 audio.sfx_fade_out 2.0s 柔和淡出 + audio.bgm_dip/restore；④ camera.cinema_bars + zoom_in + bg_pan + curtain_side + curtain_diagonal 45°斜切幕 + subtitle_card。',
    allowedAssets: {
      backgrounds: ['bg_rhodesroom', '60_g3_cvilizationtombstone', '60_g1_rhodescorridor_bc'],
      portraits: ['avg_003_kalts_1', 'char_002_amiya_1', 'char_010_chen_1'],
      bgms: ['mist', 'darkness01'],
      sfx: ['d_avg_rainheavy_loop'],
    },
    jsonl: [
      {
        op: 'stage.set',
        background: 'bg_rhodesroom',
        bgm: 'mist',
        presets: [{ name: 'env.light_ray', style: 'sunlight_l', on: true }],
        actors: [{ action: 'enter', slot: 1, portraitId: 'avg_003_kalts_1' }],
        speaker: '凯尔希',
        text: '【1/10 室内斜射日光光束】env.light_ray(style: "sunlight_l") 在背景层铺出斜射柔光，营造静谧清晨或神圣室内氛围。',
      },
      {
        presets: [
          { name: 'env.light_ray', on: false },
          { name: 'env.tint', tone: 'warm_sepia', level: 'subtle' },
        ],
        speaker: '凯尔希',
        text: '【2/10 暖阳怀旧氛围染色】env.tint(tone: "warm_sepia") 铺设柔和持续氛围染色幕（不阻塞对白，随时可切色或撤除）。',
      },
      {
        presets: [
          { name: 'env.tint', tone: 'off' },
          { name: 'monologue.dim_open', dim: 'mid' },
          { name: 'monologue.sticker_line', align: 'center' },
          { name: 'audio.bgm_dip', level: 'low' },
        ],
        sticker: '【3/10 暗幕多行居中独白 + 压低 BGM】\n雨夜降临之前，甲板上只有孤灯摇曳。',
      },
      {
        preset: { name: 'monologue.sticker_line', align: 'center' },
        sticker: '\n\n时间在寂静中凝固，前文保留不覆盖，可逐句延展心理独白。',
      },
      {
        presets: ['monologue.clear_text', { name: 'monologue.sticker_line', align: 'left' }],
        sticker:
          '【行动档案 #1101 · 左对齐翻页】\n地点：荒原遗迹外围\n状态：暗幕保持不散，仅清空旧浮字并切左对齐排版。',
      },
      {
        presets: [{ name: 'monologue.dim_close' }, { name: 'audio.bgm_restore' }],
        speaker: '凯尔希',
        text: '【6/10 撤除暗幕 + 恢复 BGM 音量】monologue.dim_close 清空浮字并平滑撤去暗幕，audio.bgm_restore 将 BGM 柔缓拉回正常电平。',
      },
      {
        op: 'stage.set',
        background: '60_g3_cvilizationtombstone',
        bgm: 'darkness01',
        bgeffect: { name: 'rain' },
        sfx: { key: 'd_avg_rainheavy_loop', channel: 'rain', loop: true, volume: 0.78 },
        preset: { name: 'env.tint', tone: 'cold_blue', level: 'subtle' },
        actors: [
          { action: 'enter', slot: 0, portraitId: 'char_002_amiya_1' },
          { action: 'enter', slot: 2, portraitId: 'char_010_chen_1' },
        ],
        speaker: '陈',
        text: '【7/10 暴雨循环声 + 寒夜冷蓝染色】切至荒原暴雨，同时开启循环雨声（channel: "rain"）与 env.tint(cold_blue) 寒夜冷色幕。',
      },
      {
        presets: [
          { name: 'audio.sfx_volume', channel: 'rain', level: 'low' },
          { name: 'camera.cinema_bars', on: true, level: 'subtle' },
          { name: 'camera.zoom_in', level: 'subtle' },
          { name: 'camera.bg_pan', direction: 'right', level: 'subtle' },
        ],
        speaker: '陈',
        text: '【8/10 雨声渐轻(2.0s) + 宽屏黑条 + 推镜缓移】audio.sfx_volume 在 2.0s 内平滑压低雨声，同时叠加宽屏黑条、1.08× 推近与零黑边背景缓移。',
      },
      {
        presets: [
          { name: 'audio.sfx_fade_out', channel: 'rain' },
          { name: 'env.tint', tone: 'off' },
          { name: 'camera.cinema_bars', on: false },
          { name: 'camera.curtain_diagonal', corner: 'bottom_left', level: 'strong' },
        ],
        speaker: '阿米娅',
        text: '【9/10 雨声 2.0s 柔和淡出 + 45° 对峙斜切幕】audio.sfx_fade_out 柔和收掉循环雨声，camera.curtain_diagonal 切出凌厉 45° 戏剧对峙构图。',
      },
      {
        presets: [
          { name: 'camera.curtain_diagonal', on: false },
          { name: 'camera.zoom_reset' },
          { name: 'monologue.subtitle_card', align: 'center', dim: 'mid' },
        ],
        subtitle: '—— 10/10 居中字幕卡 Subtitle Card · 演示 B 验收完毕 ——',
      },
    ]
      .map((beat) => JSON.stringify(beat))
      .join('\n'),
  },
  {
    id: 'showcase-presets-combat-arts',
    group: '8. 语义预设演示集 (Phase 2-B 官剧中位数 + 真音画)',
    title: '13 · 语义预设 C：侧滑进退 / 弹性反应 / 斩击·钝击·源石技艺·雷鸣·爆炸 / 持续地震与警报',
    expected:
      '音画预期（本地 BGM longmenbat/calamity + 7 条真战斗/天灾 SFX）：① actor.slide_enter/exit 官剧 1.0s 流畅侧滑；② actor.nod / startle / lunge / shiver 播完 100% 自动回正；③ impact.slash / hit / arts / thunder / explosion / damage_red 配对真实剑斩/重击/源石技艺/惊雷/爆破 SFX；④ env.tint(red_alert) + camera.rumble_start + 防空警报循环 → camera.rumble_stop + audio.sfx_fade_out + camera.speedline。',
    allowedAssets: {
      backgrounds: ['60_g1_rhodescorridor_bc', '60_g3_cvilizationtombstone'],
      portraits: ['char_010_chen_1', 'avg_003_kalts_1', 'char_002_amiya_1'],
      bgms: ['longmenbat', 'calamity'],
      sfx: [
        'd_avg_chixiaosword',
        'd_avg_attack_heavy',
        'd_avg_arngxplsion',
        'd_avg_dullthunderclap',
        'd_gen_explo_n',
        'd_avg_grounddivide_rumble1',
        'd_avg_airdefensealert',
      ],
    },
    jsonl: [
      {
        op: 'stage.set',
        background: '60_g1_rhodescorridor_bc',
        bgm: 'longmenbat',
        location: { title: '龙门外环防线', subtitle: '战斗打击与源石技艺演练' },
        presets: [
          { name: 'actor.slide_enter', slot: 0, direction: 'left', distance: 'mid' },
          { name: 'actor.slide_enter', slot: 2, direction: 'right', distance: 'mid' },
        ],
        actors: [
          { action: 'enter', slot: 0, portraitId: 'char_010_chen_1' },
          { action: 'enter', slot: 2, portraitId: 'char_002_amiya_1' },
        ],
        speaker: '陈',
        text: '【1/10 双人官剧 1.0s 侧滑入场 + 战斗 BGM】actor.slide_enter 对齐官剧 1.0s 流畅滑入，配激战曲目 longmenbat。',
      },
      {
        presets: [
          { name: 'actor.nod', slot: 0, intensity: 'mid' },
          { name: 'actor.startle', slot: 2, intensity: 'mid' },
        ],
        speaker: '阿米娅',
        text: '【2/10 瞬时点头与惊跳】actor.nod（左 500ms）与 actor.startle（右）均为瞬时弹性反应，播完自动回正。',
      },
      {
        presets: [
          { name: 'actor.lunge', slot: 0, direction: 'right', intensity: 'mid' },
          { name: 'impact.slash', intensity: 'heavy' },
          { name: 'actor.shiver', slot: 2, intensity: 'heavy' },
        ],
        sfx: 'd_avg_chixiaosword',
        text: '【3/10 突进 + 猩红斩击 + 赤霄剑斩 SFX】左槽前冲弹回，同步叠加白闪衰减、猩红斩击、震屏与 d_avg_chixiaosword 剑鸣。',
      },
      {
        preset: { name: 'impact.hit', intensity: 'mid' },
        sfx: 'd_avg_attack_heavy',
        text: '【4/10 钝击碰撞 + 重击 SFX】impact.hit 触发短促闪光、金属冲击火花与震屏，配 d_avg_attack_heavy。',
      },
      {
        preset: { name: 'impact.arts', intensity: 'heavy' },
        sfx: 'd_avg_arngxplsion',
        text: '【5/10 源石技艺施法爆发（L2-5 新增）】impact.arts 呈现青白法术强闪、青蓝源石光环粒子与 d_avg_arngxplsion 法术轰鸣。',
      },
      {
        preset: { name: 'impact.thunder', intensity: 'mid' },
        sfx: 'd_avg_dullthunderclap',
        text: '【6/10 雷鸣电击 + 远雷 SFX】impact.thunder 呈现冷白高压闪光与闪电轨迹，配 d_avg_dullthunderclap。',
      },
      {
        preset: { name: 'impact.explosion', intensity: 'mid' },
        sfx: 'd_gen_explo_n',
        text: '【7/10 重爆强闪冲击 + 爆炸 SFX】impact.explosion 强白爆闪后自然散去，触发爆炸粒子、重震屏与 d_gen_explo_n。',
      },
      {
        bgm: 'calamity',
        presets: [
          { name: 'env.tint', tone: 'red_alert', level: 'subtle' },
          { name: 'camera.rumble_start', intensity: 'mid' },
        ],
        sfx: { key: 'd_avg_airdefensealert', channel: 'alarm', loop: true, volume: 0.55 },
        speaker: '阿米娅',
        text: '【8/10 战火红幕 + 持续地震 + 循环警报】切天灾 BGM（calamity），叠加 env.tint(red_alert)、camera.rumble_start 持续不衰减晃动与防空警报！',
      },
      {
        presets: [
          { name: 'camera.rumble_stop' },
          { name: 'audio.sfx_fade_out', channel: 'alarm' },
          { name: 'env.tint', tone: 'off' },
          { name: 'impact.damage_red', intensity: 'mid' },
          { name: 'camera.speedline', on: true },
        ],
        sfx: 'd_avg_grounddivide_rumble1',
        speaker: '陈',
        text: '【9/10 停震收警报 + 受创红闪 + 高速速度线】camera.rumble_stop 即刻止震、警报 2.0s 淡出，叠加血红受创闪与冲刺径向速度线！',
      },
      {
        presets: [
          { name: 'camera.speedline', on: false },
          { name: 'actor.slide_exit', slot: 2, direction: 'right', distance: 'mid' },
        ],
        actors: [{ action: 'exit', slot: 2 }],
        speaker: '陈',
        text: '【10/10 关闭速度线 + 1.0s 侧滑离场】右槽以官剧 1.0s 平滑滑出退场，战斗与天灾演示 C 验收完毕。',
      },
    ]
      .map((beat) => JSON.stringify(beat))
      .join('\n'),
  },
  {
    id: 'showcase-presets-comm-state',
    group: '8. 语义预设演示集 (Phase 2-B 官剧中位数 + 真音画)',
    title: '14 · 语义预设 D：苏醒睁眼 / 远程通讯画中画 / 200px 眼神特写 / 精神冲击 / 昏迷闭眼',
    expected:
      '音画预期（本地 BGM tech/darkness01 + 通讯接通/无线电干扰/急促心跳 SFX）：① state.eyelid_wake 睁眼+模糊转清晰+黑幕退散；② comm.call_open 信号闪+右侧画中画视窗+压暗现场立绘 → comm.signal_glitch 强故障雪花 → comm.call_close 挂断；③ state.cutin_show 200px 窄条特写 → state.cutin_hide；④ camera.curtain_side 左右狭缝压迫；⑤ state.mind_shock(inverse / chaos / off) 精神冲击 + state.eyelid_close 昏迷闭眼。',
    allowedAssets: {
      backgrounds: ['bg_rhodesroom', '60_g1_rhodescorridor_bc'],
      portraits: ['char_002_amiya_1', 'avg_003_kalts_1', 'char_010_chen_1'],
      bgms: ['tech', 'darkness01'],
      sfx: [
        'd_gen_transmissionget',
        'd_gen_transmission',
        'd_avg_signlntrfrnc',
        'd_avg_intenseheartbeat',
      ],
    },
    jsonl: [
      {
        op: 'stage.set',
        background: 'bg_rhodesroom',
        bgm: 'tech',
        preset: { name: 'state.eyelid_wake' },
        actors: [{ action: 'enter', slot: 0, portraitId: 'char_002_amiya_1' }],
        speaker: '阿米娅',
        text: '【1/9 昏迷苏醒睁眼（L2-6）】state.eyelid_wake 组合眼睑睁开、黑幕退散与背景由虚转实，醒来时身处罗德岛医疗舰桥。',
      },
      {
        preset: { name: 'comm.call_open', portraitId: 'avg_003_kalts_1', side: 'right' },
        speaker: '凯尔希（远程通讯）',
        text: '【2/9 接通远程通讯画中画（终端展开 + 自带接通音）】comm.call_open 自带终端纵向展开、CRT 扫描线头胸近景与强绑接通音（d_gen_transmissionget），并自动压暗现场立绘。',
      },
      {
        preset: { name: 'comm.signal_glitch', level: 'strong' },
        speaker: '凯尔希（远程通讯）',
        text: '【3/9 强无线电干扰雪花（自带干扰音）】comm.signal_glitch(level: "strong") 叠加 CRT 雪花并自动触发强绑无线电杂音（d_avg_signlntrfrnc）。',
      },
      {
        preset: { name: 'comm.call_close' },
        focus: 0,
        speaker: '阿米娅',
        text: '【4/9 挂断通讯（纵向收束 + 自带挂断音）】comm.call_close 将通讯框收束成细线熄灭并触发强绑挂断音（d_gen_transmission），焦点回归现场。',
      },
      {
        preset: { name: 'state.cutin_show', portraitId: 'char_010_chen_1', side: 'right' },
        speaker: '陈',
        text: '【5/9 200px 窄条特写（中心横向展开）】state.cutin_show 对齐官剧 horiz_expand_center 中心水平拉开与头肩近景特写。',
      },
      {
        presets: [
          { name: 'state.cutin_hide' },
          { name: 'camera.curtain_side', on: true, level: 'strong' },
        ],
        speaker: '阿米娅',
        text: '【6/9 撤回特写条 + 左右狭缝压迫幕】camera.curtain_side 从左右双侧收束视野，营造逼仄或瞄准窥视感。',
      },
      {
        bgm: 'darkness01',
        presets: [
          { name: 'camera.curtain_side', on: false },
          { name: 'state.mind_shock', mode: 'inverse', level: 'strong' },
        ],
        sfx: 'd_avg_intenseheartbeat',
        text: '【7/9 精神冲击 · 反色滤镜 + 急促心跳 SFX】state.mind_shock(mode: "inverse") 触发反色惊骇滤镜，配 d_avg_intenseheartbeat 心跳声！',
      },
      {
        preset: { name: 'state.mind_shock', mode: 'chaos', level: 'strong' },
        text: '【8/9 精神冲击 · 混沌扭曲滤镜】切换为 mode: "chaos" 模拟梦魇与源石精神侵蚀。',
      },
      {
        presets: [
          { name: 'state.mind_shock', mode: 'off' },
          { name: 'audio.bgm_stop_wait', speed: 'fast' },
          { name: 'state.eyelid_close' },
        ],
        text: '【9/9 解除滤镜 + 停乐留白 + 力竭昏迷闭眼】视野在眼睑合拢与虚化中沉入黑暗——全 10 族 52 项语义预设验收完毕！',
      },
    ]
      .map((beat) => JSON.stringify(beat))
      .join('\n'),
  },
];

export const SHOWCASE_MAP = new Map(SHOWCASE_SCENES.map((scene) => [scene.id, scene]));
