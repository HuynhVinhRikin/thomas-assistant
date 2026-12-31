// node test.js [base_url] — chạy với server có DEMO_NOW=2026-12-29T10:00 (thứ ba). Đưa dữ liệu về mẫu trước và sau khi chạy.
// Mẫu: HR1001 Bãi Dứa 28→30/12 đang ở · HR1002 Bãi Trước 31/12→2/1 · HR1003 Bãi Sau 31/12→2/1 chờ · HR1004 Bãi Dâu 7→8/1 · HR1005 Bãi Dứa 14→17/1 · khoá Bãi Dâu 3→5/1
const assert = require("assert");
const B = process.argv[2] || "http://127.0.0.1:3014", K = process.env.API_KEY, T = process.env.MCP_TOKEN;
const call = async (m, p, b, key = K) => { const r = await fetch(B + p, { method: m, headers: { "Content-Type": "application/json", "X-API-Key": key }, body: b && JSON.stringify(b) }); return { s: r.status, d: await r.json() }; };
const rpc = async (method, params, key, path = "/mcp") => (await fetch(B + path, { method: "POST", headers: { "Content-Type": "application/json", ...(key ? { Authorization: `Bearer ${key}` } : {}) }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) })).json();
const q = (o) => new URLSearchParams(o).toString();
(async () => {
  let r, n = 0; const ok = (name, c) => { assert(c, `${name}: ${JSON.stringify(r).slice(0, 700)}`); n++; console.log("PASS", name); };
  const av = (o) => call("GET", `/api/availability?${q(o)}`);
  r = await call("GET", "/api/rooms", null, "sai"); ok("sai key bị chặn", r.s === 401);
  await call("POST", "/api/admin/reset");

  r = await call("GET", "/api/info");
  ok("thông tin nhà: địa chỉ, SĐT, đậu xe + bếp đã có, thú cưng chưa xác nhận", r.d.address.includes("444/67 Trần Phú") && r.d.phone === "0326 088 399" && r.d.policies.parking.confirmed && r.d.policies.kitchen.confirmed && r.d.policies.pets.confirmed === false && /Chưa xác nhận/.test(r.d.policies.pets.value));
  r = await call("GET", "/api/rooms");
  const dua = r.d.rooms.find((x) => x.room_id === "BAI_DUA"), truoc = r.d.rooms.find((x) => x.room_id === "BAI_TRUOC");
  ok("Bãi Dứa có máy chiếu, WC chung; Bãi Trước không mượn mô tả", dua.features.includes("Máy chiếu") && dua.bathroom === "Dùng chung" && !truoc.features.length && truoc.bathroom === "Chưa xác nhận" && r.d.rooms.length === 4);

  r = await av({ check_in: "2026-12-31", check_out: "2027-01-02" });
  ok("31/12→2/1: trống Bãi Dứa và Bãi Dâu, giá lễ", JSON.stringify(r.d.free_rooms) === '["Bãi Dứa","Bãi Dâu"]' && r.d.results.find((x) => x.room_id === "BAI_DUA").total === 1900000 && r.d.results[0].price_confirmed === false);
  r = await av({ check_in: "2026-12-31", check_out: "2027-01-02", room: "phòng Bãi Trước" });
  ok("Bãi Trước kín, gợi ý phòng khác", !r.d.results[0].available && r.d.alternatives.map((a) => a.room_id).join() === "BAI_DUA,BAI_DAU");
  r = await av({ check_in: "2027-01-03", check_out: "2027-01-06", room: "Bãi Dâu" });
  ok("khoá lịch Bãi Dâu 3→5/1 làm phòng không trống", !r.d.results[0].available && r.d.results[0].busy_nights.join() === "2027-01-03,2027-01-04");
  r = await av({ check_in: "2026-12-28", check_out: "2026-12-30" }); ok("ngày đã qua bị chặn", r.s === 400 && r.d.error.code === "past_date");
  r = await av({ check_in: "2027-09-01", check_out: "2027-09-02" }); ok("ngoài lịch mở: chuyển Here", r.s === 400 && r.d.handoff);
  r = await av({ check_in: "2027-01-08", check_out: "2027-01-09", room: "Bãi Nhỏ" }); ok("phòng không có", r.s === 400 && r.d.error.code === "unknown_room");

  const nb = { room: "Bãi Dứa", check_in: "2027-01-08", check_out: "2027-01-10", guests: 2, customer_name: "Nguyễn An", customer_phone: "+84 901 222 333", vehicle: "ô tô" };
  r = await call("POST", "/api/bookings", { ...nb, guests: 3 }); ok("quá sức chứa", r.s === 400 && r.d.error.code === "over_capacity");
  r = await call("POST", "/api/bookings", nb);
  ok("tạo HR1007 chờ xác nhận, 2 đêm cuối tuần 1.500.000đ, nhắc WC chung và chỗ đậu", r.s === 200 && r.d.booking_id === "HR1007" && r.d.status_code === "pending" && r.d.total === 1500000 && r.d.customer_phone === "0901222333" && r.d.reminder && r.d.parking_note);
  r = await call("POST", "/api/bookings", nb); ok("gọi lặp không tạo đơn thứ hai", r.d.already_existed && r.d.booking_id === "HR1007");
  const up = (id, phone, x) => call("POST", `/api/bookings/${id}/update`, { customer_phone: phone, ...x });
  r = await up("HR1007", "0901222333", { room: "Bãi Trước", guests: 1, arrival_time: "16h" });
  ok("agent đổi phòng + số khách + giờ đến, giá tính lại", r.d.changed && r.d.room_id === "BAI_TRUOC" && r.d.guests === 1 && r.d.arrival_time === "16:00" && r.d.price_difference === 100000);
  r = await up("HR1007", "0901222333", { room: "Bãi Dứa", guests: 2 }); ok("đổi lại phòng cũ", r.d.room_id === "BAI_DUA" && r.d.total === 1500000);
  r = await up("HR1007", "0901222333", { guests: 3 }); ok("sửa vượt sức chứa bị chặn", r.s === 400 && r.d.error.code === "over_capacity");
  r = await up("HR1007", "0901222333", { check_in: "2027-01-12" }); ok("đổi ngày phải dùng reschedule", r.s === 400 && r.d.error.code === "use_reschedule");
  r = await up("HR1004", "0933111222", { guests: 2 }); ok("đơn đã xác nhận đổi số khách thì chờ xác nhận lại", r.d.status_code === "pending");
  r = await call("POST", "/api/admin/bookings/HR1005", { check_in: "2027-01-20", check_out: "2027-01-22", vehicle: "Ô tô" });
  ok("chủ nhà sửa ngày + phương tiện, giữ trạng thái", r.d.check_in === "2027-01-20" && r.d.vehicle === "Ô tô" && r.d.status_code === "pending");
  r = await call("POST", "/api/bookings", { ...nb, customer_phone: "0909000111", check_in: "2027-01-09", check_out: "2027-01-11" });
  ok("trùng đêm bị chặn, gợi ý phòng khác", r.s === 409 && r.d.error.code === "not_available" && r.d.alternatives.length === 4 - 1);

  r = await call("GET", `/api/bookings/lookup?${q({ customer_phone: "0901222333" })}`);
  ok("tra cứu chỉ bằng SĐT", r.d.type === "by_phone" && r.d.bookings[0].booking_id === "HR1007" && /chưa công bố/.test(r.d.change_policy));
  r = await call("GET", `/api/bookings/lookup?${q({ customer_phone: "0901234567", booking_id: "HR1007" })}`); ok("mã không khớp SĐT thì không lộ", r.s === 404);

  r = await call("POST", "/api/bookings/HR1007/reschedule", { customer_phone: "0901222333", check_in: "2027-01-11", check_out: "2027-01-12" });
  ok("đổi sang 11→12/1 ngày thường 550.000đ", r.s === 200 && r.d.total === 550000 && r.d.price_difference === -950000);
  r = await call("POST", "/api/bookings/HR1002/reschedule", { customer_phone: "0912345678", check_in: "2027-01-14", check_out: "2027-01-15" });
  ok("đơn đã xác nhận đổi ngày thì về chờ xác nhận lại", r.s === 200 && r.d.status_code === "pending");
  r = await call("POST", "/api/bookings/HR1007/cancel", { customer_phone: "0901222333", reason: "Bận việc" });
  ok("hủy đơn chưa đóng tiền", r.d.status_code === "cancelled" && r.d.refund_note === "Đơn chưa đóng tiền.");
  r = await call("POST", "/api/bookings/HR1004/cancel", { customer_phone: "0933111222" });
  ok("hủy đơn đã cọc: không hứa hoàn", r.d.status_code === "cancelled" && /không hứa hoàn tiền/.test(r.d.refund_note));
  r = await call("POST", "/api/bookings/HR1001/cancel", { customer_phone: "0901234567" }); ok("khách đang ở không hủy qua trợ lý", r.s === 409 && r.d.handoff);

  r = await call("POST", "/api/requests", { customer_name: "Mai", customer_phone: "0911222333", topic: "thuê nguyên căn", question: "Nhóm 8 người thuê cả nhà 2 đêm được không?" });
  ok("ghi yêu cầu YC503 đúng chủ đề", r.d.request_id === "YC503" && r.d.topic === "Thuê nguyên căn" && r.d.status === "Mới");

  // màn hình chủ nhà
  r = await call("POST", "/api/admin/blocks", { room: "BAI_DUA", from: "2027-01-20", to: "2027-01-21" }); ok("không khoá đè lên đơn", r.s === 409);
  r = await call("POST", "/api/admin/bookings/HR1003/confirm", { total: 1800000 }); ok("chủ nhà xác nhận và chốt giá", r.d.status_code === "confirmed" && r.d.total === 1800000 && r.d.price_confirmed);
  r = await call("POST", "/api/admin/bookings/HR1003/payment", { amount: 900000, method: "Tiền mặt" }); ok("ghi thu", r.d.paid_amount === 900000);
  r = await call("POST", "/api/admin/bookings/HR1001/checkout"); ok("trả phòng", r.d.status_code === "checked_out");
  r = await call("POST", "/api/admin/settings", { policies: { pets: "Không nhận thú cưng." } });
  r = await call("GET", "/api/info"); ok("chính sách chủ nhà nhập thì trợ lý thấy", r.d.policies.pets.confirmed && r.d.policies.pets.value === "Không nhận thú cưng.");
  r = await call("GET", "/api/dashboard"); ok("nhật ký có việc của trợ lý và chủ nhà", r.d.activity.some((a) => a.actor.startsWith("Trợ lý")) && r.d.activity.some((a) => a.actor === "Chủ nhà"));

  // website không lộ thông tin khách
  const pub = await (await fetch(`${B}/public/availability?${q({ check_in: "2026-12-31", check_out: "2027-01-01" })}`)).text();
  ok("ô tìm phòng không lộ tên khách", !/Lê Hoàng Nam|0912345678|HR10/.test(pub));

  // MCP
  r = await rpc("initialize", { protocolVersion: "2025-06-18" }); ok("MCP initialize", r.result.serverInfo.name === "here-vt-crm");
  r = await rpc("tools/list"); ok("MCP tools/list mở, 9 công cụ", r.result.tools.length === 9);
  r = await rpc("tools/call", { name: "list_rooms", arguments: {} }); ok("MCP gọi không key bị chặn", r.error?.code === -32001);
  r = await rpc("tools/call", { name: "check_room_availability", arguments: { check_in: "2027-01-08", check_out: "2027-01-09" } }, K);
  ok("MCP gọi có key", r.result.structuredContent.results.length === 4);
  if (T) { r = await rpc("tools/call", { name: "thong_tin_homestay", arguments: {} }, null, `/mcp/${T}`); ok("MCP qua URL có token", r.result.structuredContent.phone === "0326 088 399"); }
  r = await rpc("tools/call", { name: "create_booking", arguments: { room: "Bãi Sau" } }, K); ok("MCP lỗi trả isError", r.result.isError);

  await call("POST", "/api/admin/reset");
  console.log(`\n${n} kiểm tra đều đạt`);
})().catch((e) => { console.error("FAIL", e.message); process.exit(1); });
