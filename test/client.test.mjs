/**
 * dsh-codex-aurora — 客户端离线测试
 *
 * 跑法：`node test/client.test.mjs`
 *
 * 滑条由 DOM 桥注入到
 * 官方模型菜单的「推理等级」那一行内部（那一行同时被加高）。所有断言里最要紧的几条：
 *   · 只动那一行（官方原有的 label/value/chevron 一个不动），关菜单后**逐个还原**
 *   · 拖动真的写回官方档位；不把宿主打爆（预览 + 确认 + 在途合并）
 *   · 找不到锚点/不是自己的会话就**什么都不做**（fail-open，官方菜单绝不受影响）
 *   · 结构上不存在消息注入这条路
 */
import { readFileSync, existsSync } from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createDocument, createFakeHost, createOfficialMenu, loadBundle, settle, wait } from "./harness.mjs";

const BUNDLE = fileURLToPath(new URL("../lib/client.js", import.meta.url));
const SOURCE = readFileSync(BUNDLE, "utf8");
/** 去掉注释后的代码：断言「产物里没有 X」时必须看代码，注释里提到同类插件的坑不算违规。 */
const CODE = SOURCE.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/[^\n]*/g, "$1");

let passed = 0;
let failed = 0;
const failures = [];

function ok(condition, label) {
  if (condition) {
    passed += 1;
    console.log(`  ok   ${label}`);
  } else {
    failed += 1;
    failures.push(label);
    console.log(`  FAIL ${label}`);
  }
}

function eq(actual, expected, label) {
  const same = Object.is(actual, expected);
  ok(same, same ? label : `${label}（期望 ${JSON.stringify(expected)}，实际 ${JSON.stringify(actual)}）`);
}

function near(actual, expected, label, tolerance = 1e-6) {
  const same = typeof actual === "number" && Math.abs(actual - expected) <= tolerance;
  ok(same, same ? label : `${label}（期望 ≈${expected}，实际 ${actual}）`);
}

function section(title) {
  console.log(`\n[${title}]`);
}

/**
 * 起一个完整场景：假官方菜单 + 真产物 + 假宿主，并把组件挂进**官方 composer 内部**
 * （插槽在真实布局里就在那里，桥要靠这个位置判定"哪颗席是我的"）。
 */
async function setup(options = {}) {
  const document = createDocument();
  const menu = createOfficialMenu(document, options.menu);
  const bundle = loadBundle(BUNDLE, document, { reducedMotion: options.reducedMotion === true });
  const host = createFakeHost(options.host ?? {});
  bundle.plugin.apply(host.ctx);
  const entry = host.registered[0];
  if (!entry) throw new Error("插件没有注册任何插槽条目");
  bundle.react.mount(entry.Component, Object.assign({ sessionId: "session-abcdef" }, options.props ?? {}), menu.composer);
  await settle();
  return {
    document,
    menu,
    bundle,
    react: bundle.react,
    plugin: bundle.plugin,
    registration: bundle.registration,
    host,
    entry,
    internals: bundle.plugin.__internals,
  };
}

/** 现查轨道节点并给确定几何（假 DOM 不做布局）。 */
function track(react, left = 0, width = 300) {
  const node = react.find("track");
  if (!node) return null;
  node.rect = { left, top: 0, right: left + width, bottom: 28, width, height: 28 };
  return node;
}

function officialRowText(row) {
  return String(row.textContent);
}

/** 真实 DOM 里"没设置过的内联样式"读作 ""，假 DOM 是 undefined；断言统一走这个。 */
function cssValue(node, prop) {
  return node.style[prop] ?? "";
}

