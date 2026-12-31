/* Nhúng: <script src="https://DOMAIN/widget.js" async></script>
   Vị trí, chữ trên nút, màu, bong bóng chào... chỉnh ở trang admin (tab "Giao diện chat") hoặc Google Sheet, không cần sửa mã nhúng.
   Ghi đè tại chỗ (tùy chọn): data-position="left|right", data-label="Chat với chúng tôi"
   API: window.HomestayChat.open() / close() / toggle() */
(() => {
  if (window.HomestayChat) return;
  // currentScript chỉ có khi script đang chạy đồng bộ, nên lấy origin ngay từ đây
  const s = document.currentScript;
  if (!s || !s.src) return;
  const origin = new URL(s.src).origin;
  const forcedSide = s.dataset.position === 'left' || s.dataset.position === 'right' ? s.dataset.position : null;
  const forcedLabel = s.dataset.label;
  const TEASER_KEY = 'hsc_teaser_off';

  const style = document.createElement('style');
  style.textContent = `
  .hsc-btn{--c:#0f766e;position:fixed;bottom:20px;right:20px;z-index:2147483000;display:flex;align-items:center;justify-content:center;gap:8px;border:0;border-radius:999px;height:56px;padding:0 18px 0 16px;background:linear-gradient(135deg,var(--c),color-mix(in srgb,var(--c) 70%,#000));color:#fff;font:600 14px/1 system-ui,-apple-system,sans-serif;box-shadow:0 8px 24px rgba(15,23,42,.3);cursor:pointer;max-width:min(240px,calc(100vw - 40px));overflow:hidden;animation:hsc-in .4s ease-out;transition:transform .25s cubic-bezier(.4,0,.2,1),box-shadow .25s cubic-bezier(.4,0,.2,1)}
  .hsc-btn::before{content:'';position:absolute;inset:0 0 50% 0;background:linear-gradient(rgba(255,255,255,.16),transparent);pointer-events:none}
  .hsc-btn:hover{transform:translateY(-2px);box-shadow:0 12px 30px rgba(15,23,42,.38)}
  .hsc-btn.icon{width:56px;padding:0}
  .hsc-btn svg{flex:none;position:relative}.hsc-btn span{position:relative;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
  .hsc-btn.left,.hsc-frame.left,.hsc-teaser.left{right:auto;left:20px}
  .hsc-teaser{position:fixed;bottom:88px;right:20px;z-index:2147483000;max-width:min(270px,calc(100vw - 40px));background:#fff;color:#1f2937;border-radius:16px 16px 4px 16px;padding:11px 32px 11px 14px;font:14px/1.45 system-ui,-apple-system,sans-serif;box-shadow:0 8px 28px rgba(15,23,42,.22);cursor:pointer;animation:hsc-in .35s ease-out}
  .hsc-teaser.left{border-radius:16px 16px 16px 4px}
  .hsc-teaser button{position:absolute;top:6px;right:6px;width:22px;height:22px;border:0;border-radius:50%;background:#f3f4f6;color:#6b7280;font-size:14px;line-height:1;cursor:pointer;padding:0}
  .hsc-frame{position:fixed;bottom:20px;right:20px;z-index:2147483001;width:400px;height:min(720px,calc(100vh - 104px));height:min(720px,calc(100dvh - 104px));min-height:min(520px,calc(100vh - 104px));max-height:calc(100vh - 40px);border:0;border-radius:18px;box-shadow:0 10px 40px rgba(0,0,0,.3);background:#fff;opacity:0;visibility:hidden;transform:translateY(14px) scale(.97);transform-origin:bottom right;transition:opacity .2s,transform .2s,visibility .2s}
  .hsc-frame.left{transform-origin:bottom left}
  .hsc-frame.open{opacity:1;visibility:visible;transform:none}
  @keyframes hsc-in{from{opacity:0;transform:translateY(10px) scale(.92)}to{opacity:1;transform:none}}
  @media(max-width:768px){.hsc-frame{width:calc(100vw - 16px);right:8px;bottom:8px;height:86vh;height:86dvh;min-height:0;max-height:calc(100dvh - 16px);border-radius:18px 18px 14px 14px;transform:translateY(40px)}.hsc-frame.left{left:8px;right:auto}.hsc-frame.open{transform:none}}
  @media(prefers-reduced-motion:reduce){.hsc-btn,.hsc-frame,.hsc-teaser{animation:none;transition:none}}`;
  document.head.appendChild(style);

  const ICON = '<svg width="24" height="24" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M12 2C6.5 2 2 6 2 11c0 2.6 1.2 4.9 3.1 6.5L4 22l4.6-2.2c1.1.3 2.2.4 3.4.4 5.5 0 10-4 10-9s-4.5-9-10-9z"/></svg>';
  const btn = document.createElement('button');
  btn.className = 'hsc-btn'; btn.setAttribute('aria-label', 'Mở chat');
  btn.style.visibility = 'hidden'; // tránh nháy màu/vị trí: hiện sau khi có cấu hình (tối đa 1,5 giây)
  const frame = document.createElement('iframe');
  frame.className = 'hsc-frame'; frame.title = 'Chat'; frame.allow = '';
  let teaser = null, loaded = false;

  function render(label, side, color) {
    btn.innerHTML = ICON + (label ? '<span></span>' : '');
    if (label) btn.querySelector('span').textContent = label; // textContent: nhãn do chủ nhà nhập
    btn.classList.toggle('icon', !label);
    for (const el of [btn, frame, teaser]) if (el) el.classList.toggle('left', side === 'left');
    if (/^#[0-9a-fA-F]{6}$/.test(color || '')) btn.style.setProperty('--c', color);
  }
  render(forcedLabel === undefined ? 'Chat' : forcedLabel, forcedSide || 'right');

  function dismissTeaser(remember) {
    if (teaser) { teaser.remove(); teaser = null; }
    if (remember) { try { localStorage.setItem(TEASER_KEY, '1'); } catch { /* bỏ qua */ } }
  }
  function showTeaser(text, side) {
    try { if (localStorage.getItem(TEASER_KEY)) return; } catch { /* không có localStorage thì cứ hiện */ }
    teaser = document.createElement('div');
    teaser.className = 'hsc-teaser'; teaser.setAttribute('role', 'status');
    teaser.append(document.createTextNode(text)); // textContent: lời chào do chủ nhà nhập
    const x = document.createElement('button'); x.textContent = '×'; x.setAttribute('aria-label', 'Đóng');
    x.onclick = (e) => { e.stopPropagation(); dismissTeaser(true); };
    teaser.append(x);
    teaser.onclick = () => api.open();
    teaser.classList.toggle('left', side === 'left');
    document.body.append(teaser);
  }

  const api = {
    open() { dismissTeaser(true); if (!loaded) { frame.src = origin + '/chat.html?embed=1'; loaded = true; } frame.classList.add('open'); btn.style.display = 'none'; },
    close() { frame.classList.remove('open'); btn.style.display = ''; },
    toggle() { frame.classList.contains('open') ? api.close() : api.open(); },
  };
  btn.onclick = api.open;
  window.addEventListener('message', (e) => { if (e.origin === origin && e.data && e.data.type === 'homestay-chat:close') api.close(); });
  const mount = () => { document.body.append(btn, frame); window.HomestayChat = api; };
  if (document.body) mount(); else document.addEventListener('DOMContentLoaded', mount);

  fetch(origin + '/api/public/config', { signal: AbortSignal.timeout(1500) })
    .then((r) => (r.ok ? r.json() : null))
    .then((c) => {
      if (!c) return;
      const w = c.widget || {};
      const side = forcedSide || w.position || 'right';
      render(forcedLabel === undefined ? (w.buttonLabel ?? 'Chat') : forcedLabel, side, c.brandColor);
      btn.setAttribute('aria-label', 'Mở chat với ' + (w.agentName || c.name));
      if (w.teaser !== false && c.greeting) {
        const first = String(c.greeting).split(/(?<=[.!?])\s/)[0].slice(0, 110);
        setTimeout(() => { if (!frame.classList.contains('open')) showTeaser(first, side); }, 2500);
      }
    })
    .catch(() => {})
    .finally(() => { btn.style.visibility = ''; });
})();
