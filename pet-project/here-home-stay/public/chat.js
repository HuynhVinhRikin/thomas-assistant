(() => {
  const $ = (id) => document.getElementById(id);
  const list = $('list'), input = $('input'), send = $('send'), form = $('form'), composer = $('composer');
  const params = new URLSearchParams(location.search);
  const embed = params.has('embed');
  const preview = params.has('preview'); // xem trước trong admin: không lưu phiên
  if (embed) { document.body.classList.add('embed'); $('close').hidden = false; }
  $('close').onclick = () => parent.postMessage({ type: 'homestay-chat:close' }, '*');

  const KEY = 'hs_chat_conv';
  let convId = preview ? null : localStorage.getItem(KEY);
  let busy = false;
  let lastText = '';
  let cfg = null;

  function add(text, cls) {
    const d = document.createElement('div');
    d.className = 'msg ' + cls;
    d.textContent = text; // luôn textContent: chống XSS
    list.appendChild(d);
    list.scrollTop = list.scrollHeight;
    return d;
  }
  function addGreeting(text) {
    const d = add(text, 'bot greeting');
    setTimeout(() => d.classList.add('settled'), 2100); // vòng sáng quét một lần rồi dịu xuống viền nhạt
  }
  function addTyping() {
    const d = document.createElement('div');
    d.className = 'msg bot typing';
    d.setAttribute('aria-label', 'Đang trả lời');
    d.innerHTML = '<i></i><i></i><i></i>'; // nội dung tĩnh do mình viết
    list.appendChild(d); list.scrollTop = list.scrollHeight;
    return d;
  }
  function safeUrl(u) { return /^https?:\/\//i.test(u || '') ? u : null; }
  function addHandoff(h) {
    if (!h) return;
    const box = document.createElement('div');
    box.className = 'handoff';
    if (h.phone) { const a = document.createElement('a'); a.href = 'tel:' + h.phone.replace(/[^\d+]/g, ''); a.textContent = 'Gọi ' + h.phone; box.appendChild(a); }
    const z = safeUrl(h.zaloUrl);
    if (z) { const a = document.createElement('a'); a.href = z; a.target = '_blank'; a.rel = 'noopener'; a.textContent = 'Nhắn Zalo'; box.appendChild(a); }
    if (box.children.length) { list.appendChild(box); list.scrollTop = list.scrollHeight; }
  }
  function setBusy(b) { busy = b; send.disabled = b; }

  // Nút gợi ý chỉ có tác dụng một lần: bấm xong thì thay bằng gợi ý của lượt sau
  function setQuick(listIn) {
    const q = $('quick');
    q.replaceChildren();
    const items = listIn && listIn.length ? listIn : (cfg && cfg.widget.quickReplies) || [];
    for (const text of items) {
      const b = document.createElement('button'); b.type = 'button'; b.textContent = text;
      b.onclick = () => { q.replaceChildren(); submit(text); };
      q.appendChild(b);
    }
  }

  async function api(path, opts) {
    const r = await fetch(path, { headers: { 'content-type': 'application/json' }, ...opts });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) { const e = new Error(j.message || 'Lỗi'); e.code = j.error; e.status = r.status; throw e; }
    return j;
  }

  async function submit(text, isRetry) {
    if (busy || !text.trim()) return;
    lastText = text;
    if (!isRetry) add(text, 'user');
    setBusy(true);
    const typing = addTyping();
    try {
      const r = await api('/api/chat', { method: 'POST', body: JSON.stringify({ conversationId: convId, message: text }) });
      convId = r.conversationId; if (!preview) localStorage.setItem(KEY, convId);
      typing.remove();
      add(r.reply, 'bot');
      addHandoff(r.handoff);
      setQuick(r.quickReplies);
    } catch (e) {
      typing.remove();
      if (e.code === 'conversation_not_found') { convId = null; localStorage.removeItem(KEY); return submitAgain(text); }
      const box = add(e.status === 429 ? e.message : 'Không gửi được tin nhắn. ' + (e.message || ''), 'bot err');
      if (e.status !== 429 && e.code !== 'message_too_long') {
        const b = document.createElement('button'); b.className = 'retry'; b.textContent = 'Thử lại';
        b.onclick = () => { box.remove(); submit(lastText, true); };
        box.appendChild(document.createElement('br')); box.appendChild(b);
      }
      if (cfg) addHandoff(cfg.contact);
    } finally { setBusy(false); input.focus(); }
  }
  function submitAgain(t) { setBusy(false); return submit(t, true); }

  // ô nhập tự giãn đến 132px; Enter gửi, Shift+Enter xuống dòng (không gửi khi đang gõ dấu tiếng Việt)
  function autosize() {
    input.style.height = 'auto';
    input.style.height = Math.min(input.scrollHeight, 132) + 'px';
    composer.classList.toggle('expanded', input.scrollHeight > 44);
  }
  input.addEventListener('input', autosize);
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); form.requestSubmit(); }
  });
  form.addEventListener('submit', (e) => { e.preventDefault(); const t = input.value; if (!t.trim() || busy) return; input.value = ''; autosize(); submit(t); });

  $('reset').onclick = () => {
    if (busy) return;
    convId = null; localStorage.removeItem(KEY);
    list.replaceChildren();
    if (cfg) addGreeting(cfg.greeting);
    setQuick([]); input.focus();
  };

  async function init() {
    try {
      cfg = await api('/api/public/config');
      document.documentElement.style.setProperty('--brand', cfg.brandColor);
      const w = cfg.widget;
      $('title').textContent = w.agentName; document.title = cfg.name;
      $('role').textContent = w.agentRole;
      $('avatar').textContent = cfg.name.trim().charAt(0).toUpperCase();
      input.placeholder = w.placeholder;
      $('demo').hidden = cfg.mode !== 'mock';
      setQuick([]);
    } catch { add('Không tải được cấu hình. Vui lòng tải lại trang.', 'bot err'); }
    let restored = false;
    if (convId) {
      try {
        const h = await api('/api/chat/' + encodeURIComponent(convId));
        for (const m of h.messages) add(m.content, m.role === 'user' ? 'user' : 'bot');
        restored = h.messages.length > 0;
      } catch { convId = null; localStorage.removeItem(KEY); }
    }
    if (!restored && cfg) addGreeting(cfg.greeting);
    input.focus();
  }
  init();
})();
