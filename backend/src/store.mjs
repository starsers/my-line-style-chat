// 消息存储：把「密文消息」按行追加到 JSONL 文件，启动时回放。
// 服务器不持有解密能力，只按 characterId / seq 做路由与排序，无法读取消息正文。
import fs from "node:fs";
import path from "node:path";

export class MessageStore {
  constructor(dataDir) {
    this.dataDir = dataDir;
    this.file = path.join(dataDir, "messages.jsonl");
    this.messages = []; // { id, characterId, seq, sentAt, createdAt, enc }
    this.seq = 0;
    this.seen = new Set();
    fs.mkdirSync(dataDir, { recursive: true });
    this._load();
  }

  _load() {
    if (!fs.existsSync(this.file)) return;
    const text = fs.readFileSync(this.file, "utf8");
    for (const line of text.split("\n")) {
      if (!line.trim()) continue;
      try {
        const m = JSON.parse(line);
        if (m && m.id && m.characterId && m.enc) this._index(m);
      } catch {
        // 跳过损坏行，避免一条坏数据拖垮整个服务
      }
    }
  }

  _index(m) {
    if (this.seen.has(m.id)) return false;
    this.seen.add(m.id);
    const s = Number(m.seq) || 0;
    if (s > this.seq) this.seq = s;
    this.messages.push(m);
    return true;
  }

  /** 追加一条消息。id 相同视为重复投递（幂等），不会重复写入。 */
  add({ id, characterId, enc, sentAt }) {
    const existing = this.messages.find((m) => m.id === id);
    if (existing) return { duplicate: true, message: existing };
    const message = {
      id,
      characterId,
      seq: ++this.seq,
      sentAt: Number(sentAt) || Date.now(),
      createdAt: Date.now(),
      enc,
    };
    this._index(message);
    fs.appendFileSync(this.file, JSON.stringify(message) + "\n");
    return { duplicate: false, message };
  }

  /** 按条件读取。sinceSeq 为「大于多少序号」，实现收端增量拉取。 */
  list({ characterId, sinceSeq, limit } = {}) {
    let arr = this.messages;
    if (characterId) arr = arr.filter((m) => m.characterId === characterId);
    if (sinceSeq != null && sinceSeq !== "") {
      const s = Number(sinceSeq) || 0;
      arr = arr.filter((m) => m.seq > s);
    }
    arr = arr.slice().sort((a, b) => a.seq - b.seq);
    const max = Math.min(Math.max(Number(limit) || 100, 1), 500);
    const hasMore = arr.length > max;
    if (hasMore) arr = arr.slice(0, max);
    const nextSeq = arr.length ? arr[arr.length - 1].seq : Number(sinceSeq) || 0;
    return { messages: arr, nextSeq, hasMore };
  }

  /** 已知角色 id 列表（从消息里收集） */
  characterIds() {
    const set = new Set();
    for (const m of this.messages) set.add(m.characterId);
    return [...set];
  }
}
