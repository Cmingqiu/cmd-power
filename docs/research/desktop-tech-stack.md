# 桌面端技术栈调研（2026-12-23）

> 口径：版本、平台支持、许可证均以调研日期（2026-12-23，Asia/Shanghai）能访问到的官方文档、官方仓库/发布页、包注册表为准。版本号是当日快照，不是长期承诺；文中的“官方口径”和本地实测分开标注。

## 结论先行

- 桌面端不止“Electron 或 Tauri”。一条技术栈至少包括五层：**应用壳/渲染、UI 与状态、系统能力/后端、打包分发、质量与运营**。Electron、Tauri 只是第一层的两种主流选择，具体还包含 React/Vue、xterm.js、node-pty、签名、更新等一长串选择。
- Web 团队跨平台的最短路径仍是 **Electron**：自带同一版 Chromium，工程确定性最高，Node 生态和原生模块现成。代价是包体和内存基线更高，并且要跟着 Chromium 持续升级。
- **Tauri 2** 把 UI 交给系统 WebView、把系统层交给 Rust，安装包基线更小。代价是 Windows / macOS / Linux 的 WebView 不是同一个引擎，Linux 版本碎片尤其要测；从 Electron 迁过去不是换壳，主进程代码要重写或塞进 Node sidecar。
- 非 Web 路线的四个强候选：**.NET 团队看 Avalonia 12；跨端 UI 复用看 Flutter 或 Compose Multiplatform；C++/工业效率看 Qt；只做一个平台就看平台原生 WinUI 3 / WPF / SwiftUI / AppKit / GTK**。
- **对当前仓库 cmdpower：现阶段建议继续用 Electron，不要仅因“Tauri 更轻”就重写。** 本项目已经有 156.6 MiB 的 zip 产物，体积是真实成本，但痛点还未被定义成必须解决的指标；而终端、SSH、凭据存储都长在 Electron 主进程/Node API 上，迁移成本集中在最值钱的部分。先加签名和明确体积目标，再决定是否做 Tauri 验证性原型。

## 1. “桌面技术栈”到底由哪些层组成

| 层 | 要决定的事 | 典型选项 |
| --- | --- | --- |
| 应用壳 / 渲染 | 自带浏览器内核、调用系统 WebView、自绘 UI，还是原生控件 | Electron、Tauri、Flutter、Avalonia、Qt、WinUI 3 |
| UI 与交互 | 组件、状态管理、快捷键、可访问性、终端等复杂控件 | React/Vue/Svelte、XAML、QML、Compose、SwiftUI |
| 系统能力 / 后端 | 文件、进程、PTY、SSH、凭据、托盘、数据库 | Node 及原生 addon、Rust、Go、.NET、Dart FFI、JNI |
| 打包与分发 | 安装器、更新、代码签名、公证、商店上架 | electron-builder/Forge、Tauri bundler、MSIX、DMG、deb/AppImage |
| 质量与运营 | 崩溃与日志、自动测试、灰度更新、安全响应 | Playwright/WebDriver、Sentry、自动更新通道、SBOM |

框架只覆盖其中一部分。换成 Tauri，安装器和代码签名不会自动完成；换成 WinUI 3，跨平台和 Web 前端复用也不会自动获得。所谓“写一次，多端运行”，实际复用最多的是 UI 与业务代码；不同系统的构建、签名、原生能力和安装器通常仍要分别处理。

## 2. 全景：五条路线

| 路线 | 代表方案 | 优点 | 主要代价 |
| --- | --- | --- | --- |
| 自带浏览器内核的 Web 壳 | Electron、NW.js、CEF | 引擎版本固定，Web/Node 生态直接可用 | 安装包和内存基线大；需要持续追 Chromium 版本 |
| 系统 WebView 壳 | Tauri 2、Wails、Neutralinojs、pywebview、Dioxus Desktop | 体积基线小，复用 Web UI，后端可选 Rust/Go/Python | WebView 随系统变化；每个平台的原生层和打包仍要处理 |
| 跨平台 UI 工具包 | Flutter、Avalonia、Compose Multiplatform、Qt、JavaFX | 不依赖浏览器；UI 和业务代码可多平台共享 | 要学一套新 UI 体系；移动端/原生插件覆盖需核对 |
| 平台原生 | WinUI 3、WPF、SwiftUI/AppKit、GTK 4 | 系统观感、文件对话框、辅助功能、系统 API 最自然 | 只覆盖一个平台，跨平台要写多份代码 |
| 条件性路线 | .NET MAUI、React Native for Windows/macOS、PWA、Fyne/Gio/egui/Slint、游戏引擎 | 复用已有移动端或语言生态；或零安装包 | 平台覆盖、生态或体验有明确边界，只适合特定目标 |

