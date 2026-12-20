import fs from 'node:fs';
import path from 'node:path';

export function ensureDir(dir) {
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

// 原子写：同目录临时文件写完 fsync 后重命名覆盖，避免读到半截 JSON。
export function atomicWriteFileSync(file, data, options = {}) {
  const dir = path.dirname(file);
  fs.mkdirSync(dir, { recursive: true });
  const tmp = path.join(dir, '.' + path.basename(file) + '.' + process.pid + '.' + Date.now() + '.' + Math.random().toString(16).slice(2) + '.tmp');
  const encoding = options.encoding === undefined ? 'utf8' : options.encoding;
  try {
    const fd = fs.openSync(tmp, 'w', options.mode);
    try {
      fs.writeFileSync(fd, data, encoding === 'utf8' ? { encoding } : { encoding: null });
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }
    fs.renameSync(tmp, file);
  } catch (err) {
    try { fs.unlinkSync(tmp); } catch { /* 临时文件可能尚未创建 */ }
    throw err;
  }
}

export function atomicWriteJsonSync(file, value) {
  atomicWriteFileSync(file, JSON.stringify(value, null, 2) + '\n');
}
