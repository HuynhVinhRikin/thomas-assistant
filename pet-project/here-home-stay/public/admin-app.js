const $=i=>document.getElementById(i);
const h=(t,a={},...k)=>{const e=document.createElement(t);for(const[n,v]of Object.entries(a||{})){if(v==null||v===false)continue;if(n=="class")e.className=v;else if(n=="style")e.style.cssText=v;else if(n.startsWith("on"))e[n]=v;else e.setAttribute(n,v===true?"":v)}e.append(...k.flat(9).filter(x=>x!=null&&x!==false).map(x=>x instanceof Node?x:String(x)));return e};
const svgi=id=>{const s=document.createElementNS("http://www.w3.org/2000/svg","svg"),u=document.createElementNS("http://www.w3.org/2000/svg","use");u.setAttribute("href","#"+id);s.append(u);return s};
const esc=s=>String(s??"").replace(/[&<>"]/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;"})[c]);
const ST={pending:"Chờ Here xác nhận",confirmed:"Đã xác nhận",checked_in:"Đang ở",checked_out:"Đã trả phòng",cancelled:"Đã hủy",no_show:"Không đến",new:"Mới",contacted:"Đã liên hệ",done:"Đã xong"};
const money=n=>Math.round(n||0).toLocaleString("vi-VN")+"đ",dm=d=>d.slice(8,10)+"/"+d.slice(5,7),dmy=d=>dm(d)+"/"+d.slice(0,4);
const WD=["CN","T2","T3","T4","T5","T6","T7"],wd=d=>WD[new Date(d.slice(0,10)+"T00:00:00Z").getUTCDay()];
const addD=(d,n)=>new Date(Date.parse(d+"T00:00:00Z")+n*864e5).toISOString().slice(0,10);
const when=iso=>{const v=new Date(Date.parse(iso)+7*36e5).toISOString();return v.slice(11,16)+" "+dm(v.slice(0,10))};
const fold=s=>String(s??"").normalize("NFD").replace(/[\u0300-\u036f]/g,"").replace(/đ/gi,"d").toLowerCase();
const tag=s=>h("span",{class:"tag t-"+s},ST[s]||s);
const srcTx=s=>s=="agent"?"Trợ lý Here":s=="chủ nhà"?"Chủ nhà":"Dữ liệu mẫu";
const live=b=>!["cancelled","no_show"].includes(b.status_code);
const holds=b=>["pending","confirmed","checked_in"].includes(b.status_code);
const isAI=a=>a.startsWith("Trợ lý");
let openId=null,D=null,page="home",seen=null,fresh=new Map(),lastSig="",S={q:"",bf:"all",rf:"new",deskDay:null,logf:"all",range:14,calFrom:0};
{const hp=new URLSearchParams(location.hash.slice(1));openId=hp.get("d");page=hp.get("p")||(location.hash.slice(1).includes("=")?"home":location.hash.slice(1))||"home";history.replaceState(null,"",location.pathname+(page!="home"?"#"+page:""))}
const call=(p,o={})=>fetch(p,{...o,credentials:"same-origin",headers:{"Content-Type":"application/json"}});
const post=async(p,body)=>{const r=await call(p,{method:"POST",body:JSON.stringify(body||{})});const d=await r.json().catch(()=>({}));if(!r.ok)throw new Error(d.error?.message||"Lỗi "+r.status);return d};
const toast=(t,bad)=>{const d=h("div",{class:bad?"bad":""},t);$("toast").append(d);setTimeout(()=>d.remove(),6000)};
async function act(fn,ok){try{await fn();ok&&toast(ok);await load()}catch(e){toast(e.message,1)}}
const room=id=>D.rooms.find(r=>r.id===id)?.name||id;

const PAGES=[["Vận hành"],["home","Tổng quan","i-home"],["desk","Đến & đi","i-desk"],["cal","Lịch phòng","i-cal"],["Đặt chỗ"],["bk","Đơn đặt phòng","i-bk"],["guests","Khách hàng","i-guest"],["req","Yêu cầu của khách","i-fb"],["Quản lý"],["rooms","Phòng & giá","i-hk"],["rep","Báo cáo","i-rep"],["set","Chính sách & cài đặt","i-set"],["log","Nhật ký hoạt động","i-log"],["Trợ lý AI"],["ai:chats","Hội thoại","i-chat"],["ai:rules","Luồng xử lý","i-flow"],["ai:scripts","Kịch bản","i-script"],["ai:llm","Chế độ AI","i-spark"],["ai:kb","Knowledge base","i-book"],["ai:widget","Giao diện chat","i-theme"],["ai:faq","Câu hỏi thường gặp","i-q"],["ai:embed","Nhúng & tích hợp","i-code"]];
function navDraw(){
  const t=D.today,arr=D.bookings.filter(b=>["pending","confirmed"].includes(b.status_code)&&b.check_in==t).length,dep=D.bookings.filter(b=>b.status_code=="checked_in"&&b.check_out<=t).length;
  const cnt={desk:arr+dep,bk:D.bookings.filter(b=>b.status_code=="pending").length,req:D.requests.filter(r=>r.status_code=="new").length};
  $("nav").replaceChildren(...PAGES.map(([id,name,ic])=>!name?h("div",{class:"grp"},id):h("button",{title:name,"aria-current":page==id?"page":null,onclick:()=>go(id)},svgi(ic),name,cnt[id]?h("span",{class:"cnt"},cnt[id]):null)));
}
async function load(){
  try{
    const r=await call("/crm/api/dashboard");
    if(r.status==401){$("login").hidden=false;$("app").hidden=true;return}
    if(!r.ok)throw 0;D=await r.json();
    const all=[...D.bookings.map(b=>[b.booking_id,b.updated_at,b,"b"]),...D.requests.map(q=>[q.request_id,q.updated_at,q,"r"])];
    if(seen)for(const[id,u,x,k]of all)if(seen.get(id)!==u){fresh.set(id,Date.now()+6e4);
      if(!seen.has(id)&&x.source=="agent")toast(k=="b"?`Trợ lý Here vừa tạo đơn ${id}: ${x.customer_name}, ${x.room_name} ${dm(x.check_in)}–${dm(x.check_out)}`:`Trợ lý Here chuyển yêu cầu ${id}: ${x.customer_name}, ${x.topic}`)}
    seen=new Map(all.map(a=>[a[0],a[1]]));
    $("login").hidden=true;$("app").hidden=false;$("live").textContent="Trực tuyến";$("agent").classList.remove("off");
    S.deskDay??=D.today;
    $("clock").textContent=wd(D.today)+", "+dmy(D.today)+" · "+D.now.slice(11,16);
    render();
    if(openId){const b=bkById(openId),q=rqById(openId);openId=null;b?showB(b):q&&showR(q)}
  }catch(e){$("live").textContent="Mất kết nối";$("agent").classList.add("off");console.error(e)}
}
function go(p){page=p;history.replaceState(null,"",location.pathname+"#"+p);lastSig="";render(true);scrollTo(0,0)}
const AI={chats:"Khách hỏi gì, tầng nào trả lời (code hay AI) và mất bao lâu. Dùng để sửa kịch bản.",rules:"Câu khách đi qua các nhóm luật từ trên xuống, luật đầu tiên khớp sẽ trả lời; không khớp mới gọi AI. Số liệu lấy từ hội thoại thật.",scripts:"Câu trả lời có sẵn, dặn thêm cho AI, bật tắt việc bỏ qua AI.",llm:"Chọn trả lời nhanh hay suy nghĩ kỹ, đổi model và thử tốc độ ngay.",kb:"Cập nhật tri thức cho trợ lý.",widget:"Màu sắc, vị trí và lời chào của khung chat trên website.",faq:"Trợ lý ưu tiên trả lời từ các câu này.",embed:"Mã nhúng website, API, webhook và mức dùng hôm nay."};
let aiShown=null;
function aiPage(tab){aiShown=page;return h("iframe",{class:"aiframe",src:"/chat-admin.html?embed=1#"+tab,title:"Trợ lý AI"})}
function render(force){
  if(!D)return;
  if(!force&&page.startsWith("ai:")&&aiShown==page)return; // đang xem trang AI: không dựng lại, tránh khung bị tải lại mỗi lần dữ liệu đổi
for(const[k,t]of fresh)if(t<Date.now())fresh.delete(k);
  const sig=JSON.stringify([page,S,D.bookings,D.requests,D.blocks,D.settings,D.rooms,D.activity[0],[...fresh.keys()]]);if(!force&&sig==lastSig)return;lastSig=sig;
  navDraw();
  let P={home:["Tổng quan",`${wd(D.today)}, ${dmy(D.today)}`,home],desk:["Đến & đi","Nhận phòng, trả phòng và khách đang lưu trú",desk],cal:["Lịch phòng","Từng phòng theo từng đêm. Bấm ô trống để tạo đơn, bấm thanh để xem đơn.",cal],
    bk:["Đơn đặt phòng","Mọi đơn từ trợ lý Here và chủ nhà",bookings],guests:["Khách hàng","Hồ sơ khách gộp theo số điện thoại",guests],req:["Yêu cầu của khách","Câu hỏi trợ lý chưa trả lời được, cần chủ nhà gọi lại",reqs],
    rooms:["Phòng & giá","Thông tin trợ lý dùng để tư vấn. Mục để trống thì trợ lý nói là chưa xác nhận.",pageRooms],rep:["Báo cáo","Công suất và doanh thu phòng theo bảng giá",report],
    set:["Chính sách & cài đặt","Mục để trống thì trợ lý không tự trả lời mà mời khách liên hệ Here.",pageSet],log:["Nhật ký hoạt động","Ai đã làm gì, lúc nào",logPage]}[page];
  if(page.startsWith("ai:")&&AI[page.slice(3)]){const t=page.slice(3);P=[PAGES.find(x=>x[0]==page)[1],AI[t],()=>aiPage(t)]}
  else aiShown=null;
  if(!P){page="home";return render(true)}
  $("title").textContent=P[0];$("sub").textContent=P[1];$("pacts").replaceChildren();
  const f=document.activeElement?.id,pos=document.activeElement?.selectionStart;
  $("page").replaceChildren(P[2]());
  if(f&&$(f)&&$("page").contains($(f))){$(f).focus();try{$(f).setSelectionRange(pos,pos)}catch{}}
}
const card=(title,right,body,cls="")=>h("div",{class:"card "+cls},h("div",{class:"hd"},h("h3",{},title),right&&h("div",{class:"r"},right)),body);
const bkById=id=>D.bookings.find(b=>b.booking_id==id),rqById=id=>D.requests.find(q=>q.request_id==id);
const whoTag=a=>h("span",{class:"who"+(isAI(a)?" ai":"")},a);
const html=s=>{const d=h("div");d.innerHTML=s;return d};
const demoWarn=()=>D.settings.prices_confirmed?"":`<div class="warnbox">Giá và sức chứa đang là <b>số mẫu</b> để demo, trợ lý sẽ báo khách là giá tham khảo. Sửa ở <a href="#rooms" data-go="rooms">Phòng & giá</a> rồi bật “Giá đã xác nhận” ở <a href="#set" data-go="set">Cài đặt</a>.</div>`;
const dayAt=d=>D.calendar.find(c=>c.night==d);
const stayRooms=b=>b.room_name;

