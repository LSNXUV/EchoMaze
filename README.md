# Echo Maze · 回声迷宫

第一人称网页追逐游戏：在黑暗中记路，回声扫描短时揭示路线，同时暴露位置并引来怪物。

项目默认离线运行；配置 Appwrite 后启用 Google 登录、云端配置和竞技榜。六个入口：游戏、竞技榜、管理后台、游戏简介、隐私政策、服务条款。

## 操作与玩法

- WASD 移动，鼠标转向，Shift 冲刺。
- E、Q、空格或鼠标左键发出回声；冷却中的操作不计回声次数。
- Esc 暂停／返回，M 静音。暂停、惊吓、结算不累计闯关时间。
- 冰冻作用于其他目标，加速与穿墙作用于拾取者。玩家和奶龙从同一池子拾取；怪物拾取不计玩家成绩。
- 普通碰墙阻挡或滑行，不眩晕、不死亡；怪物接触保留正面突脸。
- 开始、下一关和重新挑战生成新地图；重新挑战保留难度，显式测试种子可复现。
- 所有难度显示终点直线距离、八向相对方向和转向箭头；只指出目标，不提供绕墙路径。

## 计分规则 v3

`得分 = max(0, 基础分 + 时间奖励 + 拾取奖励 − 回声扣分)`

`时间奖励 = round(上限 × max(0, 1 − 用时毫秒 / (参考秒数 × 1000)))`

| 难度 | 默认基础分 | 默认参考秒数 | 默认奖励上限 | 默认每次拾取 | 默认每次回声 |
| --- | ---: | ---: | ---: | ---: | ---: |
| 新手 | 1000 | 60 | 500 | +50 | −20 |
| 简单 | 2000 | 180 | 1000 | +90 | −35 |
| 普通 | 3500 | 420 | 1750 | +140 | −55 |
| 困难 | 5500 | 780 | 2750 | +200 | −80 |

管理员可在后台修改上述参数。默认勋章权重 1/3/6/10，同档重复通关不重复叠加。用时和分数最好可能来自不同完整局，不拼接回声、拾取、时间或分数；同指标名次为 1、1、3。

## 后台

- 管理员由 Appwrite 用户 `admin` 标签授权。
- 「关卡参数」可调地图行列、环路概率、奶龙数量/速度/出生安全距离/记忆/回声提速、道具候选数量/保底/生成概率/权重、回声冷却/范围/残影、勋章权重与计分参数。
- 保存参数递增版本，但不删除成绩；下一局加载新配置，进行中的局使用固定参数快照。
- 成绩只支持查看与删除，可按难度及当前/过期参数筛选、分页、单条删除与手动清空。
- 普通账号只能读配置、查询榜单、追加通关成绩；服务器禁止普通账号更新配置、删除成绩。
- 「音乐与勋章」可配置三层背景音乐、回声、死亡突脸与四张勋章资源链接，资源失败回退本站默认。
- 管理页可使用 `Cmd+Shift+S`（macOS）或 `Ctrl+Shift+S`（Windows/Linux）从游戏、竞技榜快速打开。

## 设计与代码

设计参考工业仪表／技术终端与瑞士国际主义网格：黑灰底、单橙强调、小圆角、五档字体 12／14／18／28／40。

- TypeScript + Three.js + DOM UI，Vite 六个 HTML 入口：`index.html`、`leaderboard.html`、`admin.html`、`intro.html`、`privacy.html`、`terms.html`。
- `src/game/EchoMazeGame.ts`：状态、输入、对局快照、计数、结算、提交和配置同步。
- `src/game/config.ts`、`level.ts`：连通随机迷宫、分档配置、道具概率与安全出生。
- `src/game/settings-contract.ts`、`settings.ts`：配置边界、字段定义、版本与批次共享契约。
- `src/game/world.ts`、`industrial-material.ts`、`industrial-textures.ts`：工业材质场景与生命周期管理。
- `src/admin-service.ts`、`src/admin-main.ts`、`admin.html`：身份、配置读写、成绩只读管理及删除。
- `src/game/scoring.ts`、`competition.ts`、`leaderboard.ts`：公开公式、完整单局、当前榜及登录存储。
- 竞技榜和后台不加载游戏画布、模型、音乐或音效。

## 后端配置（Appwrite Cloud + Google 登录）

只有配置了 Appwrite 项目 ID 才会启用登录、云端配置和竞技榜；否则游戏自动离线，不发起云端请求。

1. 在 Appwrite Cloud 创建项目，记录 Project ID，并在 Overview → Platforms 添加 Web 平台：`localhost`、`127.0.0.1` 和最终部署域名。
2. 在 Appwrite Console → Auth → Settings → OAuth2 Providers 启用 Google，填入 Google Cloud OAuth Client 的 Client ID/Secret。Google 的 Authorized redirect URI 使用 Appwrite 控制台显示的回调地址。
3. 复制 `.env.example` 为 `.env.local`，填写 `VITE_APPWRITE_ENDPOINT`（从 Appwrite 控制台复制，区域不同地址不同）与 `VITE_APPWRITE_PROJECT_ID`。
4. 复制 `.env.setup.example` 为 `.env.setup`，填写 Project ID 和 API Key。API Key 只在本地初始化时使用，不要提交。
5. 运行 `npm run setup:appwrite`，创建数据库、表、列、索引、权限和默认配置行。
6. 用 Google 登录一次，把 Appwrite 用户 ID 填入 `.env.setup` 的 `APPWRITE_ADMIN_USER_ID` 后重跑脚本；或在控制台给该用户添加 `admin` 标签。
7. 运行 `npm run dev`。

