# 微信公众号草稿箱与 v3.0 每日图文自动化启用指南（LD-G4-02）

本文档说明如何配置微信公众号凭据、IP 白名单，以及启用 Antigravity 本机 3 条定时自动化任务（`07:35` 图文加工、`08:10–12:00` 草稿箱轮询、周五 `22:30` 周度非精选配图清理）。

> **安全红线**：
> - 严禁将 `WECHAT_APPID`、`WECHAT_APPSECRET` 提交至仓库或写入任何日志/Issue/PR。
> - 本机制仅写入微信公众号**草稿箱（`draft/add`）**，**严禁调用任何群发或发布接口**（`freepublish/submit`、`message/mass/*` 等已在代码中硬拦截）。
> - 所有配图严格遵守 [`design/illustration-spec.md`](../../design/illustration-spec.md)（v3.0）与 `D-014` [`design/ASSETS.md`](../../design/ASSETS.md) 溯源登记。

---

## 一、微信公众号凭据与 IP 白名单配置（仅 Human 操作）

1. **获取凭据**：登录 [微信公众平台](https://mp.weixin.qq.com/) → **设置与开发** → **基本配置** → 查看 **开发者ID (AppID)**，生成并记录 **开发者密码 (AppSecret)**。
2. **配置本机公网 IP 白名单**（微信 `stable_token` 强制校验 IP 白名单）：
   - 在本机终端查询当前出口 IP：
     ```bash
     curl -s https://api.ipify.org && echo
     ```
   - 在微信公众平台 **基本配置 → IP白名单** 中填入上述公网 IP 并保存（若家庭/办公宽带重启后公网 IP 变更，需同步更新白名单）。
3. **写入本机 gitignored 环境变量文件**：
   - 在持久化主仓库根目录创建 `.env.local`（`.env.*` 已在 `.gitignore` 中忽略，严禁提交）：
     ```dotenv
     WECHAT_APPID=wx你的AppID
     WECHAT_APPSECRET=你的AppSecret
     ```
4. **凭据就绪前后的 CLI 校验**：
   - **未开通凭据前（纯本地演练）**：
     ```bash
     npm run wechat:draft -- --date=2026-11-29 --dry-run --skip-git-check
     ```
   - **开通凭据后（实测写入草稿箱，可先用已批准日期验证）**：
     ```bash
     npm run wechat:draft -- --date=YYYY-MM-DD --auto-pull
     ```

---

## 二、安装并启用 3 条 Antigravity 本机定时任务

> 定时任务模板位于 [`docs/ops/automations/`](automations/)，严格使用 `CRON_TZ=Asia/Shanghai` 对齐北京时间 `07:30` 开机、`08:30` 黄金发布档与 `12:15` 午休降级档。

### 人工作业清单

- **工作目标**：在本机 `~/.gemini/config/sidecars/` 安装 3 条定时任务并在 Antigravity Automations 面板手动启用。
- **工作链接**：模板目录 [`docs/ops/automations/`](automations/)；本机面板 `sidecar://dashboard`。
- **执行步骤**：
  1. 确认持久化主仓库（非 `.gemini/antigravity/worktrees/` 临时工作区）已合入最新 `main`：
     ```bash
     cd "<YOUR_LOCAL_REPO_DIR>"
     git checkout main && git pull --ff-only origin main
     npm ci
     ```
  2. 先演练渲染配置确认路径无误：
     ```bash
     npm run automations:install -- --repo-dir "<YOUR_LOCAL_REPO_DIR>" --dry-run
     ```
  3. 写入 `~/.gemini/config/sidecars/`（脚本只写 `sidecar.json`，绝不自动修改 `user_config.json`）：
     ```bash
     npm run automations:install -- --repo-dir "<YOUR_LOCAL_REPO_DIR>"
     ```
  4. 打开 Antigravity **Automations** 面板，逐一启用以下 3 条任务：
     - `LexAIDaily — Daily Visuals & Viral Titles (07:35 CST)`（每日 `07:35`）
     - `LexAIDaily — WeChat Draft Box Sync (08:10 CST)`（每日 `08:10–12:55` 每 15 分钟轮询，覆盖 `08:30` 与 `12:15` 档）
     - `LexAIDaily — Weekly Non-Picked Visuals Prune (Fri 22:30 CST)`（每周五 `22:30`）

---

## 三、双段定时任务与周度清理执行说明（含手动补跑命令）

### 1. Task A（每日 `07:35 CST`）— 图文加工与爆款标题

- **前置输入**：`06:00 CST` `daily-collect.yml` 自动创建的 `daily/candidates-YYYY-MM-DD` Draft PR。
- **输出产物**：
  - 单条配图：`design/assets/illustrations/YYYY-MM-DD-{category_slug}-{item_id}.webp`（`1584×672`，`21:9`，WebP `≤ 120 KB`；内置配图额度不足或失败时，优先同分类混合复用前两天 `D-1`、`D-2` 已入库配图，仍不足时再回退仓库内置 `baseline-{category_slug}-v3.webp`）；
  - 公众号封面：`design/assets/covers/YYYY-MM-DD-wechat-cover.jpg`（`900×383`，2.35:1；无新封面底图时同样优先复用近两日无字底图/配图，再回退 `baseline-{category_slug}-v3.webp`）；
  - 每日图文清单与 3 个爆款标题（`≤ 32` 字，标明首选）：`data/visuals/YYYY-MM-DD.json`；
  - D-014 溯源台账：`design/ASSETS.md`；
  - 自动 commit & push 回同一 Draft PR 并在 PR 评论区贴出预览（不触碰 `main`）。
- **手动补跑示例**：
  ```bash
  # 仅演练检查 v3.0 Prompt、标题与清单差异（不写盘）
  npm run visuals:daily -- --date=2026-12-05 --dry-run --offline

  # 若已有 Nano Banana / 本地原图目录，压缩转码并登记台账
  npm run visuals:daily -- --date=2026-12-05 --pre-generated-dir=/tmp/lexai-raw --push --comment-pr
  ```

### 2. Task B（每日 `08:10–12:00 CST` 每 15 分钟轮询，兼容 `12:15` 降级档）— 推微信草稿箱

- **前置条件**：Human 在 `07:40–08:05` 审校并将当日内容合并进 `main`（产生公开 `data/bundles/YYYY-MM-DD.json`）。
- **防呆与幂等锁**：
  - 检查本地分支是否落后 `origin/main`（`--auto-pull` 可在干净 `main` 上自动快进同步，否则拦截报错）；
  - 当日未合并 `main` 时返回 `status=pending_merge` 并等待下一轮；
  - 推送成功后在 `.local/wechat-draft-locks/YYYY-MM-DD.pushed.json` 落盘幂等锁收据，同一期号绝不重复推送（强制重推需显式加 `--force`）。
- **接口调用链**：
  `POST /cgi-bin/stable_token` → `POST /cgi-bin/material/add_material`（上传 `900×383` 封面图）→ `POST /cgi-bin/media/uploadimg`（正文内本地插画转微信图床）→ `POST /cgi-bin/draft/add`（写入草稿箱）。

### 3. 周度非精选配图清理（每周五 `22:30 CST`，衔接 `22:00` Notebook 同步）

- **保留白名单**：`data/notebook-picks.json` 中登记的每周精选 `item_ids` 对应配图（含其复用的历史配图）、`--up-to-window` 默认保留的近两天（`--keep-recent-days 2`）滚动复用缓冲池，以及 5 张 `design/assets/illustrations/baseline-{category_slug}-v3.webp` 基准图。
- **清理动作**：删除其余非精选历史单条配图 `.webp`，将 `data/visuals/*.json` 中对应条目的 `imageUrl` 回退指向 `baseline-{category_slug}-v3.webp`（零 404 裂图），并同步清理 `design/ASSETS.md` 中已删除条目的台账记录。
- **手动演练与执行**：
  ```bash
  # 演练查看将保留与删除的清单（不删文件）
  npm run visuals:prune -- --up-to-window --dry-run --json

  # 执行清理并校验契约与静态构建
  npm run visuals:prune -- --up-to-window --json
  npm run validate:contracts
  ```