## 3. Web 壳主线：Electron 与 Tauri

### 3.1 并排对比

| 维度 | Electron | Tauri 2 |
| --- | --- | --- |
| 当日版本 | **45.8.2**（2026-12 中旬；维护 43/44/45 三条稳定线）[^1] | **2.13.1**（2026-12-12；3.x 仍为 alpha）[^2] |
| 运行时 / 渲染 | 自带 Chromium + Node.js；主进程跑 Node，每个 `BrowserWindow` 有独立渲染进程[^e-process] | Rust 核心 + 系统 WebView：Windows 用 WebView2（Chromium），macOS 用 WKWebView，Linux 用 WebKitGTK[^t-arch] |
| 许可 | MIT[^e-process] | MIT OR Apache-2.0（npm 与 crates 元数据） |
| UI / 后端语言 | 任意 HTML/CSS/JS 前端；主进程用 JavaScript/TypeScript，可直接调用 Node API | 任意 HTML/CSS/JS 前端；系统层用 Rust，通过 `invoke` 与插件与前端通信[^t-arch] |
| 安装包基线 | 每个应用都携带 Chromium + Node；官方称多数 Electron 应用 >100 MB、zip 后通常约 80–100 MB[^e-why] | 官方称最小 Tauri 应用可小于 **600 KB**；这不是含常规前端资源、原生依赖和安装器的产品包体积[^t-start] |
| Web 平台一致性 | 同一 Electron 版本在所有系统上是同一版 Chromium，回归面小 | 三个平台是两套 Web 引擎（Chromium 系 + WebKit）；WebKitGTK 随发行版和系统包变化，Tauri 文档明确提醒版本难统一[^t-webview] |
| 原生能力 | Node API、npm 原生模块（如 `node-pty`）、`contextBridge`/IPC | Rust crate、Tauri 插件；必要时可把 Node.js 打成 sidecar 与 Rust 通信[^t-sidecar] |
| 安全模型 | 默认 `nodeIntegration: false`、`contextIsolation: true`、渲染进程 sandbox 开启；仍需自己做 CSP、导航/IPC 校验等 20 项检查[^e-security] | capabilities 按窗口/平台授予权限，约束核心与插件命令；自定义命令默认对窗口放开，需要时通过 AppManifest 收紧[^t-capabilities] |
| 自动更新 | 内置 `autoUpdater` 支持 macOS/Windows；Linux 需走发行版包管理或第三方方案[^e-updater] | 官方 updater 插件，覆盖桌面和移动端；更新包必须签名校验[^t-updater] |
| 最适合 | Web/Node 团队、需要浏览器行为一致、依赖 Node 原生模块、内部工具或大型客户端 | 对包体和启动基线敏感、接受系统 WebView 差异、团队有 Rust 或愿意建设 Rust 能力 |

一句话：**Electron 用包体和内存买“引擎确定性 + Node 生态”；Tauri 用系统 WebView 和 Rust 换“更小的基线 + 更可控的系统层”。** 两者不是性能高低的简单替代关系，Tauri 的前端仍然要跑 DOM/CSS/JS，真正的差异主要在随包运行时、后端语言和系统 WebView 的确定程度。

### 3.2 Electron 的取舍

- **确定性**：Chromium/Node 随应用发布，不依赖用户装了什么 WebView；对 xterm.js、Canvas/WebGL、输入法等细节，这是很实际的优势。[^e-process]
- **复用**：主进程直接使用 `node-pty`、`ssh2`、原生 addon；对系统编程型桌面工具，比在 Rust 里重做一套更省时间。
- **维护成本**：Chromium 安全更新节奏快，官方要求保持当前版本；从 45 升到下一个大版本又是一轮回归。[^e-security][^e-releases]
- **默认安全不等于完成安全**：Electron 默认值已经比早期安全，但官方安全清单仍有 20 项；尤其不能给加载远程内容的渲染进程开 Node 集成。[^e-security]

### 3.3 Tauri 的取舍

