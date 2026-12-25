// 本地加密聊天后端（零依赖 HTTP 服务）
//
// 设计要点：
//   - 鉴权：所有 /api/* （health 除外）需 Authorization: Bearer <authToken>，
//           authToken 由主密钥派生，和调用方一致。
//   - 加密：请求/响应里的消息正文是 AES-256-GCM 密文信封（v1.iv.tag.ct），
//           服务器只存密文、按 characterId / seq 路由排序，读不到明文。
//   - 只监听 127.0.0.1，默认端口 8787。
import http from "node:http";
import crypto from "node:crypto";

import { config, resolveSecret } from "./config.mjs";
import { deriveKeys, isEnvelope, secretFingerprint } from "./crypto.mjs";
import { MessageStore } from "./store.mjs";

// 预置示例角色元数据（和前端 example-character 分支一致），用于 /api/characters。
// 只是身份信息，不含任何聊天内容。
const SEED_CHARACTERS = [
  {
    id: "shirasu-mio",
    jaName: "白栖澪",
    zhName: "しらす みお · 海边茶屋",
    themeColor: "#6FA8BC",
  },
];

const ID_RE = /^[A-Za-z0-9._:\-\u4e00-\u9fa5]{1,120}$/;

const CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  "Access-Control-Allow-Headers": "Authorization, Content-Type",
  "Access-Control-Max-Age": "86400",
};

function json(res, status, body, extraHeaders) {
  const data = Buffer.from(JSON.stringify(body), "utf8");
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": data.length,
    "Cache-Control": "no-store",
    ...CORS_HEADERS,
    ...extraHeaders,
  });
  res.end(data);
}

function timingSafeEqualStr(a, b) {
  const ab = Buffer.from(String(a));
  const bb = Buffer.from(String(b));
  if (ab.length !== bb.length) return false;
  return crypto.timingSafeEqual(ab, bb);
}

function authorized(req, authToken) {
  const header = req.headers["authorization"] || "";
  const m = /^Bearer\s+(.+)$/i.exec(header);
  if (!m) return false;
  return timingSafeEqualStr(m[1].trim(), authToken);
}

function readBody(req, maxBytes) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on("data", (c) => {
      size += c.length;
      if (size > maxBytes) {
        reject(Object.assign(new Error("请求体过大"), { status: 413 }));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on("end", () => {
      const raw = Buffer.concat(chunks).toString("utf8");
      if (!raw) return resolve({});
      try {
        resolve(JSON.parse(raw));
      } catch {
        reject(Object.assign(new Error("请求体不是合法 JSON"), { status: 400 }));
      }
    });
    req.on("error", reject);
  });
}

function createApp() {
  const secret = resolveSecret();
  const { authToken } = deriveKeys(secret);
  const store = new MessageStore(config.dataDir);

  // 角色列表 = 预置 + 已出现在消息里的
  function listCharacters() {
    const byId = new Map(SEED_CHARACTERS.map((c) => [c.id, c]));
    for (const id of store.characterIds()) {
      if (!byId.has(id)) byId.set(id, { id, jaName: id, zhName: id });
    }
    return [...byId.values()];
  }

  async function handle(req, res) {
    const url = new URL(req.url, `http://${req.headers.host || "localhost"}`);
    const pathname = url.pathname;

    // CORS 预检
    if (req.method === "OPTIONS") {
      res.writeHead(204, CORS_HEADERS);
      return res.end();
    }

    console.log(`[req] ${req.method} ${pathname}${url.search} origin=${req.headers.origin || "-"}`);

    // 免鉴权：健康检查
    if (req.method === "GET" && pathname === "/api/health") {
      return json(res, 200, {
        ok: true,
        service: "line-style-chat-backend",
        version: "1.0.0",
        time: new Date().toISOString(),
        encrypted: true,
      });
    }

    if (!pathname.startsWith("/api/")) {
      return json(res, 404, { ok: false, error: "not found" });
    }

    if (!authorized(req, authToken)) {
      return json(res, 401, { ok: false, error: "未授权：Authorization Bearer 缺失或错误" });
    }

    // GET /api/characters
    if (req.method === "GET" && pathname === "/api/characters") {
      return json(res, 200, { ok: true, characters: listCharacters() });
    }

    // POST /api/messages —— 发送一条密文消息
    if (req.method === "POST" && pathname === "/api/messages") {
      const body = await readBody(req, config.maxBodyBytes);
      const { id, characterId, enc, sentAt } = body || {};
      if (!id || typeof id !== "string" || !ID_RE.test(id)) {
        return json(res, 400, { ok: false, error: "id 缺失或非法（1-120 位字母数字 ._: - 或中文）" });
      }
      if (!characterId || typeof characterId !== "string" || !ID_RE.test(characterId)) {
        return json(res, 400, { ok: false, error: "characterId 缺失或非法" });
      }
      if (!isEnvelope(enc)) {
        return json(res, 400, { ok: false, error: "enc 必须是 v1.iv.tag.ct 形式的密文信封" });
      }
      if (sentAt != null && typeof sentAt !== "number") {
        return json(res, 400, { ok: false, error: "sentAt 必须是毫秒时间戳数字" });
      }
      const result = store.add({ id, characterId, enc, sentAt });
      return json(res, result.duplicate ? 200 : 201, {
        ok: true,
        id,
        characterId,
        seq: result.message.seq,
        duplicate: result.duplicate,
      });
    }

    // GET /api/messages —— 拉取密文消息（增量）
    if (req.method === "GET" && pathname === "/api/messages") {
      const characterId = url.searchParams.get("characterId") || undefined;
      const sinceSeq = url.searchParams.get("sinceSeq");
      const limit = url.searchParams.get("limit");
      const out = store.list({ characterId, sinceSeq, limit });
      return json(res, 200, { ok: true, ...out });
    }

    return json(res, 404, { ok: false, error: "未知接口" });
  }

  const server = http.createServer((req, res) => {
    handle(req, res).catch((err) => {
      const status = err.status || 500;
      json(res, status, { ok: false, error: err.message || "服务器内部错误" });
    });
  });

  return { server, store, authToken, secret };
}

function main() {
  const { server, secret } = createApp();
  const url = `http://${config.host}:${config.port}`;
  server.listen(config.port, config.host, () => {
    console.log("LINE 风格聊天 · 本地加密后端已启动");
    console.log(`  地址      : ${url}`);
    console.log(`  数据目录  : ${config.dataDir}`);
    console.log(`  主密钥指纹: ${secretFingerprint(secret)}（仅用于核对，不泄露密钥）`);
    console.log(`  健康检查  : ${url}/api/health`);
    if (config.host !== "127.0.0.1" && config.host !== "localhost") {
      console.log("  ⚠ 已监听非本机地址：接口内容虽为密文，但 Bearer 令牌走明文，请仅在可信内网使用或加 TLS/SSH 隧道。");
    }
  });
  const shutdown = () => {
    console.log("\n正在关闭…");
    server.close(() => process.exit(0));
  };
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
}

main();
