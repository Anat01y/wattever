import { randomBytes, randomInt, timingSafeEqual } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { homedir } from 'node:os';
import { dirname, extname, join, normalize, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { SharedSupply } from '@wattever/core';
import { WebSocketServer, type WebSocket } from 'ws';
import { Bench, type BenchOptions } from './bench';
import { TOOLS } from './tools';

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png',
  '.woff2': 'font/woff2', '.json': 'application/json', '.webmanifest': 'application/manifest+json',
};
const MAX_WRONG_CODES = 10;
const here = dirname(fileURLToPath(import.meta.url));
/** Beside the packaged program, or the app's own build when running from the repository. */
export const UI = [join(here, 'ui'), join(here, '../../../apps/ui/dist')].find((path) => existsSync(join(path, 'index.html')));

export interface HubOptions extends Omit<BenchOptions, 'onAction' | 'onProposal'> { simulated: boolean; keepOutput: boolean; stateDir?: string; port?: number }
interface Address { port: number; token: string }

const stateFile = (o: Pick<HubOptions, 'simulated' | 'stateDir'>) => join(o.stateDir ?? join(homedir(), '.wattever'), o.simulated ? 'simulator.json' : 'supply.json');
const same = (a: string, b: string) => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));

/** Owns the supply and serves it to agents and to the person's browser, on this computer only. */
export class Hub {
  readonly bench: Bench;
  readonly code = String(randomInt(0, 1_000_000)).padStart(6, '0');
  readonly token = randomBytes(24).toString('hex');
  private readonly pages = new Set<WebSocket>();
  private readonly actions: { time: number; text: string }[] = [];
  private readonly sockets = new WebSocketServer({ noServer: true, maxPayload: 4096 });
  private readonly server = createServer((request, response) => void this.serve(request, response).catch((error: Error) => {
    if (!response.headersSent) response.writeHead(500);
    response.end(error.message);
  }));
  private wrongCodes = 0;
  private port = 0;
  private timer: ReturnType<typeof setInterval> | null = null;

  constructor(private readonly options: HubOptions) {
    this.bench = new Bench({ ...options, onAction: (text) => this.tell(text), onProposal: (proposal) => { for (const page of this.pages) page.send(JSON.stringify({ proposal })); } });
    this.server.on('upgrade', (request, socket, head) => {
      // Only this server's own page, or a local program with the token, so other websites cannot reach the supply.
      const agent = this.hasToken(request);
      if (!this.ownHost(request) || !(agent || request.headers.origin === this.origin)) return void socket.end('HTTP/1.1 403 Forbidden\r\n\r\n');
      this.sockets.handleUpgrade(request, socket, head, (ws) => (agent ? void this.join(ws, false) : this.pair(ws)));
    });
  }

  private get origin() { return `http://127.0.0.1:${this.port}`; }
  get url() { return `${this.origin}/#${this.code}`; }

