(() => {
  const $ = (id) => document.getElementById(id);
  const list = $('list'), input = $('input'), send = $('send'), form = $('form'), composer = $('composer');
  const params = new URLSearchParams(location.search);
  const embed = params.has('embed');
  const preview = params.has('preview'); // xem trước trong admin: không lưu phiên
  // Câu đệm: ?filler=3 (giây, 0 = tắt) hoặc data-filler-after trên widget.js. Không có thì để server quyết (Platform, mặc định 5 giây)
  const fillerSec = params.has('filler') ? Number(params.get('filler')) : NaN;
  const fillerAfterMs = Number.isFinite(fillerSec) && fillerSec >= 0 && fillerSec <= 30 ? Math.round(fillerSec * 1000) : null;
  if (embed) { document.body.classList.add('embed'); $('close').hidden = false; }
  $('close').onclick = () => parent.postMessage({ type: 'homestay-chat:close' }, '*');

  const KEY = 'hs_chat_conv', CONSENT = 'hs_chat_consent';
  let convId = preview ? null : localStorage.getItem(KEY);
  let busy = false;
  let lastText = '';
  let cfg = null;

  // Số điện thoại trong tin của bot: bấm gọi được và không bị gãy giữa số. Chỉ ghép text node: chống XSS
  const PHONE = /(\b0\d{2,3}(?:[ .]?\d{3}){2}\b)/;
  function setText(d, text, cls) {
    if (!/\bbot\b/.test(cls)) { d.textContent = text; return; }
    d.replaceChildren(...String(text).split(PHONE).map((part, i) => {
      if (i % 2 === 0) return document.createTextNode(part);
      const a = document.createElement('a'); a.className = 'tel'; a.href = 'tel:' + part.replace(/\D/g, ''); a.textContent = part; return a;
    }));
  }
  function add(text, cls) {
    const d = document.createElement('div');
    d.className = 'msg ' + cls;
    setText(d, text, cls);
    list.appendChild(d);
    list.scrollTop = list.scrollHeight;
    return d;
  }
  function addGreeting(text) {
    const d = add(text, 'bot greeting');
    setTimeout(() => d.classList.add('settled'), 2100); // vòng sáng quét một lần rồi dịu xuống viền nhạt
  }
  // Luật AI: khách phải biết đang nói chuyện với AI. Dòng này cố định trong mã, chủ nhà không sửa/tắt được.
  function addAiNotice() {
    const d = document.createElement('div'); d.className = 'notice';
    d.textContent = 'Trợ lý AI, không phải nhân viên. Giá và phòng trống chỉ để tham khảo.';
    list.appendChild(d);
  }
  const consented = () => { try { return !!localStorage.getItem(CONSENT); } catch { return false; } };
  function setLocked(on) { input.disabled = on; send.disabled = on || busy; $('quick').hidden = on; }
  // Luật bảo vệ dữ liệu cá nhân: xin đồng ý trước khi khách nhập thông tin
  function addConsent() {
    setLocked(true);
    const box = document.createElement('div'); box.className = 'consent';
    box.append(document.createTextNode('Tin nhắn của anh/chị (có thể gồm tên, SĐT, ngày ở) được lưu và xử lý bằng AI để tư vấn, chuyển yêu cầu đặt phòng cho chủ nhà. Xem '));
    const a = document.createElement('a'); a.href = '/privacy.html'; a.target = '_blank'; a.rel = 'noopener'; a.textContent = 'Chính sách bảo mật'; box.append(a, document.createTextNode('.'));
    const b = document.createElement('button'); b.type = 'button'; b.textContent = 'Đồng ý và bắt đầu';
    b.onclick = () => { try { localStorage.setItem(CONSENT, new Date().toISOString()); } catch { /* bỏ qua */ } box.remove(); setLocked(false); input.focus(); };
    box.append(b); list.appendChild(box); list.scrollTop = list.scrollHeight;
  }
  function addTyping() {
    const d = document.createElement('div');
    d.className = 'msg bot typing';
    d.setAttribute('aria-label', 'Đang trả lời');
    d.innerHTML = '<i></i><i></i><i></i>'; // nội dung tĩnh do mình viết
    list.appendChild(d); list.scrollTop = list.scrollHeight;
    return d;
  }
  const monEl2 = (tag, text, cls) => { const e = document.createElement(tag); e.textContent = text; e.className = cls; return e; };
  const vnd = (n) => n.toLocaleString('vi-VN') + 'đ';
  const pick = (t, re) => { const m = re.exec(t || ''); return m ? m[1] : null; };
  // Danh sách phòng kiểu Orchexa: "N phòng", thẻ trượt ngang (mỗi phòng một thẻ), chấm báo vị trí, nút Xem chi tiết / Đặt ngay
  function addCards(c) {
    if (c.intro) add(c.intro, 'bot');
    const cap = document.createElement('div'); cap.className = 'cards-cap';
    cap.textContent = c.items.length + ' phòng'; list.appendChild(cap);
    const track = document.createElement('div'); track.className = 'cards';
    for (const it of c.items) {
      const d = document.createElement('div'); d.className = 'card';
      const img = document.createElement('div'); img.className = 'card-img';
      const ph = it.photo && (safeUrl(it.photo) || (/^\/img\/[\w-]+\.(jpe?g|png|webp|svg)$/.test(it.photo) ? it.photo : null));
      if (ph) { img.classList.add('has-photo'); img.style.backgroundImage = 'url("' + encodeURI(ph) + '")'; img.setAttribute('role', 'img'); img.setAttribute('aria-label', (it.illustrative ? 'Ảnh minh họa phòng ' : 'Ảnh phòng ') + it.name); if (it.illustrative) img.append(monEl2('em', 'Ảnh minh họa', 'card-badge')); }
      else { const m = document.createElement('div'); m.className = 'mono'; m.textContent = it.name.split(/\s+/).map((w) => w[0]).join('').slice(0, 2).toUpperCase(); const l = document.createElement('div'); l.className = 'mono-l'; l.textContent = it.name; img.append(m, l); }
      const h = document.createElement('div'); h.className = 'card-name'; h.textContent = it.name;
      const price = document.createElement('div'); price.className = 'card-price';
      const we = pick(it.note, /cuối tuần\s*([\d.]+)\s*đ/i), hol = pick(it.note, /lễ\s*([\d.]+)\s*đ/i);
      price.textContent = it.total ? 'Tổng ' + vnd(it.total) + (it.nights ? ' / ' + it.nights + ' đêm' : '') : it.price == null ? 'Giá chưa xác nhận' : we || hol ? ['Ngày thường ' + vnd(it.price), we && 'Cuối tuần ' + we + 'đ', hol && 'Lễ ' + hol + 'đ'].filter(Boolean).join(' · ') : 'Từ ' + vnd(it.price) + '/đêm';
      const meta = document.createElement('div'); meta.className = 'card-meta'; meta.textContent = it.guests ? 'Tối đa ' + it.guests + ' khách' : '';
      const b1 = document.createElement('button'); b1.type = 'button'; b1.className = 'card-btn ghost'; b1.textContent = 'Xem chi tiết';
      b1.onclick = () => { if (!busy) submit('Cho mình xem chi tiết phòng ' + it.name); };
      const b2 = document.createElement('button'); b2.type = 'button'; b2.className = 'card-btn solid'; b2.textContent = 'Đặt ngay';
      b2.onclick = () => { if (!busy) submit('Đặt phòng ' + it.name); };
      d.append(img, h, price, meta, b1, b2); track.append(d);
    }
    list.appendChild(track);
    const dots = document.createElement('div'); dots.className = 'dots';
    c.items.forEach(() => dots.append(document.createElement('i')));
    list.appendChild(dots);
    const upd = () => { const w = track.firstChild ? track.firstChild.offsetWidth + 8 : 1; const k = Math.min(c.items.length - 1, Math.round(track.scrollLeft / w)); [...dots.children].forEach((x, n) => x.classList.toggle('on', n === k)); };
    track.addEventListener('scroll', upd, { passive: true }); upd();
    if (c.outro) add(c.outro, 'bot');
    list.scrollTop = list.scrollHeight;
  }
  function safeUrl(u) { return /^https?:\/\//i.test(u || '') ? u : null; }
  function addHandoff(h) {
    if (!h) return;
    const box = document.createElement('div');
    box.className = 'handoff';
    const digits = (x) => x.replace(/\D/g, '');
    const said = [...list.querySelectorAll('.msg.bot')].pop();
    if (h.phone && !(said && [...said.querySelectorAll('a.tel')].some((a) => digits(a.textContent) === digits(h.phone)))) { const a = document.createElement('a'); a.href = 'tel:' + h.phone.replace(/[^\d+]/g, ''); a.textContent = 'Gọi ' + h.phone; box.appendChild(a); }
    const z = safeUrl(h.zaloUrl);
    if (z) { const a = document.createElement('a'); a.href = z; a.target = '_blank'; a.rel = 'noopener'; a.textContent = 'Nhắn Zalo'; box.appendChild(a); }
    if (box.children.length) { list.appendChild(box); list.scrollTop = list.scrollHeight; }
  }
  function setBusy(b) { busy = b; send.disabled = b || input.disabled; }

  // Nút gợi ý chỉ có tác dụng một lần: bấm xong thì thay bằng gợi ý của lượt sau
  function setQuick(listIn, booking) {
    const q = $('quick');
    q.replaceChildren();
    const items = listIn && listIn.length ? listIn : booking ? [] : (cfg && cfg.widget.quickReplies) || []; // đang đặt phòng thì không bày lại gợi ý chung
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

  // Gửi theo kiểu stream: chữ hiện dần khi AI đang viết. Trình duyệt/mạng không hỗ trợ thì tự quay về gửi thường.
  async function chatStream(body, onDelta, onFiller) {
    const r = await fetch('/api/chat?stream=1', { method: 'POST', headers: { 'content-type': 'application/json', accept: 'text/event-stream' }, body: JSON.stringify(body) });
    if (!/event-stream/.test(r.headers.get('content-type') || '') || !r.body) {
      const j = await r.json().catch(() => ({}));
      if (!r.ok) { const e = new Error(j.message || 'Lỗi'); e.code = j.error; e.status = r.status; throw e; }
      return j;
    }
    const reader = r.body.getReader(), dec = new TextDecoder();
    let buf = '', final = null;
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      buf += dec.decode(value, { stream: true });
      let i;
      while ((i = buf.indexOf('\n\n')) >= 0) {
        const chunk = buf.slice(0, i); buf = buf.slice(i + 2);
        const line = chunk.split('\n').find((l) => l.startsWith('data:'));
        if (!line) continue;
        let j; try { j = JSON.parse(line.slice(5)); } catch { continue; }
        if (j.error) { const e = new Error(j.error.message || 'Lỗi'); e.code = j.error.code; throw e; }
        if (j.done) final = j; else if (j.delta) onDelta(j.delta); else if (j.filler && onFiller) onFiller(j.filler);
      }
    }
    if (!final) throw new Error('Kết nối bị ngắt giữa chừng');
    return final;
  }

  async function submit(text, isRetry) {
    if (busy || !text.trim()) return;
    lastText = text;
    if (!isRetry) add(text, 'user');
    setBusy(true);
    let typing = addTyping();
    let live = null, acc = '';
    try {
      const body = { conversationId: convId, message: text };
      if (fillerAfterMs != null) body.fillerAfterMs = fillerAfterMs;
      const r = await chatStream(body, (d) => {
        acc += d;
        if (!live) { typing.remove(); live = add('', 'bot'); }
        live.textContent = acc; list.scrollTop = list.scrollHeight;
      }, (f) => { // câu đệm: hiện như một tin của bot, chấm "đang trả lời" chạy tiếp ở dưới
        if (live) return;
        typing.remove(); add(f, 'bot filler'); typing = addTyping();
      });
      convId = r.conversationId; if (!preview) localStorage.setItem(KEY, convId);
      typing.remove();
      if (r.cards && r.cards.items.length) { if (live) live.remove(); addCards(r.cards); }
      else if (live) { setText(live, r.reply, 'bot'); list.scrollTop = list.scrollHeight; } // câu cuối có thể khác bản đang hiện (bộ lọc chặn, ghép thêm bước đặt phòng)
      else add(r.reply, 'bot');
      addHandoff(r.handoff);
      setQuick(r.quickReplies, r.state === 'collecting_booking');
    } catch (e) {
      typing.remove(); if (live) live.remove();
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
  form.addEventListener('submit', (e) => { e.preventDefault(); stopMic(); const t = input.value; if (!t.trim() || busy) return; input.value = ''; autosize(); submit(t); });

  // ---- Nói thay vì gõ: nhận giọng nói của trình duyệt (tiếng Việt), chữ hiện vào ô nhập, khách xem lại rồi tự bấm gửi ----
  const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
  const mic = $('mic');
  let rec = null, micBase = '';
  function stopMic() { if (rec) { try { rec.stop(); } catch { /* đã dừng */ } } }
  if (SR && mic) {
    mic.hidden = false;
    mic.onclick = () => {
      if (rec) return stopMic();
      if (input.disabled) return;
      rec = new SR();
      rec.lang = 'vi-VN'; rec.interimResults = true; rec.continuous = false; rec.maxAlternatives = 1;
      micBase = input.value.trim() ? input.value.trim() + ' ' : '';
      const ph = input.placeholder;
      rec.onstart = () => { mic.classList.add('rec'); mic.setAttribute('aria-label', 'Đang nghe, bấm để dừng'); input.placeholder = 'Em đang nghe…'; };
      rec.onresult = (ev) => {
        let t = '';
        for (let i = 0; i < ev.results.length; i++) t += ev.results[i][0].transcript;
        input.value = (micBase + t).slice(0, 1200); autosize();
      };
      rec.onerror = (ev) => {
        if (ev.error === 'not-allowed' || ev.error === 'service-not-allowed') add('Trình duyệt chưa cho dùng micro. Anh/chị bật quyền micro cho trang này, hoặc gõ tin nhắn nhé.', 'bot');
        else if (ev.error === 'network') add('Chưa kết nối được dịch vụ nhận giọng nói, anh/chị gõ tin nhắn giúp em nhé.', 'bot');
      };
      rec.onend = () => { rec = null; mic.classList.remove('rec'); mic.setAttribute('aria-label', 'Nói thay vì gõ'); input.placeholder = ph; input.focus(); };
      try { rec.start(); } catch { rec = null; }
    };
  }

  $('reset').onclick = () => {
    if (busy) return;
    convId = null; localStorage.removeItem(KEY);
    list.replaceChildren(); addAiNotice();
    if (cfg) addGreeting(cfg.greeting);
    if (!consented() && !preview) addConsent();
    setQuick([]); input.focus();
  };
  $('wipe').onclick = async (e) => {
    e.preventDefault();
    if (busy || !confirm('Xóa toàn bộ cuộc trò chuyện này khỏi hệ thống?')) return;
    if (convId) { try { await api('/api/chat/' + encodeURIComponent(convId), { method: 'DELETE' }); } catch { alert('Chưa xóa được, vui lòng thử lại.'); return; } }
    $('reset').onclick();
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
    list.replaceChildren(); addAiNotice();
    let restored = false;
    if (convId) {
      try {
        const h = await api('/api/chat/' + encodeURIComponent(convId));
        for (const m of h.messages) add(m.content, m.role === 'user' ? 'user' : 'bot');
        restored = h.messages.length > 0;
      } catch { convId = null; localStorage.removeItem(KEY); }
    }
    if (!restored && cfg) addGreeting(cfg.greeting);
    if (!consented() && !preview) addConsent();
    input.focus();
  }
  init();
})();
