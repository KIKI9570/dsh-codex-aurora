/**
 * dsh-codex-aurora — 客户端半边
 *
 * 把 DSH 官方模型菜单里的**「推理等级」那一行**改造成 Codex 风格滑条：
 *   · 那一行加高上下内距、允许折行，滑条作为第二行铺满整行宽度
 *   · 普通档位一律纯蓝 #339CFF；**只有最高档**才叠上紫罗兰层 + 流动的极光 + 星点
 *   · 最高档 = 静止底色渐变 + 12 个灰度光斑做 luminosity 混合（只有亮度在流动）+ 各自在小区域里游走的星点
 *   · 星点**亮度恒定**、只移动不闪烁
 *   · 从别处拖到最高档时：紫层从右向左擦入（2s），星点延后滑入；拖走时星点向左飞出
 *   · 松手 / 键盘切档时旋钮用弹簧吸附到档位（不是瞬移）
 *   · 输入框工具行**不加任何东西**（原来的胶囊已撤掉）
 *
 * ── 官方那一行的确切形状（来自 app.asar 源码，本插件用到的锚点）──────────
 *
 *   席（官方 ModelSelect 的 trigger）：
 *     <button aria-haspopup="menu" aria-expanded={open} aria-controls={`${id}-menu`}>
 *   菜单（portal 到 body 的 MenuSurface）：
 *     <… role="menu" id={`${id}-menu`}>                       ← 用 aria-controls + id 定位，比 class 稳
 *       <button role="menuitem"> 模型 … </button>
 *       <button role="menuitem"> 推理等级 <span>High</span> <svg/> </button>   ← 目标行
 *       <button role="menuitem" data-model-menu-pane="…"> 智能体团队协作 … </button>
 *   模型和等级子面板使用 `menuitemradio`。新版根面板的扩展项可以用
 *   `data-model-menu-pane` 标记，从内置选项中排除。
 *
 * ── 三条纪律 ────────────────────────────────────────────────────────────
 *  1. **只动那一行**：只写 4 个内联样式（height/flex-wrap/padding-block）+ 往行里 append 一个容器；
 *     关菜单或卸载时逐个还原，不碰官方其它 DOM、不碰官方 class。
 *  2. **fail-open**：任何一步找不到（没有 aria-controls、没有推理等级、会话作用域没就绪…）
 *     就什么都不做 —— 官方菜单保持原样，绝不因为本插件而点不开。
 *  3. **绝不注入消息**：不监听 agent/pre-step、不 append 会话事件、不构造消息
 *     （同类插件在这里踩过 V4 会话准入的坑，本插件结构上不存在这条路）。
 */