- **体积收益**：不捆绑浏览器内核，最小应用官方口径小于 600 KB；但真实产品要加前端资源、插件、原生库和安装器，不能拿这个数字和 Electron 成品包直接对比。[^t-start]
- **系统集成**：Rust 层能直接做系统调用和原生能力，权限模型更细；对安全敏感的产品是加分项。[^t-capabilities]
- **平台风险**：Windows 的 WebView2 由运行时自更新，较新；macOS 的 WebKit 跟系统更新绑定，旧系统拿不到新引擎；Linux 的 WebKitGTK 由发行版提供，Tauri 官方文档把发行版对应版本列为“不完整、需自查”。[^t-webview]
- **最低系统别只看 Tauri 自己的表**：其前置条件页仍写 Windows 7+ 并称安装器负责补 WebView2，但 Microsoft 当前 WebView2 支持列表只从 Windows 10 1709 起；在没有自己的实测前，不要把 Windows 7/8 当作可交付目标。[^t-webview]
- **迁移不是换模板**：原先在主进程里的 `node-pty`、`ssh2`、凭据加密、IPC 处理，不会自动变成 Tauri 命令。要么用 Rust 重写，要么用 Node sidecar，官方有专门教程，但打包与进程通信复杂度会回到项目里。[^t-sidecar]

### 3.4 其他 Web 壳（长尾但有些场景合适）

| 方案 | 语言 / 形态 | 许可 | 当日状态 | 适合与注意 |
| --- | --- | --- | --- | --- |
| Wails v3 | Go + 系统 WebView，自动生成 Go↔JS 类型绑定 | MIT | v3.1.0（2026-11-01）；v2.17.4（2026-12-19）仍维护 | Go 团队走后端绑定 + Web 前端；v3 很新，Linux 需 GTK4 + WebKitGTK 6.0，旧发行版先实测 |
| Neutralinojs | C++ 核心 + 本地 HTTP/WebSocket 服务 + 系统 WebView，JS API | MIT | v6.11.0（2026-11-30） | 极小工具、Demo；无 Chromium/Node，生态和复杂桌面能力明显小于 Electron/Tauri |
| NW.js | 自带 Chromium + Node；Node 可直接从 DOM 调用 | MIT | 0.123.0（2026-12-20；Chromium 160） | Electron 之外的同类老牌方案；适合遗留 node-webkit，**不要用它加载不可信远程内容** |
| pywebview | Python 后端 + 平台 WebView 薄封装 | BSD-3-Clause | 6.2.1（2026-04-15） | Python 工具快速包壳；Windows 默认 WinForms+WebView2，macOS WKWebView，Linux GTK 或 Qt，各后端能力/包体不同 |

## 4. 不套浏览器的跨平台 UI 工具包

| 方案 | 语言 / 渲染 | 桌面平台 | 许可 | 当日版本线 | 适合与注意 |
| --- | --- | --- | --- | --- | --- |
| **Qt 6** | C++ + QML/JS；Widgets（QStyle 自绘）/ Quick（GPU 场景图） | Windows、macOS、Linux | 商业 / LGPLv3；部分模块 GPLv3 | **6.12.1**（2026-11-24；6.12 为 LTS） | 工业上位机、高密度专业工具、已有 C++ 资产；**先把许可路线定下来** |
| **Flutter Desktop** | Dart；自绘引擎，不套系统控件 | Windows、macOS、Linux | BSD-3-Clause | **3.50.4**（2026-12-21） | 已有 Flutter/移动端团队，或需要多端 UI 一致；桌面插件质量要逐个确认[^flutter] |
| **Avalonia 12** | C#/F# + XAML；自有 Skia 渲染 | Windows 10/11、macOS（Intel/Apple Silicon）、Linux X11/Wayland；另有移动/嵌入/WebAssembly 目标 | MIT | **12.x**（NuGet 12.2.2；文档覆盖 Avalonia 12） | .NET 跨平台首选；风格/API 接近 WPF；Pixel 一致的代价是不像各平台原生控件[^avalonia] |
| **Compose Multiplatform Desktop** | Kotlin/JVM；Compose 声明式 + Skiko/Skia 渲染 | Windows、macOS、Linux（均为 64 位） | Apache-2.0 | **1.13.0**（2026-12-01） | Kotlin/Android 团队把 UI 带到桌面；桌面已稳定；运行需 JDK 11+、打包需 JDK 17+，JVM 占用要实测[^compose] |
| **JavaFX / OpenJFX** | Java/JVM；Scene Graph + FXML/CSS | Windows、macOS、Linux | GPLv2 + Classpath Exception | **27.0.1.1**（2026-11-17；需 JDK 25+） | 已有 JVM 体系、企业客户端；JavaFX 27 官方列出的平台为 Linux x86_64、Windows x86_64、macOS AArch64[^javafx] |

补充判断：

