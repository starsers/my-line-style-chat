#!/usr/bin/env node
// line-chat：操作「本地加密聊天后端」的命令行工具（给 agent / skill 用）。
// 自带加密逻辑，无需安装任何依赖；用和服务器相同的主密钥派生加密密钥与鉴权令牌。
//
// 环境变量（都可被命令行参数覆盖）：
//   LINE_CHAT_URL          服务器地址，默认 http://127.0.0.1:8787
//   LINE_CHAT_SECRET       主密钥字符串（内联，优先级最高）
//   LINE_CHAT_SECRET_FILE  主密钥文件路径，默认 ~/.line-style-chat/secret.key
//
// 子命令：
//   health                                      健康检查
//   characters                                  列出角色
//   send   -c <角色id> --from them --ja "…" --zh "…" [--time HH:MM]
//   receive -c <角色id> [--since 0] [--limit 100] [--watch] [--interval 2] [--text] [--raw]
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const HKDF_SALT = "line-style-chat-salt-v1";
const INFO_ENC = "line-style-chat/enc-v1";
const INFO_AUTH = "line-style-chat/auth-v1";
const ENVELOPE_VERSION = "v1";

function deriveKeys(secret) {
  const ikm = Buffer.from(String(secret), "utf8");
  const encKey = Buffer.from(crypto.hkdfSync("sha256", ikm, HKDF_SALT, INFO_ENC, 32));
  const authKey = Buffer.from(crypto.hkdfSync("sha256", ikm, HKDF_SALT, INFO_AUTH, 32));
  return { encKey, authToken: authKey.toString("base64url") };
}

function aadFor(id, characterId) {
  return Buffer.from(`${ENVELOPE_VERSION}|${id}|${characterId}`, "utf8");
}

function encryptContent(content, { id, characterId }, encKey) {
  const plaintext = Buffer.from(JSON.stringify(content), "utf8");
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", encKey, iv);
  cipher.setAAD(aadFor(id, characterId));
  const ct = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  const tag = cipher.getAuthTag();
  return [
    ENVELOPE_VERSION,
    iv.toString("base64url"),
    tag.toString("base64url"),
    ct.toString("base64url"),
  ].join(".");
}

function decryptContent(envelope, { id, characterId }, encKey) {
  const parts = String(envelope).split(".");
  if (parts.length !== 4 || parts[0] !== ENVELOPE_VERSION) throw new Error("密文信封格式不正确");
  const iv = Buffer.from(parts[1], "base64url");
  const tag = Buffer.from(parts[2], "base64url");
  const ct = Buffer.from(parts[3], "base64url");
  const decipher = crypto.createDecipheriv("aes-256-gcm", encKey, iv);
  decipher.setAAD(aadFor(id, characterId));
  decipher.setAuthTag(tag);
  const pt = Buffer.concat([decipher.update(ct), decipher.final()]);
  return JSON.parse(pt.toString("utf8"));
}

function resolveSecret(argVal) {
  if (argVal) return argVal;
  if (process.env.LINE_CHAT_SECRET) return process.env.LINE_CHAT_SECRET.trim();
  const file =
    process.env.LINE_CHAT_SECRET_FILE ||
    path.join(os.homedir(), ".line-style-chat", "secret.key");
  const secret = fs.readFileSync(file, "utf8").trim();
  if (!secret) throw new Error(`主密钥文件为空：${file}`);
  return secret;
}

function resolveUrl(argVal) {
  return (argVal || process.env.LINE_CHAT_URL || "http://127.0.0.1:8787").replace(/\/$/, "");
}

function parseArgs(argv) {
  const pos = [];
  const opts = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith("--")) {
      const key = a.slice(2);
      const next = argv[i + 1];
      if (next !== undefined && !next.startsWith("--")) {
        opts[key] = next;
        i++;
      } else {
        opts[key] = true;
      }
    } else if (a.startsWith("-") && a.length === 2) {
      const key = a.slice(1);
      const next = argv[i + 1];
      if (next !== undefined && !next.startsWith("-")) {
        opts[key] = next;
        i++;
      } else {
        opts[key] = true;
      }
    } else {
      pos.push(a);
    }
  }
  return { pos, opts };
}

function nowHHMM() {
  const d = new Date();
  return String(d.getHours()).padStart(2, "0") + ":" + String(d.getMinutes()).padStart(2, "0");
}

