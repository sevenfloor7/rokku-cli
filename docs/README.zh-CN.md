# Rokku CLI

[![npm](https://img.shields.io/npm/v/rokku-cli)](https://www.npmjs.com/package/rokku-cli)

[English](https://github.com/sevenfloor7/rokku-cli/blob/master/README.md)

在终端、Claude Code 和 Codex 里使用你的 [Rokku](https://www.rokku.ai) 账号。

Rokku 是 iPhone 上的个人 AI 助手。装上这个 CLI 后，电脑上的编程 Agent 能帮你：

- 做和改 Rokku 作品（首页上的小应用）
- 管理首页、主题、定时任务、连接器和模型 Key
- 把其他事交给你的 Rokku Agent 去办

所有改动都落在同一个账号里，手机上马上能看到。

- 没有依赖，需要 Node.js 20.11 或更新版本。
- 可以直接在命令行里用，也可以作为 Claude Code 技能、Codex 说明或 MCP 服务使用。
- MIT 许可证。

## 能做什么

| 类别 | 例子 |
| --- | --- |
| 作品 | 新建；拉取源码、检查、推送新版本；看版本历史、回滚到旧版本；放进回收站和恢复；共享码；用量 |
| 作品数据 | 读写作品里存的数据，等待或监听数据变化 |
| 首页 | 放上、拿下、排序、改尺寸；`s` 只显示图标，`m` 显示卡片，`l` 显示宽卡片；`home move --after/--before` 可相对其他作品排序 |
| 主题 | 查看、保存、应用、切换、撤销、分享；添加别人分享的主题 |
| 主题编辑 | `rokku theme values`、`rokku theme set`、`rokku theme generate`、`rokku theme image`、`rokku theme image generate` |
| 头像 | `rokku avatar` |
| 作品说明 | `rokku guide [<dir>]` |
| 定时任务和任务 | 新建、修改、暂停、删除定时任务；查看任务、`rokku task wait <id> [--timeout S]` 等待任务、追加消息、取消任务 |
| 连接器和 Key | 连接第三方服务（OAuth 在浏览器里完成）；删除连接；查看和停掉作品收到的连接器事件；添加自带的模型 Key；切换 Rokku 用的模型或模式；查看 Key 的余额 |
| 聊天、记忆和账户 | 读、搜索、删除聊天消息；只读查看 Rokku 记住的内容；连接外接记忆库（任意远程 MCP 服务）；查看套餐和额度；导出账号 |
| 你的 Rokku Agent | `rokku ask` 发消息并实时显示回复。没有直接命令的事都能交给它，包括在手机上才能做的事（日历、提醒、照片等）；需要你确认时，卡片会出现在手机上 |

做完一整件事后，跑一次 rokku handoff "…"，用一两句话说做了什么、为什么。它会叫醒 Rokku，带上你的说明和账号改动清单（清单 Rokku 自己会拿到）；其他命令不会叫醒它。别每改一项就交接一次，也别用 rokku say 或 rokku ask 来说这件事：它们是以用户的身份说话。

Rokku 的形象（头像）不属于主题：主题只管 App 的样子，任何主题项（包括 Character）都换不了头像。换头像用 rokku avatar：generate 先出最多 3 张候选（用描述、用 --image 附参考图，或两者都给），use <候选 id> 把选中的那张做成 Rokku 的头像；use --describe "…" 跳过候选直接做。每次要几分钟，会用掉 Rokku 额度；重新选回以前用过的候选不花钱，也很快。已经有画好的图，用 rokku avatar upload <文件夹 | 图片.png> 直接换上，马上生效、不花钱（尺寸见 rokku help avatar）。Rokku 从下一次回复起就知道自己的新形象。想换回默认形象，用 rokku ask 跟 Rokku 说。
共享：rokku share <作品> --on 生成共享码，别人在 Rokku App 里用它加入后就能打开这个作品。

改主题不会动你已存的主题。用 --name 给改过的主题起名。rokku theme save 保存：用它来源那份已存主题的名字，就更新那一份；用新名字，就另存一份。

在电脑上改了作品，你的 Rokku Agent 也会知道：每个版本都附一句改动说明，首页的变化也会记下来。在手机上问它「我刚才在电脑上改了什么？」就能得到回答。

## 安装

包发布在 npm：[rokku-cli](https://www.npmjs.com/package/rokku-cli)。

需要 Node.js 20.11 或更新版本（运行 `node -v` 查看）。然后：

```bash
npm install -g rokku-cli
```

在中国大陆，如果 npm 很慢，可以从 npmmirror 镜像安装：

```bash
npm install -g rokku-cli --registry=https://registry.npmmirror.com
```

更新：

```bash
npm install -g rokku-cli@latest
```

`rokku --version` 显示当前装的版本。卸载：`npm uninstall -g rokku-cli`。

以前是用 `git clone` 装的？运行一次 `npm install -g rokku-cli`（会替换掉之前的安装），再运行一遍下面安装技能的命令，之后就可以删掉 clone 下来的目录。

## 登录

```bash
rokku login
```

输入 Rokku 邮箱和收到的验证码。这台电脑会作为一台单独的设备登录，手机不会被登出。在 Rokku App 的设备列表里，它显示为「Rokku CLI on 你的电脑名」，可以在那里撤销，也可以运行 `rokku logout`。

只需登录一次：登录有效期有几周，使用 CLI 时会自动续期。登录仍有效时再运行 `rokku login` 不会有任何改动，也不会发验证码。要换账号，用 `--email` 指定另一个账号的邮箱。

确认登录成功：

```bash
rokku whoami
```

## 接入编程 Agent

### Claude Code

安装技能（技能随 npm 包一起安装，更新 CLI 时技能也会一起更新）：

```bash
mkdir -p ~/.claude/skills && ln -sfn "$(npm root -g)/rokku-cli/skills/rokku" ~/.claude/skills/rokku
```

或者把 CLI 作为 MCP 工具接入：

```bash
claude mcp add rokku -- rokku mcp
```

### Codex

把 Rokku 的说明加进 Codex。这条命令复制的是当前版本的说明；更新 CLI 后，先删掉 `~/.codex/AGENTS.md` 里旧的 Rokku 部分，再运行一次（下面的 MCP 方式不需要这一步）：

```bash
mkdir -p ~/.codex && cat "$(npm root -g)/rokku-cli/agents/AGENTS.md" >> ~/.codex/AGENTS.md
```

或者添加 MCP 服务：

```bash
codex mcp add rokku -- rokku mcp
```

Codex 有两项设置要注意：

- 如果 MCP 服务的 `env` 里设置了 `PATH`，它必须包含 `node` 所在的目录，否则工具不会出现，也不会报错。
- `codex exec` 需要给这个服务设置 `default_tools_approval_mode = "approve"`。默认值 `never` 会拦掉所有工具调用。

### 其他 MCP 客户端

把 `rokku mcp` 作为 stdio 服务运行。

## 快速示例

```bash
rokku creations                                   # 列出作品
rokku pull "Reading List" ./reading-list          # 下载源码
#   ……改文件，或者让编程 Agent 来改……
rokku push "Reading List" ./reading-list --note "按月份给书分组"
rokku home add "Reading List" --size m            # 放上首页
rokku ask "晚上把主题调得暖一点"                    # 交给 Rokku Agent 去办
rokku handoff "阅读清单改成按月份分组，并放上了首页"   # 做完一整件事，叫醒 Rokku 告诉它
```

别人把作品当模板分享给你时，不用账号就能下载：

```bash
npx rokku-cli@latest pull RK-XXXX-XXXX-XXXX ./my-version
```

运行 `rokku help` 查看全部命令和参数，或运行 `rokku help task` 查看单个命令。`rokku ask --image <file>` 可随消息发送图片，最多 4 张。完整的命令清单见[英文说明](https://github.com/sevenfloor7/rokku-cli/blob/master/README.md#commands)。

`<creation>` 可以是作品 id 或标题。读取时可以只写标题的一部分；写入时必须写完整标题，这样作品改名后，不会把数据写错到别的作品里。

## 必须你本人做的事

下面这些步骤是故意留给你、不交给编程 Agent 的：

- **登录：** Agent 会请你自己运行 `rokku login`。
- **回答卡片：** Rokku 需要你做选择、确认或授权时，你在手机上答，或者在自己的终端里运行 `rokku answer <id>`。Agent 只会告诉你卡片在问什么。
- **密钥：** Key、token 和连接器凭据只能从隐藏输入或标准输入读取，不能写在命令参数里。通过 MCP 调用时，需要密钥的命令会拒绝，并请你自己在终端里运行。
- **无法撤销的操作：** 删除主题、定时任务、连接或 Key 前会先确认。脚本里用 `--yes` 跳过确认；MCP 工具调用可以传 `yes`，因为 Agent 调用工具前会先问你。删除聊天消息更严格：只有你本人在终端输入 yes 才会执行，编程 Agent 不能代删。

CLI 使用和 Rokku App 一样的全权限账号会话，请只在自己的电脑上使用。权限更窄的登录方式在计划中。

在 macOS 上，登录凭据存在系统钥匙串里（条目名「rokku-cli」）。其他系统，或者设置了 `ROKKU_TOKEN_STORE=file` 时，存在 `~/.config/rokku/config.json`，文件权限是 0600。`ROKKU_PROFILE=<名字>` 可另存一份登录（比如测试账号），用自己的 `config-<名字>.json` 和钥匙串条目，互不影响。CLI 每天查一次 npm，有新版本会在 stderr 提示；`ROKKU_UPDATE_CHECK=0` 可关掉。

## 费用

CLI 本身和编程 Agent 自己的用量不算 Rokku 的额度。Rokku 替你做的事和在 App 里一样计入 Rokku 用量，包括 `rokku ask` 的回复和它开启的任务，以及部署、运行你的作品。

## 常见问题

- **`npm install -g` 报 `EACCES` 或权限不足：** 你的 Node 是装在系统目录里的。不要用 `sudo`，改用 [nvm](https://github.com/nvm-sh/nvm) 或 Homebrew（`brew install node`）安装 Node，再重新安装。
- **`rokku: command not found`：** npm 的全局 bin 目录不在 `PATH` 里。运行 `npm prefix -g`，把它下面的 `bin` 目录加进 `PATH`。
- **在代理后面：** 在 Node 24.14+ 和 25.4+ 上，CLI 会直接使用 `HTTPS_PROXY` / `HTTP_PROXY`；在 Node 22.21+ 和 24.0–24.13 上，还要设置 `NODE_USE_ENV_PROXY=1`。更老的 Node 用不了代理，连不上 Rokku 时会说明。
- **推送时提示作品已经变了：** 有人或你的 Rokku Agent 发布了更新的版本。先重新 `rokku pull`，再把你的改动加上去。

## 参与开发

见 [CONTRIBUTING.md](https://github.com/sevenfloor7/rokku-cli/blob/master/CONTRIBUTING.md)。

## 许可证

[MIT](https://github.com/sevenfloor7/rokku-cli/blob/master/LICENSE)