- “不用 WebView”通常意味着自带渲染层或运行时，不代表安装包一定很小：Flutter、Avalonia、Compose、Qt 都各自有一层运行时要分发，必须按最终安装器实测。
- Qt 是许可上必须先做决策的选项：官方列商业、LGPLv3、GPLv3 三种路线；Qt Graphs、Qt Quick 3D 等模块对开源用户只提供 GPLv3。LGPL 合规涉及动态链接/可重新链接、源码与声明；不能因为“Qt 是开源的”就默认闭源零成本使用。另外，6.12 是 Qt 最后一个支持 Windows 10 的版本线，长期维护 Windows 10 要提前规划。[^qt-license]
- Avalonia 只谈核心 UI 框架：**Avalonia XPF** 是另一个商业产品，用来让现有 WPF 应用跑在 macOS/Linux，不等于 Avalonia 12 自带 WPF 二进制兼容。[^avalonia]

## 5. 平台原生与 .NET 相关选项

这里的“平台原生”指**平台厂商自己提供、与系统集成最顺的 UI 路线**，不等于所有控件都是 Win32/AppKit 原生控件：WPF 和 Qt Widgets 也是自绘控件；真正把控件映射到系统实现的典型是 WinUI 3、SwiftUI/AppKit 和 .NET MAUI 的 Handler。

| 方案 | 语言 / 范围 | 许可 | 当日状态 | 判断 |
| --- | --- | --- | --- | --- |
| **WPF** | C#/VB/F# + XAML；**仅 Windows** | MIT | 随 .NET 发布，仍在支持期 | 老牌、稳妥的 Windows 桌面 UI；新项目若只做 Windows、想要系统原生观感，和 WinUI 3 比较后再选[^wpf] |
| **WinUI 3 / Windows App SDK** | C# 或 C++ + XAML；Windows 10 1809+ | 源码 MIT；**NuGet 二进制包是 Microsoft Software License Terms** | Windows App SDK Stable 2.7.2（2026-12-08） | 微软当前推荐的新 Windows 原生桌面 UI；打包/未打包应用的能力不同，自动更新方案也不同[^winui] |
| **SwiftUI / AppKit** | Swift（AppKit 也支持 Objective-C）；仅 Apple 平台 | Apple 专有 SDK 协议 | 随 Xcode/macOS SDK 发布 | 只做 Mac 时体验与系统集成最好；不能复用到 Windows/Linux[^swiftui] |
| **GTK 4 / libadwaita** | C（多语言绑定）；libadwaita 偏 GNOME 风格 | LGPL-2.1-or-later | GTK 4.24.2；libadwaita 1.10.0 | Linux 桌面/GNOME 工具的原生路线；GTK 虽有 Windows/macOS 支持，但跨平台体验与分发要单独验证[^gtk] |
| **.NET MAUI** | C#/XAML；Android、iOS、macOS（Mac Catalyst）、Windows（WinUI 3） | MIT | **11.0.20**（2026-12-08） | **官方支持平台里没有 Linux 桌面**；如果目标只有 Windows/macOS + 移动端，它是微软体系里的跨端选项；需要 Linux 就看 Avalonia[^maui] |
| **React Native for Windows / macOS** | TypeScript/JS + 原生扩展；Windows、macOS | MIT | RNW 0.85.4（Active）；RN macOS npm 0.83.2 | 已有 RN 移动应用时延伸桌面有吸引力；两套桌面实现、支持窗口和上游版本配套复杂，不等于“一次编写三端全包”[^rn] |

## 6. 轻量、细分与条件性选项

- **Go**：Fyne 2.8.5（BSD-3，纯 Go 控件库，适合工具/内部应用）；Gio 0.10.3（仍 0.x，低层即时模式，适合愿意自建控件、追求 GPU 绘制的团队）；系统 WebView 路线见 Wails。[^go-gui]
- **Rust**：Dioxus Desktop 0.7.10（类 React 的 RSX，桌面本质仍是系统 WebView）；egui 0.38.1（即时模式，工具/可视化/引擎内面板强，不追求原生外观、仍在快速演进）；Slint 1.19.1（声明式 DSL，桌面+嵌入式，GPLv3 / royalty-free / 商业多轨许可，用前读清免费条件）；需要稳定 WebView 壳则看 Tauri。[^rust-gui]
- **Python**：PySide6 6.12.1（Qt 绑定，能力最全但 LGPL/GPL/商业逐模块核对）；pywebview 6.2.1（小工具包 Web 页面）；Tkinter 是标准库底色（零额外 GUI 依赖，外观和复杂控件有限）。[^python-gui]
- **PWA / 可安装 Web 应用**：可进开始菜单和任务栏，但没有自研原生安装包；文件系统、硬件、后台等能力受 Web API、权限与浏览器实现约束，跨浏览器和系统集成不能当作一致保证。[^pwa]
- **游戏引擎**（Unity/Godot）：只有在核心就是实时 2D/3D、物理或游戏化交互，且团队已熟悉引擎时才值得作为桌面交付壳；普通表单/工具类应用不建议只为“跨平台”选它。

