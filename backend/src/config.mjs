// 运行时配置：端口、监听地址、数据目录、主密钥来源。
// 优先级均为：环境变量 > 默认值，方便本机零配置直接跑。
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const BACKEND_ROOT = path.resolve(HERE, "..");

/** 默认主密钥文件位置（用户家目录，server 和 skill 都能无配置找到） */
export function defaultSecretFile() {
  return path.join(os.homedir(), ".line-style-chat", "secret.key");
}

/** 解析主密钥：LINE_CHAT_SECRET（内联） > LINE_CHAT_SECRET_FILE（文件） > 默认文件 */
export function resolveSecret(overrideFile) {
  if (process.env.LINE_CHAT_SECRET) return process.env.LINE_CHAT_SECRET.trim();
  const file =
    overrideFile ||
    process.env.LINE_CHAT_SECRET_FILE ||
    defaultSecretFile();
  let raw;
  try {
    raw = fs.readFileSync(file, "utf8");
  } catch (e) {
    throw new Error(
      `读取主密钥失败（${file}）。请先运行：npm run keygen\n原始错误：${e.message}`
    );
  }
  const secret = raw.trim();
  if (!secret) throw new Error(`主密钥文件为空：${file}`);
  return secret;
}

export const config = {
  get host() {
    return process.env.LINE_CHAT_HOST || "127.0.0.1";
  },
  get port() {
    return Number(process.env.LINE_CHAT_PORT || 8787);
  },
  get dataDir() {
    return process.env.LINE_CHAT_DATA_DIR || path.join(BACKEND_ROOT, ".data");
  },
  get maxBodyBytes() {
    return Number(process.env.LINE_CHAT_MAX_BODY || 1024 * 1024); // 默认 1 MB
  },
};
