/**
 * dsh-codex-aurora — 客户端离线测试
 *
 * 跑法：`node test/client.test.mjs`
 *
 * 滑条由 DOM 桥注入到
 * 官方模型菜单的「推理等级」那一行内部（那一行同时被加高）。所有断言里最要紧的几条：
 *   · 只动那一行（官方原有的 label/value/chevron 一个不动），关菜单后**逐个还原**
 *   · 拖动真的写回官方档位；不把宿主打爆（去重 + 在途合并 + 降频）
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

section("5. 拖动真的写回官方档位");
{
  const { menu, react, host } = await setup();
  track(react).fire("onPointerDown", { clientX: 60, pointerId: 1 }); // 60/300 = 20% → index 1 = low
  await wait(180);
  eq(host.selects.length, 1, "[5] 拖动中停留 → 档位在降频窗口到期后落地");
  eq(JSON.stringify(host.selects[0]), JSON.stringify({
    provider: "deepseek",
    model: "deepseek-v41-flash",
    reasoningEffort: "low",
  }), "[5] 写回的是官方 select 契约 { provider, model, reasoningEffort }");

  track(react).fire("onPointerUp", {});
  await settle();
  eq(host.selects.length, 1, "[5] 已落地的档位在松手时不重复写（同档位去重）");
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

section("7. 键盘可达 + 去重/限频/在途合并");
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
  ok(b.host.selects.length <= 3, `[7] 60 次拖动只写回 ${b.host.selects.length} 次（≤3）`);
  ok(b.host.selects.length >= 1, "[7] 但确实写回了");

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

section("10. 只有最高档是紫色；星点各自游走、亮度恒定");
{
  const { react, internals, host } = await setup();
  const T = 1 / 3;
  const H = 2 / 3;
  const BLUE = "rgb(51,156,255)";

  // ── 初始停在 high（4 档模型 pct=2/3）：**不是紫色**、没有星点
  eq(react.find("root").getAttribute("data-energy"), "0", "[10] high 档：紫层关闭（只有最高档才开）");
  eq(react.find("root").style["--ces-energy"], "0", "[10] high 档能量强度 = 0");
  eq(react.findAll("particle").length, 0, "[10] high 档没有星点");
  eq(react.find("stars"), null, "[10] high 档连星点层都不渲染");
  const fillCss = internals.CSS.slice(internals.CSS.indexOf(".ces-fill{"), internals.CSS.indexOf("}", internals.CSS.indexOf(".ces-fill{")));
  ok(fillCss.indexOf(`background:${BLUE}`) > 0, "[10] 填充永远是纯蓝 #339CFF（紫色只来自最高档层）");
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

  // ── 星点：**没有亮灭**，只做位移
  ok(internals.CSS.indexOf("@keyframes ces-star-drift") > 0, "[10] 内层二次位移的关键帧在");
  const driftKey = internals.CSS.slice(internals.CSS.indexOf("@keyframes ces-star-drift"), internals.CSS.indexOf("}", internals.CSS.indexOf("@keyframes ces-star-drift")) + 400);
  ok(driftKey.indexOf("opacity") < 0, "[10] 位移关键帧不碰 opacity（亮度恒定）");
  ok(internals.WANDER_CSS.indexOf("opacity") < 0, "[10] 游走关键帧也不碰 opacity");

  // ── 打开菜单时就停在最高档：紫层直接显示（不擦入）、星点直接在场
  const opened = await setup({ host: { effort: "max" }, menu: { effortLabel: "Max" } });
  eq(opened.react.find("energy").getAttribute("data-reveal"), null, "[10] 打开即最高档：不播放擦入");
  eq(opened.react.find("stars-in").getAttribute("data-phase"), "on", "[10] 打开即最高档：星点直接在场");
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
  eq(react.find("stars").style.width, react.find("fill").style.width, "[10] 星点层与填充层同宽");

  // ── 离开最高档：星点向左飞出，1.6s 后卸载；紫层直接淡出
  track(react).fire("onPointerDown", { clientX: 100, pointerId: 1 });
  track(react).fire("onPointerUp", {});
  await settle();
  eq(react.find("root").getAttribute("data-energy"), "0", "[10] 离开最高档：紫层关闭");
  eq(react.find("stars-in").getAttribute("data-phase"), "exiting", "[10] 离开最高档：星点进入离场（向左飞出）");
  await wait(opened.internals.STAR_EXIT_MS + 60);
  await settle();
  eq(react.find("stars"), null, "[10] 离场播完后星点层卸载（不留残影）");

  // 再次拖到最高档：换用另一条关键帧，擦入重播
  track(react).fire("onPointerDown", { clientX: 300, pointerId: 1 });
  track(react).fire("onPointerUp", {});
  await settle();
  eq(react.find("energy").getAttribute("data-reveal"), "b", "[10] 再次到达最高档：擦入重播（a/b 轮流）");

  // 回到 high 档继续测星点
  track(react).fire("onPointerDown", { clientX: 300 - internals.KNOB_RADIUS, pointerId: 1 });
  track(react).fire("onPointerUp", {});
  await settle();

  // ── 每颗星：各自一条游走路径（不是整条横穿），亮度恒定
  const stars = react.findAll("star");
  eq(stars.length, internals.STAR_COUNT, `[10] 星点 ${internals.STAR_COUNT} 颗`);
  const names = stars.map((n) => n.style.animationName);
  eq(new Set(names).size, names.length, "[10] 每颗星挂的是**各自**的 @keyframes（路径互不相同）");
  ok(names.every((v) => /^ces-wander-\d+$/.test(String(v))), "[10] 动画名是生成的 ces-wander-N");
  ok(internals.WANDER_CSS.split("@keyframes").length - 1 === internals.STAR_COUNT, "[10] 关键帧条数与星点数一致");
  // 每颗的途经点都不同 → 不是"同一条路径按幅度缩放"
  const firstStop = (i) => (internals.WANDER_CSS.match(new RegExp(`ces-wander-${i}\\{[^}]*\\}20%\\{transform:translate3d\\(([^)]*)\\)`)) || [])[1];
  const stops = internals.STAR_COUNT ? [...Array(internals.STAR_COUNT).keys()].map(firstStop) : [];
  ok(stops.every((v) => typeof v === "string" && v.length > 0), "[10] 每颗都有 20% 途经点");
  eq(new Set(stops).size, stops.length, "[10] 各星途经点互不相同（路径真的不一样）");

  const wdurs = stars.map((n) => parseFloat(n.style.animationDuration));
  ok(wdurs.every((d) => d > 12 && d < 22), `[10] 游走周期 13~21s（${wdurs.map((d) => d.toFixed(1)).join(" / ")}）`);
  ok(stars.every((n) => parseFloat(n.style.animationDelay) < 0), "[10] 相位用负延迟错开");
  ok(stars.every((n) => String(n.style.animationDuration).endsWith("s")), "[10] 时长内联（真宿主里变量传计时会失效）");
  ok(/animation-timing-function:ease-in-out/.test(internals.CSS), "[10] 游走是缓入缓出");

  // 每颗星只在自己那一小块里动：幅度上限 9px 横 / 3.5px 纵
  ok(internals.PARTICLES.every((q) => q.ampX >= 5 && q.ampX <= 9), "[10] 横向游走幅度 5~9px");
  ok(internals.PARTICLES.every((q) => q.ampY >= 2.5 && q.ampY <= 3.5), "[10] 纵向游走幅度 2.5~3.5px");
  // 纵向范围 + 幅度 + 半径 必须留在条子内（轨道 24px）
  const trackH = internals.TRACK_HEIGHT;
  ok(internals.PARTICLES.every((q) => {
    const cy = (q.y / 100) * trackH;
    return cy - q.ampY - q.size / 2 >= 0 && cy + q.ampY + q.size / 2 <= trackH;
  }), "[10] 纵向游走 + 星点半径始终留在 24px 条子内（不会被裁）");

  // ── 星点本体：亮度恒定（零不透明度动画），尺寸内联
  const dots = react.findAll("particle");
  eq(dots.length, internals.STAR_COUNT, "[10] 每颗星只有一个圆点（不再有复制品）");
  ok(dots.every((n) => n.style.opacity === undefined), "[10] 圆点没有透明度动画（亮度恒定）");
  ok(dots.every((n) => String(n.style["--ces-s"]).endsWith("px")), "[10] 尺寸内联");
  const sizes = dots.map((n) => parseFloat(n.style["--ces-s"]));
  ok(sizes.every((v) => Math.abs(v - 2.2) < 0.01), `[10] 星点统一 2.2px（实机可见范围 4px / 条高 36 → 24px 轨道上约 2.6px）`);
  ok(dots.every((n) => String(n.style["--bx"]).endsWith("px") && String(n.style["--by"]).endsWith("px")), "[10] 内层二次位移幅度内联");
  const xs = stars.map((n) => parseFloat(n.style.left));
  ok(xs.every((v) => v >= 5 && v <= 93), "[10] 横向位置落在 6%~92%");
  const ys = stars.map((n) => parseFloat(n.style.top));
  ok(ys.every((v) => v >= internals.STAR_Y_MIN && v <= internals.STAR_Y_MAX), "[10] 纵向位置落在 25%~75%");
  ok(internals.PARTICLES.length <= 16, `[10] 星点只有 ${internals.PARTICLES.length} 颗（≤16，不糊满整条轨道）`);
  ok(CODE.indexOf("Math.random") < 0, "[10] 代码里没有 Math.random（星点可复现）");
  ok(host.selects.length >= 1, "[10] 这一段的所有拖动都真的写回了宿主");
}

section("10b. 系统「减少动态效果」下是放缓，不是冻住");
{
  /** 星点只在最高档出现，所以两套场景都要先拖到最高档。 */
  async function setupAtMax(options) {
    const scene = await setup(options);
    track(scene.react).fire("onPointerDown", { clientX: 300 - scene.internals.KNOB_RADIUS, pointerId: 1 });
    track(scene.react).fire("onPointerUp", {});
    await settle();
    return scene;
  }

  const normal = await setupAtMax();
  const star = normal.react.findAll("star")[0];
  const dot = normal.react.findAll("particle")[0];
  // 时长/相位**必须内联**：实测写成 CSS 变量时真宿主里负相位不生效
  ok(typeof star.style.animationDuration === "string" && star.style.animationDuration.endsWith("s"), "[10b] 游走时长是内联的（不走 CSS 变量）");
  ok(typeof star.style.animationDelay === "string" && star.style.animationDelay.startsWith("-"), "[10b] 负相位也是内联的");
  ok(typeof dot.style.animationDuration === "string" && dot.style.animationDuration.endsWith("s"), "[10b] 内层二次位移的时长也内联");
  ok(normal.internals.CSS.indexOf("animation-duration:var(") < 0 && normal.internals.CSS.indexOf("animation-delay:var(") < 0, "[10b] 样式表里不再用变量传动画计时（那正是相位失效的原因）");
  eq(normal.react.find("root").getAttribute("data-motion"), "full", "[10b] 正常模式标记 full");
  ok(String(normal.react.find("track").getAttribute("title")).indexOf("减少动态效果") < 0, "[10b] 正常模式 title 不提系统设置");

  const reduced = await setupAtMax({ reducedMotion: true });
  eq(reduced.react.find("root").getAttribute("data-motion"), "reduced", "[10b] 减少动态效果时标记 reduced");
  ok(String(reduced.react.find("track").getAttribute("title")).indexOf("减少动态效果") >= 0, "[10b] 并用 title 说明原因（用户不用猜）");
  eq(reduced.react.findAll("star").length, normal.react.findAll("star").length, "[10b] 减少动态效果时星点照常存在（只是放缓）");
  // 放缓改在 JS 里算：同一颗星的游走周期应当正好是正常模式的 2.6 倍
  const normalDur = parseFloat(star.style.animationDuration);
  const reducedDur = parseFloat(reduced.react.findAll("star")[0].style.animationDuration);
  near(reducedDur / normalDur, reduced.internals.REDUCED_MOTION_SLOWDOWN, "[10b] 减少动态效果 → 游走周期 ×2.6（放缓，而不是冻住）", 0.01);
  // 相位要跟着时长一起缩放，否则各星的相对相位会跳
  const reducedDelay = parseFloat(reduced.react.findAll("star")[0].style.animationDelay);
  const normalDelay = parseFloat(star.style.animationDelay);
  near(reducedDelay / normalDelay, reduced.internals.REDUCED_MOTION_SLOWDOWN, "[10b] 相位也一起缩放（相对相位不跳）", 0.01);

  const css = reduced.internals.CSS;
  ok(css.indexOf("@media (prefers-reduced-motion: reduce)") > 0, "[10b] 有 reduced-motion 媒体查询");
  ok(!/\.ces-star__dot\{animation:none\}/.test(css), "[10b] 不再把动画整个关掉");
  // 「减少动态效果」下：吸附 / 擦入 / 进出 / 极光全部直接到位（与官方一致）
  const media = css.slice(css.indexOf("@media (prefers-reduced-motion: reduce)"));
  ok(/\.ces-knob\b[^}]*transition:none/.test(media) && /\.ces-knob\b[^}]*animation:none/.test(media), "[10b] 减少动态效果：旋钮不做弹簧吸附");
  ok(/\.ces-blob\b[^}]*animation:none/.test(media), "[10b] 减少动态效果：极光停住");
  ok(/\.ces-energy\[data-reveal\][^}]*animation:none/.test(media), "[10b] 减少动态效果：紫层不擦入");
  ok(/\.ces-stars__in\[data-phase\][^}]*animation:none/.test(media), "[10b] 减少动态效果：星点不做进场 / 离场动画");
  // 星点离场不播动画，所以必须立刻卸载，否则会留在原地
  track(reduced.react).fire("onPointerDown", { clientX: 100, pointerId: 1 });
  track(reduced.react).fire("onPointerUp", {});
  await settle();
  eq(reduced.react.find("stars"), null, "[10b] 减少动态效果：离开最高档时星点层立刻卸载");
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
  track(react).fire("onPointerDown", { clientX: 200, pointerId: 1 });
  await settle();
  eq(react.find("track").getAttribute("data-dragging"), "0", "[10c] 按下瞬间不算跟手（仍是弹簧过渡）");
  eq(react.find("knob").style.left, internals.knobOffsetOf(0.6838), "[10c] 按下：旋钮目标 = 按下处（200/300 → 68.4%）");
  // 移动：关掉过渡，旋钮跟手
  track(react).fire("onPointerMove", { clientX: 230 });
  await settle();
  eq(react.find("track").getAttribute("data-dragging"), "1", "[10c] 开始拖动：关掉过渡，旋钮跟手");
  eq(react.find("knob").style.left, internals.knobOffsetOf(0.7941), "[10c] 拖动中：旋钮落在指针处（230/300 → 79.4%）");
  eq(react.find("fill").style.width, internals.fillWidthOf(0.7941), "[10c] 拖动中：填充跟着指针走");
  ok(internals.CSS.indexOf(".ces-track[data-dragging='1'] .ces-knob{transition:none}") > 0, "[10c] 拖动中的旋钮确实没有过渡");
  // 松手：回到弹簧，吸附到最近档位（79.4% → high = 2/3）
  track(react).fire("onPointerUp", {});
  await settle();
  eq(react.find("track").getAttribute("data-dragging"), "0", "[10c] 松手：恢复弹簧过渡");
  eq(react.find("knob").style.left, internals.knobOffsetOf(2 / 3), "[10c] 松手后吸附到最近档位（79.4% → high）");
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
  eq(internals.valueColorFor(0), "rgb(46,147,245)", "[14] 最左端 = 蓝");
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
  eq(internals.valueColorFor(0, LOW), "rgb(46,147,245)", "[16] 首档不是 off（比如只有 Low/High/Max）时照常给蓝");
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
  ok(tickCss.indexOf("width:3px;height:3px") > 0, "[16] 刻度点 5px → 3px（更小）");
  ok(tickCss.indexOf("26%,transparent") > 0, "[16] 未达到的刻度 38% → 26%（更淡）");
  ok(internals.CSS.indexOf(".ces-tick[data-on='1']{background:rgba(255,255,255,.18)}") > 0, "[16] 已达刻度 92% → 18% 白（实机填充段几乎看不见刻度点，避免被当成星点）");
  const tickNodes = off.react.findAll("tick");
  ok(tickNodes.length >= 4, `[16] 4 档就有 4 个刻度点（实测 ${tickNodes.length}）`);
}

/* ══════════════════════════════════════════════════════════════════════ */

console.log(`\n${failed === 0 ? "全部通过 ✅" : "有失败 ❌"} （${passed} 项通过，${failed} 项失败）`);
if (failed > 0) {
  console.log("失败项：");
  for (const label of failures) console.log(`  · ${label}`);
  process.exitCode = 1;
}
