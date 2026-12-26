# Echo Maze · 回声迷宫

第一人称网页追逐游戏：在黑暗中记路，回声扫描短时揭示路线，同时暴露位置并引来怪物。

项目支持完全离线游玩；部署到 **Cloudflare Pages** 并绑定 **Cloudflare D1** 与 Google OAuth 后，启用 Google 登录、云端配置和竞技榜（永久免费，无 7 天无活动自动暂停）。单页应用，包含五个路由：游戏（`/`）、竞技榜（`/leaderboard`）、管理后台（`/admin`）、隐私政策（`/privacy`）、服务条款（`/terms`）。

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

- 管理员由服务端环境变量 `ADMIN_EMAILS` / `ADMIN_USER_IDS` 或 D1 `users.is_admin = 1` 授权。
- 「关卡参数」可调地图行列、环路概率、奶龙数量/速度/出生安全距离/记忆/回声提速、道具候选数量/保底/生成概率/权重、回声冷却/范围/残影、勋章权重与计分参数。
- 保存参数递增版本并采用数据库条件乐观锁更新，不删除成绩；下一局加载新配置，进行中的局使用固定参数快照。
- 成绩只支持查看与删除，可按难度及当前/过期参数筛选、分页、单条/批量删除与手动清空。
- 普通账号只能读配置、查询榜单、追加通关成绩；服务端接口禁止普通账号更新配置、删除成绩，且成绩接口严格 append-only。
- 「音乐与勋章」可配置三层背景音乐、回声、死亡突脸与四张勋章资源链接，资源失败回退本站默认。
- 管理页可使用 `Cmd+Shift+S`（macOS）或 `Ctrl+Shift+S`（Windows/Linux）从游戏、竞技榜快速打开。

## 设计与代码

设计参考工业仪表／技术终端与瑞士国际主义网格：黑灰底、单橙强调、小圆角、五档字体 12／14／18／28／40。

- TypeScript + Three.js + DOM UI，Vite 单页入口 `index.html`，通过客户端路由提供 `/`、`/leaderboard`、`/admin`、`/privacy`、`/terms`。
- `functions/api/**` 与 `server/**`：Cloudflare Pages Functions 后端接口（Google OAuth PKCE 登录、SHA-256 哈希会话 Cookie、D1 配置乐观锁、服务端计分校验、幂等成绩提交与管理员接口）。
- `migrations/0001_init.sql`：Cloudflare D1 SQLite 表结构与索引定义。
- `src/game/EchoMazeGame.ts`：状态、输入、对局快照、计数、结算、提交和配置同步。
- `src/game/config.ts`、`level.ts`：连通随机迷宫、分档配置、道具概率与安全出生。
- `src/game/settings-contract.ts`、`settings.ts`、`media-contract.ts`：前后端共享的配置与素材校验契约。
- `src/game/world.ts`、`industrial-material.ts`、`industrial-textures.ts`：工业材质场景与生命周期管理。
- `src/admin-service.ts`、`src/admin-main.ts`、`admin.html`：身份、配置读写、成绩只读管理及删除。
- `src/game/scoring.ts`、`competition.ts`、`leaderboard.ts`：公开公式、完整单局、当前榜及云端同步。
- 竞技榜和后台不加载游戏画布、模型、音乐或音效。

## 后端与部署（Cloudflare Pages + D1 + Google OAuth）

所有接口挂载在同域名 `/api/*`（Cloudflare Pages Functions），免费额度永久有效且不会因无活动暂停。设置 `VITE_CLOUD_ENABLED=false` 可构建纯离线静态包（不发起任何 `/api/*` 请求）。

### 1. 创建 D1 数据库并执行建表迁移

1. 登录 Cloudflare Dashboard → **Storage & Databases → D1 SQL Database → Create**，新建数据库（例如 `echomaze_db`）。
2. 在数据库页面打开 **Console**，直接粘贴并执行 [`migrations/0001_init.sql`](./migrations/0001_init.sql) 中的全部 SQL（或本地执行 `pnpm exec wrangler d1 execute echomaze_db --remote --file=./migrations/0001_init.sql`）。
   > 首次访问 `/api/settings` 时会自动初始化 `game_settings` 的 `active` 默认配置行，无需额外手动 seed。

### 2. 在 Cloudflare Pages 绑定 D1 与环境变量

1. Cloudflare Dashboard → **Workers & Pages → 选择你的 Pages 项目**（构建命令 `pnpm run build`，输出目录 `dist`）。
2. **Settings → Bindings → Add → D1 database**：
   - Variable name 填写 `DB`（必须为 `DB`）
   - 选择刚创建的 `echomaze_db`（Production 与 Preview 环境均绑定）。