/* ---------- Tổng quan ---------- */
function tasks(){
  const t=D.today,L=[];
  for(const b of D.bookings){
    if(b.status_code=="pending")L.push({lv:"w",ic:"Chờ",t:`${b.booking_id} · ${b.customer_name} chờ xác nhận`,s:`${b.room_name}, ${dm(b.check_in)} → ${dm(b.check_out)} · ${b.guests} khách · ${b.customer_phone}${b.price_confirmed?"":" · giá tham khảo"}`,a:["Xác nhận",()=>confirmDlg(b)],o:()=>showB(b)});
    if(["pending","confirmed"].includes(b.status_code)&&b.check_in==t)L.push({lv:"",ic:"Đến",t:`${b.booking_id} · ${b.customer_name} đến hôm nay`,s:`${b.room_name}${b.arrival_time?" · dự kiến "+b.arrival_time:""}${b.vehicle?" · "+b.vehicle:""}${b.note?" · "+b.note:""}`,a:["Nhận phòng",()=>checkinDlg(b)],o:()=>showB(b)});
    if(b.status_code=="checked_in"&&b.check_out<=t)L.push({lv:b.check_out<t?"b":"",ic:"Đi",t:`${b.booking_id} · ${b.customer_name} trả phòng ${b.check_out<t?"(quá hạn từ "+dm(b.check_out)+")":"hôm nay"}`,s:`${b.room_name}${b.balance>0?" · còn phải thu "+money(b.balance):" · đã thanh toán đủ"}`,a:["Trả phòng",()=>checkoutDlg(b)],o:()=>showB(b)});
    if(["pending","confirmed"].includes(b.status_code)&&b.check_in==addD(t,1)&&b.note)L.push({lv:"",ic:"Mai",t:`${b.booking_id} · ${b.customer_name} đến ngày mai`,s:"Ghi chú: "+b.note,o:()=>showB(b)});
  }
  for(const q of D.requests)if(q.status_code=="new")L.push({lv:"w",ic:"Gọi",t:`${q.request_id} · ${q.customer_name} · ${q.topic}`,s:`${q.customer_phone} · ${q.question}`,a:["Xử lý",()=>showR(q)],o:()=>showR(q)});
  const rank={b:0,w:1,"":2};return L.sort((a,b)=>rank[a.lv]-rank[b.lv]);
}
function home(){
  const t=D.today,day=dayAt(t),blocked=day?D.rooms.filter(r=>day.rooms[r.id]?.block_id).length:0,cap=D.rooms.length-blocked;
  const used=day?D.rooms.filter(r=>day.rooms[r.id]?.booking_id).length:0,rev=day?D.rooms.reduce((s,r)=>s+(day.rooms[r.id]?.booking_id?day.rooms[r.id].price:0),0):0;
  const arr=D.bookings.filter(b=>live(b)&&b.check_in==t&&b.status_code!="cancelled"),arrDone=arr.filter(b=>["checked_in","checked_out"].includes(b.status_code)).length;
  const dep=D.bookings.filter(b=>live(b)&&b.check_out==t),depDone=dep.filter(b=>b.status_code=="checked_out").length;
  const inh=D.bookings.filter(b=>b.status_code=="checked_in");
  const kpi=(l,val,s,m)=>h("div",{class:"kpi"},h("span",{},l),h("b",{},val),h("small",{},s),m!=null&&h("div",{class:"meter"},h("i",{style:`width:${Math.min(100,m)}%`})));
  const T=tasks(),next=D.calendar.filter(c=>c.night>=t).slice(0,7);
  return h("div",{},html(demoWarn()),
    h("div",{class:"kpis"},kpi("Công suất đêm nay",cap?Math.round(used/cap*100)+"%":"—",`${used}/${cap} phòng có khách${blocked?` · ${blocked} khoá lịch`:""}`,cap?used/cap*100:0),
      kpi("Khách đến hôm nay",`${arrDone}/${arr.length}`,"đã nhận phòng",arr.length?arrDone/arr.length*100:0),kpi("Khách đi hôm nay",`${depDone}/${dep.length}`,"đã trả phòng",dep.length?depDone/dep.length*100:0),
      kpi("Đang lưu trú",inh.length+" đơn",`${inh.reduce((s,b)=>s+b.guests,0)} khách`),kpi("Doanh thu phòng đêm nay",money(rev),`${used} phòng, theo giá niêm yết`)),
    h("div",{class:"g g2"},
      card("Cần xử lý",h("span",{},T.length+" việc"),T.length?h("ul",{class:"tasks"},T.slice(0,10).map(x=>h("li",{},h("span",{class:"ic "+x.lv},x.ic),h("div",{class:"tx",onclick:x.o},h("b",{},x.t),h("small",{},x.s)),x.a&&h("button",{class:"btn sm",onclick:x.a[1]},x.a[0])))):h("div",{class:"empty"},"Không còn việc tồn đọng")),
      card("Hoạt động gần đây",h("button",{class:"btn sm ghost",onclick:()=>go("log")},"Xem tất cả"),h("ul",{class:"feed"},D.activity.slice(0,9).map(a=>h("li",{},whoTag(a.actor),h("div",{},a.text,h("time",{},when(a.at)))))))),
    h("div",{style:"height:16px"}),
    card("Phòng 7 đêm tới",h("button",{class:"btn sm ghost",onclick:()=>go("cal")},"Mở lịch phòng"),h("div",{class:"cal"},h("table",{},
      h("thead",{},h("tr",{},h("th",{style:"text-align:left;padding-left:14px"},"Phòng"),next.map(o=>calHead(o,t)))),
      h("tbody",{},D.rooms.map(r=>h("tr",{},h("th",{},h("div",{class:"rt"},h("i",{style:`background-image:url(${r.image_url})`}),h("div",{},h("b",{},r.name),h("small",{},"tối đa "+r.max_guests+" khách")))),
        next.map(o=>freeCell(r,o,t)))))))));
}
function freeCell(r,o,t){const c=o.rooms[r.id],b=c.booking_id&&bkById(c.booking_id),cls=c.free?"ok":"out";
  return h("td",{class:o.night==t?"nowc":""},h("div",{class:"cs",title:c.free?`${r.name} đêm ${dmy(o.night)}: trống, ${money(c.price)}`:`${r.name} đêm ${dmy(o.night)}: ${c.reason}${b?" · "+b.customer_name:""}`,onclick:c.free?()=>bookDlg({room:r.id,check_in:o.night,check_out:addD(o.night,1)}):b?()=>showB(b):null},
    h("span",{class:"pill "+cls},c.free?"Trống":"Kín"),h("small",{},shortP(c.price))))}

