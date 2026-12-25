/**
 * Public, login-independent Privacy Policy (/privacy) and Terms of Service (/terms) SPA views.
 * Preserves all official legal wording and Google OAuth Limited Use disclosures verbatim.
 */

export interface MountedView {
  dispose(): void;
}

const PRIVACY_HTML = `
<div class="page-shell legal-shell">
  <header class="page-topbar">
    <a class="btn-ghost nav-back" href="/" data-sfx="back">
      <svg class="ui-icon" viewBox="0 0 20 20" aria-hidden="true"><path d="M12.5 4.5 7 10l5.5 5.5" /></svg>
      <span>返回迷宫</span>
    </a>
    <span class="topbar-crumb mono">ECHO MAZE · PRIVACY</span>
    <div class="topbar-actions">
      <a class="btn-ghost" href="/terms">服务条款</a>
      <a class="btn-ghost" href="/leaderboard">竞技榜</a>
    </div>
  </header>

  <article class="legal-document">
    <header class="legal-hero glass-card">
      <div class="legal-eyebrow mono">PRIVACY POLICY · 公开透明</div>
      <h1>回声迷宫 · 隐私政策</h1>
      <p class="legal-lead">本政策说明回声迷宫（以下简称“本游戏”）在你使用游戏、竞技榜和管理后台时如何处理你的信息。本游戏可完全离线游玩，只有在主动使用 Google 登录后才会涉及账号和对局数据。</p>
      <div class="legal-meta mono">
        <span class="meta-chip">生效日期：2026-12-24</span>
        <span class="meta-chip">版本：v2</span>
        <span class="meta-chip">适用站点：本游戏公开网页版</span>
      </div>
      <div class="legal-summary">
        <strong>English summary.</strong> Echo Maze is a free browser game. You can play offline without an account. If you sign in with Google, we receive only basic profile scopes (openid, email, profile) and store your Google account ID, display name and email address, plus the run records you submit, in Cloudflare D1 via Cloudflare Pages Functions to provide the leaderboard and personal records. We do not access Gmail, Drive, Calendar or other Google services. Our use of Google user data complies with the Google API Services User Data Policy, including its Limited Use requirements: we do not sell the data, use it for advertising, use it to determine creditworthiness, or use it to train generalized AI/ML models. We do not show third-party ads or run third-party analytics. You can request deletion via GitHub Issues.
      </div>
    </header>

    <div class="legal-sections">
      <section class="legal-card glass-card">
        <h2><span class="index mono">01</span>不登录时</h2>
        <p>不登录也可以游玩全部关卡。此时本游戏不创建账号、不上传成绩，也不发起与账号相关的云端请求；排行榜和管理后台仅显示未登录状态。</p>
        <p>游戏会在你的浏览器本地保存各难度的勋章记录（<code>localStorage</code> 中以 <code>echomaze.medals.</code> 开头的键），仅用于在菜单展示你本机的通关进度。你可以通过浏览器设置随时清除。</p>
      </section>

      <section class="legal-card glass-card">
        <h2><span class="index mono">02</span>登录后收集的信息</h2>
        <p>当你选择“使用 Google 登录”时，登录由 Google 完成，本游戏不会接触你的 Google 密码。登录后我们接收并存储以下信息：</p>
        <div class="table-scroll">
          <table class="legal-table">
            <thead><tr><th>类别</th><th>内容</th><th>用途</th></tr></thead>
            <tbody>
              <tr><td>账号标识</td><td>Google 账号唯一标识（sub）、Google 提供的显示名称和邮箱地址</td><td>识别账号、展示榜单名称、判断管理员身份</td></tr>
              <tr><td>对局记录</td><td>成绩 ID、用户 ID 与名称、难度、用时、回声次数、拾取次数、得分、地图种子、规则版本、配置版本、成绩批次、提交时间</td><td>生成竞技榜、我的成绩、勋章与个人排名</td></tr>
              <tr><td>会话信息</td><td>同站 <code>HttpOnly</code> 会话 Cookie 及其服务端哈希值</td><td>保持登录状态并防范会话劫持</td></tr>
            </tbody>
          </table>
        </div>
        <p>竞技榜只展示你的显示名称与成绩数据，不展示邮箱。管理后台仅向被授予管理员标签的账号开放成绩查看与删除能力。</p>
        <p>本游戏不使用第三方广告、行为分析或跨站追踪脚本，也不会收集通讯录、精确位置、设备文件或支付信息。</p>
      </section>

      <section class="legal-card glass-card">
        <h2><span class="index mono">03</span>Google 用户数据与有限使用</h2>
        <p>登录时仅请求 Google 的基本资料范围（<code>openid</code>、<code>email</code>、<code>profile</code>），用于确认身份、生成账号标识和显示竞技榜昵称。本游戏不会请求或访问 Gmail、Google Drive、Calendar、Contacts 或其他 Google 服务中的数据，也不会读取你的邮件、文件或日历内容。</p>
        <p>对从 Google API 获得的用户数据，我们遵循 <a href="https://developers.google.com/terms/api-services-user-data-policy" target="_blank" rel="noopener noreferrer">Google API Services User Data Policy</a>，包括其中的 Limited Use（有限使用）要求：</p>
        <ul>
          <li>仅将数据用于提供或改进本游戏中你可见的功能，包括登录、个人成绩与竞技榜。</li>
          <li>不将数据出售给第三方，不用于广告、广告个性化或类似的商业目的。</li>
          <li>不使用数据判断信用度、提供贷款，也不用于训练或改进通用的 AI／机器学习模型。</li>
          <li>除为提供服务所必需的基础设施处理方、你明确同意、法律要求或保护人身与财产安全外，不向第三方转移数据。</li>
          <li>仅在为你提供或改进用户可见功能、遵守法律、保护安全或经你明确同意时人工读取数据；不会为其他目的读取。</li>
        </ul>
        <p>你可以随时退出登录，并按第 12 节的方式请求删除账号与成绩数据。删除完成后，本游戏不再保留你 Google 资料的数据副本。</p>
      </section>

      <section class="legal-card glass-card">
        <h2><span class="index mono">04</span>信息的用途</h2>
        <ul>
          <li>提供 Google 登录、会话保持与退出登录。</li>
          <li>记录并展示通关成绩、个人最好成绩、排名与勋章。</li>
          <li>让管理员调整关卡与计分参数，并清理异常或无效成绩。</li>
          <li>排查故障、防止滥用，并维持排行榜的可用性。</li>
        </ul>
        <p>我们不会将你的信息出售、出租，也不会用于广告定向或与上述目的无关的画像分析。</p>
      </section>

      <section class="legal-card glass-card">
        <h2><span class="index mono">05</span>存储位置与共享</h2>
        <p>数据存储于本站部署所绑定的 Cloudflare D1 数据库，并通过同站 Cloudflare Pages Functions 提供接口服务。Google 仅在你主动登录时参与身份验证，其自身的数据处理受 Google 隐私政策约束。</p>
        <p>除以下情形外，我们不会向第三方提供你的信息：</p>
        <ul>
          <li>为运行服务所必需的基础设施提供方（Cloudflare Pages / D1 托管平台）。</li>
          <li>依据适用法律、司法或监管机关的合法要求。</li>
          <li>为保护用户、运营者或公众的人身与财产安全所必需。</li>
        </ul>
        <p>竞技榜属于公开功能：登录用户可以看到榜单上其他玩家的显示名称与成绩。请不要在显示名称中填写你不希望公开的信息。</p>
      </section>

      <section class="legal-card glass-card">
        <h2><span class="index mono">06</span>Cookie 与本地存储</h2>
        <p>本游戏不使用广告或统计 Cookie。登录后站点会设置必要的同站 <code>HttpOnly</code> 会话 Cookie（<code>echomaze_session</code>）以维持登录状态，登录跳转期间会短暂使用防 CSRF 校验 Cookie（<code>echomaze_oauth</code>）；本地存储仅保存勋章进度等游戏偏好。清除浏览器站点数据会同时退出登录并清除本地勋章记录。</p>
      </section>

      <section class="legal-card glass-card">
        <h2><span class="index mono">07</span>保留期限</h2>
        <p>账号与对局记录在账号存续期间保留，直至你请求删除、管理员清理无效成绩，或本服务停止运营。停止运营时，我们会在合理期限内删除或匿名化相关数据。</p>
      </section>

      <section class="legal-card glass-card">
        <h2><span class="index mono">08</span>安全措施</h2>
        <p>站点通过 HTTPS 传输数据，会话凭证采用 <code>HttpOnly</code> Cookie 并在数据库中仅保存 SHA-256 哈希值；服务端接口限制普通账号只能读取配置、查询榜单和追加自己的通关记录，成绩不可编辑，配置修改与成绩删除仅限服务端授权的管理员。但请注意，本游戏成绩由浏览器上报，不具备服务端权威反作弊能力，排行榜数据仅用于娱乐性比较。</p>
      </section>

      <section class="legal-card glass-card">
        <h2><span class="index mono">09</span>未成年人</h2>
        <p>本游戏包含追逐与突然出现的惊吓画面，建议未成年人谨慎游玩。若你未达到所在地区可自行同意数据处理的年龄，请在监护人同意后使用 Google 登录功能。</p>
      </section>

      <section class="legal-card glass-card">
        <h2><span class="index mono">10</span>你的权利</h2>
        <ul>
          <li>随时点击“退出登录”结束会话。</li>
          <li>在竞技榜与“我的成绩”中查看与你账号关联的成绩。</li>
          <li>通过下方联系方式请求访问、更正或删除你的账号与成绩数据。</li>
          <li>撤回同意：停止使用登录功能即可；撤回不影响此前基于同意所作处理的合法性。</li>
        </ul>
        <p><strong>如何删除数据：</strong></p>
        <ol>
          <li>在游戏菜单或竞技榜点击“退出登录”。</li>
          <li>前往 <a href="https://github.com/LSNXUV/EchoMaze/issues" target="_blank" rel="noopener noreferrer">GitHub Issues</a> 新建 issue，标题注明“数据删除”。</li>
          <li>提供竞技榜显示名称或登录邮箱以定位账号；不要在公开 issue 中填写密码、验证码或身份证明。</li>
          <li>我们核实后删除账号关联的成绩与资料，并在 issue 中确认；通常 30 天内完成。</li>
        </ol>
        <p>为避免误删，我们可能要求你从待删除的账号发起验证。删除后竞技榜上对应的成绩与名次会一并消失。</p>
      </section>

      <section class="legal-card glass-card">
        <h2><span class="index mono">11</span>政策变更</h2>
        <p>本政策可能随功能或法规变化更新。重大变更会在本页面更新生效日期并以显著方式提示。继续使用本游戏即表示你接受更新后的政策。</p>
      </section>

      <section class="legal-card glass-card">
        <h2><span class="index mono">12</span>联系我们</h2>
        <p>隐私问题、数据访问或删除请求，请通过 GitHub Issues 提交：<a href="https://github.com/LSNXUV/EchoMaze/issues" target="_blank" rel="noopener noreferrer">github.com/LSNXUV/EchoMaze/issues</a>。请在标题中注明“隐私”或“数据删除”，并仅提供定位账号所需的最少信息，不要公开密码、验证码或其他敏感内容。</p>
      </section>
    </div>

    <footer class="page-footer">
      <span class="mono">回声迷宫 · 隐私政策 v2 · 2026-12-24</span>
      <nav class="legal-links" aria-label="相关文档">
        <a href="/privacy" aria-current="page">隐私政策</a>
        <span aria-hidden="true">·</span>
        <a href="/terms">服务条款</a>
        <span aria-hidden="true">·</span>
        <a href="/">返回游戏</a>
      </nav>
    </footer>
  </article>
</div>
`;