## 7. 选型速查

| 你的首要情况 | 优先顺序 | 原因 / 下一步 |
| --- | --- | --- |
| Web 团队，要兼容三端，重视确定性与生态 | **Electron** → Tauri 2 | Electron 先把产品做稳；如果包体/内存是硬指标，再做 Tauri 原型验证 |
| Web 团队，对安装体积敏感，愿意做 Rust | **Tauri 2** → Electron | 先做目标 OS 的 WebView 矩阵测试和 Node sidecar 验证 |
| Go 团队，想要系统 WebView + Go 后端 | **Wails v3**（谨慎评估新版本）→ Tauri | 检查 v3 文档、插件和 CI 打包成熟度 |
| C#/.NET 团队，要 Windows/macOS/Linux | **Avalonia 12** → Flutter/Qt | WPF 代码可参考迁移，但不等于跨平台 |
| .NET 团队，只做 Windows | **WinUI 3 / WPF** → Avalonia | 想统一系统观感选 WinUI 3；重视存量经验选 WPF |
| 移动端为主，顺带桌面 | **Flutter / Compose Multiplatform / Avalonia** | 先看现有语言与状态管理，再看桌面插件/FFI 覆盖 |
| C++/工业/高密度可视化，能接受工具包学习曲线 | **Qt 6** | 先定商业许可还是 LGPL/GPL 合规，再谈开发 |
| 只做 macOS / 只做 Linux GNOME | **SwiftUI/AppKit** / **GTK 4** | 原生集成最好；没有跨平台诉求时不必引入 Web 壳 |
| Python 小工具/内部工具 | **PySide6 / pywebview / PWA** | 按分发方式、包体和系统能力取舍；Tkinter 仅作极简原型 |

**淘汰题**（先回答再选框架）：

1. 目标平台和最低系统版本是什么？要支持 Windows 7/旧 macOS/多种 Linux 发行版吗？
2. 哪些能力必须在 UI 进程之外做（PTY、驱动、提权、凭据、后台服务、硬件）？团队是否接受对应语言？
3. 是否需要移动端、Web 端共享同一套代码和组件？
4. 分发走官网、商店还是企业软件分发？签名、公证、自动更新和回滚谁来做？
5. 是否有 GPL/LGPL/SSPL 等许可约束，或必须闭源、静态链接？
6. 是否接受系统 WebView 版本不一致？需要固定浏览器引擎吗？
7. 用 1–2 周做一个贯穿“UI + 一项系统能力 + 安装包 + 更新”的纵向原型，再量启动、常驻内存、峰值内存、包体和关键操作延迟。

## 8. 比选框架更容易被忽略的成本