/* ---------- Đến & đi ---------- */
function desk(){
  const d=S.deskDay,isT=d==D.today;
  const arr=D.bookings.filter(b=>live(b)&&b.check_in==d&&b.status_code!="checked_out").sort((a,b)=>(a.arrival_time||"99").localeCompare(b.arrival_time||"99"));
  const dep=D.bookings.filter(b=>(b.status_code=="checked_in"&&(b.check_out==d||(isT&&b.check_out<d)))||(b.status_code=="checked_out"&&b.check_out==d));
  const inh=D.bookings.filter(b=>b.status_code=="checked_in"&&b.check_in<=d&&b.check_out>d);
  $("pacts").replaceChildren(h("button",{class:"btn",onclick:()=>{S.deskDay=D.today;render()}},"Hôm nay"),h("button",{class:"btn",onclick:()=>{S.deskDay=addD(D.today,1);render()}},"Ngày mai"),h("input",{type:"date",id:"deskDay",value:d,min:D.today,onchange:e=>{S.deskDay=e.target.value||D.today;render()}}));
  const cols=["Mã","Khách","Phòng","Ngày ở","Giờ đến / ghi chú","Còn phải thu","Trạng thái",""];
  const row=(b,act)=>h("tr",{class:"click"+(fresh.has(b.booking_id)?" fresh":""),onclick:()=>showB(b)},h("td",{},h("b",{},b.booking_id),h("span",{class:"sub"},srcTx(b.source))),
    h("td",{},b.customer_name,h("span",{class:"sub"},b.customer_phone)),h("td",{},b.room_name),
    h("td",{},`${dm(b.check_in)} → ${dm(b.check_out)}`,h("span",{class:"sub"},b.nights+" đêm · "+b.guests+" khách")),h("td",{},b.arrival_time||"—",b.vehicle&&h("span",{class:"sub"},b.vehicle),b.note&&h("span",{class:"sub"},b.note)),
    h("td",{class:"num"},b.balance>0?h("span",{class:"due"},money(b.balance)):"Đã đủ"),h("td",{},tag(b.status_code)),h("td",{class:"num",onclick:e=>e.stopPropagation()},act(b)));
  const tb=(L,act,empty)=>L.length?h("div",{class:"tbl"},h("table",{},h("thead",{},h("tr",{},cols.map((x,i)=>h("th",{class:i==5?"num":""},x)))),h("tbody",{},L.map(b=>row(b,act))))):h("div",{class:"empty"},empty);
  const label=isT?"hôm nay":`${wd(d)} ${dm(d)}`;
  return h("div",{class:"g"},
    card("Khách đến "+label,h("span",{},arr.length+" đơn"),tb(arr,b=>["pending","confirmed"].includes(b.status_code)?h("div",{style:"display:flex;gap:6px;justify-content:flex-end"},b.status_code=="pending"&&h("button",{class:"btn sm",onclick:()=>confirmDlg(b)},"Xác nhận"),isT&&h("button",{class:"btn sm main",onclick:()=>checkinDlg(b)},"Nhận phòng")):h("span",{class:"muted small"},ST[b.status_code]),"Không có khách đến")),
    card("Khách đi "+label,h("span",{},dep.length+" đơn"),tb(dep,b=>b.status_code=="checked_in"?h("button",{class:"btn sm main",onclick:()=>checkoutDlg(b)},"Trả phòng"):h("span",{class:"muted small"},"Đã trả phòng"),"Không có khách đi")),
    card("Đang lưu trú",h("span",{},inh.length+" đơn"),tb(inh,b=>h("button",{class:"btn sm",onclick:()=>payDlg(b)},"Thu tiền"),"Không có khách đang ở")));
}

/* ---------- Lịch phòng ---------- */
const shortP=p=>p>=1e6?(p/1e6).toFixed(2).replace(/0+$/,"").replace(/\.$/,"").replace(".",",")+"tr":Math.round(p/1000)+"k";
function calHead(o,t){return h("th",{class:(o.price_type=="Cuối tuần"?"we":"")+(o.night==t?" now":""),title:o.price_type},h("span",{},wd(o.night),o.price_type=="Lễ"&&h("em",{class:"hb"},"Lễ")),h("b",{},dm(o.night)))}
function cal(){
  const all=D.calendar.filter(c=>c.night>=D.today),N=28,from=Math.max(0,Math.min(S.calFrom,all.length-N)),nights=all.slice(from,from+N),t=D.today,n=nights.length;
  $("pacts").replaceChildren(h("button",{class:"btn",onclick:()=>{S.calFrom=Math.max(0,from-14);render()}},"← 2 tuần"),h("button",{class:"btn",onclick:()=>{S.calFrom=0;render()}},"Hôm nay"),h("button",{class:"btn",onclick:()=>{S.calFrom=from+14;render()}},"2 tuần →"),h("button",{class:"btn",onclick:()=>blockDlg()},"Khoá lịch"));
  const body=D.rooms.map(r=>{const cells=[];
    for(let i=0;i<n;){const c=nights[i].rooms[r.id];
      if(c.free){const d=nights[i].night;cells.push(h("td",{class:d==t?"nowc":""},h("div",{class:"fr",title:`${r.name} trống đêm ${dmy(d)} · ${money(c.price)} · bấm để tạo đơn`,onclick:()=>bookDlg({room:r.id,check_in:d,check_out:addD(d,1)})},"+")));i++;continue}
      const key=c.booking_id||c.block_id;let len=1;while(i+len<n&&(nights[i+len].rooms[r.id].booking_id||nights[i+len].rooms[r.id].block_id)===key)len++;
      const b=c.booking_id&&bkById(c.booking_id),k=c.block_id&&D.blocks.find(x=>x.id==c.block_id);
      const cl=nights[i].night==t&&b&&b.check_in<t,cr=false;
      if(b){const cls="tb "+(b.status_code=="checked_in"?"in":b.status_code=="pending"?"pd":"ok");
        cells.push(h("td",{colspan:len},h("div",{class:cls,title:`${b.booking_id} · ${b.customer_name} · ${dm(b.check_in)} → ${dm(b.check_out)} · ${ST[b.status_code]}`,onclick:()=>showB(b)},len>=2?[len>=3?b.customer_name:b.customer_name.split(" ").pop(),h("small",{},b.booking_id)]:b.booking_id)))}
      else cells.push(h("td",{colspan:len},h("div",{class:"tb mt",title:`${k.reason} · bấm để mở lại lịch`,style:"cursor:pointer",onclick:()=>unblockDlg(k)},len>=2?k.reason:"Khoá")));
      i+=len}
    return h("tr",{},h("th",{class:"rm"},h("b",{},r.name),h("em",{style:"--c:#888"},"tối đa "+r.max_guests)),cells)});
  const foot=h("tfoot",{},h("tr",{},h("th",{},"Công suất"),nights.map(o=>{const u=D.rooms.filter(r=>o.rooms[r.id].booking_id).length;return h("td",{},h("b",{},Math.round(u/D.rooms.length*100)+"%"),`${u}/${D.rooms.length}`)})));
  return h("div",{},h("div",{class:"card cal rv"},h("table",{},h("thead",{},h("tr",{},h("th",{style:"position:sticky;left:0;z-index:3;text-align:left;padding-left:14px"},"Phòng"),nights.map(o=>calHead(o,t)))),h("tbody",{},body),foot)),
    h("div",{class:"legend"},h("span",{},h("i",{class:"tb in"}),"Đang ở"),h("span",{},h("i",{class:"tb ok"}),"Đã xác nhận"),h("span",{},h("i",{class:"tb pd"}),"Chờ xác nhận"),h("span",{},h("i",{class:"tb mt"}),"Chủ nhà khoá lịch"),h("span",{},"Thứ đậm = cuối tuần / lễ · bấm ô trống để tạo đơn")));
}
function blockDlg(){
  const f={},F=(id,label,el,w)=>{f[id]=el;return h("label",{class:w?"w":""},label,el)},err=h("p",{class:"err"});
  openD("modal","Khoá lịch phòng","Dùng khi sửa phòng, nhà tự dùng hay nhận khách ngoài hệ thống. Trợ lý sẽ thấy phòng không trống.",
    [h("div",{class:"form"},F("room","Phòng",h("select",{},D.rooms.map(r=>h("option",{value:r.id},r.name)))),F("reason","Lý do",h("input",{placeholder:"Sửa máy lạnh"})),F("from","Từ đêm",h("input",{type:"date",value:D.today})),F("to","Mở lại ngày",h("input",{type:"date"}))),err],
    [h("button",{class:"btn gold",onclick:async()=>{try{await post("/crm/api/admin/blocks",Object.fromEntries(Object.entries(f).map(([k,e])=>[k,e.value])));toast("Đã khoá lịch");await load();$("dlg").close()}catch(e){err.textContent=e.message}}},"Khoá")]);
}
function unblockDlg(k){
  openD("modal","Lịch đang khoá",`${room(k.room)} · ${dmy(k.from)} → ${dmy(k.to)}`,[h("p",{style:"margin:0"},k.reason)],
    [h("button",{class:"btn gold",onclick:()=>act(async()=>{const r=await call("/crm/api/admin/blocks/"+k.id,{method:"DELETE"});if(!r.ok)throw new Error("Không mở lại được");$("dlg").close()},"Đã mở lại lịch")},"Mở lại lịch")]);
}

