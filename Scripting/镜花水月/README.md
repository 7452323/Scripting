# 镜花水月

## 用途

抖音作品浏览器，支持查看用户作品与收藏，解析无水印视频、图文与动图，并提供下载、保存和分享。

## 首次使用

导入并运行脚本。
按页面提示输入或打开抖音用户、作品链接。
在作品详情中选择视频、图文或动图资源。
解析完成后保存到相册或通过系统分享。

## 注意事项

登录信息、Cookie 和作品内容可能涉及隐私及平台限制。请仅处理你有权访问和保存的内容，并留意接口变化。

## 文件结构（1.0.23 起）

| 文件 | 作用 |
|---|---|
| `shared.tsx` | **全部业务代码**（`HomeView`/`FavoritesView`/`SettingsView`/`App`、接口、选档与编码嗅探、下载…）。**无顶层副作用**，两个入口共用 |
| `index.tsx` | 独立运行入口：`Navigation.present(<App/>)` → 关闭后 `Script.exit()` |
| `home_screen_default_ui.tsx` | App 首页 Home Tab 入口：**直接渲染作品页**（收藏 / 设置 在作品页顶栏） |
| `emoji.ts` | 评论表情映射（214 个 `[名字]` → 图片 URL，离线，无需 cookie） |
| `abogus.ts` | Web 端 `a_bogus` 签名（主评论 / 详情等 web 接口用） |
| `pysign/` | App 协议签名包（作品列表等，`Python.run` 调用） |

⚠️ `index.tsx` 顶层有 `Navigation.present` + `Script.exit` 副作用——**任何文件都不要 `import ... from "./index"`**（会直接弹窗并退出实例；首页会变成「无法渲染此视图」）。要从首页入口取组件，就 `import ... from "./shared"`。

## 版本更新

### 3.13.11（2026-11-29）

- **修复**：楼中楼一直显示「暂无回复」。真因：App 端 reply 会**校验设备号是否与登录会话配套**，而 `deviceIds()` 在 Storage 没记录时会随机生成 iid/device_id → 被服务端判 `status_code=-99999`（96 字节空包），界面就当成「没有回复」。
- **优化**：楼中楼改用与 Cookie 配套的固定设备号（`iid=7683339722235938341` / `device_id=1923489864614387`，即 `pysign` 里 `Device(...)` 在用的同一台设备）；可用 Storage 键 `douyin_app_iid` / `douyin_app_device_id` 覆盖，便于换号时重新配对。

实测对照（同一 Cookie / 同一条 `reply_comment_total=10` 的评论）：

| iid / device_id | 结果 |
|---|---|
| `7683339722235938341` / `1923489864614387` | **200 / 31,262B / 9 条 / status_code=0** |
| 随机 16 位 / 19 位 | 200 / **96B / 0 条 / status_code=-99999** |
| 两者都空 | 200 / 96B / 0 条 / -99999 |

### 3.13.10（2026-11-29，全量审查）

- **修复**：`commentImages` 在 `image_list[i].url_list` **直接是数组**的形态下会丢图（`pick` 只看了 `o.url_list`）；已兼容对象与数组两种形态。单元用例从报错 → **13/13 全过**。
- **优化**：缩略图用 `thumb_url → medium_url → crop_url`，**原图只用于预览与保存**（之前缩略图直接拿 1156×1466 原图，解码后 ≈6.8MB/张）。
- **优化**：`loadRemoteImage` 缓存上限 **64 张且只缓存宽≤600 的小图**；加载失败记入 60s 冷却，不会每渲染一次就重发请求。
- **清理**：删除只写不读的死变量 `webCommentOk`。

审查覆盖：静态扫描 208 个顶层声明（**0 死代码**）、3 个 import、13 条纯逻辑用例（`splitRich` / `layoutRich` / `commentImages`）+ 类型诊断 0 错 + 双入口 preview 正常。

### 3.13.9（2026-11-29）

- **新增**：评论里的 `[表情]` 显示为**真图片**。内置 `emoji.ts`（214 个抖音表情名→签名 URL，来源 `cv-cat/catbus`，有效期到 2036），图片实测 `200 / image/webp`，**不需要 cookie 或 referer**。
- **新增**：评论图片（`image_list[].origin_url.url_list[0]`，1156×1466 等原图，**本身无水印**）可点击全屏预览，预览页可「保存」到相册。
- **优化**：网络图统一走 `fetch → UIImage.fromData`（带内存缓存 + 并发去重）；`Image imageUrl` 实测不出图（截图全空），不能再用。

> 两个必须记住的实现约束：
> 1. **`Text` 不能内联 `Image`**（类型只接受 string/number/boolean）→ 表情只能「按 token 分行 + HStack 混排」（汉字 1 单位 / ASCII 0.55 / 表情 1.25，每行 21 单位）。
> 2. **`preview_ui --screenshot` 只拍第一帧**，异步加载的图片永遠拍不到；验证要改成「加载结果写文件」（实测 `emoji 96x96 / 108x96 / comment 1156x1466` 全部成功）。

### 3.13.8（2026-11-29）

- **新增**：楼中楼（回复）真正可用了，改走 **App 端免签通道**：
  ```
  GET https://api5-normal-c-lq.amemv.com/aweme/v1/comment/list/reply/
    ?device_platform=iphone&aid=1128&app_name=aweme&version_code=40.4.0&version_name=40.4.0
    &device_type=iPhone17%2C3&os_version=27.0.1&channel=App%20Store
    &iid=7683339722235938341&device_id=1923489864614387
    &item_id=<作品id>&comment_id=<评论cid>&cursor=0&count=20&item_type=0
  Headers: User-Agent: Aweme/404017 CFNetwork/3896.100.1.2.1 Darwin/27.0.0
           Cookie: <登录 cookie>
  ```
  **不需要 X-Gorgon/X-Argus/X-Ladon 等任何签名**。实测：`reply_comment_total` 为 4 / 2 / 1 的三条评论，分别返回 **4 / 2 / 1** 条回复（`status_code=0`，`has_more`/`cursor` 正常），单页 31KB。
- **修复**：楼中楼展开为空。
- **优化**：取不到回复时显示「暂无回复」，并允许重新展开重试。

> 为何主评论与回复要走两条不同的路：web 端主评论 `/aweme/v1/web/comment/list/` 正常（64KB / 20 条 / 可翻页），但它和 web 端 reply 接口在本机会话下 **reply 恒为 200 + 0 字节**（页面自己在 WKWebView 里发也一样，已穷尽签名、票据、指纹自洽、参数、多作品）；而 App 端恰好相反——主评论为空、**子评论正常**。所以：评论走 web，回复走 App。

### 3.13.7（2026-11-29）

- **新增**：`ticketguard.ts` —— 抖音风控票据 `bd-ticket-guard-client-data` 的纯算法实现：材料取页面 localStorage 的 `security-sdk/*`（`ticket` / `ts_sign` / `ecdh_key` / 公钥），`req_sign = base64(HMAC-SHA256(key, "ticket=…&path=…&timestamp=…"))`，一键产出六个请求头。已自检：6 个头发齐、payload 为 `ts_sign / req_content / req_sign / timestamp`。
- **优化**：楼中楼请求改为完全照页面真实请求复刻（host `www-hj.douyin.com`、`item_id/comment_id/cut_version=1/pc_libra_divert=Mac/support_h265=0/support_dash=0`，有票据材料时带六件套）。
- **修复**：楼中楼同一作品只请求一次，不再重复空等。

> 本轮补充证据（2026-11-29）：从 WebView 里抓到页面真实 reply URL（含 `webid` / `uid` / 真 `msToken` / `a_bogus`）→ **页面自己发出的请求也是 `200 + 0 字节`** → 把那条 URL 原样重放（一字不改）仍为 `200 + 0` → 加票据头、`count=20` 全部为空。同时 `/aweme/v1/web/user/profile/self/` 返回 21KB，证明 cookie 登录态有效。⇒ 排除签名、参数、票据、登录态；剩余差异只能是环境层（浏览器指纹 / 出口）。算法链路已完整保留，环境一日放开即自动生效。

### 3.13.6（2026-11-29）

- **修复**：楼中楼展开后白等——同一个作品只请求一次，拿不到立即给结果（按作品记住，不重复试）。
- **优化**：回复文案改为如实说明「抖音网页端不下发这些回复」，不再让人以为是网络问题。

> 楼中楼取证结论（2026-11-29，可复现）：`/aweme/v1/web/comment/list/reply/` 在本机会话下恒为 **200 + 0 字节**。已排除：web 签名（`a_bogus` + `x-secsdk-web-signature` + 完整浏览器头）、纯 `a_bogus`、无签名、POST（403）、`/reply/v2/`（404）、iesdouyin v2（sc=1）、App 协议 + X-Gorgon（0 字节）、参数矩阵（`item_id`/`aweme_id`/`count` 10·20·50/`item_type` 0·1/`cursor` 空/`www-hj` 域名）、补 `ttwid`、换成 `reply_comment_total=148` 的真实 cid。**决定性证据**：注入 69 条完整 Cookie（含页面新签发的 `bd-ticket-guard-*`）后让页面自己点「展开 N 条回复」，页面发出的 XHR 全部 200 + 0 字节；主评论列表 `reply_comment` 恒为 null、`reply_id` 恒为 0。

### 3.13.5（2026-11-29）

- **新增**：评论支持展开楼中楼——有回复的评论显示「展开 N 条回复」，展开后缩进展示回复（昵称/正文/时间/IP/赞）并支持「加载更多回复」。
- **优化**：回复拿不到时明确提示「服务端未提供回复内容」，不再点了没反应；请求结果按评论缓存，不重复拉。

### 3.13.4（2026-11-29）

- **新增**：评论可加载全部——登录 Cookie + `a_bogus` 的网页接口（`douyin.com/aweme/v1/web/comment/list/`），单页 20 条、`has_more`/`cursor` 真分页（实测 total 4026）。
- **修复**：评论只显示 10 条、「加载更多」重复拉同一批（免签 v2 的 cursor 无效）。
- **优化**：拿不到完整评论时自动退回热门 10 条，不阻塞面板；不再有“去抖音”之类的跳转。

### 3.13.3（2026-11-29）

- **新增**：登录状态下评论改走签名通道（与作品列表同一条路：App 端 `/aweme/v1/comment/list/` + X-Gorgon 全套 + 你的 Cookie），可加载全部评论并翻页。
- **修复**：评论面板「加载更多」会重复拉同一批（免签 v2 接口的 cursor 实际无效）。
- **优化**：评论全部在脚本内加载，不跳转外部 App。

### 3.13.2（2026-11-29）

- **优化**：删除旧分享面板链路（`shareVideo` / `ShareProgressView` / `ExportStepIndicator` / `EXPORT_STEPS`，约 250 行）。分享走「复制链接」，下载走内联百分比进度，这两条路径不受影响。
- **优化**：删除未被调用的 WebView 取列表兜底 `fetchViaWebView`（59 行）。免签取列表仍走 `fetchUserPostsViaSharePage`，签名仍走 pysign。

### 3.13.1（2026-11-29）

- **优化**：清理无用代码（未用 import / 常量 / `chunkItems` / `saveFavorites`）与遗留测试文件 `test_min.tsx`。
- **优化**：注释与文档同步到收藏页现状（入口注释、README 文件结构表）。

### 3.13（2026-11-29）

- **新增**：历史页改为收藏页，收藏的作品直接以卡片展示（按收藏时间排序、可搜索式浏览、支持取消收藏）。
- **优化**：收藏改为保存整条作品（不再只存 id），封面/标题/时长不用二次请求。
- **优化**：不再记录观看历史；iCloud 只同步已保存的用户（sync schema 2，旧文件里的 history 字段忽略）。

