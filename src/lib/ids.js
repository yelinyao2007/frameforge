/**
 * 短随机 ID。浏览器与 Node 都可运行；测试可注入 rand 以获得可预测结果。
 */
export function createId(prefix = 'ff', rand = Math.random) {
  const bytes = new Uint8Array(6);
  const cryptoApi = globalThis.crypto;
  if (cryptoApi && typeof cryptoApi.getRandomValues === 'function') {
    cryptoApi.getRandomValues(bytes);
  } else {
    for (let i = 0; i < bytes.length; i += 1) {
      bytes[i] = Math.floor(rand() * 256) & 0xff;
    }
  }
  const body = Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
  return `${prefix}-${body}`;
}

export function shortId(id, length = 6) {
  return String(id || '').slice(-length);
}

export function nowIso() {
  return new Date().toISOString();
}
