import fs from 'node:fs';
import path from 'node:path';

// One small JSON file per chat: { profile, history: [{ role, content }] }.
export class Store {
  constructor(dir = process.env.COACH_DATA_DIR || 'data') {
    this.dir = dir;
    fs.mkdirSync(dir, { recursive: true });
  }

  file(chatId) {
    return path.join(this.dir, `${String(chatId).replace(/[^\w-]/g, '_')}.json`);
  }

  get(chatId) {
    try {
      return JSON.parse(fs.readFileSync(this.file(chatId), 'utf8'));
    } catch {
      return { profile: '', history: [] };
    }
  }

  save(chatId, state) {
    const tmp = `${this.file(chatId)}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(state, null, 2));
    fs.renameSync(tmp, this.file(chatId));
  }
}
