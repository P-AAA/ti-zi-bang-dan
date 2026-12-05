# 部署说明（独立版梯子榜单）

按顺序做一遍，大约 10 分钟。不需要自己的服务器，全程免费（GitHub 免费账号就够）。

## 1. 注册 GitHub 账号（已有就跳过）

打开 https://github.com/signup，按提示注册一个账号，记好用户名和密码。

## 2. 新建仓库并上传文件

1. 登录后点右上角 `+` → `New repository`。
2. Repository name 填一个名字，例如 `ti-zi-bang-dan`（只能用英文字母、数字、横杠）。
3. 选 `Public`（公开仓库才能用免费的 GitHub Pages；选 Private 的话 Pages 要付费）。
4. 点 `Create repository`。
5. 在新仓库页点 `uploading an existing file`（或 `Add file` → `Upload files`），把本压缩包里的**全部文件**拖进去，包括隐藏文件夹 `.github`（如果看不到 `.github`，先确认解压时没有漏掉隐藏文件；Windows 资源管理器里勾选“查看 → 隐藏的项目”就能看到）。
6. 点 `Commit changes` 提交。

上传后仓库里应该有：`index.html`、`data.json`、`README.md`、`SETUP.md`、`scripts/fetch.mjs`、`.github/workflows/refresh.yml`。

## 3. 开启 GitHub Pages（让它变成一个网站）

1. 在仓库页点 `Settings`（设置）。
2. 左侧找到 `Pages`。
3. `Build and deployment` → `Source` 选 `Deploy from a branch`。
4. `Branch` 选 `main`，文件夹选 `/ (root)`，点 `Save`。
5. 等 1–2 分钟，页面上方会出现你的网址，形如 `https://你的用户名.github.io/ti-zi-bang-dan/`。打开它就能看到榜单。

注意：每次更新 `data.json` 后，Pages 需要几分钟才显示新数据，这是 GitHub 的缓存，不是坏了。

## 4. 创建一个 Token（只给这一个仓库，只用来点“刷新榜单”）

“刷新榜单”按钮要调 GitHub 的接口触发 Actions，需要一个 Token。**这个 Token 只用来触发刷新，不需要读你的其他仓库，也永远不要把它发给别人、贴到群里、或提交到仓库里。**

1. 点右上角头像 → `Settings` → 左侧最下方 `Developer settings` → `Personal access tokens` → `Fine-grained tokens`。
2. 点 `Generate new token`。
3. `Token name` 随便填，例如 `ti-zi-bang-dan-refresh`。
4. `Expiration` 选一个有效期（建议 90 天，到期后按同样步骤重新生成一个换上）。
5. `Repository access` 选 `Only select repositories`，只勾这一个仓库（`ti-zi-bang-dan`）。
6. `Permissions` → `Actions` → 勾 `Read and write`（只需要这一项，其他什么都不用勾）。
7. 点 `Generate token`，把显示出来的那串字符复制下来（只显示一次，关掉页面就再也看不到了，丢了就重新生成一个）。

**安全提醒**：这个 Token 能触发你这个仓库的 Actions。不要把它提交到仓库、不要发给别人、不要贴在公开的地方。如果不小心泄露了，去同一个页面把它删掉（Revoke），重新生成一个。

## 5. 在网站上填一次设置

1. 打开你的榜单网址。
2. 点页面上的 `刷新设置` 展开，填三项：
   - owner：你的 GitHub 用户名
   - repo：仓库名（例如 `ti-zi-bang-dan`）
   - Token：上面复制的那串字符
3. 点 `保存到本机浏览器`。

这三项只存在你这台设备的浏览器里（localStorage），不会上传到任何地方；换台设备要重新填一次。

## 6. 点“刷新榜单”，等 1–2 分钟

点页面顶部的 `刷新榜单`：

- 成功触发后页面会显示“正在抓取”，每 15 秒检查一次数据有没有更新；数据更新后自动重排，并显示本次刷新的结果。
- 如果 5 分钟还没等到新数据，可能是 GitHub Pages 缓存延迟：等几分钟手动刷新页面再看。
- 如果提示 Token 无效（401/403）：检查 Token 是不是只给了这一个仓库的 Actions: write 权限，或重新生成一个。
- 如果提示 404：检查 owner / repo 是否填对、仓库里有没有 `.github/workflows/refresh.yml`。

**没有 Token 也能刷新**：直接去仓库页 → `Actions` → 左侧选 `刷新榜单数据` → `Run workflow` → `Run workflow`。跑完后过几分钟打开网站就能看到新数据。

## 7. 每周自动刷新

不用管：仓库里的 `refresh.yml` 已设好每周一 02:00 UTC 自动跑一次，跑完自动提交 `data.json`，网站随之更新。如果某周抓取失败，旧数据会保留，刷新日志里会写明原因。

## 常见问题

- **网站打不开 / 404**：确认 Pages 的 Branch 选的是 `main`、文件夹是 `/ (root)`；刚开启要等 1–2 分钟；仓库必须是 Public。
- **点了刷新，数据没变**：先看页面“?”里的刷新日志——如果写着“数据无变化”，说明各站这周确实没变；如果写着某站失败，说明那站暂时抓不到，旧数据保留。
- **Token 过期了**：按第 4 步重新生成一个，在网站上重新保存即可。
- **想改榜单内容**：直接改 `data.json`（或等自动刷新）；改完提交，几分钟后网站更新。
- **本地双击 index.html 也能看**：页面内置了一份数据，离线也能显示，但那是打包时的数据，不会自动更新；要看最新数据请用网址打开。
