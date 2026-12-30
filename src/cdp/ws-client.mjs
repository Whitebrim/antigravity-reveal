import { createHash, randomBytes } from 'node:crypto';
import net from 'node:net';

const WS_GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';

/**
 * Minimal RFC 6455 loopback WebSocket client for Node 20 environments where
 * `globalThis.WebSocket` is unavailable.
 */
function openRawWebSocket(wsUrl, timeoutMs) {
  return new Promise((resolve, reject) => {
    const parsed = new URL(wsUrl);
    const port = Number(parsed.port || 80);
    const host = parsed.hostname;
    const reqPath = `${parsed.pathname}${parsed.search}`;
    const key = randomBytes(16).toString('base64');
    const expectedAccept = createHash('sha1').update(key + WS_GUID).digest('base64');

    const socket = net.createConnection({ host, port });
    let settled = false;
    let upgraded = false;
    let recvBuf = Buffer.alloc(0);
    const listeners = new Set();

    const timer = setTimeout(() => {
      if (!settled) {
        settled = true;
        socket.destroy();
        reject(new Error('WebSocket connect timeout'));
      }
    }, timeoutMs);

    const cleanup = () => {
      clearTimeout(timer);
      listeners.clear();
      try {
        socket.destroy();
      } catch {}
    };

    const sendFrame = (text) => {
      const payload = Buffer.from(text, 'utf8');
      const mask = randomBytes(4);
      const len = payload.length;
      let header;
      if (len < 126) {
        header = Buffer.alloc(2);
        header[0] = 0x81; // FIN + text
        header[1] = 0x80 | len;
      } else if (len < 65536) {
        header = Buffer.alloc(4);
        header[0] = 0x81;
        header[1] = 0x80 | 126;
        header.writeUInt16BE(len, 2);
      } else {
        header = Buffer.alloc(10);
        header[0] = 0x81;
        header[1] = 0x80 | 127;
        header.writeBigUInt64BE(BigInt(len), 2);
      }
      const masked = Buffer.allocUnsafe(len);
      for (let i = 0; i < len; i += 1) {
        masked[i] = payload[i] ^ mask[i & 3];
      }
      socket.write(Buffer.concat([header, mask, masked]));
    };

    const parseFrames = () => {
      while (recvBuf.length >= 2) {
        const b0 = recvBuf[0];
        const b1 = recvBuf[1];
        const opcode = b0 & 0x0f;
        const masked = Boolean(b1 & 0x80);
        let payloadLen = b1 & 0x7f;
        let offset = 2;
        if (payloadLen === 126) {
          if (recvBuf.length < 4) return;
          payloadLen = recvBuf.readUInt16BE(2);
          offset = 4;
        } else if (payloadLen === 127) {
          if (recvBuf.length < 10) return;
          payloadLen = Number(recvBuf.readBigUInt64BE(2));
          offset = 10;
        }
        const maskLen = masked ? 4 : 0;
        if (recvBuf.length < offset + maskLen + payloadLen) return;
        let payload = recvBuf.subarray(offset + maskLen, offset + maskLen + payloadLen);
        if (masked) {
          const m = recvBuf.subarray(offset, offset + 4);
          const unmasked = Buffer.allocUnsafe(payloadLen);
          for (let i = 0; i < payloadLen; i += 1) unmasked[i] = payload[i] ^ m[i & 3];
          payload = unmasked;
        }
        recvBuf = recvBuf.subarray(offset + maskLen + payloadLen);
        if (opcode === 0x08) {
          cleanup();
          return;
        }
        if (opcode === 0x01 || opcode === 0x00) {
          const str = payload.toString('utf8');
          for (const fn of listeners) fn(str);
        }
      }
    };

    socket.on('connect', () => {
      const req = [
        `GET ${reqPath} HTTP/1.1`,
        `Host: ${host}:${port}`,
        'Upgrade: websocket',
        'Connection: Upgrade',
        `Sec-WebSocket-Key: ${key}`,
        'Sec-WebSocket-Version: 13',
        '',
        '',
      ].join('\r\n');
      socket.write(req);
    });

    socket.on('data', (chunk) => {
      recvBuf = Buffer.concat([recvBuf, chunk]);
      if (!upgraded) {
        const sep = recvBuf.indexOf('\r\n\r\n');
        if (sep === -1) return;
        const head = recvBuf.subarray(0, sep).toString('latin1');
        recvBuf = recvBuf.subarray(sep + 4);
        if (!/^HTTP\/1\.1 101\b/i.test(head) || !head.includes(expectedAccept)) {
          if (!settled) {
            settled = true;
            cleanup();
            reject(new Error('WebSocket handshake failed'));
          }
          return;
        }
        upgraded = true;
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          resolve({
            send: sendFrame,
            onMessage: (fn) => listeners.add(fn),
            close: cleanup,
          });
        }
        if (recvBuf.length > 0) parseFrames();
        return;
      }
      parseFrames();
    });

    socket.on('error', (err) => {
      if (!settled) {
        settled = true;
        cleanup();
        reject(err);
      }
    });
  });
}