  async start(): Promise<void> {
    const listen = (port: number) => new Promise<void>((resolve, reject) => {
      this.server.once('error', reject);
      this.server.listen(port, '127.0.0.1', () => { this.server.off('error', reject); resolve(); });
    });
    // A fixed address, so the page can stay open while agents come and go.
    await listen(this.options.port ?? (this.options.simulated ? 8738 : 8737)).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== 'EADDRINUSE') throw error;
      return listen(0);
    });
    this.port = (this.server.address() as AddressInfo).port;
    const file = stateFile(this.options);
    await mkdir(dirname(file), { recursive: true, mode: 0o700 });
    await writeFile(file, JSON.stringify({ port: this.port, token: this.token } satisfies Address), { mode: 0o600 });
    this.timer = setInterval(() => void this.bench.releaseIfIdle(this.pages.size > 0).catch(() => undefined), 30_000);
  }

  async close(): Promise<void> {
    if (this.timer) clearInterval(this.timer);
    try {
      await this.bench.close(this.options.keepOutput);
    } finally {
      for (const page of this.sockets.clients) page.terminate();
      this.server.closeAllConnections();
      this.server.close();
      const file = stateFile(this.options);
      // A newer hub may have taken over the file.
      if ((await readFile(file, 'utf8').catch(() => '')).includes(this.token)) await rm(file, { force: true });
    }
  }

  async call(name: string, args: unknown): Promise<object> {
    const tool = TOOLS[name];
    if (!tool) throw new Error(`Unknown tool ${name}. There are: ${Object.keys(TOOLS).join(', ')}`);
    const parsed = tool.input.safeParse(args ?? {});
    if (!parsed.success) throw new Error(parsed.error.issues.map((i) => `${i.path.join('.') || 'input'}: ${i.message}`).join('; '));
    try {
      const result = await tool.call(this.bench, parsed.data);
      return name === 'status' || name === 'charge_battery' ? { ...result, monitor_url: this.url } : result;
    } catch (error) {
      // The core's advice is for people using the app.
      throw new Error((error as Error).message.replace(/ Change it in Settings if this is intended\.$/, ' Only the person can raise it.'));
    }
  }

  private tell(text: string): void {
    const action = { time: Date.now(), text };
    this.actions.push(action);
    if (this.actions.length > 50) this.actions.shift();
    for (const page of this.pages) page.send(JSON.stringify(action));
  }

  private ownHost(request: IncomingMessage) { return request.headers.host === `127.0.0.1:${this.port}`; }
  private hasToken(request: IncomingMessage) { return request.headers.origin === undefined && same(request.headers.authorization ?? '', `Bearer ${this.token}`); }

  private pair(ws: WebSocket): void {
    const timer = setTimeout(() => ws.close(), 10_000);
    ws.once('message', (data) => {
      clearTimeout(timer);
      if (this.wrongCodes >= MAX_WRONG_CODES) return ws.close();
      if (!same(String(data), this.code)) {
        this.wrongCodes++;
        ws.send('wrong');
        return ws.close();
      }
      void this.join(ws, true);
    });
    ws.on('error', () => ws.terminate());
  }

  /** Gives a page, or the command line, a virtual supply. */
  private async join(ws: WebSocket, person: boolean): Promise<void> {
    ws.on('error', () => ws.terminate());
    let shared: SharedSupply | null = null;
    try {
      const device = await this.bench.open();
      if (ws.readyState !== ws.OPEN) return;
      shared = new SharedSupply(device, (bytes) => ws.send(bytes), {
        isBusy: this.bench.isBusy, stopJob: this.bench.stopJob,
        onOutput: (on) => {
          if (!person) return this.tell(`Command line: output ${on ? 'on' : 'off'}`);
          this.bench.personSwitched(on);
          this.tell(`You switched the output ${on ? 'on' : 'off'}`);
        },
      });
      const stop = device.onState(({ status }) => { if (status === 'disconnected') ws.close(); });
      if (person) this.pages.add(ws);
      ws.on('close', () => { stop(); shared!.close(); this.pages.delete(ws); });
      ws.on('message', (data, binary) => {
        if (binary) return shared!.receive(new Uint8Array(data as Buffer));
        if (!person) return;
        try {
          const { charge, allow, fast } = JSON.parse(String(data)) as { charge: number; allow: boolean; fast: boolean };
          this.bench.answerCharge(charge, allow === true, fast === true);
        } catch { /* Not from our page. */ }
      });
      ws.send('ok');
      if (person) {
        for (const action of this.actions) ws.send(JSON.stringify(action));
        ws.send(JSON.stringify({ proposal: this.bench.proposal }));
      }
    } catch (error) {
      ws.close(1011, (error as Error).message.slice(0, 120));
    }
  }

  private async serve(request: IncomingMessage, response: ServerResponse): Promise<void> {
    if (!this.ownHost(request)) return void response.writeHead(403).end();
    const path = new URL(request.url ?? '/', this.origin).pathname;
    if (request.method === 'POST' && path.startsWith('/tool/')) {
      if (!this.hasToken(request)) return void response.writeHead(403).end();
      let body = '';
      for await (const part of request) if ((body += part).length > 200_000) return void response.writeHead(413).end();
      const answer = await this.call(path.slice(6), JSON.parse(body || '{}')).then((result) => ({ result }), (error: Error) => ({ error: error.message }));
      return void response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(answer));
    }
    if (request.method !== 'GET') return void response.writeHead(405).end();
    if (!UI) return void response.writeHead(404).end('The page is missing. Build it with: npm run build --workspace apps/ui');
    const file = normalize(join(UI, decodeURIComponent(path === '/' ? '/index.html' : path)));
    const bytes = file.startsWith(normalize(UI) + sep) ? await readFile(file).catch(() => null) : null;
    if (!bytes) return void response.writeHead(404).end('Not found');
    response.writeHead(200, {
      'content-type': MIME[extname(file)] ?? 'application/octet-stream', 'cache-control': 'no-store',
      'x-content-type-options': 'nosniff', 'x-frame-options': 'DENY', 'referrer-policy': 'no-referrer',
    });
    // Tells the interface that it is a second screen for an agent.
    response.end(file.endsWith(`${sep}index.html`) ? bytes.toString().replace('<html', '<html data-remote="agent"') : bytes);
  }
}

/** A hub that already runs on this computer, or null. */
export async function findHub(options: Pick<HubOptions, 'simulated' | 'stateDir'>): Promise<Address | null> {
  try {
    const address = JSON.parse(await readFile(stateFile(options), 'utf8')) as Address;
    // An unknown tool answers at once and proves both the address and the token.
    const response = await post(address, '-', {});
    return response.ok ? address : null;
  } catch {
    return null;
  }
}

const post = ({ port, token }: Address, tool: string, args: unknown) =>
  fetch(`http://127.0.0.1:${port}/tool/${tool}`, { method: 'POST', headers: { authorization: `Bearer ${token}` }, body: JSON.stringify(args ?? {}) });

/** Uses the running hub, or becomes it. Several agents then share one supply. */
export class HubClient {
  private own: Hub | null = null;
  private starting: Promise<Hub> | null = null;

  constructor(private readonly options: HubOptions) {}

  async call(tool: string, args: unknown): Promise<object> {
    if (!this.own) {
      const other = await findHub(this.options);
      if (other) {
        const answer = await (await post(other, tool, args)).json() as { result?: object; error?: string };
        if (answer.error !== undefined) throw new Error(answer.error);
        return answer.result!;
      }
    }
    return (await this.hub()).call(tool, args);
  }

  hub(): Promise<Hub> {
    this.starting ??= (async () => {
      const hub = new Hub(this.options);
      await hub.start();
      this.own = hub;
      return hub;
    })().catch((error) => { this.starting = null; throw error; });
    return this.starting;
  }

  async close(): Promise<void> {
    await (await this.starting?.catch(() => null))?.close();
  }
}
