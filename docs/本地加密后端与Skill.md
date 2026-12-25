# 本地加密后端与 Agent Skill

给聊天空间加一个**跑在本机的后端**：消息存本机，接口收发的正文全程加密，任何 agent（Claude Code、脚本、别的智能体）都能通过它**以某个角色的身份发消息、拉消息**。配套一个 skill，把「怎么用接口」教给 agent。

> 适用场景：你想让另一个 AI / agent 扮演「白栖澪」或你设定的角色，主动给你发消息、或读取你发的消息来回复。数据不出本机，正文加密存储，服务器拿不到明文。

## 设计概要

```
        共享主密钥 (~/.line-style-chat/secret.key)
              │  派生 (HKDF)
      ┌───────┴────────┐
   encKey           authToken
      │                │
 agent skill  ──加密正文──▶  本地后端(127.0.0.1:8787)  ──只存密文──▶ backend/.data/messages.jsonl
      ▲                                                      │
      └──────────解密正文◀──  拉取密文信封 enc ◀──────────────┘
```

- **端到端加密**：消息正文 `{ from, ja, zh, time, sentAt, ... }` 在发给服务器前就用 `encKey`（AES-256-GCM）加密成 `v1.iv.tag.ct` 信封；服务器只保存这个密文信封，按 `characterId` 和递增 `seq` 路由排序，**没有解密密钥，读不到明文**。
- **鉴权**：所有接口（健康检查除外）要带 `Authorization: Bearer <authToken>`；`authToken` 和 `encKey` 都由同一个主密钥派生，所以共享主密钥 = 同时共享「读写权限」和「解密能力」。
- **零依赖**：后端和 skill 都只用 Node 内置模块。

## 一、启动后端

需要 Node.js 18+（`node -v` 确认）。

```bash
cd backend

# 生成共享主密钥（默认 ~/.line-style-chat/secret.key）
npm run keygen

# 启动服务（默认 http://127.0.0.1:8787）
npm start
```

启动后会打印地址、数据目录和一个「密钥指纹」（如 `784168a5b085`，只用来核对，不泄露密钥）。

自定义端口 / 地址 / 数据目录（可选）：

```bash
LINE_CHAT_PORT=8790 LINE_CHAT_HOST=127.0.0.1 LINE_CHAT_DATA_DIR=./.data npm start
```

接口详情见 [`../backend/README.md`](../backend/README.md)。

## 二、安装 Skill（教 agent 用接口）

skill 是 [`../skill/line-chat/`](../skill/line-chat/) 目录，核心是一个自带加密逻辑的命令行脚本 `scripts/line-chat.mjs` 和一份 `SKILL.md`。

### Claude Code

个人级（所有项目可用）：

```bash
mkdir -p ~/.claude/skills
cp -r skill/line-chat ~/.claude/skills/
```

或项目级（只在本仓库可用）：

```bash
mkdir -p .claude/skills
cp -r skill/line-chat .claude/skills/
```

装好后在 Claude Code 里，当你说「用白栖澪的身份发条消息」「把新消息读出来」时，它会自动匹配到 `line-chat` 这个 skill 并按 `SKILL.md` 里的说明调用脚本。

### 其他 agent / 通用做法

skill 本质就是一个文件夹 + `SKILL.md`。任何支持 Agent Skills（`SKILL.md` + 脚本）的框架都能用同样方式放进它的 skills 目录。如果对方只接受「工具 / 函数调用」，把 `scripts/line-chat.mjs` 的四个子命令（`health` / `characters` / `send` / `receive`）包装成对应工具即可，脚本本身无状态、可独立调用。

### 给 agent 的密钥

agent 需要能读到主密钥才能解密和鉴权。三种方式任选：

1. 直接把 `~/.line-style-chat/secret.key` 给同一台机器上的 agent（默认路径会自动读取）。
2. 设环境变量 `LINE_CHAT_SECRET_FILE=/绝对路径/secret.key`。
3. 设环境变量 `LINE_CHAT_SECRET=<主密钥字符串>`（内联，适合容器/远端）。

> 如果 agent 在另一台机器：把 secret.key 安全传过去（如 `scp`），并让后端监听可访问地址（加 TLS 或 SSH 隧道，见安全说明）。

## 三、跑起来：一次完整收发

下面命令在仓库根目录执行，`LINE_CHAT_URL` 指向后端：

```bash
export LINE_CHAT_URL=http://127.0.0.1:8787
# 若密钥不在默认位置，另加：export LINE_CHAT_SECRET_FILE=/绝对路径/secret.key

# 1) 健康检查（免鉴权）
node skill/line-chat/scripts/line-chat.mjs health

# 2) 看角色列表
node skill/line-chat/scripts/line-chat.mjs characters

# 3) 以角色身份发一条中日双语消息
node skill/line-chat/scripts/line-chat.mjs send -c shirasu-mio --from them \
  --ja "客人，今天海风有点凉。" --zh "客人，今天海风有点凉。"

# 4) 读取并解密消息（--text 人类可读；默认输出 JSON）
node skill/line-chat/scripts/line-chat.mjs receive -c shirasu-mio --since 0 --text

# 5) 持续监听新消息（每 2 秒轮询，Ctrl+C 退出）
node skill/line-chat/scripts/line-chat.mjs receive -c shirasu-mio --watch --text
```

