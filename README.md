<div align="center">

# 学习通网课助手 · Chaoxing Helper

**网页版学习通的自动化播放脚本：倍速锁定 / 自动连播 / PPT 自动翻页 / 后台保活**

[![Tampermonkey](https://img.shields.io/badge/UserScript-Tampermonkey%20%7C%20Violentmonkey-000?logo=tampermonkey)](#安装)
[![Version](https://img.shields.io/badge/version-1.4.0-3a8dff)](#版本)
[![License](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
[![Warning](https://img.shields.io/badge/⚠️-仅供技术学习-critical)](#免责声明)

<img src="docs/panel.png" width="640" alt="控制面板">

<sub>控制面板浮在页面右上角，点圆球「速」展开（示意图，背景为占位页面）</sub>

</div>

---

> [!WARNING]
> **先把话说清楚**：这个脚本的作用是让学习通的网课"自动播完"，其中「防离开检测」一项是在绕过平台的运行状态检测。
> 这违反学习通（超星）的用户协议，也基本都违反学校对网课的明文规定。平台有后台行为分析，异常播完的记录会被标记，
> 轻则课程作废，重则按学术不端处理。**本仓库只作浏览器脚本技术研究（跨 iframe 通信、媒体元素接管、事件拦截）的参考，
> 拿它去刷学分请自行承担后果，作者和维护者不承担任何责任。** 真想让网课有意义，1.5× 倍速看完已经足够省时间了。

---

## 这是什么

一段运行在浏览器里的用户脚本（UserScript），注入到学习通网页版，把课程播放这件事全自动做掉：

- 视频用你设定的倍速播（0.5×–16×），并且**锁死** —— 学习通的播放器会在 `timeupdate` 里把 `playbackRate` 改回 1×，普通改法无效
- 暂停了自动续播；播完自动点下一节
- PPT / 文档任务点自动下滑、滚到底自动翻页
- 「还有任务点未完成，是否继续」这类弹窗自动点确定
- 切标签页 / 最小化窗口时，页面伪装成始终可见且聚焦，后台照常计时
- 右上角一个悬浮球，随时调速、开关各项功能

它不修改任何服务器数据，只在你自己的浏览器页面里操作 DOM 和媒体元素。

## 功能

| 功能 | 说明 | 默认 |
| --- | --- | --- |
| 倍速播放 | 0.5×–16× 滑杆 + 1/1.25/1.5/2/3/4/8/16× 快捷键 | 1.5× |
| 锁定倍速 | 播放器把速度改回去时立刻纠正 | 开 |
| 强力锁 | 拦截对 `playbackRate` 的写入，从属性层面锁死 | 开 |
| 静音播放 | 直接 `muted = true` | 关 |
| 自动播放 | 检测到暂停后 0.6s 自动 `play()`，被浏览器策略拦下则自动静音重试 | 开 |
| 自动跳节 | 视频播完（含"差 1.2 秒"兜底判定）等待 4s 后点下一节 | 开 |
| PPT 自动翻页 | 自动下滑 → 到底后翻页，多策略兜底 | 开 |
| 弹窗自动确认 | 只点带「未完成 / 任务点 / 继续」上下文的确定按钮 | 开 |
| 防离开检测 | 伪装 `hidden` / `visibilityState` / `hasFocus()`，拦截相关事件 | 开 |
| 后台保活 | Web Worker 心跳，避免后台标签页定时器被降频 | 开 |
| 快捷键 | `Alt + ↑ / ↓` 以 0.25 步进调速 | — |

面板上的所有开关会即时生效并保存到 `localStorage`（键 `CX_HELPER_CFG_V1`），下次打开自动恢复。

## 安装

**1. 先装脚本管理器**

| 浏览器 | 推荐 |
| --- | --- |
| Chrome / Edge | [Tampermonkey](https://www.tampermonkey.net/) |
| Firefox | [Tampermonkey](https://addons.mozilla.org/firefox/addon/tampermonkey/) 或 [Violentmonkey](https://violentmonkey.github.io/) |
| Safari | [Userscripts](https://apps.apple.com/app/userscripts/id1463298887) |

**2. 装脚本**，两种方式任选：

- **一键安装**：打开
  [`chaoxing-helper.user.js`](https://raw.githubusercontent.com/zbzxqwq/chaoxing-helper/main/chaoxing-helper.user.js)，
  脚本管理器会自动弹出安装页，点「安装」。
- **手动**：脚本管理器 → 新建脚本 → 全选删除模板 → 粘贴本仓库 `chaoxing-helper.user.js` 全文 → `Ctrl+S` 保存。

**3. 打开课程页**，右上角出现蓝色圆球「速」即注入成功；没有的话刷新一次页面。

> 脚本在 `document-start` 阶段运行（早于页面自己的播放器脚本），否则「防离开」的监听会先被播放器注册，事后拦不住。

## 使用

1. 打开学习通的课程章节页（`mooc1.chaoxing.com` / `mooc2-ans.chaoxing.com` 等，脚本 match 了 `*.chaoxing.com`、`*.chaoxing.cn`、`*.xueyinonline.com`、`*.edu.cn`）
2. 点右上角圆球展开面板，拖倍速滑杆或点快捷倍速
3. 面板底部那行状态会实时显示：`视频 03:12 / 21:40 · 播放中 · 实际 4×（已锁死）· 已伪装可见`
4. 剩下的交给它；想停下来点掉「自动跳节」和「自动播放」两个开关即可

**配置项速查**（也可在控制台改 `localStorage`）：

```js
// localStorage.CX_HELPER_CFG_V1
{
  speed: 1.5,          // 倍速
  mute: false,         // 静音
  lockSpeed: true,     // 被改回 1× 时纠正
  hardLock: true,      // 拦截 playbackRate 写入
  autoResume: true,    // 暂停后自动续播
  autoNext: true,      // 播完跳下一节
  pptAuto: true,       // PPT/文档自动下滑翻页
  pptInterval: 2500,   // 下滑间隔（毫秒）
  pptStep: 0.9,        // 每次下滑 = 可视高度 × 0.9
  confirmPopups: true, // 自动点确定
  antiLeave: true,     // 防离开检测
  keepAlive: true,     // Worker 心跳保活
  debug: false         // 控制台日志
}
```

> 更细的东西（每个版本修了哪个坑、页面结构实测、失效后改哪一行选择器、实测记录）都写在
> **[学习通助手-使用说明.md](学习通助手-使用说明.md)** 里，那份是排查问题的第一现场。

## 工作原理

学习通的课程页是个**三层嵌套 iframe**：课程主页 → `#iframe` 里的任务点卡片页 → 视频/文档自己的 iframe。
真正的 `<video>` 在第三层，脚本在每一层都注入一份，靠 `postMessage` 组成一个小总线。

```
┌───────────────────────────────┐
│ 顶层窗口（课程主页）            │  ← 唯一 UI、唯一配置源
│  · 章节列表 / 自动跳节          │
│  · 向下 postChildren({type:'cfg'})
└──────────┬────────────────────┘
           │ postMessage（配置下发 / videoDone 上报）
┌──────────▼────────────────────┐
│ #iframe（任务点卡片）           │  ← 中转层，只转发，不改配置
└──────────┬────────────────────┘
           │
┌──────────▼────────────────────┐
│ 视频 / PPT iframe              │  ← 真正干活的一层
│  · 接管 <video>、锁倍速          │
│  · 遍历 shadow DOM 找视频        │
│  · 打「防离开」补丁              │
└───────────────────────────────┘
```

**① 全链路找视频**：`allVideos()` 递归遍历同源 iframe（深度 ≤ 6）、扫描 shadow DOM（限 4000 节点内、3 秒节流），因为视频可能被藏进 Web Component。

**② 倍速怎么锁死**：播放器会在 `timeupdate` 里把 `playbackRate` 写回 1×。脚本做三层防御 ——
`timeupdate` 里比对纠正 → `ratechange` 事件里纠正（带 250ms 防抖，避免和播放器互相打架死循环）→
300ms 高频巡检 → 最后用 `Object.defineProperty` 把实例上的 `playbackRate` 改写成只接受脚本目标值的访问器，播放器的写入直接丢弃。

**③ 防离开怎么伪装**：平台判"你走了"无非三条路，脚本三条全堵：

| 路子 | 处理 |
| --- | --- |
| 读 `document.hidden` / `visibilityState` / `hasFocus()` | 在 `Document.prototype` 上定义成恒 `false` / `'visible'` / `() => true` |
| 监听 `visibilitychange` / `blur` / `pagehide` | 在 `window` 的**捕获阶段**抢先 `stopImmediatePropagation()`；并改写 `EventTarget.prototype.addEventListener`，让后续对这些事件的注册直接无效 |
| 内联 `onblur` / `onvisibilitychange` 属性 | 实例与原型上都定义成永远 `null`，赋值被吞掉 |

补丁按「同源 realm」逐个打（每个 iframe 的 `Document.prototype` 是独立的），用 `document.__cxShielded` 做幂等标记 —— 因为 iframe 重载时 `window` 代理不变、内层 global 会换掉，按 window 记会漏打。

**④ 后台保活**：后台标签页里 Chrome 会把 `setInterval` 降到 1 次/分钟，所以另起一个 Blob Worker 每秒 `postMessage` 驱动主循环，主线程被降频也能把倍速按回去。

**⑤ PPT 翻页**：先找可滚动容器（一堆候选选择器 → 全页找"可滚动面积最大"的 div 兜底）→ 按 `clientHeight × 0.9` 平滑下滑 → 到底后依次尝试：语义化下一页按钮 → 文本匹配「下一页/下页」→ class/id 含 `next` 的图标按钮 → **点大图右下角**（学习通阅读器的翻页箭头没有类名）→ 键盘 `ArrowRight / PageDown / Space`。只有前四种算"翻页成功"，纯键盘兜底不算，否则会永远以为还能翻。

**⑥ 不乱跳节**：跳之前必须满足 —— 没有其它视频在播、当前不是 PPT 页、PPT 任务点已有「已完成」标记（最多等 3 分钟，超时停手）。找不到当前章节时直接停，不在目录里瞎点。

## 兼容性与已知限制

- 只在**网页版**有效，手机 App、小程序无效。
- 脚本依赖学习通的 DOM 结构和类名（`posCatalog_select`、`#panView`、`ans-jobfinishtip` …）。**平台一改版就可能失效**，这是这类脚本的宿命。
- 跨域 iframe 里的元素拿不到，那部分功能会降级。
- 16× 能不能真跑到 16× 取决于平台服务端的播放时长校验，不要期待它一定能"刷完"。
- 平台可能有其它检测维度（心跳上报、答题间隔、IP 行为），脚本管不了。

## 目录结构

```
.
├── chaoxing-helper.user.js   # 脚本本体（单文件，无依赖）
├── docs/
│   └── panel.png             # 控制面板示意
├── LICENSE
└── README.md
```

## 调试

面板没有调试入口，改 `localStorage` 后刷新：

```js
localStorage.setItem('CX_HELPER_CFG_V1', JSON.stringify({ debug: true }))
```

控制台会打印 `[学习通助手] 绑定视频 …`、`拦截离开检测监听：visibilitychange`、`跳转下一节 …` 等日志。

## 版本

`1.4.0` —— 见脚本头部元信息。历史改动没有单独维护 changelog，`git log` 就是。

## 免责声明

- 本脚本**仅供浏览器前端技术学习与个人研究**，用于跨 iframe 通信、媒体元素接管、事件拦截等场景的参考实现。
- 使用本脚本可能违反**学习通（超星）用户协议**以及你所在学校关于在线课程的管理规定；由此产生的课程记录异常、成绩作废、账号处罚、纪律处分等后果，**由使用者自行承担**。
- 作者与仓库维护者不对任何直接或间接损失负责，也不提供"保证刷完"的任何承诺。
- 本项目与学习通 / 超星、任何高校均无关联；相关商标归其权利人所有。
- 如果你是在校学生：把倍速开到 1.5×、脚本只留「自动连播」和「自动翻页」，既省时间又不至于把记录做脏 —— 这是我唯一觉得还算体面的用法。

## License

[MIT](LICENSE) © 2026 YG
