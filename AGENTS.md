# Echo Maze · 项目维护约束

## 当前版本

v0.6.0。六个 HTML 入口：

- 游戏 `index.html`
- 竞技榜 `leaderboard.html`
- 管理后台 `admin.html`
- 游戏简介 `intro.html`
- 隐私政策 `privacy.html`
- 服务条款 `terms.html`

原站与部署域名由实际托管环境决定，不在代码中硬编码。

## 不可回归项

- 保持现有奶龙模型、镜像绕序、朝向和 1.25 秒镜头空间突脸。
- 保持 3 层环境配乐、12 个录制音效与署名文件；回声与接触音效由 `src/game/audio-cues.ts` 确定性合成。M／暂停页静音始终有效。
- 墙体重叠端帽是渲染、碰撞、视线、接触检测的共同墙段；沿墙滑动不额外加速、不眩晕、不死亡。
- 固定波心扫描；CPU、小地图、GLSL 使用同一按难度设置的残影寿命。
- 玩家和怪物共享道具；冰冻其他目标，加速／穿墙拾取者；穿墙到期主动脱离实体墙。
- 开始／下一关／重新挑战都生成随机地图；重试保留难度。只有显式 QA 种子锁允许复现。
- 回声只计真正发出；只计首次玩家拾取；计时不含暂停／惊吓／结算。胜利捕获完整不可变局结果后再异步提交，迟回包不更新新局 UI。
- 主页和结算不展示完整排行榜；独立页面不实例化 Three.js 游戏。
- `privacy.html` 与 `terms.html` 必须保持公开可访问且不依赖登录，对外统一使用无扩展名地址 `/privacy`、`/terms`（本地由 Vite 重写，线上由 Cloudflare Pages Pretty URLs 提供），供 Google OAuth 验证与用户查阅。
- 所有难度显示终点直线距离、八向相对方向和转向箭头；只指出目标，不提供绕墙路径。小地图终点旗帜不覆盖网格。
- 勋章权重 1／3／6／10，单难度不重复累积；时间与分数最优各自保留完整真实局，按难度隔离，主指标并列 1、1、3。
- 工业材质严格保留每难度回声记忆与可见距离；墙段实例矩阵必须与碰撞盒相符，纹理、实例、几何按关卡生命周期释放。
- `Cmd+Shift+S`（macOS）或 `Ctrl+Shift+S`（Windows/Linux）从游戏、竞技榜打开管理页；不传播查询参数或 opener，不改变登录态/ACL。

## 云端与发布

- Cloudflare Pages Functions（`functions/api/**`、`server/**`）+ Cloudflare D1（`migrations/0001_init.sql`）+ Google OAuth（PKCE + 同站 `HttpOnly` 会话 Cookie，数据库仅存令牌 SHA-256 哈希）。
- D1 绑定名统一为 `DB`，生产数据库 ID 与 OAuth 密钥仅通过 Cloudflare Pages Dashboard 绑定与配置，不在仓库根目录放置带占位 ID 的 `wrangler.toml`，不硬编码具体项目或域名。
- 设置 `VITE_CLOUD_ENABLED=false` 时必须完全离线，不发起任何云端请求；未绑定后端或未登录时优雅降级为离线游玩。
- 配置表 `game_settings` / 行 `active`：登录用户可读，仅服务端授权管理员可更新（带版本乐观锁校验）。
- 成绩表 `run_records`：登录用户可读和幂等追加（服务端复算计分规则），仅服务端授权管理员可删除；所有账号均无成绩更新接口。后台只能查看/删除，禁止新增、修改、导入成绩。
- 管理员通过服务端环境变量 `ADMIN_EMAILS` / `ADMIN_USER_IDS` 或 D1 `users.is_admin = 1` 授权。客户端 `isAdmin` 仅用于界面提示，所有管理接口必须服务端鉴权。
- 新局 append-only，以 run ID 幂等；保存配置递增 revision 但不删除成绩；清空先原子递增 score epoch，再删除旧 epoch 成绩。
- 当前 `config_revision` / `score_epoch` 以实际配置为准，不得硬编码为永恒常量；前后端共享契约定义于 `src/game/settings-contract.ts`、`src/game/media-contract.ts`、`src/game/scoring.ts`。
- `EchoMazeGame` 使用不可变局内参数和计分快照；新局重新读配置，配置读取失败只运行离线局，不能回连后误入榜。
- 用户可见 tutorial 名称为「新手」，内部 ID 保持稳定。地图、道具、奶龙、回声、勋章、计分均采用后台配置。
- OAuth 回调地址统一为 `<origin>/api/auth/callback`，`next` 跳转路径必须严格限制为同站非 `/api/` 相对路径；写操作接口必须执行同源校验。
- 不提交 `.env.local`、`.dev.vars`、Google OAuth secret 或浏览器会话数据。

## 验证原则

- QA 禁止向生产写测试分数或修改难度。使用 `?test=1&noleaderboard=1`、本地 D1（`npm run dev:cf`）或已登录只读模式。
- 原站存在真实玩家并发操作：比对基线行的字段和时间戳，不要求整库永远行数相等，不删除他人的合法新增成绩。
- 软件渲染不作 FPS 结论；客户端成绩非权威反作弊。
- 自动频谱、截图与像素检查不能冒充真人主观听感或真实硬件性能结论。

## 构建

```bash
npm install
npm run build
npm run dev
npm run db:migrate:local
npm run dev:cf
```