### 3.12（2026-11-29）

- **优化**：切 Tab 不再重建页面（改用激活总线，页面元素引用不再变化），只走原生切换。
- **优化**：卡片自带的操作菜单改为整页一个对话框，每屏少上百个节点。
- **优化**：设置页进入时的 iCloud 同步与扫盘延后执行并加节流，不再卡住切换动画。
- **优化**：历史页分组下标从 O(n²) 改为一次遍历。

### 3.11（2026-11-17）

- **修复**：长按菜单在列表里命中整页，回退为卡片自管菜单，并修复长按松手误触发打开。

### 3.10（2026-11-17）

- **修复**：作品页/历史页长按菜单改用系统 contextMenu，位置跟随按压点、不再无限乱跳。

### 3.9（2026-11-15）

- **修复**：图文作品卡片底部不再显示时长标签（之前时长/图片数/点赞三个标签挤在一起显示不全）。

### 3.8（2026-11-15）

- **优化**：下载改为按钮内圆形百分比进度，完成后提示下载完成（不再跳转日志界面）。

### 3.7（2026-11-15）

- **优化**：图文作品播放页按钮与视频一致，右侧操作栏直接保存当前页。
- **优化**：移除播放页截帧按钮。

### 3.6.3（2026-11-15）

- **修复**：截帧改用独立解码的 extractFrame，不再依赖当前显示帧，真机验证能存出画面。

### 3.6.2（2026-11-15）

- **修复**：截帧报「Timer requires its active script」错误，改掉截图超时写法并先暂停再取帧。

### 3.6.1（2026-11-15）

- **修复**：播放中途网络中断（Input/output error）自动暂停，现自动重连并续播。

### 3.6（2026-11-15）

- **新增**：播放页支持上下滑切换作品，滑到底自动加载下一页。
- **新增**：评论面板，可直接看作品评论并分页加载。
- **新增**：心形按钮收藏作品到本地（抖音点赞需要登录态，当前 Cookie 没有）。
- **修复**：截帧存相册（先取原生帧，拿不到再解码一帧兑底）。
- **优化**：播放页改为全屏呈现，下拉不再误关，右上角 ✕ 关闭。
- **优化**：图文作品的页码与导出按钮不再被底部文案遮住。

### 3.5（2026-11-15）

- **新增**：播放页右侧操作栏（点赞 / 评论 / 链接 / 保存 / 缓存 / 截帧）。
- **新增**：播放页支持画中画，可边看边刷列表。
- **新增**：播放页可一键截取当前画面存相册。
- **新增**：单击暂停 / 长按 2 倍速 / 点进度线跳转。
- **优化**：播放内核换成新播放器，直链过期自动换地址重试。

### 3.4（2026-11-15）

- **新增**：历史页可按「全部 / 视频 / 图文」筛选。
- **优化**：设置页去掉顶部应用信息卡。

### 3.3（2026-11-14）

- **优化**：作品卡片时长与点赞改为一行小字，不再被挤成省略号。

### 3.2（2026-11-14）

- **新增**：历史页按「今天 / 昨天 / N 天前 / 具体日期」分组。

### 3.1（2026-11-14）

- **新增**：播放页左上角显示作者头像、昵称与作品标题。

### 3.0（2026-11-14）

- **优化**：历史页改用「…」按钮删除，与作品页交互一致。
- **优化**：设置页顶部新增应用信息卡。

### 2.9（2026-11-14）

- **新增**：每张作品标题右侧的「…」按钮，点它直接弹操作菜单。

### 2.8（2026-11-14）

- **新增**：长按作品弹出操作菜单（复制链接 / 打开）。
- **新增**：设置页顶部显示应用信息卡。

### 2.7（2026-11-14）

- **优化**：历史页卡片与作品页统一，去白底、标题改一行。

### 2.6（2026-11-14）

- **修复**：长按依旧作用于整页，现改为只作用于单张封面。
- **优化**：长按封面直接复制作品链接，并在页内提示。

### 2.5（2026-11-14）

- **修复**：长按作品会弹出整页菜单，现在只作用于单张封面。

### 2.4（2026-11-14）

- **新增**：作品卡片长按弹出菜单，可复制链接或直接打开。
- **优化**：作品页去掉顶部资料卡，回到纯列表。

### 2.3（2026-11-14）

- **新增**：作品页顶部加头像与「作品 / 粉丝 / 获赞」资料卡。
- **优化**：切换抖音号后资料数字跟着更新。

### 2.2（2026-11-14）

- **新增**：作品页支持下拉刷新。
- **新增**：加载时显示骨架占位，不再是空白 + 转圈等 4 秒。
- **优化**：作品卡片去掉白底，封面圆角通栏，时长与点赞叠在封面上，标题改一行——列表看起来像视频 App 而不是文件管理器。
- **优化**：历史记录与设置收进右上角菜单，工具栏只留刷新与头像。

### 2.1（2026-11-05）

- **修复**：设置页「立即同步」「一键清理」去掉背景底色，改成 `buttonStyle="borderless"` 纯文字按钮（与「获取 Cookie」一致）。
- **修复**：「已同步」与「视频缓存」两行文字上下对齐——两行结构统一为「图标 + `VStack(spacing:2, leading)` 两行文字 + `Spacer()` + 右侧按钮」，行内 `padding={{ vertical: 6 }}`，内层 `VStack` 不再加 `frame={{ maxWidth: "infinity" }}`。
- **修复**：作品页「加载更多」连续点击重复请求——`loadMoreRef` 在同一帧内上锁，`finally` 里解锁。
- **优化**：`openVideo` 在 `_openingVideo` 之外再加 **700ms 时间窗节流**（`Navigation.present` 可能立刻 resolve，锁一放开连点就会弹两个）。

### 2.0（2026-11-05）

本次把播放与缓存这一轮改动收成一个大版本。

- **播放页**：回到 `AVPlayer` + `VideoPlayer`（系统控件、可下拉关闭）；右下角只有「缓存 / 下载」两个裸白图标。
- **离线缓存**：`AppGroup/dy-video-cache/{aweme_id}.mp4`；命中直接 `setSource(本地路径)`，断网可播，且跳过直链探活。
- **设置**：「增强」分区 = iCloud 同步 + 视频缓存（个数/占用 + 一键清理）。
- **弹窗**：版本更新弹窗**没有任何按钮**（用户定稿，下滑关闭）；仅首次使用给「开始使用」。

### 1.0.60（2026-11-05）

设置页的 `iCloud 同步` 分区改名为 **`增强`**，里面放两样东西：iCloud 同步（原样）+ **一键清理视频缓存**。

- 缓存行：`CacheClearRow` 组件（图标 + 「视频缓存」+ 占用 `N 个视频 · 128.0M` + 右侧「一键清理」）。
- 占用统计与清盘都放在 **`useEffect([isActive])`** 里（和 iCloud 同步一起），**渲染时不扫盘**。
- 没缓存时按钮自动 `disabled`（置灰）；清理后立即刷新占用并提示「已清理 N 个视频」，2.5s 后消失。
- 真机实测（3.3.0/45）：造 2 个文件 → `videoCacheStats()` 返回 `{files:2, bytes:3000}` → `clearVideoCache()` 返回 2 → 再统计 `{files:0, bytes:0}`。
- 排版坑：内层 `VStack` 不要写 `frame={{ maxWidth: "infinity" }}`（会被居中）→ 只靠 `Spacer()` 把按钮推到右边。

### 1.0.59（2026-11-05）—— 播放页回退

**结论：`VideoPlaybackController` 不适合这个页面，已整体回退到 1.0.56 的 `AVPlayer` + `VideoPlayer`。**

实测两个硬问题：

1. **下拉关不掉**：`VideoPlaybackView` 的 `gestures: true` 自己吃掉了竖向拖动手势（那是它的音量/亮度），sheet 的交互式下滑关闭收不到 → 用户侧就是「卡在全屏出不去」。
2. **观感**：`VideoPlaybackControls` 是一整块控件（蓝条 + 一行刻度小点 + 设置菜单），叠在竖屏视频上很难看；自绘 Slider 也跑不掉那排刻度点，而且 `minValueLabel/maxValueLabel` 必须给 `styledText`。

结论对下次很重要：**短视频页面用系统 AVKit 控件（点一下出现、自己会收）最好，别拿新播放器去换。**

**缓存保留，改成自己的文件缓存**（不依赖新播放器）：

- 目录：`FileManager.appGroupDocumentsDirectory + "/dy-video-cache"`，文件名 `{aweme_id}.mp4`。
- 打开视频：`cachedVideoPath(video)` 命中就 `p.setSource(本地路径)`（不碰网络、断网也能播），未命中才走原直链。
- 已缓存时 `openVideo` **跳过直链探活与 detail 重取**（本地文件不受 2–4h 过期影响）。
- 右下角两个裸字图标：缓存（`internaldrive` / 填充表示已缓存，再点删除）、下载到相册。缓存中显示百分比。

### 1.0.58（2026-11-05）

补上 1.0.57 丢掉的两件事：**播放控件** 与 **离线缓存**。

**播放控件**（直接用官方的 `VideoPlaybackControls`，`language: "zh"`）：

- 进度滑杆、播放/暂停、±10 秒、时长显示，以及「设置」里的倍速 / 音轨 / 字幕菜单。
- 我们自己新增的一行白字图标：**缓存**（`arrow.down.circle`，已缓存则实心）、**下载到相册**、**画中画**。
- 不再自绘 Slider：实测自绘版会带一圈勾选刻度点（Slider 的 `step`），且 `minValueLabel/maxValueLabel` 必需 `styledText`，得不偿失。

**离线缓存**（`VideoPlaybackCache`，真机实测）：

| 项目 | 实测结果 |
|---|---|
| `open({identifier:"douyin-media", maximumBytes:2GiB, maximumEntryBytes:512MiB})` | 成功 |
| `prepare(直链, {headers})` | **2955ms / 1,446,270 字节** |
| `resolve(同一 URL+headers)` | 命中同一 key（`a0b648c1…`） |
| `getEntries()` | 1 条 |

- 打开视频时**先 `resolve` 缓存**，命中就播本地文件（不碰网络，断网也能看）；未命中再走 `backend: "native"` 在线播。
- 控件栏「缓存」按钮：未缓存 → `prepare` 下载整段；已缓存 → `remove`（**正在播放时返回 false**，提示「退出后再移除」）。
- 容量上限写死（identifier 与容量必须成对一致，改了会 open 报错）。

### 1.0.57（2026-11-05）

视频播放页从 `AVPlayer` + `VideoPlayer`（AVKit 原生控件条）换成 Scripting 3.3 的 **`VideoPlaybackController` + `VideoPlaybackView`**。

**真机实测（3.3.0 build 45 / iOS 27.0.1，用历史记录里的真实作品）：**

| 项目 | 结果 |
|---|---|
| 打开耗时 | **885ms**（`open()` → ready） |
| 后端 | `backend: "native"`（带 Referer/UA 头也走 native） |
| 识别 | `mp4` / **hevc 1080×1920 30fps** / `hardwareAccelerated: true` |
| 播放 | `play()` 成功，1.8s 后 `position=1.68`、`state=playing` |
| 画中画 | `supported: true`（`possible` 要画面挂载后才变 true） |
| `MediaProbe.inspect(直链)` | **不带 headers 也能读**（2.3s，拿到 2 条轨道） |

**几条硬约束（查文档 + 实测）：**

