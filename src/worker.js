const CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET,POST,PUT,DELETE,OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, X-Telegram-Init-Data",
  "Content-Type": "application/json; charset=utf-8"
};

function json(data, status = 200) {
  return new Response(JSON.stringify(data), { status, headers: CORS_HEADERS });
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
  if (digest.length !== hash.length || !crypto.subtle.timingSafeEqual) {
    if (digest !== hash) return null;
  } else if (!crypto.subtle.timingSafeEqual(enc.encode(digest), enc.encode(hash))) return null;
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
async function requireUser(request, env) {
  const user = await telegramUser(request, env);
  return user;
}
export default {
  async fetch(request, env) {
    if (request.method === "OPTIONS") return new Response(null, {headers:CORS_HEADERS});
    const url = new URL(request.url);
    const path = url.pathname.replace(/\/$/, "") || "/";
    try {
      if (path === "/api/health") return json({ok:true,service:"otiva-api",version:1});
      if (path === "/api/listings" && request.method === "GET") {
        const q = clean(url.searchParams.get("q"),100), category = clean(url.searchParams.get("category"),60);
        const city = clean(url.searchParams.get("city"),80), maxPrice = Number(url.searchParams.get("maxPrice") || 0);
        const status = "active";
        let sql = "SELECT id,title,category,price,city,description,photo,contact,seller_name,created_at FROM listings WHERE status = ?";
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
          .bind(String(user.id),title,category,price,city,description,photo,String(user.username ? "@"+user.username : [user.first_name,user.last_name].filter(Boolean).join(" ")), Date.now()).run();
        return json({ok:true,id:result.meta.last_row_id,status:"pending",message:"Объявление отправлено на модерацию."},201);
      }
      if (path === "/api/me" && request.method === "GET") {
        const user=await requireUser(request,env); if(!user)return json({ok:false,error:"Telegram auth required"},401);
        const {results=[]}=await env.DB.prepare("SELECT id,title,category,price,city,status,created_at FROM listings WHERE telegram_user_id=? ORDER BY created_at DESC LIMIT 100").bind(String(user.id)).all();
        return json({ok:true,user:{id:user.id,first_name:user.first_name,last_name:user.last_name,username:user.username},listings:results});
      }
      if (path === "/api/favorites" && request.method === "GET") {
        const user=await requireUser(request,env); if(!user)return json({ok:false,error:"Telegram auth required"},401);
        const {results=[]}=await env.DB.prepare("SELECT l.id,l.title,l.category,l.price,l.city,l.description,l.photo,l.contact,l.seller_name,l.created_at FROM favorites f JOIN listings l ON l.id=f.listing_id WHERE f.telegram_user_id=? AND l.status='active' ORDER BY f.created_at DESC").bind(String(user.id)).all();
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
        await env.DB.prepare("UPDATE listings SET status=?,moderated_at=?,moderated_by=? WHERE id=?").bind(status,Date.now(),String(user.id),id).run();
        return json({ok:true});
      }
      if (path === "/") return env.ASSETS.fetch(request);
      return json({ok:false,error:"Not found"},404);
    } catch (error) {
      return json({ok:false,error:"Внутренняя ошибка сервера"},500);
    }
  }
};