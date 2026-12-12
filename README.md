# 合集（oh-site）

把想看的站收进来：粘一个网址 → 自动识别列表/分类/剧集/播放地址 → 一个界面里翻目录、看视频、读图。

纯静态 PWA，不依赖任何后端。部署在 GitHub Pages / 任意静态托管即可。

---

## 一、部署（三步）

### 1. 传文件

把本目录下**所有文件**（含 `js/` `css/` `worker/` 子目录）覆盖到你的仓库根目录，原来的旧文件可以删掉。

必须保留在根目录的文件：

```
index.html  manifest.webmanifest  icon.svg  sw.js
js/  css/  worker/
```

### 2. 部署 Worker（必须，否则抓不到站）

浏览器直连第三方站会被 CORS 拦，需要一个代理。

1. 打开 <https://dash.cloudflare.com> → Workers & Pages → Create → Worker
2. 把 `worker/worker.js` 全文粘进去 → Deploy
3. 记下地址，形如 `https://xxx.yyy.workers.dev`

### 3. 在应用里填代理

打开站点 → 底部「设置」→ 抓取代理 → 填：

```
https://xxx.yyy.workers.dev/?url={url}
```

点「测试」，看到这样才算装对：

```
✓ 代理 通路正常，820ms，收到 48614 字节 · ✓ 支持 HLS 分片重写
```

末尾那半句是**能力检测**（Worker 里的 `?ping=1`）。如果显示「不支持 m3u8 重写的旧版」，说明部署的还是上一版 worker.js，HLS 站会播不了，**重新粘贴部署一次**即可。

> 免费版每天 10 万次请求。mp4 只算 1 次；HLS 是一话一次播放列表 + 每 2~6 秒一个分片，一部 45 分钟的剧约 600~1200 次，一天能看几十部，够用。

iPhone 上建议**先删掉旧的主屏图标再重新添加**，否则 Service Worker 还在跑旧缓存。

---

## 二、使用

### 添加站点

右上角 `＋` → 填网址 → 开始识别。

| 输入框 | 是否必填 | 作用 |
|---|---|---|
| 列表页 | **必填** | 有多个条目的分类页，能自动学出「条目 / 标题 / 封面 / 链接 / 分页」 |
| 详情页 | 建议填 | 有剧集列表的页面，能学出「章节选择器」 |
| 播放页 | 可选 | 能学出「播放器位置」，不填也能在点开时自动识别 |

识别完会显示预览（封面 + 标题 + 命中数量），确认无误点「保存站点」。

> **列表页尽量填「带分页的分类页」**，不要填首页。首页通常没有分页链接，学不出 `{page}` 模板，只能看第一屏。

### 实测样本（4kcz）

| 项 | 结果 |
|---|---|
| 列表页 | `https://www.4kcz.com/movie_bt/` |
| 识别条目 | 20 条/页，选择器 `div.bt_img.mi_ne_kd li` |
| 分类 | 7 个（最新电影/国产剧/美剧/韩剧/番剧…） |
| 分页 | `https://www.4kcz.com/movie_bt/page/{page:1}` |
| 剧集 | `div.paly_list_btn a` |
| 播放 | 播放页 → iframe → 播放器 HTML 里的 mp4 直链，`HTTP 200 video/mp4` |

### 站点有人机验证？用书签手动喂进来

代理抓回来的是一张「正在验证」的页面，删了也白删。这类站有两个办法：

1. **换站**（推荐，最省事）
2. **抓取书签**：让浏览器自己把源码交出来

第二种的做法：

1. 手机打开 `bookmark.html`（设置页底部有入口）→ 复制那段 `javascript:` 代码
2. Safari → 书签 → 新建 → 名称 `抓页`，网址粘贴代码
3. Safari 打开目标站，**等它自己过完验证**
4. 点「抓页」书签 → 提示「已复制 N 字符」
5. 回合集 → `＋` → **粘贴 HTML** → 长按粘贴，**粘完自动识别**

原理：书签脚本跑在目标页自己的上下文里，同源，能读 `document.documentElement.outerHTML`；验证和抓取用的是**同一个 IP、同一个会话**，所以盾拦不住。

局限：一页一次，换分类或翻页要重点。视频播放仍走代理，与这一步无关。