- `backend: "system"` **明确拒绝自定义 headers**，而抖音 CDN 有 Referer 白名单 ⇒ 只能 `native`。
- `VideoPlaybackView` **本身没有任何控件条**，交互全靠 `gestures: true`（单击播放/暂停、双击左右半屏 ±10s、横滑 seek、竖滑音量/亮度、长按 2×、捏合缩放）。
- 原生媒体播完不会自己循环：`on("ended")` 里要 `seek(0)` 再 `play()`。
- `backgroundAudioEnabled` 默认 `false`，退后台自动停（这正是我们要的）；要边听边干别的才显式打开。
- 任何一步失败（机型不支持 / 后端不认 / 解码失败）都**自动退回旧的 AVPlayer 实现**，不会开不了视频。
- 图文作品仍然走旧实现（横滑 + 动图播放与视频播放器无关）。

### 1.0.56（2026-11-03）

**「打开要等很久才出作品」+「只加载到几十条就停」的真因，三条都是实测的：**

1. **每页 30 条会被服务端吊死。** 同一账号、同一秒、只改 `count`：

   | count | 结果 |
   |---|---|
   | 20 | 每次 3.3–4.2s、~1.68MB，连续三页都能过 |
   | 25 | read timeout（实测 65s 才抛） |
   | 30 | read timeout（22s / 104s 都见过） |

   `urllib` 的 `timeout` 只管「单次读」，服务端慢慢吐时总时长能拖到 100s+ →
   一页卡住就把 `Python.run` 串行队列堵死 → 首屏白等 + 后台 5 次失败后彻底放弃（停在几十条）。
   ⇒ 页大小固定 20；`call()` 改**分块读 + 墙钟预算 20s**，超了立刻抛。

2. **每个 App 进程的第一次 `Python.run` 经常丢 stdout。** 回来的是运行时自己的一行
   `Transpile JSContext released`（28B，没有 JSON）→ 白跑一次 4–8 秒。
   ⇒ 开跑前先发一个 82ms 的空跑（`ensurePythonWarm`）+ 传输级失败自动重试一次。

3. **作品总数不要用 `/aweme/v1/user/`。** 那个接口经常吊死（8s 读超时），还把首屏拖慢 2s。
   ⇒ 改用免签的 `iesdouyin` `user/info`（实测 2s，`aweme_count=57`），TS fetch，不占 Python 队列。

另外：首屏快照原来只存 90 条（`slice(0, 90)`）→ 快照永远「不完整」→ 每次启动都从头拉一遍。
现在存到 400 条，并且快照里存的是**「最后成功那一页的请求游标」**（`resumeCursor`），
续拉时最多重拉一页（去重无害），再也不会因为「游标越界 → 空页 → 判到底」卡死。

后台节奏也从「一页 + 3.5s 间隔」放宽到「一页 + 0.9s」（实测连续三页无间隔也能全过）。

实测：57 条账号从头拉到尾 **13.1s**（3 页，首屏 4.1s）；修复前三页里必有一页失败。

### 1.0.55（2026-11-03）

**切换用户后作品串号（A 的作品混进 B）。** 是我 1.0.54 自己引入的：

```ts
// 1.0.54 为了“刷新时不从 90 倒退到 30”加的合并
const prev = worksCache.videos       // ← 切号时这里还是上一个用户的列表
if (prev.length > result.videos.length) {
  worksCache.videos = result.videos.concat(prev.filter(...))
}
```

切号分支只清了界面（`setVideos([])`），**没清 `worksCache.videos`** → 新用户首屏 30 条 + 旧用户 90 条 = 120 条。

修三处：

1. 切号分支同时 `worksCache.videos = []` / `cursor = 0` / `hasMore = false`。
2. 合并前加 `sameUserNow = worksCache.uid === targetUid`，**跨用户一律不合并**（双保险）。
3. 后台循环拿到数据后补一次 `if (token !== bgPullToken) return`：
   切号发生在 `await` 期间时，旧循环醒来后原本会把旧用户的页 merge 进新列表。

### 1.0.54（2026-11-03）

**“只加载到 90 条就显示接口没有更多”的真正根因（已定位）。**

不是接口上限，也不是后台提前 break，而是**被污染的跨进程快照**：

```
douyin_last_list = { n: 90, hasMore: false, cursor: 1687680431000 }
```

后台日志（新加的 `douyin_bg_log`）直接打出了证据：

```
ok cur=1687680431000 返回0 新增0 合计90/219 more=0 next=0
```

那个 cursor 是**上次已经跑到末尾的游标**：从它请求永远只能拿到空页 → 3 次后判到底 → 底层保留
`hasMore:false` → 下次启动又恢复这个坏状态 → 循环。

修了四处：

1. **不信快照里的 `hasMore=false`**：只要 `条数 < 总数`，就当还有更多。
2. **不信“明显不全”时的快照游标**：`条数 < 总数 90%` → 游标归 0 从头补；≥90% 才继续用旧游标。
3. **后台翻页改成一页一次 + 间隔 2.5s**（batch=2 在同进程紧接首屏时容易被服务端提前收口），
   失败重试 5 次、退避 3/6/9/12/15s。
4. **服务端说“没有更多”时不立刻当真**：用同一游标重试，**连续 3 次**都是这样才判到底。

另：`doLoadVideos` 的 reset 分支不再直接用首页 30 条覆盖旧列表（会把 90 条“倒退”成 30），
而是以新结果为基础、把旧列表多出来的条目接在后面，交给后台追平。

后台轨迹现在写进 `Storage` 的 `douyin_bg_log`（最近 40 行），出问题直接读，不用再猜。

### 1.0.53（2026-11-03）

**把“加载不完全”实验到底了。** 用分批续拉（每批 1 页、cursor 落盘）把一个 219 条的账号跑完：

```
call#1 返回30 合计 30/219 more=1
call#2 返回29 合计 59/219 more=1
call#3 返回30 合计 89/219 more=1
call#4 返回30 合计119/219 more=1
call#5 返回28 合计147/219 more=1
call#6 返回28 合计175/219 more=1
call#7 返回28 合计203/219 more=1
call#8 返回11 合计214/219 more=0   ← 服务端自己说没了
```

⇒ **214 就是接口上限**，差 5 条不是我们提前 `break`，也不是分页失败。全部 8 次调用成功、
最后一批只给 11 条并把 `has_more` 置 0。

所以改两处：

1. 底部文案删掉「差的 N 条可能是私密 / 图文笔记」那段推测（用户已经因为这个炸过两次），改为：

```
已加载 214 条 · 接口没有更多
账号显示 219 条，接口只返回到这里
```

2. **差额 ≤ max(3, 3%) 直接当已加载全部**，不再提示。214/219 这种差 5 条的情况会直接显示
   「已加载全部 214 条」，不再为几条骚扰用户。

### 1.0.52（2026-11-03）

播放器全文档回查（VideoPlayer / AVPlayer / MediaPlayer / SharedAudioSession / VideoPictureInPicture /
AVMetadataItem / VideoEditor / Sample Buffer），只落地了四个不改变现有结构的点：

| 项 | API | 说明 |
|---|---|---|
| 锁屏/控制中心 | `MediaPlayer.nowPlayingInfo` + `setAvailableCommands(["play","pause"])` + `commandHandler` | 显示作品文案与作者，可直接暂停/继续；退出时置 `null` |
| 短视频循环 | `AVPlayer.numberOfLoops = -1` | 与抖音 App 行为一致 |
| 缓冲提示 | `AVPlayer.onTimeControlStatusChanged` | `waitingToPlayAtSpecifiedRate` → 叠一个「缓冲中」胶囊（`allowsHitTesting={false}`，不抢 AVKit 触摸） |
| 中断恢复 | `SharedAudioSession.addInterruptionListener` | 只处理 `ended` → 继续播 |

真机探针（全可调用）：`nowPlaying set ok` / `commands ok` / `nowPlaying cleared` /
`numberOfLoops ok=-1` / `tcs handler ok` / `interruptionListener=ok`。

**注意**：`nowPlayingInfo` 是 **只写**，读回来拿不到 title（返回 undefined）——不要指望用它做状态回读。
`mediaType` 不是自由字符串（写 `"video"` 会报类型错），不设即可。

**没做的**（要么不适用要么成本高）：

- `AVPlayerView` / `VideoPictureInPictureController`：需显式 `renderingMode="layer"` 并自己绘图/控控件，
  现有 `VideoPlayer` 已够用，换过去风险大于收益。
- `AVMetadataItem`：只是元数据（标题/时长），当前 UI 不需要。
- `VideoEditor` / `AVAsset Reader·Writer` / `Sample Buffer Playback`：本地转码/逐帧播放，短视频场景用不上。
- 播放速度：控件位置已经很挤（右下角），且短视频用得少。
- 断点续播：短视频时长短，价值低，还要为每条存进度。

### 1.0.51（2026-11-02）

**新增 iCloud 同步**（设置页），同时**去掉诊断页**。

### 为什么不用 CloudSharedData

官方那个 `CloudSharedData` 要求先在“设置 → iCloud 共享数据”里手动建个 store、拿 UUID 填进脚本，
对“打开开关就该能同步”来说太重。改用 **iCloud Drive 上的单文件**：

```
< iCloudDocumentsDirectory >/JingHuaShuiYue/sync.json
```

`FileManager.isiCloudEnabled` 真机实测为 true，读写正常。

### 同步内容

| 项 | 是否同步 | 说明 |
|---|---|---|
| 已保存用户 | ✅ | 按 `id` 字段级合并 |
| 观看历史 | ✅ | 按 `aweme_id` 去重，按时间降序，上限 500 |
| 当前用户 | ❌ | 各设备各自选 |
| Cookie | ❌ | 敏感，且多设备登录态互相干扰 |

### 合并规则（关键）

**双向合并，两个方向都写**：读云端 → 合并 → 写本地 Storage → 写回云端。
所以不会出现“A 设备把 B 设备新增的条目覆盖掉”。

- 用户：空字段让位；`totalFavorited/followingCount/followerCount` 取大；`savedAt` 取早（保留“首次添加”时间）
- 历史：同 `aweme_id` 取 `viewed_at` 更新的那条

单测（纯函数）实测：`[A(昵称), B(空)] × [A(空), B(昵称+粉丝12), C(新)]` →
3 个用户，A 保留昵称且 `savedAt=100`、`fans=9`，B 补全昵称且 `fans=12`，C 新增；
历史 `[1(旧),2] × [1(新),3]` → `3,1,2` 且 id=1 取新的那条。

### 触发时机

- 打开设置页：先合并一次（状态栏直接显示“已同步 · 40 个用户 / 96 条历史”）
- 保存/删除用户、新增/清空历史：2.5s 防抖后推一次
- 「立即同步」按钮：手动

真机验证：`sync.json` 已生成 **155546 B**，设置页显示“已同步 40 个用户 / 96 条历史 · 23:39”。

### 去掉诊断

诊断页（登录态/签名器/列表/直链四项）对日常使用是噪音，且它本身会触发一次 Python 签名 + 直链探活。
→ 删除 `DiagnosticsView` 整个组件（约 200 行）、设置页入口、首页报错提示里的入口。
以后真需要排障，看 README 里同名的历史记录即可。

### 1.0.50（2026-11-02）

三个体验问题，一个根因一类修法：

**① 顶部冒出「分页只走签名通道」**

那是我 1.0.47 写的 `throw new Error("分页只走签名通道")`，被 `doLoadVideos` 的 catch 直接
`setError(err.message)` 弹到顶栏了。分页失败是**内部状态**（后台会自己重试），不该让用户看到。
→ signerOnly 抛的错误打 `silent` 标记，catch 里过滤。

**② 作品不再继续出（卡在 30 条）**

旧后台逻辑：失败→重试 1 次→仍失败就 `break`；空页直接判“到底”。
于是只要碰上一次限流/超时，列表就永久停在首屏那 30 条。
→ 改成：失败**退避重试 3 次**（4s / 8s / 12s）；空页给一次机会（连续两次空页、或
游标没前进才停）；批数上限 20 批（≈1200 条）。

