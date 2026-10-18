// apps/daemon/src/connectors/callback-page.ts
//
// The page the browser lands on after a sign-in redirects back to Yuri's loopback
// listener. Self-contained on purpose: no scripts, no fonts or images from anywhere
// (it is served from 127.0.0.1 during a sign-in, and a CSP header forbids both), with
// the app's own colour tokens copied from desktop-ui styles/base.css. The provider
// label can come from a user's custom connector, so it is always HTML-escaped.

export type CallbackKind = 'success' | 'cancelled' | 'expired' | 'failed';

export const CALLBACK_PAGE_CSP = "default-src 'none'; style-src 'unsafe-inline'; img-src data:; base-uri 'none'; form-action 'none'";

const escapeHtml = (s: string) =>
  s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

const ICONS: Record<CallbackKind, string> = {
  success: '<path d="M7 12.5l3.2 3.2L17 9"/>',
  cancelled: '<path d="M8 8l8 8M16 8l-8 8"/>',
  expired: '<path d="M12 7.5V12l3 2"/><circle cx="12" cy="12" r="6.5"/>',
  failed: '<path d="M12 7.5v5.5"/><path d="M12 16.2v.3"/>',
};

function copy(kind: CallbackKind, who: string): { title: string; body: string; tone: string } {
  switch (kind) {
    case 'success':
      return {
        title: who ? `Signed in to ${who}` : 'Signed in',
        body: 'Yuri is finishing the connection — you can close this tab and go back to Yuri.',
        tone: 'var(--good)',
      };
    case 'cancelled':
      return {
        title: 'Sign-in cancelled',
        body: `Nothing was connected${who ? ` to ${who}` : ''}. You can close this tab and try again from Yuri whenever you like.`,
        tone: 'var(--warn)',
      };
    case 'expired':
      return {
        title: 'This sign-in link expired',
        body: 'It was already used, or it belongs to an older attempt. Close this tab and click Connect again in Yuri.',
        tone: 'var(--warn)',
      };
    case 'failed':
      return {
        title: 'Sign-in didn’t finish',
        body: `${who || 'The provider'} didn’t send back what Yuri needed. Close this tab and click Connect again in Yuri.`,
        tone: 'var(--danger)',
      };
  }
}

/** A complete HTML document for one sign-in outcome. */
export function callbackPage(kind: CallbackKind, label?: string): string {
  const who = escapeHtml((label ?? '').trim().slice(0, 60));
  const { title, body, tone } = copy(kind, who);
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="color-scheme" content="dark"><title>${title} · Yuri</title>
<style>
:root{--bg:#1a1917;--panel:#211f1d;--ink:#e9e3d8;--mut:#928c81;--dim:#6f6a61;--acc:#dd8a6a;--line:#322f2b;--good:#9cc7a4;--warn:#d8b07a;--danger:#d98a8a;
--disp:"Anton","Arial Narrow","Helvetica Neue Condensed",sans-serif;--body:"Archivo",ui-sans-serif,system-ui,-apple-system,sans-serif}
*{box-sizing:border-box}html,body{height:100%}
body{margin:0;display:grid;place-items:center;padding:24px 16px;background:radial-gradient(1200px 600px at 50% -10%,#2a2622 0%,var(--bg) 60%);color:var(--ink);font:15px/1.55 var(--body);-webkit-font-smoothing:antialiased}
.card{width:100%;max-width:440px;background:var(--panel);border:1px solid var(--line);border-radius:18px;padding:36px 32px 28px;text-align:center;box-shadow:0 30px 80px -30px rgba(0,0,0,.6)}
.brand{font-family:var(--disp);letter-spacing:.18em;font-size:13px;color:var(--acc);text-transform:uppercase;margin-bottom:26px}
.mark{width:64px;height:64px;margin:0 auto 20px;border-radius:50%;display:grid;place-items:center;border:1px solid var(--line);background:color-mix(in srgb,${tone} 12%,transparent)}
.mark svg{width:30px;height:30px;stroke:${tone};fill:none;stroke-width:2;stroke-linecap:round;stroke-linejoin:round}
h1{font-family:var(--disp);font-weight:400;font-size:26px;letter-spacing:.02em;text-transform:uppercase;margin:0 0 10px;line-height:1.15}
p{margin:0;color:var(--mut)}
.foot{margin-top:28px;padding-top:16px;border-top:1px solid var(--line);font-size:12px;color:var(--dim)}
</style></head>
<body><main class="card">
<div class="brand">Yuri</div>
<div class="mark" aria-hidden="true"><svg viewBox="0 0 24 24">${ICONS[kind]}</svg></div>
<h1>${title}</h1>
<p>${body}</p>
<div class="foot">Served by Yuri on your Mac, only for this sign-in.</div>
</main></body></html>`;
}