window.__ModuleLoader__.load({
  id: "dsh-codex-aurora",
  factory: function (require) {
    var module = { exports: {} };
    var exports = module.exports;

    var React = require("react");
    var ReactDOM = require("react-dom");

    var PACKAGE_ID = "dsh-codex-aurora";
    /** 仍然注册一个（不可见的）插槽条目：它是**每会话**拿到 sessionId 与 ctx 的立足点。 */
    var SLOT_NAME = "conversation.input.right";
    var ENTRY_ID = "codex-aurora";
    var ENTRY_ORDER = 40;
    /** 「加高那一栏的上下距离」。 */
    var ROW_PADDING_BLOCK = "10px";
    /** 官方那一行的中文/英文文案（形状锚点之一；认不出就按官方固定顺序取第 2 个 menuitem）。 */
    var EFFORT_ROW_LABELS = ["推理等级", "Effort"];
    /** 提交后等宿主真实回报的上限；超时回滚并提示，不继续假装已生效。 */
    var COMMIT_DEADLINE_MS = 10000;
    /** 目录解析失败时的退避重试序列（毫秒，累计约 9 秒）。 */
    var RETRY_DELAYS = [60, 240, 540, 960, 1500, 3000, 3000];
    var STYLE_MARKER = PACKAGE_ID;

    /* ── 尺寸与速率常量：**必须声明在 CSS 数组之前**，因为样式表要插值它们 ──
       （踩过一次：CSS 数组先于常量求值，样式里写进去的是 `height:undefinedpx`，
       真机上轨道会塌成 0 高。测试里对轨道高/旋钮直径的断言就是为这个加的。） */
    /**
     * 轨道高度（px）。官方样式表：轨道 24、旋钮 28 —— **旋钮比轨道高 4px**，上下各溢出 2px。
     * （录屏是 150% 缩放，量到的约 36 / Ø42 换算回来正是这两个值。）
     */
    var TRACK_HEIGHT = 24;
    var KNOB_SIZE = 28;
    /** 旋钮半径。圆心在两端各留出这个半径，圆圈才不会顶出轨道被菜单裁掉。 */
    var KNOB_RADIUS = KNOB_SIZE / 2;
    var BURST_ENDS = [
      [-3, -34], [15, -29], [30, -19], [34, -2], [26, 20], [12, 31], [-6, 34], [-22, 26],
      [-32, 9], [-32, -10], [-21, -26], [7, -24], [24, -9], [20, 10], [-9, 21], [-25, -5],
    ];
    var BURST_COUNT = BURST_ENDS.length;
    // 横向有疏有密，两端留出星点自身的游走空间。
    var STAR_ANCHORS = [7.5, 10.8, 16.9, 23.6, 30.2, 41.8, 46.4, 49.2, 52.7, 58.3, 64.5, 75.4, 86.2, 92.1];
    /**
     * 旋钮 / 填充的吸附弹簧（官方 framer-motion：stiffness 300、damping 27、mass 1）。
     * 欠阻尼 ζ≈0.78：约 0.29s 冲到并过冲 2%，0.5s 落定。按解析解取 0.6s、25 段。
     */
    var SPRING_EASE = "linear(0, 0.05, 0.1664, 0.3107, 0.4581, 0.5938, 0.7101, 0.8045, 0.8775, 0.9312, 0.9689, 0.9937, 1.0087, 1.0167, 1.0198, 1.0198, 1.018, 1.0152, 1.0123, 1.0094, 1.0069, 1.0048, 1.0031, 1.0018, 1.0009, 1)";
    /**
     * 最高档判定阈值：`pctFromIndex(末档, n)` 恒等于 1，其余档位 ≤ 1 − 1/(n−1)。
     * 所以「pct ≥ 这个值」等价于「停在最高档」，与档位数无关。
     */
    var MAX_PCT = 0.999;

    /** 普通档位填充色 = 官方的 `#0285FF`（官方录屏实测 (0,131,254)；只有最高档是紫的，其余全蓝）。 */
    var COLOR_BLUE = [2, 133, 255];
    /**
     * 普通档位的**文字**蓝：#0285FF 当文字对白底只有 3.05:1，略低于 3:1 的线，
     * 所以文字单独深一档（#0267CC，4.6:1）—— 肉眼分不出来，对比度够了。
     */
    var COLOR_TEXT_BLUE = [2, 103, 204];
    /** 最高档文字紫（实机 #924FF7）：对白底 ≈3.4:1、对深色底 ≈5.6:1，两种主题都读得清。 */
    var COLOR_TEXT_VIOLET = [146, 79, 247];
    /**
     * 最高档底色 = 官方的静止渐变：`mix(蓝 60%, 紫) → 紫 55% → mix(紫 72%, 蓝)`，
     * 蓝 #0285FF、紫 #924FF7，展开即下面这三个色标。
     */
    var MAX_FILL_GRADIENT = "linear-gradient(90deg,#3c6ffc 0%,#924ff7 55%,#6a5ef9 100%)";
    /**
     * 极光 = 一层**灰度光斑**（`mix-blend-mode: luminosity`）：色相与饱和度取底色渐变的，
     * 只有亮度在流动 —— 与官方 WebGL 画布的混合方式相同。
     * 12 个光斑的中心、摆幅、周期逐个照搬官方着色器（见 AURORA_BLOBS）；
     * 底色灰度 AURORA_BASE、叠色强度 AURORA_ALPHA、横向半径 AURORA_RADIUS 是对照两段录屏的统计量校准出来的
     * （模拟值：1 秒亮度变化 18.0 级 / 官方 17.6，整条明暗 93~157 / 官方 97~157，空间半宽 16.5% / 官方 16.4%）。
     */
    var AURORA_SPEED = 0.54;
    var AURORA_BASE = 135;
    var AURORA_ALPHA = 0.9;
    var AURORA_RADIUS = 0.345;
    /**
     * 每个光斑：[中心x, 中心y, 摆幅x, 摆幅y, 角频率x, 角频率y, 脉动角频率, 亮度, 奇偶]。
     * 比例 0..1（x 相对轨道宽，y 相对 24px/0.18），角频率 rad/s。官方着色器里奇数号 x=sin/y=cos，偶数号相反。
     */
    var AURORA_BLOBS = [
      [0.18, 0.36, 0.18, 0.42, 0.525, 0.625, 0.91, 0.5105, 1],
      [0.34, 0.62, 0.24, 0.38, 0.775, 0.5875, 1.07, 0.7730, 0],
      [0.52, 0.30, 0.28, 0.36, 0.475, 0.725, 0.76, 0.1302, 1],
      [0.70, 0.68, 0.24, 0.36, 0.675, 0.5125, 1.18, 0.1286, 0],
      [0.88, 0.36, 0.16, 0.40, 0.925, 0.800, 1.03, 0.2872, 1],
      [0.12, 0.72, 0.20, 0.30, 0.600, 0.875, 0.83, 0.6053, 0],
      [0.30, 0.44, 0.22, 0.42, 0.725, 0.650, 1.24, 0.6673, 1],
      [0.46, 0.72, 0.26, 0.32, 0.850, 0.700, 0.96, 0.3352, 0],
      [0.60, 0.26, 0.28, 0.38, 0.550, 0.750, 1.11, 0.7817, 1],
      [0.76, 0.54, 0.22, 0.40, 0.625, 0.825, 0.72, 0.4583, 0],
      [0.92, 0.66, 0.15, 0.30, 0.875, 0.575, 1.29, 0.4601, 1],
      [0.06, 0.32, 0.14, 0.40, 0.500, 0.750, 0.88, 0.1448, 0],
    ];
    /** 官方画布比轨道上下各多 1px（26px 高），着色器 1 个 uv.y 单位 = 26px / 0.18。 */
    var AURORA_Y_PX = 144.4;

    /* ════════════════════════════ 样式 ════════════════════════════ */

    /*
     * 颜色一律走 DSH 自己的设计令牌（`--dsw-*`），浅色/深色自动跟随。
     * 蓝色强调色用 `--dsw-alias-state-business-primary`（深色下 = deepseek-400 #7aaaff），
     * 回退到 blue-450 #4d93f8 —— 也就是参考图里那条轨道的蓝。
     */
    var CSS = [
      /* 注入进官方那一行的容器：折行到第二行并铺满整行 */
      ".ces-inline{--ces-accent:var(--dsw-alias-state-business-primary,var(--dsw-static-blue-450,#4d93f8));box-sizing:border-box;flex-basis:100%;width:100%;min-width:0}",
      /* 轨道是尺寸容器：最高档层的渐变 / 光斑 / 星点都用 cqw 锚定在**整条轨道**上，
         紫层与星点层只负责"窗口"（宽度跟着填充走），右缘被裁掉时内容不会跟着压缩。 */
      ".ces-track{position:relative;box-sizing:border-box;height:" + TRACK_HEIGHT + "px;margin-top:2px;border-radius:999px;corner-shape:round;background:var(--dsw-alias-border-l1,rgba(15,17,21,.08));box-shadow:inset 0 0 0 .5px var(--dsw-alias-border-l2,rgba(15,17,21,.16));cursor:pointer;touch-action:none;user-select:none;-webkit-user-select:none;container-type:inline-size}",
      ".ces-track:focus-visible{outline:var(--dsw-focus-ring-width,2px) solid var(--dsw-focus-ring-color,var(--ces-accent));outline-offset:2px}",
      ".ces-track[data-locked='1']{opacity:.5;cursor:default}",
      ".ces-track[data-locked='1'] .ces-knob{cursor:default}",
      /* 填充**永远是纯蓝**（紫罗兰只来自最高档层，这样擦入时左边露出来的才是蓝）。
         不拖动时宽度用弹簧过渡到档位；拖动中关掉过渡，旋钮才跟手。 */
      ".ces-fill{position:absolute;top:0;bottom:0;left:0;border-radius:999px;corner-shape:round;pointer-events:none;background:" + rgbOf(COLOR_BLUE) + ";transition:width .6s " + SPRING_EASE + ",opacity .3s ease}",
      ".ces-track[data-dragging='1'] .ces-fill,.ces-track[data-dragging='1'] .ces-stars{transition:none}",
      ".ces-tick{position:absolute;top:50%;width:4px;height:4px;margin:-2px 0 0 -2px;border-radius:50%;corner-shape:round;background:color-mix(in srgb,var(--dsw-alias-label-secondary,#777981) 50%,transparent);pointer-events:auto;transition:transform .4s ease,opacity .4s ease .1s}",
      ".ces-tick[data-on='1']{background:rgba(255,255,255,.3)}",
      ".ces-tick::before{content:'';position:absolute;inset:-6px}",
      ".ces-track:not([data-pressed='1']) .ces-tick:hover{transform:scale(2);filter:brightness(.85)}",
      ".ces-inline[data-energy='1'] .ces-tick{opacity:0;transform:scale(.75)}",
      ".ces-knob{position:absolute;top:50%;width:" + KNOB_SIZE + "px;height:" + KNOB_SIZE + "px;margin:" + (-KNOB_RADIUS) + "px 0 0 " + (-KNOB_RADIUS) + "px;border-radius:50%;corner-shape:round;background:#fff;box-shadow:0 0 2px rgba(0,0,0,.10),0 0 0 .5px var(--dsw-alias-border-l2,rgba(0,0,0,.10));cursor:grab;z-index:2;transition:left .6s " + SPRING_EASE + ",scale .15s ease-out}",
      ".ces-track[data-dragging='1'] .ces-knob{transition:scale .15s ease-out;cursor:grabbing}",
      ".ces-track[data-dragging='1'] .ces-energy{transition:opacity .3s ease}",
      ".ces-knob:hover,.ces-track[data-pressed='1'] .ces-knob{scale:" + (32 / KNOB_SIZE) + "}",
      ".ces-error{margin-top:6px;font-size:11px;line-height:16px;color:var(--dsw-alias-state-error-primary,#e5484d)}",
      /* ── 最高档层：静止底色渐变 + 灰度极光 ─────────────────────────────
         opacity 负责进出（官方 .3s）。2s 从右向左擦入（软边 120px）用 GPU 合成器 transform 实现：
         .ces-wipe 上是**固定不变**的 120px 羽化遮罩（只栅格化一次成贴图），播放时只平移 wipe 层、
         同时反向等量平移 content 层让内容与 WebGL 画布在屏幕上保持静止。与旧的 --ces-reveal 公式完全等价，
         但不再每帧重算 mask-image 渐变并与混合模式的画布重绘。 */
      ".ces-energy{position:absolute;top:0;bottom:0;left:0;border-radius:999px;corner-shape:round;overflow:hidden;pointer-events:none;isolation:isolate;opacity:var(--ces-energy,0);transition:opacity .3s ease;background:transparent}",
      // 羽化遮罩只在 2s 擦入期间挂载：静止时 T=0，遮罩的透明段落在轨道外，本就不产生任何视觉差异，
      // 却会让 Electron/Windows 合成器每帧多合成一张带 mask 的离屏层（叠加动态皮肤/模糊弹层时尤其贵）。
      // 同理不常驻 will-change：WAAPI 的 transform 动画会被自动提升为合成层。
      ".ces-wipe{position:absolute;left:-120px;top:0;bottom:0;width:calc(100% + 120px)}",
      ".ces-energy[data-wiping='1'] .ces-wipe{mask-image:linear-gradient(90deg,transparent 0px,#000 120px,#000 100%);mask-size:100% 100%;mask-repeat:no-repeat}",
      ".ces-energy-content{position:absolute;left:120px;top:0;bottom:0;width:calc(100% - 120px);background:" + MAX_FILL_GRADIENT + ";background-size:100% 100%;background-size:100cqw 100%}",
      /* 极光：灰度层（中灰底 + 12 个光斑）整体 luminosity 混合 —— 只有亮度在流动，色相/饱和度取底色渐变的。
         --ces-g 底色灰度、--ces-a 光斑强度、--ces-r 光斑横向半径：对照官方录屏统计量校准的三个自由参数。 */
      ".ces-aurora{position:absolute;left:0;top:0;height:100%;width:100%;width:100cqw;overflow:hidden;pointer-events:none;mix-blend-mode:luminosity;background:rgb(var(--ces-g),var(--ces-g),var(--ces-g));--ces-g:" + AURORA_BASE + ";--ces-a:" + AURORA_ALPHA + ";--ces-r:" + AURORA_RADIUS + "}",
      ".ces-blob{position:absolute;pointer-events:none}",
      ".ces-inline[data-energy='0'] .ces-blob,.ces-aurora-canvas[data-rendered='1'] + .ces-aurora .ces-blob{animation-play-state:paused}",
      /* 星点以轨道为坐标系，填充宽度只决定裁切范围。 */
      ".ces-stars{position:absolute;top:0;bottom:0;left:0;border-radius:999px;corner-shape:round;overflow:hidden;pointer-events:none;transition:width .6s " + SPRING_EASE + "}",
      ".ces-stars__in{position:absolute;inset:0}",
      ".ces-stars__in[data-phase='entering']{animation:ces-stars-in .35s cubic-bezier(.42,0,.58,1) .15s both}",
      "@keyframes ces-stars-in{from{opacity:0;transform:translateX(28px)}to{opacity:1;transform:none}}",
      ".ces-star{position:absolute;top:12px;width:3px;height:3px;margin:-1.5px 0 0 -1.5px;border-radius:50%;corner-shape:round;background:#ffffffb8;box-shadow:0 0 5px #ffffff57;transition:translate 0s cubic-bezier(.45,0,.55,1)}",
      ".ces-burst{position:absolute;top:50%;width:0;height:0;pointer-events:none;z-index:1;transition:left .6s " + SPRING_EASE + "}",
      ".ces-track[data-dragging='1'] .ces-burst{transition:none}",
      ".ces-burst-spark{position:absolute;inset:-2.5px auto auto -2.5px;width:5px;height:5px;border-radius:50%;corner-shape:round;background:var(--ces-burst-color,#924ff7);opacity:0;animation:ces-burst-out .62s cubic-bezier(.25,1,.5,1) var(--ces-burst-delay,0ms) both}",
      "@keyframes ces-burst-out{0%{opacity:0;transform:scale(.25)}22%{opacity:1;transform:scale(1.28)}100%{opacity:0;transform:translate(var(--ces-burst-x),var(--ces-burst-y)) scale(.55)}}",
      ".ces-aurora-canvas{display:none;width:100cqw;height:100%;position:absolute;inset:0 auto 0 0;pointer-events:none;mix-blend-mode:luminosity}",
      ".ces-aurora-canvas[data-rendered='1']{display:block}",
      ".ces-aurora-canvas[data-rendered='1'] + .ces-aurora{visibility:hidden}",
      // 单档模式：推理等级第二行一条整宽的「最高档能量条」——无滑条、无刻度、无旋钮、无图标
      ".ces-single-bar{position:relative;box-sizing:border-box;height:" + TRACK_HEIGHT + "px;margin-top:2px;border-radius:999px;corner-shape:round;background:var(--dsw-alias-border-l1,rgba(15,17,21,.08));box-shadow:inset 0 0 0 .5px var(--dsw-alias-border-l2,rgba(15,17,21,.16));overflow:hidden;user-select:none;-webkit-user-select:none;container-type:inline-size;cursor:pointer;outline:none;transition:box-shadow .2s ease,opacity .2s ease}",
      ".ces-single-bar[data-active='1']{cursor:default}",
      ".ces-single-bar[data-locked='1']{opacity:.5;cursor:default}",
      ".ces-single-bar:not([data-active='1']):not([data-locked='1']):hover{box-shadow:inset 0 0 0 1px var(--dsw-alias-label-tertiary,rgba(110,116,128,.45)),0 0 0 3px rgba(60,111,252,.08)}",
      ".ces-single-bar:focus-visible{outline:var(--dsw-focus-ring-width,2px) solid var(--dsw-focus-ring-color,var(--ces-accent));outline-offset:2px}",
      "@media (prefers-reduced-motion: reduce){.ces-fill,.ces-knob,.ces-energy,.ces-wipe,.ces-stars,.ces-stars__in[data-phase],.ces-blob,.ces-tick{transition:none;animation:none}.ces-knob:hover,.ces-track[data-pressed='1'] .ces-knob{scale:1}.ces-stars,.ces-burst,.ces-aurora-canvas[data-rendered='1']{display:none}.ces-aurora-canvas[data-rendered='1'] + .ces-aurora{visibility:visible}}",
    ].join("\n");

    /**
     * 极光光斑的 CSS：每个光斑一条规则（位置 / 尺寸 / 高斯剖面的径向渐变 / 三条动画）+ 三条关键帧。
     * 横向 = transform、纵向 = translate、脉动 = opacity，三者互不覆盖，都是合成器动画。
     * 用 `alternate` + ease-in-out 近似正弦（去程时长 = π/ω，位移 ≈ −A·cos(ω·τ)）；
     * 负延迟定相位，使 t=0 时与官方着色器一致：奇数号 x=sin、y=cos、脉动=sin，偶数号 x=cos、y=sin、脉动=cos。
     */
    var AURORA_CSS = (function buildAuroraCss() {
      var Ry = 74; // 纵向半径（px）：官方 exp(-12·dy²)，1/e 半径 41.7px
      var out = [];
      for (var i = 0; i < AURORA_BLOBS.length; i += 1) {
        var b = AURORA_BLOBS[i];
        var odd = b[8] === 1;
        var gray = Math.round(255 * Math.pow(b[7], 0.828)); // 着色器末尾两次 pow（0.9、0.92）
        var stops = [];
        for (var k = 0; k <= 4; k += 1) {
          var d = k / 5;
          stops.push("rgba(" + gray + "," + gray + "," + gray + ",calc(var(--ces-a) * " + Math.exp(-3.125 * d * d).toFixed(3) + ")) " + (d * 100).toFixed(0) + "%");
        }
        stops.push("rgba(" + gray + "," + gray + "," + gray + ",0) 100%");
        var tx = Math.PI / b[4];
        var ty = Math.PI / b[5];
        var tp = Math.PI / b[6];
        var ax = (b[2] * 100).toFixed(2);
        var ay = (b[3] * AURORA_Y_PX).toFixed(1);
        // 着色器 y 轴向上、0.40 在画布底边：换算成"距轨道顶边"的 px（画布顶边比轨道高 1px）
        var top = TRACK_HEIGHT + 1 + (0.4 - b[1]) * AURORA_Y_PX;
        out.push(
          ".ces-blob-" + i + "{left:" + (b[0] * 100).toFixed(2) + "cqw;top:" + top.toFixed(1) + "px;width:calc(var(--ces-r) * 200%);height:" + (2 * Ry) + "px;margin:" + (-Ry) + "px 0 0 calc(var(--ces-r) * -100%);background:radial-gradient(closest-side," + stops.join(",") + ");" +
            "animation:ces-blob-x-" + i + " " + tx.toFixed(2) + "s ease-in-out " + (-tx * (odd ? 0.5 : 1)).toFixed(2) + "s infinite alternate," +
            "ces-blob-y-" + i + " " + ty.toFixed(2) + "s ease-in-out " + (-ty * (odd ? 0 : 1.5)).toFixed(2) + "s infinite alternate," +
            "ces-blob-pulse-" + i + " " + tp.toFixed(2) + "s ease-in-out " + (-tp * (odd ? 0.5 : 1)).toFixed(2) + "s infinite alternate}",
          "@keyframes ces-blob-x-" + i + "{from{transform:translateX(-" + ax + "cqw)}to{transform:translateX(" + ax + "cqw)}}",
          "@keyframes ces-blob-y-" + i + "{from{translate:0 " + (-ay) + "px}to{translate:0 " + ay + "px}}",
          "@keyframes ces-blob-pulse-" + i + "{from{opacity:.4}to{opacity:1}}",
        );
      }
      return out.join("\n");
    })();

    /** 极光的 12 个光斑节点（静态，渲染时直接复用）。按中心 x 从左到右叠放（校准时这个顺序最贴近官方）。 */
    var AURORA_NODES = AURORA_BLOBS.map(function (blob, i) { return i; })
      .sort(function (a, b) { return AURORA_BLOBS[a][0] - AURORA_BLOBS[b][0]; })
      .map(function (i) {
        return React.createElement("span", { key: "blob-" + i, className: "ces-blob ces-blob-" + i, "data-ces-part": "blob" });
      });

    /** 把样式挂进文档（幂等）。卸载清理由 apply 注册的 ctx.effect 清理函数调 uninstallStyles 完成。 */
    function installStyles() {
      try {
        if (typeof document === "undefined" || !document.head) return null;
        var existing = document.querySelector('style[data-plugin-css="' + STYLE_MARKER + '"]');
        if (existing) {
          // HMR 热替换模块时旧 <style> 还在文档里：内容不同必须就地刷新，
          // 否则新加的 class 没有样式，绝对定位子层会跑出宿主卧到整个弹窗上。
          if (existing.textContent !== CSS) existing.textContent = CSS;
          return existing;
        }
        var style = document.createElement("style");
        style.setAttribute("data-plugin-css", STYLE_MARKER);
        style.textContent = CSS;
        document.head.appendChild(style);
        return style;
      } catch (error) {
        /* 样式失败只影响观感，绝不影响功能 */
        return null;
      }
    }

    /** 卸载/禁用插件时移除本插件的样式标签，不往文档里留残余样式。 */
    function uninstallStyles() {
      try {
        if (typeof document === "undefined" || typeof document.querySelectorAll !== "function") return;
        var nodes = document.querySelectorAll('style[data-plugin-css="' + STYLE_MARKER + '"]');
        for (var i = 0; i < nodes.length; i += 1) {
          var node = nodes[i];
          if (node && node.parentNode && typeof node.parentNode.removeChild === "function") node.parentNode.removeChild(node);
        }
      } catch (error) {
        /* 清理失败也不抛给宿主 */
      }
    }

    /* ════════════════════════ 纯函数（可离线单测）════════════════════════ */

    var EMPTY_SNAPSHOT = Object.freeze({
      current: null,
      groups: [],
      failures: [],
      status: "idle",
      pending: null,
      error: null,
      retainedEffort: undefined,
    });

    /** 在目录快照里找到当前模型条目（groups[].models[]）。 */
    function modelOf(state) {
      var current = state && state.current;
      if (!current || typeof current.provider !== "string" || typeof current.model !== "string") return null;
      var groups = state && Array.isArray(state.groups) ? state.groups : [];
      for (var i = 0; i < groups.length; i += 1) {
        var group = groups[i];
        if (!group || group.id !== current.provider) continue;
        var models = Array.isArray(group.models) ? group.models : [];
        for (var j = 0; j < models.length; j += 1) {
          if (models[j] && models[j].id === current.model) return models[j];
        }
      }
      return null;
    }

    /** 当前模型真实可用的档位列表（官方 id + 官方显示名，按目录顺序）。 */
    function levelsOf(state) {
      var model = modelOf(state);
      var efforts = model && model.reasoning && Array.isArray(model.reasoning.efforts) ? model.reasoning.efforts : [];
      var out = [];
      for (var i = 0; i < efforts.length; i += 1) {
        var effort = efforts[i];
        if (!effort || typeof effort.id !== "string" || effort.id.length === 0) continue;
        out.push({
          id: effort.id,
          name: typeof effort.name === "string" && effort.name.length > 0 ? effort.name : effort.id,
        });
      }
      return out;
    }

    /**
     * 当前**生效**的档位 id：显式设置优先；没设置过就是模型的默认档
     * （与官方 `syncInputs()` 的 `effort = intended.reasoningEffort ?? reasoning.defaultEffort` 同款）。
     */
    function effectiveEffortId(state) {
      var current = state && state.current;
      if (current && typeof current.reasoningEffort === "string" && current.reasoningEffort.length > 0) {
        return current.reasoningEffort;
      }
      var model = modelOf(state);
      var fallback = model && model.reasoning && model.reasoning.defaultEffort;
      return typeof fallback === "string" && fallback.length > 0 ? fallback : null;
    }

    function indexOfLevel(levels, id) {
      if (typeof id !== "string") return -1;
      for (var i = 0; i < levels.length; i += 1) if (levels[i].id === id) return i;
      return -1;
    }

    /** 启动补选的具体档位：medium 优先（Codex 常用默认），其次 high、第一个非 off 档，兜底第一档。 */
    function pickStartupLevel(levels) {
      if (!Array.isArray(levels) || levels.length === 0) return null;
      var i;
      for (i = 0; i < levels.length; i += 1) {
        if (levels[i] && !isOffLevel(levels[i]) && String(levels[i].id).toLowerCase() === "medium") return levels[i].id;
      }
      for (i = 0; i < levels.length; i += 1) {
        if (levels[i] && !isOffLevel(levels[i]) && String(levels[i].id).toLowerCase() === "high") return levels[i].id;
      }
      for (i = 0; i < levels.length; i += 1) {
        if (levels[i] && typeof levels[i].id === "string" && !isOffLevel(levels[i])) return levels[i].id;
      }
      return typeof levels[0].id === "string" ? levels[0].id : null;
    }

    function clamp01(value) {
      if (!(value > 0)) return 0; // 同时挡住 NaN
      return value > 1 ? 1 : value;
    }

    /** 百分比 → 最近档位下标（滑条连续，档位离散，所以必须吸附）。 */
    function indexFromPct(pct, count) {
      if (count <= 1) return 0;
      return Math.max(0, Math.min(count - 1, Math.round(clamp01(pct) * (count - 1))));
    }

    /** 档位下标 → 该档位在轨道上的百分比（刻度点与旋钮永远对齐）。 */
    function pctFromIndex(index, count) {
      if (count <= 1) return 0;
      var safe = Math.max(0, Math.min(count - 1, index));
      return safe / (count - 1);
    }

    function errorText(error) {
      if (error === null || error === undefined) return "档位切换失败";
      if (typeof error === "string") return error;
      if (typeof error.message === "string" && error.message.length > 0) return error.message;
      if (typeof error.code === "string" && error.code.length > 0) return error.code;
      return String(error);
    }

    /* ─────────────────── 最高档能量层：参数与强度曲线 ─────────────────── */

    CSS += "\n" + AURORA_CSS + "\n" + (function buildParticleCss() {
      var rules = [];
      for (var i = 0; i < STAR_ANCHORS.length; i += 1) {
        var left = STAR_ANCHORS[i];
        var scale = 0.5 + 0.45 * starHash01(i, 12);
        var opacity = 0.4 + 0.6 * starHash01(i, 11);
        var initial = starStep(function (index) { return starHash01(i, 29 + index); });
        rules.push(".ces-star-" + i + "{left:" + left.toFixed(2) + "cqw;opacity:" + opacity.toFixed(3)
          + ";transform:scale(" + scale.toFixed(3) + ");translate:" + initial.x + "px " + initial.y + "px}");
      }
      var delays = [0, 8, 0, 12, 0, 10, 0, 14, 0, 8, 0, 6, 0, 10, 0, 12];
      for (var j = 0; j < BURST_COUNT; j += 1) {
        var color = j % 4 === 2 ? "#7859f8" : j % 4 === 0 && j > 0 ? "#6460fa" : "#924ff7";
        rules.push(".ces-burst-spark-" + j + "{--ces-burst-x:" + BURST_ENDS[j][0]
          + "px;--ces-burst-y:" + BURST_ENDS[j][1] + "px;--ces-burst-color:" + color
          + ";--ces-burst-delay:" + delays[j] + "ms}");
      }
      return rules.join("\n");
    })();

    function starStep(random) {
      return {
        x: Math.round((random(0) - 0.5) * 8),
        y: Math.round((random(1) - 0.5) * 14),
        duration: 1280 + random(2) * 1920,
      };
    }

    function startStarMotion(layer) {
      if (!layer || typeof window.setTimeout !== "function") return undefined;
      var timers = Array.from(layer.children, function (star) {
        var timer = window.setTimeout(next, Math.random() * 800);
        function next() {
          var step = starStep(Math.random);
          star.style.transitionDuration = step.duration + "ms";
          star.style.translate = step.x + "px " + step.y + "px";
          timer = window.setTimeout(next, step.duration);
        }
        return function () { window.clearTimeout(timer); };
      });
      return function () { timers.forEach(function (stop) { stop(); }); };
    }

    /**
     * 最高档 2s 从右向左软边擦入（纯合成器 transform，不重绘 mask-image）：
     * wipe 层左偏 120px、自带静态 120px 羽化遮罩，位移 S = 轨道宽 + 120 使羽化终点（#000 起点）落在屏幕 x = S − 120 + 120 = S 处；
     * content 层反向平移相同距离，保证底色渐变与 WebGL 画布始终停在轨道原坐标 [0, W]。卸载/重播时 cancel 即复位到静止满铺。
     */
    function playAuroraWipe(wipeEl, contentEl, trackEl) {
      if (!wipeEl || !contentEl || typeof wipeEl.animate !== "function" || typeof contentEl.animate !== "function") return undefined;
      var w = trackEl ? (trackEl.clientWidth || trackEl.offsetWidth || 0) : 0;
      if (!(w > 0)) return undefined;
      var span = w + 120;
      var timing = { duration: 2000, easing: "ease", fill: "both" };
      var energyEl = wipeEl.parentElement || null;
      if (energyEl && typeof energyEl.setAttribute === "function") energyEl.setAttribute("data-wiping", "1");
      var a = null;
      var b = null;
      try {
        a = wipeEl.animate([{ transform: "translateX(" + span + "px)" }, { transform: "translateX(0px)" }], timing);
        b = contentEl.animate([{ transform: "translateX(" + (-span) + "px)" }, { transform: "translateX(0px)" }], timing);
      } catch (error) {
        try { if (a) a.cancel(); } catch (e1) {}
        try { if (b) b.cancel(); } catch (e2) {}
        if (energyEl && typeof energyEl.removeAttribute === "function") energyEl.removeAttribute("data-wiping");
        return undefined;
      }
      var clear = function () {
        if (energyEl && typeof energyEl.removeAttribute === "function") energyEl.removeAttribute("data-wiping");
      };
      // 动画自然结束后立刻撤掉遮罩层，回到无 mask 的静止满铺态（减少合成器常驻开销）
      if (a && a.finished && typeof a.finished.then === "function") a.finished.then(clear, function () {});
      return function () {
        clear();
        try { if (a) a.cancel(); } catch (e3) {}
        try { if (b) b.cancel(); } catch (e4) {}
      };
    }

    /**
     * WebGL 只在高亮档运行。使用插件现有的光斑数据绘制一层灰度光场，
     * 再与紫色底层做 luminosity 混合。无 WebGL 或上下文失效时由 CSS 接手。
     */
    /* 每个 <canvas> 只编译一次 GLSL 程序并缓存到 WeakMap（随 canvas 一起被 GC 自动回收）。
       切档时绝不 deleteProgram / 重新编译 —— 原先每次离开再进入最高档都会重编译并调
       gl.getProgramParameter(LINK_STATUS) 同步阻塞主线程等 GPU（单次 20–50ms），是跳档卡顿的主因。 */
    var auroraProgramCache = typeof WeakMap === "function" ? new WeakMap() : null;

    function buildAuroraResources(canvas) {
      var gl;
      try {
        gl = canvas.getContext("webgl", { alpha: false, antialias: false, depth: false, preserveDrawingBuffer: false });
      } catch (error) {
        return { failed: true };
      }
      if (!gl) return { failed: true };

      var program = gl.createProgram();
      var count = AURORA_BLOBS.length;
      var vertex = "attribute vec2 point;void main(){gl_Position=vec4(point,0.,1.);}";
      var fragment = [
        "precision mediump float;",
        "uniform vec2 resolution;",
        "uniform float phase;",
        "uniform vec3 lights[" + count + "];",
        "void main(){",
        "  vec2 uv = gl_FragCoord.xy / resolution;",
        "  float light = 0.;",
        "  for(int i = 0; i < " + count + "; ++i){",
        "    vec2 d = (uv - lights[i].xy) / vec2(.345, 1.6);",
        "    float contribution = exp(-4. * dot(d,d)) * lights[i].z;",
        "    light += contribution * (1. - light);",
        "  }",
        // 保留短时流动，同时叠加沿轨道错相的长周期明暗变化。
        "  float slowWave = .093 * mix(.55, 1., uv.x) * cos(phase - 2.8 * uv.x);",
        "  float shade = .143 * smoothstep(.40, 1., uv.x);",
        "  float gray = .425 + light * .47 + slowWave - shade;",
        "  float shadows = .18 * max(0., .42 - gray);",
        "  gray = clamp(gray - shadows, 0., 1.);",
        "  gl_FragColor = vec4(vec3(gray), 1.);",
        "}",
      ].join("\n");

      [[gl.VERTEX_SHADER, vertex], [gl.FRAGMENT_SHADER, fragment]].forEach(function (source) {
        var shader = gl.createShader(source[0]);
        gl.shaderSource(shader, source[1]);
        gl.compileShader(shader);
        gl.attachShader(program, shader);
        gl.deleteShader(shader);
      });
      gl.linkProgram(program);
      if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
        gl.deleteProgram(program);
        return { failed: true };
      }

      var buffer = gl.createBuffer();
      gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
      gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
      gl.useProgram(program);
      var point = gl.getAttribLocation(program, "point");
      gl.enableVertexAttribArray(point);
      gl.vertexAttribPointer(point, 2, gl.FLOAT, false, 0, 0);
      return {
        failed: false,
        gl: gl,
        program: program,
        buffer: buffer,
        resolution: gl.getUniformLocation(program, "resolution"),
        phase: gl.getUniformLocation(program, "phase"),
        lights: gl.getUniformLocation(program, "lights[0]"),
        count: count,
        values: new Float32Array(count * 3),
      };
    }

    function startAurora(canvas, track, isActive) {
      if (!canvas || !track || typeof canvas.getContext !== "function" || typeof window.requestAnimationFrame !== "function") {
        return undefined;
      }
      var frame = null;
      var stopped = false;

      function render(now) {
        if (stopped) return;
        frame = window.requestAnimationFrame(render);
        // 非极光档（Default / 普通蓝档 / Off）只空转定时检查，不编译也不提交任何 GPU 绘制。
        if (typeof isActive === "function" && !isActive()) return;

        var res = null;
        if (auroraProgramCache !== null) res = auroraProgramCache.get(canvas) || null;
        if (res !== null && !res.failed && res.gl.isContextLost()) {
          // 上下文意外丢失：清掉缓存让本帧跳过，等浏览器恢复或下次挂载重建
          if (auroraProgramCache !== null) auroraProgramCache.delete(canvas);
          canvas.removeAttribute("data-rendered");
          return;
        }
        if (res === null) {
          res = buildAuroraResources(canvas);
          if (auroraProgramCache !== null) auroraProgramCache.set(canvas, res);
        }
        if (res.failed) {
          canvas.removeAttribute("data-rendered");
          return;
        }
        var gl = res.gl;
        var count = res.count;
        var width = track.clientWidth;
        if (width <= 0) return;
        var ratio = Math.min(window.devicePixelRatio || 1, 2);
        var pixelWidth = Math.round(width * ratio);
        var pixelHeight = Math.round(TRACK_HEIGHT * ratio);
        if (canvas.width !== pixelWidth) canvas.width = pixelWidth;
        if (canvas.height !== pixelHeight) canvas.height = pixelHeight;
        gl.viewport(0, 0, pixelWidth, pixelHeight);
        gl.uniform2f(res.resolution, pixelWidth, pixelHeight);
        var seconds = now / 1000;
        gl.uniform1f(res.phase, (seconds * 1.04) % (2 * Math.PI));
        var time = seconds * AURORA_SPEED;
        var values = res.values;
        for (var i = 0; i < count; i += 1) {
          var blob = AURORA_BLOBS[i];
          var xWave = blob[8] ? Math.sin : Math.cos;
          var yWave = blob[8] ? Math.cos : Math.sin;
          values[i * 3] = blob[0] + blob[2] * xWave(time * blob[4]);
          values[i * 3 + 1] = 1 - (TRACK_HEIGHT + 1 + (0.4 - blob[1] + blob[3] * yWave(time * blob[5])) * AURORA_Y_PX) / TRACK_HEIGHT;
          values[i * 3 + 2] = blob[7] * (0.65 + 0.35 * Math.cos(time * blob[6]));
        }
        gl.uniform3fv(res.lights, values);
        gl.drawArrays(gl.TRIANGLES, 0, 3);
        if (!canvas.hasAttribute("data-rendered")) canvas.setAttribute("data-rendered", "1");
      }

      frame = window.requestAnimationFrame(render);
      return function () {
        stopped = true;
        if (frame !== null) window.cancelAnimationFrame(frame);
      };
    }

    var STAR_NODES = Array.from({ length: STAR_ANCHORS.length }, function (_, index) {
      return React.createElement("span", { key: index, className: "ces-star ces-star-" + index, "data-ces-part": "particle" });
    });
    var BURST_NODES = Array.from({ length: BURST_COUNT }, function (_, index) {
      return React.createElement("span", { key: index, className: "ces-burst-spark ces-burst-spark-" + index, "data-ces-part": "spark" });
    });

    /* 颜色常量与 ENERGY_* 都声明在文件上部的「尺寸与速率常量」块里（供 CSS 插值用），
       这里只放纯函数 —— 不要再重复声明，否则会出现"改一处漏一处"的双份真相。 */

    function rgbOf(color) {
      return "rgb(" + color[0] + "," + color[1] + "," + color[2] + ")";
    }

    /** 位置 → 是否停在最高档。**只有最高档才用紫色**（实机如此，与档位数无关）。 */
    function isMaxPct(pct) {
      return clamp01(pct) >= MAX_PCT;
    }

    /**
     * 位置 → **官方那一行数值文字**（"Max"）的颜色。
     *
     * 与能量同源：非最高档是蓝，最高档是亮紫。
     * 刻意**不跟填充末尾的深紫走** —— 深紫当文字在深色底上几乎看不见；
     * 文字需要一个亮端，所以终点用 `COLOR_TEXT_VIOLET`。
     *
     * **Off 档返回空串**：不写内联色 = 官方原本的灰。
     * 调用方直接 `style.color = valueColorFor(...)`，空串在浏览器里就是"清掉内联色"。
     */
    function valueColorFor(pct, level) {
      if (isOffLevel(level)) return "";
      return isMaxPct(pct) ? rgbOf(COLOR_TEXT_VIOLET) : rgbOf(COLOR_TEXT_BLUE);
    }

    /**
     * 是不是"关闭推理"那一档。
     *
     * DeepSeek 的档位表是 id `off` / name `Off`（见 `dsh-llm-deepseek/lib/index.js` 的
     * `REASONING_EFFORTS`），但 id 是 provider 自己的字符串，所以 id 和 name 都认一遍，
     * 并额外接受几个同义写法。认不出就是普通档位（照常着色）。
     */
    function isOffLevel(level) {
      if (!level) return false;
      var candidates = [level.id, level.name];
      for (var i = 0; i < candidates.length; i += 1) {
        if (typeof candidates[i] !== "string") continue;
        var flat = candidates[i].replace(/\s+/g, "").toLowerCase();
        if (flat === "off" || flat === "none" || flat === "关闭" || flat === "无") return true;
      }
      return false;
    }

    /** 位置 → 能量强度 0..1：只有停在最高档才是 1，其余一律 0（与档位数无关）。 */
    function energyFor(pct) {
      return isMaxPct(pct) ? 1 : 0;
    }

    /** 确定性伪随机 [0,1)：不用 Math.random（可离线断言、重渲染不跳变），但看起来是随机的。 */
    function starHash01(index, salt) {
      var value = Math.imul(index + 1, 0x9e3779b1) ^ Math.imul(salt + 1, 0x85ebca6b);
      value = Math.imul(value ^ (value >>> 16), 0x7feb352d);
      return ((value ^ (value >>> 15)) >>> 0) / 4294967296;
    }

    /**
     * 填充层的宽度：**旋钮圆心 + 半径 − 2px**。
     *
     * 只画到圆心时，填充右端的圆弧（半径 = 半个轨道高）与旋钮（半径更大、圆心在更右）
     * 不同心，右上/右下角会露出一块缺口；画到旋钮右缘又会在圆心那一行正好相切，
     * 抗锯齿留下一条紫色细边。内收 2px 后填充在整个高度上都稳稳落在旋钮轮廓之内。
     */
    function fillWidthOf(pct) {
      var t = Math.round(clamp01(pct) * 10000) / 10000;
      return "calc(" + (KNOB_SIZE - 2) + "px + " + t + " * (100% - " + KNOB_SIZE + "px))";
    }

    /**
     * 旋钮中心 / 刻度的水平位置：`半径 + pct × (100% − 直径)`。
     * 这样 pct=0 时圆心正好落在左端圆角内、pct=1 时落在右端圆角内 —— 圆圈永远是完整的圆。
     */
    function knobOffsetOf(pct) {
      var t = Math.round(clamp01(pct) * 10000) / 10000;
      return "calc(" + KNOB_RADIUS + "px + " + t + " * (100% - " + KNOB_RADIUS * 2 + "px))";
    }

    /* ═════════════════ 官方目录访问（每会话一个，永不抛错）═════════════════ */

    /**
     * 每个会话一个访问器。它解决两件真实存在的事：
     *  1. `directoryFor(sessionId)` 在会话作用域/绑定尚未就绪时**按设计抛错**；
     *  2. 目录实例可能被重建（换模型代、连接重置），"抓一次揣着用"会变成永久坏的控件。
     * 所以每次读写都重新解析，解析失败就退避重试；订阅在一次成功解析后建立。
     */
    function createDirectoryAccess(ctx, sessionId, timers) {
      var listeners = new Set();
      var directory = null;
      var unsubscribe = null;
      var last = EMPTY_SNAPSHOT;
      var retryIndex = 0;
      var retryTimer = null;
      var closed = false;
      var lastLoadAt = 0;

      function notify() {
        var current = [];
        listeners.forEach(function (listener) { current.push(listener); });
        for (var i = 0; i < current.length; i += 1) {
          try { current[i](); } catch (error) { /* 单个订阅者抛错不影响其它订阅者 */ }
        }
      }

      function scheduleRetry() {
        if (closed || retryTimer !== null || retryIndex >= RETRY_DELAYS.length) return;
        var delay = RETRY_DELAYS[retryIndex];
        retryIndex += 1;
        retryTimer = timers.set(function () {
          retryTimer = null;
          // 解析成功后要主动通知一次：调用方（uSES）正等着 store 出现。
          if (resolve() !== null) {
            notify();
            return;
          }
          // 还没就绪就继续退避 —— 少了这一句，第一次重试失败后自愈链就永久断掉，
          // 控件会静默失效（这正是要防的那种"一次启动期抖动变成永久坏控件"）。
          scheduleRetry();
        }, delay);
      }

      /** 重新解析一次目录；实例变化时重挂订阅。返回当前目录（可能为 null）。 */
      function resolve() {
        if (closed) return null;
        var fresh = null;
        try {
          fresh = ctx.modelDirectories.directoryFor(sessionId);
        } catch (error) {
          fresh = null;
        }
        if (!fresh || !fresh.store || typeof fresh.store.getSnapshot !== "function") fresh = null;
        if (fresh === directory) return directory;
        if (unsubscribe !== null) {
          try { unsubscribe(); } catch (error) { /* 退订失败不影响新订阅 */ }
          unsubscribe = null;
        }
        directory = fresh;
        if (directory !== null) {
          retryIndex = 0;
          try {
            unsubscribe = typeof directory.store.subscribe === "function" ? directory.store.subscribe(notify) : null;
          } catch (error) {
            unsubscribe = null;
          }
          kickLoad();
        }
        return directory;
      }

      /** 主动拉一次目录（不 load 的话 store 停在 idle，档位列表是空的）。 */
      function kickLoad() {
        if (closed || directory === null || typeof directory.load !== "function") return;
        var now = Date.now();
        if (now - lastLoadAt < 400) return;
        lastLoadAt = now;
        var target = directory;
        try {
          Promise.resolve(target.load()).catch(function () { /* 失败原因由 store 的 error 字段呈现 */ });
        } catch (error) {
          /* load 同步抛：同样交给 store 状态 */
        }
      }

      return {
        getSnapshot: function () {
          if (closed) return EMPTY_SNAPSHOT;
          if (directory === null) {
            resolve();
            if (directory === null) scheduleRetry();
          }
          if (directory !== null) {
            try {
              var value = directory.store.getSnapshot();
              if (value && typeof value === "object") last = value;
            } catch (error) {
              /* 保留上一次快照，绝不把渲染打崩 */
            }
          }
          return last;
        },
        subscribe: function (listener) {
          if (closed) return function () {};
          listeners.add(listener);
          if (directory === null) {
            resolve();
            if (directory === null) scheduleRetry();
          }
          // StrictMode 会订阅/退订各跑一次；退订只清订阅，不永久关闭访问器。
          return function () {
            listeners.delete(listener);
          };
        },
        /** 取当前真正可写的目录（load/select 在调用时重新解析，避免用失效实例）。 */
        directory: function () {
          var fresh = resolve();
          return fresh !== null ? fresh : directory;
        },
        load: kickLoad,
        dispose: function () {
          closed = true;
          listeners.clear();
          if (retryTimer !== null) {
            try { timers.clear(retryTimer); } catch (error) { /* 忽略 */ }
            retryTimer = null;
          }
          if (unsubscribe !== null) {
            try { unsubscribe(); } catch (error) { /* 忽略 */ }
            unsubscribe = null;
          }
          directory = null;
        },
      };
    }

    /* ══════════ 官方菜单那一行的 DOM 桥（只动那一行，fail-open）══════════ */

    function firstSpanText(row) {
      try {
        var spans = row.querySelectorAll("span");
        for (var i = 0; i < spans.length; i += 1) {
          var text = spans[i].textContent;
          if (typeof text === "string" && text.length > 0) return text;
        }
      } catch (error) {
        /* 认不出就算了，调用方会退到结构判定 */
      }
      return "";
    }

    /**
     * 官方那一行右侧的**数值文字**（"Max" / "High"）—— 就是 `.cellValue` 那个 span。
     * 找不到 class 时退到结构：行内最后一个非空文字的 span（数值在标签之后、箭头之前）。
     * 只改它的颜色，文字内容一律不碰。
     */
    function findValueElement(row) {
      if (!row || typeof row.querySelectorAll !== "function") return null;
      try {
        var byClass = row.querySelectorAll("span[class*='cellValue']");
        if (byClass.length > 0) return byClass[byClass.length - 1];
        var spans = row.querySelectorAll("span");
        var found = null;
        for (var i = 0; i < spans.length; i += 1) {
          var text = spans[i].textContent;
          if (typeof text === "string" && text.replace(/\s+/g, "").length > 0) found = spans[i];
        }
        return found;
      } catch (error) {
        return null;
      }
    }

    /**
     * **收起的模型席按钮**（"DeepSeek-V41-Flash  High  ⌄"）里只显示档位名的那一小段文字。
     *
     * 官方渲染它用的是哈希 class（`wq12jW_triggerEffort`，前缀随构建变），靠 class 认迟早会失效，
     * 所以按**文字**认：官方 trigger 里的档位文字就是档位的 `name`，和我们从目录读到的是同一份数据。
     *
     * 传**全部档位名**（而不是只要当前那个）：档位刚切换、官方还没重渲染席按钮时，
     * 文字还是旧档位名 —— 只认当前名字会在那一瞬间"放手"，颜色闪一下。
     * 认不出任何已知档位名就返回 null（fail-open，绝不动别的文字）。
     */
    function findSeatEffort(doc, composer, expectedLabels) {
      if (!doc || !composer || typeof doc.querySelectorAll !== "function") return null;
      var list = typeof expectedLabels === "string" ? [expectedLabels] : expectedLabels;
      if (Object.prototype.toString.call(list) !== "[object Array]") return null;
      var wanted = [];
      for (var n = 0; n < list.length; n += 1) {
        var name = typeof list[n] === "string" ? list[n].replace(/\s+/g, "") : "";
        if (name.length > 0 && wanted.indexOf(name) < 0) wanted.push(name);
      }
      if (wanted.length === 0) return null;
      try {
        var seats = doc.querySelectorAll('button[aria-haspopup="menu"]');
        for (var pass = 0; pass < 2; pass += 1) {
          for (var i = 0; i < seats.length; i += 1) {
            if (!composer.contains(seats[i])) continue;
            var spans = seats[i].querySelectorAll("span");
            for (var j = 0; j < spans.length; j += 1) {
              var cls = typeof spans[j].className === "string" ? spans[j].className : "";
              // 第 1 轮优先官方专门的档位段（triggerCaption / 旧版 triggerEffort），避免模型名本身叫 Max 时误染模型名
              if (pass === 0 && cls.indexOf("triggerCaption") < 0 && cls.indexOf("triggerEffort") < 0) continue;
              var text = spans[j].textContent;
              if (typeof text === "string" && wanted.indexOf(text.replace(/\s+/g, "")) >= 0) return spans[j];
            }
          }
        }
      } catch (error) {
        return null;
      }
      return null;
    }

    /**
     * 在自己所属的 composer 里，找到"打开的那颗官方模型席"对应的菜单，再找到推理等级那一行。
     * 全部用官方**语义属性**（aria-haspopup / aria-expanded / aria-controls / role）定位，
     * 不依赖哈希 class —— 官方改样式不会影响这里，改语义才会（那种改动会先在我的测试里炸掉）。
     */
    function findEffortRow(doc, composer) {
      if (!doc || !composer || typeof doc.querySelectorAll !== "function") return null;
      var seats = doc.querySelectorAll('button[aria-haspopup="menu"][aria-expanded="true"]');
      var seat = null;
      for (var i = 0; i < seats.length; i += 1) {
        if (composer.contains(seats[i])) { seat = seats[i]; break; }
      }
      if (seat === null) return null;

      var menuId = typeof seat.getAttribute === "function" ? seat.getAttribute("aria-controls") : null;
      var menu = menuId && typeof doc.getElementById === "function" ? doc.getElementById(menuId) : null;
      if (!menu) return null;

      var items = Array.from(menu.querySelectorAll('button[role="menuitem"]')).filter(function (item) {
        return item.getAttribute("data-model-menu-pane") === null;
      });
      for (var j = 0; j < items.length; j += 1) {
        var label = firstSpanText(items[j]);
        for (var k = 0; k < EFFORT_ROW_LABELS.length; k += 1) {
          if (label === EFFORT_ROW_LABELS[k]) return items[j];
        }
      }
      // 文案认不出（官方改了措辞/别的语言）就按官方固定顺序：第 2 个 menuitem 是推理等级。
      return items.length === 2 ? items[1] : null;
    }

    /**
     * 监听文档，把滑条容器挂进官方那一行。
     *
     * @param options.doc      宿主 document
     * @param options.win       宿主 window（派发 resize 让官方重测菜单位置）
     * @param options.anchor    () => 本会话在 composer 里的锚点元素（用来判定"哪颗席是我的"）
     * @param options.active    () => boolean，当前是否值得注入（没有档位就不注入，免得白加高）
     * @param options.onChange  (host | null) => void
     */
    /* ── 内联颜色读写（含 !important 优先级保存/还原） ──────────────────────────
     * 部分外观皮肤会给 triggerCaption 写「color: ... !important」规则；普通内联 style.color
     * 会被它盖住，所以这里用内联 !important（优先级高于样式表的 !important）。
     * 退出/卸载时把原来的内联色**和**优先级原样还原，绝不留残留。 */
    function captureInlineColor(el) {
      if (!el || !el.style) return { value: "", priority: "" };
      try {
        var st = el.style;
        var value = typeof st.getPropertyValue === "function" ? (st.getPropertyValue("color") || "") : (st.color || "");
        var priority = typeof st.getPropertyPriority === "function" ? (st.getPropertyPriority("color") || "") : "";
        return { value: value, priority: priority };
      } catch (error) {
        return { value: "", priority: "" };
      }
    }

    function restoreInlineColor(el, snap) {
      if (!el || !el.style) return;
      var prev = snap || { value: "", priority: "" };
      try {
        var st = el.style;
        if (typeof st.setProperty === "function" && typeof st.removeProperty === "function") {
          if (prev.value) st.setProperty("color", prev.value, prev.priority || "");
          else st.removeProperty("color");
        } else {
          st.color = prev.value || "";
        }
      } catch (error) { /* 忽略 */ }
    }

    /** color 非空 → 内联 !important 上色（压过皮肤 !important 规则）；为空 → 还原原本的内联色。 */
    function paintInlineColor(el, color, previousSnap) {
      if (!el || !el.style) return;
      if (!color) { restoreInlineColor(el, previousSnap); return; }
      try {
        if (typeof el.style.setProperty === "function") el.style.setProperty("color", color, "important");
        else el.style.color = color;
      } catch (error) { /* 忽略 */ }
    }

    function createMenuBridge(options) {
      var doc = options.doc;
      var win = options.win;
      var anchor = options.anchor;
      var active = options.active;
      var onChange = options.onChange;
      if (!doc || typeof doc.createElement !== "function") return null;

      var current = null;
      var seat = null; // 收起态那一行里的档位文字（菜单没打开时也要着色）
      var seatColor = ""; // 组件给的当前颜色：重新抓到元素时立刻补上，不必等下一次渲染
      var valueColor = ""; // 菜单行右侧档位文字的颜色：官方重渲染抹掉或换掉节点时也能补回来
      var observer = null;
      var timer = null;
      var disposed = false;
      var seatLabels = options.seatLabels; // () => string[]，全部已知档位名

      /** 本会话的 composer 容器：从锚点往上找官方给 composer 卡片打的标记。 */
      function composerOf() {
        var node = anchor();
        if (!node) return null;
        var el = node;
        while (el && el.nodeType === 1) {
          if (typeof el.getAttribute === "function" && el.getAttribute("data-composer-card") !== null) return el;
          el = el.parentNode;
        }
        return null;
      }

      function detach() {
        if (current === null) return;
        var row = current.row;
        var container = current.container;
        try {
          if (container && container.parentNode) container.parentNode.removeChild(container);
        } catch (error) { /* 行可能已经被官方卸载 */ }
        try {
          var previous = current.previous;
          if (row && row.style) {
            row.style.height = previous.height;
            row.style.flexWrap = previous.flexWrap;
            row.style.paddingTop = previous.paddingTop;
            row.style.paddingBottom = previous.paddingBottom;
          }
          // 数值文字（"Max"）的颜色也是我们改的，退出时把原内联色（含原优先级）一并还原
          restoreInlineColor(current.value, current.valueSnap || { value: previous.valueColor, priority: "" });
        } catch (error) { /* 还原失败不影响官方菜单自身 */ }
        current = null;
        onChange(null);
      }

      /** 收起的档位文字：还原本来的颜色并忘掉它。 */
      function releaseSeat() {
        if (seat === null) return;
        try {
          restoreInlineColor(seat.el, seat.previous);
        } catch (error) { /* 元素可能已被官方卸载 */ }
        seat = null;
      }

      /**
       * 同步收起态的档位文字。
       * 只在**元素换了**（官方重渲染换了节点）或还没抓到时重新抓 —— 文字变了不换元素，
       * 所以档位切换不会造成"还原→再上色"的闪动。
       */
      function syncSeat() {
        var composer = composerOf();
        if (composer === null || active() !== true) { releaseSeat(); return; }
        if (seat !== null && seat.el && doc.documentElement && doc.documentElement.contains(seat.el)) {
          // 官方清过内联样式或被皮肤 !important 规则盖住时补回来；seatColor 为空则还原原色
          paintInlineColor(seat.el, seatColor, seat.previous);
          return;
        }
        releaseSeat();
        var wanted = typeof seatLabels === "function" ? seatLabels() : null;
        var el = findSeatEffort(doc, composer, wanted);
        if (el === null || !el.style) return;
        seat = { el: el, previous: captureInlineColor(el) };
        paintInlineColor(el, seatColor, seat.previous);
      }

      function scan() {
        if (disposed) return;
        // 收起态的档位文字：跟菜单那一行互相独立，任一处失败都不该拖垮另一处
        try { syncSeat(); } catch (error) { /* 忽略 */ }
        try {
          var composer = composerOf();
          if (composer === null || active() !== true) { detach(); return; }
          var singleMode = typeof options.single === "function" && options.single() === true;
          var wantMode = singleMode ? "single" : "slider";
          // 已经挂好且那一行还在、且模式（滑条 / 单档能量条）没变 → 什么都不做
          // （仅检查行是否还在不够：官方切换档位重渲染可能换掉 cellValue 节点或清掉内联颜色）
          if (current !== null && current.row && current.mode === wantMode && doc.documentElement && doc.documentElement.contains(current.row)) {
            try {
              if (!current.value || doc.documentElement.contains(current.value) !== true) {
                var nextValue = findValueElement(current.row);
                if (nextValue !== null) {
                  current.value = nextValue;
                  current.valueSnap = captureInlineColor(nextValue);
                }
              }
              paintInlineColor(current.value, valueColor, current.valueSnap);
            } catch (error) { /* 忽略 */ }
            return;
          }

          var row = findEffortRow(doc, composer);
          if (row === null) { detach(); return; }
          detach();

          var value = findValueElement(row);
          var previous = {
            // 真实 DOM 里未设置的内联属性读作 ""，这里统一成同样的语义，还原时才不会写回
            // 字面量 "undefined"（那在浏览器里是无效值，会把我们的加高留在原地）。
            height: row.style.height || "",
            flexWrap: row.style.flexWrap || "",
            paddingTop: row.style.paddingTop || "",
            paddingBottom: row.style.paddingBottom || "",
            // 数值文字原来的内联颜色（通常没设过，读作 ""）
            valueColor: value && value.style ? value.style.color || "" : "",
          };
          var container = doc.createElement("div");
          container.className = "ces-inline";
          container.setAttribute("data-ces-part", "host");
          container.setAttribute("data-ces-mode", wantMode);
          // 「加高那一栏的上下距离」+ 允许折行：多档滑条、单档能量条都落到第二行并铺满整行宽度。
          row.style.height = "auto";
          row.style.flexWrap = "wrap";
          row.style.paddingTop = ROW_PADDING_BLOCK;
          row.style.paddingBottom = ROW_PADDING_BLOCK;
          row.appendChild(container);

          var valueSnap = captureInlineColor(value);
          previous.valueColor = valueSnap.value;
          current = { row: row, container: container, value: value, valueSnap: valueSnap, previous: previous, mode: wantMode };
          paintInlineColor(value, valueColor, valueSnap);
          onChange(current);

          // 官方菜单是"测量后固定定位"的，加高后让它重测一次（官方自己在 resize 里重测并夹取）。
          try {
            win.dispatchEvent(new win.Event("resize"));
          } catch (error) { /* 宿主没有 Event 构造器就算了，官方也会在状态变化时重测 */ }
        } catch (error) {
          try { detach(); } catch (inner) { /* 兜到底 */ }
        }
      }

      function start() {
        scan();
        var MO = win && (win.MutationObserver || (typeof MutationObserver === "function" ? MutationObserver : null));
        if (typeof MO === "function") {
          try {
            observer = new MO(function () { scan(); });
            observer.observe(doc.body || doc.documentElement, { childList: true, subtree: true });
            return;
          } catch (error) {
            observer = null;
          }
        }
        // 没有 MutationObserver 时退化成低频轮询；反正每轮都很便宜。
        if (win && typeof win.setInterval === "function") timer = win.setInterval(scan, 400);
      }

      return {
        scan: scan,
        start: start,
        /** 组件把当前该用的颜色给进来；桥负责在（重新）抓到元素时立刻应用。 */
        setSeatColor: function (color) {
          seatColor = typeof color === "string" ? color : "";
          if (seat !== null && seat.el) paintInlineColor(seat.el, seatColor, seat.previous);
        },
        /** 组件把菜单行档位文字的颜色交给桥；每次扫描都会复核，防止官方重渲染把紫色冲掉。 */
        setValueColor: function (color) {
          valueColor = typeof color === "string" ? color : "";
          if (current !== null && current.value) paintInlineColor(current.value, valueColor, current.valueSnap);
        },
        dispose: function () {
          disposed = true;
          if (observer !== null) {
            try { observer.disconnect(); } catch (error) { /* 忽略 */ }
            observer = null;
          }
          if (timer !== null) {
            try { win.clearInterval(timer); } catch (error) { /* 忽略 */ }
            timer = null;
          }
          releaseSeat();
          detach();
        },
        host: function () { return current; },
      };
    }

    /* ════════════════════════════ 组件 ════════════════════════════ */

    /**
     * 单组件设计：锚点 + 桥 + 滑条（portal 进官方那一行）都在同一个函数里，
     * 所有 hook 都在同一个实例上，展开/收起不会改变 hook 顺序。
     */
    function CodexEffortSlider(props) {
      var sessionId = typeof props.sessionId === "string" && props.sessionId.length > 0 ? props.sessionId : null;
      var propsLocked = props.locked === true;
      var ctx = props.__ctx;

      /** 系统减少动态效果时，禁用装饰性动画。 */
      var reducedMotion = false;
      try {
        reducedMotion = typeof window !== "undefined"
          && typeof window.matchMedia === "function"
          && window.matchMedia("(prefers-reduced-motion: reduce)").matches === true;
      } catch (error) {
        reducedMotion = false;
      }

      var access = React.useMemo(
        function () {
          if (sessionId === null || !ctx) return null;
          return createDirectoryAccess(ctx, sessionId, {
            set: function (fn, delay) { return setTimeout(fn, delay); },
            clear: function (handle) { clearTimeout(handle); },
          });
        },
        [ctx, sessionId],
      );

      React.useEffect(function () {
        return function () {
          if (access !== null) access.dispose();
        };
      }, [access]);

      var subscribe = React.useCallback(
        function (onChange) { return access === null ? function () {} : access.subscribe(onChange); },
        [access],
      );
      var getSnapshot = React.useCallback(
        function () { return access === null ? EMPTY_SNAPSHOT : access.getSnapshot(); },
        [access],
      );
      var state = React.useSyncExternalStore(subscribe, getSnapshot, getSnapshot);

      var levels = levelsOf(state);
      var effectiveId = effectiveEffortId(state);
      var committedIndex = indexOfLevel(levels, effectiveId);
      var levelCount = levels.length;

      var draftState = React.useState(null);
      var draft = draftState[0];
      var setDraft = draftState[1];
      var optimisticState = React.useState(null);
      var optimistic = optimisticState[0];
      var setOptimistic = optimisticState[1];
      var errorState = React.useState(null);
      var errorText_ = errorState[0];
      var setError = errorState[1];
      var busyState = React.useState(false);
      var busy = busyState[0];
      var setBusy = busyState[1];
      // 对齐官方外部 busy（store.pending !== null / status === "selecting"）。
      // 注意不锁本插件自己的在途写入（busy 时不锁）：连拖两次要靠在途合并补发最新档。
      var locked = propsLocked || (!busy && state !== null && typeof state === "object" &&
        (state.pending != null || state.status === "selecting"));
      var hostState = React.useState(null);
      var host = hostState[0];
      var setHost = hostState[1];
      /** 用户刚选到最高档的次数（>0 时紫层从右向左擦入；打开菜单时就停在最高档的不擦）。 */
      var revealState = React.useState(0);
      var reveal = revealState[0];
      var setReveal = revealState[1];
      /** 指针按下后是否已经移动过：移动过才关掉过渡让旋钮跟手（按下那一下仍是弹簧）。 */
      var followState = React.useState(false);
      var following = followState[0];
      var setFollowing = followState[1];

      var anchorRef = React.useRef(null);
      var trackRef = React.useRef(null);
      var optimisticIdRef = React.useRef(null);
      var gestureRef = React.useRef(null);
      var starsRef = React.useRef(null);
      var canvasRef = React.useRef(null);
      var singleTrackRef = React.useRef(null);
      var singleStarsRef = React.useRef(null);
      var singleCanvasRef = React.useRef(null);
      var wipeRef = React.useRef(null);
      var wipeContentRef = React.useRef(null);
      var singleWipeRef = React.useRef(null);
      var singleWipeContentRef = React.useRef(null);
      var knobRef = React.useRef(null);
      var commitRef = React.useRef({ inFlight: false, queued: null });
      var levelCountRef = React.useRef(0);
      var seatNamesRef = React.useRef([]); // 全部已知档位名（认官方席按钮上的那段文字用）
      var bridgeRef = React.useRef(null);
      levelCountRef.current = levelCount;

      /* 桥：找到官方菜单那一行，把滑条容器挂进去 */
      React.useEffect(function () {
        if (sessionId === null || !ctx) return undefined;
        var bridge = createMenuBridge({
          doc: typeof document === "undefined" ? null : document,
          win: typeof window === "undefined" ? null : window,
          anchor: function () { return anchorRef.current; },
          active: function () { return levelCountRef.current > 0; },
          single: function () { return levelCountRef.current === 1; },
          onChange: function (next) {
            setHost(next);
            if (next === null) {
              cancelDrag();
              setReveal(0);
            }
          },
          // 收起态那一行显示的档位名（官方 trigger 里的文字就是它）；给全部名字更抗"官方还没重渲染"
          seatLabels: function () { return seatNamesRef.current; },
        });
        if (bridge === null) return undefined;
        bridgeRef.current = bridge;
        bridge.start();
        return function () {
          bridgeRef.current = null;
          bridge.dispose();
        };
      }, [ctx, sessionId]);

      /**
       * 档位是**后到**的（目录 load 完才有 efforts）。那时 DOM 没有任何变化，
       * MutationObserver 不会响，所以这里在档位数变化时主动重扫一次 ——
       * 少了这一句，"目录晚到"会让滑条永远挂不上去（起步期抖动变永久失效）。
       */
      React.useEffect(function () {
        if (bridgeRef.current !== null) bridgeRef.current.scan();
      }, [levelCount]);

      // 乐观值：提交后先按用户选的那一档显示，直到宿主真实回报（或超时回滚）。
      var optimisticId = optimistic !== null && typeof optimistic.id === "string" ? optimistic.id : null;
      var optimisticIndex = optimisticId === null ? -1 : indexOfLevel(levels, optimisticId);

      // **已生效**的档位（乐观值优先，其次真实值）：收起态那一行显示的是它，不是拖动中的草稿。
      // 不引入 Codex 没有的 Default 档：模型未给出具体档位时，旋钮停在起点（第 0 档位置）但不画
      // 蓝色填充、不染字色（与单档 Default 的素灰态一致）；一旦拖动或点选立刻恢复 Codex 纯蓝填充。
      var multiHasLevel = optimisticIndex >= 0 || committedIndex >= 0 || draft !== null;
      var effectiveIndex = committedIndex >= 0 ? committedIndex : 0;
      if (optimisticIndex >= 0) effectiveIndex = optimisticIndex;
      var effectivePct = pctFromIndex(effectiveIndex, levelCount);
      var effectiveLevel = multiHasLevel ? (levels[effectiveIndex] || null) : null;
      // 席按钮上可能出现的是**任意一个档位名**（档位刚切换时官方还没重渲染）
      var seatNames = [];
      for (var n = 0; n < levels.length; n += 1) {
        if (levels[n] && typeof levels[n].name === "string" && levels[n].name.length > 0) seatNames.push(levels[n].name);
      }
      seatNamesRef.current = seatNames;

      // 显示用的档位：拖动中跟着草稿，否则就是已生效那一档。
      var shownIndex = draft !== null ? draft.index : effectiveIndex;
      var shownPct = draft !== null && typeof draft.pct === "number" ? draft.pct : effectivePct;
      var shownLevel = !isSingleMode && !multiHasLevel ? null : (levels[shownIndex] || null);

      // 单档模式（如只有 High 的模型）：不显示滑条/旋钮，只显示一条最高档极光能量条。生效 = 极光流动，未生效（如 Default）= 素灰胶囊，点击开启。
      var isSingleMode = levelCount === 1;
      var singleLevel = isSingleMode ? levels[0] : null;
      var singleEffortId = optimisticId !== null ? optimisticId : effectiveId;
      var singleActive = isSingleMode && singleLevel !== null && singleEffortId === singleLevel.id;

      var energy = isSingleMode
        ? (singleActive && !isOffLevel(singleLevel) ? 1 : 0)
        : (multiHasLevel && levelCount > 1 && shownLevel !== null && !isOffLevel(shownLevel) ? energyFor(pctFromIndex(shownIndex, levelCount)) : 0);
      var energyOn = energy > 0;
      var energyOnRef = React.useRef(energyOn);
      energyOnRef.current = energyOn;
      var knobOffset = knobOffsetOf(shownPct);
      var fillWidth = fillWidthOf(shownPct);
      var labelColor = isSingleMode
        ? (singleActive ? valueColorFor(1, singleLevel) : "")
        : (multiHasLevel && shownLevel !== null ? valueColorFor(pctFromIndex(shownIndex, levelCount), shownLevel) : "");
      var seatColorNow = isSingleMode
        ? (singleActive ? valueColorFor(1, singleLevel) : "")
        : (multiHasLevel && effectiveLevel !== null ? valueColorFor(effectivePct, effectiveLevel) : "");

      React.useEffect(function () {
        if (!energyOn || reducedMotion) return undefined;
        return startStarMotion(isSingleMode ? singleStarsRef.current : starsRef.current);
      }, [isSingleMode, energyOn, reducedMotion, host]);

      // WebGL 只在极光开启时绘制，但程序只随 <canvas> 编译一次：
      // 档位切换只翻 energyOnRef，不再触发 effect 清理/重跑（避免重编译着色器与同步等待 GPU）。
      React.useEffect(function () {
        if (reducedMotion || host === null) return undefined;
        return startAurora(
          isSingleMode ? singleCanvasRef.current : canvasRef.current,
          isSingleMode ? singleTrackRef.current : trackRef.current,
          function () { return energyOnRef.current; },
        );
      }, [isSingleMode, reducedMotion, host]);

      // 重播星点进场用 WAAPI（只动画 transform/opacity），不通过 key 卸载重建 14 个星点 DOM 与定时器。
      React.useEffect(function () {
        if (reveal === 0 || reducedMotion) return;
        var layer = isSingleMode ? singleStarsRef.current : starsRef.current;
        if (layer && typeof layer.animate === "function") {
          try {
            layer.animate(
              [{ opacity: 0, transform: "translateX(28px)" }, { opacity: 1, transform: "none" }],
              { duration: 350, delay: 150, easing: "cubic-bezier(.42,0,.58,1)", fill: "both" },
            );
          } catch (error) { /* 不支持 WAAPI 时保持 CSS 静态表现 */ }
        }
      }, [reveal, isSingleMode, reducedMotion]);

      // 2s 擦入只跑 GPU transform（WAAPI），离开最高档 / reducedMotion / 卸载时自动 cancel 回到静止态
      React.useEffect(function () {
        if (reveal === 0 || !energyOn || reducedMotion) return undefined;
        return playAuroraWipe(
          isSingleMode ? singleWipeRef.current : wipeRef.current,
          isSingleMode ? singleWipeContentRef.current : wipeContentRef.current,
          isSingleMode ? singleTrackRef.current : trackRef.current,
        );
      }, [reveal, energyOn, reducedMotion, isSingleMode]);

      // 单档从「未开启（Default）」切到唯一档位时，播一次最高档 2s 擦入与星点进场（和滑条推到 Max 一致）。
      var prevSingleActiveRef = React.useRef(singleActive);
      React.useEffect(function () {
        var was = prevSingleActiveRef.current;
        prevSingleActiveRef.current = singleActive;
        if (!was && singleActive) setReveal(function (sequence) { return sequence + 1; });
      }, [singleActive]);

      // 档位标签按当前预览档位变色。
      // 同样写内联、退出时由桥还原；**只改颜色，文字内容一个字都不碰**。
      React.useEffect(function () {
        if (bridgeRef.current !== null) {
          bridgeRef.current.setValueColor(labelColor);
          return undefined;
        }
        if (host === null || !host.value || !host.value.style) return undefined;
        var valueTarget = host.value;
        var snap = captureInlineColor(valueTarget);
        paintInlineColor(valueTarget, labelColor, snap);
        return function () { restoreInlineColor(valueTarget, snap); };
      }, [host, labelColor]);

      // **收起态**那一行的档位文字（模型席按钮上的 "High"，菜单没打开时就看得见）也跟着变色。
      // 颜色交给桥保管：官方重渲染换了节点时，桥会在重新抓到的那一刻补上，不必等 React。
      // 注意这里用**已生效**的档位（不是拖动中的草稿）—— 收起态显示的是真实档位。
      React.useEffect(function () {
        if (bridgeRef.current === null) return;
        bridgeRef.current.setSeatColor(seatColorNow);
      }, [seatColorNow]);

      // 宿主追上乐观值 → 撤掉乐观态（此后以真实目录为准）。
      React.useEffect(function () {
        if (optimisticId !== null && effectiveId === optimisticId) setOptimistic(null);
      }, [effectiveId, optimisticId]);

      // 超时兜底：宿主迟迟不回报就回滚并说明，不继续假装已生效。
      React.useEffect(function () {
        if (optimisticId === null) return undefined;
        var handle = setTimeout(function () {
          if (optimisticIdRef.current === optimisticId) {
            optimisticIdRef.current = null;
            setOptimistic(null);
            setError("档位切换超时，宿主未回报结果（已回滚显示）");
          }
        }, COMMIT_DEADLINE_MS);
        return function () { clearTimeout(handle); };
      }, [optimisticId]);

      React.useEffect(function () {
        return function () { commitRef.current.queued = null; };
      }, [access]);

      function currentState() {
        return access === null ? EMPTY_SNAPSHOT : access.getSnapshot();
      }

      function flush() {
        var pending = commitRef.current;
        var selection = pending.queued;
        pending.queued = null;
        if (selection === null || access === null) return;

        var snapshot = currentState();
        var current = snapshot && snapshot.current;
        if (!current || typeof current.provider !== "string" || typeof current.model !== "string") {
          setError("模型目录尚未就绪，无法写入档位");
          return;
        }
        if (current.provider !== selection.provider || current.model !== selection.model) return;
        var levelId = selection.reasoningEffort;
        // 发送前再判一次：可能宿主已经把这个档位写好了（去重的第二道闸）。
        if (effectiveEffortId(snapshot) === levelId) return;

        var directory = access.directory();
        if (directory === null || typeof directory.select !== "function") {
          setError("模型目录不可用，档位未写入");
          return;
        }

        pending.inFlight = true;
        optimisticIdRef.current = levelId;
        setOptimistic({ id: levelId });
        setError(null);
        setBusy(true);

        var result;
        try {
          result = directory.select({
            provider: current.provider,
            model: current.model,
            reasoningEffort: levelId,
          });
        } catch (error) {
          result = Promise.reject(error);
        }

        Promise.resolve(result).then(
          function (outcome) {
            pending.inFlight = false;
            if (outcome && outcome.ok === false) {
              optimisticIdRef.current = null;
              setOptimistic(null);
              setError(errorText(outcome.error));
            }
          },
          function (error) {
            pending.inFlight = false;
            optimisticIdRef.current = null;
            setOptimistic(null);
            setError(errorText(error));
          },
        ).then(function () {
          setBusy(false);
          // 连续确认不同档位时，仅补发最后一次确认。
          if (pending.queued !== null) flush();
        });
      }

      /** 写入已确认的选择，在途时只保留最后一档。 */
      function requestCommit(levelId) {
        var snapshot = currentState();
        var current = snapshot.current;
        if (!current || levelId == null) return;
        var pending = commitRef.current;
        if (!pending.inFlight && effectiveEffortId(snapshot) === levelId) return;
        pending.queued = { provider: current.provider, model: current.model, reasoningEffort: levelId };
        if (!pending.inFlight) flush();
      }

      // 启动即落到具体档位（Codex 没有 Default 档）：仅当目录没有 defaultEffort 且会话尚未显式设置档位时，
      // 自动补选一次真实档位，让官方显示的档位文字就是模型真正运行的档位（而不是把 "Default" 字样伪装成别的字）。
      // 每个模型每次挂载只尝试一次：失败不循环重试，也不覆盖用户之后自己的改档。
      var startupTriedRef = React.useRef(null);
      var modelKey = state && state.current && typeof state.current.provider === "string" && typeof state.current.model === "string"
        ? state.current.provider + "/" + state.current.model
        : null;
      React.useEffect(function () {
        if (propsLocked || locked || access === null || effectiveId !== null || modelKey === null || levels.length === 0) return;
        if (startupTriedRef.current === modelKey) return;
        var target = pickStartupLevel(levels);
        if (target === null) return;
        startupTriedRef.current = modelKey;
        requestCommit(target);
      }, [access, propsLocked, locked, effectiveId, modelKey, levelCount]);

      function swallow(event) {
        if (event && typeof event.stopPropagation === "function") event.stopPropagation();
      }

      function noteArrival(index, was) {
        if (levelCount > 1 && index === levelCount - 1 && was !== index) {
          setReveal(function (sequence) { return sequence + 1; });
        }
      }

      function previewAt(gesture, clientX) {
        var pct = Math.round(clamp01((clientX - gesture.left - KNOB_RADIUS - gesture.offset) / gesture.span) * 10000) / 10000;
        if (gesture.preview !== null && gesture.preview.pct === pct) return;
        var index = indexFromPct(pct, levelCount);
        var previous = gesture.preview === null ? shownIndex : gesture.preview.index;
        noteArrival(index, previous);
        gesture.preview = { pct: pct, index: index };
        setDraft(gesture.preview);
      }

      function ownsGesture(event, gesture) {
        return gesture !== null && (!event || event.pointerId == null || event.pointerId === gesture.pointerId);
      }

      function cancelGestureFrame(gesture) {
        if (gesture && gesture.rafId !== null && gesture.rafId !== undefined) {
          if (typeof window !== "undefined" && typeof window.cancelAnimationFrame === "function") {
            window.cancelAnimationFrame(gesture.rafId);
          }
          gesture.rafId = null;
        }
      }

      function clearGesture() {
        cancelGestureFrame(gestureRef.current);
        gestureRef.current = null;
        setDraft(null);
        setFollowing(false);
      }

      function cancelDrag(event) {
        if (!ownsGesture(event, gestureRef.current)) return;
        clearGesture();
        setReveal(0);
      }

      function endDrag(event) {
        var gesture = gestureRef.current;
        if (!ownsGesture(event, gesture)) return;
        // 若还有被 rAF 合并的最后一次移动，松手前同步结算，保证提交的是最终指针位置。
        if (gesture.pendingX !== null && gesture.pendingX !== undefined) {
          cancelGestureFrame(gesture);
          var lastX = gesture.pendingX;
          gesture.pendingX = null;
          previewAt(gesture, lastX);
        }
        clearGesture();
        var current = currentState().current;
        if (!current || gesture.provider !== current.provider || gesture.model !== current.model) return;
        var level = gesture.preview === null ? null : levels[gesture.preview.index];
        if (level) requestCommit(level.id);
      }

      function onTrackPointerDown(event) {
        if (locked || levelCount <= 1 || gestureRef.current !== null || event.isPrimary === false
          || (event.button != null && event.button !== 0)) return;
        var track = trackRef.current;
        var rect = track && track.getBoundingClientRect();
        var span = rect && rect.width - KNOB_SIZE;
        var current = currentState().current;
        if (!(span > 0) || !current) return;
        swallow(event);

        var knob = knobRef.current;
        var knobRect = knob && knob.getBoundingClientRect();
        var center = knobRect && knobRect.width > 0 && knobRect.width <= 36 ? knobRect.left + knobRect.width / 2
          : rect.left + KNOB_RADIUS + shownPct * span;
        var targetPart = event.target && event.target.getAttribute && event.target.getAttribute("data-ces-part");
        var onKnob = targetPart === "knob";
        var gesture = {
          pointerId: event.pointerId,
          provider: current.provider,
          model: current.model,
          left: rect.left,
          span: span,
          offset: onKnob ? event.clientX - center : 0,
          preview: null,
        };
        gestureRef.current = gesture;
        try {
          if (event.pointerId != null && typeof track.setPointerCapture === "function") {
            track.setPointerCapture(event.pointerId);
          }
        } catch (error) { /* 指针可能已被系统取消。 */ }
        var tickIndex = targetPart === "tick" ? Number(event.target.getAttribute("data-ces-index")) : -1;
        var x = tickIndex >= 0 ? rect.left + KNOB_RADIUS + pctFromIndex(tickIndex, levelCount) * span : event.clientX;
        previewAt(gesture, x);
      }

      function onTrackPointerMove(event) {
        var gesture = gestureRef.current;
        if (!ownsGesture(event, gesture)) return;
        swallow(event);
        setFollowing(true);
        var x = event.clientX;
        if (gesture.pendingX === x) return;
        gesture.pendingX = x;
        // 高频鼠标（500–1000Hz）pointermove 按屏幕刷新帧合并：每帧最多一次 React 渲染。
        // 离线测试环境没有 window.requestAnimationFrame，走同步分支保持原行为。
        if (typeof window === "undefined" || typeof window.requestAnimationFrame !== "function") {
          gesture.pendingX = null;
          previewAt(gesture, x);
          return;
        }
        if (gesture.rafId !== null && gesture.rafId !== undefined) return;
        gesture.rafId = window.requestAnimationFrame(function () {
          gesture.rafId = null;
          if (gestureRef.current !== gesture) return;
          var pendingX = gesture.pendingX;
          gesture.pendingX = null;
          if (pendingX !== null && pendingX !== undefined) previewAt(gesture, pendingX);
        });
      }

      function onKeyDown(event) {
        if (locked || levelCount <= 1) return;
        var key = event.key;
        if (key === "Escape" && gestureRef.current !== null) {
          swallow(event);
          event.preventDefault();
          cancelDrag();
          return;
        }
        if (gestureRef.current !== null) return;
        var next;
        if (key === "ArrowLeft" || key === "ArrowDown" || key === "PageDown") next = Math.max(0, shownIndex - 1);
        else if (key === "ArrowRight" || key === "ArrowUp" || key === "PageUp") next = Math.min(levelCount - 1, shownIndex + 1);
        else if (key === "Home") next = 0;
        else if (key === "End") next = levelCount - 1;
        else return;
        swallow(event);
        if (typeof event.preventDefault === "function") event.preventDefault();
        noteArrival(next, shownIndex);
        requestCommit(levels[next].id);
      }

      var trackTitle = "推理等级" + (shownLevel !== null ? "：" + shownLevel.name : "");

      var tickNodes = [];
      for (var t = 0; t < levelCount; t += 1) {
        tickNodes.push(React.createElement("span", {
          key: "tick-" + levels[t].id,
          className: "ces-tick",
          "data-ces-part": "tick",
          "data-ces-index": t,
          "aria-hidden": "true",
          "data-on": multiHasLevel && t <= shownIndex ? "1" : "0",
          style: { left: knobOffsetOf(pctFromIndex(t, levelCount)) },
        }));
      }

      function activateSingle(event) {
        swallow(event);
        if (event && typeof event.preventDefault === "function") event.preventDefault();
        if (locked || !isSingleMode || singleLevel === null || singleActive) return;
        requestCommit(singleLevel.id);
      }

      function onSingleKeyDown(event) {
        if (!event) return;
        var key = event.key;
        if (key === "Enter" || key === " " || key === "Spacebar") {
          activateSingle(event);
        }
        // Escape / Tab / 方向键一律放行冒泡给官方 onRootKeyDown（Esc 关菜单/返回、Tab 官方导航）。
      }

      var singleBarNode = null;
      if (isSingleMode && singleLevel !== null) {
        var singleTitle = trackTitle + (singleActive || locked ? "" : "（点击开启）");
        singleBarNode = React.createElement(
          "div",
          {
            ref: singleTrackRef,
            className: "ces-single-bar",
            "data-ces-part": "single-bar",
            // 兜底关键布局：即使样式表尚未刷新/缺失，本元素仍是 fixed 高度的定位上下文，
            // 内部 .ces-fill / .ces-energy / .ces-stars 绝不会逃逸到上级菜单弹窗。
            style: {
              position: "relative",
              boxSizing: "border-box",
              width: "100%",
              height: TRACK_HEIGHT + "px",
              marginTop: "2px",
              borderRadius: "999px",
              overflow: "hidden",
            },
            role: "button",
            tabIndex: locked ? -1 : 0,
            "aria-label": singleTitle,
            "aria-pressed": singleActive ? "true" : "false",
            "aria-disabled": locked ? "true" : undefined,
            "data-active": singleActive ? "1" : "0",
            "data-energy": energyOn ? "1" : "0",
            "data-locked": locked ? "1" : "0",
            "data-level-id": singleLevel.id,
            title: singleTitle,
            onClick: activateSingle,
            onPointerDown: swallow,
            onMouseDown: swallow,
            onKeyDown: onSingleKeyDown,
          },
          React.createElement("div", {
            className: "ces-fill",
            "data-ces-part": "fill",
            // 与极光层一起做 opacity 交叉淡入淡出（不用宽度动画，避免切回 Default 时露出收缩的蓝条）。
            style: { width: "100%", opacity: energyOn ? 1 : 0, transition: "opacity .3s ease" },
          }),
          // 极光层常驻（Default 时根上 --ces-energy=0 使 opacity=0，RAF 与 CSS 光斑动画同时暂停）：
          // 既能让 0.3s 淡入淡出平滑收尾，也避免来回切换反复创建/销毁 WebGL 上下文。
          React.createElement(
            "div",
            {
              className: "ces-energy",
              "data-ces-part": "energy",
              "data-reveal": reveal > 0 ? (reveal % 2 === 1 ? "a" : "b") : undefined,
              "aria-hidden": "true",
              style: { width: "100%", opacity: "var(--ces-energy, 0)" },
            },
            React.createElement(
              "div",
              { ref: singleWipeRef, className: "ces-wipe", "data-ces-part": "wipe" },
              React.createElement(
                "div",
                { ref: singleWipeContentRef, className: "ces-energy-content", "data-ces-part": "wipe-content" },
                React.createElement("canvas", { ref: singleCanvasRef, className: "ces-aurora-canvas", "aria-hidden": "true" }),
                React.createElement("div", { className: "ces-aurora", "data-ces-part": "aurora" }, AURORA_NODES),
              ),
            ),
          ),
          energyOn && !reducedMotion
            ? React.createElement(
                "div",
                { className: "ces-stars", "data-ces-part": "stars", "aria-hidden": "true", style: { width: "100%" } },
                React.createElement("div", { ref: singleStarsRef, className: "ces-stars__in", "data-ces-part": "stars-in", "data-phase": reveal > 0 ? "entering" : "on" }, STAR_NODES),
              )
            : null,
        );
      }

      var ui = null;
      if (host !== null && host.container && levelCount > 0) {
        if (isSingleMode) {
          ui = ReactDOM.createPortal(
            React.createElement(
              "div",
              {
                className: "ces-inline",
                "data-ces-part": "root",
                "data-single": "1",
                "data-energy": energyOn ? "1" : "0",
                "data-motion": reducedMotion ? "reduced" : "full",
                "data-busy": busy ? "1" : "0",
                style: { "--ces-energy": String(energy) },
              },
              singleBarNode,
              errorText_ !== null
                ? React.createElement("div", { className: "ces-error", "data-ces-part": "error", role: "status" }, errorText_)
                : null,
            ),
            host.container,
          );
        } else ui = ReactDOM.createPortal(
          React.createElement(
            "div",
            {
              className: "ces-inline",
              "data-ces-part": "root",
              "data-energy": energyOn ? "1" : "0",
              "data-motion": reducedMotion ? "reduced" : "full",
              "data-busy": busy ? "1" : "0",
              style: { "--ces-energy": String(energy) },
            },
            React.createElement(
              "div",
              {
                ref: trackRef,
                className: "ces-track",
                "data-ces-part": "track",
                "data-active": multiHasLevel ? "1" : "0",
                "data-locked": locked ? "1" : "0",
                "data-dragging": following ? "1" : "0",
                "data-pressed": draft !== null && !reducedMotion ? "1" : "0",
                role: "slider",
                tabIndex: locked || levelCount <= 1 ? -1 : 0,
                "aria-label": "推理等级",
                "aria-valuemin": 0,
                "aria-valuemax": Math.max(0, levelCount - 1),
                "aria-valuenow": shownIndex,
                "aria-valuetext": shownLevel !== null ? shownLevel.name : "",
                "aria-disabled": locked || levelCount <= 1 ? "true" : undefined,
                title: trackTitle,
                onPointerDown: onTrackPointerDown,
                onPointerMove: onTrackPointerMove,
                onPointerUp: endDrag,
                onPointerCancel: cancelDrag,
                onLostPointerCapture: cancelDrag,
                onKeyDown: onKeyDown,
                onClick: swallow,
              },
              React.createElement("div", {
                className: "ces-fill",
                "data-ces-part": "fill",
                // 宽度 = 旋钮圆心 + 半径 − 2px（见 fillWidthOf）：右端圆弧与旋钮同心嵌套，不露缺口。
                style: { width: fillWidth, opacity: multiHasLevel ? 1 : 0 },
              }),
              // 最高档层：静止底色渐变 + 灰度极光。reveal 每次 +1 就换 a/b → 擦入动画重播（光斑不受影响）。
              React.createElement(
                "div",
                { className: "ces-energy", "data-ces-part": "energy", "data-reveal": reveal > 0 ? (reveal % 2 === 1 ? "a" : "b") : undefined, style: { width: fillWidth } },
                React.createElement(
                  "div",
                  { ref: wipeRef, className: "ces-wipe", "data-ces-part": "wipe" },
                  React.createElement(
                    "div",
                    { ref: wipeContentRef, className: "ces-energy-content", "data-ces-part": "wipe-content" },
                    React.createElement("canvas", { ref: canvasRef, className: "ces-aurora-canvas", "aria-hidden": "true" }),
                    React.createElement("div", { className: "ces-aurora", "data-ces-part": "aurora" }, AURORA_NODES),
                  ),
                ),
              ),
              energyOn && !reducedMotion
                 ? React.createElement(
                     "div",
                     { className: "ces-stars", "data-ces-part": "stars", "aria-hidden": "true", style: { width: fillWidth } },
                     React.createElement("div", { ref: starsRef, className: "ces-stars__in", "data-ces-part": "stars-in", "data-phase": reveal > 0 ? "entering" : "on" }, STAR_NODES),
                   )
                 : null,
              tickNodes,
              energyOn && !reducedMotion && reveal > 0
                 ? React.createElement("span", { key: reveal, className: "ces-burst", "data-ces-part": "burst", "aria-hidden": "true", style: { left: knobOffset } }, BURST_NODES)
                 : null,
               React.createElement("div", {
                ref: knobRef,
                className: "ces-knob",
                "data-ces-part": "knob",
                style: { left: knobOffset },
              }),
            ),
            errorText_ !== null
              ? React.createElement("div", { className: "ces-error", "data-ces-part": "error", role: "status" }, errorText_)
              : null,
          ),
          host.container,
        );
      }

      // 锚点：不可见、不占位，只用来(1)拿住插槽给的 sessionId 上下文 (2)反查自己的 composer。
      return React.createElement("span", {
        ref: anchorRef,
        hidden: true,
        "data-ces-part": "anchor",
        "aria-hidden": "true",
      }, ui);
    }

    /* ════════════════════════════ 插件接线 ════════════════════════════ */

    /**
     * 三个服务都是官方客户端插件已经在用的（slots 不必说；sessions 与 modelDirectories
     * 是 client-ui-model-selection / client-ui-workspace 的既有注入面）。
     * 这里刻意**不**注入 locale / theme：多声明一个可能不存在的服务会让 fiber 停在
     * PENDING，代价远大于省下两行文案。
     */
    var inject = ["slots", "sessions", "modelDirectories"];

    function apply(ctx) {
      // 样式挂在插件 fiber 的 effect 生命周期上：禁用/更新/卸载插件时随 fiber 销毁移除 <style>。
      // 测试桩或精简 ctx 没有 effect 时退化为直接挂载（幂等）。
      if (ctx && typeof ctx.effect === "function") {
        ctx.effect(function () {
          installStyles();
          return uninstallStyles;
        }, "codex-aurora:styles");
      } else {
        installStyles();
      }
      try {
        ctx.slots.inject(SLOT_NAME, function () {
          return ctx.slots.register(
            {
              name: SLOT_NAME,
              id: ENTRY_ID,
              order: ENTRY_ORDER,
              label: function () { return "Reasoning effort"; },
              // 会话 id 的第二条来路（标准 props 一般已经带了；两条都走 props.sessionId）。
              inject: function (sessionId) { return { sessionId: sessionId }; },
            },
            function SlotComponent(props) {
              return React.createElement(CodexEffortSlider, Object.assign({}, props, { __ctx: ctx }));
            },
          );
        });
      } catch (error) {
        // 注册失败只意味着这块控件不出现，绝不能连累宿主输入区。
        try { console.error("[" + PACKAGE_ID + "] 插槽注册失败，控件不会出现：", error); } catch (e) { /* 忽略 */ }
      }
    }

    exports.apply = apply;
    exports.inject = inject;
    // 离线测试用的接缝（纯函数 + 桥 + 组件本身）。运行时无副作用。
    exports.__internals = {
      CSS: CSS,
      SLOT_NAME: SLOT_NAME,
      ENTRY_ID: ENTRY_ID,
      ROW_PADDING_BLOCK: ROW_PADDING_BLOCK,
      EFFORT_ROW_LABELS: EFFORT_ROW_LABELS,
      CodexEffortSlider: CodexEffortSlider,
      createMenuBridge: createMenuBridge,
      findEffortRow: findEffortRow,
      firstSpanText: firstSpanText,
      levelsOf: levelsOf,
      modelOf: modelOf,
      effectiveEffortId: effectiveEffortId,
      indexOfLevel: indexOfLevel,
      indexFromPct: indexFromPct,
      pctFromIndex: pctFromIndex,
      energyFor: energyFor,
      STAR_COUNT: STAR_ANCHORS.length,
      BURST_COUNT: BURST_COUNT,
      starStep: starStep,
      startStarMotion: startStarMotion,
      startAurora: startAurora,
      SPRING_EASE: SPRING_EASE,
      valueColorFor: valueColorFor,
      isOffLevel: isOffLevel,
      pickStartupLevel: pickStartupLevel,
      findValueElement: findValueElement,
      findSeatEffort: findSeatEffort,
      knobOffsetOf: knobOffsetOf,
      playAuroraWipe: playAuroraWipe,
      fillWidthOf: fillWidthOf,
      KNOB_RADIUS: KNOB_RADIUS,
      KNOB_SIZE: KNOB_SIZE,
      TRACK_HEIGHT: TRACK_HEIGHT,
      isMaxPct: isMaxPct,
      MAX_PCT: MAX_PCT,
      MAX_FILL_GRADIENT: MAX_FILL_GRADIENT,
      AURORA_CSS: AURORA_CSS,
      AURORA_BLOBS: AURORA_BLOBS,
      AURORA_BASE: AURORA_BASE,
      AURORA_ALPHA: AURORA_ALPHA,
      AURORA_RADIUS: AURORA_RADIUS,
      COLOR_BLUE: COLOR_BLUE,
      COLOR_TEXT_BLUE: COLOR_TEXT_BLUE,
      COLOR_TEXT_VIOLET: COLOR_TEXT_VIOLET,
      clamp01: clamp01,
      installStyles: installStyles,
      uninstallStyles: uninstallStyles,
    };

    return module.exports;
  },
});