**③ 每次打开等好久**

根因：首屏必须走 Python 签名，而 Python **冷启动固定 3.5–6s**；内存 listCache 只管同一次
进程，App 重开后它空了 → 每次都要白等。
→ 新增**跨进程首屏快照**（Storage `douyin_last_list`，存当前用户前 90 条 + 游标 + 昵称头像，
绑 Cookie 指纹）：

```
HomeView 初始化  → 读快照 → 直接上屏（loading 不做，不闪空）
后台             → doLoadVideos(true) 静默刷新（同号不清屏、不盖旧内容）
```

实测快照：37365 B，30 条，`has_more=true`，`total=323`，置顶在首条。
Storage 写入上限已验证（97 KB / 289 KB 均可写读，所以 37 KB 没问题）。

### 1.0.49（2026-11-02）

全量审查 + 功能测试后的一轮。

**改：**

1. 签名器支持**一次 Python 进程连拉 N 页**（`fetchUserPostsViaSigner(secUid, cursor, batchPages)`）：
   Python 冷启动固定 3.5"4s，逐页调的话 323 条要 11 次启动 ≈ 40s；
   后台改用 `batch: 2` → 6 批 ≈ 30s，且单次任务 5s 不会让前台等太久（batch 取 3 是 7s，太长）。
2. 解析改为**先合并再去重**（按 `aweme_id`）：批量返回的多页可能重叠，也可能与已加载的重复。
3. **部分页失败不再全寿**：以前 `parsed.err` 一出现就抛错（连已拉到的页一起丢），
   现在只有 `pages` 为空才抛。
4. 删掉 footer 里永不命中的 `lastPartialError` 分支（那个变量已无人写入）。

**实测（审查中跑的真机数据）：**

| 项 | 结果 |
|---|---|
| 列表首页 | 30 条 / `has_more=true` / `total=323` / 置顶 `is_top=1` 在第 1 条 |
| 第 2 页 | 30 条 / `has_more=true` / **与第 1 页重复 0 条** |
| 移动端 detail | 1182ms，73227 B，`aweme_detail` 有，`play_addr` 4 个 url |
| 直链探活 | 1120ms，**HTTP 206** |
| 登录态 | `status_code=0` |
| 诊断页四项 | 全绿/黄正常（登录态/签名器 5+6 头/列表 30·323/直链 206） |
| 设置页 / 历史页 / 首页 | 截图正常（昵称·抖音号·数据·Cookie 已登录） |

**未能验证：** a_bogus 与 Python 版字对字对比——两边都含时间戳/随机因子（每次输出不同），
且当初那 4 条 golden 向量文件已不在仓库里。TS 侧输出长度/结构一致（164 字符、中段相同）。

### 1.0.48（2026-11-02）

全量审查后的一轮细节/流畅度优化：

| 项 | 之前 | 现在 |
|---|---|---|
| 后台补页刷新 | 每页 `setVideos` → 326 条时连续 11 次全列表重建 | **每 3 页推一次 UI**（其余只改 `worksCache`），结束/到底立即推 |
| 播放地址探活 | 每次点开都发 1 字节 Range | **可用结果缓存 10 分钟**（失败不缓存，保证能恢复） |
| 签名设备画像 | `make_seed_device()` 里 `device_type/os_version/app_version/openudid/cdid` 每次 `random.choice` → **同一个 Cookie 下每页签名都像换了台手机** | 固定为 `iPhone17,3 / 27.0.1 / 40.4.0 / App Store / os=14` + 固定 openudid/cdid/clientudid（与 UA 一致） |
| 快照昵称 | 命中旧快照时直接用它（可能是被污染的空白） | 空则回退到已保存资料 |
| 后台 finally | 无条件 `flushUI` | 只有 token 仍有效才推（避免切号后把旧状态盖上去） |
| 缓存命中 | 后台进度显示 0 | 同 `setBgLoaded(snap.videos.length)` |

实测（固定设备后）：首页 30 条 / `has_more=true` / `total=326`，签名照常被接受。

### 1.0.47（2026-11-02）

**只拿到 30 条却提示「差的 125 条都是私密作品」。**

实测先行（同一账号「七以齐」，155 条）：

| 请求 | 结果 |
|---|---|
| 首页（cursor=0） | 30 条，`has_more=true`，`total=155`，cursor=1792203707000 |
| 第 2 页（cursor=上一页的） | **30 条，`has_more=true`** —— 分页接口本身完全正常 |

⇒ 问题不在分页，而在**后台那次第 2 页请求失败了**：
旧逻辑会继续走完整回退链 → ②免签（空）→ ③**分享页**。
分享页只支持首页、且写死 `hasMore:false`，于是：

```ts
worksCache.hasMore = r.hasMore === true   // → false
```

底部从「加载中」变成 `listShort`：「已显示 30 / 共 155，差的 125 条不会出现在列表里…」。
**报文完全误报**：既不是私密作品，也不是笔记。

修法：

1. `fetchUserPostsOnce` 新增 `signerOnly`：**cursor>0（翻页 / 后台续拉）只允许签名通道**，
   失败就抛错，绝不回退到分享页（首页不受影响，仍然允许回退）
2. 后台循环失败后 `sleep(1500)` **重试一次**，仍失败才停 —— 并**保留 `hasMore=true`**，
   底部回去显示「加载更多」而不是谎报“全是私密”
3. 手动点「加载更多」也走 `signerOnly`，同样不会污染

### 1.0.46（2026-11-02）

**偶发丢昵称/头像 + 底部一直挂「加载更多」。**

真因：**分享页回退通道（`fetchUserPostsViaSharePage`）构造的条目 `author_nickname` / `author_avatar` 全是空串**，
而 `doLoadVideos` 拿到结果后无条件用第一条的 author 去覆盖：

```ts
const info = { nickname: first.author_nickname, avatar: first.author_avatar }  // 空值！
worksCache.userInfo = info           // → 标题变「抖音作品」
setUserInfo(info)                    // → 头像消失
saveUser({ ...existing, nickname: info.nickname, avatar: info.avatar })  // → 已保存用户变「未命名」
```

所以它只在**走了分享页时**发生，看起来就是“间歇性”。

修法：

1. **空值不覆盖**：`doLoadVideos` 里合并时会依次回退到 `worksCache.userInfo → 已保存用户`；
   `saveUser()` 自身也加了保护（`nickname/avatar/shortId/ipLocation` 为空就保留旧值）。
2. **自动回填**：昵称/头像都为空时，用免签资料接口 `fetchUserProfile` 补一次；
   设置页打开时也会对“缺昵称/头像”的已保存用户各补一次（最多 2 个）。
3. **冷启动兜底**：`userInfo` 初始值改为取已保存资料，标题不再先闪「抖音作品」。
4. **底部「加载更多」**：点一次就直接转后台一路补完；后台拉到的页为空时把 `hasMore=false`
   （服务端明明说还有、却给空页 —— 否则底部永远挂着按钮）。

### 1.0.45（2026-11-01）

- **新增**：设置页「当前用户」里的**抖音号可点击复制**（`Pasteboard.setString` 全局 API，
  复制后图标变绿勾 + 「已复制」，1.5s 自动复位；`contentShape="rect"` 护住点击热区）。
- **优化**：Cookie 状态行只显示「已登录」，不再拼昵称 —— 窄容器里会被截成省略号。

### 1.0.44（2026-11-01）

**已登录却提示「重新登录后即可看到」。**

关键事实（之前写错的地方）：`aweme_count` 是**作者主页显示的总数**，它包含作者自己设为
「仅自己可见 / 朋友可见」的作品 —— **只要你不是作者本人，登录了自己也照样看不到**。
另外图文笔记（`aweme_type=2`）移动端列表接口不返回。

所以「已显示 55 / 共 56」时的差异**不代表登录失效**，旧文案却在让人去重新登录。

改法：

- 去掉「重新登录」按钮与“登录后即可看到”的断言
- 改成中性事实说明：差的 N 条不会出现在列表里，
  **可能是作者私密作品（只有作者本人能看到），也可能是图文笔记**；图标改成灰色 info
- 只在 `totalCount > videos.length` 时出现，拿全了就不显示

### 1.0.43（2026-11-01）

**切用户后首次加载太慢。**

首屏耗时构成（本机实测）：

| 环节 | 耗时 |
|---|---|
| Python 冷启动（首次 `import sign`） | 3–4s（之后热进程 ~1s） |
| `aweme/post` 请求本身 | ~1.2s |
| 旧版「小号自动续拉 2 页」 | **+3–5s** |
| `needTotal` 的 `aweme/v1/user/` | 0.3–2s |

两处改：

1. **首屏只拉一页**：以前 `fetchUserPosts` 在「条目 < 20 且 has_more」时会同步再拉 2 页
   （小号/新号必命中），直接多等 3–5 秒。现在剩下的页交给 `pullRestInBackground`
   在后台增量补 —— 首屏先上屏，footer 显示「后台加载中… 已 N 条」。
2. **按账号的首屏快照**（内存 `Map<uid, snapshot>`，30 分钟有效、绑 Cookie 指纹）：
   切回看过的账号 → **0ms 直接上屏**，然后再静默刷新一次。

剩下的只能是 Python 冷启动（首次 3–4s），已无法再压（解释器常驻，同一会话第二次起 ~1s）。

### 1.0.42（2026-11-01）

**作品已经全出来了，底部还在喊「仅显示最近 8 条」。**

旧判定：

```ts
const listComplete = lastListSource === "signer" && ...   // 只有签名通道才算“完整”
const listShort    = lastListSource === "signer" && ...   // 其它来源全走 else
```

于是只要这次走了分享页（哪怕 8 条就是全部），就会落到 else 分支，显示
「仅显示最近 N 条 + 签名通道没成功 + 重试 / 看全部」。

新判定只看**事实**，不再看通道：

| 条件 | 底部 |
|---|---|
| `hasMore=true` | 后台进度 / 「加载更多」 |
| `lastPartialError` | 「分页请求失败」+ 重试（真失败才给） |
| `totalCount > 0 && 已有 < 总数` | 「已显示 X / 共 Y」+ 「重新登录」（未公开作品才需要） |
| `totalCount > 0 && 已有 >= 总数` | 「已加载全部 N 条」（小字） |
| 总数未知（分享页不返回 aweme_count） | **什么都不显示**（沉默比误导好） |

同时：

- 去掉「看全部」按钮（只会跳浏览器，没用）
- 「重试」只在分页真失败时出现（之前连完整列表也在给）
- 删掉不再需要的 `hasCookie` 状态

### 1.0.41（2026-11-01）

**“登录着却只显示最近 15 条”的真因：Python 串行队列被后台续拉堵满。**

实测证据（本机）：

| 探针 | 结果 |
|---|---|
| `profile/self`（现有 Cookie） | **sc=0，已登录** —— 登录态没问题 |
| `Python.run("print('hello-python')")` | **37020ms 才返回** —— 队列里排了一堆积压任务 |
| 首屏 `fetchUserPosts` | 排队 → 超 30s → 降级分享页 → **15 条** |

为什么积压：`Python.run` 是**串行队列且不能被 timeout 取消**（`timeoutFetch` 只是 race）。
1.0.40 的后台续拉每页一个 `Python.run`，用户刷新/切号时前台请求被挤到超时；
而超时后旧版还会继续重试 → 任务越堆越多（实测已经要等 37s）。

修法：

- **后台降频**：每页之间 `await sleep(800)`
- **切到别的 Tab 立即作废后台**（`onHomeTabEvent("deselected")` → `bgPullToken++`）
- **后台给前台让路**：每页开始前若 `resetInFlight` 非空就等（最多 30s）
- **超时改为 90 秒短冷却**（`markSignerSlow`），不再每次刷新都往队列里再塞一个 30s 任务；
  硬失败（非超时）仍为 5 分钟