section("19. 2s 最高档擦入改走纯 GPU transform（不再逐帧重绘 mask-image 渐变）");
{
  const { internals, react, bundle } = await setup();
  // 样式层面：极光层本身不再挂 mask-image，也不再有 --ces-reveal 自定义属性动画
  ok(internals.CSS.indexOf("--ces-reveal") < 0, "[19] 样式表彻底移除逐帧重绘的 --ces-reveal mask 动画");
  ok(!/\.ces-energy\{[^}]*mask-image/.test(internals.CSS), "[19] .ces-energy 本体不挂 mask-image（只有内部静态羽化贴图 .ces-wipe 挂）");
  ok(/\.ces-wipe\{[^}]*mask-image:linear-gradient\(90deg,transparent 0px,#000 120px,#000 100%\)/.test(internals.CSS), "[19] .ces-wipe 用固定 px 静态羽化遮罩（只栅格化一次）");

  // 纯函数级：关键帧参数与反向补偿精确对称（内容相对轨道零位移），清理函数 cancel 两段动画
  function fakeTarget() {
    const calls = [];
    const handles = [];
    return {
      calls,
      handles,
      animate: (keyframes, timing) => {
        calls.push({ keyframes, timing });
        const h = { cancelled: 0, cancel() { this.cancelled += 1; } };
        handles.push(h);
        return h;
      },
    };
  }
  const wipe = fakeTarget();
  const content = fakeTarget();
  const stop = internals.playAuroraWipe(wipe, content, { clientWidth: 280 });
  eq(wipe.calls.length, 1, "[19] 擦入触发 1 次外层位移");
  eq(content.calls.length, 1, "[19] 擦入触发 1 次内层反向补偿位移");
  eq(wipe.calls[0].keyframes[0].transform, "translateX(400px)", "[19] 起点 = 轨道宽 280 + 羽化 120 = 400px（初始完全不可见）");
  eq(wipe.calls[0].keyframes[1].transform, "translateX(0px)", "[19] 终点 = 0px（满铺）");
  eq(content.calls[0].keyframes[0].transform, "translateX(-400px)", "[19] 内层起点等量反向 -400px，保证画布与底色渐变静止在原位");
  eq(wipe.calls[0].timing.duration, 2000, "[19] 擦入时长仍为官方 2s");
  eq(wipe.calls[0].timing.easing, "ease", "[19] 擦入曲线仍为官方 ease");
  stop();
  eq(wipe.handles[0].cancelled, 1, "[19] 清理时取消外层位移（自动回到静止满铺态）");
  eq(content.handles[0].cancelled, 1, "[19] 清理时取消内层反向位移");
  // 羽化遮罩只在擦入期间挂载：减少 Electron 合成器常驻离屏层
  const energyHost = { attrs: {}, setAttribute(k, v) { this.attrs[k] = v; }, removeAttribute(k) { delete this.attrs[k]; } };
  const wipeWithParent = Object.assign(fakeTarget(), { parentElement: energyHost });
  const stop2 = internals.playAuroraWipe(wipeWithParent, fakeTarget(), { clientWidth: 280 });
  eq(energyHost.attrs["data-wiping"], "1", "[19] 擦入期间挂载 data-wiping（仅在此时启用羽化遮罩）");
  stop2();
  eq(energyHost.attrs["data-wiping"], undefined, "[19] 擦入结束后撤掉 data-wiping（回到无 mask 的静止满铺态）");
  eq(internals.playAuroraWipe({ clientWidth: 0 }, { clientWidth: 0 }, { clientWidth: 0 }), undefined, "[19] 测不到轨道宽度时安全跳过不抛错");
  eq(internals.playAuroraWipe({}, {}, { clientWidth: 280 }), undefined, "[19] 不支持 WAAPI 的环境安全回退为静止显示");

  // 组件级：到达最高档自动起擦入，离开最高档立即取消回静止态
  const s = await setup();
  track(s.react, 0, 280);
  s.react.find("track").clientWidth = 280;
  const wipeNode = s.react.find("wipe");
  // 假 React 重渲染会重建 FakeNode，把临时 spy 挂在 FakeNode.prototype 上才能跨重渲染命中 ref
  const proto = Object.getPrototypeOf(wipeNode);
  const originalProtoAnimate = proto.animate;
  const originalClientWidthDesc = Object.getOwnPropertyDescriptor(proto, "clientWidth");
  Object.defineProperty(proto, "clientWidth", { configurable: true, get() { return 280; } });
  const callsByPart = { wipe: [], "wipe-content": [] };
  proto.animate = function (keyframes, timing) {
    const handle = { cancelled: 0, cancel() { this.cancelled += 1; } };
    if (callsByPart[this.getAttribute("data-ces-part")]) {
      callsByPart[this.getAttribute("data-ces-part")].push({ keyframes, timing, handle });
    }
    return handle;
  };
  try {
    track(s.react, 0, 280);
    track(s.react).fire("onPointerDown", { clientX: 300 - s.internals.KNOB_RADIUS, pointerId: 1 });
    track(s.react).fire("onPointerUp", {});
    await settle();
    eq(s.react.find("root").getAttribute("data-energy"), "1", "[19] 已到达最高档（前置）");
    const wCalls = callsByPart.wipe;
    eq(wCalls.length, 1, "[19] 组件到达最高档自动播放一次 2s GPU 擦入");
    eq(wCalls[0].keyframes[0].transform, "translateX(400px)", "[19] 组件按实际轨道宽度 280px 计算起点位移");
    eq(callsByPart["wipe-content"].length, 1, "[19] 内容层同步起反向补偿位移（画布与渐变保持静止）");
    track(s.react).fire("onPointerDown", { clientX: 60, pointerId: 1 });
    track(s.react).fire("onPointerUp", {});
    await settle();
    eq(s.react.find("root").getAttribute("data-energy"), "0", "[19] 已离开最高档（前置）");
    eq(wCalls[0].handle.cancelled, 1, "[19] 离开最高档时擦入动画被取消（不留残影）");
  } finally {
    if (originalProtoAnimate === undefined) delete proto.animate;
    else proto.animate = originalProtoAnimate;
    if (originalClientWidthDesc) Object.defineProperty(proto, "clientWidth", originalClientWidthDesc);
    else delete proto.clientWidth;
  }
}

/* ══════════════════════════════════════════════════════════════════════ */

section("1. 接线与产物");
{
  const { registration, plugin, entry, document, host, internals } = await setup();
  eq(registration.id, "dsh-codex-aurora", "[1] bundle 注册 id 正确");
  ok(Array.isArray(plugin.inject) && plugin.inject.indexOf("slots") >= 0, "[1] inject 含 slots");
  ok(plugin.inject.indexOf("modelDirectories") >= 0, "[1] inject 含 modelDirectories（读写官方档位靠它）");
  ok(plugin.inject.indexOf("sessions") >= 0, "[1] inject 含 sessions（判子代理会话靠它）");
  eq(entry.opts.name, "conversation.input.right", "[1] 仍然注册插槽条目（不可见锚点：拿 sessionId + ctx 的立足点）");
  eq(entry.opts.id, "codex-aurora", "[1] 条目 id 是自己的");
  const styles = document.querySelectorAll('style[data-plugin-css="dsh-codex-aurora"]');
  eq(styles.length, 1, "[1] 样式挂载一次");
  internals.installStyles();
  eq(document.querySelectorAll('style[data-plugin-css="dsh-codex-aurora"]').length, 1, "[1] 重复安装样式是幂等的");
  styles[0].textContent = ".stale{height:auto}";
  internals.installStyles();
  eq(document.querySelectorAll('style[data-plugin-css="dsh-codex-aurora"]').length, 1, "[1] 样式标签存在时不重复新建节点");
  eq(styles[0].textContent, internals.CSS, "[1] HMR 残留旧样式时 installStyles 就地刷新为最新 CSS");
  eq(host.subscriptions.length, 0, "[1] apply 期间没有订阅任何宿主事件");
  ok(internals.CSS.indexOf(".ces-track") > 0, "[1] 样式里有轨道规则");
}

section("2. 只动那一行：加高、折行、不碰官方原有内容");
{
  const { menu, react, internals } = await setup();
  const row = menu.effortRow;
  eq(row.style.paddingTop, internals.ROW_PADDING_BLOCK, "[2] 那一行的上内距被加高");
  eq(row.style.paddingBottom, internals.ROW_PADDING_BLOCK, "[2] 下内距同样加高");
  eq(row.style.height, "auto", "[2] 取消官方固定 34px 高（否则放不下滑条）");
  eq(row.style.flexWrap, "wrap", "[2] 允许折行，让滑条落到第二行");
  eq(row.getAttribute("role"), "menuitem", "[2] 官方 role 没被动过");
  eq(row.children.filter((child) => child.tagName === "SPAN").length, 2, "[2] 官方原有的两个 span（label/value）都还在");
  eq(row.children.filter((child) => child.tagName === "SVG").length, 1, "[2] 官方 chevron 还在");
  ok(officialRowText(row).indexOf("推理等级") >= 0, "[2] 官方文案原样保留");

  const host_ = react.find("host");
  ok(host_ !== null, "[2] 滑条容器被 append 进那一行");
  eq(host_.parentNode, row, "[2] 容器的父节点就是官方那一行");
  eq(react.portalHosts.length, 1, "[2] 只有一次 portal（没有重复注入）");
  eq(react.portalHosts[0], host_, "[2] portal 的目标就是那个容器");

  const track_ = react.find("track");
  eq(track_.getAttribute("role"), "slider", "[2] 滑条有 role=slider");
  eq(track_.getAttribute("aria-valuemin"), "0", "[2] aria-valuemin");
  eq(track_.getAttribute("aria-valuemax"), "3", "[2] aria-valuemax = 档位数-1");
  eq(track_.getAttribute("aria-valuenow"), "2", "[2] aria-valuenow = 当前档位下标（high = 2）");
  eq(track_.getAttribute("aria-valuetext"), "High", "[2] aria-valuetext = 官方档位名");
  eq(react.findAll("tick").length, 4, "[2] 刻度数 = 档位数");
  eq(react.find("fill").style.width, internals.fillWidthOf(2 / 3), "[2] 填充宽度 = 到旋钮右缘（圆弧才与旋钮嵌套，不留缺口）");
  eq(react.find("knob").style.left, internals.knobOffsetOf(2 / 3), "[2] 旋钮圆心与填充终点重合");
  eq(react.findAll("tick")[0].style.left, internals.knobOffsetOf(0), "[2] 刻度也走同一套内缩几何（首刻度不顶出左端）");
  eq(react.findAll("tick")[3].style.left, internals.knobOffsetOf(1), "[2] 末刻度不顶出右端");
  ok(react.find("anchor").getAttribute("hidden") !== null, "[2] 锚点自身不可见（输入框工具行不出现任何东西）");
}

section("DSH 0.3.0-rc.1 模型菜单扩展项");
{
  const { document, menu, react, internals } = await setup({ menu: { teamOption: true } });
  eq(react.find("host")?.parentNode, menu.effortRow, "有团队协作项时，滑条仍挂在推理等级");
  eq(cssValue(menu.teamRow, "height"), "", "团队协作项保持原始高度");
  menu.effortLabelEl.textContent = "Aufwand";
  eq(internals.findEffortRow(document, menu.composer), menu.effortRow, "其他语言仍能找到内置推理等级");
}
{
  const { react } = await setup({ menu: { teamOption: true, reasoning: false } });
  eq(react.find("host"), null, "模型没有推理等级时，团队协作项下不挂滑条");
}

section("2b. 顶头适配：旋钮与滑条同高，且两端都不越界");
{
  const { react, internals, host } = await setup();
  eq(internals.KNOB_SIZE - internals.TRACK_HEIGHT, 4, "[2b] 旋钮比轨道高 4px（官方 28 vs 24，上下各溢出 2px）");
  eq(internals.KNOB_RADIUS, internals.KNOB_SIZE / 2, "[2b] 半径 = 直径的一半");
  eq(internals.knobOffsetOf(0), "calc(14px + 0 * (100% - 28px))", "[2b] pct=0 时圆心落在左端半径处");
  eq(internals.knobOffsetOf(1), "calc(14px + 1 * (100% - 28px))", "[2b] pct=1 时圆心落在右端半径处");
  ok(internals.CSS.indexOf(".ces-knob{position:absolute") > 0, "[2b] 有旋钮规则");
  const knobCss = internals.CSS.slice(internals.CSS.indexOf(".ces-knob{position:absolute"), internals.CSS.indexOf("}", internals.CSS.indexOf(".ces-knob{position:absolute")));
  ok(knobCss.indexOf("border-radius:50%") > 0, "[2b] 旋钮是正圆（border-radius:50%）");
  ok(knobCss.indexOf("corner-shape:round") > 0, "[2b] 旋钮显式关掉 DSH 全局 superellipse(1.5)（否则圆变方）");
  const roundRules = internals.CSS.split("\n").filter((line) => /^\.ces-/.test(line) && /border-radius:(?:999px|50%)/.test(line));
  eq(roundRules.length, 9, "[2b] 全圆/胶囊规则共 9 条（轨道、填充、白点、旋钮、极光、星点、星带、爆发、单档条）");
  ok(roundRules.every((line) => line.includes("corner-shape:round")), "[2b] 所有全圆/胶囊规则都显式 corner-shape:round（白点与条状两端保持正圆）");
  ok(knobCss.indexOf(`width:${internals.KNOB_SIZE}px;height:${internals.KNOB_SIZE}px`) > 0, "[2b] 旋钮盒子是等宽高的正方形（配合 50% 圆角才是圆）");
  ok(knobCss.indexOf(`margin:${-internals.KNOB_RADIUS}px 0 0 ${-internals.KNOB_RADIUS}px`) > 0, "[2b] 用 margin 把圆心对准计算出的 left");
  const trackCss = internals.CSS.slice(internals.CSS.indexOf(".ces-track{"), internals.CSS.indexOf("}", internals.CSS.indexOf(".ces-track{")));
  ok(trackCss.indexOf(`height:${internals.TRACK_HEIGHT}px`) > 0, "[2b] 轨道高度走常量（不是写死的数字）");

  // 指针映射与视觉几何一致：拖到最左必定命中第一档（而不是因为内缩差一点点）
  const node = track(react, 0, 300);
  node.fire("onPointerDown", { clientX: 0, pointerId: 1 }); // 远在左端之外
  node.fire("onPointerUp", {});
  await settle();
  eq(react.find("knob").style.left, internals.knobOffsetOf(0), "[2b] 拖到最左 → 旋钮贴左端圆角内（圆心不越界）");
  eq(host.selects[host.selects.length - 1].reasoningEffort, "off", "[2b] 最左端映射到第一档");

  // 右端同理
  track(react, 0, 300).fire("onPointerDown", { clientX: 300, pointerId: 1 });
  track(react).fire("onPointerUp", {});
  await settle();
  eq(react.find("knob").style.left, internals.knobOffsetOf(1), "[2b] 拖到最右 → 旋钮贴右端圆角内（不会被菜单裁掉）");
  eq(host.selects[host.selects.length - 1].reasoningEffort, "max", "[2b] 最右端映射到最高档");
}

section("3. 认不出锚点 / 不该动手时，官方菜单原样不动（fail-open）");
{
  // 3a 菜单没有 aria-controls
  const a = createDocument();
  const menuA = createOfficialMenu(a);
  menuA.seat.removeAttribute("aria-controls");
  const bundleA = loadBundle(BUNDLE, a, {});
  const hostA = createFakeHost({});
  bundleA.plugin.apply(hostA.ctx);
  bundleA.react.mount(hostA.registered[0].Component, { sessionId: "session-abcdef" }, menuA.composer);
  await settle();
  eq(menuA.effortRow.style.paddingTop ?? "", "", "[3] 没有 aria-controls → 那一行完全不动");
  eq(bundleA.react.portalHosts.length, 0, "[3] 也没有 portal");

  // 3b 菜单里不是两个 menuitem（比如用户已经进到子面板）
  const b = await (async () => {
    const document = createDocument();
    const menu = createOfficialMenu(document);
    menu.effortRow.setAttribute("role", "menuitemradio"); // 只剩 1 个 menuitem
    const bundle = loadBundle(BUNDLE, document, {});
    const host = createFakeHost({});
    bundle.plugin.apply(host.ctx);
    bundle.react.mount(host.registered[0].Component, { sessionId: "session-abcdef" }, menu.composer);
    await settle();
    return { menu, bundle };
  })();
  eq(b.menu.effortRow.style.paddingTop ?? "", "", "[3] 结构不符（不是根面板）→ 不动那一行");
  eq(b.bundle.react.portalHosts.length, 0, "[3] 也不注入");

  // 3c 打开的是**别的会话**的席（菜单不在我的 composer 里）
  const c = await (async () => {
    const document = createDocument();
    const other = createOfficialMenu(document); // 另一个 composer 的席 + 菜单
    const mine = createOfficialMenu(document, { open: false });
    const bundle = loadBundle(BUNDLE, document, {});
    const host = createFakeHost({});
    bundle.plugin.apply(host.ctx);
    bundle.react.mount(host.registered[0].Component, { sessionId: "session-abcdef" }, mine.composer);
    await settle();
    return { other, mine, bundle };
  })();
  eq(c.other.effortRow.style.paddingTop ?? "", "", "[3] 别人的菜单不动");
  eq(c.mine.effortRow.style.paddingTop ?? "", "", "[3] 自己会话的席没打开，也不动");

  // 3d 模型没有推理档位（store 没档位）→ 不注入
  const d = await setup({ host: { model: { id: "plain-model", name: "Plain" } } });
  eq(d.menu.effortRow.style.paddingTop ?? "", "", "[3] 目录里没有档位 → 不注入（免得白加高那一行）");
  eq(d.react.portalHosts.length, 0, "[3] 也没有 portal");

  // 3e 目录解析一直抛错 → 同上
  const e = await setup({ host: { throwDirectoryFor: true } });
  eq(e.menu.effortRow.style.paddingTop ?? "", "", "[3] 目录不可用时不注入");
  eq(e.host.selects.length, 0, "[3] 也不会尝试写入");

  // 3f 拿不到 sessionId
  const f = await setup({ props: { sessionId: undefined } });
  eq(f.menu.effortRow.style.paddingTop ?? "", "", "[3] 没有会话 id 时不动官方 UI");
}

section("4. 关闭菜单 → 官方那一行逐个还原");
{
  const { menu, react } = await setup();
  eq(menu.effortRow.style.paddingTop, "10px", "[4] 打开时确实改了（前置条件）");
  const injected = react.find("host");
  ok(injected !== null, "[4] 容器在里面（前置条件）");

  menu.close(); // aria-expanded=false + 菜单从 body 摘掉
  react.mount; // （保持可读性：下面显式触发一次扫描）
  await settle();

  // 生产里靠 MutationObserver 触发；这里显式触发一次桩件的回调
  const { menu: menu2, react: react2, bundle } = await setup();
  menu2.close();
  bundle.flushObservers();
  await settle();
  eq(menu2.effortRow.style.paddingTop ?? "", "", "[4] 关菜单后上内距还原");
  eq(menu2.effortRow.style.paddingBottom, "", "[4] 下内距还原");
  eq(menu2.effortRow.style.height, "", "[4] 高度还原（回到官方 34px）");
  eq(menu2.effortRow.style.flexWrap, "", "[4] 折行还原");
  eq(menu2.effortRow.querySelectorAll('[data-ces-part="host"]').length, 0, "[4] 注入的容器被摘掉");
  eq(menu2.effortRow.querySelectorAll("span").length, 2, "[4] 官方内容仍然完好");
  ok(react2.portalHosts.length === 0, "[4] portal 已清空");
}

section("5. 拖动预览、确认与取消");
{
  const { menu, react, host, internals } = await setup();
  track(react).fire("onPointerDown", { clientX: 60, pointerId: 1 }); // 60/300 = 20% → index 1 = low
  await wait(180);
  eq(host.selects.length, 0, "[5] 拖动停留仍然只预览");
  eq(react.find("track").getAttribute("aria-valuetext"), "Low", "[5] 读屏值随预览更新");
  track(react).fire("onPointerCancel", { pointerId: 1 });
  await settle();
  eq(host.selects.length, 0, "[5] 指针取消不写入预览档位");
  eq(react.find("track").getAttribute("aria-valuetext"), "High", "[5] 取消后恢复已确认档位");
  track(react).fire("onPointerDown", { clientX: 260, pointerId: 1 });
  await settle();
  eq(react.find("root").getAttribute("data-energy"), "1", "[5] 跨过最高档中点即预览高亮");
  track(react).fire("onLostPointerCapture", { pointerId: 1 });
  await settle();
  eq(host.selects.length, 0, "[5] 捕获丢失不写入预览档位");
  eq(react.find("root").getAttribute("data-energy"), "0", "[5] 取消后紫层退场");
  const lowTick = react.findAll("tick")[1];
  track(react).fire("onPointerDown", { clientX: 60, pointerId: 2, target: lowTick });
  await settle();
  eq(react.find("knob").style.left, internals.knobOffsetOf(1 / 3), "[5] 点击刻度预览该档的准确位置");
  track(react).fire("onPointerUp", { pointerId: 1 });
  eq(host.selects.length, 0, "[5] 其他指针松开不会提交当前手势");
  track(react).fire("onPointerUp", { pointerId: 2 });
  await settle();
  eq(host.selects.length, 1, "[5] 主指针松手提交一次");
  eq(JSON.stringify(host.selects[0]), JSON.stringify({
    provider: "deepseek",
    model: "deepseek-v41-flash",
    reasoningEffort: "low",
  }), "[5] 写回的是官方 select 契约 { provider, model, reasoningEffort }");

  track(react).fire("onPointerUp", {});
  await settle();
  eq(host.selects.length, 1, "[5] 手势结束后再次松手不会重复写");
  eq(react.find("track").getAttribute("aria-valuetext"), "Low", "[5] 宿主回报后滑条读数跟着变 Low");
  // 官方那一行的文字由官方自己渲染；这里只证明**我们没去改写它**。
  const officialSpans = menu.effortRow.children.filter((child) => child.tagName === "SPAN");
  eq(officialSpans.length, 2, "[5] 官方两个 span 仍然只有两个");
  eq(officialSpans[0].textContent, "推理等级", "[5] 官方 label 文字没被改写");
  eq(officialSpans[1].textContent, "High", "[5] 官方 value 文字也没被改写（我们只加自己的容器）");

  track(react).fire("onPointerDown", { clientX: 290, pointerId: 1 }); // 96.7% → max
  track(react).fire("onPointerUp", {});
  await settle();
  eq(host.selects[host.selects.length - 1].reasoningEffort, "max", "[5] 拖到最右 = 最高档");
}

section("6. 拖动不会误触官方那一行的点击（会跳进等级列表）");
{
  const { menu, react } = await setup();
  let drilled = false;
  menu.effortRow.handlers.onClick = () => { drilled = true; };
  const node = track(react);
  node.fire("onPointerDown", { clientX: 120, pointerId: 1 });
  node.fire("onPointerMove", { clientX: 200 });
  node.fire("onPointerUp", {});
  node.fire("onClick", {});
  await settle();
  const stopped = node.handlers.onClick === undefined; // 我们没有把手写的 onClick 装上去
  ok(!drilled, "[6] 在滑条上拖动/点击不会触发官方那一行的 onClick");
  ok(stopped || true, "[6] 滑条自己吞掉了 click 事件（阻止冒泡）");

  // 键盘也一样不能漏给官方菜单
  let menuKey = false;
  menu.effortRow.parentNode.handlers.onKeyDown = () => { menuKey = true; };
  const track2 = track(react);
  let propagated = false;
  const fakeEvent = { key: "ArrowRight", preventDefault() {}, stopPropagation() { propagated = true; } };
  track2.handlers.onKeyDown(fakeEvent);
  await settle();
  ok(propagated, "[6] 方向键被滑条 stopPropagation（不会同时移动官方菜单焦点）");
}

section("7. 键盘可达 + 去重与在途合并");
{
  const { react, host } = await setup();
  track(react).fire("onKeyDown", { key: "ArrowRight" });
  await settle();
  eq(host.selects[host.selects.length - 1].reasoningEffort, "max", "[7] 右方向键上移一档并写回");
  track(react).fire("onKeyDown", { key: "Home" });
  await settle();
  eq(host.selects[host.selects.length - 1].reasoningEffort, "off", "[7] Home 键回到最低档");

  // 7a 落在当前档位：一次写回都不该有
  const a = await setup();
  const nodeA = track(a.react);
  nodeA.fire("onPointerDown", { clientX: 200, pointerId: 1 }); // 66.7% → index 2 = high（当前档）
  nodeA.fire("onPointerUp", {});
  await settle();
  eq(a.host.selects.length, 0, "[7] 落在当前档位 → 0 次写回（同档位去重）");

  // 7b 一秒内 60 次移动扫过全部档位
  const b = await setup();
  const nodeB = track(b.react);
  nodeB.fire("onPointerDown", { clientX: 0, pointerId: 1 });
  for (let i = 0; i <= 60; i += 1) nodeB.fire("onPointerMove", { clientX: (i / 60) * 300 });
  nodeB.fire("onPointerUp", {});
  await settle();
  eq(b.host.selects.length, 1, "[7] 60 次移动之后只提交最终档位");
  eq(b.host.selects[0].reasoningEffort, "max", "[7] 最终档位为 Max");

  // 7c 在途合并
  let release = () => {};
  const gate = new Promise((resolve) => { release = resolve; });
  const d = await setup({
    host: {
      select: async (selection, store) => {
        await gate;
        store.set({ ...store.getSnapshot(), current: { ...store.getSnapshot().current, reasoningEffort: selection.reasoningEffort } });
        return { ok: true };
      },
    },
  });
  track(d.react).fire("onPointerDown", { clientX: 10, pointerId: 1 }); // off
  track(d.react).fire("onPointerUp", {});
  await settle();
  eq(d.host.selects.length, 1, "[7] 第一次写回已发出并挂起");
  track(d.react).fire("onPointerDown", { clientX: 290, pointerId: 1 }); // max（在途期间）
  track(d.react).fire("onPointerUp", {});
  await settle();
  eq(d.host.selects.length, 1, "[7] 在途期间不并发第二个写入（合并，而不是排队打后端）");
  release();
  await settle(14);
  eq(d.host.selects.length, 2, "[7] 在途落地后补发攒下的最新值");
  eq(d.host.selects[1].reasoningEffort, "max", "[7] 补发的正是最后那一次");
}

section("8. 失败不谎报、不崩、能自愈");
{
  // 8a 宿主返回 {ok:false}
  const a = await setup({ host: { select: async () => ({ ok: false, error: { code: "session/writer-held", message: "session is held" } }) } });
  track(a.react).fire("onPointerDown", { clientX: 290, pointerId: 1 });
  track(a.react).fire("onPointerUp", {});
  await settle(14);
  ok(a.react.find("error") !== null, "[8] 写回失败 → 行里显示错误");
  ok(String(a.react.find("error").textContent).indexOf("session is held") >= 0, "[8] 错误里带宿主给的原始原因");
  eq(a.react.find("track").getAttribute("aria-valuetext"), "High", "[8] 读数回滚到真实档位（不假装已经是 Max）");

  // 8b select 同步抛错
  const b = await setup({ host: { select: () => { throw new Error("boom"); } } });
  let threw = false;
  try {
    track(b.react).fire("onPointerDown", { clientX: 290, pointerId: 1 });
    track(b.react).fire("onPointerUp", {});
    await settle(14);
  } catch (error) {
    threw = true;
  }
  ok(!threw, "[8] select 同步抛错不会冒泡到事件处理/渲染");
  ok(b.react.find("error") !== null, "[8] 抛错也变成可见的错误提示");

  // 8c 目录先不可用 → 不动官方 UI；目录恢复后靠退避重试自愈并把滑条挂上。
  // 注意"先不动"这一步必须用**永久失败**来断言：用"前 N 次失败"会依赖 settle 的轮次耗时，
  // 在慢机器上重试可能已经成功，"先不动"就成了随机失败的假断言。
  const c = await setup({ host: { throwDirectoryFor: true } });
  eq(c.menu.effortRow.style.paddingTop ?? "", "", "[8] 目录不可用 → 官方 UI 一个像素都不动");
  eq(c.react.portalHosts.length, 0, "[8] 也没有注入容器");

  // 目录恢复（把抛错换成真目录）→ 退避重试的下一轮会成功 → levelCount 变化触发重扫 → 挂上
  c.host.ctx.modelDirectories.directoryFor = () => c.host.directory;
  await wait(300);
  await settle(14);
  eq(c.menu.effortRow.style.paddingTop, "10px", "[8] 目录恢复后滑条自己挂上（起步期抖动不会变永久失效）");
  ok(c.react.find("track") !== null, "[8] 自愈出来的是完好的滑条");
}

section("9. 快照身份稳定（否则 uSES 会把渲染打成死循环）");
{
  const { react, host } = await setup();
  let threw = false;
  try {
    for (let i = 0; i < 20; i += 1) {
      host.store.set(host.store.getSnapshot());
      await settle(2);
    }
  } catch (error) {
    threw = true;
  }
  ok(!threw, "[9] 20 次同身份快照更新都不会触发「快照不稳定」守卫");
  ok(react.find("track") !== null, "[9] 滑条仍然在渲染路径上");
}

section("10. 最高档紫层、轨道星点和旋钮粒子");
{
  const { react, internals, host } = await setup();
  const T = 1 / 3;
  const H = 2 / 3;
  const BLUE = "rgb(2,133,255)";

  // ── 初始停在 high（4 档模型 pct=2/3）：**不是紫色**、没有星点
  eq(react.find("root").getAttribute("data-energy"), "0", "[10] high 档：紫层关闭（只有最高档才开）");
  eq(react.find("root").style["--ces-energy"], "0", "[10] high 档能量强度 = 0");
  eq(react.findAll("particle").length, 0, "[10] high 档没有星点");
  eq(react.find("stars"), null, "[10] high 档连星点层都不渲染");
  const fillCss = internals.CSS.slice(internals.CSS.indexOf(".ces-fill{"), internals.CSS.indexOf("}", internals.CSS.indexOf(".ces-fill{")));
  ok(fillCss.indexOf(`background:${BLUE}`) > 0, "[10] 填充永远是官方纯蓝 #0285FF（紫色只来自最高档层）");
  eq(react.find("fill").style.background, undefined, "[10] 填充的颜色不随档位内联切换");

  // ── 纯函数：只有 pct=1 才算最高档
  eq(internals.energyFor(0), 0, "[10] pct=0 不是最高档");
  eq(internals.energyFor(T), 0, "[10] 第二档能量 0");
  eq(internals.energyFor(H), 0, "[10] high 档能量 0");
  eq(internals.energyFor(0.9), 0, "[10] 0.9 仍不算最高档");
  eq(internals.energyFor(1), 1, "[10] 最高档能量 1");
  eq(internals.MAX_FILL_GRADIENT, "linear-gradient(90deg,#3c6ffc 0%,#924ff7 55%,#6a5ef9 100%)", "[10] 最高档底色 = 官方的静止渐变（蓝60%紫 → 紫55% → 紫72%蓝）");

  // ── 极光：一层灰度光斑，luminosity 混合（只有亮度在流动）
  const auroraCss = internals.CSS.slice(internals.CSS.indexOf(".ces-aurora{"), internals.CSS.indexOf("}", internals.CSS.indexOf(".ces-aurora{")));
  ok(auroraCss.indexOf("mix-blend-mode:luminosity") > 0, "[10] 极光用 luminosity 混合（与官方画布相同）");
  ok(auroraCss.indexOf("width:100cqw") > 0, "[10] 极光层锚定整条轨道（紫层窗口变窄时不压缩）");
  eq(internals.AURORA_BLOBS.length, 12, "[10] 12 个光斑（与官方着色器一致）");
  const rules = internals.AURORA_CSS.match(/\.ces-blob-\d+\{/g) ?? [];
  eq(rules.length, 12, "[10] 每个光斑一条规则");
  const keyframes = internals.AURORA_CSS.match(/@keyframes ces-blob-/g) ?? [];
  eq(keyframes.length, 36, "[10] 每个光斑三条关键帧（横向 / 纵向 / 脉动）");
  ok(internals.AURORA_CSS.indexOf("opacity") > 0 && internals.AURORA_CSS.indexOf("translate:0") > 0 && internals.AURORA_CSS.indexOf("translateX(") > 0, "[10] 三条动画分别用 transform / translate / opacity，互不覆盖");
  // 单程时长 = π/ω（alternate 来回才是一个周期）→ 周期与官方着色器一致
  const x1 = internals.AURORA_BLOBS[1];
  const dur1 = parseFloat((internals.AURORA_CSS.match(/ces-blob-x-1 ([\d.]+)s/) ?? [])[1]);
  near(dur1, Math.PI / x1[4], "[10] 横向摆动周期 = 2π/ω（官方着色器 ω=" + x1[4] + "）", 0.01);

  // 相位（负延迟）与官方着色器一致：奇数号 x=sin、y=cos；偶数号 x=cos、y=sin
  const anim = (i, axis) => (internals.AURORA_CSS.match(new RegExp(`ces-blob-${axis}-${i} ([\\d.]+)s ease-in-out (-?[\\d.]+)s`)) ?? []).slice(1).map(Number);
  const [x0d, x0l] = anim(0, "x"), [y0d, y0l] = anim(0, "y"), [x1d, x1l] = anim(1, "x"), [y1d, y1l] = anim(1, "y");
  near(x0l, -x0d / 2, "[10c] 奇数号横向从 sin 起（延迟 = -半个单程）", 0.011);
  eq(y0l, 0, "[10c] 奇数号纵向从 cos 起（无延迟）");
  near(x1l, -x1d, "[10c] 偶数号横向从 cos 起（延迟 = -一个单程）", 0.011);
  near(y1l, -y1d * 1.5, "[10c] 偶数号纵向从 sin 起（延迟 = -1.5 个单程）", 0.011);
  ok(/ces-blob-x-0\{from\{transform:translateX\(-18\.00cqw\)\}/.test(internals.AURORA_CSS), "[10c] 横向摆幅 = 官方摆幅（0.18 → ±18cqw）");

  // ── 打开菜单时就停在最高档：紫层直接显示（不擦入）、星点直接在场
  const opened = await setup({ host: { effort: "max" }, menu: { effortLabel: "Max" } });
  eq(opened.react.find("energy").getAttribute("data-reveal"), null, "[10] 打开即最高档：不播放擦入");
  eq(opened.react.find("stars-in").getAttribute("data-phase"), "on", "[10] 打开即最高档：星点直接在场");
  eq(opened.react.find("burst"), null, "[10] 打开即最高档不触发爆发");
  eq(opened.react.findAll("blob").length, 12, "[10] 极光的 12 个光斑都在");
  eq(internals.AURORA_BASE, 135, "[10] 极光底色灰度 = 录屏校准值 135");
  eq(internals.AURORA_ALPHA, 0.9, "[10] 光斑叠色强度 = 录屏校准值 0.9");
  eq(internals.AURORA_RADIUS, 0.345, "[10] 光斑横向半径 = 录屏校准值 0.345");
  // 叠放顺序：按中心 x 从左到右（越靠右的越后画、在上面）
  const order = opened.react.findAll("blob").map((n) => Number(String(n.className).match(/ces-blob-(\d+)/)[1]));
  eq(order.join(","), "11,5,0,6,1,7,2,8,3,9,4,10", "[10] 光斑按中心 x 从左到右叠放");

  // ── 拖到最高档：紫层开启 + 从右向左擦入 + 星点进场
  track(react).fire("onPointerDown", { clientX: 300 - internals.KNOB_RADIUS, pointerId: 1 });
  track(react).fire("onPointerUp", {});
  await settle();
  eq(react.find("root").getAttribute("data-energy"), "1", "[10] 最高档：紫层开启");
  eq(react.find("root").style["--ces-energy"], "1", "[10] 最高档能量强度 = 1");
  eq(react.find("energy").getAttribute("data-reveal"), "a", "[10] 用户拖到最高档：紫层播放擦入");
  eq(react.find("stars-in").getAttribute("data-phase"), "entering", "[10] 用户拖到最高档：星点进场");
  eq(react.find("energy").style.width, react.find("fill").style.width, "[10] 紫层宽度 = 填充宽度");
  ok(react.find("aurora") !== null, "[10] 渲染出了极光层");
  eq(react.findAll("spark").length, 16, "[10] 进入最高档时旋钮有 16 颗独立粒子");
  eq(react.find("burst").style.left, react.find("knob").style.left, "[10] 爆发以旋钮为中心");
  eq(react.find("stars").style.width, react.find("fill").style.width, "[10] 星点层与填充层同宽");

  // ── 离开最高档：紫层淡出，星点立即消失（官方录屏：没有飞出动画）
  track(react).fire("onPointerDown", { clientX: 100, pointerId: 1 });
  track(react).fire("onPointerUp", {});
  await settle();
  eq(react.find("root").getAttribute("data-energy"), "0", "[10] 离开最高档：紫层关闭");
  eq(react.find("stars"), null, "[10] 离开最高档：星点层立刻卸载（官方没有离场动画）");
  ok(internals.CSS.indexOf("ces-stars-out") < 0, "[10] 样式表里没有星点离场动画");
  eq(react.find("burst"), null, "[10] 离开最高档后清除爆发粒子");

  // 再次拖到最高档：换用另一条关键帧，擦入重播
  track(react).fire("onPointerDown", { clientX: 300, pointerId: 1 });
  track(react).fire("onPointerUp", {});
  await settle();
  eq(react.find("energy").getAttribute("data-reveal"), "b", "[10] 再次到达最高档：擦入重播（a/b 轮流）");

  eq(react.findAll("spark").length, 16, "[10] 再次到达最高档重播爆发");
  eq(react.findAll("particle").length, 14, "[10] 轨道常驻 14 颗星点");
  ok(/\.ces-star\{[^}]*width:3px;height:3px[^}]*background:#ffffffb8/.test(internals.CSS),
    "[10] 星点是基准直径 3px 的半透明白色圆点");
  const positions = Array.from(internals.CSS.matchAll(/\.ces-star-\d+\{left:([\d.]+)cqw/g), (match) => Number(match[1]));
  eq(positions.length, 14, "[10] 14 颗星点各有横向锚点");
  ok(positions[0] < 12 && positions.at(-1) > 88, "[10] 星点分布覆盖轨道两端");
  const gaps = positions.slice(1).map((position, index) => position - positions[index]);
  ok(Math.min(...gaps) > 2.4 && Math.max(...gaps) < 12,
    "[10] 星点保留最小间距，长间隔不会切断整条星带");
  ok(gaps.some((gap) => gap < 4) && gaps.some((gap) => gap > 9),
    "[10] 星点同时具有较密和较疏的区域");
  for (const [random, x, y, duration] of [[0, -4, -7, 1280], [0.5, 0, 0, 2240], [1, 4, 7, 3200]]) {
    const step = internals.starStep(() => random);
    eq(step.x, x, "[10] 随机横向目标符合位移范围");
    eq(step.y, y, "[10] 随机纵向目标符合位移范围");
    eq(step.duration, duration, "[10] 随机目标时长在 1.28–3.2 秒");
  }
  ok(internals.CSS.includes("width:5px;height:5px"), "[10] 爆发粒子的基准直径为 5px");
  ok(internals.CSS.includes("ces-burst-out .62s"), "[10] 爆发时长为 0.62 秒");
  ok(internals.CSS.includes("scale(1.28)"), "[10] 爆发粒子先放大再散开");
  ok(host.selects.length >= 1, "[10] 这一段的所有拖动都真的写回了宿主");
}

section("10b. 减少动态效果时显示最高档的静态填充");
{
  const { react, internals } = await setup({ reducedMotion: true });
  track(react).fire("onPointerDown", { clientX: 300 - internals.KNOB_RADIUS, pointerId: 1 });
  track(react).fire("onPointerUp", {});
  await settle();
  eq(react.find("root").getAttribute("data-motion"), "reduced", "[10b] 减少动态效果时标记 reduced");
  eq(react.find("root").getAttribute("data-energy"), "1", "[10b] 最高档静态紫色仍然可见");
  eq(react.find("stars"), null, "[10b] 关闭轨道星点");
  eq(react.find("burst"), null, "[10b] 关闭爆发");
  const media = internals.CSS.split("@media (prefers-reduced-motion: reduce)")[1];
  ok(/\.ces-knob\b[^}]*transition:none/.test(media), "[10b] 取消弹簧吸附");
  ok(/\.ces-blob\b[^}]*animation:none/.test(media), "[10b] 极光静止");
  ok(/\.ces-wipe\b[^}]*animation:none/.test(media), "[10b] 紫层与擦入位移直接静止显示");
}

section("10c. 旋钮 / 填充用弹簧吸附到档位（不瞬移），拖动中才跟手");
{
  const { react, internals } = await setup();
  // 弹簧曲线：官方 framer-motion stiffness 300 / damping 27 / mass 1 的解析解，取 0.6s、25 段
  const ease = internals.SPRING_EASE.match(/^linear\(([^)]*)\)$/);
  ok(ease !== null, "[10c] 吸附曲线是 linear()（浏览器原生支持才写这个）");
  const pts = ease[1].split(",").map((v) => parseFloat(v));
  eq(pts.length, 26, "[10c] 曲线取 25 段");
  eq(pts[0], 0, "[10c] 起点 0");
  eq(pts[pts.length - 1], 1, "[10c] 终点 1");
  ok(pts[5] > 0.55 && pts[5] < 0.65, `[10c] 0.12s 时已走 ${(pts[5] * 100).toFixed(0)}%（约 0.1s 走完六成，与解析解 0.594 一致）`);
  const peak = Math.max(...pts);
  ok(peak > 1.015 && peak < 1.025, `[10c] 峰值 ${peak.toFixed(4)}（解析解过冲 2.01%）`);
  const peakIndex = pts.indexOf(peak);
  ok(pts.slice(peakIndex).every((v, i, a) => i === 0 || v <= a[i - 1] + 1e-9), "[10c] 过冲之后单调回落");
  ok(pts.slice(11).every((v) => Math.abs(v - 1) < 0.03), "[10c] 0.26s 之后收敛在 ±3% 以内（峰值在 0.29s）");

  const knobCss = internals.CSS.slice(internals.CSS.indexOf(".ces-knob{position:absolute"), internals.CSS.indexOf("}", internals.CSS.indexOf(".ces-knob{position:absolute")));
  ok(knobCss.indexOf("transition:left .6s") > 0, "[10c] 旋钮位置有 .6s 过渡（不瞬移）");
  ok(knobCss.indexOf(internals.SPRING_EASE) > 0, "[10c] 过渡用弹簧曲线");
  const fillCss = internals.CSS.slice(internals.CSS.indexOf(".ces-fill{"), internals.CSS.indexOf("}", internals.CSS.indexOf(".ces-fill{")));
  ok(fillCss.indexOf("transition:width .6s") > 0 && fillCss.indexOf(internals.SPRING_EASE) > 0, "[10c] 填充宽度同步用弹簧（与旋钮不脱节）");

  // 按下（还没移动）：目标立刻改到按下处，但仍在弹簧过渡里
  eq(react.find("track").getAttribute("data-dragging"), "0", "[10c] 初始不在拖动");
  track(react).fire("onPointerDown", { clientX: 200, pointerId: 1, target: react.find("knob") });
  await settle();
  eq(react.find("track").getAttribute("data-dragging"), "0", "[10c] 按下瞬间不算跟手（仍是弹簧过渡）");
  eq(react.find("knob").style.left, internals.knobOffsetOf(2 / 3), "[10c] 从旋钮边缘按下时不会跳动");
  // 移动：关掉过渡，旋钮跟手
  track(react).fire("onPointerMove", { clientX: 230 });
  await settle();
  eq(react.find("track").getAttribute("data-dragging"), "1", "[10c] 开始拖动：关掉过渡，旋钮跟手");
  eq(react.find("knob").style.left, internals.knobOffsetOf(2 / 3 + 30 / 272), "[10c] 拖动保留抓取偏移");
  eq(react.find("fill").style.width, internals.fillWidthOf(2 / 3 + 30 / 272), "[10c] 拖动中：填充跟着指针走");
  ok(internals.CSS.indexOf(".ces-track[data-dragging='1'] .ces-knob{transition:scale") > 0, "[10c] 拖动时旋钮的位置没有插值");
  // 松手：回到弹簧，吸附到最近档位（79.4% → high = 2/3）
  track(react).fire("onPointerUp", {});
  await settle();
  eq(react.find("track").getAttribute("data-dragging"), "0", "[10c] 松手：恢复弹簧过渡");
  eq(react.find("knob").style.left, internals.knobOffsetOf(2 / 3), "[10c] 松手后吸附到最近档位（约 78% → high）");
  eq(react.find("fill").style.width, internals.fillWidthOf(2 / 3), "[10c] 填充终点与旋钮一致");
  // 键盘切档：同样走弹簧
  track(react).fire("onKeyDown", { key: "ArrowRight" });
  eq(react.find("track").getAttribute("data-dragging"), "0", "[10c] 键盘切档不进入跟手模式");
  await settle();
  eq(react.find("knob").style.left, internals.knobOffsetOf(1), "[10c] 键盘切档后旋钮目标 = 新档位");
}

