import {randomBytes} from 'node:crypto';
import {createServer, type IncomingMessage, type Server} from 'node:http';

export type Recorded = {method: string; path: string; headers: IncomingMessage['headers']; body: any};
type Session = {id: string; body: any; status: 'open' | 'succeeded' | 'failed' | 'expired'};
type Refund = {id: string; body: any};

const id = (prefix: string) => `${prefix}_${randomBytes(18).toString('base64url')}`;

/**
 * A stand-in for the MockPay HTTP API (the contract in docs/architecture/arhitektura.md section 4.5): Bearer key, required
 * Idempotency-Key, replay returns the same object with 200. `down` makes every call answer 503.
 */
export class FakeMockPay {
  readonly requests: Recorded[] = [];
  readonly sessions = new Map<string, Session>();
  readonly refunds = new Map<string, Refund>();
  private readonly byKey = new Map<string, string>(); // "kind:key" -> object id
  /** Answer 503 to everything while true. */
  down = false;
  /** Answer 422 REFUND_EXCEEDS_PAYMENT to refunds while true. */
  rejectRefunds = false;
  url = '';
  private server?: Server;

  constructor(readonly apiKey: string) {}

  async start(): Promise<string> {
    this.server = createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', (c) => chunks.push(c));
      req.on('end', () => {
        const raw = Buffer.concat(chunks).toString('utf8');
        const body = raw ? JSON.parse(raw) : undefined;
        const path = req.url ?? '';
        this.requests.push({method: req.method ?? '', path, headers: req.headers, body});
        const [status, out] = this.route(req, path, body);
        res.writeHead(status, {'content-type': 'application/json'}).end(JSON.stringify(out));
      });
    });
    await new Promise<void>((r) => this.server!.listen(0, '127.0.0.1', r));
    const port = (this.server.address() as {port: number}).port;
    this.url = `http://127.0.0.1:${port}`;
    return this.url;
  }

  async stop(): Promise<void> {
    await new Promise<void>((r) => (this.server ? this.server.close(() => r()) : r()));
  }

  calls(path: string | RegExp): Recorded[] {
    return this.requests.filter((r) => (typeof path === 'string' ? r.path === path : path.test(r.path)));
  }

  private view(s: Session) {
    return {...s.body, id: s.id, url: `${this.url}/checkout/${s.id}`, status: s.status, reference: s.body.reference};
  }

  private route(req: IncomingMessage, path: string, body: any): [number, unknown] {
    if (this.down) return [503, {error: 'UNAVAILABLE'}];
    if (req.headers.authorization !== `Bearer ${this.apiKey}`) return [401, {error: 'UNAUTHENTICATED'}];
    const key = req.headers['idempotency-key'] as string | undefined;

    if (req.method === 'POST' && path === '/v1/checkout/sessions') {
      if (!key) return [400, {error: 'VALIDATION_FAILED'}];
      const existing = this.byKey.get(`session:${key}`);
      if (existing) return [200, this.view(this.sessions.get(existing)!)];
      const s: Session = {id: id('cs'), body, status: 'open'};
      this.sessions.set(s.id, s);
      this.byKey.set(`session:${key}`, s.id);
      return [201, this.view(s)];
    }
    if (req.method === 'POST' && path === '/v1/refunds') {
      if (!key) return [400, {error: 'VALIDATION_FAILED'}];
      if (this.rejectRefunds) return [422, {error: 'REFUND_EXCEEDS_PAYMENT'}];
      const existing = this.byKey.get(`refund:${key}`);
      const make = (r: Refund) => ({id: r.id, sessionId: r.body.sessionId, amount: r.body.amount, currency: r.body.currency, status: 'pending'});
      if (existing) return [200, make(this.refunds.get(existing)!)];
      const r: Refund = {id: id('re'), body};
      this.refunds.set(r.id, r);
      this.byKey.set(`refund:${key}`, r.id);
      return [201, make(r)];
    }
    const expire = /^\/v1\/checkout\/sessions\/([^/]+)\/expire$/.exec(path);
    if (req.method === 'POST' && expire) {
      const s = this.sessions.get(expire[1]);
      if (!s) return [404, {error: 'NOT_FOUND'}];
      s.status = 'expired';
      return [200, this.view(s)];
    }
    return [404, {error: 'NOT_FOUND'}];
  }
}