---

## 三、它是怎么工作的

```
网址 → 抓 HTML → 嗅探四段规则 → 存成「源」
                                     │
        ┌────────────────────────────┼────────────────────────────┐
        ▼                            ▼                            ▼
    list（列表）                 detail（剧集）              content（内容）
    item/title/cover/link        chapter.item/title/link     image / hls / mp4 / iframe
```

**去广告的原理**：不渲染原页面，只取媒体地址。横幅、浮层、贴片广告所在的 DOM 和 iframe 根本不会被加载，所以不存在"过滤"，是直接不产生。

**HLS 为什么要改 m3u8**：播放列表里的分片写的是相对路径（`seg0.ts`、`../keys/key.bin`）。浏览器拿到的播放列表来自 `worker.dev/?url=...`，它会以 `worker.dev` 为基准去拼分片地址，结果 404。所以 Worker 在返回 m3u8 前逐行重写：

```
seg0.ts                          → https://worker.dev/?url=<源站绝对地址>&referer=...
#EXT-X-KEY:URI="../keys/key.bin" → URI="https://worker.dev/?url=<源站绝对地址>&referer=..."
```

子播放列表、密钥、`#EXT-X-MAP` 初始化段全部同样处理；Cookie 只回传同站，跨 CDN 时自动剥离。已经是代理地址的不再二次包装。

**四种内容渲染器**：

| kind | 渲染方式 | 说明 |
|---|---|---|
| `image` | 图片流 | 只加载 `<img>`，最干净 |
| `mp4` | 原生 `<video>` | 支持倍速、进度记忆、画中画 |
| `hls` | 原生 或 hls.js | iOS 原生可播，桌面自动加载 hls.js；分片由 Worker 重写后转发 |
| `iframe` | 自动再抓一跳 | 从播放器 HTML 里取直链，不嵌 iframe |

---

## 四、边界（这些做不到）

| 情况 | 结果 | 原因 |
|---|---|---|
| Cloudflare 人机验证（`cf-mitigated: challenge`） | ⚠️ | 自动抓取无解；可用**抓取书签**手动过验证后粘贴 HTML（见第二节） |
| 内容由 JS 动态渲染 | ❌ | 拿到的 HTML 是空壳 |
| 需要登录 / 付费 | ❌ | 没有账号态 |
| m3u8 经代理 | ✅ | 已重写分片地址；AES-128 加密流、多层嵌套播放列表实测可播 |
| m3u8 播放列表本身需要 Cookie | ⚠️ | 可配，但签名字幕/密钥服务器换域名时可能被剥离 |
| 图片防盗链（校验 Referer） | ⚠️ | 封面可能空白，可配 Cookie 缓解 |
| 视频签名过期 | ⚠️ | 每次播放实时解析，不缓存地址 |
| DRM（Widevine / FairPlay） | ❌ | 需要授权服务器与证书，不是抓地址能解决的 |

判断一个站能不能用：终端跑

```bash
curl -sL "网址" -o /dev/null -D - | grep -i "cf-mitigated"
```

有输出就别试了。

---

## 五、数据与隐私

- 源、收藏、历史**只存在本机浏览器**（IndexedDB，异常时自动降级 localStorage）
- Cookie 只发给该站点自己的域名，请求第三方 CDN 时自动剥离
- 换设备请「设置 → 导出备份」

---

## 六、改代码后注意

`sw.js` 里的 `CACHE = 'oh-site-v5'`，**改了 js/css 就把版本号加一**，否则已安装的 PWA 会一直用旧文件。

调试用深链：`index.html#set` 直接进设置，`#fav` 进收藏。

---

## 七、目录

```
index.html            界面骨架
css/style.css         全部样式（深色，单文件）
js/app.js             视图与交互
js/source.js          源的组装 + 列表/详情/内容执行
js/sniff.js           自动嗅探（列表/分类/详情/内容）
js/match.js           规则求值（选择器 + 函数 + 正则 + 模板）
js/net.js             抓取层（代理 / 编码 / 盾检测）
js/db.js              存储（IndexedDB + localStorage 降级）
sw.js                 应用外壳缓存
worker/worker.js      Cloudflare 代理（抓取 + Range 转发 + m3u8 重写）
```