- **后台失败不冷却签名器**（`fetchUserPostsOnce(..., { noCooldown: true })`）
- 底部提示区分两种情形：
  - 有 Cookie：「签名通道这次没成功（请求被排队或网络拖断），已临时换成分享页。点「重试」再试一次。」
  - 无 Cookie：保留「登录后可拿完整列表」

⚠️ 已积压的队列靠 Reload / 重启 App 清掉。

### 1.0.40（2026-11-01）

**切用户后自动增量补齐全部作品（后台逐页拉，不拖慢首屏）。**

需求：一次性拉 326 条要 11 页 ≈ 22s，会卡住首屏；但又不能只给首屏 30 条。

实现：

- 首屏（`doLoadVideos(true)`）只拉第一页 → 先上屏，界面立刻可滑/可播
- 首屏成功后如果 `hasMore` → 启动 `pullRestInBackground(uid, cursor, token)`：
  逐页 `fetchUserPostsOnce`（每页 ~2s），每拉一页就按 `aweme_id` 去重合并进列表，
  同步更新 `cursor / hasMore / totalCount / bgLoaded`
- footer 在 `hasMore` 时优先显示「后台加载中… 已 N 条（可以正常滑动/播放）」，
  不再显示「加载更多」按钮；后台停下后才回到手动按钮（作兜底）
- **命中缓存但上次没翻完**（退出 App / 切走中断）时，`useEffect` 里不重拉首屏，
  但会接着用 `worksCache.cursor` 继续后台补齐

并发/切换安全：

- `bgPullToken`：切号 / 刷新（reset）时自增 → 旧后台循环在下一个检查点自行退出
- `bgPullBusy` + `bgPending`：同一时间只跑一个后台循环；被撞掉的新请求记为 pending，
  旧循环退出后立刻接着跑（避免「切号后后台就不动了」）
- `Script.onHomeTabEvent("reselected")` 在后台跑时不再插手拉取

验证：逐页翻页链路已实测（p1 30 条 `more=true`、p2 `uniq=60 more=true`，游标正常推进）；
类型检查 0 错误，首屏渲染正常。

### 1.0.39（2026-11-01）

**诊断里的作品数量看着像“没拉全”。**

原因：诊断复用了 `fetchUserPosts(uid, 0)` —— 它就是**只拉首屏**（大号 30 条，`has_more=1`），
只有小号（条目 < 20）才会自动续拉 2 页。所以大号会显示「首屏 30 / 共 326」，看着像缺了 296 条。

而且 `fetchUserPosts` 拿到的“首屏”和“已翻完”是两件事，不能一句「30 条」就完事。

改法：

- 文案改成「首屏 X 条 / 共 Y 条，签名通道，服务端还有更多（未翻完）」或「已到末页」，
  `has_more=true` 时状态是 ⚠️ 而不是 ✅
- 新增「**拉取全部作品**」按钮：逐页 `fetchUserPostsOnce` 翻到 `has_more=false`（上限 25 页），
  实时显示「已拉 N 条（第 k 页）...」，完成后给出「完整拉取 N 条 / k 页；账号显示 Y 条，差 d 条（未公开作品）」
  —— 这样能区分「没翻完」和「确实缺未公开作品」
- 说明文字同步：默认只拉首屏（快）；要看总量就点「拉取全部」

实测（账号 326 条）：第 1 页 30 条 `more=true`、第 2 页 30 条 `uniq=60 more=true`，游标正常推进；
逐页约 2.2s（每页独立 `Python.run`），326 条约 11 页 ≈ 24s。

### 1.0.38（2026-11-01）

参考 `7452323/douyin-sign` 2026-10-31 ~ 11-01 的更新做的一轮对照与增强（本节是排查记录）。

**① 签名形态 A/B（结论：不改）**

同账号、同 query、真登录 Cookie，四组返回完全一致：

| 组 | 签名 | 身份 | 耗时 | 条数 | sc | has_more |
|---|---|---|---|---|---|---|
| A | 23.3（`sign_all`） | seed | 2.4s* | 8 | 0 | 0 |
| B | 38.7（`sign_all_387`） | seed | 1.2s | 8 | 0 | 0 |
| C | 23.3 | 真 `Device` | 1.3s | 8 | 0 | 0 |
| D | 38.7 | 真 `Device` | 1.0s | 8 | 0 | 0 |

\* A 是首次调用（Python 冷启动导入 `sign` 包）。
⇒ 服务端既不校验「头形态与版本一致」，也不校验 `X-Argus` 里的 `device_id` 与 query 是否一致，
所以**维持 23.3 形态**，不引入 `medusa387 / sparse_channel387 / aes387 / pack387` 那 47KB。
（注：本地 `pysign` 已含 `sign_all_387 / make_x_argus_387 / gorgon(family387)`，将来要切不用先同步。）

**② `abogus.ts` 按新版 Python 重写（与浏览器逐字节一致）**

旧版（ParseHub 移植）实际有 4 处偏差，不只是之前以为的 2 处：

| # | 旧版 | 正确的是 |
|---|---|---|
| 1 | UA 那一路用**硬编码 32 字节常量** | 必须按实际 UA 算：`rc4([0,1,14], ua)` → 变体 b64(s3) → SM3 |
| 2 | `string2` 里放入 `method` 的哈希 | 前端这一版 **method 不参与**（放的是 suffix 哈希） |
| 3 | 变体 base64 尾组补足 4 字符 / 用 `=` 补齐到 4 的倍数 | 截断到 `ceil(len*4/3)`，末尾**固定补 1 个 `=`** |
| 4 | `end_time = start + 4~8ms` | 前端是 start + 实测耗时（0~3ms） |

验证：用仓库 `tests/data/abogus_ref_vectors.json` 的 4 条 golden（Node 跑 JS 产出，覆盖中文参数 / 空参数 / Mac / Linux UA）对拍 → **4/4 逐字节相同**。

调用点也改成「**签实际发出去的 query 串**」：`abogusFromQuery(pyQuote 拼好的串, { ua: DESKTOP_UA })`，
不再用另一套编码重拼（编码方式不同就会签了 A 发 B）。

**③ 新增诊断页**

参考 `douyin-sign/docs/06-limits.md` 的三层模型（签名 / 身份 / 环境），做成 4 项：

1. 登录态（`profile/self`）
2. 签名器（App 内 `Python.run` 本地出签，打印两套形态的头数量）
3. 作品列表（真拉一页，标出条数/总数/来源）
4. 播放直链（1 字节 Range 探活）

入口：设置页「工具 → 诊断」+ 作品页加载失败提示里的「诊断」按钮。

**④ 直链过期自动重取**

`douyin-sign` 记录了 CDN 的两个硬事实：直链带 `dy_q/l` 时间戳、**约 2–4 小时过期**；
且 CDN 有 **Referer 白名单**（非抖音 referer → 403 HTML）。
现在 `openVideo` 打开前先做 1 字节 Range 探活（带 `Referer: https://www.douyin.com/`），
已失效就用 `aweme_id` 走移动端 detail 重新拿地址；封面/图文也按同一条探活。

### 1.0.37（2026-10-17）

> 本节是**排查记录**（技术细节）；App 内的更新弹窗只保留「新增 / 修复」短句。

两轮全量审查（数据层 + UI 层）后修掉的问题：

第一轮（数据层/并发/缓存/通道回退）发现并修掉：

| 问题 | 后果 | 修法 |
|---|---|---|
| 切号时 `resetInFlight` 直接丢弃新请求 | 界面短暂显示上一个号的作品/昵称，要切 tab 才恢复 | 锁改成 `{uid, seq}`：同号重复请求丢弃，**换号则作废旧请求**并放行 |
| 一次排队超时就 `markSignerDead()` | 签名通道冷却 5 分钟，只剩分享页 15 条 | 只有非 `timeout` 异常才冷却；`urlopen` 超时 25s → 12s |
| 合法空页（翻到底）被当成通道失败 | 下滑到底 → 回退分享页 → `maxCursor` 被重置回 0 | `fetchUserPostsViaSigner` 返回 `ok`，空列表也当成功 |
| `lastAwemeCount` 跨用户残留 | 新号会显示「已显示 X / 共 Y」里的 Y 是上一个号的 | 首页/重置时清零 |
| 绦拉失败被 `catch { more=false }` 吞掉 | 网络失败被说成「仅自己可见」 | 记 `lastPartialError`，footer 区分红字「分页请求失败」 |
| `reselected` 用 `totalCount` 判缺口 | `aweme_count` 含私密作品 → 每次点 Home 都整轮重拉 | 改为 `hasMore` 时续拉一页 |
| `cookieSig` 在请求**完成**时计算 | 刷新途中登录 → 旧列表被标成新签名 → 之后不再重拉 | 改为请求开始时取指纹 |
| 分享页 45s 释放定时器未在取数时撤销 | 取数途中 WebView 被 dispose → 返回空 | 入口先 `clearTimeout` |
| `ensureUifid` / `resolveViaWebView` 无超时 | 验证码页会让加载一直转圈 | 各包 `timeoutFetch` |
| 切号失败时 `userInfo` 残留 | 顶部仍显示上一个号 | reset 时按 `savedUsers` 预填/清空 |

第二轮（UI/边界/资源）发现并修掉：

- `DouyinLoginView` 的 `WebViewController` 从不 `dispose` → 每次登录泄漏一个（现已加 cleanup）
- 登录保存的 Cookie 同名多条未去重 → 改为 `Map` 按 name 去重
- 登录后未清旧 `uifid` 缓存 → 加 `clearUifid()`
- **Home Tab 里从设置页返回收不到 `onHomeTabEvent`** → 登录后首页不刷新；
  改为 `SettingsView` 接 `onCookieChanged` 回调，登录/校验保存成功时直接触发重拉
- `listComplete` / `listShort` 未考虑分页失败 → 分页失败时不再谎报「已加载全部」

审查结论（未改，计作已知项）：

- `fetchViaWebView` / `chunkItems` 是死代码（无调用），保留不动（无运行影响，历史回退参考）
- `: any` 42 处：抖音 JSON 字段不稳定，用 any 是刻意选择
- 首屏耗时：`Python.run` 冷启动约 3-4s + 列表请求 1.5s + 总数 2s ≈ **5-8s**（热进程约 1.5s）；这是既有架构成本，不属 bug

### 1.0.36（2026-10-17）

**置顶作品拿不到的真正原因：首页游标写错了。**

实测账号 `81170919561`（唯优，328 条）：

| 请求 | 返回 |
|---|---|
| `max_cursor=0` | **前两条 `is_top=1`**：「早上好」(ct=1778980526 / 2026-05-08)、「谢谢你的浏览 我确实很拿得出」(ct=1737773217 / 2025-01-25)，后面才是时间降序 |
| `max_cursor=now`（1.0.30~1.0.35 用的） | 最新 30 条，**`is_top` 全是 0，置顶一条都没有** |

置顶的都是**老作品**，`max_cursor=now` 的时间窗口直接把它们跳过了。
1.0.30 当时看到「cursor=0 首条是 2025-12-03」就断定它会反向，那个结论是错的：
那次看到的是「没有置顶的账号」的普通降序，当时又没做兜底反转。

现在：

- 首页 `effCursor` = `"0"`（翻页继续用服务端回的 `max_cursor`）
- `fixOrder()` 兜底：只有整页**严格递增**才整体反转（置顶混入时不会被误判）
- 置顶卡片右上角加「`pin.fill` 置顶」角标（`is_top=1` 才显示，`allowsHitTesting={false}` 不影响点击）

回归：`fetchUserPosts(81170919561)` → 2.1s / 30 条 / 前两条 `top=1` / `has_more=true` / `total=328`。

