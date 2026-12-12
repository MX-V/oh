# Reader PWA — 个人内容聚合阅读器

Yealico 平替，纯前端 PWA，漫画/图片/RSS/直链视频聚合，无站点数量限制。

## 三种用法（按省心程度排序）

### 1. 立刻用：单文件离线版（不用服务器）

把 `reader-standalone.html` 这一个文件传到 iPhone（微信文件传输助手 / AirDrop / 网盘都行），在「文件」App 里点它，选 Safari 打开即可。所有代码都内嵌在这一个文件里，零依赖、不联网也能开界面。

缺点：不能「添加到主屏幕」当独立 App、无 Service Worker 缓存，iOS 上从「文件」App 打开的页面部分能力受限。**适合先验证功能。**

### 2. 局域网临时用：电脑起服务

在本目录执行：
```bash
python -m http.server 8900 --bind 0.0.0.0
```
手机和电脑连同一 WiFi，Safari 打开 `http://电脑IP:8900/index.html`。注意这是内网地址，且电脑关机就断。

### 3. 长期用：GitHub Pages（推荐）

见下节。永久免费、稳定、可加到主屏幕。

---

## 部署（GitHub Pages）

1. 注册 GitHub 账号，新建一个仓库（比如 `reader`），设为 Public。
2. 把本目录所有文件上传到仓库根目录。
3. 仓库 → Settings → Pages → Source 选 `main` / `root` → Save。
4. 等你拿到 `https://你的用户名.github.io/reader/` 这个链接。

## 手机安装（iPhone）

1. **用 Safari** 打开上面的链接（微信里打开请点「···」→ 在 Safari 中打开）。
2. 点底部分享按钮 → 「添加到主屏幕」→ 命名 → 添加。
3. 从主屏图标打开，全屏运行，没有地址栏。

安卓/电脑版 Chrome 条件符合会自动弹安装提示。

## 加站点

右上角 ＋ → 粘贴站点规则 JSON → 导入。

**Yealico 原生二维码扫不出来**：它的二维码是 `v2:` 私有加密格式（解出是 64 字节二进制，非明文 JSON），无法直接还原。请用明文规则 JSON，获取途径：

- Yealico 官网 <https://yealico.app> 的示例规则（如 Manga Park 那篇）直接复制；
- 在 Yealico 编辑器里查看规则详情，转成 JSON；
- 按下面的格式自己写。

## 规则格式

```json
{
  "name": "站点名",
  "pages": [
    {
      "name": "分区名",
      "listUrl": "https://example.com/list/{page:1}",
      "listRule": {
        "item":   { "selector": ".list li" },
        "title":  { "selector": "h3", "function": "text" },
        "cover":  { "selector": "img", "function": "attr", "param": "src" },
        "idCode": { "selector": "a", "function": "attr", "param": "href" }
      },
      "detailRule": {
        "image": { "selector": "img", "function": "attr", "param": "data-src,src" },
        "video": { "selector": "video source", "param": "src" }
      }
    }
  ]
}
```

- `listUrl` 里的 `{page:1}` 是分页占位符，翻页时自动替换。
- 字段抽取支持 `function: text | attr | html`，`param` 可用逗号分隔多个候选属性，`regex` + `replacement` 做改写。
- `{page:1}` 之外的规则字段尽量跟 Yealico 官网示例保持一致。

## 视频

- 直链 mp4/webm：直接播。
- m3u8：iOS Safari 原生支持；其他浏览器从 CDN 加载 hls.js。
- YouTube/B站平台页：不支持内嵌（CORS/DRM），只能跳官方客户端。

## 抓取代理（重要）

浏览器直连第三方网站会被 CORS 拦截。引擎会依次尝试：直连 → allorigins → codetabs → corsproxy.io。设置里可填自己的代理，格式 `https://your-proxy/?url={url}`。

公共代理不稳定，只适合个人轻量使用。

## 备份

设置 → 导出备份，生成 JSON 存到「文件」App 或 iCloud。iPhone 上 Safari 可能静默清理站点数据，建议导入新规则后、每月、系统更新前各备份一次。恢复用「导入备份」。

## 注意

- 仅供个人学习研究使用，请遵守目标网站条款与当地法律。
- 规则依赖网站结构，网站改版后需更新规则——这是泛化抓取类工具的通病。
