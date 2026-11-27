/**
 * 全效果器提示词指导手册（Spec v2 §4.2，引擎侧单一真源）：
 * - `COMPACT_EFFECTOR_PLAYBOOK`：内联进 100% 静态 System Prompt 的高信号导演法则（短小精准、保 KV Cache）；
 * - `FULL_EFFECTOR_PLAYBOOK_MD`：通过 VFS `/docs/effectors.md` 暴露给导演按需 `vfs_read` 的详版参数手册。
 * 纯常量、零 DOM / Node 依赖。
 */

export const COMPACT_EFFECTOR_PLAYBOOK = [
  '## 效果器演出手册（严禁滥用，追求克制的视觉小说电影感）',
  '- background：全屏 16:9 场景底图。仅在开场定场或明确转场时用 stage.set 设置；同场必须用 stage.patch 并省略 background。',
  '- bgm / sfx：bgm 仅在开场或情绪大转折切曲；切曲且对候选英文 BGM key 的实际活动/曲风不确定时，先调用 search_prts_wiki 核验（结果会本地缓存，二次零耗时），绝不给严肃/废墟场景盲猜违和曲目（如 comedy）。sfx 用于脚步/开门/武器碰撞等瞬时听觉点缀。',
  '- actors + focus：slot 站位固定为单人=1(中)、双人=0(左)&2(右)、三人=0/1/2；发言人只要立绘仍在场就必须设为 focus（严禁在发言人仍在场时输出 focus="none" 导致其变黑；回忆耳语/画外音/离场独白必须先 exit 或用 stage.set 切场清场）。角色未换装/战损时必须沿用当前 packId，禁止无故反复 exit 再 enter。',
  '- cameraShake：{amplitude: 8..32, durationMs: 180..450}。仅限爆炸/重击/惊雷/剧烈撞击，单楼建议 ≤ 2 次，严禁普通对话滥用震屏。',
  '- flash：{color: "#ffffff"|"#cc2222", durationMs: 120..220}。刀光/炮火/闪电用闪白，受创用闪红；严禁连续两拍强闪。',
  '- fade：{direction: "out"|"in", color: "#000000", durationMs: 250..600}。用于转场/时间跳跃/昏迷；fade out 后必须衔接切场与 fade in，禁止遗留黑屏。',
  '- bgeffect：{name: "rain"|"snow"|"embers"|"dust"|"fog"|"sparkles"|"none"}。持续环境粒子开场设一次、室内或转场显式设 "none" 关闭；禁止叠加矛盾天气（如雨+雪）。',
  '- effect：{name: "slash"|"spark"|"glitch", durationMs?: 160..420}。瞬时战斗斩击/火星/信号干扰，常与 cameraShake + flash 组合，切忌喧宾夺主。',
  '- curtain：{alpha: 0..0.65}。心理独白或压迫气氛轻压暗幕（0.3-0.45），结束恢复 0。',
  '- subtitle / sticker：仅用于单拍地点/时间切换报幕或极短心理浮字（推进至下一拍或下一次 stage.set 时会自动淡出回收）；使用 subtitle 报幕地点/时间时，严禁在同一拍的 text 对话框中机械重复完全相同的地点名，也严禁把长段正常对话塞进 subtitle。',
  '- decision：{options: string[]}。仅当原楼层末尾确有玩家对话选项块（hint=probable_choices）时，将其原意提炼为 2-6 个选项放在终拍；无选项时严禁编造。',
].join('\n');

export const FULL_EFFECTOR_PLAYBOOK_MD = [
  '# 《明日方舟》舞台演出效果器详版手册（/docs/effectors.md）',
  '',
  '## 1. 场景与音乐（background / bgm / sfx）',
  '- **background**：仅使用词典或 `/catalog/backgrounds.tsv` 中的真实 ID。转场推荐组合：`fade(out, 300ms)` → 下一拍设新 `background` + `fade(in, 350ms)`。',
  '- **bgm**：平静对话、紧张对峙、高燃战斗、悲伤离别各选一首；同场聊天无需频繁切曲。',
  '- **sfx**：用于瞬时拟声点缀（枪声、金属碰撞、警报、脚步、雨雷）。',
  '',
  '## 2. 角色立绘与焦点（actors / focus）',
  '- **槽位规范**：单人出场用 `slot: 1`；两人对话用 `slot: 0`（左）与 `slot: 2`（右）；三人同屏用 `0 / 1 / 2`。',
  '- **动作**：初次登场 `enter`；已在场切换表情或形态用 `pose`（保持 `portraitId` 不变除非出现换装/战损/回忆）；离场 `exit`。',
  '- **焦点**：`focus` 设为当前说话人槽位号；旁白或众人齐声可用 `"all"` 或 `"none"`。',
  '',
  '## 3. 镜头与屏幕反馈（cameraShake / flash / fade / curtain）',
  '- **cameraShake**：轻震 `{amplitude: 10, durationMs: 200}`；重击/爆炸 `{amplitude: 26, durationMs: 360}`。单楼最多 1–2 次。',
  '- **flash**：闪白 `#ffffff`（120–180ms）表现刀光/闪光弹/记忆闪回；闪红 `#cc2222`（150–220ms）表现受击。',
  '- **fade**：场景切换 `{direction: "out", color: "#000000", durationMs: 300}` → `{direction: "in", color: "#000000", durationMs: 350}`。',
  '- **curtain**：压暗幕布 `{alpha: 0.35}` 烘托回忆、心理独白或压迫氛围；恢复正常对话设 `{alpha: 0}`。',
  '',
  '## 4. 程序化粒子与特效（bgeffect / effect）',
  '- **bgeffect（持续环境粒子）**：支持 `rain`（雨）、`snow`（雪）、`embers`（火星余烬）、`dust`（尘埃浮粒）、`fog`（薄雾）、`sparkles`（光斑）、`none`（清除全部环境粒子）。室内场景慎用雨雪。',
  '- **effect（瞬时特效）**：支持 `slash`（利刃斩击）、`spark`（电光火花）、`glitch`（信号故障干扰）。推荐组合：`effect: {name: "slash"}` + `flash: {color: "#ffffff", durationMs: 140}` + `cameraShake: {amplitude: 16, durationMs: 220}`。',
  '',
  '## 5. 特殊排版与分支（subtitle / sticker / decision）',
  '- **subtitle**：居中无框报幕（如 `罗德岛本舰 · 医疗部 03:15`），短句 1–2 行，勿用于长段正文。',
  '- **decision**：当原楼层包含 `probable_choices` 区块时，保留原选项措辞输出 `{options: ["选项一", "选项二"]}` 供玩家在剧场直接点选。',
  '',
  '## 6. 节拍长度与导演记事板（director.scratchpad）',
  '- **节拍字数**：每拍 `text` 严格控制在 **40–90 字**（舒适上限 100 字），长段旁白必须按语义自然拆成多条连续节拍，绝不把整段数百字塞进单框。',
  '- **导演记事板**：末行可输出 `{"slice": <n>, "op": "director.scratchpad", "payload": {"note": "..."}}`（≤ 300 字），记录「当前场景时间 / 在场与近期角色状态 / 氛围与伏笔」，供下一楼无状态延续。',
].join('\n');