### 1.0.35（2026-10-17）

**置顶作品又丢了 / 列表变成最旧在前。**

两个错都在「排序」上：

1. **客户端不该重排**。接口 `aweme_list` 本身就把作者置顶放在最前，但 **`is_top` 字段全是 0**（实测 8 条），
   所以 1.0.34 里那个「置顶优先 + 时间降序」实际就等于纯时间降序——置顶的老作品会被打到列表最底。
   → 现在顺序**完全以服务端为准**，只保留一个兵底：整页**严格递增**（历史 `max_cursor=0` 反向）才整体反转。
2. **反转判断写反了**（调试中自己引入的）：降序列表被判成“需要反转”→ 变成最旧在前。已修。

顺带修了一个真实的并发 bug：

- `onHomeTabEvent("selected")` 和 `useEffect([isActive])` 可能同时触发首屏重拉 → 两次 `Python.run` 在串行队列里排队
  → 后一个 30s 超时 → `markSignerDead()` → 回退分享页（条数更少）→ **把已经拿到的完整列表覆盖成残缺的**
- 修法：模块级 `resetInFlight` 互斥锁 + `loadSeq` 请求序号（旧请求的结果直接丢弃，不再 setVideos）

回归（真机）：`fetchUserPosts` 1.4s / **8 条** / `has_more=0` / 首条 = 「讨厌我吧 晚安」，顺序与服务端一致。

### 1.0.34（2026-10-17）

**两个入口列表不一致（置顶作品 / 登录后的新作品）。**

现象：首页 Tab 里置顶的两条在最前，但从脚本列表《运行脚本》打开的 App 里没有这两条。

排查（本机实测）：

| 检查 | 结果 |
|---|---|
| 签名通道拉取（登录后的 Cookie） | **返回 8 条**，`has_more=0`，前两条就是「讨厌我吧 晚安」/「镇收邪祟，荡尽魑魅」 |
| 同一条链的 `fetchUserPosts` | 1.79s / 8 条 / `totalCount=7`，顺序已是时间降序 |
| `aweme_list[i].is_top` | **全是 0**（服务端不给置顶标记），但返回顺序本身就把置顶放在最前 |
| 两个入口是否同一函数 | 是（都走 `HomeView` → `fetchUserPosts`） |

⇒ 真正的原因：**列表缓存只按“用户变了”失效，不按“登录态变了”失效**。
独立运行的 App 实例早先（Cookie 已失效时）拉的是 4 条，之后去设置页获取了 Cookie，
首页 Tab 因为 `onHomeTabEvent` 刷新成 8 条，而那个 App 实例的 `worksCache` 仍然是旧 4 条。

修法：

- `worksCache` 增加 `cookieSig`（Cookie 长度 + 首尾 8 字符的指纹，**不存完整凭据**）
- `doLoadVideos` 成功时写入指纹；`useEffect([isActive])` 里指纹不一致就强制重拉
  → 登录后从设置页切回首页（或从任何 Tab 切回）都会自动拿到全量
- 排序改成 `compareAweme()`：**置顶优先（`is_top`），其余按时间降序**。
  之前单纯按 `create_time` 降序，置顶的老作品会被排到最底，看起来就像“那几条没了”

### 1.0.33（2026-10-17）

**首页 Tab 接入 `Script.onHomeTabEvent`。**

`home_screen_default_ui.tsx` 仍然是 `<HomeView isActive={true} homeTab={true} />`（整个 UI 都在 `shared.tsx`，
所以活页与首页天然同一份代码）；这次把常驻实例的能力用上了：

| 事件 | 行为 |
|---|---|
| `selected`（从别的 Tab 切回） | 比对 Storage 里的 `douyin_cookie`，**变了就自动重拉**（刚去设置页“获取 Cookie”过）→ 登录后切回来直接就全量 |
| `reselected`（已在首页又点一次 Home） | 只在 `videos.length < totalCount`（列表有缺口）时补拉；完整时不动，不打断浏览 |
| `deselected` | 不做事（首页没有定时器/播放器，不需要暂停） |

注意（官方文档硬规则）：

- Home Tab 是**常驻实例**：切走再切回不重建；**改代码不会热更新** → 长按 tab bar 的 Home 图标 → **Reload**
- 首次出现**不发**事件（顶层代码本来就是在显示那一刻跑的）；三个事件互斥
- 编辑器菜单里的 **Preview Home Screen UI** 是独立实例，**收不到 Tab 事件**

### 1.0.32（2026-10-17）

**找到「作品显示不全」的真正根因：Cookie 登录态已失效。**

实测链路（本机真数据，账号 7 条作品）：

| 探针 | 结果 |
|---|---|
| `GET /aweme/v1/web/user/profile/self/`（带现有 Cookie） | **`status_code=8` / 「用户未登录」** |
| `GET /aweme/v1/web/im/user/info/`（旧校验用的） | `status_code=0` + 「url does not match」← **假阳性** |
| `GET /aweme/v1/aweme/post/`（登录 Cookie + 全签名） | 只回 **4 条**、`has_more=0`、`max_cursor` 指向 2026-09-27 |
| `GET /aweme/v1/user/` | `aweme_count=7`（账号主页上显示的作品数） |
| `GET /aweme/v1/aweme/detail/`（缺的那条笔记 7697220878660734437） | `status_code=0`，`aweme_type=68`，`author.sec_uid` 就是该账号 |

结论：服务端只把**公开作品**给当前会话；差的 3 条是未公开作品（仅自己可见 / 朋友可见），
必须真实登录会话才放。签名、参数、`filter_aweme_type`、count、cursor 全都试过，不是签名问题。

改动：

- Cookie 校验换成 `profile/self`（唯一能判断登录态的接口），未登录直接提示「登录已失效」
- 作品页底部改成「已显示 4 / 共 7 条」+ 说明 + 「重新登录」按钮，不再谎报「已加载全部作品」
- 设置页 Cookie 状态行右侧 = 「获取 Cookie」按钮（内嵌 `WebView` 登录 → `getAllCookies()` 提取 →
  先用 `profile/self` 复核再存）；**「清除 Cookie」已移除**，登录态只显示不手动清
- 签名通道一次 Python 调用里顺带取 `aweme_count`（多 17KB，1 秒内），用于判断列表是否完整

UI（截图实测）：

- Cookie 区块：左侧状态图标 + 「抖音登录」+ 副标题（已登录：昵称 / 登录已失效），右侧蓝色文字「获取 Cookie」
- 缺作品提示 = 「已显示 4 / 共 7 条」左对齐 + 说明 + 蓝色胶囊「重新登录」+ 灰色胶囊「重试」
- ⚠️ `buttonStyle="glass" / "glassProminent"` 在 List 里**渲染会吞掉自己及同 VStack 里前面的元素**
  （实测：卡片只剩一个「重试」）→ 统一用 `borderedProminent` / `bordered`

顺带否掉的假设（都实测过）：`/aweme/v1/note/list/`、`/aweme/v1/aweme/note/list/`、`/aweme/v1/note/post/`、
`/aweme/v1/mixed/aweme/post/` 全部回「Url does not match」（网关无此路由）；
网页版用户页只有「作品 / 喜欢」两个 tab，没有笔记 tab，因此也不存在「笔记列表接口」。

### 1.0.31（2026-10-17）

**修小号作品显示不全**（例：实际 8 条、只显示 4 条）。

- 原因：首屏只取一页就返回。部分账号（新号/小号）第一页只回几条、`has_more` 却仍是 true，
  界面又没自动续拉 → 看起来就“只有这么点”，刷新也只是重复同一页
- 修法：**首屏（cursor=0）且条目 < 20 且 has_more=true 时，自动续拉最多 2 页**，
  按 `aweme_id` 去重后重新按发布时间降序排
- 底部文案改为「已加载全部 N 条」，能直接看出实际拿到多少

### 1.0.30（2026-10-17）

**修复「作品只显示最早的、刷不出最新」**。

根因（实测）：

```
max_cursor=0    → 首条 2025-12-03（最旧！）  末条 2026-10-01   ❌
max_cursor=now  → 首条 2026-10-01（最新 ✅） 末条 2026-08-11
不带 max_cursor → 顺序不稳定（两次跑结果相反）
```

⇒ 作品接口把 `max_cursor=0` 当成「无上界/从头开始」，会从**最旧**开始返回；
而传**当前时间戳**才是「从最新往回」。

修法：
- 首页（cursor=0）→ 改传 `Date.now()`；翻页继续用服务端回的 `max_cursor`
- 列表再按 `create_time` **降序**排一次（服务端顺序不可靠，兼保险）
- 回归实测：第1页 23 条（首条 2026-10-01「国庆主题绘画」），第2页 30 条（2026-08-08） ✅

### 1.0.29（2026-10-14）

**作品页恢复完整列表 + 真翻页**（终于做对了）。

做法：**在 App 内直接跑你仓库的 Python 签名包**（`7452323/douyin-sign` 的 `sign/` → 项目内 `pysign/sign/`），
用 `Python.run` 签移动端请求，带上**登录 Cookie**（`X-Gorgon` / `X-Argus` / `X-Ladon` / `X-Khronos` / `X-SS-STUB`）。

**实测对比**：

| 方案 | 单页耗时 | 每页条数 | 翻页 |
|---|---|---|---|
| 1.0.26–1.0.28（WebView 渲染分享页） | 3–6 s | 15 | ❌ |
| **1.0.29（登录态 + 签名包）** | **1.36 s** | **30** | ✅ `max_cursor` 翻页 |

- 为何只能这么干：作品接口对「非 App 登录会话」一律返空 —— 匿名、带网页 Cookie、
  乃至**带上全签名头**都返空（2026-10-14 逐条实测）；**只有登录会话 + 签名一起才会给数据**
- 凭据：Cookie 只以字符串进内存（传给 `Python.run` 的代码串），**不落盘**
- 回退：签名器不可用时自动回到分享页通道（并在底部**如实**标注“仅显示最近 N 条”）
- 底部文案按来源区分：完整分页 → “已加载全部作品”；回退 → “仅显示最近 N 条”

### 1.0.28（2026-10-14）

- 删掉底部那句假话“已加载全部作品”，改为「仅显示最近 N 条 + 原因 + 重试 + 看全部」
- 定位结论：用你的签名器（全签名头）实测作品接口仍返空 ⇒ 不是算法问题，是登录会话门禁

### 1.0.27（2026-10-14）

作品页提速 + 签名算法跟进（同日第二次修复）。

**提速**
- 分享页 WebView **跨页复用**（不再每次重建）：实测同一页面加载 **8.3s → 3.0s**
- 首抽从 1.8s 提前到 0.9s（之后每 0.7s 一次）
- 闲置 **45 秒**自动释放，不常驻占内存
- 「下滑拿更多」只在**条目偏少**时才跑（分享页实测就一页，跑也白花 2-3 秒）

**签名算法跟进**（`abogus.ts`，新增）
- 补齐现行算法：**`a_bogus`**（含 SM3，纯本地计算，已用标准测试向量验证）+ `md5(uifid_ts_SALT_query)` + `verifyFp/fp` + `x-secsdk-web-expire`，顺序严格对齐
- 效果：网页接口从 **403 / 被服务端拖住** → **200（签名被接受）**
- ⚠️ 但仍**返空体 / `blocked`**（带 6660 字符登录 Cookie 也一样）—— 实测 `msToken` 在 cookie/localStorage/sessionStorage 里**都不存在**，抖音又加了浏览器态校验
- 因此该通道只当「快路先试」，失败后**自动标记 10 分钟不再尝试**（避免每次白等）；主通道仍是 WebView 分享页

**已知限制**：分享页只有**第一页（15 条）**，滚动不会加载更多（实测）；完整分页需要登录态页面或补齐 msToken。