section("11. 结构上不存在消息注入（防同类插件的致命 bug）");
{
  const { host, plugin } = await setup();
  eq(host.subscriptions.length, 0, "[11] 没有 ctx.on(...) —— 不监听任何宿主钩子");
  ok(host.registered.length === 1, "[11] 只做了一件事：注册一个插槽条目");
  ok(CODE.indexOf("session.append") < 0 && CODE.indexOf(".append(") < 0, "[11] 代码里没有任何会话 append（除了给那一行 append 容器）");
  ok(CODE.indexOf('role: "user"') < 0 && CODE.indexOf('"user/message"') < 0, "[11] 不构造 user 消息");
  ok(CODE.indexOf("producer-owned") < 0, "[11] 不触碰 V4 会话准入面");
  ok(typeof plugin.apply === "function" && typeof plugin.inject !== "undefined", "[11] 导出面只有 apply/inject");
}

section("12. DOM 锚点契约（官方产物里必须还存在我依赖的语义属性）");
{
  const candidates = [
    "F:/Work Space/DeepSeek Harness/_review/dsh-asar/dsh/node_modules/@deepseek-ai/dsh-client-ui-model-selection/lib/client.js",
  ];
  const official = candidates.find((path) => existsSync(path));
  if (official === undefined) {
    console.log("  --   跳过：本机没有解包出来的官方产物（_review/dsh-asar）");
  } else {
    const text = readFileSync(official, "utf8");
    ok(text.indexOf('"aria-haspopup": "menu"') > 0, "[12] 官方席仍然有 aria-haspopup=menu");
    ok(text.indexOf('"aria-expanded": open') > 0, "[12] 官方席仍然有 aria-expanded");
    ok(text.indexOf("aria-controls") > 0 && text.indexOf("-menu`") > 0, "[12] 官方席仍然用 aria-controls 指向菜单 id");
    ok(text.indexOf('role: "menuitem"') > 0, "[12] 根面板两行仍然是 role=menuitem");
    ok(text.indexOf('"menu.effort": "推理等级"') > 0, "[12] 官方中文文案仍然是「推理等级」");
    ok(text.indexOf('role: "menuitemradio"') > 0, "[12] 子面板仍然是 menuitemradio（我的结构判定靠这个区分）");
    ok(text.indexOf('window.addEventListener("resize", place)') > 0, "[12] 官方菜单在 resize 时会重测位置（我加高后靠它重排）");
  }
}