/* ---------- Đơn đặt phòng ---------- */
const BF=[["all","Tất cả"],["pending","Chờ xác nhận"],["confirmed","Đã xác nhận"],["checked_in","Đang ở"],["checked_out","Đã trả phòng"],["cancelled","Đã hủy"],["due","Còn nợ"]];
function bookings(){
  const match=b=>!S.q||fold([b.booking_id,b.customer_name,b.customer_phone,b.room_name].join(" ")).includes(fold(S.q));
  const by=f=>D.bookings.filter(b=>match(b)&&(f=="all"||(f=="due"?b.balance>0&&["checked_in","checked_out"].includes(b.status_code):f=="cancelled"?["cancelled","no_show"].includes(b.status_code):b.status_code==f)));
  const list=by(S.bf).sort((a,b)=>b.booking_id.localeCompare(a.booking_id));
  $("pacts").replaceChildren(h("button",{class:"btn",onclick:()=>csv(list)},"Xuất CSV"),h("button",{class:"btn",onclick:()=>print()},"In"),h("button",{class:"btn gold",onclick:()=>bookDlg()},"+ Tạo đơn"));
  return h("div",{},h("div",{class:"bar-tools"},h("input",{id:"bq",type:"search",placeholder:"Lọc theo mã, tên, SĐT, phòng",value:S.q,style:"min-width:280px",oninput:e=>{S.q=e.target.value;render()}}),h("div",{class:"chips"},BF.map(([k,l])=>h("button",{class:"chip","aria-pressed":S.bf==k?"true":"false",onclick:()=>{S.bf=k;render()}},l,h("span",{},by(k).length))))),
    h("div",{class:"card tbl"},list.length?h("table",{},h("thead",{},h("tr",{},["Mã","Khách","Phòng","Ngày ở","Số khách","Tổng tiền","Đã thu","Còn lại","Trạng thái","Nguồn"].map((x,i)=>h("th",{class:i>=5&&i<=7?"num":""},x)))),
      h("tbody",{},list.map(b=>h("tr",{class:"click"+(fresh.has(b.booking_id)?" fresh":""),tabindex:0,onclick:()=>showB(b),onkeydown:e=>e.key=="Enter"&&showB(b)},
        h("td",{},h("b",{},b.booking_id)),h("td",{},b.customer_name,h("span",{class:"sub"},b.customer_phone)),h("td",{},b.room_name),
        h("td",{},`${dm(b.check_in)} → ${dm(b.check_out)}`,h("span",{class:"sub"},b.nights+" đêm")),h("td",{},b.guests),h("td",{class:"num"},money(b.total),!b.price_confirmed&&h("span",{class:"sub"},"tham khảo")),h("td",{class:"num"},money(b.paid_amount)),
        h("td",{class:"num"},["cancelled","no_show"].includes(b.status_code)?"—":b.balance>0?h("span",{class:["checked_in","checked_out"].includes(b.status_code)?"due":""},money(b.balance)):"0đ"),
        h("td",{},tag(b.status_code)),h("td",{},h("span",{class:b.source=="agent"?"src":"muted small"},srcTx(b.source))))))):h("div",{class:"empty"},"Không có đơn nào khớp")));
}
function csv(list){
  const rows=[["Mã","Họ tên","SĐT","Phòng","Ngày đến","Ngày đi","Số đêm","Số khách","Tổng tiền","Đã thu","Còn lại","Trạng thái","Nguồn","Giờ đến","Phương tiện","Ghi chú"],...list.map(b=>[b.booking_id,b.customer_name,b.customer_phone,b.room_name,b.check_in,b.check_out,b.nights,b.guests,b.total,b.paid_amount,b.balance,ST[b.status_code],srcTx(b.source),b.arrival_time,b.vehicle,b.note])];
  const t="\ufeff"+rows.map(r=>r.map(v=>`"${String(v??"").replace(/"/g,'""')}"`).join(",")).join("\n");
  h("a",{href:URL.createObjectURL(new Blob([t],{type:"text/csv"})),download:`here-don-dat-phong-${D.today}.csv`}).click();toast(`Đã xuất ${list.length} đơn`);
}

/* ---------- Khách hàng ---------- */
function guests(){
  const G=new Map(),get=(p,n)=>G.get(p)||(G.set(p,{phone:p,name:n,stays:0,nights:0,spend:0,last:"",reqs:0,notes:new Set(),items:[]}),G.get(p));
  for(const b of D.bookings){const g=get(b.customer_phone,b.customer_name);g.items.push(b);if(live(b)){g.stays++;g.nights+=b.nights;g.spend+=b.total}if(b.check_in>g.last)g.last=b.check_in;if(b.note)g.notes.add(b.note)}
  for(const q of D.requests){const g=get(q.customer_phone,q.customer_name);g.reqs++}
  const list=[...G.values()].filter(g=>!S.q||fold(g.name+" "+g.phone).includes(fold(S.q))).sort((a,b)=>b.spend-a.spend);
  return h("div",{},h("div",{class:"bar-tools"},h("input",{id:"gq2",type:"search",placeholder:"Tìm tên hoặc số điện thoại",value:S.q,style:"min-width:280px",oninput:e=>{S.q=e.target.value;render()}}),h("span",{class:"muted"},list.length+" khách")),
    h("div",{class:"card tbl"},h("table",{},h("thead",{},h("tr",{},["Khách","Số điện thoại","Lượt ở","Đêm","Yêu cầu","Tổng chi tiêu","Lần gần nhất","Ghi chú"].map((x,i)=>h("th",{class:i>=2&&i<=5?"num":""},x)))),
      h("tbody",{},list.map(g=>h("tr",{class:"click",onclick:()=>guestDlg(g)},h("td",{},h("b",{},g.name),g.stays>=2&&h("span",{class:"sub src"},"Khách quay lại")),h("td",{},g.phone),h("td",{class:"num"},g.stays),h("td",{class:"num"},g.nights),h("td",{class:"num"},g.reqs),h("td",{class:"num"},money(g.spend)),h("td",{},g.last?dmy(g.last):"—"),h("td",{class:"small muted"},[...g.notes].join(" · ")||"—")))))));
}
function guestDlg(g){
  openD("drawer",g.name,`${g.phone} · ${g.stays} lượt ở · ${g.reqs} yêu cầu · tổng ${money(g.spend)}`,
    h("div",{class:"sec",style:"padding:0"},h("table",{},h("thead",{},h("tr",{},["Mã","Chi tiết","Trạng thái"].map(t=>h("th",{},t)))),h("tbody",{},[...g.items].sort((a,b)=>b.check_in.localeCompare(a.check_in)).map(x=>
      h("tr",{class:"click",onclick:()=>showB(x)},h("td",{},h("b",{},x.booking_id)),h("td",{},`${x.room_name}, ${dm(x.check_in)} → ${dm(x.check_out)}`,h("span",{class:"sub"},money(x.total))),h("td",{},tag(x.status_code))))))),
    [h("button",{class:"btn gold",onclick:()=>bookDlg({customer_name:g.name,customer_phone:g.phone})},"Tạo đơn cho khách")]);
}