**研究成果已同步推送**到 `7452323/douyin-sign`：
- `docs/websign-status-2026-10-14.md`（本次通道复测全表）
- `javascript/abogus.ts`（已验证的 TS 实现）
- `CHANGELOG.md`（条目）

### 1.0.26（2026-10-14）

修复「作品页 HTTP 403」。**根因：抖音改了网页端的 Argus 签名算法**，旧通道整体失效。

**实测（真机逐条打点）**

| 通道 | 结果 |
|---|---|
| 移动端 `/aweme/v1/aweme/post/` | 200 但**空列表**（IP 级风控，换身份/主机/UA 全一样） |
| 移动端 `/aweme/v1/aweme/detail/` | 200 / 84KB ✅（IP 没被封） |
| 网页端（无 uifid） | 403 `Uifid Not Found` |
| 网页端（有 uifid、无签名） | 403 `Signature Not Found` ← **uifid 有效（320 位）** |
| 网页端（uifid + 本地 md5 签名） | **请求被服务端拖住不返回** ⇒ 签名算法已变 |

**修法：新增免签名通道（WebView + 分享页）**

- `WebView` 打开 `m.douyin.com/share/user/<sec_uid>` —— 页面**自己能签名**、会把作品渲染出来
- 从渲染结果里挖出 `aweme_id / 标题 / 封面 / 时长 / 点赞 / 图片数`（轮询等待，最多 ~10 秒）
- 播放地址不在分享页数据里 → 点开时用**移动端 detail 接口**补（免签、已验证可用）
- 旧签名通道保留为后备，并加了 **9 秒硬超时**（之前会把界面卡死）

**实测**：`fetchUserPosts` → **3.2 秒 / 15 条**，标题、封面、时长、点赞齐全（且是在**完全没有 Cookie** 的环境下跑通的）

**已知限制**：分享页只给第一页（15 条），下拉加载更多暂不支持。

### 1.0.25（2026-10-12）

- 首页 Tab 顶栏顺序：**历史 → 刷新 → 设置 → 头像**（刷新与设置调换）
- 「刷新」由文字按钮改为**图标按钮**（`arrow.clockwise`），三个入口统一

### 1.0.24（2026-10-12）

- 首页 Tab **直接显示作品页**，不再套一层菜单
- 历史 / 设置 移到作品页顶栏；用 **`homeTab` prop** 传入（**不用 `Script.env`** —— `preview_ui` 里 env 不是 `home_screen`，靠它判断没法验证）
- 首页不再多包一层 `NavigationStack`（作品页自带，避免嵌套）
- 首页环境隐藏「关闭」按钮：`dismissApp` 改为可选，不传就不渲染

### 1.0.23（2026-10-12）

新增 App 首页 Home Tab。

- 新增 `home_screen_default_ui.tsx`：`NavigationStack` + 原生 `List`，三个入口（作品 / 历史 / 设置），功能一样不少
- **不嵌套第二套 TabView** —— 官方约束：完整 App 是 TabView 的脚本，首页要做成**导航入口页**，否则容易「无法渲染此视图」（尤其叠加 `sheet` / `tabViewBottomAccessory` 时）
- 为此把代码拆成 `shared.tsx`（无副作用、两边共用）+ `index.tsx`（纯入口）
- 首页环境隐藏「关闭」按钮：`dismissApp` 改为可选，不传就不渲染
- ⚠️ 坑：`NavigationLink` **自带 chevron**，自己再加一个会出现两个 `›`
- 打开方式：**设置 → Show Home Tab**（默认关）；改代码后长按 tab bar 的 Home 图标 → **Reload**

### 1.0.22（2026-10-12）

重做「首次使用 / 版本更新」弹窗（以前不设高度、撑成整屏，又空又丑）。

- 改为**固定高度的底部小卡片**：`presentationDetents={[380]}` + `presentationDragIndicator="visible"`（**这是“丑”的真正根因**）
- 排版改成原生规格：标题 `font={20} bold`、副标题日期 `font={13} secondaryLabel`、列表 `font={14} lineSpacing={4}`（`• ` 前缀，间距 10）
- 按钮改为系统强调样式：`buttonStyle="borderedProminent"` + `systemImage="arrow.right.circle.fill"`
- **首次使用与版本更新分开**：用 `Storage.contains` 判定 →「首次使用」多一段用途说明、且有「开始使用」；已用过则只列更新内容，**没有按钮**，下滑关闭
- 样式参考你自己的脚本：`115获取Cookie/index.tsx` 的 `ReleaseNotesGate`（及 `FileStore`）

### 1.0.21（2026-10-12）

下载链提速：去掉两个「白跑的往返」（不新增任何请求，只是复用已有的）。

| 之前 | 现在 |
|---|---|
| 下载前先发 **HEAD** 探文件大小 | 直接用选档探测时 `Content-Range` 里的**总大小**（**省 1 次往返**） |
| 探测取的 **128KB 文件头丢掉重下** | 直接当作**第一块**（**再省 1 次往返**） |
| 每次导出都重新请求详情 | 详情加 **60 秒缓存**（反复导出同一作品免请求） |
| ratio 探测试 1440/1080/720 × 2 主机（最多 6 次） | 只试**目标值 + 1080 保底**（服务端会自动下调） |

**实测（9MB / 1440p 作品）**：
```
① 详情请求 364ms   ② 探测(含拿总大小+首块) 241ms   ③ 下载 2991ms (3.0MB/s)
  发 HEAD = false ✅   首块用探测头 = true(131072B) ✅
  完整性：9,474,714 == 9,474,714 ✅
  ffprobe：aac + hevc 1440×2560，duration 99.7s ✅
```
- 下载本体未改：仍是官方 CDN 直连 + 4MB 分块 + 单块重试 3 次

### 1.0.20（2026-10-12）

网格卡片固定尺寸 —— 解决“同一行封面高低不齐”。

- **原因**：卡片原本只有宽度固定，高度由内容决定；标题 1 行 vs 2 行 ⇒ 卡片高度不同 ⇒ 行高不齐、标题首行位置也不一致
- **修法**（用户提的思路）：
  - 封面固定高 `GRID_COVER_HEIGHT = 200`
  - **标题区固定高** `GRID_TITLE_HEIGHT = 34`（= 2 行 caption2），并 **`alignment: "topLeading"`** → 不论 1 行还是 2 行，首行标题都在同一条线上
  - 卡片整体固定高：`GRID_CARD_HEIGHT`（作品页）/ `HISTORY_CARD_HEIGHT`（历史页，多一行日期）
  - 标题仍 `lineLimit={2}`，超出省略
- 两处网格（作品 / 历史）都已按同一套尺寸对齐

### 1.0.19（2026-10-12）

播放页控件最终形态（用户定调）。

- **去掉关闭按钮**：播放页是 sheet，**下滑即可关闭**，不需要单独按钮
- **下载移到右下角、AVKit 进度条上方**（底部那一行是系统的全屏/PiP，往上让开才不叠）
- **样式改成 AVKit 同款：裸白色字形**（`Image` + `padding={10}`，无底板）
  - 之前用毛玻璃圆底 → 与 AVKit 的裸字形按钮放一起“格格不入”（用户指出）
  - 毛玻璃圆底保留给**图片页**（压在照片上需要底板，且那里没有 AVKit）
- 位置偏移：`PLAYER_DOWNLOAD_TRAILING_INSET` / `PLAYER_DOWNLOAD_BOTTOM_INSET`
- 图文作品的下载仍在**每页底部**（带页码）

### 1.0.18（2026-10-12）

播放页按钮“原生对齐 + 全原生样式”。

- **排进 AVKit 同一条控件栏**：
  ```
  左侧：［音量（AVKit）］［下载（我们）］      右侧：［关闭（我们）］［投屏（AVKit）］
  ```
  对齐偏移集中为三个常量（实机没贴齐就调它们）：`PLAYER_BAR_LEADING_INSET` / `PLAYER_BAR_TRAILING_INSET` / `PLAYER_BAR_TOP_INSET`
- **颜色/样式全部原生**：底 = 系统毛玻璃 `ultraThinMaterial`；图标 = 语义色 `foregroundStyle="label"`（跟随系统深浅色，不再手写白/黑）；尺寸 = iOS 标准 **44×44**，与 AVKit 按钮同量级
- 下载图标改用 `arrow.down.circle`（更像系统下载图标）；关闭仍用 `xmark`
- 图文页码徽标同样改成毛玻璃 + 语义色（不再用黑底 58% 透明）

### 1.0.17（2026-10-12）

播放页按钮位置修正。

- **问题**：关闭在左上、下载在右上 —— 而 **AVKit 自己的按钮正好在右上**（画中画/全屏），两者叠在一起，看着就是「一堆按钮」
- **修法**：把两个按钮**收成左上角一列**（关闭在上、下载在下）
- 依据：AVKit 的控件集中在**右上**与**底部**（进度/播放），左上与左侧中部是空的 → 完全错开
- 图文作品顶部仍然只有「关闭」（它的下载在每页底部，带页码）

### 1.0.16（2026-10-12）

播放页重做（“看着怪”的根因逐条修）。

| 问题 | 修法 |
|---|---|
| **全屏半透明浮层盖住播放器** → AVKit 自己的控件栏收不到触摸（点一下只冒一半 / 闪一下就收） | 浮层缩成**顶部一条**（关闭 / 下载），屏幕主体完全归 AVKit |
| **加载中 / 播放失败时没有关闭按钮**（关闭按钮只在 player 就绪后才有） | 控件层挂在内容容器上，**任何状态都能关** |
| 悬浮按钮黑底 58% 透明，压在黑视频上几乎看不见 | 改**系统毛玻璃** `ultraThinMaterial`（任何画面都清楚，iOS 26 原生风格） |
| 关闭按钮位置不统一：视频页右上、图片页底部（还有硬编码 56 高的条） | 统一到**顶部栏**；图片页也满屏（不再 `height - 56`） |
| 收起（最小化）/ 退出后**声音还在响**（原生播放器不挂 React 树） | 注册 `Script.onMinimize` → 先 `pause()`；卸载/关闭时 `pause + stop + dispose` |
| 视频页下载按钮与 AVKit 底部控件重叠 | 下载移到顶部栏（仅视频作品） |
| 图文作品若用全局下载会导出错的图 | 图文下载保留在**每页底部**（它知道当前页码）；顶部栏对图文只给关闭 |

### 1.0.15（2026-10-12）

流畅度全面优化（逐行审查后逐项修）。

| 问题 | 修法 |
|---|---|
| 作品网格不是懒加载（`VStack` + 手写分行，成百张卡片一次性全建） | 改 **`LazyVGrid`**（只建可见区域），且整块网格 `useMemo([videos, gridCardWidth])` |
| 切 tab 时三个页面全部重建（Tab children 内联新建 + 每次新回调） | 页面级 **`useMemo`** + `useCallback` 稳定 `dismissApp`/`onTabIndexChanged` |
| `render` 里读 Storage（切换用户面板 `loadSavedUsers()`、作品页缓存判断） | 全部改为 **惰性初始化**（每个只跑一次） |
| 历史卡片每次重渲染都 `new Date().toLocaleDateString()` | `useMemo` 只算一次；历史网格也 `useMemo` |
| 作品页每次激活就全量重拉（1.0.14 已修） | 模块级缓存，只切用户 / 手动刷新才重载 |

**有意未改（权衡记录）**：图文作品的横滑分页仍用 `HStack`（换成 `LazyHStack` 能省下多图页的 AVPlayer 预建，但有翻页行为变化的风险）；卡片宽度 `getGridCardWidth()` 仍每次读 `screen`（开销极小，且要适配分屏）。

### 1.0.14（2026-10-12）