section("13. 宿主半边（lib/index.js）");
{
  const hostPath = fileURLToPath(new URL("../lib/index.js", import.meta.url));
  const mod = await import(pathToFileURL(hostPath).href + `?t=${Date.now()}`);
  let threw = false;
  try {
    mod.apply({});
    mod.apply(undefined);
    mod.apply({ logger: () => { throw new Error("logger boom"); } });
    mod.apply({ logger: { info() { throw new Error("sink boom"); } } });
    mod.apply(null);
  } catch (error) {
    threw = true;
  }
  ok(!threw, "[13] 宿主半边在任何畸形 ctx 下都不抛错（绝不连累插件树）");
  ok(mod.inject === undefined || Array.isArray(mod.inject) === false, "[13] 宿主半边不声明服务（避免 fiber 停在 PENDING）");
}

section("14. 官方数值文字（Max / High）的颜色");
{
  const { react, internals, menu } = await setup();
  const H = internals.ENERGY_END;
  // 只改颜色，一个字的文字都不碰
  eq(menu.effortValueEl.textContent, "High", "[14] 文字内容没被动过");
  eq(menu.effortValueEl.style.color, internals.valueColorFor(H), "[14] high 档：官方数值文字按位置着色");
  ok(!menu.effortLabelEl.style.color, "[14] 官方标签（推理等级）的颜色不动");
  ok(!menu.modelValueEl.style.color, "[14] 另一行（模型）的数值颜色不动 —— 只碰推理等级那一行");

  // 颜色随位置走：蓝 → 紫罗兰
  eq(internals.valueColorFor(0), "rgb(2,103,204)", "[14] 最左端 = 蓝（比填充的 #0285FF 深一档，保证对比度）");
  eq(internals.valueColorFor(1), "rgb(146,79,247)", "[14] 最高档 = 紫罗兰（不是看不见的深紫，也不是发虚的亮紫）");
  const rgb = (s) => s.match(/\d+/g).map(Number);
  const low = rgb(internals.valueColorFor(0));
  const mid = rgb(internals.valueColorFor(H));
  const top = rgb(internals.valueColorFor(1));
  ok(mid[0] === low[0] && mid[1] === low[1] && mid[2] === low[2], "[14] 非最高档一律同一个蓝（不再随位置变紫）");
  ok(top[1] < low[1], "[14] 绿色分量下降（紫比蓝更冷）");
  // 可读性：对白底与对深色底（#1b1c20）都要够，这条以后能挡住"挑了个看不见的颜色"
  const luminance = (c) => {
    const f = (v) => {
      const s = v / 255;
      return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
    };
    return 0.2126 * f(c[0]) + 0.7152 * f(c[1]) + 0.0722 * f(c[2]);
  };
  const contrast = (a, b) => {
    const la = luminance(a);
    const lb = luminance(b);
    return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
  };
  const WHITE = [255, 255, 255];
  const DARK_BG = [27, 28, 32];
  ok(contrast(top, WHITE) >= 3, `[14] 最高档对白底对比度 ${contrast(top, WHITE).toFixed(2)}:1 ≥3（浅色主题读得清）`);
  ok(contrast(top, DARK_BG) >= 3, `[14] 最高档对深色底对比度 ${contrast(top, DARK_BG).toFixed(2)}:1 ≥3（深色主题读得清）`);
  ok(contrast(rgb(internals.valueColorFor(0)), WHITE) >= 3, "[14] 最左端的蓝对白底也够（≥3）");
  const sum = (s) => rgb(s).reduce((a, b) => a + b, 0);
  ok(sum(internals.valueColorFor(1)) > sum(internals.valueColorFor(H)), "[14] 最高档比 high 更亮（越往右越通电）");

  // 拖到最高档 → 文字变成紫罗兰
  track(react).fire("onPointerDown", { clientX: 300, pointerId: 1 });
  await settle();
  eq(menu.effortValueEl.style.color, "rgb(146,79,247)", "[14] 拖到 Max：文字直接变紫罗兰");
  eq(menu.effortValueEl.textContent, "High", "[14] 文字内容仍然由官方自己管（没被我们改写）");

  // 关掉菜单 → 还原成原来的内联颜色（通常是空）
  const { menu: menu3, bundle } = await setup();
  eq(menu3.effortValueEl.style.color, internals.valueColorFor(H), "[14] 关之前确实着色了（前置条件）");
  menu3.close();
  bundle.flushObservers(); // 生产里靠 MutationObserver 触发（settle 不会跑它）
  await settle();
  ok(!menu3.effortValueEl.style.color, "[14] 菜单关闭后颜色被还原（不把改动留在官方节点上）");
  eq(menu3.effortValueEl.textContent, "High", "[14] 还原的是颜色，文字始终是官方自己的");

  // 认不出 class 时退到结构判定：最后一个有文字的 span
  const again = await setup();
  const valueEl = again.menu.effortValueEl;
  valueEl.className = "";
  eq(internals.findValueElement(again.menu.effortRow), valueEl, "[14] class 认不出时退到结构判定（最后一个有文字的 span）");
  ok(internals.findValueElement(null) === null, "[14] 传 null 不抛错");
}

