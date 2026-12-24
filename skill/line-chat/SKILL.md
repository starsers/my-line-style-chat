---
name: line-chat
description: 通过本地加密后端收发 LINE 风格聊天消息。当需要以某个角色身份发送聊天消息、拉取/监听新消息、或查看角色列表时使用。消息正文用共享主密钥做 AES-256-GCM 端到端加密，服务器只存密文。
---

# line-chat · 本地加密聊天收发 Skill

这个 skill 让 agent 操作一个运行在本机的「LINE 风格聊天后端」，以任意角色身份**发送**与**接收**消息。所有消息正文在发出前用共享主密钥加密（AES-256-GCM），后端只保存密文、按 `characterId` 与递增 `seq` 路由排序，不持有解密密钥。

## 前置条件

1. 本机已装 Node.js 18+（`node -v` 可看到版本）。
2. 后端已启动（见 `backend/README.md`），默认地址 `http://127.0.0.1:8787`。
3. 已和服务器共享同一个**主密钥**文件，默认在 `~/.line-style-chat/secret.key`。
   服务器首次启动前跑过 `cd backend && npm run keygen` 就会生成它；agent 只需读取同一个文件，或通过下面的环境变量提供。

## 配置（三选一，命令行参数优先级最高）

| 变量 | 含义 | 默认 |
| --- | --- | --- |
| `LINE_CHAT_URL` | 后端地址 | `http://127.0.0.1:8787` |
| `LINE_CHAT_SECRET` | 主密钥字符串（内联） | — |
| `LINE_CHAT_SECRET_FILE` | 主密钥文件路径 | `~/.line-style-chat/secret.key` |

也可以用命令行参数覆盖：`--url <地址>`、`--secret <密钥>`。

## 命令

脚本位于本 skill 的 `scripts/line-chat.mjs`。全部命令都用 `node scripts/line-chat.mjs <子命令> …` 调用。

### 健康检查（免鉴权）

```bash
node scripts/line-chat.mjs health
```

### 列出角色

```bash
node scripts/line-chat.mjs characters
```

返回形如 `[{ "id": "shirasu-mio", "jaName": "白栖澪", "zhName": "…", "themeColor": "#6FA8BC" }]`。

### 发送一条消息

```bash
# 以角色（them）身份发一条中日双语消息
node scripts/line-chat.mjs send -c shirasu-mio --from them \
  --ja "客人，今天海风有点凉。" --zh "客人，今天海风有点凉。"

# 以「我」（me）的身份发
node scripts/line-chat.mjs send -c shirasu-mio --from me --ja "我刚到镇上。" --zh "我刚到镇上。"
```

- `-c / --character`：角色 id，必填（如 `shirasu-mio`）。
- `--from`：`them`（角色说）或 `me`（玩家说），默认 `them`。
- `--ja` / `--zh`：日文 / 中文文本；只给一个时两边都用它。
- `--time`：显示时间，默认当前 `HH:MM`。
- 高级：`--json '<完整内容对象 JSON>'` 或 `--content-file <文件>` 可发送任意结构化内容（会原样加密）。
- `--id <id>`：自定义消息 id（默认随机 UUID，重复 id 视为幂等不会重复入库）。

返回示例：

```json
{ "ok": true, "id": "…", "characterId": "shirasu-mio", "seq": 3, "duplicate": false, "content": { … } }
```

### 接收 / 拉取消息

```bash
# 拉某个角色从 seq=0 之后的所有消息，解密后逐行打印 JSON
node scripts/line-chat.mjs receive -c shirasu-mio --since 0

# 人类可读格式
node scripts/line-chat.mjs receive -c shirasu-mio --since 0 --text

# 持续监听新消息（每 2 秒轮询，Ctrl+C 退出）
node scripts/line-chat.mjs receive -c shirasu-mio --watch --text

# 不限定角色，拉全部
node scripts/line-chat.mjs receive --since 0
```

- `--since <seq>`：只取序号大于它的消息（做增量）。配合上次返回的 `nextSeq` 使用。
- `--limit <n>`：单次最多条数，默认 100，上限 500。
- `--watch` / `--interval <秒>`：持续轮询。
- `--raw`：不解密，直接输出密文信封（调试用）。

每条消息输出包含 `seq`、`id`、`characterId`、`sentAt`，以及解密后的 `content`（结构对齐前端消息模型：`{ from, ja, zh, time, sentAt, clientId }`）。

## 典型工作流

```bash
# 1) 确认服务和密钥没问题
node scripts/line-chat.mjs health && node scripts/line-chat.mjs characters

# 2) 记住上次读到的 seq（例如 0），拉新消息
node scripts/line-chat.mjs receive -c shirasu-mio --since 0 --text

# 3) 以角色身份回一条
node scripts/line-chat.mjs send -c shirasu-mio --from them --ja "…" --zh "…"

# 4) 长期挂着监听，有新消息就处理
node scripts/line-chat.mjs receive -c shirasu-mio --since <上次nextSeq> --watch --text
```

## 安全与排错

- **主密钥**是全系统的信任根：谁拿到它谁就能解密所有消息、调用接口。只在你信任的机器/agent 之间共享，**切勿提交到仓库**。
- 后端默认只监听 `127.0.0.1`。若改监听地址，请加 TLS 或走 SSH 隧道——接口正文虽是密文，但 Bearer 令牌走明文。
- 报错「无法连接后端」→ 服务没起，`cd backend && npm start`。
- 报错「读取主密钥失败」→ 先 `cd backend && npm run keygen`，或设置 `LINE_CHAT_SECRET_FILE`。
- 报错「未授权」→ agent 和服务器的主密钥不一致，核对两边的密钥文件/指纹。
- 报错「无法解密」→ 密文是别的密钥加密的（换过主密钥），或消息 id/角色对不上。