/* ---------- Yêu cầu của khách ---------- */
const RF=[["new","Mới"],["contacted","Đã liên hệ"],["done","Đã xong"],["all","Tất cả"]];
function reqs(){
  const by=f=>D.requests.filter(r=>f=="all"||r.status_code==f),L=by(S.rf).sort((a,b)=>b.created_at.localeCompare(a.created_at));
  return h("div",{},h("div",{class:"bar-tools"},h("div",{class:"chips"},RF.map(([k,l])=>h("button",{class:"chip","aria-pressed":S.rf==k?"true":"false",onclick:()=>{S.rf=k;render()}},l,h("span",{},by(k).length))))),
    h("div",{class:"card tbl"},L.length?h("table",{},h("thead",{},h("tr",{},["Mã","Khách","Chủ đề","Nội dung","Lúc","Trạng thái"].map(x=>h("th",{},x)))),h("tbody",{},L.map(r=>h("tr",{class:"click"+(fresh.has(r.request_id)?" fresh":""),onclick:()=>showR(r)},
      h("td",{},h("b",{},r.request_id),h("span",{class:"sub "+(r.source=="agent"?"src":"")},srcTx(r.source))),h("td",{},r.customer_name,h("span",{class:"sub"},r.customer_phone)),h("td",{},r.topic),h("td",{},r.question,r.answer&&h("span",{class:"sub"},"→ "+r.answer)),h("td",{class:"small"},when(r.created_at)),h("td",{},tag(r.status_code)))))):h("div",{class:"empty"},"Không có yêu cầu")));
}
function showR(r){
  r=rqById(r.request_id)||r;const t=h("textarea",{rows:3,style:"width:100%"},r.answer||"");
  openD("drawer",`${r.request_id} · ${r.customer_name}`,`${r.topic} · ${when(r.created_at)}`,[
    h("div",{class:"sec"},h("div",{style:"display:flex;gap:8px;align-items:center"},tag(r.status_code),h("span",{class:"muted small"},"Nguồn: "+srcTx(r.source)))),
    h("div",{class:"sec"},h("h3",{},"Khách"),dlist([["Họ tên",r.customer_name],["Số điện thoại",h("a",{href:"tel:"+r.customer_phone},r.customer_phone)],["Đơn liên quan",r.booking_id&&bkById(r.booking_id)?h("a",{href:"#",onclick:e=>{e.preventDefault();showB(bkById(r.booking_id))}},r.booking_id):null]])),
    h("div",{class:"sec"},h("h3",{},"Câu hỏi"),h("p",{style:"margin:0"},r.question)),
    h("div",{class:"sec"},h("h3",{},"Kết quả / trả lời"),t)],
    [["contacted","Đã liên hệ"],["done","Đã xong"],["new","Mở lại"]].filter(([k])=>k!==r.status_code).map(([k,l])=>h("button",{class:"btn "+(k=="done"?"main":""),onclick:()=>act(async()=>{await post("/crm/api/admin/requests/"+r.request_id,{status:k,answer:t.value});$("dlg").close()},"Đã lưu")},l)));
}

/* ---------- Phòng & giá, Cài đặt (giữ nguyên chức năng bản trước) ---------- */
function pageRooms(){
  return html(`${demoWarn()}<div class="rgrid">${D.rooms.map(r=>`<div class="card" style="margin:0"><img src="${r.image_url}" alt=""><div class="bd"><h3 style="font-size:20px">${esc(r.name)}</h3>
  <div class="form" style="margin-top:10px"><label>Giá ngày thường<input id="pw-${r.id}" type="number" value="${r.price_weekday}"></label><label>Giá cuối tuần (T6, T7)<input id="pe-${r.id}" type="number" value="${r.price_weekend}"></label>
  <label>Giá lễ<input id="ph-${r.id}" type="number" value="${r.price_holiday}"></label><label>Tối đa khách<input id="mg-${r.id}" type="number" value="${r.max_guests}"></label>
  <label>Loại giường<input id="bed-${r.id}" value="${esc(r.bed)}" placeholder="chưa xác nhận"></label><label>Nhà vệ sinh<input id="ba-${r.id}" value="${esc(r.bathroom)}" placeholder="chưa xác nhận"></label>
  <label>Hướng nhìn<input id="vi-${r.id}" value="${esc(r.view)}" placeholder="chưa xác nhận"></label><label style="flex-direction:row;align-items:center;gap:8px;margin-top:18px"><input type="checkbox" id="mc-${r.id}" ${r.max_guests_confirmed?"checked":""}> Sức chứa đã xác nhận</label>
  <label class="full">Tiện nghi (mỗi dòng một mục)<textarea id="fe-${r.id}" rows="3">${esc(r.features.join("\n"))}</textarea></label>
  <label class="full">Còn chưa xác nhận (mỗi dòng một mục)<textarea id="un-${r.id}" rows="2">${esc(r.unconfirmed.join("\n"))}</textarea></label>
  <label class="full">Ghi chú cho trợ lý<textarea id="an-${r.id}" rows="2">${esc(r.agent_note)}</textarea></label></div>
  <div class="row" style="margin-top:10px"><button class="btn main" data-saveroom="${r.id}">Lưu ${esc(r.name)}</button></div></div></div>`).join("")}</div>`);
}
function saveRoom(id){const v=k=>$(k+"-"+id).value,lines=k=>v(k).split("\n").map(s=>s.trim()).filter(Boolean);
  act(()=>post("/crm/api/admin/rooms/"+id,{price_weekday:v("pw"),price_weekend:v("pe"),price_holiday:v("ph"),max_guests:v("mg"),bed:v("bed"),bathroom:v("ba"),view:v("vi"),max_guests_confirmed:$("mc-"+id).checked,features:lines("fe"),unconfirmed:lines("un"),agent_note:v("an")}),"Đã lưu phòng")}
function pageSet(){
  const s=D.settings;
  return html(`<div class="card"><div class="hd"><h3>Giá</h3></div><div class="bd"><label style="display:flex;gap:10px;align-items:center"><input type="checkbox" id="pc" ${s.prices_confirmed?"checked":""}> Giá trong “Phòng & giá” là giá thật, trợ lý được báo như giá chính thức</label>
  <p class="small muted" style="margin:10px 0 4px">Ngày lễ (YYYY-MM-DD, cách nhau dấu phẩy)</p><input id="hol" style="width:100%" value="${s.holidays.join(", ")}"></div></div>
  <div class="card"><div class="hd"><h3>Chính sách</h3></div><div class="bd form">${Object.entries(s.policy_labels).map(([k,l])=>`<label class="${k==="cancel"?"full":""}">${esc(l)}<textarea id="po-${k}" rows="2" placeholder="Chưa xác nhận">${esc(s.policies[k])}</textarea></label>`).join("")}</div>
  <div class="bd" style="padding-top:0"><button class="btn main" data-saveset="1">Lưu cài đặt</button></div></div>`);
}
function saveSet(){const pol={};for(const k of Object.keys(D.settings.policy_labels))pol[k]=$("po-"+k).value;
  act(()=>post("/crm/api/admin/settings",{prices_confirmed:$("pc").checked,holidays:$("hol").value.split(/[\s,]+/).filter(Boolean),policies:pol}),"Đã lưu cài đặt")}