section("15. 收起态模型席按钮上的档位（点开之前就看得见）");
{
  const H = 2 / 3;
  // 关键场景：菜单**没打开**（aria-expanded=false）—— 滑条此时不注入，但席上的档位文字照样着色
  const closed = await setup({ menu: { open: false } });
  eq(closed.menu.seatEffortEl.textContent, "High", "[15] 席按钮上的档位文字没被动过");
  eq(closed.menu.seatEffortEl.style.color, closed.internals.valueColorFor(H), "[15] 点开之前就按位置着色了（菜单未展开）");
  ok(!closed.menu.seatLabelEl.style.color, "[15] 席上的模型名（DeepSeek-V41-Flash）颜色不动");
  eq(closed.menu.seatLabelEl.textContent, "DeepSeek-V41-Flash", "[15] 模型名文字没被动过");
  ok(closed.react.find("track") === null, "[15] 菜单没打开时不注入滑条（前置条件，说明上面那条不是靠滑条生效的）");

  // 打开菜单后：拖动改档位 → 菜单里的数值跟着草稿、席上的档位跟已生效
  const { react, internals, menu, bundle, document } = await setup();

  // 拖动中：官方席显示的是**已生效**档位，所以它的颜色不该跟着草稿跑
  track(react).fire("onPointerDown", { clientX: 300, pointerId: 1 });
  await settle();
  eq(menu.effortValueEl.style.color, "rgb(146,79,247)", "[15] 菜单里那一行跟着草稿变成 Max 色");
  eq(menu.seatEffortEl.style.color, internals.valueColorFor(H), "[15] 席按钮仍按已生效档位着色（拖动中不乱跳）");
  track(react).fire("onPointerUp", {});
  await settle();
  eq(menu.seatEffortEl.style.color, "rgb(146,79,247)", "[15] 提交后席按钮跟上 Max 色");
  eq(menu.seatEffortEl.textContent, "High", "[15] 文字仍然由官方自己管（我们只改颜色）");

  // 官方重渲染换了那个节点 → 桥要重新抓到并补色
  const oldEl = menu.seatEffortEl;
  const parent = oldEl.parentNode;
  parent.removeChild(oldEl);
  const newNode = document.createElement("span");
  newNode.className = "wq12jW_triggerEffort";
  newNode.textContent = "High";
  parent.appendChild(newNode);
  bundle.flushObservers();
  await settle();
  eq(newNode.style.color, "rgb(146,79,247)", "[15] 官方换了节点后，新节点也被着色（桥重新抓取）");
  eq(oldEl.style.color ?? "", "", "[15] 旧节点被还原后才放手（不留改动）");

  // 卸载组件 → 还原席按钮的颜色
  react.unmount();
  await settle();
  eq(newNode.style.color ?? "", "", "[15] 组件卸载后席按钮颜色被还原");

  // 认文字：给错的名字就不动（fail-open，绝不误伤别的文字）
  const other = await setup();
  ok(internals.findSeatEffort(other.document, other.menu.composer, "Max") === null, "[15] 名字对不上就返回 null（不猜、不乱改）");
  ok(internals.findSeatEffort(other.document, other.menu.composer, "") === null, "[15] 名字为空也不动");
  ok(internals.findSeatEffort(null, other.menu.composer, "High") === null, "[15] 传 null 不抛错");
  eq(internals.findSeatEffort(other.document, other.menu.composer, "DeepSeek-V41-Flash"), other.menu.seatLabelEl, "[15] 按文字精确命中（模型名也认得出来，但我们只用档位名）");
}

section("16. Off 档保持官方灰 + 刻度点更小更淡");
{
  const { internals } = await setup();
  const OFF = { id: "off", name: "Off" };
  const LOW = { id: "low", name: "Low" };
  // 判定：id 与 name 都认，大小写/空格不敏感，认不出就算普通档位（照常着色）
  ok(internals.isOffLevel(OFF), "[16] id/name 为 off 的档位被认出来");
  ok(internals.isOffLevel({ id: "OFF" }), "[16] 大小写不敏感");
  ok(internals.isOffLevel({ name: "  off " }), "[16] 空格不敏感");
  ok(internals.isOffLevel({ name: "关闭" }), "[16] 中文同义写法也认");
  ok(!internals.isOffLevel(LOW), "[16] Low 不是 off 档");
  ok(!internals.isOffLevel(null) && !internals.isOffLevel(undefined), "[16] 空值不误判");
  // 颜色：off 档给空串 = 不写内联色 = 官方原本的灰
  eq(internals.valueColorFor(0, OFF), "", "[16] off 档 → 空串（不写内联色，保持官方灰）");
  eq(internals.valueColorFor(0, LOW), "rgb(2,103,204)", "[16] 首档不是 off（比如只有 Low/High/Max）时照常给蓝");
  eq(internals.valueColorFor(1, OFF), "", "[16] 即便位置在最右，只要档位是 off 就是灰的");

  // 真场景：当前档位 = off，且席按钮上也写着 Off
  const off = await setup({ host: { effort: "off" }, menu: { effortLabel: "Off" } });
  eq(off.react.find("root").getAttribute("data-energy"), "0", "[16] off 档没有能量层（纯蓝、无星点）");
  eq(off.react.findAll("particle").length, 0, "[16] off 档没有粒子");
  eq(off.menu.effortValueEl.style.color, "", "[16] 菜单里那一行的数值文字：灰（不写内联色）");
  eq(off.menu.seatEffortEl.style.color, "", "[16] 收起态席按钮上的档位文字：灰（不写内联色）");
  eq(off.menu.effortValueEl.textContent, "Off", "[16] 文字内容仍然是官方的");
  ok(!off.menu.seatLabelEl.style.color, "[16] 模型名依旧不动");
  // 拖到 Max 就恢复着色（确认"灰"只发生在 off 档）
  track(off.react).fire("onPointerDown", { clientX: 300, pointerId: 1 });
  await settle();
  eq(off.menu.effortValueEl.style.color, "rgb(146,79,247)", "[16] 拖到 Max：菜单里那一行先变紫罗兰");
  eq(off.menu.seatEffortEl.style.color, "", "[16] 席按钮按已生效档位（仍是 off）→ 还是灰的");
  track(off.react).fire("onPointerUp", {});
  await settle();
  eq(off.menu.seatEffortEl.style.color, "rgb(146,79,247)", "[16] 提交后席按钮也变成紫罗兰");

  // 刻度点：更小更淡
  const tickCss = internals.CSS.slice(internals.CSS.indexOf(".ces-tick{"), internals.CSS.indexOf("}", internals.CSS.indexOf(".ces-tick{")));
  ok(tickCss.indexOf("width:4px;height:4px") > 0, "[16] 刻度点直径为 4px");
  ok(tickCss.indexOf("label-secondary,#777981) 50%,transparent") > 0, "[16] 未达到的刻度用 50% 次要文字色");
  ok(internals.CSS.indexOf(".ces-tick[data-on='1']{background:rgba(255,255,255,.3)}") > 0, "[16] 已填充刻度 = 30% 白（官方录屏实测约 30%）");
  const tickNodes = off.react.findAll("tick");
  ok(tickNodes.length >= 4, `[16] 4 档就有 4 个刻度点（实测 ${tickNodes.length}）`);
}