3. **Settings → Variables and Secrets** 添加以下服务端变量（Secret 建议加密保存）：
   - `GOOGLE_CLIENT_ID`：Google OAuth Client ID
   - `GOOGLE_CLIENT_SECRET`：Google OAuth Client Secret（设为 Secret）
   - `ADMIN_EMAILS`：管理员 Google 邮箱，多个用逗号分隔（例如 `you@gmail.com`）
   - 可选 `ADMIN_USER_IDS`：管理员 Google `sub` ID 列表
   - 可选 `APP_ORIGIN`：显式指定线上主域名（默认自动取当前请求 `origin`）
   > 也可以不配置 `ADMIN_EMAILS`，登录一次后在 D1 控制台执行：`UPDATE users SET is_admin = 1 WHERE email = 'you@gmail.com';`
4. 推送代码触发 Cloudflare Pages 重新部署（确保 `functions/` 目录随仓库一起部署）。

### 3. 更新 Google OAuth 回调地址

1. 打开 Google Cloud Console → **Google Auth Platform → Clients**，编辑你的 Web OAuth Client。
2. 在 **Authorized redirect URIs** 中添加你的部署回调地址：
   - 线上：`https://<你的域名>/api/auth/callback`（例如 `https://echomaze.pages.dev/api/auth/callback`，以及自定义域名对应地址）
   - 本地联调：`http://127.0.0.1:8788/api/auth/callback`
3. 在 **Google Auth Platform → Audience** 保持应用为 Production，否则仅测试用户可登录。

权限模型（全部由 `functions/api/*` 服务端强制执行）：

- `game_settings`：登录用户可读，仅管理员可更新（带版本乐观锁）。
- `run_records`：登录用户可读和幂等追加（服务端复算校验分数），所有账号不可更新，仅管理员可删除或递增批次清空。
- `sessions`：仅保存会话令牌的 SHA-256 哈希，客户端持有同站 `HttpOnly; SameSite=Lax` Cookie。

Google OAuth 验证时提交以下公开链接（无需登录即可访问）：

- 隐私政策：`https://<你的域名>/privacy`
- 服务条款：`https://<你的域名>/terms`

两个页面复用 `src/styles.css` 与 `src/legal.css`，不加载游戏画布、Three.js 或云端请求，也不要求登录。对外链接使用无扩展名地址 `/privacy`、`/terms`；`vite.config.ts` 在开发与预览时重写，构建产物保留 `privacy.html`／`terms.html`，由 Cloudflare Pages 的 Pretty URLs 提供无扩展名访问。不要再添加 `/privacy → /privacy.html` 的 `_redirects` 规则：Pages 会把 `.html` 反向 308 回无扩展名地址，形成无限重定向。

### Google OAuth 品牌验证

1. 首页：部署完成后确认 `https://<域名>/` 直接返回 200。首页已包含应用名称、简介、无脚本回退内容与隐私政策入口。
2. 站点归属：Google Search Console → 添加资源 → URL 前缀 → 填写部署域名。若 `pages.dev` 无法验证，请绑定自定义域名后验证。
3. 隐私政策：`/privacy` 无需登录即可访问，并已包含 Google 基本资料范围说明与 Google API Services User Data Policy 的 Limited Use 声明。

`base` 保持 `/`，请部署在域名根路径。若主要用户在中国大陆，Google 登录访问可能不稳定，需要单独评估网络与登录方式。

## 本地开发与联调

```bash
pnpm install
pnpm run build
```

- **纯前端开发（离线模式，热更新）**：
  ```bash
  pnpm run dev
  ```
- **完整本地全栈（Pages Functions + 本地模拟 D1）**：
  1. 复制 `.dev.vars.example` 为 `.dev.vars` 并填入测试用 `GOOGLE_CLIENT_ID`、`GOOGLE_CLIENT_SECRET`、`ADMIN_EMAILS`。
  2. 初始化本地 D1 表结构：
     ```bash
     pnpm run db:migrate:local
     ```
  3. 启动本地 Cloudflare Pages 服务（默认 `http://127.0.0.1:8788`）：
     ```bash
     pnpm run dev:cf
     ```
  4. 如需在 Vite 热更新下代理 `/api/*` 到本地 Wrangler，可另开终端运行：
     ```bash
     CF_API_ORIGIN=http://127.0.0.1:8788 pnpm run dev
     ```

## 保留边界

- 当前仍需键盘与鼠标，手机仅做响应式适配，不代表触摸游戏已交付。
- 成绩由浏览器上报，服务端执行规则与计分一致性校验，未实现服务端权威反作弊；正式榜没有测试通关成绩。
- 随机地图用时可比性和长期真人难度平衡仍需持续评估。
- 新手为可跳过的低压关，不含脚本式引导；没有死亡路径回放。
