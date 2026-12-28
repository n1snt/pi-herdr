import { randomUUID } from 'node:crypto';
import { lstatSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { homedir } from 'node:os';
import { join } from 'node:path';

// Structural types: installing pi-herdr alone must never load a permission system.
type Frame = {
  readonly lines: readonly string[];
  readonly selected: string;
  readonly actions: readonly { action: string; label: string; key?: string }[];
  readonly tool: string | null;
  readonly surface: string;
  readonly hint: string;
};
type Controls = { visible(shown: boolean): void; select(action: string): void };

// The private directory holds only a rendezvous ID and a per-dialog Unix socket.
// The socket cannot dispatch a verdict, hotkey, text field, save or confirmation.
export function herdrPresenter(controls: Controls) {
  const terminal = process.env.HC_TERMINAL_ID;
  if (!terminal || !/^t[a-zA-Z0-9]+$/.test(terminal) || process.env.PI_HERDR_PROMPTS === '0') return;
  const dir = join(homedir(), '.cache/pi-herdr/prompts');
  const id = randomUUID();
  const marker = join(dir, terminal);
  const path = join(dir, id);
  if (Buffer.byteLength(path) >= 104) return;
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const stat = lstatSync(dir);
  if (!stat.isDirectory() || stat.uid !== process.getuid?.() || (stat.mode & 0o077)) return;

  let frame: Frame | undefined;
  let revision = 0;
  let closed = false;
  let lease: NodeJS.Timeout | undefined;
  let heartbeat: NodeJS.Timeout | undefined;
  const server = createServer(socket => {
    socket.setTimeout(1200, () => socket.destroy());
    socket.on('error', () => socket.destroy());
    let buf = '';
    socket.setEncoding('utf8');
    socket.on('data', chunk => {
      if (closed || !frame || socket.writableEnded) return socket.destroy();
      buf += chunk;
      if (buf.length > 512) return socket.destroy();
      if (!buf.includes('\n')) return;
      try {
        const msg = JSON.parse(buf);
        if (msg.id !== id || msg.terminal !== terminal) return socket.destroy();
        if (msg.revision === revision && msg.visible === true) {
          clearTimeout(lease);
          controls.visible(true);
          lease = setTimeout(() => { if (!closed) controls.visible(false); }, 1600);
          lease.unref();
          if (frame.actions.some(item => item.action === msg.select)) controls.select(msg.select);
        }
        const { lines, actions, tool, surface, selected, hint } = frame;
        socket.end(JSON.stringify({ id, revision, terminal, lines, actions, tool, surface, selected, hint }));
      } catch { socket.destroy(); }
    });
  });
  server.maxConnections = 4;
  function close() {
    if (closed) return;
    closed = true;
    clearTimeout(lease);
    clearInterval(heartbeat);
    server.close();
    try { if (readFileSync(marker, 'utf8').startsWith(id + ':')) unlinkSync(marker); } catch { /* already gone */ }
    controls.visible(false);
  }
  server.on('error', close);
  function announce() {
    const tmp = `${marker}.${id}`;
    try {
      if (heartbeat && !readFileSync(marker, 'utf8').startsWith(id + ':')) return close();
      writeFileSync(tmp, id + ':' + Date.now(), { flag: 'wx', mode: 0o600 });
      renameSync(tmp, marker);
    } catch { close(); }
  }
  server.listen(path, () => {
    if (closed) { server.close(); return; }
    announce();
    if (!closed) {
      heartbeat = setInterval(announce, 2000);
      heartbeat.unref();
    }
  });
  server.unref();
  return {
    update(next: Frame) { frame = next; revision++; },
    close,
  };
}