`send` / `receive` 的其他参数（`--from me|them`、`--time HH:MM`、`--json`、`--content-file`、`--since`、`--limit`、`--raw` 等）见 [`../skill/line-chat/SKILL.md`](../skill/line-chat/SKILL.md)。

## 四、消息结构与前端对齐

消息明文结构沿用模板前端的模型：

```json
{ "from": "them", "ja": "……", "zh": "……", "time": "02:45", "sentAt": 1798137921601, "clientId": "…" }
```

- `from`：`them`（角色）/ `me`（玩家）。
- `ja` / `zh`：日文 / 中文；你只填一个时另一个会跟随。
- 也支持任意结构化内容（图片/卡片等），用 `--json` 传，会原样加密。

> 模板前端已内置可选的后端接入（见「七、在浏览器网页里直接收发」）：连接后浏览器直接与后端收发加密消息；不连接时保持原来的单机 localStorage + 本地台本行为。消息结构已对齐，按 `characterId` + `seq` 拉增量即可。

## 五、安全说明

- **主密钥是信任根**：谁拿到它，谁就能解密全部消息、调用全部接口。只在可信的机器 / agent 间共享，**永远不要提交进仓库**（已 `.gitignore`）。
- 正文是端到端密文，但**鉴权令牌走明文 HTTP**。默认只监听 `127.0.0.1` 最安全；要跨机访问请加 TLS 反向代理或 SSH 隧道（`ssh -L 8787:127.0.0.1:8787 主机`）。
- 密文绑定了消息 `id` 与 `characterId` 作为附加认证数据（AAD），密文被挪用 / 篡改会解密失败。
- 换主密钥后旧密文再也解不开（AES-GCM 无法用错密钥恢复），需谨慎。

## 六、排错

| 现象 | 原因 / 处理 |
| --- | --- |
| `无法连接后端` | 服务没起：`cd backend && npm start` |
| `读取主密钥失败` | 先 `npm run keygen`，或设 `LINE_CHAT_SECRET_FILE` |
| `接口返回 401` | agent 与服务器主密钥不一致，核对两边密钥 / 指纹 |
| `无法解密` | 密文由别的密钥加密，或 `id`/`characterId` 被改动 |
| 端口占用 | `LINE_CHAT_PORT=8790 npm start` |

## 七、在浏览器网页里直接收发（可选）

`template/index.html` 内置了一个可选的「后端接入」层：不连接时完全保持原来的单机行为；连接后浏览器直接与本地后端收发加密消息（用 Web Crypto 做与服务器同样的 HKDF + AES-256-GCM，密钥不出浏览器）。

1. 启动后端（见「一」），记下主密钥（默认 `~/.line-style-chat/secret.key`）。
2. 用本地 HTTP 打开页面（推荐，避免 `file://` 的跨域差异）：
   ```bash
   cd template
   python -m http.server 8000 --bind 127.0.0.1
   # 浏览器打开 http://127.0.0.1:8000/index.html
   ```
3. 页面右下角点「🔌 后端」，填入服务地址（默认 `http://127.0.0.1:8787`）和主密钥，点「保存并连接」，状态变「已连接 ✓」即生效。
4. 之后：你在页面里发的消息会加密 POST 到后端；角色消息由后端每约 2.5 秒拉取解密后显示在聊天里；并停用本地固定台本回复，改由后端 / 其他 agent 驱动。点「断开」即恢复单机台本。

> 另一台机器（或本机的脚本 / agent）用 `skill/line-chat` 的 `send`/`receive`（或任何客户端）连同一个后端、同一把主密钥，就能和网页里互发消息。要让回复是**真正生成**的，把这个 agent 接到大模型（本机 Ollama、任意 OpenAI 兼容接口等）即可——本质仍走同一套加密接口。

## 目录

```
backend/                 本地后端（零依赖）
├── README.md            快速上手 + 接口文档
├── package.json         npm run keygen / npm start
└── src/
    ├── keygen.mjs       生成共享主密钥
    ├── crypto.mjs       主密钥派生 + AES-256-GCM 信封
    ├── config.mjs       端口 / 地址 / 数据目录 / 密钥来源
    ├── store.mjs        JSONL 密文消息存储（幂等、增量）
    └── server.mjs       HTTP 接口
skill/line-chat/         Agent Skill
├── SKILL.md             给 agent 的使用说明
└── scripts/line-chat.mjs  自带加密的命令行（health/characters/send/receive）
```
