/* Widget chat: <script src="https://DOMAIN/widget.js" async></script>
   API: window.NailChat.open() / close() */
(() => {
  if (window.NailChat) return;
  const me = document.currentScript;
  const origin = new URL(me.src).origin;
  const color = /^#[0-9a-f]{6}$/i.test(me.dataset.color || '') ? me.dataset.color : '#9d3b52';
  const host = document.createElement('div');
  const root = host.attachShadow({ mode: 'open' }); // CSS website khách không ảnh hưởng tới khung chat
  root.innerHTML = `<style>
  :host{all:initial}*{box-sizing:border-box;font-family:system-ui,-apple-system,"Segoe UI",sans-serif}
  [hidden]{display:none!important}
  .fab{position:fixed;right:20px;bottom:20px;z-index:2147483000;border:0;border-radius:999px;padding:16px 22px;background:var(--c);color:#fff;font-weight:600;font-size:15px;box-shadow:0 10px 28px rgba(60,20,30,.32);cursor:pointer}
  .box{position:fixed;right:20px;bottom:20px;z-index:2147483001;width:380px;height:min(620px,calc(100dvh - 40px));display:flex;flex-direction:column;background:#fffaf8;border-radius:20px;overflow:hidden;box-shadow:0 18px 50px rgba(60,20,30,.3)}
  header{display:flex;justify-content:space-between;align-items:center;gap:8px;padding:14px 16px;background:var(--c);color:#fff}
  header b{display:block;font-size:15px}header small{opacity:.85;font-size:12px}
  header button{border:0;background:none;color:#fff;font-size:24px;cursor:pointer;line-height:1}
  .log{flex:1;overflow-y:auto;padding:14px;display:flex;flex-direction:column;gap:8px}
  .m{max-width:85%;padding:10px 13px;border-radius:16px;font-size:14px;line-height:1.5;white-space:pre-wrap;overflow-wrap:anywhere}
  .bot{align-self:flex-start;background:#fff;color:#2c1d21;border:1px solid #f0dcdf;border-bottom-left-radius:4px}
  .user{align-self:flex-end;background:var(--c);color:#fff;border-bottom-right-radius:4px}
  .quick{display:flex;flex-wrap:wrap;gap:6px;padding:0 14px 8px}
  .quick button{border:1px solid var(--c);background:#fff;color:var(--c);border-radius:999px;padding:6px 12px;font-size:13px;cursor:pointer}
  form{display:flex;gap:8px;padding:10px 12px;border-top:1px solid #f0dcdf;background:#fff}
  input{flex:1;min-width:0;border:1px solid #e5cdd2;border-radius:999px;padding:10px 14px;font-size:16px;outline-color:var(--c)}
  form button{border:0;border-radius:999px;background:var(--c);color:#fff;padding:0 16px;font-weight:600;cursor:pointer}
  footer{text-align:center;font-size:11px;color:#9a8388;padding:0 8px 8px;background:#fff}
  @media(max-width:600px){.box{right:8px;bottom:8px;width:calc(100vw - 16px);height:calc(100dvh - 16px)}}
  </style>
  <button class="fab" type="button">💬 Đặt lịch</button>
  <section class="box" role="dialog" aria-label="Chat với tiệm" hidden>
    <header><div><b class="name">Chat với tiệm</b><small>Trợ lý tự động · trả lời ngay</small></div><button type="button" aria-label="Đóng">×</button></header>
    <div class="log" aria-live="polite"></div><div class="quick"></div>
    <form><input maxlength="600" placeholder="Nhập tin nhắn…" aria-label="Tin nhắn" autocomplete="off"><button>Gửi</button></form>
    <footer>Vận hành bởi <b>Orchexa</b></footer>
  </section>`;
  host.style.setProperty('--c', color);
  const $ = (q) => root.querySelector(q);
  const fab = $('.fab'), box = $('.box'), log = $('.log'), quick = $('.quick'), input = $('input');
  let conversationId = null, started = false, busy = false;
  try { conversationId = sessionStorage.getItem('nailchat'); } catch { /* trình duyệt chặn lưu trữ */ }

  const add = (who, text) => { const d = document.createElement('div'); d.className = 'm ' + who; d.textContent = text; log.append(d); log.scrollTop = log.scrollHeight; return d; };
  const chips = (list) => { quick.replaceChildren(...list.map((q) => { const b = document.createElement('button'); b.type = 'button'; b.textContent = q; b.onclick = () => send(q); return b; })); log.scrollTop = log.scrollHeight; };

  async function send(text) {
    if (busy || !text.trim()) return;
    busy = true; add('user', text); chips([]); input.value = '';
    const wait = add('bot', '…');
    try {
      const r = await fetch(origin + '/api/chat', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ conversationId, message: text }) });
      const j = await r.json();
      if (!r.ok) throw new Error(j.error);
      conversationId = j.conversationId;
      try { sessionStorage.setItem('nailchat', conversationId); } catch { /* bỏ qua */ }
      wait.textContent = j.reply; chips(j.quick || []);
    } catch { wait.textContent = 'Mạng đang chập chờn, chị/anh gửi lại giúp em nha.'; input.value = text; }
    busy = false; log.scrollTop = log.scrollHeight;
  }

  const api = {
    open(text) {
      box.hidden = false; fab.hidden = true;
      if (!started) { started = true; add('bot', 'Dạ em chào chị/anh 🌸 Em giúp xem giá và đặt lịch làm móng. Chị/anh cần gì ạ?'); chips(['Bảng giá', 'Đặt lịch', 'Địa chỉ']); }
      if (typeof text === 'string') send(text); else input.focus();
    },
    close() { box.hidden = true; fab.hidden = false; },
  };
  fab.onclick = () => api.open();
  $('header button').onclick = api.close;
  $('form').onsubmit = (e) => { e.preventDefault(); send(input.value); };
  box.addEventListener('keydown', (e) => { if (e.key === 'Escape') api.close(); });
  window.NailChat = api;
  const mount = () => document.body.append(host);
  if (document.body) mount(); else document.addEventListener('DOMContentLoaded', mount);
  fetch(origin + '/api/public/config').then((r) => r.json()).then((c) => { $('.name').textContent = c.name; }).catch(() => {});
})();