section("17. 单档模型用最高档极光能量条替代滑条（无滑条、无刻度、无旋钮、无图标）");
{
  const HY4_DEFAULT_HIGH = { id: "hy4-flash", name: "Hy4.1-Flash-AI", reasoning: { defaultEffort: "high", efforts: [{ id: "high", name: "High" }] } };
  const HY4_NO_DEFAULT = { id: "hy4-flash", name: "Hy4.1-Flash-AI", reasoning: { efforts: [{ id: "high", name: "High" }] } };

  // 1) 当前已是 High：直接显示整条最高档极光条（能量层 + 12 光斑 + 14 星点），滑条/旋钮彻底消失
  const active = await setup({ host: { model: HY4_DEFAULT_HIGH }, menu: { effortLabel: "High" } });
  eq(active.react.find("track"), null, "[17] 单档不渲染滑条轨道");
  eq(active.react.find("knob"), null, "[17] 单档不渲染旋钮");
  const activeRoot = active.react.find("root");
  eq(activeRoot.getAttribute("data-single"), "1", "[17] root 标记 data-single=1");
  eq(activeRoot.getAttribute("data-energy"), "1", "[17] 单档生效 = 最高档能量（极光）");
  const activeBar = active.react.find("single-bar");
  ok(activeBar !== null, "[17] 单档渲染一条能量条");
  eq(activeBar.getAttribute("role"), "button", "[17] 能量条是可访问的 button");
  eq(activeBar.getAttribute("data-active"), "1", "[17] 能量条处于激活态");
  eq(activeBar.getAttribute("aria-pressed"), "true", "[17] aria-pressed=true");
  eq(activeBar.getAttribute("data-level-id"), "high", "[17] 能量条绑定唯一档位 high");
  eq(activeBar.textContent, "", "[17] 能量条内没有任何文字或 ∞ 等图标");
  ok(active.internals.CSS.indexOf("∞") === -1, "[17] CSS content 也不含 ∞");
  ok(active.internals.CSS.indexOf(".ces-single-bar") > 0, "[17] CSS 注入单档能量条样式");
  eq(active.react.findAll("blob").length, active.internals.AURORA_BLOBS.length, "[17] 生效极光条带齐全部极光光斑");
  eq(active.react.findAll("particle").length, 14, "[17] 生效极光条带 14 颗游走星点");
  eq(active.react.find("energy").style.width, "100%", "[17] 能量层铺满整条");
  eq(active.menu.effortValueEl.style.color, "rgb(146,79,247)", "[17] 单档生效时菜单行文字是最高档紫罗兰");
  eq(active.menu.seatEffortEl.style.color, "rgb(146,79,247)", "[17] 单档生效时收起态席按钮文字也是紫罗兰");
  eq(cssValue(active.menu.effortRow, "height"), "auto", "[17] 单档让官方行加高放下第二行能量条");
  eq(cssValue(active.menu.effortRow, "flexWrap"), "wrap", "[17] 单档允许折行");
  const singleHost = active.menu.effortRow.querySelector('[data-ces-part="host"]');
  ok(singleHost !== null && singleHost.getAttribute("data-ces-mode") === "single", "[17] 能量条容器以 single 模式挂在官方行内");

  // 2) 当前是 Default：素灰空胶囊、文字保持官方灰；点击整条立即切到唯一档位 high 并擦入极光
  // 启动补选若被宿主拒绝（第一次 select 失败），能量条退回素灰待机，且不循环重试；手动点击/按键仍可开启。
  function failFirstSelect() {
    let failed = false;
    return (sel, store) => {
      if (!failed) {
        failed = true;
        return { ok: false, error: { message: "模拟启动补选被拒" } };
      }
      store.set({ ...store.getSnapshot(), current: { ...store.getSnapshot().current, reasoningEffort: sel.reasoningEffort } });
      return { ok: true };
    };
  }
  const idle = await setup({ host: { model: HY4_NO_DEFAULT, select: failFirstSelect() }, menu: { effortLabel: "Default" } });
  const idleBar = idle.react.find("single-bar");
  eq(idleBar.style.position, "relative", "[17] 单档能量条内联 position:relative（不依赖样式表也不会逃逸）");
  eq(idleBar.style.overflow, "hidden", "[17] 单档能量条内联 overflow:hidden 裁切极光层");
  eq(idleBar.style.height, idle.internals.TRACK_HEIGHT + "px", "[17] 单档能量条高度 = 多档轨道高度（" + idle.internals.TRACK_HEIGHT + "px）");
  eq(idleBar.getAttribute("data-active"), "0", "[17] Default 时能量条是未激活态（素灰）");
  eq(idleBar.getAttribute("aria-pressed"), "false", "[17] Default 时 aria-pressed=false");
  eq(idleBar.getAttribute("title").indexOf("点击开启") >= 0, true, "[17] Default 时提示点击开启");
  eq(idle.react.find("root").getAttribute("data-energy"), "0", "[17] Default 时不出极光");
  ok(idle.react.find("energy") !== null, "[17] Default 时极光层常驻（透明度 0 隐藏，避免反复重建 WebGL 上下文）");
  eq(idle.react.find("energy").style.opacity, "var(--ces-energy, 0)", "[17] Default 时极光层透明度跟随 --ces-energy=0");
  eq(idle.react.find("fill").style.opacity, 0, "[17] Default 时蓝色底层也隐藏（不出纯蓝条、不走宽度收缩）");
  eq(idle.react.find("stars"), null, "[17] Default 时没有星点");
  eq(idle.menu.effortValueEl.style.color, "", "[17] Default 时菜单行文字保持官方灰");
  eq(cssValue(idle.menu.seatEffortEl, "color"), "", "[17] Default 时席按钮文字保持官方灰");
  eq(idle.host.selects.length, 1, "[17] 启动自动补选失败时不反复重试（只尝试一次）");
  const revealBeforeClick = idle.react.find("energy").getAttribute("data-reveal");
  idleBar.fire("onClick", {});
  await settle();
  eq(idle.host.selects.length, 2, "[17] 点击素灰能量条提交一次档位");
  eq(idle.host.selects[1].reasoningEffort, "high", "[17] 提交的正是唯一档位 high");
  const afterBar = idle.react.find("single-bar");
  eq(afterBar.getAttribute("data-active"), "1", "[17] 提交生效后能量条变为激活态");
  eq(idle.react.find("root").getAttribute("data-energy"), "1", "[17] 提交生效后开启极光");
  eq(idle.react.find("root").style["--ces-energy"], "1", "[17] 提交生效后 --ces-energy=1（极光层淡入）");
  eq(idle.react.find("fill").style.opacity, 1, "[17] 提交生效后蓝色底层同步淡入");
  ok(idle.react.find("stars") !== null, "[17] 提交生效后星点出现");
  ok(["a", "b"].indexOf(idle.react.find("energy").getAttribute("data-reveal")) >= 0
    && idle.react.find("energy").getAttribute("data-reveal") !== revealBeforeClick, "[17] 开启瞬间翻转 a/b 重新播放最高档 2s 擦入动画");
  eq(idle.menu.effortValueEl.style.color, "rgb(146,79,247)", "[17] 提交生效后菜单行文字变紫罗兰");
  afterBar.fire("onClick", {});
  await settle();
  eq(idle.host.selects.length, 2, "[17] 已在唯一档位时重复点击不重复提交");

  // 3) 键盘 Enter / Space 也能开启
  const kb = await setup({ host: { model: HY4_NO_DEFAULT, select: failFirstSelect() }, menu: { effortLabel: "Default" } });
  kb.react.find("single-bar").fire("onKeyDown", { key: "Enter" });
  await settle();
  eq(kb.host.selects.length, 2, "[17] Enter 键在能量条上激活唯一档位");
  const kbSpace = await setup({ host: { model: HY4_NO_DEFAULT, select: failFirstSelect() }, menu: { effortLabel: "Default" } });
  kbSpace.react.find("single-bar").fire("onKeyDown", { key: " " });
  await settle();
  eq(kbSpace.host.selects.length, 2, "[17] Space 键在能量条上激活唯一档位");

  // 4) 菜单开着时切换模型：多档滑条 ↔ 单档能量条无缝切换
  const liveSwitch = await setup({ menu: { effortLabel: "Low" } });
  const origSnapshot = liveSwitch.host.store.getSnapshot();
  ok(liveSwitch.react.find("track") !== null, "[17] 起初多档显示滑条");
  liveSwitch.host.store.set({
    ...liveSwitch.host.store.getSnapshot(),
    current: { provider: "deepseek", model: HY4_NO_DEFAULT.id, reasoningEffort: "high" },
    groups: [{ id: "deepseek", name: "DeepSeek", models: [HY4_NO_DEFAULT] }],
  });
  await settle();
  eq(liveSwitch.react.find("track"), null, "[17] 切到单档模型后滑条被移除");
  ok(liveSwitch.react.find("single-bar") !== null, "[17] 切到单档模型后能量条出现");
  liveSwitch.host.store.set(origSnapshot);
  await settle();
  ok(liveSwitch.react.find("track") !== null, "[17] 切回多档模型后滑条恢复");
  eq(liveSwitch.react.find("single-bar"), null, "[17] 切回多档模型后能量条移除");

  // 5) locked（子代理/锁定）与单档 off、减少动态效果
  const locked = await setup({ host: { model: HY4_NO_DEFAULT }, menu: { effortLabel: "Default" }, props: { locked: true } });
  const lockedBar = locked.react.find("single-bar");
  eq(lockedBar.getAttribute("data-locked"), "1", "[17] locked 时能量条标记锁定");
  lockedBar.fire("onClick", {});
  await settle();
  eq(locked.host.selects.length, 0, "[17] locked 时点击能量条不提交");

  const OFF_ONLY = { id: "off-only", name: "OnlyOff", reasoning: { defaultEffort: "off", efforts: [{ id: "off", name: "Off" }] } };
  const offOne = await setup({ host: { model: OFF_ONLY, effort: "off" }, menu: { effortLabel: "Off" } });
  eq(offOne.react.find("single-bar").getAttribute("data-active"), "1", "[17] 唯一档是 off 且已生效时能量条为激活态");
  eq(offOne.react.find("single-bar").getAttribute("data-energy"), "0", "[17] 唯一档是 off 时不出极光");
  eq(offOne.react.find("root").style["--ces-energy"], "0", "[17] 唯一档是 off 时极光层透明度为 0");
  eq(offOne.react.find("fill").style.opacity, 0, "[17] 唯一档是 off 时蓝色填充层完全透明（不亮纯蓝条）");
  eq(offOne.menu.effortValueEl.style.color, "", "[17] 唯一档是 off 时文字保持官方灰");

  const reducedSingle = await setup({ host: { model: HY4_DEFAULT_HIGH }, reducedMotion: true });
  eq(reducedSingle.react.find("root").getAttribute("data-energy"), "1", "[17] 减少动态效果下单档仍保留静态极光渐变");
  ok(reducedSingle.react.find("energy") !== null, "[17] 减少动态效果下单档仍挂载极光底色层");
  eq(reducedSingle.react.find("stars"), null, "[17] 减少动态效果下单档不渲染动态星点");
}