async function openWebSocket(wsUrl, timeoutMs, WebSocketImpl = globalThis.WebSocket) {
  if (typeof WebSocketImpl === 'function') {
    return new Promise((resolve, reject) => {
      let settled = false;
      const ws = new WebSocketImpl(wsUrl);
      const timer = setTimeout(() => {
        if (!settled) {
          settled = true;
          try {
            ws.close();
          } catch {}
          reject(new Error('WebSocket connect timeout'));
        }
      }, timeoutMs);

      const onOpen = () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve({
          send: (msg) => ws.send(msg),
          onMessage: (fn) => {
            ws.addEventListener('message', (ev) => {
              fn(typeof ev.data === 'string' ? ev.data : String(ev.data || ''));
            });
          },
          close: () => {
            try {
              ws.close();
            } catch {}
          },
        });
      };
      const onError = (err) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        reject(err instanceof Error ? err : new Error('WebSocket error'));
      };
      ws.addEventListener('open', onOpen, { once: true });
      ws.addEventListener('error', onError, { once: true });
    });
  }
  return openRawWebSocket(wsUrl, timeoutMs);
}

/**
 * Evaluates a JS expression in a CDP target via `Runtime.evaluate` and closes the socket cleanly.
 *
 * @param {string} wsUrl
 * @param {string} expression
 * @param {{ timeoutMs?: number, awaitPromise?: boolean, WebSocketImpl?: typeof WebSocket }} [options]
 */
export async function cdpEvaluate(
  wsUrl,
  expression,
  { timeoutMs = 3500, awaitPromise = false, WebSocketImpl = globalThis.WebSocket } = {}
) {
  const conn = await openWebSocket(wsUrl, timeoutMs, WebSocketImpl);
  try {
    return await new Promise((resolve, reject) => {
      const reqId = 1;
      const timer = setTimeout(() => reject(new Error('CDP evaluate timeout')), timeoutMs);
      conn.onMessage((raw) => {
        let msg;
        try {
          msg = JSON.parse(raw);
        } catch {
          return;
        }
        if (msg.id !== reqId) return;
        clearTimeout(timer);
        if (msg.error) {
          reject(new Error(msg.error.message || 'CDP error'));
          return;
        }
        if (msg.result?.exceptionDetails) {
          const desc =
            msg.result.exceptionDetails.exception?.description ||
            msg.result.exceptionDetails.text ||
            'CDP evaluation exception';
          reject(new Error(desc));
          return;
        }
        resolve(msg.result?.result?.value);
      });
      conn.send(
        JSON.stringify({
          id: reqId,
          method: 'Runtime.evaluate',
          params: {
            expression,
            returnByValue: true,
            awaitPromise,
          },
        })
      );
    });
  } finally {
    conn.close();
  }
}
