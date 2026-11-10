import {TEST_CARDS} from './cards.js';
import type {Delivery} from './delivery.service.js';
import type {Refund, Session} from './provider.service.js';

export const esc = (s: unknown) =>
  String(s).replace(/[&<>"']/g, (c) => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'})[c]!);

const STYLE = `
:root{--ink:#1c2430;--mute:#667085;--line:#e4e7ec;--bg:#f6f7f9;--brand:#4f46e5;--ok:#1a7f37;--bad:#b42318;--warn:#9a6700}
*{box-sizing:border-box}
body{font-family:system-ui,sans-serif;margin:0;background:var(--bg);color:var(--ink);line-height:1.4}
main{max-width:28rem;margin:0 auto;padding:1rem}
main.wide{max-width:72rem}
.card{background:#fff;border:1px solid var(--line);border-radius:12px;padding:1.25rem;margin-bottom:1rem}
h1{font-size:1.3rem;margin:.2rem 0 1rem}h2{font-size:1rem;margin:1.2rem 0 .5rem}
.brand{color:var(--brand);font-weight:700;letter-spacing:.02em}
dl{display:grid;grid-template-columns:auto 1fr;gap:.25rem 1rem;margin:0 0 1rem}dt{color:var(--mute);font-size:.85rem}dd{margin:0}
.amount{font-size:1.8rem;font-weight:700}
label{display:block;font-size:.85rem;color:var(--mute);margin:.7rem 0 .2rem}
input[type=text],input[type=number]{width:100%;padding:.65rem;font-size:1rem;border:1px solid #cfd4dc;border-radius:8px}
.row{display:flex;gap:.75rem}.row>div{flex:1}
button{width:100%;margin-top:1rem;padding:.8rem;font-size:1rem;border:0;border-radius:8px;background:var(--brand);color:#fff;cursor:pointer}
.err{background:#fef3f2;color:var(--bad);padding:.6rem .8rem;border-radius:8px;margin-bottom:.8rem}
.warn{background:#fffaeb;color:var(--warn);padding:.6rem .8rem;border-radius:8px;margin-bottom:.8rem}
table{border-collapse:collapse;width:100%;font-size:.85rem}th,td{text-align:left;padding:.35rem .5rem;border-bottom:1px solid var(--line);vertical-align:top}
th{color:var(--mute);font-weight:600}
code,.mono{font-family:ui-monospace,monospace;font-size:.82rem}
tr.pick{cursor:pointer}tr.pick:hover{background:#f0f0ff}
details{margin-top:1rem}summary{cursor:pointer;color:var(--mute);font-size:.9rem}
.check{display:flex;gap:.5rem;align-items:center;color:var(--ink);margin:.6rem 0}.check input{width:auto}
small,.mute{color:var(--mute)}
.pill{display:inline-block;padding:0 .5rem;border-radius:999px;font-size:.78rem;border:1px solid var(--line);background:#fff}
.s-succeeded,.s-delivered{color:var(--ok);border-color:var(--ok)}.s-failed{color:var(--bad);border-color:var(--bad)}
.s-pending,.s-open{color:var(--warn);border-color:var(--warn)}.s-expired{color:var(--mute)}
.ok{color:var(--ok)}.bad{color:var(--bad)}
.scroll{overflow-x:auto}
`;

export function shell(title: string, body: string, opts: {wide?: boolean; head?: string} = {}): string {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(title)}</title><style>${STYLE}</style>${opts.head ?? ''}</head>
<body><main${opts.wide ? ' class="wide"' : ''}>${body}<p><small>MockPay is a simulated payment provider. No real money moves.</small></p></main></body></html>`;
}

const cardTable = () => `<h2>Test cards</h2>
<p class="mute" style="margin-top:0;font-size:.85rem">Any future expiry date, any CVC. Tap a row to fill the form.</p>
<table><thead><tr><th>Card</th><th>Result</th></tr></thead><tbody>${TEST_CARDS.map(
  (c) => `<tr class="pick" data-card="${esc(c.number)}"><td class="mono">${esc(c.number)}</td><td>${esc(c.result)}</td></tr>`,
).join('')}</tbody></table>`;

const PICK_SCRIPT = `<script>
document.querySelectorAll('tr.pick').forEach(function(tr){tr.addEventListener('click',function(){
var f=document.getElementById('card');f.value=tr.dataset.card;
var e=document.getElementById('exp');if(!e.value)e.value='12/'+String((new Date().getFullYear()+2)%100).padStart(2,'0');
var c=document.getElementById('cvc');if(!c.value)c.value='123';});});
</script>`;

export type CheckoutView = {
  session: Session;
  error?: string;
  demoControls: boolean;
  slowDelayS: number;
  values?: {card?: string; exp?: string};
};

export function renderCheckout(v: CheckoutView): string {
  const s = v.session;
  const summary = `<dl><dt>Merchant</dt><dd>Reservation Engine</dd><dt>Reference</dt><dd class="mono">${esc(s.reference)}</dd></dl>
<div class="amount">${esc(s.amount)} ${esc(s.currency)}</div>`;
  if (s.status !== 'open') {
    const text =
      s.status === 'succeeded'
        ? 'This checkout was paid.'
        : s.status === 'failed'
          ? 'This checkout was declined.'
          : 'This checkout was closed by the merchant.';
    return shell('MockPay checkout', `<div class="card"><div class="brand">MockPay</div><h1>Checkout</h1>${summary}<p>${text} <span class="pill s-${esc(s.status)}">${esc(s.status)}</span></p></div>`);
  }
  const late = Date.parse(s.expiresAt) < Date.now() ? '<div class="warn">This checkout is past its hold time. A payment now is refunded automatically.</div>' : '';
  const demo = v.demoControls
    ? `<details><summary>Demo controls</summary>
<label class="check"><input type="checkbox" name="duplicate" value="1"> Send the webhook twice (same event id)</label>
<label class="check"><input type="checkbox" name="outOfOrder" value="1"> Out of order: stale <code>checkout.failed</code> right after success</label>
<label for="delay">Delay the webhook (seconds)</label><input id="delay" type="number" name="delaySeconds" min="0" max="3600" value="0">
<p class="mute" style="font-size:.8rem">Slow-bank card delay is ${esc(v.slowDelayS)} s unless you set one here.</p></details>`
    : '';
  const form = `<form method="post" action="/checkout/${esc(s.id)}" autocomplete="off">
${v.error ? `<div class="err">${esc(v.error)}</div>` : ''}
<label for="card">Card number</label><input id="card" type="text" name="card" inputmode="numeric" placeholder="4242 4242 4242 4242" value="${esc(v.values?.card ?? '')}" required>
<div class="row"><div><label for="exp">Expiry (MM/YY)</label><input id="exp" type="text" name="exp" inputmode="numeric" placeholder="12/30" value="${esc(v.values?.exp ?? '')}" required></div>
<div><label for="cvc">CVC</label><input id="cvc" type="text" name="cvc" inputmode="numeric" placeholder="123" maxlength="4" required></div></div>
${demo}
<button type="submit">Pay ${esc(s.amount)} ${esc(s.currency)}</button></form>`;
  return shell(
    'MockPay checkout',
    `<div class="card"><div class="brand">MockPay</div><h1>Checkout</h1>${summary}${late}${form}</div><div class="card">${cardTable()}</div>${PICK_SCRIPT}`,
  );
}

// --- dashboard ---

const time = (iso: string) => esc(iso.slice(11, 23));

function attemptsHtml(d: Delivery): string {
  if (d.attempts.length === 0) return `<span class="mute">none yet${d.nextAttemptAt ? `, due ${time(d.nextAttemptAt)}` : ''}</span>`;
  const rows = d.attempts
    .map((a, i) => {
      const ok = a.statusCode !== null && a.statusCode >= 200 && a.statusCode < 300;
      return `#${i + 1} ${time(a.at)} <b class="${ok ? 'ok' : 'bad'}">${a.statusCode ?? esc(a.error ?? 'error')}</b> <span class="mute">${a.ms} ms</span>`;
    })
    .join('<br>');
  return d.status === 'pending' && d.nextAttemptAt ? `${rows}<br><span class="mute">next ${time(d.nextAttemptAt)}</span>` : rows;
}

