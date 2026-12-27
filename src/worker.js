const CORS_HEADERS = {
  "Access-Control-Allow-Origin": "https://matveykyk.github.io",
  "Access-Control-Allow-Methods": "GET,POST,PUT,PATCH,DELETE,OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, X-Telegram-Init-Data, Authorization",
  "Content-Type": "application/json; charset=utf-8"
};

function json(data, status = 200) {
  return new Response(JSON.stringify(data), { status, headers: CORS_HEADERS });
}
function constantTimeEqual(a, b) {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}
async function sha256(value) {
  const bytes = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return [...new Uint8Array(bytes)].map(b => b.toString(16).padStart(2, "0")).join("");
}
function clean(value, max = 1200) {
  return String(value ?? "").trim().slice(0, max);
}
async function telegramUser(request, env) {
  const initData = request.headers.get("X-Telegram-Init-Data") || "";
  if (!initData || !env.BOT_TOKEN) return null;
  const params = new URLSearchParams(initData);
  const hash = params.get("hash");
  if (!hash) return null;
  params.delete("hash");
  params.delete("signature");
  const check = [...params.entries()].sort(([a],[b]) => a.localeCompare(b)).map(([k,v]) => k + "=" + v).join("\n");
  const enc = new TextEncoder();
  const secretKey = await crypto.subtle.importKey("raw", enc.encode("WebAppData"), {name:"HMAC",hash:"SHA-256"}, false, ["sign"]);
  const secret = await crypto.subtle.sign("HMAC", secretKey, enc.encode(env.BOT_TOKEN));
  const key = await crypto.subtle.importKey("raw", secret, {name:"HMAC",hash:"SHA-256"}, false, ["sign"]);
  const digest = [...new Uint8Array(await crypto.subtle.sign("HMAC", key, enc.encode(check)))].map(b=>b.toString(16).padStart(2,"0")).join("");
  if (!constantTimeEqual(digest, hash)) return null;
  const authDate = Number(params.get("auth_date") || 0);
  if (!authDate || Date.now()/1000 - authDate > 86400 || authDate - Date.now()/1000 > 300) return null;
  try {
    const user = JSON.parse(params.get("user") || "{}");
    return user.id ? user : null;
  } catch { return null; }
}
function isAdmin(user, env) {
  return !!user && (env.ADMIN_IDS || "").split(",").map(x=>x.trim()).includes(String(user.id));
}
async function passwordHash(password, saltHex) {
  const enc = new TextEncoder();
  const salt = Uint8Array.from(saltHex.match(/.{2}/g), x => parseInt(x, 16));
  const key = await crypto.subtle.importKey("raw", enc.encode(password), "PBKDF2", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits({name:"PBKDF2",hash:"SHA-256",salt,iterations:210000}, key, 256);
  return [...new Uint8Array(bits)].map(b => b.toString(16).padStart(2,"0")).join("");
}
function randomHex(bytes = 32) {
  return [...crypto.getRandomValues(new Uint8Array(bytes))].map(b => b.toString(16).padStart(2,"0")).join("");
}
async function createWebSession(userId, env) {
  const token = randomHex(32), tokenHash = await sha256(token), now = Date.now();
  await env.DB.prepare("INSERT INTO web_sessions (token_hash,user_id,created_at,expires_at) VALUES (?,?,?,?)")
    .bind(tokenHash,userId,now,now+30*86400000).run();
  return token;
}
async function webUser(request, env) {
  const auth = request.headers.get("Authorization") || "";
  const match = auth.match(/^Bearer ([a-f0-9]{64})$/i);
  if (!match) return null;
  const tokenHash = await sha256(match[1]);
  const row = await env.DB.prepare("SELECT u.id,u.email,u.display_name FROM web_sessions s JOIN web_users u ON u.id=s.user_id WHERE s.token_hash=? AND s.revoked_at IS NULL AND s.expires_at>? AND u.status='active'")
    .bind(tokenHash,Date.now()).first();
  return row ? {id:"web:"+row.id, first_name:row.display_name, email:row.email, auth_type:"web"} : null;
}
async function requireUser(request, env) {
  return (await telegramUser(request, env)) || (await webUser(request, env));
}
export default {
  async fetch(request, env) {
    if (request.method === "OPTIONS") return new Response(null, {headers:CORS_HEADERS});
    const url = new URL(request.url);
    const path = url.pathname.replace(/\/$/, "") || "/";
    try {
      if (path === "/api/auth/register" && request.method === "POST") {
        const body = await request.json();
        const email = clean(body.email,254).toLowerCase();
        const displayName = clean(body.display_name,60);
        const password = String(body.password || "");
        if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || password.length < 10 || password.length > 128 || !displayName) {
          return json({ok:false,error:"Укажите имя, корректную почту и пароль длиной от 10 до 128 символов."},400);
        }
        const id = crypto.randomUUID(), salt = randomHex(16), digest = await passwordHash(password,salt);
        try {
          await env.DB.prepare("INSERT INTO web_users (id,email,display_name,password_salt,password_hash,created_at) VALUES (?,?,?,?,?,?)")
            .bind(id,email,displayName,salt,digest,Date.now()).run();
        } catch {
          return json({ok:false,error:"Аккаунт с такой почтой уже существует."},409);
        }
        const token = await createWebSession(id,env);
        return json({ok:true,token,user:{id:"web:"+id,email,display_name:displayName,email_verified:false}},201);
      }
      if (path === "/api/auth/login" && request.method === "POST") {
        const body = await request.json();
        const email = clean(body.email,254).toLowerCase(), password = String(body.password || "");
        const row = await env.DB.prepare("SELECT id,email,display_name,password_salt,password_hash FROM web_users WHERE email=?").bind(email).first();
        if (!row || password.length > 128 || !constantTimeEqual(await passwordHash(password,row.password_salt),row.password_hash)) {
          return json({ok:false,error:"Неверная почта или пароль."},401);
        }
        const token = await createWebSession(row.id,env);
        return json({ok:true,token,user:{id:"web:"+row.id,email:row.email,display_name:row.display_name,email_verified:false}});
      }
      if (path === "/api/auth/logout" && request.method === "POST") {
        const auth = request.headers.get("Authorization") || "";
        const match = auth.match(/^Bearer ([a-f0-9]{64})$/i);
        if (match) await env.DB.prepare("UPDATE web_sessions SET revoked_at=? WHERE token_hash=?").bind(Date.now(),await sha256(match[1])).run();
        return json({ok:true});
      }
      if (path === "/api/health") return json({ok:true,service:"otiva-api",version:1});
      if (path === "/api/listings" && request.method === "GET") {
        const q = clean(url.searchParams.get("q"),100), category = clean(url.searchParams.get("category"),60);
        const city = clean(url.searchParams.get("city"),80), maxPrice = Number(url.searchParams.get("maxPrice") || 0);
        const status = "active";
        let sql = "SELECT id,title,category,price,city,description,photo,seller_name,created_at FROM listings WHERE status = ?";
        const args = [status];
        if (q) { sql += " AND (title LIKE ? OR description LIKE ?)"; args.push("%"+q+"%","%"+q+"%"); }
        if (category && category !== "Все") { sql += " AND category = ?"; args.push(category); }
        if (city) { sql += " AND city LIKE ?"; args.push("%"+city+"%"); }
        if (maxPrice > 0) { sql += " AND price <= ?"; args.push(maxPrice); }
        sql += " ORDER BY created_at DESC LIMIT 100";
        const {results=[]} = await env.DB.prepare(sql).bind(...args).all();
        return json({ok:true,listings:results});
      }
      if (path === "/api/listings" && request.method === "POST") {
        const user = await requireUser(request,env);
        if (!user) return json({ok:false,error:"Откройте приложение через Telegram для публикации."},401);
        const body = await request.json();
        const title=clean(body.title,90), category=clean(body.category,60), city=clean(body.city,80);
        const description=clean(body.description,1200), contact=clean(body.contact,120), photo=clean(body.photo,1000);
        const price=Number(body.price);
        if (!title || !category || !city || !description || !Number.isFinite(price) || price < 0) return json({ok:false,error:"Проверьте обязательные поля объявления."},400);
        const result = await env.DB.prepare("INSERT INTO listings (telegram_user_id,title,category,price,city,description,photo,contact,seller_name,status,created_at) VALUES (?,?,?,?,?,?,?,?,?,'pending',?)")
          .bind(String(user.id),title,category,price,city,description,photo,contact,String(user.username ? "@"+user.username : [user.first_name,user.last_name].filter(Boolean).join(" ")), Date.now()).run();
        return json({ok:true,id:result.meta.last_row_id,status:"pending",message:"Объявление отправлено на модерацию."},201);
      }
      if (path.startsWith("/api/listings/") && request.method === "PATCH") {
        const user=await requireUser(request,env); if(!user)return json({ok:false,error:"Откройте приложение через Telegram."},401);
        const id=Number(path.split("/")[3]), body=await request.json();
        const current=await env.DB.prepare("SELECT id,status FROM listings WHERE id=? AND telegram_user_id=?").bind(id,String(user.id)).first();
        if(!current)return json({ok:false,error:"Объявление не найдено"},404);
        if(current.status!=="rejected")return json({ok:false,error:"Исправлять можно только возвращённое объявление."},409);
        const title=clean(body.title,90),category=clean(body.category,60),city=clean(body.city,80),description=clean(body.description,1200),contact=clean(body.contact,120),photo=clean(body.photo,1000),price=Number(body.price);
        if(!title||!category||!city||!description||!Number.isFinite(price)||price<0)return json({ok:false,error:"Проверьте обязательные поля объявления."},400);
        await env.DB.prepare("UPDATE listings SET title=?,category=?,price=?,city=?,description=?,photo=?,contact=?,status='pending',moderation_reason='',moderated_at=NULL,moderated_by=NULL,created_at=? WHERE id=? AND telegram_user_id=?").bind(title,category,price,city,description,photo,contact,Date.now(),id,String(user.id)).run();
        return json({ok:true,status:"pending",message:"Исправленное объявление отправлено на повторную модерацию."});
      }
      if (path.startsWith("/api/listings/") && path.endsWith("/contact") && request.method === "GET") {
        const user=await requireUser(request,env); if(!user)return json({ok:false,error:"Telegram auth required"},401);
        const id=Number(path.split("/")[3]);
        const listing=await env.DB.prepare("SELECT contact FROM listings WHERE id=? AND status='active'").bind(id).first();
        if(!listing)return json({ok:false,error:"Объявление не найдено"},404);
        return json({ok:true,contact:listing.contact});
      }
      if (path === "/api/deals" && request.method === "POST") {
        const user=await requireUser(request,env); if(!user)return json({ok:false,error:"Telegram auth required"},401);
        const body=await request.json(), listingId=Number(body.listing_id);
        const listing=await env.DB.prepare("SELECT telegram_user_id FROM listings WHERE id=? AND status='active'").bind(listingId).first();
        if(!listing)return json({ok:false,error:"Объявление не найдено"},404);
        if(String(listing.telegram_user_id)===String(user.id))return json({ok:false,error:"Нельзя создать сделку со своим объявлением"},400);
        const code=String(crypto.getRandomValues(new Uint32Array(1))[0] % 100000000).padStart(8,"0");
        const hash=await sha256(code), now=Date.now(), expires=now+86400000;
        const result=await env.DB.prepare("INSERT INTO deals (listing_id,buyer_telegram_id,seller_telegram_id,code_hash,status,created_at,expires_at) VALUES (?,?,?,?,'waiting',?,?)").bind(listingId,String(user.id),String(listing.telegram_user_id),hash,now,expires).run();
        return json({ok:true,deal_id:result.meta.last_row_id,confirmation_code:code,expires_at:expires,message:"Передайте код продавцу лично после встречи. Не отправляйте его заранее."},201);
      }
      if (path === "/api/deals/confirm" && request.method === "POST") {
        const user=await requireUser(request,env); if(!user)return json({ok:false,error:"Telegram auth required"},401);
        const body=await request.json(), dealId=Number(body.deal_id), code=clean(body.code,8);
        if(!/^\d{8}$/.test(code))return json({ok:false,error:"Неверный код"},400);
        const deal=await env.DB.prepare("SELECT * FROM deals WHERE id=? AND status='waiting'").bind(dealId).first();
        if(!deal||String(deal.seller_telegram_id)!==String(user.id)||deal.expires_at<Date.now()||!constantTimeEqual(await sha256(code),deal.code_hash))return json({ok:false,error:"Код недействителен или срок его действия истёк"},400);
        await env.DB.prepare("UPDATE deals SET status='confirmed',confirmed_at=? WHERE id=? AND status='waiting'").bind(Date.now(),dealId).run();
        return json({ok:true,message:"Сделка подтверждена. Теперь можно оставить отзыв."});
      }
      if (path === "/api/reviews" && request.method === "POST") {
        const user=await requireUser(request,env); if(!user)return json({ok:false,error:"Telegram auth required"},401);
        const body=await request.json(), dealId=Number(body.deal_id), rating=Number(body.rating), comment=clean(body.comment,600);
        if(!Number.isInteger(rating)||rating<1||rating>5)return json({ok:false,error:"Оценка должна быть от 1 до 5"},400);
        const deal=await env.DB.prepare("SELECT * FROM deals WHERE id=? AND status='confirmed'").bind(dealId).first();
        if(!deal)return json({ok:false,error:"Отзыв доступен только после подтверждённой встречи"},403);
        const author=String(user.id), buyer=String(deal.buyer_telegram_id), seller=String(deal.seller_telegram_id);
        const target=author===buyer?seller:author===seller?buyer:null;
        if(!target)return json({ok:false,error:"Вы не участник этой сделки"},403);
        try {
          await env.DB.prepare("INSERT INTO reviews (deal_id,author_telegram_id,target_telegram_id,rating,comment,created_at) VALUES (?,?,?,?,?,?)").bind(dealId,author,target,rating,comment,Date.now()).run();
        } catch { return json({ok:false,error:"Вы уже оставили отзыв по этой сделке"},409); }
        return json({ok:true},201);
      }
      if (path.startsWith("/api/listings/") && path.endsWith("/reviews") && request.method === "GET") {
        const id=Number(path.split("/")[3]);
        const listing=await env.DB.prepare("SELECT telegram_user_id FROM listings WHERE id=? AND status='active'").bind(id).first();
        if(!listing)return json({ok:false,error:"Объявление не найдено"},404);
        const {results=[]}=await env.DB.prepare("SELECT rating,comment,created_at FROM reviews WHERE target_telegram_id=? ORDER BY created_at DESC LIMIT 50").bind(String(listing.telegram_user_id)).all();
        const avg=results.length?results.reduce((s,x)=>s+x.rating,0)/results.length:0;
        return json({ok:true,average:Number(avg.toFixed(2)),count:results.length,reviews:results});
      }
      if (path === "/api/me" && request.method === "GET") {
        const user=await requireUser(request,env); if(!user)return json({ok:false,error:"Telegram auth required"},401);
        const {results=[]}=await env.DB.prepare("SELECT id,title,category,price,city,description,photo,contact,status,moderation_reason,created_at FROM listings WHERE telegram_user_id=? ORDER BY created_at DESC LIMIT 100").bind(String(user.id)).all();
        return json({ok:true,user:{id:user.id,first_name:user.first_name,last_name:user.last_name,username:user.username,email:user.email,auth_type:user.auth_type||"telegram"},listings:results});
      }
      if (path === "/api/favorites" && request.method === "GET") {
        const user=await requireUser(request,env); if(!user)return json({ok:false,error:"Telegram auth required"},401);
        const {results=[]}=await env.DB.prepare("SELECT l.id,l.title,l.category,l.price,l.city,l.description,l.photo,l.seller_name,l.created_at FROM favorites f JOIN listings l ON l.id=f.listing_id WHERE f.telegram_user_id=? AND l.status='active' ORDER BY f.created_at DESC").bind(String(user.id)).all();
        return json({ok:true,listings:results});
      }
      if (path === "/api/favorites" && request.method === "PUT") {
        const user=await requireUser(request,env); if(!user)return json({ok:false,error:"Telegram auth required"},401);
        const body=await request.json(), id=Number(body.listing_id);
        if(!Number.isInteger(id)||id<1)return json({ok:false,error:"Некорректное объявление"},400);
        await env.DB.prepare("INSERT OR IGNORE INTO favorites (telegram_user_id,listing_id,created_at) SELECT ?,id,? FROM listings WHERE id=? AND status='active'").bind(String(user.id),Date.now(),id).run();
        return json({ok:true});
      }
      if (path.startsWith("/api/favorites/") && request.method === "DELETE") {
        const user=await requireUser(request,env); if(!user)return json({ok:false,error:"Telegram auth required"},401);
        const id=Number(path.split("/").pop());
        await env.DB.prepare("DELETE FROM favorites WHERE telegram_user_id=? AND listing_id=?").bind(String(user.id),id).run();
        return json({ok:true});
      }
      if (path === "/api/reports" && request.method === "POST") {
        const user=await requireUser(request,env); if(!user)return json({ok:false,error:"Telegram auth required"},401);
        const body=await request.json(), listingId=Number(body.listing_id), reason=clean(body.reason,500);
        if(!listingId||!reason)return json({ok:false,error:"Укажите объявление и причину жалобы."},400);
        await env.DB.prepare("INSERT INTO reports (listing_id,telegram_user_id,reason,status,created_at) VALUES (?,?,?,'new',?)").bind(listingId,String(user.id),reason,Date.now()).run();
        return json({ok:true},201);
      }
      if (path === "/api/admin/reports" && request.method === "GET") {
        const user=await requireUser(request,env); if(!isAdmin(user,env))return json({ok:false,error:"Доступ запрещён"},403);
        const {results=[]}=await env.DB.prepare("SELECT r.id,r.listing_id,r.telegram_user_id,r.reason,r.status,r.created_at,l.title FROM reports r JOIN listings l ON l.id=r.listing_id WHERE r.status='new' ORDER BY r.created_at ASC LIMIT 100").all();
        return json({ok:true,reports:results});
      }
      if (path.startsWith("/api/admin/reports/") && request.method === "POST") {
        const user=await requireUser(request,env); if(!isAdmin(user,env))return json({ok:false,error:"Доступ запрещён"},403);
        const id=Number(path.split("/").pop()), body=await request.json(), status=body.status;
        if(!["reviewed","dismissed"].includes(status))return json({ok:false,error:"Недопустимый статус"},400);
        await env.DB.prepare("UPDATE reports SET status=? WHERE id=?").bind(status,id).run();
        return json({ok:true});
      }
      if (path === "/api/admin/listings" && request.method === "GET") {
        const user=await requireUser(request,env); if(!isAdmin(user,env))return json({ok:false,error:"Доступ запрещён"},403);
        const {results=[]}=await env.DB.prepare("SELECT * FROM listings WHERE status='pending' ORDER BY created_at ASC LIMIT 100").all();
        return json({ok:true,listings:results});
      }
      if (path.startsWith("/api/admin/listings/") && request.method === "POST") {
        const user=await requireUser(request,env); if(!isAdmin(user,env))return json({ok:false,error:"Доступ запрещён"},403);
        const id=Number(path.split("/").pop()), body=await request.json(), status=body.status;
        if(!["active","rejected","blocked"].includes(status))return json({ok:false,error:"Недопустимый статус"},400);
        const reason=clean(body.reason,700);
        if(status==="rejected" && reason.length<12)return json({ok:false,error:"Укажите понятную причину отказа (не менее 12 символов)."},400);
        await env.DB.prepare("UPDATE listings SET status=?,moderation_reason=?,moderated_at=?,moderated_by=? WHERE id=?").bind(status,status==="rejected"?reason:"",Date.now(),String(user.id),id).run();
        return json({ok:true});
      }
      if (path === "/") return env.ASSETS.fetch(request);
      return json({ok:false,error:"Not found"},404);
    } catch (error) {
      return json({ok:false,error:"Внутренняя ошибка сервера"},500);
    }
  }
};