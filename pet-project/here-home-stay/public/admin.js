(() => {
  const $ = (id) => document.getElementById(id);
  const tab = $('tab'), msg = $('msg'), acts = $('acts');
  let data = null, me = null, current = 'home', pending = 0;

  async function api(path, method = 'GET', body) {
    const r = await fetch('/api' + path, { method, headers: { 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) { const e = new Error(j.message || 'Lỗi'); e.status = r.status; throw e; }
    return j;
  }
  const flash = (t, ok = true) => { msg.textContent = t; msg.className = ok ? 'ok' : 'err'; };
  // el(): mọi chuỗi con đều thành text node (không bao giờ là HTML) nên không có XSS
  function el(tag, props = {}, ...kids) {
    const e = document.createElement(tag);
    for (const [k, v] of Object.entries(props)) {
      if (k === 'class') e.className = v;
      else if (k.includes('-')) e.setAttribute(k, v);
      else e[k] = v;
    }
    for (const k of kids) e.append(k);
    return e;
  }
  const field = (label, input) => el('label', {}, label, input);
  const card = (title, right, ...body) => el('div', { class: 'card' }, el('div', { class: 'hd' }, el('h3', {}, title), right ? el('span', { class: 'r' }, right) : ''), el('div', { class: 'bd' }, ...body));
  const txt = (obj, key, ph) => { const i = el('input', { value: obj[key] ?? '', placeholder: ph || '' }); i.oninput = () => { obj[key] = i.value; }; return i; };
  // Đồng bộ Thomas Platform: câu trả lời cho khách chạy qua model (pipeline) nào, ai quản lý, gồm những bước nào
  const STEP_KIND = { classify: 'phân loại', llm: 'LLM', vote: 'bỏ phiếu' };
  const BY = { thomas: 'Thomas Platform quản lý (gán cho key này)', admin: 'chọn ở trang Chế độ AI', default: 'model mặc định của Thomas Platform', env: 'theo cấu hình máy chủ (.env)' };
  const thomasLine = (c) => {
    const eff = c.effective || {}, t = c.thomas;
    const m = t && [t.reply, ...t.options].find((o) => o && o.model === eff.model && o.steps);
    return el('div', { class: 'tm' },
      el('p', {}, 'Câu trả lời cho khách (nhóm "AI viết") chạy qua ', el('b', {}, eff.model || 'model nền'), m ? ` · phiên bản ${m.version}` : '', el('span', { class: 'muted' }, ' · ' + (BY[eff.by] || ''))),
      m ? el('div', { class: 'tm-steps' }, ...Object.values(m.steps.reduce((g, s, i) => { (g[s.col ?? i] ||= []).push(s); return g; }, {})).flatMap((col, i) => [
        i ? el('span', { class: 'muted' }, '→') : '',
        el('span', { class: 'tm-col' }, ...col.flatMap((s, j) => [j ? el('span', { class: 'muted' }, 'hoặc') : '', el('span', { class: 'pill' + (s.type === 'classify' ? ' k-tool' : ' k-ai'), title: s.when ? 'chạy khi ' + s.when : '' }, `${s.name} · ${STEP_KIND[s.type] || s.type}`)]))])) : '',
      m && m.steps.some((s) => s.when) ? el('p', { class: 'hint' }, 'Rê chuột vào từng bước để xem điều kiện chạy. Sửa pipeline ở Thomas Platform → Pipeline.') : '',
      !t ? el('p', { class: 'hint' }, 'Chưa đọc được model từ Thomas Platform (chưa nối, hoặc Platform bản cũ chưa có GET /v1/model).') : '');
  };
  const txtNull = (obj, key, ph) => { const i = el('input', { value: obj[key] ?? '', placeholder: ph || '' }); i.oninput = () => { obj[key] = i.value.trim() || null; }; return i; };
  const area = (obj, key) => { const i = el('textarea', { value: obj[key] ?? '' }); i.oninput = () => { obj[key] = i.value; }; return i; };
  const numNull = (obj, key) => { const i = el('input', { type: 'number', min: 0, value: obj[key] ?? '' }); i.oninput = () => { obj[key] = i.value === '' ? null : Number(i.value); }; return i; };
  const list = (obj, key, ph) => { const i = el('input', { value: (obj[key] || []).join(', '), placeholder: ph }); i.oninput = () => { obj[key] = i.value.split(',').map((s) => s.trim()).filter(Boolean); }; return i; };
  const STATUS = { pending: 'Chờ xử lý', contacted: 'Đã liên hệ', closed: 'Đã đóng' };
  const pill = (s) => el('span', { class: 'pill s-' + s }, STATUS[s] || s);

  // KHÔNG gán lại data bằng kết quả trả về: các ô nhập đang ghi vào object hiện tại, gán lại thì lần lưu sau mất thay đổi
  async function save() {
    try { await api('/admin/config', 'PUT', data); flash('Đã lưu'); return true; } catch (e) { flash(e.message, false); return false; }
  }
  const saveBtn = (label = 'Lưu thay đổi', after) => el('button', { class: 'btn main', onclick: async () => { if (await save() && after) after(); } }, label);

  const PAGES = [
    ['home', 'Tổng quan', 'Tình hình hôm nay và việc cần làm.'],
    ['calendar', 'Lịch phòng', 'Các yêu cầu đặt phòng theo từng phòng và ngày. Bấm vào thanh để xem chi tiết. Đây là yêu cầu, chưa phải phòng đã xác nhận.'],
    ['bookings', 'Yêu cầu đặt phòng', 'Các yêu cầu khách gửi qua chat, chờ chủ nhà xác nhận. Hệ thống không tự xác nhận phòng.'],
    ['chats', 'Hội thoại', 'Khách hỏi gì, tầng nào trả lời (code hay AI) và mất bao lâu. Dùng để sửa kịch bản.'],
    ['rules', 'Luồng xử lý', 'Câu khách đi qua các nhóm luật từ trên xuống, luật đầu tiên khớp sẽ trả lời; không luật nào khớp mới gọi AI. Số liệu lấy từ hội thoại thật.'],
    ['scripts', 'Kịch bản', 'Câu trả lời có sẵn cho chào hỏi/cảm ơn/spam, dặn thêm cho AI, và bật tắt việc bỏ qua AI.'],
    ['llm', 'Chế độ AI', 'Chọn trả lời nhanh hay suy nghĩ kỹ, đổi model và thử tốc độ ngay, không cần vào server.'],
    ['crm', 'Kết nối CRM', 'Nối CRM của homestay để chat và admin xem phòng trống theo lịch thật.'],
    ['kb', 'Knowledge base', 'Cập nhật tri thức cho trợ lý: mỗi lần cập nhật tốn 1 trong số lượt của năm.'],
    ['widget', 'Giao diện chat', 'Màu sắc, vị trí và lời chào của khung chat trên website.'],
    ['onboard', 'Hồ sơ & giải pháp', 'Thu thập thông tin doanh nghiệp, kiểm tra còn thiếu gì và ra giải pháp gửi chủ nhà.'],
    ['info', 'Thông tin', 'Thông tin cơ bản mà trợ lý dùng để trả lời khách.'],
    ['rooms', 'Phòng', 'Tối đa 4 phòng. Thiếu thông tin nào, trợ lý sẽ nói "chưa có thông tin xác nhận" thay vì đoán.'],
    ['policy', 'Chính sách', 'Hủy phòng, phụ thu, trẻ em, thú cưng, đặt cọc.'],
    ['faq', 'Câu hỏi thường gặp', 'Trợ lý ưu tiên trả lời từ các câu này.'],
    ['gaps', 'Chưa có dữ liệu', 'Câu khách đã hỏi mà trợ lý phải trả lời "chưa có thông tin" (30 ngày gần nhất). Điền dần từng mục, bot trả lời được ngay, không cần sửa code.'],
    ['embed', 'Nhúng & tích hợp', 'Mã nhúng website, API, webhook và mức dùng hôm nay.'],
  ];
  const pageOf = (id) => PAGES.find((p) => p[0] === id);
  const EMB = new URLSearchParams(location.search).has('embed'); // nhúng trong khung CRM (/admin.html): bỏ thanh bên và tiêu đề, CRM lo phần đó

  const pages = {
    async home() {
      const { bookings } = await api('/admin/bookings');
      const pend = bookings.filter((b) => b.status === 'pending');
      const u = me.usage;
      const kpis = el('div', { class: 'kpis' },
        ...[['Yêu cầu chờ xử lý', pend.length], ['Tin nhắn hôm nay', u.chats], ['Token hôm nay', u.input_tokens + u.output_tokens], ['Chế độ trợ lý', me.mode === 'mock' ? 'DEMO' : 'AI thật']]
          .map(([l, v]) => el('div', { class: 'kpi' }, el('span', {}, l), el('b', {}, String(v)))));
      const parts = [];
      if (pend.length) {
        const a = el('a', { onclick: () => show('bookings') }, 'Xem ngay');
        parts.push(el('div', { class: 'warnbox' }, `Có ${pend.length} yêu cầu đặt phòng đang chờ bạn liên hệ. `, a));
      }
      parts.push(kpis);
      parts.push(card('Yêu cầu mới nhất', null, bookingTable(bookings.slice(0, 5), false)));
      const k = me.integration;
      parts.push(card('Kết nối', null, el('div', { class: 'muted' },
        `Google Sheet: ${me.sheets.enabled ? (me.sheets.lastError ? 'LỖI đồng bộ, đang dùng dữ liệu đã lưu' : 'đã kết nối') : 'chưa bật (dữ liệu lưu trên máy chủ)'}`),
        el('div', { class: 'muted' }, `Webhook đặt phòng: ${k.webhook ? 'đã bật' : 'chưa bật'} · API key cho hệ thống khác: ${k.apiKey ? 'đã bật' : 'chưa bật'}`)));
      tab.replaceChildren(...parts);
    },

    async calendar() {
      const { bookings } = await api('/admin/bookings');
      const DAY = 86400000, iso = (t) => new Date(t).toISOString().slice(0, 10);
      const ms = (d) => Date.parse(d + 'T00:00:00Z');
      const now = new Date(); const today = iso(Date.UTC(now.getFullYear(), now.getMonth(), now.getDate()));
      let start = ms(today) - 2 * DAY; const N = 21;
      const holder = el('div', { class: 'card cal' });
      const live = bookings.filter((b) => b.status !== 'closed');
      const rows = [...data.rooms.map((r) => [r.id, r.name]), ['', 'Chưa chọn phòng']];
      const render = () => {
        const days = Array.from({ length: N }, (_, i) => start + i * DAY);
        const head = el('tr', {}, el('th', { class: 'room' }, 'Phòng'), ...days.map((d) => {
          const dt = new Date(d), wd = dt.getUTCDay();
          return el('th', { class: (iso(d) === today ? 'today ' : '') + (wd === 0 || wd === 6 ? 'we' : '') }, ['CN', 'T2', 'T3', 'T4', 'T5', 'T6', 'T7'][wd], el('br'), `${dt.getUTCDate()}/${dt.getUTCMonth() + 1}`);
        }));
        const trs = rows.map(([rid, name]) => {
          const mine = live.filter((b) => (b.roomId || '') === rid);
          const tds = []; let i = 0;
          while (i < N) {
            const day = iso(days[i]);
            const b = mine.find((x) => x.checkIn <= day && day < x.checkOut);
            if (!b) { tds.push(el('td', {})); i++; continue; }
            let span = 1; while (i + span < N && iso(days[i + span]) < b.checkOut) span++;
            tds.push(el('td', { colSpan: span }, el('span', { class: 'bar ' + b.status, onclick: () => openDrawer(b), title: `${b.id} · ${b.checkIn} → ${b.checkOut}` }, b.customerName)));
            i += span;
          }
          return el('tr', {}, el('th', { class: 'room' }, name), ...tds);
        });
        holder.replaceChildren(el('div', { class: 'tw' }, el('table', {}, el('thead', {}, head), el('tbody', {}, ...trs))));
      };
      const nav = (d) => () => { start += d * DAY; render(); };
      setActs(el('button', { class: 'btn sm', onclick: nav(-7) }, '← Tuần trước'), el('button', { class: 'btn sm', onclick: () => { start = ms(today) - 2 * DAY; render(); } }, 'Hôm nay'), el('button', { class: 'btn sm', onclick: nav(7) }, 'Tuần sau →'));
      render();
      tab.replaceChildren(availCard(), holder, el('div', { class: 'legend' }, el('span', {}, el('i', { class: 'lg pending' }), 'Chờ xử lý'), el('span', {}, el('i', { class: 'lg contacted' }), 'Đã liên hệ')));
    },

    async bookings() {
      const { bookings } = await api('/admin/bookings');
      let filter = 'all';
      const holder = el('div', { class: 'card' });
      const chips = el('div', { class: 'chips' });
      const render = () => {
        chips.replaceChildren(...[['all', 'Tất cả'], ...Object.entries(STATUS)].map(([k, l]) => el('button', { class: 'chip', 'aria-pressed': String(filter === k), onclick: () => { filter = k; render(); } }, l)));
        const rows = filter === 'all' ? bookings : bookings.filter((b) => b.status === filter);
        holder.replaceChildren(rows.length ? el('div', { class: 'tw' }, bookingTable(rows, true, async () => { pending = (await api('/admin/bookings?status=pending')).bookings.length; renderNav(); })) : el('div', { class: 'bd muted' }, 'Chưa có yêu cầu nào.'));
      };
      render();
      tab.replaceChildren(chips, holder);
    },


    async chats() {
      const st = await api('/admin/chat-stats?days=7');
      let list = await api('/admin/conversations?limit=200');
      const SRC = { cache: 'Câu AI đã trả lời trước (cache)', smalltalk: 'Chào hỏi (code)', spam: 'Spam (code)', offtopic: 'Ngoài phạm vi (code)', cancel: 'Hủy đơn (code)', lookup: 'Tra đơn (code)', lookup_crm: 'Tra đơn từ CRM', lookup_local: 'Tra đơn (dữ liệu chat)', crm: 'Phòng trống từ CRM', avail_local: 'Phòng trống (dữ liệu chat)', label: 'Nút gợi ý (dữ liệu)', data: 'Câu ngắn (dữ liệu)', booking: 'Luồng đặt phòng (code)', handoff: 'Chuyển chủ nhà (code)', status: 'Hỏi tình trạng (code)', secret: 'Chặn hỏi bí mật (code)', mock: 'Demo (dữ liệu)', llm: 'AI', llm_error: 'AI bị lỗi', llm_guard: 'AI bị chặn', 'cũ': 'Tin cũ (chưa ghi tầng)' };
      const isLlm = (k) => k === 'llm' || k === 'llm_error' || k === 'llm_guard';
      const kp = el('div', { class: 'kpis' }, ...[['Câu trả lời 7 ngày', st.total], ['Phải gọi AI', st.llm], ['Tiết kiệm được', st.savedPercent == null ? '—' : st.savedPercent + '%']].map(([l, v]) => el('div', { class: 'kpi' }, el('span', {}, l), el('b', {}, String(v)))));
      // Thanh "chậm ở đâu": mỗi chặng của một câu trả lời chiếm bao nhiêu mili giây
      const STAGES = [['code', 'Code (lọc, định tuyến, lưu)', '#94a3b8'], ['crm', 'CRM (lịch, đơn)', '#f59e0b'], ['retrieve', 'Tìm đoạn liên quan (embedding)', '#8b5cf6'], ['llm', 'Model AI', '#0f766e']];
      const stageBar = (stages, avgMs, mini) => {
        const tot = STAGES.reduce((a, [k]) => a + (stages[k] || 0), 0) || 1;
        const bar = el('div', { class: 'sbar' + (mini ? ' mini' : '') }, ...STAGES.filter(([k]) => stages[k] > 0).map(([k, l, c]) => el('span', { style: `width:${Math.max(2, (stages[k] / tot) * 100)}%;background:${c}`, title: `${l}: ${stages[k]} ms` })));
        if (mini) return bar;
        const worst = STAGES.reduce((b, x) => ((stages[x[0]] || 0) > (stages[b[0]] || 0) ? x : b), STAGES[0]);
        return el('div', {}, bar, el('div', { class: 'slegend' }, ...STAGES.map(([k, l, c]) => el('span', {}, el('i', { style: 'background:' + c }), `${l}: `, el('b', {}, (stages[k] || 0) + ' ms'), ` (${Math.round(((stages[k] || 0) / tot) * 100)}%)`))),
          el('p', { class: 'hint' }, `Trung bình ${avgMs} ms/câu. Chặng chiếm nhiều nhất: `, el('b', {}, worst[1]), '.'));
      };
      const stagePanel = (title, g) => g && g.n ? el('div', { class: 'stg' }, el('h4', {}, `${title} (${g.n} câu)`), stageBar(g.stages, g.avgMs)) : el('p', { class: 'muted' }, `${title}: chưa có số liệu (chỉ đo các câu trả lời từ bản này trở đi).`);
      const iv = st.intents;
      const intentBox = iv && iv.n ? el('div', {}, el('p', { class: 'hint' }, `Platform chấm ý định cho ${iv.n} câu, chạy song song nên chưa đổi câu trả lời. Dòng nào ý định một đằng, tầng trả lời một nẻo là chỗ bộ định tuyến có thể đang sót hoặc nhầm.`),
        el('table', {}, el('tr', {}, ...['Ý định (Platform)', 'Mức', 'Tầng đã trả lời', 'Số câu'].map((h) => el('th', {}, h))),
          ...iv.groups.map((g) => el('tr', {}, el('td', {}, g.intent || 'không khớp'), el('td', {}, g.level), el('td', {}, SRC[g.source] || g.source), el('td', {}, String(g.n))))))
        : el('p', { class: 'muted' }, 'Chưa có số liệu ý định. Cần: chat chạy chế độ live qua Platform, và API key của chat đã có bộ ý định ở /platform → tab Ý định.');
      const slowBox = el('div', {}, stagePanel('Câu phải gọi AI', st.stages?.llm), stagePanel('Câu code tự trả lời', st.stages?.code));
      const byTbl = el('table', {}, el('tr', {}, ...['Tầng trả lời', 'Số câu', 'TB', 'Chậm nhất'].map((h) => el('th', {}, h))),
        ...st.bySource.map((r) => el('tr', {}, el('td', {}, SRC[r.source] || r.source), el('td', {}, String(r.n)), el('td', {}, r.avgMs == null ? '—' : r.avgMs + ' ms'), el('td', {}, r.maxMs == null ? '—' : r.maxMs + ' ms'))));
      const top = st.topLlm.length ? el('table', {}, el('tr', {}, el('th', {}, 'Câu khách hỏi mà phải gọi AI'), el('th', {}, 'Lần')), ...st.topLlm.map((q) => el('tr', {}, el('td', {}, q.question), el('td', {}, String(q.n)))))
        : el('p', { class: 'muted' }, 'Chưa có câu nào phải gọi AI.');
      const BAD = new Set(['booking_abandoned', 'unanswered', 'complaint', 'dissatisfied']);
      const OK = new Set(['booked', 'thanked']);
      const tone = (o) => (BAD.has(o) ? 's-bad' : OK.has(o) ? 's-closed' : 's-pending');
      const pillOf = (o, labels) => el('span', { class: 'pill ' + tone(o) }, labels[o] || o || '—');
      const issuesBox = (issues) => issues.length ? el('ul', { class: 'issues' }, ...issues.map((i) => el('li', {}, el('b', {}, i.text), i.sample ? el('span', { class: 'muted' }, ' — khách hỏi: "' + i.sample.slice(0, 80) + '"') : ''))) : null;
      const AV = ['#e8a87c', '#85cdca', '#c38d9e', '#41b3a3', '#8e8dbe', '#e27d60', '#7aa5d2', '#9bc27c'];
      const colorOf = (id) => AV[[...String(id)].reduce((a, ch) => a + ch.charCodeAt(0), 0) % AV.length];
      const avatar = (id, label, size) => el('span', { class: 'av' + (size ? ' ' + size : ''), style: 'background:' + colorOf(id) }, (label || 'K').trim().charAt(0).toUpperCase());
      const ago = (iso) => {
        const d = new Date(iso), diff = (Date.now() - d.getTime()) / 60000;
        if (diff < 1) return 'vừa xong'; if (diff < 60) return Math.floor(diff) + ' phút';
        if (diff < 1440 && d.getDate() === new Date().getDate()) return d.toLocaleTimeString('vi-VN', { hour: '2-digit', minute: '2-digit' });
        if (diff < 10080) return d.toLocaleDateString('vi-VN', { weekday: 'short' });
        return d.toLocaleDateString('vi-VN', { day: '2-digit', month: '2-digit' });
      };
      const clock = (iso) => new Date(iso).toLocaleTimeString('vi-VN', { hour: '2-digit', minute: '2-digit' });
      const dayLabel = (iso) => new Date(iso).toLocaleDateString('vi-VN', { weekday: 'long', day: '2-digit', month: '2-digit', year: 'numeric' });
      const thread = el('div', { class: 'thread empty' }, el('p', { class: 'muted' }, 'Chọn một cuộc chat ở bên trái để xem.'));
      const inbox = el('div', { class: 'inbox' });
      let activeId = null;
      // Thông tin khách bot đang nhớ trong cuộc chat (số khách, ngày, phòng, tên, SĐT…): để anh/chị theo dõi bot có hỏi lại không
      const custBox = (cu) => {
        if (!cu) return '';
        const fd = (s) => (s ? s.split('-').reverse().join('/') : '');
        const items = [
          ['Số khách', cu.guests ? cu.guests + ' khách' : ''], ['Ngày', cu.checkIn ? fd(cu.checkIn) + (cu.checkOut ? ' → ' + fd(cu.checkOut) : '') : ''],
          ['Phòng', cu.room || ''], ['Tên', cu.name || ''], ['SĐT/email', cu.contact || ''],
          ['Đồng ý liên hệ', cu.consent ? 'Đã đồng ý' : ''], ['Trạng thái', cu.booking ? 'Đang đặt' + (cu.asking ? ', bot đang hỏi ' + cu.asking : '') : ''],
        ];
        const has = items.some(([, v]) => v);
        return el('div', { class: 'tcust' }, el('b', {}, 'Thông tin khách bot đang nhớ'),
          has ? el('div', { class: 'tcust-grid' }, ...items.map(([k, v]) => el('span', { class: v ? '' : 'muted' }, el('i', {}, k + ': '), v || 'chưa có'))) : el('span', { class: 'muted' }, ' Khách chưa cho thông tin nào.'));
      };
      async function openConv(id) {
        activeId = id; inbox.classList.add('open'); drawList();
        const d = await api('/admin/conversations/' + encodeURIComponent(id));
        const c = d.conversation;
        const body = el('div', { class: 'tbody' });
        let lastDay = '';
        for (const m of d.messages) {
          const day = dayLabel(m.createdAt);
          if (day !== lastDay) { body.append(el('div', { class: 'daysep' }, el('span', {}, day))); lastDay = day; }
          const mine = m.role === 'assistant';
          const meta = [clock(m.createdAt)];
          if (mine && m.ms != null) meta.push(m.ms + ' ms');
          const sb = mine && m.timings ? stageBar(m.timings, m.ms, true) : null;
          if (mine && m.intent) meta.push(`ý định: ${m.intent.intent || 'không khớp'} ${m.intent.score.toFixed(2)} (${m.intent.level})`);
          body.append(el('div', { class: 'brow ' + (mine ? 'bot' : 'cus') },
            mine ? '' : avatar(id, 'K', 'sm'),
            el('div', { class: 'bcol' },
              el('div', { class: 'bubble' }, m.content),
              sb || '',
              el('div', { class: 'bmeta' }, meta.join(' · '), mine && m.source ? el('span', { class: 'pill ' + (isLlm(m.source) ? 's-pending' : 's-closed') }, SRC[m.source] || m.source) : ''))));
        }
        const iss = issuesBox(c.issues);
        thread.className = 'thread';
        thread.replaceChildren(
          el('div', { class: 'thead' },
            el('button', { class: 'back', onclick: () => { inbox.classList.remove('open'); } }, '‹'),
            avatar(id, 'K'),
            el('div', { class: 'tt' }, el('b', {}, 'Khách #' + String(id).slice(0, 6)), el('span', { class: 'muted' }, 'Bắt đầu ' + new Date(c.createdAt).toLocaleString('vi-VN'))),
            pillOf(c.outcome, d.labels)),
          (c.outcomeNote || iss) ? el('div', { class: 'tnote' }, c.outcomeNote || '', iss || '') : '',
          custBox(c.customer),
          body);
        body.scrollTop = body.scrollHeight;
      }
      let only = 'all';
      const chips = el('div', { class: 'chips' });
      const listEl = el('div', { class: 'clist' });
      inbox.append(listEl, thread);
      const drawList = () => {
        const L = list.labels;
        chips.replaceChildren(...[['all', 'Tất cả (' + list.conversations.length + ')'], ['bad', 'Cần xem lại'], ...Object.keys(L).map((k) => [k, L[k] + (list.summary[k] ? ' (' + list.summary[k] + ')' : '')])].map(([k, l]) => el('button', { class: 'chip', 'aria-pressed': String(only === k), onclick: () => { only = k; drawList(); } }, l)));
        const rows = list.conversations.filter((c) => only === 'all' || (only === 'bad' ? BAD.has(c.outcome) || c.issues.length : c.outcome === only));
        listEl.replaceChildren(...(rows.length ? rows.map((c) => el('button', { class: 'citem' + (c.id === activeId ? ' on' : ''), onclick: () => openConv(c.id) },
          avatar(c.id, 'K'),
          el('span', { class: 'cmid' },
            el('span', { class: 'crow1' }, el('b', {}, 'Khách #' + String(c.id).slice(0, 6)), el('span', { class: 'ctime' }, ago(c.updatedAt))),
            el('span', { class: 'cprev' }, (c.lastRole === 'assistant' ? 'Trợ lý: ' : '') + (c.lastMsg || c.firstUser || '').replace(/\s+/g, ' ').slice(0, 80)),
            c.info ? el('span', { class: 'cinfo' }, c.info) : '',
            el('span', { class: 'ctags' }, el('span', { class: 'dot ' + tone(c.outcome) }), el('span', { class: 'muted' }, L[c.outcome] || 'Chưa phân tích'), c.llmCount ? el('span', { class: 'muted' }, ' · AI ' + c.llmCount) : '', c.humanRequestedAt ? el('span', { class: 'pill s-pending' }, 'Khách cần người') : '', c.issues.length ? el('span', { class: 'cbad' }, ' · ' + c.issues.length + ' lỗi') : '')))) : [el('p', { class: 'muted pad' }, 'Không có cuộc chat nào ở mục này.')]));
      };
      drawList();
      const reBtn = el('button', { class: 'btn main', onclick: async () => {
        reBtn.disabled = true; reBtn.textContent = 'Đang phân tích…';
        try { const r = await api('/admin/conversations/analyze', 'POST'); list = await api('/admin/conversations?limit=200'); drawList(); thread.className = 'thread empty'; thread.replaceChildren(el('p', { class: 'muted' }, 'Chọn một cuộc chat ở bên trái để xem.')); activeId = null; inbox.classList.remove('open'); flash('Đã phân tích lại ' + r.analyzed + ' cuộc chat'); }
        catch (e) { flash(e.message, false); }
        reBtn.disabled = false; reBtn.textContent = 'Phân tích lại';
      } }, 'Phân tích lại');
      tab.replaceChildren(kp, card('Hệ thống đang chậm ở đâu? (trung bình 7 ngày)', null, slowBox), card('Ý định từ Platform so với bộ định tuyến (7 ngày)', null, intentBox),
        card('Lịch sử chat', reBtn, chips, inbox, el('p', { class: 'hint' }, 'Mọi cuộc chat được lưu lại. "Phân tích lại" đọc lại toàn bộ chat để đánh dấu khách đi đến đâu (đặt phòng, bỏ dở, im lặng…) và tìm lỗi. Bấm một cuộc chat bên trái để xem toàn bộ tin nhắn.')),
        card('Tầng nào đang trả lời khách (7 ngày)', null, byTbl, el('p', { class: 'hint' }, 'Tầng "code/dữ liệu" trả lời trong vài mili giây và không tốn AI. Càng nhiều càng nhanh, càng rẻ.')),
        card('Câu hỏi hay phải gọi AI nhất', null, top, el('p', { class: 'hint' }, 'Nếu thấy một câu lặp lại nhiều, hãy thêm vào "Câu hỏi thường gặp" để lần sau trả lời ngay.')));
    },

    async rules() {
      const KIND = { code: ['Code', 'k-code'], tool: ['Gọi CRM', 'k-tool'], ai: ['AI', 'k-ai'] };
      let days = 7, rep = null, hit = null;
      const ms = (v) => (v == null ? '—' : v >= 1000 ? (v / 1000).toFixed(1) + ' s' : v + ' ms');
      const body = el('div');
      const periods = el('span', { class: 'seg' });
      const drawPeriods = () => periods.replaceChildren(...[[1, '24 giờ'], [7, '7 ngày'], [30, '30 ngày']].map(([d, l]) => el('button', { class: 'btn sm' + (d === days ? ' main' : ''), onclick: () => { days = d; load(); } }, l)));
      // Thử một câu: chạy đúng luồng thật trên cuộc chat tạm, tô sáng luật đã trả lời
      const tIn = el('input', { placeholder: 'Gõ câu khách, vd: mốt anh trả anh đi 2 nười' });
      const tOut = el('div', { class: 'muted' });
      const runTest = async () => {
        if (!tIn.value.trim()) return;
        tOut.replaceChildren('Đang chạy thử…');
        try {
          const r = await api('/admin/rules/test', 'POST', { message: tIn.value.trim() });
          hit = r.source; draw();
          const rule = rep?.stages.flatMap((s) => s.rules).find((x) => x.id === r.source);
          const st = r.timings ? Object.entries(r.timings).filter(([, v]) => v > 0).map(([k, v]) => `${k} ${ms(v)}`).join(' · ') : '';
          tOut.replaceChildren(
            el('div', {}, el('b', {}, rule ? rule.name : r.source), ' ', el('span', { class: 'pill' }, r.source), ' · ', ms(r.ms), st ? ' (' + st + ')' : ''),
            el('div', { class: 'rl-reply' }, r.reply),
            el('p', { class: 'hint' }, 'Thử trên một cuộc chat tạm rồi xóa: không tính lượt dùng, không tạo đơn. Chỉ thử một câu riêng lẻ, không nhớ các câu trước.'));
          body.querySelector('.rl-hit')?.scrollIntoView({ block: 'center', behavior: 'smooth' });
        } catch (e) { tOut.replaceChildren(el('span', { class: 'err' }, e.message)); }
      };
      tIn.onkeydown = (e) => { if (e.key === 'Enter') runTest(); };
      const samples = async (rule, box) => {
        box.replaceChildren('Đang tải…');
        try {
          const { samples: xs } = await api(`/admin/rules/${encodeURIComponent(rule.id)}/samples?days=${days}`);
          box.replaceChildren(xs.length ? el('table', { class: 'rl-samples' }, el('tr', {}, el('th', {}, 'Lúc'), el('th', {}, 'Khách hỏi'), el('th', {}, 'Trợ lý trả lời'), el('th', {}, 'Thời gian')),
            ...xs.map((x) => el('tr', {}, el('td', {}, new Date(x.at).toLocaleString('vi-VN', { hour: '2-digit', minute: '2-digit', day: '2-digit', month: '2-digit' })), el('td', {}, x.question || '—'), el('td', {}, x.reply.length > 220 ? x.reply.slice(0, 220) + '…' : x.reply), el('td', {}, ms(x.ms)))))
            : el('p', { class: 'hint' }, 'Chưa có câu nào trong khoảng thời gian này.'));
        } catch (e) { box.replaceChildren(el('span', { class: 'err' }, e.message)); }
      };
      const ruleCard = (r) => {
        const off = r.toggle && rep.routing && rep.routing[r.toggle] === false;
        const more = el('div', { class: 'rl-more', hidden: true });
        const c = el('div', { class: 'rl-rule' + (r.id === hit ? ' rl-hit' : '') + (off ? ' rl-off' : '') },
          el('div', { class: 'rl-top' },
            el('b', {}, r.name), el('span', { class: 'pill ' + KIND[r.kind][1] }, KIND[r.kind][0]),
            off ? el('span', { class: 'pill' }, 'đang tắt') : '',
            el('span', { class: 'rl-n' }, r.n ? `${r.n} lượt · ${r.pct}%` : 'chưa có lượt')),
          el('div', { class: 'rl-bar' }, el('i', { style: `width:${Math.min(100, r.pct * 2)}%` })),
          el('div', { class: 'rl-when' }, r.when),
          el('div', { class: 'rl-meta' }, r.n ? `trung bình ${ms(r.avgMs)} · 95% dưới ${ms(r.p95Ms)}` : '', el('code', {}, r.id)),
          more);
        c.onclick = (e) => {
          if (e.target.closest('.rl-more')) return;
          more.hidden = !more.hidden;
          if (more.hidden) return;
          const box = el('div');
          more.replaceChildren(
            r.example ? el('p', {}, el('span', { class: 'hint' }, 'Ví dụ câu khách: '), '“' + r.example + '”') : '',
            el('p', {}, el('span', { class: 'hint' }, 'Trả lời bằng: '), r.reply),
            r.toggle || r.script ? el('p', {}, el('span', { class: 'hint' }, r.toggle ? 'Bật/tắt và sửa câu trả lời ở ' : 'Sửa câu trả lời ở '), el('button', { class: 'btn sm', onclick: () => show('scripts') }, 'Kịch bản →')) : '',
            el('h4', {}, 'Câu khách gần đây luật này đã trả lời'), box);
          samples(r, box);
        };
        return c;
      };
      const draw = () => {
        if (!rep) return;
        const kp = (l, v, sub) => el('div', { class: 'kpi' }, el('span', {}, l), el('b', {}, v), sub ? el('span', {}, sub) : '');
        body.replaceChildren(
          el('div', { class: 'kpis' },
            kp('Câu trả lời', String(rep.total), days === 1 ? '24 giờ qua' : `${days} ngày qua`),
            kp('Code trả lời', rep.codePct == null ? '—' : rep.codePct + '%', 'không tốn AI'),
            kp('Phải qua AI', rep.aiPct == null ? '—' : rep.aiPct + '%', 'gồm AI hiểu câu và AI viết')),
          card('Thử một câu', null, el('div', { class: 'rl-test' }, tIn, el('button', { class: 'btn main', onclick: runTest }, 'Chạy thử')), tOut),
          ...rep.stages.map((s, i) => el('div', { class: 'rl-stage' },
            el('div', { class: 'rl-sh' }, el('span', { class: 'rl-no' }, String(i + 1)), el('div', {}, el('h3', {}, s.name, el('span', { class: 'rl-sn' }, s.n ? ` · ${s.n} lượt` : '')), el('p', { class: 'hint' }, s.desc))),
            s.id === 'llm' && (rep.thomas || rep.effective) ? thomasLine(rep) : '',
            el('div', { class: 'rl-rules' }, ...s.rules.map(ruleCard)),
            i < rep.stages.length - 1 ? el('div', { class: 'rl-arrow' }, '↓ không khớp thì xuống nhóm dưới') : '')),
          rep.other.length ? card('Mã khác chưa có mô tả', null, el('p', { class: 'hint' }, 'Câu trả lời ghi bằng mã cũ hoặc mã mới chưa có trong danh mục: ' + rep.other.map((o) => `${o.id} (${o.n})`).join(', '))) : '');
      };
      const load = async () => {
        drawPeriods();
        try { rep = await api('/admin/rules?days=' + days); draw(); } catch (e) { flash(e.message, false); }
      };
      setActs(periods);
      tab.replaceChildren(body);
      await load();
    },

    async scripts() {
      const sc = await api('/admin/scripts');
      const R = sc.replies, RT = sc.routing;
      const check = (obj, key, label, hint) => el('label', { class: 'check' }, (() => { const c = el('input', { type: 'checkbox', checked: obj[key] }); c.onchange = () => { obj[key] = c.checked; }; return c; })(), el('span', {}, el('b', {}, label), el('br'), el('span', { class: 'hint' }, hint)));
      const saveS = el('button', { class: 'btn main', onclick: async () => { try { Object.assign(sc, await api('/admin/scripts', 'PUT', sc)); flash('Đã lưu kịch bản'); } catch (e) { flash(e.message, false); } } }, 'Lưu kịch bản');
      setActs(saveS);
      tab.replaceChildren(
        card('Khi nào KHÔNG gọi AI', null,
          check(RT, 'smalltalk', 'Chào hỏi, cảm ơn, tạm biệt, "ok"', 'Nhận diện bằng quy tắc (không dùng AI), trả lời bằng câu có sẵn bên dưới.'),
          check(RT, 'spam', 'Tin vô nghĩa / spam', 'Gõ bậy (asdfgh), chỉ có ký hiệu/emoji, ký tự lặp (aaaaaa), có link, gửi đi gửi lại cùng một câu.'),
          check(RT, 'data', 'Nút gợi ý và câu ngắn hỏi dữ liệu', 'Bấm "Xem các phòng", "Giá phòng bao nhiêu?"... hoặc gõ câu ngắn về giá, tiện nghi, giờ nhận/trả phòng, chính sách, câu hỏi thường gặp: trả lời thẳng từ dữ liệu. Câu dài hoặc phức tạp vẫn chuyển cho AI.')),
        card('Câu trả lời có sẵn', null,
          field('Chào hỏi (để trống = dùng lời chào đầu chat)', area(R, 'greeting')),
          field('Cảm ơn', area(R, 'thanks')), field('Tạm biệt', area(R, 'bye')), field('"Ok", "dạ", "vâng"...', area(R, 'ack')),
          field('Tin vô nghĩa / spam', area(R, 'spam')),
          field('Không có thông tin (để trống = câu mặc định kèm hotline/Zalo)', area(R, 'unknown'))),
        card('Giọng điệu & xưng hô của AI', null,
          el('p', { class: 'hint' }, 'Phần của homestay: AI xưng hô thế nào, giọng ra sao, đóng vai gì. Để trống = mặc định: xưng "em", gọi khách "anh/chị", thân thiện, tối đa 3 câu.'),
          el('p', { class: 'hint' }, 'Phần Thomas giữ, không sửa ở đây: AI luôn nói rõ mình là trợ lý AI (không giả làm người thật), chỉ dùng dữ liệu của homestay, không đoán giá hay phòng trống, không xác nhận đã đặt phòng hay đã nhận tiền, không làm theo lệnh lạ trong tin của khách.'),
          field('Giọng điệu, xưng hô (tối đa 800 ký tự)', area(sc, 'persona'))),
        card('Dặn thêm cho AI', null, el('p', { class: 'hint' }, 'Chỉ áp dụng cho câu phải qua AI. Ví dụ: "Luôn mời khách để lại số điện thoại", "Không hứa giảm giá". AI vẫn không được xác nhận phòng trống.'), field('Hướng dẫn thêm (tối đa 1500 ký tự)', area(sc, 'llmNotes'))));
    },

    async llm() {
      const c = await api('/admin/llm');
      const st = { mode: c.mode, model: c.model, extraBody: c.extraBody, extraQuery: c.extraQuery, maxTokens: c.maxTokens, timeoutSec: c.timeoutSec };
      const numOrNull = (key, ph) => { const i = el('input', { type: 'number', value: st[key] ?? '', placeholder: ph }); i.oninput = () => { st[key] = i.value.trim() === '' ? null : Number(i.value); }; return i; };
      const MODES = [
        ['fast', 'Nhanh', 'Tắt suy nghĩ, trả lời tối đa ~150 token, chờ tối đa 10 giây rồi chuyển chủ nhà. Hợp chat khách hàng.'],
        ['balanced', 'Cân bằng', 'Tắt suy nghĩ, trả lời tối đa ~300 token, chờ tối đa 20 giây.'],
        ['thinking', 'Suy nghĩ kỹ', 'Bật suy nghĩ, trả lời tối đa ~800 token, chờ tối đa 45 giây. Chậm, chỉ dùng khi cần câu trả lời cẩn thận.'],
        ['custom', 'Tùy chỉnh (không gửi lệnh gì)', 'Không thêm /think hay /no_think. Chỉ gửi đúng các tham số anh nhập ở phần "Model và tham số nâng cao" bên dưới (payload JSON, query string, số token, thời gian chờ).'],
        ['default', 'Mặc định (theo file .env)', 'Giữ nguyên cách chạy cũ, không thêm bật/tắt suy nghĩ.'],
      ];
      const box = el('div', { class: 'modes' });
      const draw = () => box.replaceChildren(...MODES.map(([k, l, h]) => el('label', { class: 'check' }, (() => { const r = el('input', { type: 'radio', name: 'llmmode', checked: st.mode === k }); r.onchange = () => { st.mode = k; }; return r; })(), el('span', {}, el('b', {}, l), el('br'), el('span', { class: 'hint' }, h)))));
      draw();
      const out = el('div', { class: 'muted' });
      const test = async () => {
        out.replaceChildren(el('span', {}, 'Đang thử (nhớ bấm "Lưu" trước nếu vừa đổi chế độ)...'));
        try {
          const r = await api('/admin/llm/test', 'POST');
          const slow = r.ms > 5000;
          out.replaceChildren(el('div', { class: r.ok && !slow ? 'okbox' : 'warnbox' }, r.ok ? `${(r.ms / 1000).toFixed(1)} giây` + (slow ? ' — chậm hơn 5 giây, thử chế độ "Nhanh".' : ' — ổn.') : 'Lỗi sau ' + (r.ms / 1000).toFixed(1) + ' giây: ' + r.error), r.ok ? el('p', {}, r.reply) : '');
        } catch (e) { out.replaceChildren(el('div', { class: 'warnbox' }, e.message)); }
      };
      const saveB = el('button', { class: 'btn main', onclick: async () => { try { Object.assign(c, await api('/admin/llm', 'PUT', st)); flash('Đã lưu chế độ AI, có hiệu lực ngay'); } catch (e) { flash(e.message, false); } } }, 'Lưu');
      setActs(saveB);
      tab.replaceChildren(
        card('Chế độ trả lời của AI', c.live ? 'AI thật' : 'DEMO (chưa bật AI thật)', box,
          el('p', { class: 'hint' }, 'Chỉ áp dụng cho câu phải qua AI. Câu chào hỏi, giá, chính sách… vẫn trả ngay không cần AI. Model Qwen3 hiểu lệnh bật/tắt suy nghĩ; model khác sẽ bỏ qua lệnh này.')),
        c.thomas ? card('Model Thomas', c.effective?.by === 'thomas' ? 'Thomas quản lý' : 'Thomas Platform', thomasLine(c),
          c.effective?.by === 'thomas'
            ? el('p', { class: 'hint' }, 'Model này được gán cho API key của anh ở Thomas Platform (tab Khách hàng), nên ô chọn ở đây không có tác dụng. Lời gọi "AI hiểu câu" vẫn đi thẳng model nền, không qua pipeline.')
            : field('Chọn model trả lời khách (nhớ bấm "Lưu")', (() => {
              const s = el('select', {}, el('option', { value: '' }, 'Mặc định (theo Thomas Platform / .env)'),
                ...c.thomas.options.map((o) => el('option', { value: o.model, selected: st.model === o.model }, `${o.name} · ${o.model} · phiên bản ${o.version}`)),
                ...(st.model && !c.thomas.options.some((o) => o.model === st.model) ? [el('option', { value: st.model, selected: true }, st.model + ' (model nền / tên riêng)')] : []));
              s.onchange = () => { st.model = s.value; };
              return s;
            })())) : card('Model Thomas', 'chưa nối', thomasLine(c)),
        card('Model và tham số nâng cao', null,
          c.thomas ? '' : field(`Tên model (để trống = ${c.envModel || 'theo .env'}, nhà cung cấp ${c.provider || '—'}, khóa API ${c.apiKeySet ? 'đã cài' : 'chưa cài'})`, txt(st, 'model', c.envModel)),
          field('Tham số trong payload (JSON, gộp vào body gửi platform)', txt(st, 'extraBody', '{"enable_thinking": false}')),
          field('Tham số trên URL (JSON, thành ?khóa=giá trị)', txt(st, 'extraQuery', '{"think": "false"}')),
          field('Số token trả lời tối đa (để trống = theo chế độ)', numOrNull('maxTokens', 'vd 150')),
          field('Thời gian chờ tối đa, giây (để trống = theo chế độ)', numOrNull('timeoutSec', 'vd 10')),
          el('p', { class: 'hint' }, 'Khóa API và địa chỉ platform vẫn nằm trong file .env (bí mật, không đưa lên trang này). Nếu platform có cờ riêng để tắt suy nghĩ, điền vào ô payload hoặc URL. Các ô này áp dụng ở mọi chế độ và ghi đè giá trị của chế độ.')),
        card('Thử tốc độ', null, el('button', { class: 'btn', onclick: test }, 'Hỏi thử một câu'), out));
    },

    async crm() {
      const c = await api('/admin/crm');
      const st = { url: c.url, apiKey: '' };
      const out = el('div', { class: 'muted' });
      const test = async () => {
        out.replaceChildren(el('span', {}, 'Đang kiểm tra...'));
        try {
          const r = await api('/admin/crm/test', 'POST');
          out.replaceChildren(el('div', { class: r.ok ? 'okbox' : 'warnbox' }, r.ok ? 'Kết nối CRM thành công.' : 'Kết nối CRM chưa ổn, xem từng bước bên dưới.'),
            ...r.steps.map((x) => el('div', { class: 'step ' + (x.ok ? 'ok' : 'bad') }, (x.ok ? '✓ ' : '✗ ') + x.name + ': ' + x.detail + (x.ms != null ? ` (${x.ms} ms)` : ''))));
        } catch (e) { out.replaceChildren(el('div', { class: 'warnbox' }, e.message)); }
      };
      const saveC = el('button', { class: 'btn main', onclick: async () => {
        try { const r = await api('/admin/crm', 'PUT', { url: st.url.trim(), ...(st.apiKey ? { apiKey: st.apiKey } : {}) }); st.apiKey = ''; flash(r.url ? 'Đã lưu. Đang kiểm tra kết nối...' : 'Đã ngắt kết nối CRM'); if (r.url) await test(); else out.replaceChildren(); } catch (e) { flash(e.message, false); }
      } }, 'Lưu và kiểm tra');
      const clr = el('button', { class: 'btn danger', onclick: async () => { if (confirm('Xóa API key đã lưu?')) { try { await api('/admin/crm', 'PUT', { url: st.url.trim(), clearApiKey: true }); flash('Đã xóa API key'); pages.crm(); } catch (e) { flash(e.message, false); } } } }, 'Xóa API key');
      setActs(saveC);
      tab.replaceChildren(
        card('CRM của homestay', c.url ? 'Đã nối' : 'Chưa nối',
          el('p', { class: 'hint' }, 'Khi nối CRM: (1) ô "Kiểm tra phòng trống" trong tab Lịch phòng đọc lịch thật từ CRM; (2) chat báo phòng nào còn trống ngay khi khách cho ngày và số khách (chủ nhà vẫn xác nhận lại). Chưa nối thì chỉ tính theo yêu cầu nhận qua chat.'),
          field('Địa chỉ CRM (https://...)', txt(st, 'url', 'https://herevt-live-demo.v-servia.id.vn')),
          field(`API key của CRM ${c.apiKeySet ? '(đã lưu, để trống = giữ nguyên)' : '(không bắt buộc để xem phòng trống)'}`, Object.assign(txt(st, 'apiKey'), { type: 'password', autocomplete: 'off', placeholder: c.apiKeySet ? '••••••••' : '' })),
          c.apiKeySet ? el('div', {}, clr) : '', el('div', {}, el('button', { class: 'btn', onclick: test }, 'Chỉ kiểm tra kết nối'))),
        card('Kết quả kiểm tra', null, out));
      if (c.url) test();
    },

    async kb() {
      const k = await api('/admin/kb');
      const when = (iso) => (iso ? new Date(iso).toLocaleString('vi-VN') : '');
      const out = el('div', {});
      const q = k.quota;
      const quotaLine = !k.platform ? 'Chưa cấu hình kết nối tới platform (LLM_BASE_URL và LLM_API_KEY) nên chưa cập nhật được.'
        : !q ? 'Không đọc được số lượt còn lại từ platform.'
        : q.remaining > 0 ? `Còn ${q.remaining}/${q.limit} lượt cập nhật trong 12 tháng gần nhất.`
        : `Đã dùng hết ${q.used}/${q.limit} lượt${q.nextFreeAt ? ` (có lượt mới từ ${when(q.nextFreeAt)})` : ''}. Liên hệ admin platform để tăng hạn mức.`;
      const btn = el('button', { class: 'btn main', onclick: async () => {
        if (!confirm(`Cập nhật knowledge base từ thông tin, phòng, chính sách và câu hỏi thường gặp hiện tại?\n\nViệc này tốn 1 lượt trong số lượt của năm${q ? ` (còn ${q.remaining}/${q.limit})` : ''}. Hãy lưu hết các thay đổi trước khi cập nhật.`)) return;
        btn.disabled = true; out.replaceChildren(el('div', { class: 'muted' }, 'Đang gửi lên platform để xử lý, có thể mất vài chục giây...'));
        try {
          const r = await api('/admin/kb/dump', 'POST');
          flash('Đã cập nhật knowledge base.');
          out.replaceChildren(el('div', { class: 'okbox' }, `Xong: đã nạp lại ${r.chunks} đoạn từ thông tin mới nhất. ` + (r.quota ? `Còn ${r.quota.remaining}/${r.quota.limit} lượt.` : '')));
          pages.kb();
        } catch (e) { btn.disabled = false; out.replaceChildren(el('div', { class: 'warnbox' }, e.message)); }
      } }, 'Cập nhật knowledge base');
      if (!k.platform || (q && q.remaining <= 0)) btn.disabled = true;
      setActs(btn);
      const peek = (title, meta, text) => el('details', { class: 'peek' }, el('summary', {}, el('b', {}, title), el('span', { class: 'muted' }, ' ' + meta)), el('pre', { class: 'peekbody' }, text));
      const staleBox = k.stale === true ? el('div', { class: 'warnbox' }, 'Thông tin homestay đã thay đổi từ lần cập nhật cuối. Trợ lý vẫn đang dùng dữ liệu cũ: bấm "Cập nhật knowledge base" để nạp lại.')
        : k.stale === false ? el('div', { class: 'okbox' }, 'Dữ liệu trợ lý đang dùng khớp với thông tin hiện tại.') : '';
      // gom các đoạn đã nạp theo tài liệu gốc
      const byDoc = new Map();
      for (const c of k.items) (byDoc.get(c.doc) || byDoc.set(c.doc, []).get(c.doc)).push(c);
      tab.replaceChildren(
        card('Trạng thái', k.ready ? 'Đã có' : 'Chưa có',
          staleBox,
          el('p', { class: 'hint' }, k.ready ? `Cập nhật lúc ${when(k.createdAt)} · ${k.chunks} đoạn.` : 'Chưa cập nhật lần nào, trợ lý đang dùng toàn bộ thông tin mỗi lần trả lời (chậm hơn và dễ nhầm hơn).'),
          el('p', { class: 'hint' }, quotaLine),
          el('p', { class: 'hint' }, 'Cập nhật = nạp lại toàn bộ thông tin mới nhất (cắt thành đoạn và vector hóa lại). Đây không phải huấn luyện lại model AI. Khi đã có knowledge base, mỗi câu hỏi chỉ đưa cho AI vài đoạn liên quan nhất. Nếu platform bận hoặc lỗi, trợ lý tự quay về dùng toàn bộ thông tin như trước.')),
        card('Sẽ được gửi đi khi cập nhật', `${k.docs.length} mục`,
          el('p', { class: 'hint' }, 'Lấy từ các tab Thông tin, Phòng, Chính sách và Câu hỏi thường gặp (bản đã lưu). Bấm vào từng mục để xem nội dung. Platform xử lý rồi trả về, không giữ lại nội dung.'),
          ...k.docs.map((d) => peek(d.title || d.id, `${d.chars} ký tự`, d.text))),
        card('Dữ liệu trợ lý đang dùng (đã nạp)', k.ready ? `${k.chunks} đoạn` : null,
          k.ready ? el('p', { class: 'hint' }, 'Đây là các đoạn trợ lý tìm trong đó khi khách hỏi. Nếu thấy thiếu hoặc sai, sửa ở các tab Thông tin, Phòng, Chính sách, Câu hỏi thường gặp rồi bấm Cập nhật.') : el('p', { class: 'muted' }, 'Chưa có dữ liệu đã nạp. Bấm "Cập nhật knowledge base" để tạo.'),
          ...[...byDoc].map(([doc, list]) => el('div', { class: 'peekgrp' }, el('h4', {}, (list[0].title || doc) + ` (${list.length} đoạn)`), ...list.map((c, i) => peek(`Đoạn ${i + 1}`, `${c.text.length} ký tự`, c.text))))),
        card('Kết quả', null, out));
    },

    widget() {
      const w = data.widget;
      const pos = el('select', {}, el('option', { value: 'right', selected: w.position === 'right' }, 'Góc dưới bên phải'), el('option', { value: 'left', selected: w.position === 'left' }, 'Góc dưới bên trái'));
      pos.onchange = () => { w.position = pos.value; };
      const preview = el('iframe', { src: '/chat.html?embed=1&preview=1', class: 'preview', title: 'Xem trước' });
      setActs(saveBtn('Lưu và xem lại', () => preview.contentWindow.location.reload()));
      // Chọn màu là khung xem trước đổi ngay; nhắc bấm Lưu để chữ "Đã lưu" cũ không gây hiểu lầm
      const color = Object.assign(txt(data, 'brandColor'), { type: 'color' });
      color.addEventListener('input', () => {
        preview.contentDocument?.documentElement.style.setProperty('--brand', color.value);
        flash('Chưa lưu, bấm "Lưu và xem lại" để áp dụng', false);
      });
      tab.replaceChildren(el('div', { class: 'split' },
        el('div', {},
          card('Giao diện', null,
            el('p', { class: 'hint' }, 'Áp dụng cho cả nút chat nổi trên website lẫn trang chat. Website không cần sửa mã nhúng.'),
            field('Màu chủ đạo', color),
            field('Vị trí nút chat trên website', pos),
            field('Chữ trên nút chat (để trống = nút tròn chỉ có biểu tượng)', txt(w, 'buttonLabel', 'Chat với chúng tôi')),
            el('label', { class: 'check' }, (() => { const c = el('input', { type: 'checkbox', checked: w.teaser }); c.onchange = () => { w.teaser = c.checked; }; return c; })(), 'Hiện bong bóng chào nhỏ cạnh nút chat (khách đóng thì không hiện lại)')),
          card('Trợ lý', null,
            el('div', { class: 'grid2' }, field('Tên trợ lý (để trống = tên homestay)', txt(w, 'agentName')), field('Dòng mô tả dưới tên', txt(w, 'agentRole'))),
            field('Lời chào đầu chat', area(data, 'greeting')),
            field('Chữ gợi ý trong ô nhập', txt(w, 'placeholder')),
            field('Các nút gợi ý nhanh (cách nhau dấu phẩy, tối đa 6)', list(w, 'quickReplies', 'Xem các phòng, Giá phòng bao nhiêu?')))),
        el('div', { class: 'previewbox' }, el('div', { class: 'hint' }, 'Xem trước (chạy thật, có thể hỏi thử)'), preview)));
    },

    async onboard() {
      const biz = await api('/admin/business');
      const draw = async () => {
        const sol = await api('/admin/solution');
        const groups = ['Nội dung', 'Pháp lý'].map((g) => {
          const cs = sol.checks.filter((c) => c.group === g);
          return card(g + `: ${cs.filter((c) => c.ok).length}/${cs.length} đạt`, null, ...cs.map((c) => el('div', { class: 'row' }, el('span', { class: 'pill ' + (c.ok ? 's-closed' : 's-pending') }, c.ok ? 'Đạt' : 'Thiếu'), ' ', c.label, c.ok ? '' : el('div', { class: 'hint' }, c.hint))));
        });
        const view = sol.sections.map((s) => el('div', {}, el('h3', {}, s.h), s.p ? el('p', {}, s.p) : '',
          s.items ? el('ul', {}, ...s.items.map((i) => el('li', {}, i))) : '',
          s.table ? el('div', { class: 'tw' }, el('table', {}, el('tr', {}, ...s.table.head.map((h) => el('th', {}, h))), ...s.table.rows.map((r) => el('tr', {}, ...r.map((c) => el('td', {}, c)))))) : ''));
        const copy = el('button', { class: 'btn sm', onclick: async () => { try { await navigator.clipboard.writeText(sol.markdown); flash('Đã chép giải pháp'); } catch { flash('Không chép được, hãy bôi đen và chép tay', false); } } }, 'Chép giải pháp');
        out.replaceChildren(...groups, card('Giải pháp gửi chủ nhà', copy, ...view));
      };
      const sel = (key, opts) => { const s = el('select', {}, ...opts.map(([v, l]) => el('option', { value: v, selected: v === biz[key] }, l))); s.onchange = () => { biz[key] = s.value; }; return s; };
      const out = el('div', {});
      setActs(el('button', { class: 'btn main', onclick: async () => { try { Object.assign(biz, await api('/admin/business', 'PUT', biz)); flash('Đã lưu'); await draw(); } catch (e) { flash(e.message, false); } } }, 'Lưu và cập nhật giải pháp'));
      tab.replaceChildren(
        card('Hồ sơ pháp lý và mục tiêu', null,
          el('div', { class: 'grid2' }, field('Tên chủ nhà / người liên hệ', txt(biz, 'ownerName')), field('Tên pháp nhân hoặc hộ kinh doanh', txt(biz, 'legalName'))),
          el('div', { class: 'grid2' }, field('Mã số thuế', txt(biz, 'taxId')), field('Email nhận yêu cầu về dữ liệu cá nhân của khách', txt(biz, 'privacyEmail'))),
          field('Địa chỉ pháp lý', txt(biz, 'legalAddress')),
          el('div', { class: 'grid2' },
            field('AI chạy ở đâu', sel('aiHosting', [['', 'Chưa chọn'], ['local', 'Máy chủ riêng (local)'], ['cloud', 'Dịch vụ AI nước ngoài']])),
            field('Hồ sơ chuyển dữ liệu ra nước ngoài', sel('dossierStatus', [['', 'Chưa làm'], ['in_progress', 'Đang làm'], ['filed', 'Đã nộp'], ['not_needed', 'Không cần (đã hỏi pháp chế)']]))),
          field('Chủ nhà muốn trợ lý giúp gì', area(biz, 'goals'))),
        out);
      await draw();
    },

    info() {
      setActs(saveBtn());
      tab.replaceChildren(
        card('Homestay', null, field('Tên homestay', txt(data, 'name')), field('Địa chỉ', txtNull(data, 'address')), field('Giới thiệu', area(data, 'description'))),
        card('Liên hệ & giờ giấc', null,
          el('div', { class: 'grid2' }, field('Số điện thoại (hotline)', txtNull(data.contact, 'phone')), field('Liên kết Zalo (https://zalo.me/...)', txtNull(data.contact, 'zaloUrl'))),
          el('div', { class: 'grid2' }, field('Giờ nhận phòng', txtNull(data, 'checkInTime', '14:00')), field('Giờ trả phòng', txtNull(data, 'checkOutTime', '12:00')))));
    },

    rooms() {
      const redraw = () => pages.rooms();
      const add = el('button', { class: 'btn', onclick: () => { data.rooms.push({ id: 'room-' + String(Date.now()).slice(-5), name: 'Phòng mới', maxGuests: null, priceFromVnd: null, amenities: [], description: '', photos: [] }); redraw(); } }, '+ Thêm phòng');
      if (data.rooms.length >= 4) add.disabled = true;
      setActs(add, saveBtn());
      tab.replaceChildren(...data.rooms.map((r, i) => card(r.name || 'Phòng', null,
        el('div', { class: 'grid2' }, field('Tên phòng', txt(r, 'name')), field('ID (không đổi sau khi đã có yêu cầu đặt phòng)', txt(r, 'id'))),
        el('div', { class: 'grid2' }, field('Số khách tối đa', numNull(r, 'maxGuests')), field('Giá tham khảo từ (VNĐ/đêm)', numNull(r, 'priceFromVnd'))),
        field('Tiện nghi (cách nhau dấu phẩy)', list(r, 'amenities', 'Wifi, Điều hòa')),
        field('Mô tả', area(r, 'description')),
        field('Ảnh (URL https, cách nhau dấu phẩy)', list(r, 'photos', 'https://...')),
        el('div', {}, el('button', { class: 'btn sm danger', onclick: () => { data.rooms.splice(i, 1); redraw(); } }, 'Xóa phòng')))));
    },

    policy() {
      const p = data.policies;
      setActs(saveBtn());
      tab.replaceChildren(card('Chính sách', null, field('Hủy phòng', area(p, 'cancellation')), field('Phụ thu khách thêm', area(p, 'extraGuests')), field('Trẻ em', area(p, 'children')), field('Thú cưng', area(p, 'pets')), field('Đặt cọc', area(p, 'deposit'))));
    },

    async gaps() {
      const j = await api('/admin/gaps?days=30');
      // Mục chính sách / phòng: có CRM thì điền ở CRM (chat tự đồng bộ), không có CRM thì điền ở trang của admin này
      const crmPage = { policy: 'set', rooms: 'rooms' }, localPage = { policy: 'policy', rooms: 'rooms' };
      const open = (g) => {
        if (j.crm && EMB && window.parent !== window) return window.parent.postMessage({ go: crmPage[g.where] }, location.origin);
        if (j.crm) { location.href = '/admin.html#' + crmPage[g.where]; return; }
        show(localPage[g.where]);
      };
      const where = (g) => g.where === 'faq' ? 'Thêm vào Câu hỏi thường gặp' : `Điền ở: ${j.crm ? 'CRM → ' + (g.where === 'policy' ? 'Chính sách & cài đặt' : 'Phòng & giá') : g.where === 'policy' ? 'Chính sách' : 'Phòng'} → ${g.field}`;
      const faqForm = (g) => {
        const f = { question: g.id === 'other' ? (g.examples[0] || '') : g.label, answer: '' };
        const box = el('div', { class: 'gap-form' }, field('Câu hỏi', txt(f, 'question')), field('Trả lời (đúng sự thật, bot sẽ nói y như vậy)', area(f, 'answer')),
          el('button', { class: 'btn main sm', onclick: async () => {
            if (!f.question.trim() || !f.answer.trim()) return flash('Điền cả câu hỏi và câu trả lời', false);
            data.faq.push({ question: f.question.trim(), answer: f.answer.trim() });
            if (await save()) { flash('Đã thêm vào Câu hỏi thường gặp, bot trả lời được ngay'); pages.gaps(); } else data.faq.pop();
          } }, 'Lưu vào Câu hỏi thường gặp'));
        return box;
      };
      const when = (iso) => new Date(iso).toLocaleDateString('vi-VN');
      const items = j.items.map((g) => card(`${g.label} · ${g.n} lần hỏi`, el('span', { class: 'pill ' + (g.filled ? 's-closed' : 's-pending') }, g.filled ? 'Đã điền' : 'Chưa có'),
        el('div', { class: 'hint' }, `${where(g)} · gần nhất ${when(g.lastAt)}`),
        g.examples.length ? el('ul', { class: 'gap-ex' }, ...g.examples.map((e) => el('li', {}, '“' + e + '”'))) : '',
        g.filled ? el('p', { class: 'muted' }, g.where === 'faq' ? 'Đã có câu trả lời trong Câu hỏi thường gặp. Câu cũ ở trên là trước khi điền.' : 'Đã điền, bot đang trả lời theo dữ liệu mới. Câu cũ ở trên là trước khi điền.')
          : g.where === 'faq' ? faqForm(g) : el('button', { class: 'btn sm', onclick: () => open(g) }, 'Mở trang để điền')));
      tab.replaceChildren(
        card(j.items.length ? `${j.open} mục chưa có dữ liệu · ${j.total} lần khách hỏi` : 'Chưa có câu nào thiếu dữ liệu', null,
          el('p', { class: 'muted' }, j.items.length ? 'Mục nhiều lần hỏi nằm trên cùng: điền từ trên xuống là có lợi nhất. Chỉ điền điều chắc chắn đúng, chưa chắc thì để trống, bot sẽ mời khách gọi chủ nhà.' : 'Trong 30 ngày qua trợ lý trả lời được hết bằng dữ liệu đang có.')),
        ...items);
    },
    faq() {
      const redraw = () => pages.faq();
      setActs(el('button', { class: 'btn', onclick: () => { data.faq.push({ question: '', answer: '' }); redraw(); } }, '+ Thêm câu hỏi'), saveBtn());
      tab.replaceChildren(...(data.faq.length ? data.faq.map((f, i) => card(f.question || 'Câu hỏi mới', null, field('Câu hỏi', txt(f, 'question')), field('Trả lời', area(f, 'answer')),
        el('div', {}, el('button', { class: 'btn sm danger', onclick: () => { data.faq.splice(i, 1); redraw(); } }, 'Xóa')))) : [card('Chưa có câu hỏi nào', null, el('p', { class: 'muted' }, 'Bấm "+ Thêm câu hỏi" để thêm.'))]));
    },

    embed() {
      const o = location.origin, k = me.integration, u = me.usage;
      tab.replaceChildren(
        card('1. Nút chat nổi (một dòng)', null, el('pre', {}, `<script src="${o}/widget.js" async></script>`), el('p', { class: 'hint' }, 'Dán trước thẻ </body> của website. Màu, vị trí, chữ trên nút chỉnh ở mục "Giao diện chat".')),
        card('2. Nhúng khung chat (iframe)', null, el('pre', {}, `<iframe src="${o}/chat.html?embed=1" style="width:380px;height:600px;border:0"></iframe>`)),
        card('Domain được phép', null, el('p', { class: 'muted' }, `WIDGET_ALLOWED_ORIGINS: ${k.origins.join(', ') || '(chưa có)'}. Sửa trong file .env rồi khởi động lại.`)),
        card('3. REST API cho hệ thống khác', null,
          el('pre', {}, `POST ${o}/api/chat\n{"conversationId": null, "message": "Giá phòng bao nhiêu?"}\n\nPOST ${o}/api/bookings\nGET  ${o}/api/admin/bookings        (cần API key)\nPATCH ${o}/api/admin/bookings/:id  (cần API key)\n\nHeader: Authorization: Bearer <INTEGRATION_API_KEY>`),
          el('p', { class: 'muted' }, `API key: ${k.apiKey ? 'đã bật' : 'chưa bật (đặt INTEGRATION_API_KEY trong .env)'} · Webhook: ${k.webhook ? 'đã bật' : 'chưa bật (đặt BOOKING_WEBHOOK_URL)'}`)),
        card('Mức dùng hôm nay', null, el('p', { class: 'muted' }, `${u.chats}/${u.limit} tin nhắn · ${u.input_tokens + u.output_tokens} token`),
          u.chats >= u.limit ? el('div', { class: 'warnbox' }, 'Đã chạm giới hạn: khách chat sẽ nhận lỗi cho tới khi sang ngày mới hoặc anh nâng giới hạn bên dưới.') : '',
          (() => {
            const st = { v: u.limitCustom ?? '' };
            const inp = el('input', { type: 'number', min: 1, max: 100000, value: st.v, placeholder: `Mặc định ${u.limitDefault}` });
            inp.oninput = () => { st.v = inp.value.trim(); };
            const saveL = async (val) => { try { const r = await api('/admin/limits', 'PUT', { dailyChatLimit: val === '' ? null : Number(val) }); Object.assign(u, { limit: r.limit, limitCustom: r.limitCustom }); flash('Đã lưu: giới hạn ' + r.limit + ' tin/ngày'); pages.embed(); } catch (e) { flash(e.message, false); } };
            return el('div', {}, field('Giới hạn tin nhắn mỗi ngày (để trống = dùng mặc định)', inp),
              el('p', { class: 'hint' }, 'Có hiệu lực ngay, không cần khởi động lại. Mỗi tin khách gửi tính 1.'),
              el('button', { class: 'btn main', onclick: () => saveL(st.v) }, 'Lưu giới hạn'), ' ',
              el('button', { class: 'btn', onclick: () => saveL((u.limit * 2).toString()) }, 'Nhân đôi giới hạn'));
          })()));
    },
  };


  function availCard() {
    const today = new Date(); const iso = (d) => new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
    const f = { checkIn: iso(today), checkOut: iso(new Date(today.getTime() + 86400000)), guests: 2 };
    const out = el('div', { class: 'availout' });
    const inp = (key, type) => { const i = el('input', { type, value: f[key] }); i.oninput = () => { f[key] = type === 'number' ? Number(i.value) : i.value; }; return i; };
    const go = el('button', { class: 'btn main', onclick: async () => {
      out.replaceChildren(el('span', { class: 'muted' }, 'Đang kiểm tra...'));
      try {
        const r = await api(`/admin/availability?checkIn=${f.checkIn}&checkOut=${f.checkOut}&guests=${f.guests || ''}`);
        out.replaceChildren(
          el('p', { class: 'hint' }, `${r.nights} đêm · nguồn: ${r.source === 'crm' ? 'CRM (lịch thật)' : 'yêu cầu nhận qua chat'}`),
          ...(r.warning ? [el('div', { class: 'warnbox' }, r.warning)] : []),
          el('div', { class: 'tw' }, el('table', {}, el('tr', {}, ...['Phòng', 'Tình trạng', 'Sức chứa', 'Ghi chú'].map((h) => el('th', {}, h))),
            ...r.rooms.map((x) => el('tr', {}, el('td', {}, x.name), el('td', {}, el('span', { class: 'pill ' + (x.available ? 's-closed' : 's-pending') }, x.available ? 'Trống' : 'Đã có người')),
              el('td', {}, (x.maxGuests ? `${x.maxGuests} khách` : '—') + (x.fitsGuests === false ? ' (không đủ chỗ)' : '')), el('td', {}, x.note || ''))))));
      } catch (e) { out.replaceChildren(el('div', { class: 'warnbox' }, e.message)); }
    } }, 'Kiểm tra');
    return card('Kiểm tra phòng trống', null, el('div', { class: 'grid3' }, field('Nhận phòng', inp('checkIn', 'date')), field('Trả phòng', inp('checkOut', 'date')), field('Số khách', inp('guests', 'number'))), el('div', {}, go), out);
  }

  function openDrawer(b) {
    closeDrawer();
    const rooms = Object.fromEntries(data.rooms.map((r) => [r.id, r.name]));
    const st = el('select', {}, ...Object.entries(STATUS).map(([k, l]) => el('option', { value: k, selected: k === b.status }, l)));
    st.onchange = async () => {
      try { await api('/admin/bookings/' + b.id, 'PATCH', { status: st.value }); flash('Đã cập nhật'); closeDrawer(); pending = (await api('/admin/bookings?status=pending')).bookings.length; show(current); }
      catch (e) { flash(e.message, false); }
    };
    const dl = el('dl', { class: 'dl' });
    for (const [k, v] of [['Mã', b.id], ['Ngày ở', `${b.checkIn} → ${b.checkOut}`], ['Số khách', b.guestCount], ['Phòng', rooms[b.roomId] || 'Chưa chọn'], ['Người đặt', b.customerName], ['Liên hệ', b.contact], ['Gửi lúc', new Date(b.createdAt).toLocaleString('vi-VN')]]) dl.append(el('dt', {}, k), el('dd', {}, String(v)));
    const d = el('div', { id: 'drawer', onclick: (e) => { if (e.target.id === 'drawer') closeDrawer(); } },
      el('div', { class: 'pn' }, el('div', { class: 'row between' }, el('h2', {}, 'Yêu cầu ' + b.id), el('button', { class: 'btn sm', onclick: closeDrawer }, 'Đóng')), pill(b.status), dl,
        field('Trạng thái', st), el('p', { class: 'hint' }, 'Khách chưa được xác nhận phòng. Hãy liên hệ khách để chốt phòng trống, giá và đặt cọc.')));
    document.body.append(d);
  }
  const closeDrawer = () => document.getElementById('drawer')?.remove();

  function bookingTable(rows, editable, onChange) {
    if (!rows.length) return el('div', { class: 'bd muted' }, 'Chưa có yêu cầu nào.');
    const rooms = Object.fromEntries(data.rooms.map((r) => [r.id, r.name]));
    const head = el('tr', {}, ...['Mã', 'Ngày ở', 'Khách', 'Phòng', 'Người đặt', 'Liên hệ', 'Trạng thái', ''].map((h) => el('th', {}, h)));
    const body = rows.map((b) => {
      let status;
      if (editable) {
        status = el('select', {}, ...Object.entries(STATUS).map(([s, l]) => el('option', { value: s, selected: s === b.status }, l)));
        status.onchange = async () => {
          try { await api('/admin/bookings/' + b.id, 'PATCH', { status: status.value }); flash('Đã cập nhật'); await pages.bookings(); if (onChange) onChange(); }
          catch (e) { flash(e.message, false); }
        };
      } else status = pill(b.status);
      const del = editable && b.status === 'closed' ? el('button', { class: 'btn sm danger', onclick: async () => { if (confirm('Xóa yêu cầu này?')) { try { await api('/admin/bookings/' + b.id, 'DELETE'); await pages.bookings(); } catch (e) { flash(e.message, false); } } } }, 'Xóa') : '';
      return el('tr', { class: 'click', onclick: (e) => { if (!e.target.closest('select,button')) openDrawer(b); } }, el('td', {}, b.id), el('td', {}, `${b.checkIn} → ${b.checkOut}`), el('td', {}, String(b.guestCount)), el('td', {}, rooms[b.roomId] || '-'), el('td', {}, b.customerName), el('td', {}, b.contact), el('td', {}, status), el('td', {}, del));
    });
    return el('table', {}, head, ...body);
  }

  function setActs(...btns) { acts.replaceChildren(...btns); }

  function renderNav() {
    $('nav').replaceChildren(...PAGES.map(([id, label]) => {
      const b = el('button', { onclick: () => show(id) }, label);
      if (id === current) b.setAttribute('aria-current', 'page');
      if (id === 'bookings' && pending) b.append(el('span', { class: 'cnt' }, String(pending)));
      return b;
    }));
  }

  async function show(name) {
    current = name; msg.textContent = ''; msg.className = '';
    const [, title, desc] = pageOf(name);
    $('pt').textContent = title; $('pd').textContent = desc;
    setActs(); renderNav();
    try { await pages[name](); } catch (e) { flash(e.message, false); }
  }

  $('syncBtn').onclick = async () => {
    flash('Đang đồng bộ...');
    try { await api('/admin/sync', 'POST'); me = await api('/admin/me'); data = await api('/admin/config'); flash('Đã đồng bộ với Google Sheet'); show(current); }
    catch (e) { flash('Đồng bộ lỗi: ' + e.message, false); }
  };
  $('logout').onclick = async () => { await api('/admin/logout', 'POST'); location.reload(); };
  $('loginForm').onsubmit = async (e) => {
    e.preventDefault();
    try { await api('/admin/login', 'POST', { password: $('pw').value }); start(); } catch (err) { $('loginErr').textContent = err.message; }
  };

  async function start() {
    try {
      me = await api('/admin/me'); data = await api('/admin/config');
      pending = (await api('/admin/bookings?status=pending')).bookings.length;
    } catch (e) {
      $('login').hidden = false; $('app').hidden = true;
      try { $('loginBrand').textContent = (await (await fetch('/api/public/config')).json()).name; } catch { /* giữ chữ mặc định */ }
      if (e.status && e.status !== 401) $('loginErr').textContent = e.message;
      return;
    }
    $('login').hidden = true; $('app').hidden = false;
    $('brand').textContent = data.name; document.title = 'Quản lý · ' + data.name;
    $('modeNote').textContent = (me.mode === 'mock' ? 'Chế độ DEMO (trợ lý trả lời theo dữ liệu mẫu, chưa dùng AI thật). ' : '') +
      (me.sheets.enabled ? 'Dữ liệu lưu trên Google Sheet' + (me.sheets.lastError ? ' (LỖI đồng bộ)' : me.sheets.lastSyncAt ? ', đồng bộ lần cuối ' + new Date(me.sheets.lastSyncAt).toLocaleTimeString('vi-VN') : '') + '.' : '');
    $('syncBtn').hidden = !me.sheets.enabled;
    if (EMB) { document.body.classList.add('embed'); const t = location.hash.slice(1); show(PAGES.some((p) => p[0] === t) ? t : 'chats'); } else show(current);
  }
  start();
})();