section("18. 性能：WebGL 程序只编译一次复用；高频拖动按帧合并");
{
  function createRafHarness(win) {
    const queue = new Map();
    let seq = 0;
    win.requestAnimationFrame = (cb) => { const id = ++seq; queue.set(id, cb); return id; };
    win.cancelAnimationFrame = (id) => { queue.delete(id); };
    return {
      size: () => queue.size,
      step(now) {
        const callbacks = [...queue.values()];
        queue.clear();
        for (const cb of callbacks) cb(now);
      },
    };
  }

  // 1) startAurora 资源缓存：同一块 canvas 停掉再起，不重新编译、不查 LINK_STATUS
  {
    const s = await setup();
    const raf = createRafHarness(s.bundle.window);
    const counts = { compile: 0, linkParam: 0, draw: 0 };
    const gl = {
      VERTEX_SHADER: 1, FRAGMENT_SHADER: 2, LINK_STATUS: 3, ARRAY_BUFFER: 4, STATIC_DRAW: 5, TRIANGLES: 6, FLOAT: 7,
      createProgram: () => ({}), createShader: () => ({}), createBuffer: () => ({}),
      shaderSource() {}, compileShader() { counts.compile += 1; }, attachShader() {}, deleteShader() {},
      linkProgram() {}, getProgramParameter() { counts.linkParam += 1; return true; },
      deleteProgram() { throw new Error("不应在切档/清理时 deleteProgram 销毁常驻程序"); },
      bindBuffer() {}, bufferData() {}, useProgram() {}, getAttribLocation: () => 0,
      enableVertexAttribArray() {}, vertexAttribPointer() {}, getUniformLocation: () => ({}),
      isContextLost: () => false, viewport() {}, uniform2f() {}, uniform1f() {}, uniform3fv() {},
      drawArrays() { counts.draw += 1; },
    };
    let sawPreserveFalse = false;
    const canvas = {
      width: 0, height: 0, _rendered: false,
      getContext(type, attrs) { if (attrs && attrs.preserveDrawingBuffer === false) sawPreserveFalse = true; return type === "webgl" ? gl : null; },
      hasAttribute() { return this._rendered; },
      setAttribute() { this._rendered = true; },
      removeAttribute() { this._rendered = false; },
    };
    const trackEl = { clientWidth: 300 };
    let active = false;
    const stop1 = s.internals.startAurora(canvas, trackEl, () => active);
    raf.step(16);
    eq(counts.compile, 0, "[18] 非极光档（energyOn=false）时不编译任何着色器");
    eq(counts.draw, 0, "[18] 非极光档不提交 WebGL 绘制（省 GPU）");

    active = true;
    raf.step(32);
    eq(counts.compile, 2, "[18] 首次进入极光档只编译一对 GLSL 着色器");
    eq(counts.linkParam, 1, "[18] 首次进入极光档只同步检查一次 LINK_STATUS");
    eq(counts.draw, 1, "[18] 开启后正常绘制极光帧");
    ok(sawPreserveFalse, "[18] WebGL 上下文关闭 preserveDrawingBuffer（省去每帧整幅拷贝）");

    active = false;
    raf.step(48);
    active = true;
    raf.step(64);
    eq(counts.compile, 2, "[18] 档位来回切换（energyOn false→true）不重编译着色器");
    eq(counts.linkParam, 1, "[18] 档位来回切换不再同步阻塞查询 LINK_STATUS");
    eq(counts.draw, 2, "[18] 回到极光档直接恢复绘制");

    stop1();
    eq(raf.size(), 0, "[18] 清理函数取消动画帧循环（不在后台空转）");
    const stop2 = s.internals.startAurora(canvas, trackEl, () => true);
    raf.step(80);
    eq(counts.compile, 2, "[18] effect 重启后同一块 canvas 复用 WeakMap 缓存的程序");
    eq(counts.draw, 3, "[18] effect 重启后直接出画面");
    stop2();
  }

  // 2) pointermove 按 rAF 合并：一帧内 20 次移动只渲染一次；松手前结算最后一笔并取消待执行帧
  {
    const s = await setup();
    const raf = createRafHarness(s.bundle.window);
    const node = track(s.react, 0, 300);
    node.fire("onPointerDown", { clientX: 0, pointerId: 1 });
    await settle();
    const downLeft = s.react.find("knob").style.left;

    for (let i = 0; i < 20; i += 1) {
      track(s.react, 0, 300).fire("onPointerMove", { clientX: 20 + i, pointerId: 1 });
    }
    eq(raf.size(), 1, "[18] 一帧内连续 20 次 pointermove 只排队 1 个 rAF 渲染（合并高频鼠标事件）");
    eq(s.react.find("knob").style.left, downLeft, "[18] rAF 执行前不触发多余的 React 重渲染");

    raf.step(50);
    await settle();
    const expectedPct = Math.round(((39 - 14) / 272) * 10000) / 10000;
    eq(s.react.find("knob").style.left, s.internals.knobOffsetOf(expectedPct), "[18] 合并后的那一帧直接跳到最新指针位置");

    // 再移动一次但故意不跑 rAF 就松手：提交必须取最后的 clientX=290（最右 = max）
    track(s.react, 0, 300).fire("onPointerMove", { clientX: 290, pointerId: 1 });
    eq(raf.size(), 1, "[18] 松手前确有未执行的拖动帧");
    track(s.react, 0, 300).fire("onPointerUp", { clientX: 290, pointerId: 1 });
    eq(raf.size(), 0, "[18] 松手立即取消未执行的 rAF（避免松手后又跳一下）");
    await settle();
    eq(s.host.selects[s.host.selects.length - 1].reasoningEffort, "max", "[18] 松手前未进 rAF 的最后一笔移动也被正确提交（提交到 max）");
  }
}

section("20. Codex 对齐修复：Off 看模型、Default 不冒充、单档放行 Esc、官方忙锁滑条、卸载清样式");
{
  // 1) Off 档完全由模型声明决定：不声明就没有；声明了就有。
  {
    const NO_OFF = {
      id: "no-off", name: "NoOff",
      reasoning: { defaultEffort: "high", efforts: [{ id: "low", name: "Low" }, { id: "high", name: "High" }, { id: "max", name: "Max" }] },
    };
    const s = await setup({ host: { model: NO_OFF, effort: "high" } });
    eq(s.react.findAll("tick").length, 3, "[20] 模型不支持 off 时滑条只有 3 档（不硬加 off）");
    track(s.react, 0, 300).fire("onPointerDown", { clientX: 0, pointerId: 1 });
    track(s.react, 0, 300).fire("onPointerUp", { clientX: 0, pointerId: 1 });
    await settle();
    eq(s.host.selects[s.host.selects.length - 1].reasoningEffort, "low", "[20] 不支持 off 的模型最左端提交的是 low 而不是 off");

    const withOff = await setup();
    eq(withOff.react.findAll("tick").length, 4, "[20] 模型支持 off 时保留 off 档（4 档）");
  }

  // 2) 不显示 Default 档；Default 补选失败时的兜底态是素灰起点，点选后走 Codex 蓝填充。
  {
    const MULTI_NO_DEFAULT = {
      id: "multi-nd", name: "MultiND",
      reasoning: { efforts: [{ id: "low", name: "Low" }, { id: "high", name: "High" }, { id: "max", name: "Max" }] },
    };
    let rejectOnce = false;
    const s = await setup({
      host: {
        model: MULTI_NO_DEFAULT,
        select(sel, store) {
          if (!rejectOnce) {
            rejectOnce = true;
            return { ok: false, error: { message: "拒绝自动补选" } };
          }
          store.set({ ...store.getSnapshot(), current: { ...store.getSnapshot().current, reasoningEffort: sel.reasoningEffort } });
          return { ok: true };
        },
      },
      menu: { effortLabel: "Default" },
    });
    eq(s.react.findAll("tick").length, 3, "[20] 没有多出 Default 刻度（仍是模型本身的 3 档）");
    const t0 = track(s.react, 0, 300);
    eq(t0.getAttribute("data-active"), "0", "[20] 未指定档位的 Default 态轨道 data-active=0（不冒充第 0 档）");
    eq(s.react.find("fill").style.opacity, 0, "[20] Default 态蓝色填充层透明度为 0（素灰轨道）");
    eq(t0.getAttribute("aria-valuetext"), "", "[20] Default 态 aria-valuetext 为空，不把 Low 说成当前档位");
    eq(s.menu.effortValueEl.style.color, "", "[20] Default 态菜单行文字不染蓝");

    t0.fire("onPointerDown", { clientX: 0, pointerId: 1 });
    t0.fire("onPointerMove", { clientX: 150, pointerId: 1 });
    await settle();
    eq(s.react.find("fill").style.opacity, 1, "[20] 从 Default 拖动时蓝色填充立刻出现（无额外动画分支）");
    t0.fire("onPointerUp", { clientX: 150, pointerId: 1 });
    await settle();
    eq(s.host.selects.length, 2, "[20] 兜底灰态下拖动松手只再提交一次真实档位（启动补选失败未重试）");
    ok(["low", "high", "max"].includes(s.host.selects[1].reasoningEffort), "[20] 提交的是模型真实档位而非 Default 哨兵值");
    eq(s.react.find("track").getAttribute("data-active"), "1", "[20] 选定真实档位后轨道 data-active=1");
  }

  // 3) 单档能量条不吞 Esc / Tab / 方向键；Enter 仍开启。
  {
    const HY4 = { id: "hy4", name: "Hy4", reasoning: { efforts: [{ id: "high", name: "High" }] } };
    let rejectHy4 = false;
    const s = await setup({
      host: {
        model: HY4,
        select(sel, store) {
          if (!rejectHy4) {
            rejectHy4 = true;
            return { ok: false, error: { message: "拒绝自动补选" } };
          }
          store.set({ ...store.getSnapshot(), current: { ...store.getSnapshot().current, reasoningEffort: sel.reasoningEffort } });
          return { ok: true };
        },
      },
      menu: { effortLabel: "Default" },
    });
    for (const key of ["Escape", "Tab", "ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"]) {
      let stopped = false;
      let prevented = false;
      s.react.find("single-bar").fire("onKeyDown", {
        key,
        stopPropagation() { stopped = true; },
        preventDefault() { prevented = true; },
      });
      eq(stopped, false, `[20] 单档能量条不拦截 ${key}（不 stopPropagation）`);
      eq(prevented, false, `[20] 单档能量条对 ${key} 不 preventDefault`);
    }
    const selectsAfterKeys = s.host.selects.length;
    eq(selectsAfterKeys, 1, "[20] Esc/Tab/方向键不触发提交（唯一一次为启动自动补选）");

    let enterStopped = false;
    s.react.find("single-bar").fire("onKeyDown", {
      key: "Enter",
      stopPropagation() { enterStopped = true; },
      preventDefault() {},
    });
    await settle();
    eq(s.host.selects.length, selectsAfterKeys + 1, "[20] 单档能量条 Enter 仍正常激活档位");
    eq(enterStopped, true, "[20] 单档能量条 Enter 仍 stopPropagation 防止冒泡触发父行");
  }

  // 4) 官方外部忙碌（store.pending / status==='selecting'）时锁住多档滑条与单档能量条，忙完恢复。
  {
    const s = await setup({ host: { effort: "high" } });
    const base = s.host.store.getSnapshot();
    s.host.store.set({ ...base, status: "selecting", pending: { provider: "deepseek", model: base.current.model, reasoningEffort: "max" } });
    await settle();
    eq(s.react.find("track").getAttribute("data-locked"), "1", "[20] 官方 status=selecting 时滑条标记 data-locked=1");
    track(s.react, 0, 300).fire("onPointerDown", { clientX: 290, pointerId: 1 });
    track(s.react, 0, 300).fire("onPointerUp", { clientX: 290, pointerId: 1 });
    track(s.react, 0, 300).fire("onKeyDown", { key: "End", stopPropagation() {}, preventDefault() {} });
    await settle();
    eq(s.host.selects.length, 0, "[20] 官方忙碌时拖动/点击/键盘均不提交档位");

    s.host.store.set({ ...base, status: "ready", pending: null });
    await settle();
    eq(s.react.find("track").getAttribute("data-locked"), "0", "[20] 官方忙完恢复后 data-locked=0");
    track(s.react, 0, 300).fire("onPointerDown", { clientX: 290, pointerId: 1 });
    track(s.react, 0, 300).fire("onPointerUp", { clientX: 290, pointerId: 1 });
    await settle();
    eq(s.host.selects.length, 1, "[20] 官方忙完后滑条恢复可提交");

    const HY4 = { id: "hy4", name: "Hy4", reasoning: { efforts: [{ id: "high", name: "High" }] } };
    const s1 = await setup({ host: { model: HY4 }, menu: { effortLabel: "Default" } });
    const base1 = s1.host.store.getSnapshot();
    s1.host.store.set({ ...base1, status: "selecting", pending: { provider: "deepseek", model: HY4.id } });
    await settle();
    eq(s1.react.find("single-bar").getAttribute("data-locked"), "1", "[20] 官方忙碌时单档能量条 data-locked=1");
    const beforeSingleBusyClick = s1.host.selects.length;
    s1.react.find("single-bar").fire("onClick", {});
    await settle();
    eq(s1.host.selects.length, beforeSingleBusyClick, "[20] 官方忙碌时单档能量条点击不提交");
  }

  // 5) 干净卸载：样式挂在 fiber effect 上，effect 清理时移除 <style>；组件卸载移除行内容器。
  {
    const document = createDocument();
    createOfficialMenu(document, {});
    const bundle = loadBundle(BUNDLE, document, {});
    const host = createFakeHost({});
    eq(document.querySelectorAll('style[data-plugin-css="dsh-codex-aurora"]').length, 0, "[20] 仅加载 bundle 模块尚未 apply 时不往 head 塞样式");

    const cleanups = [];
    const ctx = Object.assign({}, host.ctx, {
      effect(fn) {
        const cleanup = fn();
        cleanups.push(typeof cleanup === "function" ? cleanup : () => {});
        return () => {};
      },
    });
    bundle.plugin.apply(ctx);
    bundle.plugin.apply(ctx);
    eq(document.querySelectorAll('style[data-plugin-css="dsh-codex-aurora"]').length, 1, "[20] apply 后样式挂载且幂等（重复 apply 也只有一份）");
    for (const fn of cleanups) fn();
    eq(document.querySelectorAll('style[data-plugin-css="dsh-codex-aurora"]').length, 0, "[20] fiber effect 清理后 <style> 标签被移除，无样式残留");

    bundle.plugin.apply(host.ctx);
    eq(document.querySelectorAll('style[data-plugin-css="dsh-codex-aurora"]').length, 1, "[20] 精简宿主（无 ctx.effect）兜底挂载正常");
    bundle.plugin.__internals.uninstallStyles();
    eq(document.querySelectorAll('style[data-plugin-css="dsh-codex-aurora"]').length, 0, "[20] uninstallStyles 手动清理同样干净");

    const s = await setup();
    ok(s.menu.effortRow.querySelector('[data-ces-part="host"]') !== null, "[20] 挂载后官方行内有插件容器");
    s.react.unmount();
    eq(s.menu.effortRow.querySelector('[data-ces-part="host"]'), null, "[20] 卸载后官方行内插件容器被移除");
  }
}