/* ---------- Báo cáo ---------- */
function report(){
  const n=S.range,days=D.calendar.filter(c=>c.night>=D.today).slice(0,n),R=D.rooms.length;
  const rows=days.map(o=>{const booked=D.rooms.filter(r=>o.rooms[r.id].booking_id),sold=booked.length,cap=R-D.rooms.filter(r=>o.rooms[r.id].block_id).length,rev=booked.reduce((s,r)=>s+o.rooms[r.id].price,0);
    return {d:o.night,pt:o.price_type,sold,cap,occ:cap?sold/cap*100:0,rev,adr:sold?rev/sold:0}});
  const sold=rows.reduce((s,r)=>s+r.sold,0),cap=rows.reduce((s,r)=>s+r.cap,0),rev=rows.reduce((s,r)=>s+r.rev,0);
  const srcs=["agent","chủ nhà","mẫu"].map(s=>{const L=D.bookings.filter(b=>b.source==s);return [srcTx(s),L.filter(live).length,L.filter(b=>!live(b)).length,L.filter(live).reduce((a,b)=>a+b.total,0)]});
  const open=D.bookings.filter(b=>holds(b)||b.status_code=="checked_out"),paid=open.reduce((s,b)=>s+b.paid_amount,0),due=open.reduce((s,b)=>s+Math.max(0,b.balance),0);
  $("pacts").replaceChildren(h("div",{class:"chips"},[7,14,30].map(k=>h("button",{class:"chip","aria-pressed":S.range==k?"true":"false",onclick:()=>{S.range=k;render()}},k+" đêm tới"))));
  const kpi=(l,v,s)=>h("div",{class:"kpi"},h("span",{},l),h("b",{},v),h("small",{},s));
  return h("div",{},h("div",{class:"kpis"},kpi("Công suất trung bình",cap?Math.round(sold/cap*100)+"%":"—",`${sold}/${cap} đêm phòng`),kpi("Doanh thu phòng",money(rev),`${rows.length} đêm tới, theo giá niêm yết`),kpi("Giá bán bình quân (ADR)",money(sold?rev/sold:0),"doanh thu / đêm phòng bán"),kpi("Đã thu / còn phải thu",money(paid),`còn phải thu ${money(due)} (đơn đang hiệu lực)`)),
    h("div",{class:"g g2"},card("Công suất theo đêm",h("span",{},"% phòng bán được"),h("div",{class:"bd"},barChart(rows.map(r=>({x:r.d,y:r.occ,label:`${wd(r.d)} ${dm(r.d)}: ${Math.round(r.occ)}% (${r.sold}/${r.cap} phòng)${r.pt!="Ngày thường"?" · "+r.pt:""}`})),v=>Math.round(v)+"%",100))),
      card("Nguồn đặt phòng",null,h("div",{class:"tbl"},h("table",{},h("thead",{},h("tr",{},["Nguồn","Đơn","Đã hủy","Giá trị"].map((x,i)=>h("th",{class:i?"num":""},x)))),h("tbody",{},srcs.map(r=>h("tr",{},h("td",{},r[0]),h("td",{class:"num"},r[1]),h("td",{class:"num"},r[2]),h("td",{class:"num"},money(r[3]))))))))),
    h("div",{style:"height:16px"}),
    card("Doanh thu phòng theo đêm",h("span",{},"đồng"),h("div",{},h("div",{class:"bd"},barChart(rows.map(r=>({x:r.d,y:r.rev,label:`${wd(r.d)} ${dm(r.d)}: ${money(r.rev)}${r.sold?" · ADR "+money(r.adr):""}`})),v=>v>=1e6?(v/1e6).toFixed(v>=1e7?0:1).replace(".",",")+" tr":Math.round(v/1e3)+"k",null,1280)),
      h("details",{},h("summary",{},"Xem bảng số liệu"),h("div",{class:"tbl"},h("table",{},h("thead",{},h("tr",{},["Đêm","Loại giá","Phòng bán","Công suất","Doanh thu","ADR"].map((x,i)=>h("th",{class:i>=2?"num":""},x)))),
        h("tbody",{},rows.map(r=>h("tr",{},h("td",{},`${wd(r.d)} ${dmy(r.d)}`),h("td",{},r.pt),h("td",{class:"num"},`${r.sold}/${r.cap}`),h("td",{class:"num"},Math.round(r.occ)+"%"),h("td",{class:"num"},money(r.rev)),h("td",{class:"num"},r.sold?money(r.adr):"—"))))))))),
    h("p",{class:"muted small"},"Doanh thu tính theo giá niêm yết từng đêm của các đơn đang hiệu lực. Giá còn là số mẫu thì con số chỉ để tham khảo."));
}
function barChart(data,fmt,maxV,W=640){
  const H=220,pl=46,pr=8,pt=12,pb=28,iw=W-pl-pr,ih=H-pt-pb,max=maxV||Math.max(1,...data.map(d=>d.y))*1.1,bw=iw/Math.max(1,data.length),ns="http://www.w3.org/2000/svg";
  const E=(t,a)=>{const e=document.createElementNS(ns,t);for(const k in a)e.setAttribute(k,a[k]);return e};
  const svg=E("svg",{viewBox:`0 0 ${W} ${H}`,role:"img","aria-label":"Biểu đồ cột theo đêm, xem bảng số liệu bên dưới"}),wrap=h("div",{class:"chart"}),tip=h("div",{class:"tip",hidden:true});
  for(let i=0;i<=4;i++){const v=max*i/4,y=pt+ih-ih*i/4;svg.append(E("line",{x1:pl,x2:W-pr,y1:y,y2:y,stroke:i?"#e4e4e2":"#bdbdbb","stroke-width":1}));const t=E("text",{x:pl-6,y:y+4,"text-anchor":"end","font-size":11,fill:"#6f6f6f"});t.textContent=fmt(v);svg.append(t)}
  const step=Math.ceil(data.length/10);
  data.forEach((d,i)=>{const x=pl+i*bw,hgt=Math.max(0,ih*d.y/max),w=Math.max(2,bw-2),y=pt+ih-hgt,r=Math.min(4,w/2,hgt);
    const p=E("path",{d:hgt?`M${x+1},${pt+ih}V${y+r}Q${x+1},${y} ${x+1+r},${y}H${x+1+w-r}Q${x+1+w},${y} ${x+1+w},${y+r}V${pt+ih}Z`:"",fill:"#555"});svg.append(p);
    const hit=E("rect",{x,y:pt,width:bw,height:ih,fill:"transparent"});
    hit.onmouseenter=()=>{p.setAttribute("fill","#111");tip.hidden=false;tip.textContent=d.label;tip.style.left=((x+bw/2)/W*100)+"%";tip.style.top=(y/H*100)+"%"};
    hit.onmouseleave=()=>{p.setAttribute("fill","#555");tip.hidden=true};svg.append(hit);
    if(i%step==0){const t=E("text",{x:x+bw/2,y:H-8,"text-anchor":"middle","font-size":11,fill:"#6f6f6f"});t.textContent=dm(d.x);svg.append(t)}});
  wrap.append(svg,tip);return wrap;
}

/* ---------- Nhật ký ---------- */
function logPage(){
  const actors=["all",...new Set(D.activity.map(a=>a.actor))],L=D.activity.filter(a=>(S.logf=="all"||a.actor==S.logf)&&(!S.q||fold(a.text+" "+a.ref).includes(fold(S.q))));
  return h("div",{},h("div",{class:"bar-tools"},h("div",{class:"chips"},actors.map(a=>h("button",{class:"chip","aria-pressed":S.logf==a?"true":"false",onclick:()=>{S.logf=a;render()}},a=="all"?"Tất cả":a))),h("span",{class:"muted"},L.length+" mục")),
    h("div",{class:"card tbl"},L.length?h("table",{},h("thead",{},h("tr",{},["Thời gian","Người thực hiện","Nội dung"].map(x=>h("th",{},x)))),h("tbody",{},L.map(a=>{const b=bkById(a.ref),q=rqById(a.ref);return h("tr",{class:b||q?"click":"",onclick:()=>b?showB(b):q&&showR(q)},h("td",{style:"white-space:nowrap"},when(a.at)),h("td",{},whoTag(a.actor)),h("td",{},a.text))}))):h("div",{class:"empty"},"Chưa có hoạt động")));
}