export function renderDashboardBody(state: {sessions: Session[]; deliveries: Delivery[]; refunds: Refund[]}): string {
  const sessions = [...state.sessions].reverse();
  const deliveries = [...state.deliveries].reverse();
  const refunds = [...state.refunds].reverse();
  const empty = (n: number, cols: number) => (n ? '' : `<tr><td colspan="${cols}" class="mute">Nothing yet.</td></tr>`);
  return `<h2>Checkout sessions (${sessions.length})</h2><div class="scroll"><table><thead><tr><th>Session</th><th>Reference</th><th>Amount</th><th>Status</th><th>Created</th></tr></thead><tbody>${sessions
    .map(
      (s) =>
        `<tr><td class="mono"><a href="/checkout/${esc(s.id)}">${esc(s.id)}</a></td><td class="mono">${esc(s.reference)}</td><td>${esc(s.amount)} ${esc(s.currency)}</td><td><span class="pill s-${esc(s.status)}">${esc(s.status)}</span>${s.failureCode ? ` <small>${esc(s.failureCode)}</small>` : ''}</td><td>${time(s.createdAt)}</td></tr>`,
    )
    .join('')}${empty(sessions.length, 5)}</tbody></table></div>
<h2>Webhook deliveries (${deliveries.length})</h2><div class="scroll"><table><thead><tr><th>Event</th><th>Type</th><th>Session</th><th>Status</th><th>Attempts</th></tr></thead><tbody>${deliveries
    .map(
      (d) =>
        `<tr><td class="mono">${esc(d.eventId)}</td><td>${esc(d.type)}</td><td class="mono">${esc(d.sessionId ?? '')}</td><td><span class="pill s-${esc(d.status)}">${esc(d.status)}</span></td><td>${attemptsHtml(d)}</td></tr>`,
    )
    .join('')}${empty(deliveries.length, 5)}</tbody></table></div>
<h2>Refunds (${refunds.length})</h2><div class="scroll"><table><thead><tr><th>Refund</th><th>Session</th><th>Amount</th><th>Status</th><th>Created</th></tr></thead><tbody>${refunds
    .map(
      (r) =>
        `<tr><td class="mono">${esc(r.id)}</td><td class="mono">${esc(r.sessionId)}</td><td>${esc(r.amount)} ${esc(r.currency)}</td><td><span class="pill s-${esc(r.status)}">${esc(r.status)}</span></td><td>${time(r.createdAt)}</td></tr>`,
    )
    .join('')}${empty(refunds.length, 5)}</tbody></table></div>`;
}

export function renderDashboard(state: Parameters<typeof renderDashboardBody>[0]): string {
  const script = `<script>
setInterval(function(){fetch('/dashboard?fragment=1').then(function(r){return r.text()}).then(function(h){document.getElementById('live').innerHTML=h}).catch(function(){})},2000);
</script>`;
  return shell(
    'MockPay dashboard',
    `<div class="brand">MockPay</div><h1>Dashboard <small>refreshes every 2 s</small></h1><div id="live">${renderDashboardBody(state)}</div>${script}`,
    {wide: true, head: '<noscript><meta http-equiv="refresh" content="2"></noscript>'},
  );
}