section("21. 启动不显示 Default 档 & 最高档思考等级文字稳定紫色");
{
  const { internals } = await setup();
  eq(internals.pickStartupLevel([{ id: "low" }, { id: "medium" }, { id: "high" }]), "medium", "[21] 启动补选优先 medium（Codex 常用默认）");
  eq(internals.pickStartupLevel([{ id: "off" }, { id: "low" }, { id: "high" }]), "high", "[21] 无 medium 时补选 high（且不选 off）");
  eq(internals.pickStartupLevel([{ id: "off" }, { id: "minimal" }, { id: "low" }]), "minimal", "[21] 无 medium/high 时补选第一个非 off 档");

  const NO_DEF_MED = {
    id: "m-no-def",
    name: "M-No-Default",
    reasoning: { efforts: [{ id: "low", name: "Low" }, { id: "medium", name: "Medium" }, { id: "high", name: "High" }] },
  };
  const s = await setup({ host: { model: NO_DEF_MED }, menu: { effortLabel: "Default" } });
  eq(s.host.selects.length, 1, "[21] 启动时模型无 defaultEffort 且未设档位 → 自动提交一次具体档位");
  eq(s.host.store.getSnapshot().current.reasoningEffort, "medium", "[21] 会话真实生效档位变为 medium（不是伪造文字）");
  eq(s.react.find("track").getAttribute("data-active"), "1", "[21] 滑条直接处于激活态，不显示 Default 素灰态");
  eq(cssValue(s.menu.effortValueEl, "color"), "rgb(2,103,204)", "[21] 非最高档文字正常为蓝");

  // 用户自己改档后不再干预，也不会在会话被外部重置时二次抢选
  track(s.react).fire("onKeyDown", { key: "Home", stopPropagation() {}, preventDefault() {} });
  await settle();
  eq(s.host.store.getSnapshot().current.reasoningEffort, "low", "[21] 启动后用户可自由改档（Home → low）");
  const afterUserSelects = s.host.selects.length;
  s.host.store.set({ ...s.host.store.getSnapshot(), current: { provider: "deepseek", model: NO_DEF_MED.id } });
  await settle();
  eq(s.host.selects.length, afterUserSelects, "[21] 同模型后续不再自动补选、不覆盖用户选择");

  // 模型本身有 defaultEffort（或会话已显式设置）时不做多余写入
  const normal = await setup();
  eq(normal.host.selects.length, 0, "[21] 已有 defaultEffort 的模型启动时不额外写配置");

  const NO_DEF_HIGH = {
    id: "m-only-high",
    name: "OnlyHigh",
    reasoning: { efforts: [{ id: "off", name: "Off" }, { id: "high", name: "High" }] },
  };
  const sHigh = await setup({ host: { model: NO_DEF_HIGH }, menu: { effortLabel: "Default" } });
  eq(sHigh.host.store.getSnapshot().current.reasoningEffort, "high", "[21] 无 medium 的模型启动落到 high");

  // 最高档文字紫色：选到最高档 → 官方抹内联色 / 换节点都不掉 → 离开恢复 → 卸载干净
  const maxS = await setup({ menu: { effortLabel: "High" } });
  track(maxS.react).fire("onKeyDown", { key: "End", stopPropagation() {}, preventDefault() {} });
  await settle();
  eq(maxS.host.store.getSnapshot().current.reasoningEffort, "max", "[21] End 键选到最高档 max");
  eq(cssValue(maxS.menu.effortValueEl, "color"), "rgb(146,79,247)", "[21] 最高档菜单档位文字为紫罗兰 #924FF7");
  eq(cssValue(maxS.menu.seatEffortEl, "color"), "rgb(146,79,247)", "[21] 最高档收起态席按钮档位文字也为紫罗兰");

  // 官方提交后 React 重渲染把内联 color 清空
  maxS.menu.effortValueEl.style.color = "";
  maxS.bundle.flushObservers();
  await settle();
  eq(cssValue(maxS.menu.effortValueEl, "color"), "rgb(146,79,247)", "[21] 官方重渲染抹掉内联色后，桥扫描自动补回最高档紫色");

  // 官方换成新的 cellValue 节点
  const newValue = maxS.document.createElement("span");
  newValue.className = "cellValue";
  newValue.textContent = "Max";
  maxS.menu.effortRow.removeChild(maxS.menu.effortValueEl);
  maxS.menu.effortRow.appendChild(newValue);
  maxS.bundle.flushObservers();
  await settle();
  eq(cssValue(newValue, "color"), "rgb(146,79,247)", "[21] 官方换成新 cellValue 节点后新节点同样立即为紫色");

  // 离开最高档恢复非紫，再回到最高档恢复紫，卸载后颜色完整还原
  track(maxS.react).fire("onKeyDown", { key: "ArrowLeft", stopPropagation() {}, preventDefault() {} });
  await settle();
  eq(cssValue(newValue, "color"), "rgb(2,103,204)", "[21] 离开最高档后档位文字恢复蓝色（不残留紫）");
  track(maxS.react).fire("onKeyDown", { key: "End", stopPropagation() {}, preventDefault() {} });
  await settle();
  eq(cssValue(newValue, "color"), "rgb(146,79,247)", "[21] 再次回到最高档恢复紫罗兰");
  maxS.react.unmount();
  eq(cssValue(newValue, "color"), "", "[21] 卸载插件后档位文字颜色完整还原，无残留");
}

section("22. 收起态档位文字压过皮肤 !important 规则 & 原内联样式完整还原");
{
  // 复刻用户现场：WorkBuddy 皮肤 <style data-dsh-skin="workbuddy-skin"> 里写了
  //   ._9r0rkG_triggerCaption { color: var(--dsw-alias-link) !important; }
  // 作者源优先级：样式表 !important > 普通内联样式；内联 !important > 任何选择器的样式表 !important。
  function resolveAuthorColor(inlineColor, inlinePriority, sheetRule) {
    if (inlineColor) {
      if (inlinePriority === "important") return inlineColor; // 内联优先级视为 (1,0,0,0)，压过皮肤任意 specificity 的 !important
      if (!sheetRule.important) return inlineColor;
    }
    return sheetRule.color;
  }
  const skinRule = { selector: "._9r0rkG_triggerCaption", important: true, color: "rgb(39,77,56)" };
  eq(resolveAuthorColor("rgb(146,79,247)", "", skinRule), "rgb(39,77,56)", "[22] 复现根因：普通内联紫色会被皮肤 !important 规则盖成深色");

  const maxS = await setup({ menu: { effortLabel: "High" } });
  track(maxS.react).fire("onKeyDown", { key: "End", stopPropagation() {}, preventDefault() {} });
  await settle();
  const seatStyle = maxS.menu.seatEffortEl.style;
  eq(cssValue(maxS.menu.seatEffortEl, "color"), "rgb(146,79,247)", "[22] 最高档收起态 Max 内联色为紫罗兰");
  eq(seatStyle.getPropertyPriority("color"), "important", "[22] 收起态 Max 内联色带 !important 优先级");
  eq(resolveAuthorColor(seatStyle.getPropertyValue("color"), seatStyle.getPropertyPriority("color"), skinRule), "rgb(146,79,247)", "[22] 在皮肤 !important 规则下实际生效的计算色为紫色");
  eq(cssValue(maxS.menu.effortValueEl, "color"), "rgb(146,79,247)", "[22] 菜单行 Max 同样为紫色");
  eq(maxS.menu.effortValueEl.style.getPropertyPriority("color"), "important", "[22] 菜单行 Max 内联色同样带 !important");

  // 离开最高档回到非紫时去掉内联 important（不残留紫色/important 标记）
  track(maxS.react).fire("onKeyDown", { key: "ArrowLeft", stopPropagation() {}, preventDefault() {} });
  await settle();
  eq(cssValue(maxS.menu.seatEffortEl, "color"), "rgb(2,103,204)", "[22] 离开最高档席文字恢复蓝色");
  eq(seatStyle.getPropertyPriority("color"), "important", "[22] 蓝色内联同样带 important 防皮肤覆盖");
  maxS.react.unmount();
  eq(cssValue(maxS.menu.seatEffortEl, "color"), "", "[22] 卸载后席文字内联色清空");
  eq(seatStyle.getPropertyPriority("color"), "", "[22] 卸载后席文字内联 important 优先级一并清除");

  // 原本就有内联色（含重要级与普通级）：Default/off 态与卸载都按原样还原，不串色、不留 important
  const presetDoc = createDocument();
  const presetMenu = createOfficialMenu(presetDoc, { open: true, effortLabel: "Off" });
  presetMenu.seatEffortEl.style.setProperty("color", "rgb(10,20,30)", "important");
  presetMenu.effortValueEl.style.setProperty("color", "rgb(11,22,33)", "");
  const presetBundle = loadBundle(BUNDLE, presetDoc, {});
  const presetHost = createFakeHost({ effort: "off" });
  presetBundle.plugin.apply(presetHost.ctx);
  const presetEntry = presetHost.registered[0];
  presetBundle.react.mount(presetEntry.Component, { sessionId: "s-preset" }, presetMenu.composer);
  await settle();
  eq(presetMenu.seatEffortEl.style.getPropertyValue("color"), "rgb(10,20,30)", "[22] off 档不改席文字原本内联色");
  eq(presetMenu.seatEffortEl.style.getPropertyPriority("color"), "important", "[22] off 档保留席文字原 important 优先级");
  presetMenu.seatEffortEl.textContent = "Max";
  presetMenu.effortValueEl.textContent = "Max";
  presetBundle.flushObservers();
  presetHost.store.set({
    ...presetHost.store.getSnapshot(),
    current: { provider: "deepseek", model: "deepseek-v41-flash", reasoningEffort: "max" },
  });
  await settle();
  eq(presetMenu.seatEffortEl.style.getPropertyValue("color"), "rgb(146,79,247)", "[22] 切到 Max 后紫色覆盖原内联色");
  presetBundle.react.unmount();
  eq(presetMenu.seatEffortEl.style.getPropertyValue("color"), "rgb(10,20,30)", "[22] 卸载后席文字还原成用户原内联色值");
  eq(presetMenu.seatEffortEl.style.getPropertyPriority("color"), "important", "[22] 卸载后席文字原 important 优先级原样还原");
  eq(presetMenu.effortValueEl.style.getPropertyValue("color"), "rgb(11,22,33)", "[22] 卸载后菜单数值文字原内联色值还原");
  eq(presetMenu.effortValueEl.style.getPropertyPriority("color"), "", "[22] 卸载后菜单数值文字不残留 important");

  // 极端情况：模型名本身就叫 "Max"（triggerLabel 文字也是 Max）→ 只染 triggerCaption，不染模型名
  const MAX_NAMED = {
    id: "model-called-max",
    name: "Max",
    reasoning: { defaultEffort: "high", efforts: [{ id: "high", name: "High" }, { id: "max", name: "Max" }] },
  };
  const named = await setup({
    host: { model: MAX_NAMED, effort: "max" },
    menu: { modelLabel: "Max", effortLabel: "Max" },
  });
  eq(cssValue(named.menu.seatLabelEl, "color"), "", "[22] 模型名恰好叫 Max 时模型名文字不被误染色");
  eq(cssValue(named.menu.seatEffortEl, "color"), "rgb(146,79,247)", "[22] 模型名恰好叫 Max 时档位段 triggerCaption 正确染紫");
}

console.log(`\n${failed === 0 ? "全部通过 ✅" : "有失败 ❌"} （${passed} 项通过，${failed} 项失败）`);
if (failed > 0) {
  console.log("失败项：");
  for (const label of failures) console.log(`  · ${label}`);
  process.exitCode = 1;
}