const TERMS_HTML = `
<div class="page-shell legal-shell">
  <header class="page-topbar">
    <a class="btn-ghost nav-back" href="/" data-sfx="back">
      <svg class="ui-icon" viewBox="0 0 20 20" aria-hidden="true"><path d="M12.5 4.5 7 10l5.5 5.5" /></svg>
      <span>返回迷宫</span>
    </a>
    <span class="topbar-crumb mono">ECHO MAZE · TERMS</span>
    <div class="topbar-actions">
      <a class="btn-ghost" href="/privacy">隐私政策</a>
      <a class="btn-ghost" href="/leaderboard">竞技榜</a>
    </div>
  </header>

  <article class="legal-document">
    <header class="legal-hero glass-card">
      <div class="legal-eyebrow mono">TERMS OF SERVICE · 使用协议</div>
      <h1>回声迷宫 · 服务条款</h1>
      <p class="legal-lead">本条款是你与回声迷宫运营者之间关于使用本游戏的约定。开始游戏、登录账号或使用竞技榜，即表示你已阅读并同意本条款。</p>
      <div class="legal-meta mono">
        <span class="meta-chip">生效日期：2026-12-24</span>
        <span class="meta-chip">版本：v2</span>
        <span class="meta-chip">适用站点：本游戏公开网页版</span>
      </div>
      <div class="legal-summary">
        <strong>English summary.</strong> Echo Maze is provided free of charge “as is”. Use it lawfully, do not cheat or disrupt the service, and understand that scores are submitted by the browser and are not authoritative. Google sign-in is optional. The service may change or stop at any time. These terms are governed by the laws of the People's Republic of China.
      </div>
    </header>

    <div class="legal-sections">
      <section class="legal-card glass-card">
        <h2><span class="index mono">01</span>接受条款</h2>
        <p>访问或使用本游戏即表示你同意本条款及<a href="/privacy">隐私政策</a>。若你不同意，请停止使用本服务。若你未满 18 周岁，请在监护人陪同下阅读并决定是否使用。</p>
      </section>

      <section class="legal-card glass-card">
        <h2><span class="index mono">02</span>服务说明</h2>
        <p>回声迷宫是一款免费的第一人称网页追逐游戏，在浏览器中运行。离线模式下无需账号即可游玩；登录 Google 后可记录成绩、参与竞技榜。本服务不提供任何付费项目，也不承诺永久可用。</p>
        <p>游戏包含追逐、突然出现的画面与音效，建议对强光、闪烁或突发音效敏感的玩家谨慎游玩，并可随时按 <code>M</code> 静音或离开游戏。</p>
      </section>

      <section class="legal-card glass-card">
        <h2><span class="index mono">03</span>账号与登录</h2>
        <ul>
          <li>账号通过 Google OAuth 登录，由本站服务端接口完成会话管理；你应妥善保管自己的 Google 账号。</li>
          <li>不得冒用他人身份、共享账号代刷成绩，或以自动化方式批量创建账号。</li>
          <li>你可以随时退出登录。账号与相关成绩的删除方式见隐私政策。</li>
          <li>因你未妥善保管账号导致的损失，由你自行承担；我们会在合理范围内提供协助。</li>
        </ul>
      </section>

      <section class="legal-card glass-card">
        <h2><span class="index mono">04</span>使用规则</h2>
        <p>你同意不会实施以下行为：</p>
        <ul>
          <li>修改、伪造或注入成绩数据，使用脚本、外挂、内存修改等方式获取不当排名。</li>
          <li>攻击、扫描、压测或以其他方式干扰本站及 Cloudflare Pages、D1 等基础设施。</li>
          <li>绕过管理权限、尝试未授权访问他人账号或管理后台。</li>
          <li>在显示名称或提交内容中发布违法、侮辱、仇恨、色情、暴力或侵犯他人权益的信息。</li>
          <li>以爬虫或自动化程序大量抓取榜单数据，影响其他玩家正常使用。</li>
          <li>违反适用法律法规或侵犯他人合法权益的其他行为。</li>
        </ul>
        <p>违反上述规则时，我们可删除相关成绩、限制或终止账号使用，无需事先通知，并保留依法追究责任的权利。</p>
      </section>

      <section class="legal-card glass-card">
        <h2><span class="index mono">05</span>成绩与排行榜</h2>
        <p>成绩由玩家浏览器计算并上报，服务端仅做规则一致性校验，不构成权威反作弊系统。我们可对明显异常、重复或无效的成绩进行清理，并可能在不另行通知的情况下调整榜单规则、参数版本或历史成绩的展示范围。</p>
        <p>排行榜仅用于娱乐性比较，名次、勋章与个人纪录不构成任何财产权益，也不保证长期保留。参数调整后，旧版本成绩可能不再参与当前排名，但不会因此自动删除。</p>
      </section>

      <section class="legal-card glass-card">
        <h2><span class="index mono">06</span>知识产权</h2>
        <p>本游戏的代码、界面、关卡设计、文字与美术素材归运营者或相应权利人所有。你可以为个人游玩目的使用本服务，但不得未经许可复制、分发、出售或用于商业目的。</p>
        <p>游戏使用的第三方音频与模型素材遵循其各自许可，来源与署名见仓库中的 <code>public/audio/ATTRIBUTION.md</code> 及相关资源说明。开源依赖遵循其各自的开源许可证。</p>
      </section>

      <section class="legal-card glass-card">
        <h2><span class="index mono">07</span>免责声明</h2>
        <p>本服务按“现状”和“可用”状态提供。我们尽力保持服务稳定，但不保证不中断、无错误或完全安全，也不保证任何特定成绩、排名或数据不会丢失。</p>
        <p>因网络、设备、浏览器兼容性、第三方服务（Google、Cloudflare 等基础设施）故障或不可抗力导致的中断、数据丢失或体验异常，我们在法律允许的范围内不承担责任。</p>
      </section>

      <section class="legal-card glass-card">
        <h2><span class="index mono">08</span>责任限制</h2>
        <p>在适用法律允许的最大范围内，对于因使用或无法使用本服务产生的间接、附带、特殊或惩罚性损失，我们不承担责任。本条款不排除或限制依法不得排除或限制的责任，包括因故意或重大过失造成的人身损害责任。</p>
      </section>

      <section class="legal-card glass-card">
        <h2><span class="index mono">09</span>服务变更与终止</h2>
        <p>我们可随时新增、修改、暂停或终止部分或全部功能，包括关卡参数、排行榜规则、登录方式与素材配置。重大变更会在站内以合理方式提示。服务终止后，我们将按隐私政策处理相关数据。</p>
      </section>

      <section class="legal-card glass-card">
        <h2><span class="index mono">10</span>适用法律与争议解决</h2>
        <p>本条款适用中华人民共和国法律（不含冲突法规则）。因本条款或本服务产生的争议，双方应先友好协商；协商不成的，可向运营者所在地有管辖权的人民法院提起诉讼。</p>
      </section>

      <section class="legal-card glass-card">
        <h2><span class="index mono">11</span>条款更新与联系方式</h2>
        <p>我们可能更新本条款，更新后的条款自本页面公布之日起生效。继续使用本游戏即表示你接受更新后的条款。</p>
        <p>有关本条款的问题，请通过 GitHub Issues 提交：<a href="https://github.com/LSNXUV/EchoMaze/issues" target="_blank" rel="noopener noreferrer">github.com/LSNXUV/EchoMaze/issues</a>。</p>
      </section>
    </div>

    <footer class="page-footer">
      <span class="mono">回声迷宫 · 服务条款 v2 · 2026-12-24</span>
      <nav class="legal-links" aria-label="相关文档">
        <a href="/privacy">隐私政策</a>
        <span aria-hidden="true">·</span>
        <a href="/terms" aria-current="page">服务条款</a>
        <span aria-hidden="true">·</span>
        <a href="/">返回游戏</a>
      </nav>
    </footer>
  </article>
</div>
`;

export function mountPrivacyView(container: HTMLElement): MountedView {
  document.title = '回声迷宫 · 隐私政策';
  container.innerHTML = PRIVACY_HTML;
  return {
    dispose() {
      container.replaceChildren();
    },
  };
}

export function mountTermsView(container: HTMLElement): MountedView {
  document.title = '回声迷宫 · 服务条款';
  container.innerHTML = TERMS_HTML;
  return {
    dispose() {
      container.replaceChildren();
    },
  };
}