/* ---------- Hộp thoại ---------- */
function openD(kind,title,sub,body,foot){
  const d=$("dlg");d.className=kind;foot=(foot||[]).filter(Boolean);
  d.replaceChildren(h("div",{class:"dw-hd"},h("div",{},h("h2",{},title),sub&&h("p",{},sub)),h("button",{class:"btn sm x",onclick:()=>d.close()},"Đóng")),h("div",{class:"dw-bd"},body),foot.length?h("div",{class:"dw-ft"},foot):null);
  if(!d.open)d.showModal();
}
const dlist=rows=>h("dl",{},rows.filter(r=>r[1]!=null&&r[1]!==""&&r[1]!==0).flatMap(r=>[h("dt",{},r[0]),h("dd",{},r[1])]));
function showB(b){
  b=bkById(b.booking_id)||b;const s=b.status_code,hist=D.activity.filter(a=>a.ref==b.booking_id),rq=D.requests.filter(r=>r.booking_id==b.booking_id);
  openD("drawer",`${b.booking_id} · ${b.customer_name}`,`${b.room_name} · ${dm(b.check_in)} → ${dm(b.check_out)} (${b.nights} đêm)`,[
    h("div",{class:"sec"},h("div",{style:"display:flex;gap:8px;align-items:center;flex-wrap:wrap"},tag(s),!b.price_confirmed&&h("span",{class:"muted small"},"Giá tham khảo, chốt khi xác nhận"),h("span",{class:"muted small"},"Nguồn: "+srcTx(b.source)+(b.reschedule_count?` · đổi ngày ${b.reschedule_count} lần`:"")))),
    h("div",{class:"sec"},h("h3",{},"Lưu trú"),dlist([["Nhận phòng",`${wd(b.check_in)}, ${dmy(b.check_in)}`],["Trả phòng",`${wd(b.check_out)}, ${dmy(b.check_out)}`],["Phòng",b.room_name],["Số khách",b.guests],["Giờ đến dự kiến",b.arrival_time],["Phương tiện",b.vehicle],["Ghi chú",b.note],["Lý do hủy",b.cancel_reason]])),
    h("div",{class:"sec"},h("h3",{},"Khách"),dlist([["Họ tên",b.customer_name],["Số điện thoại",h("a",{href:"tel:"+b.customer_phone},b.customer_phone)]])),
    h("div",{class:"sec"},h("h3",{},"Thanh toán"),h("table",{class:"folio"},h("tbody",{},h("tr",{},h("td",{},`Tiền phòng ${b.nights} đêm`),h("td",{class:"num"},money(b.total))),
      b.payments.map(p=>h("tr",{},h("td",{},`Đã thu ${when(p.at)} · ${p.method}${p.note?" · "+p.note:""}`),h("td",{class:"num",style:"color:var(--ok)"},"−"+money(p.amount)))),
      h("tr",{class:"tot"},h("td",{},["cancelled","no_show"].includes(s)?"Đơn không còn hiệu lực":"Còn phải thu"),h("td",{class:"num "+(b.balance>0?"due":"")},["cancelled","no_show"].includes(s)?"—":money(b.balance)))))),
    rq.length?h("div",{class:"sec"},h("h3",{},"Yêu cầu liên quan"),rq.map(r=>h("p",{class:"small",style:"margin:4px 0"},h("b",{},r.request_id+" · "+r.topic+": "),r.question))):null,
    hist.length?h("div",{class:"sec"},h("h3",{},"Lịch sử"),h("ul",{class:"feed",style:"margin:0 -16px -14px"},hist.map(a=>h("li",{},whoTag(a.actor),h("div",{},a.text,h("time",{},when(a.at))))))):null],
    [s=="pending"&&h("button",{class:"btn gold",onclick:()=>confirmDlg(b)},"Xác nhận đơn"),
     ["pending","confirmed","checked_in"].includes(s)&&b.balance>0&&h("button",{class:s=="pending"?"btn":"btn gold",onclick:()=>payDlg(b)},"Thu tiền"),
     ["pending","confirmed"].includes(s)&&b.check_in<=D.today&&h("button",{class:"btn main",onclick:()=>checkinDlg(b)},"Nhận phòng"),
     s=="checked_in"&&h("button",{class:"btn main",onclick:()=>checkoutDlg(b)},"Trả phòng"),
     ["pending","confirmed","checked_in"].includes(s)&&h("button",{class:"btn",onclick:()=>editDlg(b)},"Sửa đơn"),
     !["pending","confirmed","checked_in"].includes(s)&&h("button",{class:"btn",onclick:()=>noteDlg(b)},"Sửa ghi chú"),
     ["pending","confirmed"].includes(s)&&h("button",{class:"btn",onclick:()=>noShowDlg(b)},"Không đến"),
     ["pending","confirmed"].includes(s)&&h("button",{class:"btn danger",onclick:()=>cancelDlg(b)},"Hủy đơn")]);
}
function confirmDlg(b){
  b=bkById(b.booking_id)||b;const tot=h("input",{type:"number",min:0,step:1000,value:b.total}),err=h("p",{class:"err"});
  openD("modal",`Xác nhận đơn · ${b.booking_id}`,`${b.customer_name} · ${b.room_name} · ${dm(b.check_in)} → ${dm(b.check_out)}`,
    [h("div",{class:"form"},h("label",{class:"w"},"Tổng tiền chốt (đ)",tot)),h("div",{class:"quote"+(b.price_confirmed?"":" bad")},b.price_confirmed?"Giá theo bảng giá đã xác nhận.":"Giá đang là số mẫu. Nhập tổng tiền thật với khách trước khi xác nhận."),err],
    [h("button",{class:"btn gold",onclick:async()=>{try{await post(`/crm/api/admin/bookings/${b.booking_id}/confirm`,{total:tot.value});toast(b.booking_id+" đã xác nhận");await load();showB(b)}catch(e){err.textContent=e.message}}},"Xác nhận đơn")]);
}
function payDlg(b){
  b=bkById(b.booking_id)||b;const amt=h("input",{type:"number",min:1,step:1000,value:b.balance>0?b.balance:""}),m=h("select",{},["Chuyển khoản","Tiền mặt"].map(x=>h("option",{},x))),note=h("input",{}),err=h("p",{class:"err"});
  openD("modal",`Thu tiền · ${b.booking_id}`,`${b.customer_name} · tổng ${money(b.total)} · đã thu ${money(b.paid_amount)} · còn ${money(b.balance)}`,
    [h("div",{class:"form"},h("label",{},"Số tiền",amt),h("label",{},"Hình thức",m),h("label",{class:"w"},"Ghi chú",note)),h("div",{class:"chips"},[["Cọc 50%",Math.round(b.total*.5/1000)*1000-b.paid_amount],["Toàn bộ còn lại",b.balance]].filter(x=>x[1]>0).map(([l,v])=>h("button",{class:"chip",type:"button",onclick:()=>amt.value=v},`${l}: ${money(v)}`))),err],
    [h("button",{class:"btn gold",onclick:async()=>{try{await post(`/crm/api/admin/bookings/${b.booking_id}/payment`,{amount:+amt.value,method:m.value,note:note.value});toast(`Đã thu ${money(+amt.value)} cho ${b.booking_id}`);await load();showB(b)}catch(e){err.textContent=e.message}}},"Ghi nhận thanh toán")]);
}
function checkinDlg(b){
  b=bkById(b.booking_id)||b;const err=h("p",{class:"err"}),warn=[b.status_code=="pending"&&"Đơn chưa được xác nhận.",b.balance>0&&`Khách còn phải thu ${money(b.balance)}.`,"Kiểm tra căn cước hoặc hộ chiếu của mọi khách để khai báo lưu trú."].filter(Boolean);
  openD("modal",`Nhận phòng · ${b.booking_id}`,`${b.customer_name} · ${b.room_name} · ${dm(b.check_in)} → ${dm(b.check_out)}`,[h("div",{class:"quote"},warn.map(w=>h("div",{},"• "+w))),err],
    [h("button",{class:"btn main",onclick:async()=>{try{await post(`/crm/api/admin/bookings/${b.booking_id}/checkin`);toast(`${b.booking_id} đã nhận phòng`);await load();showB(b)}catch(e){err.textContent=e.message}}},"Xác nhận nhận phòng"),b.balance>0&&h("button",{class:"btn",onclick:()=>payDlg(b)},"Thu tiền trước")]);
}
function checkoutDlg(b){
  b=bkById(b.booking_id)||b;const err=h("p",{class:"err"});
  openD("modal",`Trả phòng · ${b.booking_id}`,`${b.customer_name} · ${b.room_name}`,
    [h("div",{class:b.balance>0?"quote bad":"quote"},b.balance>0?`Khách còn phải thu ${money(b.balance)}. Nên thu đủ trước khi trả phòng.`:"Khách đã thanh toán đủ."),err],
    [b.balance>0&&h("button",{class:"btn gold",onclick:()=>payDlg(b)},"Thu "+money(b.balance)),
     h("button",{class:b.balance>0?"btn":"btn main",onclick:async()=>{try{await post(`/crm/api/admin/bookings/${b.booking_id}/checkout`);toast(`${b.booking_id} đã trả phòng`);await load();$("dlg").close()}catch(e){err.textContent=e.message}}},b.balance>0?"Vẫn trả phòng (ghi nợ)":"Xác nhận trả phòng")]);
}
function noShowDlg(b){openD("modal",`Không đến · ${b.booking_id}`,b.customer_name,[h("p",{style:"margin:0"},"Ghi nhận khách không đến? Phòng sẽ được trả lại lịch.")],[h("button",{class:"btn danger",onclick:()=>act(async()=>{await post(`/crm/api/admin/bookings/${b.booking_id}/noshow`);$("dlg").close()},"Đã ghi không đến")},"Ghi không đến")])}
function cancelDlg(b){const r=h("input",{placeholder:"Khách báo bận, đổi kế hoạch…"});openD("modal",`Hủy đơn · ${b.booking_id}`,`${b.customer_name} · ${b.room_name} · ${dm(b.check_in)} → ${dm(b.check_out)}`,[h("div",{class:"form"},h("label",{class:"w"},"Lý do hủy",r)),h("p",{class:"muted small",style:"margin:8px 0 0"},"Hoàn cọc theo chính sách do chủ nhà xử lý riêng.")],
  [h("button",{class:"btn danger",onclick:()=>act(async()=>{await post(`/crm/api/admin/bookings/${b.booking_id}/cancel`,{reason:r.value});$("dlg").close()},b.booking_id+" đã hủy")},"Hủy đơn")])}