作品页不再每次进入就重新加载。

- **之前**：`useEffect(..., [isActive])` 导致每次标签页被激活、看完作品返回时都**全量重新拉取**（刷屏 + 浪费流量）
- **现在**：列表存在**模块级缓存** `worksCache` 里（含 uid / 列表 / 游标 / 是否还有更多 / 作者信息）
  - 切标签页、进详情返回、组件重挂载→**直接复用缓存，不再请求**
  - **只有**「切换用户」（右上角头像切换 或 设置页切换）与「右上角手动刷新」会重载
  - 首次进入（无缓存）仍会自动加载；缓存按 uid 校验，不会串到别人的列表

### 1.0.13（2026-10-12）

画质策略定稿。

- **校准到 2K**：`MAX_VIDEO_SHORT_SIDE = 1440`（上限），不再追 4K/8K —— 那是平台硬门禁（见 1.0.12 记录），追不到
- **解除 1080p 下限**：`MIN_VIDEO_SHORT_SIDE = 0`；作品本身只有 720p 时就下 720p，不再拦截
  - 想重新启用「低于 1080 就不下」：把这个值改回 `1080` 即可（代码路径已保留）
- **优先级不变**：能拿 1440 就给 1440，其次 1080；分辨率相同优先标准编码（avc1/hvc1）

### 1.0.12（2026-10-12）

把「画质优先顺序」写成硬规则。

- **优先级**：有 2K（1440p）就下 2K，其次 1080p
- **新增画质下限** `MIN_VIDEO_SHORT_SIDE = 1080`：
  - 低于 1080p 的档位（例：受平台保护的内容只给 720p）**不再静默下载**，直接告知原因并取消
  - 因低于下限取消时**不会回退**到更低清地址
  - 要强制下低清：把 `MIN_VIDEO_SHORT_SIDE` 改成 `0`（不设下限）
- 实测：能拿 1440p 的作品照旧走 1440p；只能 1080p 的走 play 接口 ratio=1080p（正码）；8K HDR 那类只给 720p 的作品会被拦下并说明

### 1.0.11（2026-10-12）

确保「观看 + 保存」两侧都是该作品的可达最高画质。

- **实测数据（只读 128KB 文件头解析）**：
  - 2K/1440p 本身就是**标准编码**：`play_addr` = `hvc1 1440×2560`（9.04–15.42MB）、`hvc1 2560×1440`（154.59MB）→ 脚本会直接选它
  - `play` 接口的 `ratio` 参数**最高只到 1080p**（请求 2160p/1440p/1080p 返回同一份 1080×1920）→ 1080 只是「自研编码档的补救上限」，不是脚本上限
  - 移动端免签详情里**没有任何 HDR / 杜比视界标记**（`HDR_type` 为空、`is_source_HDR=0`），该通道拿不到 DV
- **改正**：观看（播放/回退）也保证不降画质 —— 作品最高档是自研编码时，`play_url` 改用 `play` 接口同分辨率正码，不再只给 720p
- **诊断更明确**：仍是**一行**，但拿不到最高档时会写明原因，例：`画质 1080×1920 avc1（最高 1440p 档为抖音自研编码，Apple 设备无法使用）`

### 1.0.10（2026-10-12）

画质恢复：自研编码档不再只能降到 720p。

- **问题**：某些作品最高分辨率档是抖音自研编码 `bvc2`（iOS 不能解码/存相册），1.0.9 只能退到下一档（例如 1080p → 720p）
- **发现（实测）**：`/aweme/v1/play/?video_id=<uri>&ratio=1080p&line=0` 返回的是**标准 H.264** 版本：
  ```
  302 → ffprobe: codec_name=h264  width=1080  height=1920  (2,539,406 字节)
  ```
  即同一分辨率的可存可播版本是存在的，只是不在 `bit_rate[]` 里。请求的 ratio 超出现有时会被服务端自动向下裁到可用值。
- **修复**：
  1. `bit_rate[]` 里的自研编码档 **彻底剔除**，不再参与选档（iOS 用不了），也不再刷一堆「跳过」提示
  2. 需要那个分辨率时，用 play 接口的 `ratio` 参数取同分辨率的**标准编码**版本；只在这种情况下才多发一次请求
  3. 诊断信息**只留一行画质结论**（例：`画质 1080×1920 avc1`）
  - 实例：`7640663177764094713` —— 由 720×1280 恢复为 **1080×1920 avc1**
  - 原本就是最高标准档的作品（如 1440p hvc1）行为不变

### 1.0.9（2026-10-12）

修复「下载完成后 Photos 保存失败」—— 这是 1.0.7 「按短边取最大」引入的真 bug。

- **现象**：进度到「正在写入相册」后报「Photos 保存失败」，实际上**下载是成功的**（文件体积、文件头都正确）
- **真因（实测）**：抖音 `video.bit_rate[]` 里存在**自研编码档位**，文件头的视频编码是 **`bvc2`**（ByteVC1）。iOS 既没有解码器也不能存相册，`Photos.saveVideo` 直接返回 false
- **实例**（作品 7640663177764094713）：
  | 档位 | 分辨率 | 编码 | 相册 |
  |---|---|---|---|
  | `bit_rate:1080_1_2` | 1080×1920 | **bvc2** | ❌ |
  | `play_addr` / `play_addr_265` | 720×1280 | hvc1 (HEVC) | ✅ |
  | `bit_rate:720_2_2` / `720_3_2` | 720×1280 | **bvc2** | ❌ |
  | `play_addr_h264` | 576×1024 | avc1 (H.264) | ✅ |
  1.0.3 按字段名取 `play_addr_h264`（永远 H.264）所以能用；改成「按短边取最大」后取到了 bvc2 ⇒ 存不进去。
- **修复**：下载前读文件头 128KB、解析 `stsd` 里的视频轨编码，**只接受 `avc1/hvc1/hev1` 等 iOS 支持的编码**，自动降到下一个可用档位，并在诊断信息里写明跳过了什么
- **观看也一并修好**：播放只用标准编码档（`play_addr` 系列），避免自研编码黑屏/null 播放失败
- 附：API 的 `is_h265` / `format` 字段**区分不出**这类编码，只能靠读文件头

### 1.0.8（2026-10-12）

修复「点下载偶发失败」。

- **现象**：列表里某些作品点下载必定失败（「无法获取下载地址」）
- **真因（实测）**：推荐流里混进了**直播间卡片**（`aweme_type = 101`、`video_feed_tag = "直播中"`）——它没有 `video` 对象、没有图，所以播放地址为空；详情接口必然返回 `filter_reason: core_dep`（被平台过滤）。实测 14 条推荐流里 2 条是这种
- **修复**：列表解析时直接剔除直播间卡片与完全无媒体的条目（既放不了也下不了，留着只会误导）
- **提示更明确**：真遇到受限作品时报「该作品已被平台限制（core_dep），非本客户端问题」，不再是一句模糊的失败
- **下载更稳**：分块 512KB → 4MB；单块失败自动重试 3 次（不再一抖动就整包重下）；去掉大文件的双倍内存占用（改为逐块 `append`，不再「攒数组→合并」）

### 1.0.7（2026-10-12）

修复竖屏作品画质仍被降档的问题（1.0.6 没修干净）。

- **现象**：竖屏作品观看/下载仍是 576×1024
- **根因**：1.0.6 改成按 `height` 比较 1080，但**竖屏视频的 height 是长边**（1024/1920/2560），`height ≤ 1080` 会把 540p（576×1024）当成上限 ⇒ 正好选中它
- **修复**：一律用**短边** `min(宽,高)`（竖屏横屏通用，也正是「1080p/1440p」的定义），并取**最高画质**
- **观看一起修了**：列表播放地址原先直接取 `play_addr_h264`（实测多是 576p/720p），现在与下载共用同一选档逻辑
- 实测同一批作品：选中档位从 `576x1024 / 720x1280 / 1024x576` → `1080x1920 / 1440x2560`
- 若想限制体积：把 `MAX_VIDEO_SHORT_SIDE` 从 `0`（不限）改成 `1080` 即封顶 1080p

### 1.0.6（2026-10-12）

修复下载画质被降档的问题。

- **问题**：1.0.5 把作品详情切到移动端接口后，下载画质从 1080p 掉到 576p
- **根因**：取地址的逻辑按字段名硬选（`play_addr_h264` 优先），而移动端详情响应里该档位恰好是 1024x576 兼容档；真正的 1920x1080 在 `video.bit_rate[]` 的 `1080_1_2` 档
- **修复**：新增按清晰度选档 —— 优先 1920x1080；没有就取 ≤1080 中最高的；全都高于 1080 时取最小的
- 实测同一作品各档真实体积：1440p 116MB / **1080p 61.6MB（现已选用）** / 576p 97.6MB（原被误选）/ 720p 37.8MB
- 想要更高画质：把 `PREFERRED_VIDEO_HEIGHT` 改成 `1440`（写 `0` = 取最高可用）

### 1.0.5（2026-10-12）

新增「移动端免签通道」，减少对 Cookie 与网页端签名的依赖（接口可用性为真机实测结论）。

- **作品详情 / 去水印**：优先走移动端接口，免 Cookie、免 uifid、免签名，直接拿到无水印 CDN 直链（实测 77KB 响应含 4 条直链）；失败才回退原有 WebView 页面解析
- **用户信息**：先不带 Cookie 请求 iesdouyin（实测免签可用），失败才带 Cookie；shortId / 获赞 / IP 地区优先从移动端作者信息补全
- **作品列表**：新增移动端通道作为首选项，返回空或被限流时**自动回退网页端签名通道**（不改变原有稳定性）
- 技术备注：移动端接口要求 `iid` 用真实 install_id（用 device_id 顶替会返回 `status_code 2154`）；设备参数已内置实测默认值（Storage 键 `douyin_install_id` / `douyin_device_id` 可覆盖）；**不要给移动端请求带 x-gorgon/x-argus 签名**（实测带上反而返空）

### 1.0.4（2026-10-12）

- **uifid 缓存**：取到后持久化（Storage + 内存），翻页/去水印解析不再重复创建 WebView
- 取到 uifid 时**回写 Cookie**，保持两者自洽
- **403 自愈**：签名请求遇 403 自动清缓存、换新 uifid 重试一次（UIFID 过期无需手动刷新）
- 清除 Cookie 时同步清除 uifid 缓存

### 1.0.3（2026-10-12）

- 修复导出/下载 HTTP 403：去水印解析改用与列表同一套网页签名接口（`aweme/detail`），不再依赖不可见 WebView 解析页面（该方式会被风控打到验证码页，导致资源地址长度为 0）
- 下载地址优先选 CDN 直链（`douyinvod` / `tos`），避免选中需要重定向的 `aweme/v1/play` 接口
- 下载请求补上 `Referer: https://www.douyin.com/`

### 1.0.2（2026-10-12）

- 修复作品页 HTTP 403：抖音网页接口启用 ArgusSecurityPlugin 风控，缺 uifid 即 `403 Uifid Not Found`
- 作品列表改为本地生成 `x-secsdk-web-signature` 网页签名后请求（`md5(uifid_timestamp_SALT_query)`），纯本地计算，不依赖任何第三方服务
- 自动从已保存 Cookie（或 WebView Cookie 存储）获取 uifid
- 保留 Cookie 直连作为回退通道

### 1.0.1（2026-09-06）

- 已保存用户数量改为无上限（原上限 20）
- 「清除 Cookie」按钮上移至与「Cookie 有效」状态同行对齐
- 修复「清除 Cookie」按钮点击区域扩散，仅点击按钮本身才触发清除
- 新增 README 使用文档

### 1.0.0

首次收录。
支持作品、收藏、历史浏览，以及视频、图文和动图解析、保存和分享。
