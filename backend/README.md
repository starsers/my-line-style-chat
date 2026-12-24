# 本地加密消息后端

给「LINE 风格聊天空间」配套的**本地后端**：把聊天消息存在本机，开一组**带加密**的收发接口，让其他 agent（或任何脚本）能以某个角色的身份发消息、拉消息。

- **零第三方依赖**：只用 Node 内置模块，`npm install` 都不用。
- **端到端加密**：消息正文用共享主密钥做 AES-256-GCM 加密；服务器只存密文、按 `characterId` / 递增 `seq` 路由排序，**无法读取明文**。
- **鉴权**：所有接口（`/api/health` 除外）需 `Authorization: Bearer <authToken>`，token 由同一个主密钥派生。
- **默认只监听 `127.0.0.1`**，端口 `8787`。

> 搭配的 agent Skill 在 [`../skill/line-chat/`](../skill/line-chat/)。完整安装教程见 [`../docs/本地加密后端与Skill.md`](../docs/本地加密后端与Skill.md)。

## 环境要求

Node.js 18 或更高（`node -v` 确认）。无需数据库、无需 npm 依赖。

## 快速开始

```bash
cd backend

# 1) 生成共享主密钥（默认写到 ~/.line-style-chat/secret.key）
npm run keygen

# 2) 启动服务（默认 http://127.0.0.1:8787）
npm start
```

`npm run keygen` 会打印一个「指纹」（如 `784168a5b085`）。把 `~/.line-style-chat/secret.key` 这个文件（或它的内容）交给需要收发消息的 agent，它们就能解密和调用接口。**这个密钥是全系统信任根，切勿提交到仓库。**

## 配置（环境变量，均可选）

| 变量 | 作用 | 默认 |
| --- | --- | --- |
| `LINE_CHAT_PORT` | 监听端口 | `8787` |
| `LINE_CHAT_HOST` | 监听地址 | `127.0.0.1` |
| `LINE_CHAT_DATA_DIR` | 消息数据目录 | `backend/.data` |
| `LINE_CHAT_SECRET` | 主密钥字符串（内联，优先级最高） | — |
| `LINE_CHAT_SECRET_FILE` | 主密钥文件路径 | `~/.line-style-chat/secret.key` |
| `LINE_CHAT_MAX_BODY` | 单请求体上限（字节） | `1048576` |

## 接口一览

| 方法 | 路径 | 鉴权 | 说明 |
| --- | --- | --- | --- |
| GET | `/api/health` | 否 | 健康检查 |
| GET | `/api/characters` | 是 | 角色列表 |
| POST | `/api/messages` | 是 | 发送一条**密文**消息 |
| GET | `/api/messages` | 是 | 拉取**密文**消息（增量） |

### POST /api/messages

请求体：

```json
{
  "id": "客户端生成的唯一 id（幂等键）",
  "characterId": "shirasu-mio",
  "enc": "v1.<base64url iv>.<base64url tag>.<base64url ciphertext>",
  "sentAt": 1798137921601
}
```

`enc` 是对消息内容对象（如 `{ from, ja, zh, time, sentAt, clientId }`）用共享密钥加密后的信封。服务器不解密、原样存储，重复 `id` 视为幂等不会重复入库。

返回：`{ ok, id, characterId, seq, duplicate }`（新建返回 201，重复返回 200）。

### GET /api/messages

查询参数：`characterId`（可选）、`sinceSeq`（拉大于该序号的消息，用于增量）、`limit`（默认 100，上限 500）。

返回：`{ ok, messages: [{ id, characterId, seq, sentAt, createdAt, enc }], nextSeq, hasMore }`。调用方拿到后自行用共享密钥解密 `enc`。

## 安全说明

- 消息正文端到端加密，服务器只持有密文；但**鉴权令牌走明文 HTTP**。默认只监听本机，够用；若改监听非本机地址，请加 TLS 或走 SSH 隧道。
- 主密钥决定一切：换密钥后旧密文再也解不开；共享密钥即共享全部读写权限。
- `.data/` 与密钥文件已在 `.gitignore` 中排除。

## 排错

- **读取主密钥失败** → 先 `npm run keygen`，或设 `LINE_CHAT_SECRET_FILE`。
- **端口被占用** → `LINE_CHAT_PORT=8790 npm start`。
- **调用方 401** → 两边主密钥不一致，核对密钥指纹。
- **无法解密** → 密文由别的密钥加密，或 `id` / `characterId` 被改动（密文绑定了两者做附加认证）。
