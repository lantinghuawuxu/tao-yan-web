# 协作说明

仓库：https://github.com/lantinghuawuxu/tao-yan-web
线上：https://lantinghuawuxu.github.io/tao-yan-web/

## 你的权限

你是 **write** 协作者：可以推分支、开 PR、改代码，不能改仓库设置。

**不能推 `main`**——分支保护会直接拒绝（报 `protected branch` 或 `GH006`）。
日常改动推 `dev` 就行，见下面「一次改动的流程」。

`main` 一有提交就自动构建并部署到线上，所以必须由维护者把关。

## 第一次配置

```bash
git clone https://github.com/lantinghuawuxu/tao-yan-web.git
cd tao-yan-web
npm ci
npm run dev
```

推送凭据二选一：

- 装了 GitHub CLI：`gh auth login`，选 HTTPS + 浏览器登录
- 没装：用 GitHub Desktop 打开这个目录登录

本机对 GitHub HTTPS 有 TLS 干扰的话，改走 SSH over 443：

```
# ~/.ssh/config
Host github.com
  HostName ssh.github.com
  Port 443
  User git
```

## 一次改动的流程

### 最省事：推到 dev（推荐）

```bash
git switch main
git pull
git switch dev         # 第一次会自动跟踪 origin/dev

# 改代码……

npm run build
git add -A
git commit -m "改了什么、为什么"
git push origin dev
```

推上去会自动开一个 PR 到 main，CI 自动跑。**你不用管 PR**，维护者审完合并。

`dev` 不受保护、不部署，推坏了不影响线上。**唯一不能推的是 `main`。**

### 标准：自己的分支 + PR

```bash
git switch main
git pull
git switch -c fix/一句话说明

# 改代码……

npm run build          # 必须过，和 CI 跑的是同一件事
git add -A
git commit -m "改了什么、为什么"
git push -u origin fix/一句话说明
gh pr create --fill
```

PR 上会自动跑 CI（`npm ci` → lint → build → 敏感文件检查）。
**CI 红了我不会合**，先在本地复现修掉。

### 传不上去时对照报错

| 报错关键字 | 原因 | 处理 |
| --- | --- | --- |
| `protected branch` / `GH006` | 推的是 `main` | 改推 `dev` |
| `Support for password authentication was removed` | 拿账号密码当凭据 | `gh auth login`，或用 Personal Access Token 当密码 |
| `Permission to ... denied` | 登上了别的 GitHub 账号 | `gh auth status` 核对，`gh auth switch` 换回来 |
| `Could not resolve host` / 连接超时 / 443 | 网络到 GitHub 不通 | 改走 SSH over 443，见「第一次配置」 |
| `non-fast-forward` / `rejected` | 本地落后远端 | `git pull --rebase` 后再推 |

## 提交前自查

- `npm run build` 本地通过（含 tsc 类型检查、资源存在性检查、产物体积上限 21MB）
- 没有提交 `dist/`、`node_modules/`、`docs/授权文件/`
- 新增的 `public/` 资源用 `asset()` 包裹，路径写相对路径（GitHub Pages 是子路径托管）
- 改了 3D 相关代码：先读 README 的「3D 雕刻的几条硬约定」，那几条都是踩过坑的
- `CHANGELOG.md` 顶部加了本次条目（有实质改动时）

## 写日志

每次有实质改动，在 `CHANGELOG.md` 最上面加一条，写清三件事：

1. **做了什么**——改了哪、变成什么样
2. **为什么**——解决什么问题、依据是什么
3. **怎么验证的**——跑了什么命令、看了哪些数值

修 bug 必须记根因。下一个人踩同一个坑时，这条就是省下的一天。
纯格式调整、错别字不用记。

## 关于 Codex

**Codex 的 GitHub App 改不了这个仓库，不是权限不够，是归属问题。**

App 的仓库授权按「仓库所属账号」走。仓库在 `lantinghuawuxu` 个人账号下，
只有这个账号安装 App 并勾选仓库，Codex 云端才看得见它。你在自己账号装 Codex，
仓库列表里不会出现 `tao-yan-web`——所以云端任务开不出 PR。

正确用法是**本地跑 Codex**，它改本地文件，你正常 commit + push：

```bash
npm i -g @openai/codex
cd tao-yan-web
codex
```

或者用 IDE 里的 Codex 插件，同样是改本地工作区。

## 改动边界

- `src/components/Carve3D.tsx`：雕刻核心，改动风险最高，改完必须在真机上看一遍（桌面 + 手机各一次）
- `src/components/inkstoneGeometry.ts`：几何参数会影响比例与取景，别单独调一个数就交
- `tools/bake_stone.py`：石料调色只改这里，不要在运行时叠色（README 有说明）
- `public/textures/`：体积敏感，新增贴图注意 `dist` 总量上限 21MB
