// 加密工具：从「共享主密钥」派生出两个独立的密钥
//   - encKey   用来对消息内容做 AES-256-GCM 加解密（端到端，服务器只存密文）
//   - authToken 用来做接口鉴权（Authorization: Bearer <authToken>）
// 服务器和调用方（skill 脚本）用同一个主密钥，就能各自算出相同的 encKey / authToken。
//
// 依赖：仅 Node 内置 crypto，无第三方依赖。Node >= 18。
import crypto from "node:crypto";

const HKDF_SALT = "line-style-chat-salt-v1";
const INFO_ENC = "line-style-chat/enc-v1";
const INFO_AUTH = "line-style-chat/auth-v1";

export const ENVELOPE_VERSION = "v1";

/** 主密钥字符串 -> { encKey: Buffer(32), authToken: string } */
export function deriveKeys(secret) {
  if (typeof secret !== "string" || secret.length === 0) {
    throw new Error("主密钥为空：请先运行 keygen 生成，或用 LINE_CHAT_SECRET 指定");
  }
  const ikm = Buffer.from(secret, "utf8");
  const encKey = Buffer.from(crypto.hkdfSync("sha256", ikm, HKDF_SALT, INFO_ENC, 32));
  const authKey = Buffer.from(crypto.hkdfSync("sha256", ikm, HKDF_SALT, INFO_AUTH, 32));
  return { encKey, authToken: authKey.toString("base64url") };
}

/** 生成一个新的随机主密钥（32 字节，base64url） */
export function generateSecret() {
  return crypto.randomBytes(32).toString("base64url");
}

/** 主密钥指纹（只用于日志/校对，不能反推出密钥） */
export function secretFingerprint(secret) {
  const h = crypto.createHash("sha256").update(String(secret), "utf8").digest("hex");
  return h.slice(0, 12);
}

function aadFor(id, characterId) {
  // 把消息 id 和角色 id 绑进密文的附加认证数据，防止密文被挪用/调换到别的消息上
  return Buffer.from(`${ENVELOPE_VERSION}|${id}|${characterId}`, "utf8");
}

/**
 * 加密一段消息内容（任意可 JSON 序列化的对象）。
 * @returns {string} 形如 v1.<iv>.<tag>.<ciphertext> 的密文信封（都是 base64url）
 */
export function encryptContent(content, { id, characterId }, encKey) {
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

/** 解密信封，返回原始内容对象。密钥或 AAD 不匹配会抛错。 */
export function decryptContent(envelope, { id, characterId }, encKey) {
  const parts = String(envelope).split(".");
  if (parts.length !== 4 || parts[0] !== ENVELOPE_VERSION) {
    throw new Error("密文信封格式不正确");
  }
  const iv = Buffer.from(parts[1], "base64url");
  const tag = Buffer.from(parts[2], "base64url");
  const ct = Buffer.from(parts[3], "base64url");
  const decipher = crypto.createDecipheriv("aes-256-gcm", encKey, iv);
  decipher.setAAD(aadFor(id, characterId));
  decipher.setAuthTag(tag);
  const pt = Buffer.concat([decipher.update(ct), decipher.final()]);
  return JSON.parse(pt.toString("utf8"));
}

/** 简单校验一个字符串是否是合法的密文信封 */
export function isEnvelope(value) {
  return typeof value === "string" &&
    /^v1\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(value);
}