async function api(url, token, method, pathname, body) {
  let res;
  try {
    res = await fetch(url + pathname, {
      method,
      headers: {
        Authorization: `Bearer ${token}`,
        ...(body ? { "Content-Type": "application/json" } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
    });
  } catch (e) {
    throw new Error(
      `无法连接后端 ${url}：${e.message}\n请确认服务已启动：cd backend && npm start`
    );
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`接口返回 ${res.status}：${data.error || "未知错误"}`);
  return data;
}

async function cmdHealth(url) {
  const data = await api(url, "-", "GET", "/api/health");
  console.log(JSON.stringify(data, null, 2));
}

async function cmdCharacters(url, token) {
  const data = await api(url, token, "GET", "/api/characters");
  console.log(JSON.stringify(data.characters, null, 2));
}

async function cmdSend(url, token, encKey, opts) {
  const characterId = opts.c || opts.character;
  if (!characterId) throw new Error("缺少 --character（角色 id，例如 shirasu-mio）");
  const id = opts.id || crypto.randomUUID();

  let content;
  if (opts.json) {
    content = JSON.parse(opts.json);
  } else if (opts["content-file"]) {
    content = JSON.parse(fs.readFileSync(opts["content-file"], "utf8"));
  } else {
    const from = opts.from || "them";
    if (from !== "me" && from !== "them") throw new Error("--from 只能是 me 或 them");
    const ja = opts.ja ?? opts.zh;
    const zh = opts.zh ?? opts.ja;
    if (ja == null) throw new Error("缺少消息内容：用 --ja/--zh 或 --json/--content-file 提供");
    content = {
      from,
      ja: String(ja),
      zh: String(zh),
      time: opts.time || nowHHMM(),
      sentAt: Date.now(),
      clientId: crypto.randomUUID(),
    };
  }

  const enc = encryptContent(content, { id, characterId }, encKey);
  const data = await api(url, token, "POST", "/api/messages", {
    id,
    characterId,
    enc,
    sentAt: content.sentAt,
  });
  console.log(JSON.stringify({ ok: true, ...data, content }, null, 2));
}

function formatText(msg, content) {
  const c = content || {};
  const from = c.from || "?";
  const t = c.time || "";
  const ja = c.ja != null ? c.ja : "";
  const zh = c.zh != null && c.zh !== ja ? "  /  " + c.zh : "";
  return `#${msg.seq} [${t}] ${from}: ${ja}${zh}`;
}

async function fetchOnce(url, token, encKey, opts, state) {
  const characterId = opts.c || opts.character;
  const since = state.since ?? (opts.since != null ? Number(opts.since) : 0);
  const limit = opts.limit != null ? Number(opts.limit) : 100;
  const qs = new URLSearchParams();
  if (characterId) qs.set("characterId", characterId);
  qs.set("sinceSeq", String(since));
  qs.set("limit", String(limit));
  const data = await api(url, token, "GET", "/api/messages?" + qs.toString());

  const out = [];
  for (const msg of data.messages) {
    let content = null;
    let error = null;
    if (!opts.raw) {
      try {
        content = decryptContent(msg.enc, { id: msg.id, characterId: msg.characterId }, encKey);
      } catch (e) {
        error = e.message;
      }
    }
    const item = { seq: msg.seq, id: msg.id, characterId: msg.characterId, sentAt: msg.sentAt, enc: msg.enc, content, error };
    out.push(item);
  }
  state.since = data.nextSeq;

  if (opts.text) {
    if (out.length === 0) {
      if (!opts.watch) console.log("（没有新消息）");
    }
    for (const it of out) {
      if (opts.raw) console.log(`#${it.seq} ${it.characterId} ${it.enc}`);
      else if (it.error) console.log(`#${it.seq} [无法解密: ${it.error}]`);
      else console.log(formatText(it, it.content));
    }
  } else {
    for (const it of out) console.log(JSON.stringify(it));
    if (out.length === 0 && !opts.watch) console.log(JSON.stringify({ ok: true, messages: [] }));
  }
  return out.length;
}

async function cmdReceive(url, token, encKey, opts) {
  const state = { since: null };
  if (!opts.watch) {
    await fetchOnce(url, token, encKey, opts, state);
    return;
  }
  const interval = Math.max(1, Number(opts.interval) || 2);
  let stop = false;
  process.on("SIGINT", () => {
    stop = true;
    console.log("\n已停止监听。");
    process.exit(0);
  });
  if (!opts.text) console.error(`[watch] 每 ${interval}s 轮询 ${url} …（Ctrl+C 退出）`);
  while (!stop) {
    await fetchOnce(url, token, encKey, opts, state);
    await new Promise((r) => setTimeout(r, interval * 1000));
  }
}

async function main() {
  const { pos, opts } = parseArgs(process.argv.slice(2));
  const cmd = pos[0];
  const url = resolveUrl(opts.url);

  if (cmd === "health") return cmdHealth(url);

  const secret = resolveSecret(opts.secret);
  const { encKey, authToken } = deriveKeys(secret);

  switch (cmd) {
    case "characters":
      return cmdCharacters(url, authToken);
    case "send":
      return cmdSend(url, authToken, encKey, opts);
    case "receive":
      return cmdReceive(url, authToken, encKey, opts);
    default:
      console.log(
        [
          "line-chat 用法：",
          "  node line-chat.mjs health",
          "  node line-chat.mjs characters",
          '  node line-chat.mjs send -c shirasu-mio --from them --ja "…" --zh "…" [--time HH:MM]',
          "  node line-chat.mjs receive -c shirasu-mio [--since 0] [--limit 100] [--watch] [--text] [--raw]",
          "",
          "环境变量：LINE_CHAT_URL / LINE_CHAT_SECRET / LINE_CHAT_SECRET_FILE",
        ].join("\n")
      );
      if (cmd) process.exitCode = 1;
  }
}

main().catch((e) => {
  console.error("错误：" + e.message);
  process.exit(1);
});
