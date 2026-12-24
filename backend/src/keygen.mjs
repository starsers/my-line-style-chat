// 生成共享主密钥并写入文件（默认 ~/.line-style-chat/secret.key）。
// 服务器和调用方（skill）读到同一个文件，就能算出相同的加密密钥和鉴权令牌。
//
// 用法：
//   node src/keygen.mjs                # 写入默认位置
//   node src/keygen.mjs --out <路径>    # 写入指定文件
//   node src/keygen.mjs --force         # 覆盖已存在的密钥（危险：会让旧密文再也解不开）
import fs from "node:fs";
import path from "node:path";

import { defaultSecretFile } from "./config.mjs";
import { generateSecret, secretFingerprint } from "./crypto.mjs";

function parseArgs(argv) {
  const out = { force: false, file: null };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--force" || a === "-f") out.force = true;
    else if (a === "--out" || a === "-o") out.file = argv[++i];
  }
  return out;
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  const file = args.file ? path.resolve(args.file) : defaultSecretFile();

  if (fs.existsSync(file) && !args.force) {
    const existing = fs.readFileSync(file, "utf8").trim();
    console.log(`主密钥已存在，未覆盖：${file}`);
    console.log(`  指纹: ${secretFingerprint(existing)}`);
    console.log("  如需重新生成请加 --force（注意：旧密文将无法再解密）");
    return;
  }

  const secret = generateSecret();
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, secret + "\n", { mode: 0o600 });
  try {
    fs.chmodSync(file, 0o600);
  } catch {
    // Windows 上 chmod 可能是空操作，忽略
  }

  console.log("已生成新的共享主密钥");
  console.log(`  文件: ${file}`);
  console.log(`  指纹: ${secretFingerprint(secret)}`);
  console.log("\n把这个文件（或它的内容）安全地分享给需要收发消息的 agent 即可。切勿提交到仓库。");
}

main();