- **代码签名**：Windows 上未签名或信誉不足会被 SmartScreen 拦；按微软当前说明，即使是新签名的 OV/EV 文件，首次下载仍可能告警——信誉与发布者身份、具体文件哈希相关，要时间积累。macOS 用 Developer ID 直分发要签名、公证并启用 Hardened Runtime。框架选型不改变这项成本，只改变签名/公证的配置工作量。[^signing]
- **自动更新不是通用默认能力**：Electron 核心 `autoUpdater` 覆盖 macOS/Windows，Linux 没有内置；Tauri 有 updater 插件且更新签名必须校验；WPF 可用 ClickOnce，MSIX/App Installer 能自动更新，但**未打包的 WinUI 3 应用不能用 App Installer/Store 自动更新**，需自备更新器。会用到就把它纳入原型，而不是上线前补。[^updater-compare]
- **安全**：Electron 与 Tauri 都在文档里反复说明“渲染的是不可信/外部内容时风险更大”。二者都有默认防护和清单；真正的区别是 Electron 默认不启用 Node 集成，同时提供大量系统 API，约束靠代码评审与配置；Tauri 用 capabilities 把权限显式化，但错误配置同样能放开权限。没有“选了 Tauri 自动安全”这回事。[^e-security][^t-capabilities]
- **许可证陷阱**：Qt/PySide6 的 LGPL 要求与 GPL-only 模块；Slint 免费档位的署名/设备限制；Flutter BSD-3、Avalonia MIT、Compose Apache-2.0 较宽松，但第三方控件、字体、图标、引擎二进制仍要逐项看许可。商业团队应在选型阶段让法务/合规一起确认。
- **维护窗口**：锁定小版本并跟踪 EOL。例如 Windows App SDK 当前 Stable 为 2.x，较早的 1.8 已于 2026-09-24 结束服务（[发布通道](https://learn.microsoft.com/en-us/windows/apps/windows-app-sdk/release-channels)）；[React Native Windows 支持页](https://microsoft.github.io/react-native-windows/support/)显示不同小版本支持期不同。Electron 也要定期升大版本以获取 Chromium 安全修复。[^e-security]

## 9. 针对当前仓库 cmdpower 的判断

**现状（本地代码与构建物，2026-12-23 检查）**

- `package.json`：Electron `^45.5.0`、React 19、TypeScript、`node-pty`、`ssh2`、`@xterm/xterm` + WebGL addon、`electron-builder`。[package.json](../../package.json)
- 主进程直接使用 Node 生态：`node-pty` 提供本地终端（[local/shell.ts](../../src/main/local/shell.ts)），`ssh2` 提供 SSH/SFTP，`safeStorage` 负责凭据加密；渲染进程用 xterm.js，且窗口配置了 `contextIsolation: true`、`sandbox: true`、`nodeIntegration: false`（[main/window.ts](../../src/main/window.ts)）。这些正是 Electron 相对 Tauri 的优势区，也是迁移的主要工作量所在。
- 本地已有产物（2026-12-17）：`release/cmdpower.zip` **164,198,524 字节 ≈ 156.6 MiB**；解包后的 `release/win-unpacked` 共 274 个文件、**392,886,240 字节 ≈ 374.7 MiB**（其中 `cmdpower.exe` 238.8 MiB）。README 明确说明当前安装包未签名，首次运行会出现 SmartScreen 提示。以上是本仓库当前构建的数字，不代表 Electron 的行业平均，也不是安装器压缩率对比。

**建议**

1. **现在继续用 Electron。** 产品当前的难点是终端/SSH/文件面板/凭据和分发体验，不是壳选型；现有代码已把 Electron 安全默认项设好，继续投入功能收益更大。
2. **如果“安装包太大”成为硬指标，先量化再迁移。** Tauri 只能直接复用 React/xterm.js 这一侧；主进程如走 Node sidecar，仍要带 Node 运行时，体积收益会缩小；如走 Rust 重写，则要重做 PTY、SSH、SFTP、主机密钥校验、凭据存储与 IPC，几乎不是同一个项目。
3. **值得单独做的低成本动作是签名与更新。** 未签名导致 SmartScreen 是当前可直接改善的体验问题；再补自动更新。它们与是否换 Tauri 无关。
4. **若仍想验证 Tauri**：做一个 1–2 周 spike，只覆盖“启动一个本地终端 + 连一个 SSH 主机 + 打开文件面板 + 打包安装”，用同一台机器、同一组操作与当前 Electron 版对比安装包、解包体积、冷启动、空闲和峰值内存、终端输入延迟；达不到量化门槛就停止，不进入正式迁移。

迁移影响速览：

| 现有部分 | 在 Electron 中的位置 | Tauri 下的变化 |
| --- | --- | --- |
| React + xterm.js UI | 渲染进程 | 可复用；按 Windows WebView2 与 macOS/Linux WebKit 做兼容测试 |
| `node-pty` 本地终端 | Node 主进程 | 用 Rust PTY 库重写，或打 Node sidecar 后跨进程通信 |
| `ssh2` / SFTP | Node 主进程 | Rust SSH 库重写，或继续 Node sidecar |
| `safeStorage`（Windows DPAPI） | Electron 主进程 | 换成 Rust/平台密钥库实现，或继续由 sidecar 负责 |
| electron-builder、IPC、窗口与托盘逻辑 | 主进程 + preload | 换成 Tauri commands、capabilities、bundler 与插件；整条签名/更新链路重建 |

## 10. 主要一手来源

- Electron：[进程模型](https://www.electronjs.org/docs/latest/tutorial/process-model) · [安全清单](https://www.electronjs.org/docs/latest/tutorial/security) · [发布页](https://releases.electronjs.org/) · [autoUpdater](https://www.electronjs.org/docs/latest/api/auto-updater)
- Tauri：[Tauri 2.0 稳定发布](https://v2.tauri.app/blog/tauri-20/) · [架构](https://v2.tauri.app/concept/architecture/) · [为何用 Tauri / 体积口径](https://v2.tauri.app/start/) · [WebView 版本](https://v2.tauri.app/reference/webview-versions/) · [Capabilities](https://v2.tauri.app/security/capabilities/) · [Node.js sidecar](https://v2.tauri.app/learn/sidecar-nodejs/) · [Updater](https://v2.tauri.app/plugin/updater/) · [2.13.1 发布页](https://v2.tauri.app/release/tauri/v2.13.1/)
- Flutter：[桌面支持](https://docs.flutter.dev/platform-integration/desktop) · [稳定版发布清单元数据](https://storage.googleapis.com/flutter_infra_release/releases/releases_windows.json)
- Avalonia：[文档首页（Avalonia 12）](https://docs.avaloniaui.net/docs/welcome) · [Avalonia 12 发布文章](https://avaloniaui.net/blog/avalonia-12)
- Compose Multiplatform：[兼容性与平台版本](https://kotlinlang.org/docs/multiplatform/compose-compatibility-and-versioning.html) · [Kotlin FAQ：桌面稳定](https://kotlinlang.org/docs/multiplatform/faq.html)
- Qt：[Qt Licensing](https://doc.qt.io/qt-6/licensing.html) · [LGPL 义务](https://www.qt.io/development/open-source-lgpl-obligations)
- Microsoft：[WinUI 3 概览](https://learn.microsoft.com/en-us/windows/apps/winui/winui3/) · [.NET MAUI 支持平台](https://learn.microsoft.com/en-us/dotnet/maui/supported-platforms) · [WPF 仅运行在 Windows](https://learn.microsoft.com/en-us/dotnet/desktop/wpf/overview/) · [Windows App SDK 发布通道](https://learn.microsoft.com/en-us/windows/apps/windows-app-sdk/release-channels)
- [GTK 官网](https://www.gtk.org/) · [SwiftUI 文档](https://developer.apple.com/documentation/swiftui) · [Apple 公证说明](https://developer.apple.com/documentation/security/notarizing-macos-software-before-distribution) · [Microsoft SmartScreen 信誉](https://learn.microsoft.com/en-us/windows/apps/package-and-deploy/smartscreen-reputation) · [Microsoft 签名说明](https://learn.microsoft.com/en-us/windows/msix/package/signing-package-overview)
- 版本元数据：[npm Electron](https://www.npmjs.com/package/electron) · [npm @tauri-apps/cli](https://www.npmjs.com/package/@tauri-apps/cli) · [NuGet Avalonia](https://www.nuget.org/packages/Avalonia) · [crates.io Tauri](https://crates.io/crates/tauri) · [Go proxy Wails](https://proxy.golang.org/github.com/wailsapp/wails/v3/@latest) · [PyPI PySide6](https://pypi.org/project/PySide6/)

[^1]: Electron 官方 Releases 页面（2026-12-23 访问）：最新稳定版 45.8.2，维护 43/44/45 三条稳定线；Chromium 156.0.8078.159、Node 24.24.0。https://releases.electronjs.org/
[^2]: Tauri 官方发布页：https://v2.tauri.app/release/tauri/v2.13.1/ （2026-12-12，核心/CLI）；`@tauri-apps/api` 2.13.0 为 2026-11-28。Tauri 3 仍为 alpha：https://v2.tauri.app/release/ 。Electron 的支持期限与三条稳定线另见 https://www.electronjs.org/docs/latest/tutorial/electron-timelines 。
[^e-process]: Electron Process Model：https://www.electronjs.org/docs/latest/tutorial/process-model 。npm 包 license 为 MIT。
[^e-security]: Electron Security 清单及默认值：https://www.electronjs.org/docs/latest/tutorial/security
[^e-releases]: Electron 官方发布页：https://releases.electronjs.org/
[^e-updater]: Electron `autoUpdater` 文档（仅 macOS/Windows 内置）：https://www.electronjs.org/docs/latest/api/auto-updater
[^e-why]: Electron “Why Electron”官方体积口径：https://www.electronjs.org/docs/latest/why-electron
[^t-arch]: Tauri Architecture：https://v2.tauri.app/concept/architecture/
[^t-start]: Tauri “What is Tauri?”（最小应用可小于 600 KB）：https://v2.tauri.app/start/
[^t-webview]: Tauri Webview Versions：https://v2.tauri.app/reference/webview-versions/ ；Tauri Prerequisites：https://v2.tauri.app/start/prerequisites/ ；Microsoft WebView2 支持矩阵：https://learn.microsoft.com/en-us/microsoft-edge/webview2/
[^t-sidecar]: Tauri Node.js as a sidecar：https://v2.tauri.app/learn/sidecar-nodejs/
[^t-capabilities]: Tauri Capabilities：https://v2.tauri.app/security/capabilities/
[^t-updater]: Tauri Updater：https://v2.tauri.app/plugin/updater/
[^flutter]: Flutter Desktop 支持：https://docs.flutter.dev/platform-integration/desktop ；稳定版 3.50.4 来自官方 releases_windows.json（2026-12-21）。
[^avalonia]: Avalonia 文档（Avalonia 12，自有 Skia 渲染与平台列表）：https://docs.avaloniaui.net/docs/welcome ；核心框架 MIT，Avalonia Pro/DevTools 等另有商业条款：https://docs.avaloniaui.net/tools/faq
[^compose]: Compose Multiplatform 1.13.0 发布（2026-12-01）：https://blog.jetbrains.com/kotlin/2026/12/compose-multiplatform-1-13-0/ ；兼容性与平台：https://kotlinlang.org/docs/multiplatform/compose-compatibility-and-versioning.html ；桌面 Stable 见 Kotlin Multiplatform FAQ：https://kotlinlang.org/docs/multiplatform/faq.html
[^qt-license]: Qt Licensing（商业、LGPLv3、GPLv3）：https://doc.qt.io/qt-6/licensing.html ；Qt 6.12.1 发布：https://www.qt.io/blog/qt-6.12.1-released ；平台支持矩阵：https://doc.qt.io/qt-6.12/supported-platforms.html
[^wpf]: Microsoft Learn：WPF 仅运行于 Windows：https://learn.microsoft.com/en-us/dotnet/desktop/wpf/overview/ ；.NET 11.0.1 / 10.0.16（2026-12-08）：https://dotnetcli.blob.core.windows.net/dotnet/release-metadata/releases-index.json
[^winui]: Microsoft Learn：WinUI 3 概览（推荐的新 Windows 原生桌面 UI）：https://learn.microsoft.com/en-us/windows/apps/winui/winui3/ ；Windows App SDK Stable 2.7.2（2026-12-08）：https://github.com/microsoft/WindowsAppSDK/releases/tag/v2.7.2 ；NuGet 许可原文：https://www.nuget.org/packages/Microsoft.WindowsAppSDK/2.7.2
[^swiftui]: SwiftUI 官方文档：https://developer.apple.com/documentation/swiftui ；AppKit：https://developer.apple.com/documentation/appkit
[^gtk]: GTK 官网：https://www.gtk.org/ ；GTK 源码许可 LGPL-2.1-or-later。
[^maui]: .NET MAUI 支持平台（Android、iOS、macOS via Mac Catalyst、Windows via WinUI 3；无 Linux 桌面）：https://learn.microsoft.com/en-us/dotnet/maui/supported-platforms ；版本 11.0.20：https://github.com/dotnet/maui/releases/tag/11.0.20
[^rn]: React Native for Windows 支持阶段：https://microsoft.github.io/react-native-windows/support/ ；npm `react-native-macos` 0.83.2。
[^go-gui]: Fyne：https://fyne.io/ （模块代理 v2.8.5）；Gio：https://gioui.org/ （v0.10.3）。
[^rust-gui]: Dioxus Desktop：https://docs.rs/dioxus-desktop/latest/dioxus_desktop/ ；egui：https://docs.rs/crate/egui/latest ；Slint 许可：https://slint.dev/pricing
[^python-gui]: PySide6：https://pypi.org/project/PySide6/ ；pywebview：https://pypi.org/project/pywebview/ ；Tkinter：https://docs.python.org/3/library/tkinter.html
[^pwa]: Microsoft Edge PWA 文档：https://learn.microsoft.com/en-us/microsoft-edge/progressive-web-apps/ ；安装条件：https://web.dev/articles/install-criteria
[^signing]: Apple 公证说明：https://developer.apple.com/documentation/security/notarizing-macos-software-before-distribution ；Microsoft SmartScreen 信誉：https://learn.microsoft.com/en-us/windows/apps/package-and-deploy/smartscreen-reputation ；MSIX 签名概览：https://learn.microsoft.com/en-us/windows/msix/package/signing-package-overview
[^updater-compare]: Electron autoUpdater：https://www.electronjs.org/docs/latest/api/auto-updater ；Tauri Updater：https://v2.tauri.app/plugin/updater/ ；ClickOnce：https://learn.microsoft.com/en-us/visualstudio/deployment/clickonce-security-and-deployment?view=vs-2022 ；WinUI 3 未打包应用更新限制：https://learn.microsoft.com/en-us/windows/apps/package-and-deploy/unpackage-winui-app
[^javafx]: OpenJFX 27.0.1.1 版本页：https://jdk.java.net/javafx27/ ；许可说明：https://openjdk.org/legal/gplv2+ce.html