function noteDlg(b){
  const t=h("textarea",{rows:4,style:"width:100%"},b.note||"");
  openD("modal",`Ghi chú · ${b.booking_id}`,b.customer_name,[t],[h("button",{class:"btn main",onclick:async()=>{await post("/crm/api/admin/bookings/"+b.booking_id,{note:t.value});await load();showB(b)}},"Lưu")]);
}
function editDlg(b){
  b=bkById(b.booking_id)||b;const f={},F=(id,label,el,w)=>{f[id]=el;return h("label",{class:w?"w":""},label,el)},inh=b.status_code=="checked_in",err=h("p",{class:"err"});
  const sel=h("select",{disabled:inh},D.rooms.map(r=>h("option",{value:r.id,selected:r.id==b.room_id},r.name)));
  openD("modal",`Sửa đơn · ${b.booking_id}`,"Đổi phòng hoặc ngày thì giá tính lại theo bảng giá.",
    [h("div",{class:"form"},F("room","Phòng",sel,true),F("check_in","Nhận phòng",h("input",{type:"date",value:b.check_in,disabled:inh})),F("check_out","Trả phòng",h("input",{type:"date",value:b.check_out,disabled:inh})),F("guests","Số khách",h("input",{type:"number",min:1,value:b.guests})),F("arrival_time","Giờ đến",h("input",{value:b.arrival_time||"",placeholder:"15:00"})),F("vehicle","Phương tiện",h("input",{value:b.vehicle||"",placeholder:"Xe máy / ô tô"})),F("note","Ghi chú",h("input",{value:b.note||""}),true)),err],
    [h("button",{class:"btn gold",onclick:async()=>{const p=Object.fromEntries(Object.entries(f).filter(([k,e])=>!e.disabled).map(([k,e])=>[k,e.value]));try{await post("/crm/api/admin/bookings/"+b.booking_id,p);toast("Đã cập nhật đơn");await load();showB(b)}catch(e){err.textContent=e.message}}},"Lưu thay đổi")]);
}
function bookDlg(pre={}){
  const f={},F=(id,label,el,w)=>{f[id]=el;return h("label",{class:w?"w":""},label,el)};
  const sel=h("select",{},D.rooms.map(r=>h("option",{value:r.id,selected:(pre.room||D.rooms[0].id)==r.id},`${r.name} · tối đa ${r.max_guests}`)));
  const ci=h("input",{type:"date",min:D.today,value:pre.check_in||D.today}),co=h("input",{type:"date",min:addD(D.today,1),value:pre.check_out||addD(pre.check_in||D.today,1)});
  const q=h("div",{class:"quote"},"Đang kiểm tra phòng trống…"),err=h("p",{class:"err"});
  const body=h("div",{class:"form"},F("room","Phòng",sel,true),F("check_in","Ngày đến",ci),F("check_out","Ngày đi",co),F("guests","Số khách",h("input",{type:"number",min:1,value:2})),F("arrival_time","Giờ đến dự kiến",h("input",{type:"time"})),
    F("customer_name","Họ tên khách",h("input",{value:pre.customer_name||""})),F("customer_phone","Số điện thoại",h("input",{type:"tel",value:pre.customer_phone||""})),F("vehicle","Phương tiện",h("input",{placeholder:"Xe máy / ô tô"})),F("note","Ghi chú",h("input",{placeholder:"Yêu cầu riêng"}),true));
  let tm;const quote=()=>{clearTimeout(tm);tm=setTimeout(async()=>{if(co.value<=ci.value){q.className="quote bad";q.textContent="Ngày đi phải sau ngày đến";return}
    const r=await call(`/crm/api/availability?check_in=${ci.value}&check_out=${co.value}&room=${sel.value}`),d=await r.json().catch(()=>({}));
    if(!r.ok){q.className="quote bad";q.textContent=d.error?.message||"Không kiểm tra được";return}
    const x=d.results[0];q.className="quote"+(x.available?"":" bad");q.replaceChildren(h("b",{},x.available?`Còn trống · ${money(x.total)} cho ${d.nights} đêm${x.price_confirmed?"":" (giá tham khảo)"}`:`${x.room_name} không trống các đêm ${x.busy_nights.map(dm).join(", ")}`),
      h("div",{class:"small"},x.nights.map(n=>`${wd(n.night)} ${dm(n.night)}: ${money(n.price)}`).join(" · ")),d.alternatives?.length?h("div",{class:"small"},"Phòng khác còn trống: "+d.alternatives.map(a=>a.room_name).join(", ")):null)},250)};
  ci.addEventListener("change",()=>{if(co.value<=ci.value)co.value=addD(ci.value,1)});for(const el of [sel,ci,co])el.addEventListener("change",quote);
  openD("modal","Tạo đơn tại quầy","Đơn tạo ở đây là Đã xác nhận",[body,q,err],
    [h("button",{class:"btn gold",onclick:async()=>{const p=Object.fromEntries(Object.entries(f).map(([k,e])=>[k,e.value]));if(!p.arrival_time)delete p.arrival_time;
      try{const d=await post("/crm/api/admin/bookings",p);toast(`Đã tạo đơn ${d.booking_id}`);await load();showB({booking_id:d.booking_id})}catch(e){err.textContent=e.message}}},"Tạo đơn")]);
  quote();
}

$("login").querySelector("form").onsubmit=async e=>{e.preventDefault();$("err").textContent="";const r=await fetch("/api/admin/login",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({password:$("k").value})});if(!r.ok){const d=await r.json().catch(()=>({}));$("err").textContent=d.message||"Sai mật khẩu";return}$("k").value="";load()};
$("gs").onsubmit=e=>{e.preventDefault();S.q=$("gq").value.trim();S.bf="all";const b=bkById(S.q.toUpperCase());go("bk");if(b)showB(b)};
$("newB").onclick=()=>bookDlg();
$("logout").onclick=async()=>{await fetch("/api/admin/logout",{method:"POST"});location.reload()};
$("reset").onclick=async()=>{if(confirm("Xóa mọi đơn test và đưa về dữ liệu mẫu?")){await post("/crm/api/admin/reset");seen=null;await load();toast("Đã đưa về dữ liệu mẫu")}};
load();setInterval(()=>{if(!$("dlg").open&&$("app").hidden===false)load()},5000);

document.addEventListener("click",e=>{const t=e.target.closest("[data-go],[data-saveroom],[data-saveset]");if(!t)return;e.preventDefault();
  if(t.dataset.go)go(t.dataset.go);else if(t.dataset.saveroom)saveRoom(t.dataset.saveroom);else saveSet()});