启动任一入口后，浏览器控制台会输出 `[Appwrite] connected · My first project (...)`。如果输出 `[Appwrite] ping failed`，检查 endpoint、Project ID 和网络；游戏仍会以离线模式继续。默认项目与 endpoint 已写入 `src/appwrite.ts`，也可用 `.env.local` 覆盖。

权限模型：

- `game_settings`：登录用户可读，只有 `admin` 标签可更新。
- `run_records`：登录用户可读和追加，只有 `admin` 标签可删除；所有账号不可更新。
- 前端管理员判断只用于界面提示，真正的权限由 Appwrite 表和行权限执行。

未配置后端时，游戏使用本地默认参数运行，不提交成绩；竞技榜和管理台显示未配置提示。

## Appwrite MCP（可选）

项目根目录的 `.mcp.json` 已加入官方 `https://mcp.appwrite.io`，兼容的 MCP 客户端可直接使用。命令行辅助脚本：

```bash
npm run mcp:appwrite -- context
npm run mcp:appwrite -- tools
npm run mcp:appwrite -- search "create table"
npm run mcp:appwrite -- call <toolName> '<jsonArgs>'
npm run mcp:appwrite -- seed
npm run mcp:appwrite -- users
npm run mcp:appwrite -- admin <projectUserId>
npm run mcp:appwrite -- google
npm run mcp:appwrite -- platforms
npm run mcp:appwrite -- platform <hostname>
```

首次运行会打开浏览器完成 Appwrite OAuth 授权，token 保存在本地 `.appwrite-mcp-auth.json`（已忽略，不要提交）。`google` 命令从 `.env.setup` 读取 `GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET` 并启用 Google Provider。

## 部署（公开域名）

`npm run build` 输出 `dist/`，可部署到任意静态托管。推荐 Cloudflare Pages：

1. 把仓库推到 GitHub，Cloudflare Dashboard → Workers & Pages → Create → Pages → Connect to Git。
2. 构建命令 `npm run build`，输出目录 `dist`，框架预设选 Vite。
3. `.env.production` 已包含公开的 Appwrite endpoint 与 Project ID；使用其他项目时在 Pages 环境变量中覆盖。
4. 部署完成后得到 `https://<project>.pages.dev`；在 Cloudflare Pages 绑定自定义域名即可使用自己的域名。
5. 把域名加入 Appwrite Platforms：
   ```bash
   npm run mcp:appwrite -- platform <你的域名>
   ```
   例如 `npm run mcp:appwrite -- platform echomaze.pages.dev`。自定义域名也要单独添加。
6. Google OAuth 的 Authorized redirect URI 仍然是 Appwrite 的回调地址，不需要改成新域名；但要在 Google Auth Platform → Audience 把应用从 Testing 发布为 Production，否则只有测试用户能登录。

Google OAuth 验证时提交以下公开链接（无需登录即可访问）：

- 隐私政策：`https://echomaze.pages.dev/privacy`
- 服务条款：`https://echomaze.pages.dev/terms`

两个页面复用 `src/styles.css` 与 `src/legal.css`，不加载游戏画布、Three.js 或云端 SDK，也不要求登录。对外链接使用无扩展名地址 `/privacy`、`/terms`；`vite.config.ts` 在开发与预览时重写，构建产物保留 `privacy.html`／`terms.html`，由 Cloudflare Pages 的 Pretty URLs 提供无扩展名访问。不要再添加 `/privacy → /privacy.html` 的 `_redirects` 规则：Pages 会把 `.html` 反向 308 回无扩展名地址，形成无限重定向。政策中的联系方式使用 GitHub Issues；页面内不硬编码部署域名，换自定义域名时只需按上面的步骤把新域名加入 Appwrite Platforms。

### Google OAuth 品牌验证

品牌验证会检查首页可访问、站点归属和隐私政策内容，按顺序处理：

1. 首页：部署完成后再验证，确认 `https://<域名>/` 直接返回 200。首页已包含应用名称、简介、无脚本回退内容与隐私政策入口。
2. 站点归属：Google Search Console → 添加资源 → URL 前缀 → 填写部署域名。选择 HTML 文件验证时，把下载的 `google*.html` 放到 `public/` 后重新部署；或选择 HTML 标记验证，把 `google-site-verification` meta 加到 `index.html`。验证通过后等待 24 小时再重试品牌验证。
3. `pages.dev` 属于公共后缀，若 Search Console 拒绝验证该子域，请绑定自定义域名后验证自定义域名，并把新域名加入 Appwrite Platforms。
4. 隐私政策：`/privacy` 必须无需登录直接访问，且说明数据收集范围、用途、共享、保留期限、删除方式和联系方式。页面已包含 Google 基本资料范围说明与 Google API Services User Data Policy 的 Limited Use 声明。

`base` 保持 `/`，请部署在域名根路径。若主要用户在中国大陆，Google 登录与 Appwrite Cloud（FRA）可能访问不稳定，需要单独评估网络与合规方案。

## 构建与运行

```bash
npm install
npm run dev
npm run build
npm run preview
```

构建保留 `base: '/'`。前端通过 `VITE_APPWRITE_ENDPOINT` 连接 Appwrite Cloud；未配置时自动离线运行。构建产物输出到 `dist/`。

## 保留边界

- 当前仍需键盘与鼠标，手机仅做响应式适配，不代表触摸游戏已交付。
- 成绩由浏览器上报，未实现服务端权威反作弊；正式榜没有测试通关成绩。
- 默认只有一个管理员；提交前版本比对能减少覆盖，但没有数据库条件写入，严格同时保存仍可能竞态。
- 随机地图用时可比性和长期真人难度平衡仍需持续评估。
- 新手为可跳过的低压关，不含脚本式引导；没有死亡路径回放。
