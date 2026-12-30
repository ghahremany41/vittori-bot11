require('dotenv').config();
const { Telegraf, Markup } = require('telegraf');
const Database = require('better-sqlite3');
const https = require('https');
const http = require('http');
// vittori-bot

const bot = new Telegraf(process.env.BOT_TOKEN, {
  handlerTimeout: 60000,
});
const ADMIN_ID = Number(process.env.ADMIN_ID);
let ADMIN_USERNAME = process.env.ADMIN_USERNAME || 'Amin_qh';
let CARD_NUMBER = process.env.CARD_NUMBER;
let CARD_OWNER = process.env.CARD_OWNER;
let CHANNEL_USERNAME = process.env.CHANNEL_USERNAME || 'fastXline';
let PANEL_URL = process.env.PANEL_URL;
let PANEL_USERNAME = process.env.PANEL_USERNAME;
let PANEL_PASSWORD = process.env.PANEL_PASSWORD;

// Panel API - Multi-panel support
// Per-panel token cache: { panelName: { token, expiry, detectedApiPath } }
const panelTokenCache = {};

function getPanelToken(panelName) {
  const creds = getPanelCredentials(panelName);
  console.log(`[PANEL:${panelName}] Creds: url=${creds.url}, user=${creds.username}, pass=${creds.password ? creds.password.substring(0,3)+'***' : 'EMPTY'}`);
  const baseUrl = creds.url.replace(/\/+$/, '');
  const hostname = new URL(baseUrl).hostname;
  const port = new URL(baseUrl).port || 443;

  // Initialize cache for this panel if not exists
  if (!panelTokenCache[panelName]) {
    panelTokenCache[panelName] = { token: null, expiry: 0, detectedApiPath: null };
  }
  const cache = panelTokenCache[panelName];

  return new Promise((resolve, reject) => {
    if (cache.token && Date.now() < cache.expiry) return resolve(cache.token);

    // Common API paths to try
    const apiPaths = cache.detectedApiPath
      ? [cache.detectedApiPath]  // Use cached path first
      : [
          '/api/admin/token',           // Standard 3x-ui
          '/dashboard/api/admin/token', // Marzban
          '/xui/api/admin/token',       // XUI
          '/api/v1/admin/token',        // API v1
          '/admin/api/token',           // Alternative
          '/panel/api/token',           // Panel
          '/v1/admin/token',            // V1
          '/api/token',                 // Generic
          '/api/v1/token',              // V1 token
          '/api/auth/login',            // Auth login
          '/login',                     // Simple login
        ];

    let pathIndex = 0;

    const tryPath = () => {
      if (pathIndex >= apiPaths.length) {
        return reject(new Error(`مسیر API برای پنل ${panelName} پیدا نشد. آدرس پنل را بررسی کنید.`));
      }

      const apiPath = apiPaths[pathIndex];
      // Always use form-urlencoded (most compatible with all panel types)
      const data = `grant_type=&username=${creds.username}&password=${encodeURIComponent(creds.password)}`;

      const options = {
        hostname: hostname,
        port: port,
        path: apiPath,
        method: 'POST',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded',
          'Accept': 'application/json',
          'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36',
        },
        rejectUnauthorized: false,
        timeout: 10000,
      };

      console.log(`[PANEL:${panelName}] Trying: https://${hostname}:${port}${apiPath}`);
      const req = https.request(options, (res) => {
        let body = '';
        res.on('data', c => body += c);
        res.on('end', () => {
          try {
            const j = JSON.parse(body);
            if (j.access_token) {
              cache.token = j.access_token;
              cache.expiry = Date.now() + 3300000;
              cache.detectedApiPath = apiPath; // Cache the working path
              console.log(`[PANEL:${panelName}] ✅ API path detected: ${apiPath}`);
              resolve(cache.token);
            } else {
              console.log(`[PANEL:${panelName}] ❌ ${apiPath}: no token - ${body.substring(0,100)}`);
              pathIndex++;
              tryPath();
            }
          } catch (e) {
            console.log(`[PANEL:${panelName}] ❌ ${apiPath}: parse error - ${body.substring(0,100)}`);
            pathIndex++;
            tryPath();
          }
        });
      });
      req.on('error', (e) => {
        console.log(`[PANEL:${panelName}] ❌ ${apiPath}: error - ${e.message}`);
        pathIndex++;
        tryPath();
      });
      req.on('timeout', () => {
        req.destroy();
        console.log(`[PANEL:${panelName}] ❌ ${apiPath}: timeout`);
        pathIndex++;
        tryPath();
      });
      req.write(data);
      req.end();
    };

    tryPath();
  });
}

function panelApi(panelName, method, apiPath, bodyData) {
  return new Promise((resolve, reject) => {
    getPanelToken(panelName).then(token => {
      const creds = getPanelCredentials(panelName);
      const baseUrl = creds.url.replace(/\/+$/, '');
      const hostname = new URL(baseUrl).hostname;
      const port = new URL(baseUrl).port || 443;

      const cache = panelTokenCache[panelName];

      // Build full API path
      let fullPath;
      if (cache.detectedApiPath) {
        // Extract base prefix from detected path (e.g., '/dashboard/api/admin/token' -> '/dashboard')
        const base = cache.detectedApiPath.replace('/api/admin/token', '');
        fullPath = base + '/api' + apiPath;
      } else {
        fullPath = '/api' + apiPath;
      }

      const options = {
        hostname: hostname,
        port: port,
        path: fullPath,
        method: method,
        headers: {
          'Authorization': 'Bearer ' + token,
          'Accept': 'application/json',
        },
        rejectUnauthorized: false,
      };
      if (bodyData) {
        options.headers['Content-Type'] = 'application/json';
      }
      options.timeout = 10000;
      const req = https.request(options, (res) => {
        let body = '';
        res.on('data', c => body += c);
        res.on('end', () => {
          try { resolve(JSON.parse(body)); }
          catch { resolve(body); }
        });
      });
      req.on('error', reject);
      req.on('timeout', () => { req.destroy(); reject(new Error('Timeout')); });
      if (bodyData) req.write(JSON.stringify(bodyData));
      req.end();
    }).catch(reject);
  });
}

// Fetch live user info from panel
async function fetchPanelUserInfo(panelName, panelUsername) {
  if (!panelUsername) return null;
  try {
    const data = await panelApi(panelName, 'GET', `/user/${panelUsername}`);
    if (data && data.username) return data;
  } catch (e) {}
  return null;
}

// === Auto-delivery function ===
async function autoDeliverOrder(orderId, ctx, opts = {}) {
  const order = db.prepare('SELECT * FROM orders WHERE id = ?').get(orderId);
  if (!order) return { ok: false, error: 'سفارش یافت نشد' };

  const panel = order.panel || 'pasarguard';
  const creds = getPanelCredentials(panel);
  const dataLimitBytes = order.plan_gb * 1024 * 1024 * 1024;
  const expireUnix = Math.floor(Date.now() / 1000) + order.validity * 86400;
  const panelUsername = `fastxline_${Math.floor(1000 + Math.random() * 9000)}`;

  let subUrl = null;

  try {
    // Discover group IDs for this panel
    const discoveredGroups = await discoverGroupIds(panel);

    // Build user payload
    // group_ids: use manual from DB, then discovered, then nothing (panel default)
    const userPayload = {
      username: panelUsername,
      data_limit: dataLimitBytes,
      expire: expireUnix,
      note: `Order #${orderId} | User: ${order.user_id}`,
    };

    // Manual group_ids take priority
    if (creds.groupIds && creds.groupIds.length > 0) {
      userPayload.group_ids = creds.groupIds;
      console.log(`[AUTO_DELIVER] Using manual group_ids for ${panel}:`, creds.groupIds);
    } else if (discoveredGroups.length > 0) {
      userPayload.group_ids = discoveredGroups;
      console.log(`[AUTO_DELIVER] Using discovered group_ids for ${panel}:`, discoveredGroups);
    } else {
      console.log(`[AUTO_DELIVER] No group_ids for ${panel} - panel will use defaults`);
    }

    const created = await panelApi(panel, 'POST', '/user', userPayload);

    if (!created || !created.username) {
      throw new Error('Panel user creation failed: ' + JSON.stringify(created));
    }

    subUrl = created.subscription_url.startsWith('http')
      ? created.subscription_url
      : 'https://' + new URL(creds.url).host + created.subscription_url;
  } catch (err) {
    console.error('Auto-deliver error:', err.message);
    if (!opts.quiet) {
      bot.telegram.sendMessage(ADMIN_ID,
        `❌ خطا در تحویل اتوماتیک سفارش #${orderId}\n${err.message}\n\nلطفاً دستی تحویل دهید.`,
        { parse_mode: 'Markdown' }
      ).catch(() => {});
    }
    return { ok: false, error: err.message };
  }

  // Generate QR via API
  const qrUrl = `https://api.qrserver.com/v1/create-qr-code/?size=400x400&data=${encodeURIComponent(subUrl)}`;

  // Save to DB (با ثبت زمان انقضا برای یادآوری/تمدید خودکار)
  db.prepare("UPDATE orders SET status = 'delivered', sub_link = ?, panel_username = ?, expires_at = ? WHERE id = ?")
    .run(subUrl, panelUsername, expireUnix, orderId);

  // Send to user
  const expireDate = new Date(expireUnix * 1000).toLocaleDateString('fa-IR');
  const msg =
    `✅ *سفارش شما تحویل داده شد!*\n\n` +
    `🔹 *سرویس:* ${escapeMarkdown(order.plan_name)}\n` +
    `🗜 *حجم:* ${order.plan_gb} گیگابایت\n` +
    `⏳ *مدت زمان:* ${order.validity} روز (تا ${expireDate})\n\n` +
    `🔗 *لینک اتصال:*\n\`${subUrl}\`\n\n` +
    `📱 برای اتصال از کلاینت‌های V2Ray استفاده کنید.`;

  const deliveryMarkup = Markup.inlineKeyboard([[b('سرویس‌های من 📦', 'my_services', 'myServices')]]);
  const buyerId = order.user_id;
  if (ctx && ctx.replyWithPhoto) {
    await ctx.replyWithPhoto(qrUrl, {
      caption: msg,
      parse_mode: 'Markdown',
      ...deliveryMarkup,
    });
  } else {
    // No buyer context (e.g. admin retry) — deliver straight to the buyer's chat
    await bot.telegram.sendPhoto(buyerId, qrUrl, {
      caption: msg,
      parse_mode: 'Markdown',
      ...deliveryMarkup,
    });
  }

  // Notify admin
  if (!opts.quiet) {
    const buyerTag = ctx && ctx.from ? `@${escapeMarkdown(ctx.from.username || 'ندارد')} (${ctx.from.id})` : `${buyerId}`;
    bot.telegram.sendMessage(ADMIN_ID,
      `✅ سفارش #${orderId} به صورت اتوماتیک تحویل داده شد\n` +
      `👤 ${buyerTag}\n` +
      `🔹 ${escapeMarkdown(order.plan_name)} | ${order.plan_gb}GB | ${order.validity} روز`,
      { parse_mode: 'Markdown' }
    ).catch(() => {});
  }

  return { ok: true, panelUsername };
}
// Per-panel group IDs cache: { panelName: groupIds[] }
const discoveredGroupIdsCache = {};
// Legacy global group_ids setting (مismatch جلوگیری از خطای JSON.stringify(undefined))
let discoveredGroupIds = [];

// === Safe group-id discovery (Marzban-aware) ===
// Marzban exposes groups via /api/groups, but that needs the "groups.read"
// permission which the bot's admin role ("administrator(حجمی)") does NOT have
// (returns 403 "Permission denied: groups.read"). The /api/inbounds endpoint
// only returns a flat list of inbound *names* (strings), NOT numeric group IDs.
// So we CANNOT derive group_ids from /api/inbounds — mapping [1..N] there is a
// bug that produces "Group not found".
//
// Instead we PROBE: create a throwaway user with group_ids:[candidate], keep it
// if it succeeds, delete it if it fails. This empirically finds the real IDs.
async function probeGroupIds(panelName, maxScan = 30) {
  try {
    const tokenData = await getPanelToken(panelName); // ensure a token exists
    if (!tokenData) return [];
  } catch (e) {
    console.log(`[GROUPS:${panelName}] No token for probe:`, e.message);
    return [];
  }

  const valid = [];
  for (let g = 1; g <= maxScan; g++) {
    const uname = `gprobe_${g}_${Math.floor(Math.random() * 1e6)}`;
    const expire = Math.floor(Date.now() / 1000) + 86400;
    let created = null;
    try {
      created = await panelApi(panelName, 'POST', '/user', {
        username: uname,
        data_limit: 1048576,
        expire,
        group_ids: [g],
      });
    } catch (e) { /* network/probe error — skip */ }

    if (created && created.username) {
      valid.push(g);
      // clean up the throwaway user
      try { await panelApi(panelName, 'DELETE', `/user/${uname}`); } catch (_) {}
    }
  }
  console.log(`[GROUPS:${panelName}] Probing found valid group_ids:`, valid);
  return valid;
}

async function discoverGroupIds(panelName) {
  // Check cache first
  if (discoveredGroupIdsCache[panelName]) {
    return discoveredGroupIdsCache[panelName];
  }

  // 1) Try real group endpoints (works only if the admin role has groups.read)
  const groupEndpoints = ['/groups', '/api/groups', '/api/admin/groups', '/xui/groups', '/panel/groups'];
  for (const endpoint of groupEndpoints) {
    try {
      const groups = await panelApi(panelName, 'GET', endpoint);
      if (Array.isArray(groups) && groups.length > 0) {
        const groupIds = groups
          .map(g => g.id || g.inbound_id || (typeof g === 'number' ? g : null))
          .filter(id => typeof id === 'number');
        if (groupIds.length > 0) {
          discoveredGroupIdsCache[panelName] = groupIds;
          console.log(`[GROUPS:${panelName}] Discovered from ${endpoint}:`, groupIds);
          return groupIds;
        }
      }
    } catch (e) {
      console.log(`[GROUPS:${panelName}] API ${endpoint} failed:`, e.message);
    }
  }

  // 2) /api/inbounds returns inbound *names* (strings) on Marzban — these are
  //    NOT group IDs. Do NOT map them to [1..N] (that breaks user creation).
  //    If we ever hit a panel that returns group objects here, use them:
  try {
    const inbounds = await panelApi(panelName, 'GET', '/api/inbounds');
    if (Array.isArray(inbounds) && inbounds.length > 0 && typeof inbounds[0] === 'object' && inbounds[0] !== null) {
      const ids = inbounds.map(g => g.id || g.inbound_id).filter(id => typeof id === 'number');
      if (ids.length > 0) {
        discoveredGroupIdsCache[panelName] = ids;
        console.log(`[GROUPS:${panelName}] Group IDs from /api/inbounds objects:`, ids);
        return ids;
      }
    }
  } catch (e) {
    console.log(`[GROUPS:${panelName}] /api/inbounds failed:`, e.message);
  }

  // 3) Probe to empirically find valid group_ids (Marzban-safe).
  //    We ALWAYS probe first (it's cheap and authoritative) so a stale/wrong
  //    manual group_ids in the DB can never cause "Group not found".
  const probed = await probeGroupIds(panelName);
  if (probed.length > 0) {
    discoveredGroupIdsCache[panelName] = probed;
    // Persist so we don't re-probe (and create throwaway users) on every restart.
    if (panelName) {
      try { db.prepare('UPDATE panels SET group_ids = ? WHERE name = ?').run(JSON.stringify(probed), panelName); } catch (_) {}
    }
    return probed;
  }

  // 4) Probe failed → fall back to manual group_ids from DB (if any).
  const creds = getPanelCredentials(panelName);
  if (creds.groupIds && creds.groupIds.length > 0) {
    console.log(`[GROUPS:${panelName}] Probe failed; using manual group_ids from DB:`, creds.groupIds);
    discoveredGroupIdsCache[panelName] = creds.groupIds;
    return creds.groupIds;
  }

  // 5) Nothing discoverable and nothing manual → return empty (panel default).
  console.log(`[GROUPS:${panelName}] No groups discovered and no manual group_ids set`);
  discoveredGroupIdsCache[panelName] = [];
  return [];
}

const fs = require('fs');
const path = require('path');

// Database path with fallback
const dbPath = process.env.DB_PATH || '/data/bot.db';
const dbDir = path.dirname(dbPath);

if (!fs.existsSync(dbDir)) {
  fs.mkdirSync(dbDir, { recursive: true });
}

function sleepSync(ms) {
  try { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms); } catch (_) {}
}

let db;
let dbRecoveredFresh = false;
let openErr = null;
// Retry: an upload/rename in flight can make the file briefly unreadable.
for (let i = 0; i < 6; i++) {
  try {
    db = new Database(dbPath);
    // redeploy trigger
    db.pragma('journal_mode = WAL');
    openErr = null;
    break;
  } catch (e) { openErr = e; sleepSync(3000); }
}
if (openErr) {
  // Still failing: PROVE corruption (read-only integrity check) before
  // quarantining, so a transient partial file is never mistaken for a
  // corrupt database.
  let provenCorrupt = true;
  try {
    const ro = new Database(dbPath, { readonly: true });
    const res = ro.pragma('integrity_check', { simple: true });
    ro.close();
    if (res === 'ok') provenCorrupt = false;
  } catch (_) { /* stays true */ }
  if (!provenCorrupt) throw openErr; // readable: fail loudly, do NOT quarantine
  // Unreadable/corrupt database file: quarantine it aside
  // (never delete) and boot a fresh DB so the bot stays up for restore.
  console.error('[DB] database proven corrupt, quarantining:', openErr.message);
  try {
    fs.renameSync(dbPath, dbPath + '.corrupt-' + Date.now());
    try { fs.unlinkSync(dbPath + '-wal'); } catch (_) {}
    try { fs.unlinkSync(dbPath + '-shm'); } catch (_) {}
  } catch (_) {}
  db = new Database(dbPath);
  db.pragma('journal_mode = WAL');
  dbRecoveredFresh = true;
}

db.exec(`
  CREATE TABLE IF NOT EXISTS users (
    id INTEGER PRIMARY KEY,
    user_id INTEGER UNIQUE,
    username TEXT,
    first_name TEXT,
    wallet INTEGER DEFAULT 0,
    banned INTEGER DEFAULT 0,
    referred_by INTEGER,
    used_free_test INTEGER DEFAULT 0,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
  );

  CREATE TABLE IF NOT EXISTS orders (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER,
    plan_name TEXT,
    plan_gb INTEGER,
    validity INTEGER,
    price INTEGER,
    status TEXT DEFAULT 'pending',
    panel TEXT DEFAULT 'pasarguard',
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (user_id) REFERENCES users(user_id)
  );

  CREATE TABLE IF NOT EXISTS charges (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER,
    amount INTEGER,
    status TEXT DEFAULT 'pending',
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (user_id) REFERENCES users(user_id)
  );

  CREATE TABLE IF NOT EXISTS plans (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    gb INTEGER NOT NULL,
    validity INTEGER NOT NULL,
    price INTEGER NOT NULL,
    active INTEGER DEFAULT 1,
    panel TEXT DEFAULT 'pasarguard',
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
  );

  CREATE TABLE IF NOT EXISTS free_trials (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    qr_file_id TEXT,
    sub_link TEXT NOT NULL,
    active INTEGER DEFAULT 1,
    claimed_by INTEGER,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
  );

  -- تست رایگان: هر کاربر فقط یک بار به ازای هر پنل
  CREATE TABLE IF NOT EXISTS free_test_claims (
    user_id INTEGER NOT NULL,
    panel TEXT NOT NULL,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (user_id, panel)
  );

  CREATE TABLE IF NOT EXISTS panels (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL UNIQUE,
    display_name TEXT NOT NULL,
    description TEXT,
    active INTEGER DEFAULT 1,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
  );

  CREATE TABLE IF NOT EXISTS settings (
    key TEXT PRIMARY KEY,
    value TEXT
  );

  CREATE TABLE IF NOT EXISTS discount_codes (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    code TEXT NOT NULL UNIQUE,
    percent INTEGER NOT NULL,
    max_uses INTEGER DEFAULT -1,
    used_count INTEGER DEFAULT 0,
    active INTEGER DEFAULT 1,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
  );
`);

// Default plans removed - only add via admin panel

try {
  db.exec(`ALTER TABLE users ADD COLUMN referred_by INTEGER`);
} catch (_) {}

try {
  db.exec(`ALTER TABLE users ADD COLUMN banned INTEGER DEFAULT 0`);
} catch (_) {}

try {
  db.exec(`ALTER TABLE users ADD COLUMN ban_reason TEXT`);
} catch (_) {}

try {
  db.exec(`ALTER TABLE users ADD COLUMN used_free_test INTEGER DEFAULT 0`);
} catch (_) {}

try {
  db.exec(`ALTER TABLE free_trials ADD COLUMN claimed_by INTEGER`);
} catch (_) {}

try {
  db.exec(`ALTER TABLE free_trials ADD COLUMN panel TEXT`);
} catch (_) {}

try {
  db.exec(`ALTER TABLE free_trials ADD COLUMN panel_username TEXT`);
} catch (_) {}

// زمان ادعای تست رایگان — برای گزارش روزانه
try {
  db.exec(`ALTER TABLE free_trials ADD COLUMN claimed_at DATETIME`);
} catch (_) {}

// انقضای سفارش — برای یادآوری و تمدید خودکار
try { db.exec(`ALTER TABLE orders ADD COLUMN expires_at INTEGER`); } catch (_) {}
try { db.exec(`ALTER TABLE orders ADD COLUMN reminded_at INTEGER`); } catch (_) {}
try { db.exec(`ALTER TABLE orders ADD COLUMN auto_renewed_at INTEGER`); } catch (_) {}

// تایید خودکار شارژ از طریق پیامک بانکی — pay_amount = مبلغ منحصربفرد قابل پرداخت
try { db.exec(`ALTER TABLE charges ADD COLUMN pay_amount INTEGER`); } catch (_) {}
try { db.exec(`ALTER TABLE charges ADD COLUMN auto_confirmed INTEGER DEFAULT 0`); } catch (_) {}

// رفرال در انتظار عضویت کانال/گروه — پاداش بعد از عضویت داده میشود
try { db.exec(`ALTER TABLE users ADD COLUMN pending_referral INTEGER`); } catch (_) {}

// پُر کردن انقضای سفارش‌های قدیمی تحویل‌شده (created_at به وقت UTC ذخیره شده است)
try {
  db.prepare(`UPDATE orders SET expires_at = CAST(strftime('%s', created_at) AS INTEGER) + (COALESCE(validity, 0) * 86400)
              WHERE status = 'delivered' AND expires_at IS NULL`).run();
} catch (_) {}

try {
  db.exec(`ALTER TABLE plans ADD COLUMN panel TEXT DEFAULT 'pasarguard'`);
} catch (_) {}

try { db.exec(`ALTER TABLE orders ADD COLUMN panel TEXT DEFAULT 'pasarguard'`); } catch (_) {}
try { db.exec(`ALTER TABLE orders ADD COLUMN qr_file_id TEXT`); } catch (_) {}
try { db.exec(`ALTER TABLE orders ADD COLUMN panel_username TEXT`); } catch (_) {}
try { db.exec(`ALTER TABLE orders ADD COLUMN sub_link TEXT`); } catch (_) {}

// Panel credentials columns (multi-panel support)
try { db.exec(`ALTER TABLE panels ADD COLUMN url TEXT`); } catch (_) {}
try { db.exec(`ALTER TABLE panels ADD COLUMN username TEXT`); } catch (_) {}
try { db.exec(`ALTER TABLE panels ADD COLUMN password TEXT`); } catch (_) {}
try { db.exec(`ALTER TABLE panels ADD COLUMN group_ids TEXT`); } catch (_) {}

db.prepare("UPDATE plans SET panel = 'pasarguard' WHERE panel = 'pasargad'").run();
db.prepare("UPDATE orders SET panel = 'pasarguard' WHERE panel = 'pasargad'").run();

// Custom (per-GB) pricing: admin sets a price-per-GB + min/max for each panel+duration bucket.
// Users can then type their own volume and get a price = price_per_gb * gb.
db.exec(`CREATE TABLE IF NOT EXISTS custom_pricing (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  panel TEXT NOT NULL,
  bucket INTEGER NOT NULL,
  price_per_gb INTEGER NOT NULL DEFAULT 0,
  min_gb REAL NOT NULL DEFAULT 1,
  max_gb REAL NOT NULL DEFAULT 100,
  validity INTEGER NOT NULL,
  active INTEGER DEFAULT 1,
  UNIQUE(panel, bucket)
)`);

function showPlanList(ctx, panel) {
  const panelData = getPanelByName(panel);
  const panelText = panelData ? panelData.display_name : panel;
  const plans = db.prepare('SELECT * FROM plans WHERE active = 1 AND panel = ? ORDER BY validity ASC, price ASC').all(panel);

  let text = `📦 *پنل ${panelText}*\n\n`;
  if (plans.length === 0) {
    text += 'هیچ پلنی وجود ندارد.';
  } else {
    plans.forEach((p) => {
      text += `▫️ *${escapeMarkdown(p.name)}* | ${p.gb}GB | ${p.validity} روز | ${formatNumber(p.price)} تومان\n`;
    });
  }

  const buttons = [];
  buttons.push([Markup.button.callback('➕ افزودن پلن جدید', `admin_plan_add_${panel}`)]);
  plans.forEach((p) => {
    buttons.push([
      Markup.button.callback(`✏️ ${p.name}`, `admin_plan_edit_${p.id}`),
      Markup.button.callback(`🗑️`, `admin_plan_delete_${p.id}`),
    ]);
  });
  buttons.push([b('بازگشت ◀️', `admin_plans_${panel}`, 'back')]);

  const opts = { parse_mode: 'Markdown', ...Markup.inlineKeyboard(buttons) };
  // From a callback we edit the menu message; from a text handler (edit_plan_*)
  // there is no callbackQuery and the bot cannot edit the admin's own message.
  if (ctx.callbackQuery) return safeEdit(ctx, text, opts);
  return ctx.reply(text, opts);
}

const adminState = {};
const userState = {};
// Maps admin's forwarded support message_id -> userId (for admin replies)
const adminForwardMap = new Map();
let botOff = false;
let buttonStyles = true;
let buttonColors = {
  // Admin panel
  dashboard: 'primary',
  panels: 'default',
  plans: 'default',
  trials: 'success',
  orders: 'danger',
  charges: 'danger',
  users: 'default',
  search: 'default',
  broadcast: 'default',
  botStatus: 'success',
  // User menu
  buy: 'primary',
  myServices: 'default',
  wallet: 'default',
  referral: 'default',
  support: 'default',
  // My services list
  serviceItem: 'default',
  trialItem: 'default',
  // Buy flow
  panelSelect: 'primary',
  planSelect: 'success',
  payment: 'success',
  // Wallet
  addBalance: 'success',
  // Admin actions
  chargeConfirm: 'success',
  chargeReject: 'danger',
  // Discount
  discount: 'primary',
  // Extra buttons
  backToPlans: 'danger',
  backFromDelete: 'danger',
  // Common
  back: 'danger',
  toggle: 'default',
  delete: 'danger',
  edit: 'default',
  settings: 'default',
};

// === Configurable settings (loaded from DB) ===
let referralReward = 30000;
let minCharge = 10000;
let maxCharge = 2000000;
// Duration sections (30/60/90 days) can be toggled on/off by admin
let durationsEnabled = { 30: true, 60: true, 90: true };
let welcomeImage = ''; // Feature 1: Welcome image URL
let welcomeMessage = '🎉 به fastxlinebot خوش آمدید!\n\nخوشحالیم که ما را انتخاب کردید. 🌹\nما در تلاشیم تا تجربه‌ای امن، پرسرعت و پایدار از اینترنت آزاد را برای شما فراهم کنیم.\n\n🚀 ویژگی‌های سرویس ما:\n⚡️ سرعت و پایداری بالا\n🛡 امنیت و حریم خصوصی تضمین‌شده\n📞 پشتیبانی پاسخگو\n💰 تعرفه‌های منصفانه و اقتصادی\n\n👇 برای شروع، لطفاً از منوی زیر انتخاب کنید:';
let channelMessage = '⚠️ *عضویت اجباری*\n\nبرای استفاده از ربات، ابتدا در کانال ما عضو شوید:\n\n📢 @{CHANNEL}\n\nپس از عضویت، دکمه زیر را بزنید:';

function loadSettings() {
  const saved = db.prepare("SELECT key, value FROM settings WHERE key IN ('buttonStyles', 'buttonColors', 'botOff', 'referralReward', 'minCharge', 'maxCharge', 'welcomeMessage', 'welcomeImage', 'channelMessage', 'ADMIN_USERNAME', 'CARD_NUMBER', 'CARD_OWNER', 'CHANNEL_USERNAME', 'PANEL_URL', 'PANEL_USERNAME', 'PANEL_PASSWORD', 'group_ids', 'durations')").all();
  saved.forEach(row => {
    if (row.key === 'buttonStyles') {
      buttonStyles = row.value === 'true';
    } else if (row.key === 'buttonColors') {
      try { buttonColors = { ...buttonColors, ...JSON.parse(row.value) }; } catch (_) {}
    } else if (row.key === 'botOff') {
      botOff = row.value === 'true';
    } else if (row.key === 'referralReward') {
      referralReward = Number(row.value) || 30000;
    } else if (row.key === 'minCharge') {
      minCharge = Number(row.value) || 10000;
    } else if (row.key === 'maxCharge') {
      maxCharge = Number(row.value) || 2000000;
    } else if (row.key === 'welcomeMessage') {
      welcomeMessage = row.value || welcomeMessage;
    } else if (row.key === 'welcomeImage') {
      welcomeImage = row.value || '';
    } else if (row.key === 'channelMessage') {
      channelMessage = row.value || channelMessage;
    } else if (row.key === 'ADMIN_USERNAME') {
      ADMIN_USERNAME = row.value || ADMIN_USERNAME;
    } else if (row.key === 'CARD_NUMBER') {
      CARD_NUMBER = row.value || CARD_NUMBER;
    } else if (row.key === 'CARD_OWNER') {
      CARD_OWNER = row.value || CARD_OWNER;
    } else if (row.key === 'CHANNEL_USERNAME') {
      CHANNEL_USERNAME = row.value || CHANNEL_USERNAME;
    } else if (row.key === 'PANEL_URL') {
      PANEL_URL = row.value || PANEL_URL;
    } else if (row.key === 'PANEL_USERNAME') {
      PANEL_USERNAME = row.value || PANEL_USERNAME;
    } else if (row.key === 'PANEL_PASSWORD') {
      PANEL_PASSWORD = row.value || PANEL_PASSWORD;
    } else if (row.key === 'group_ids') {
      try { discoveredGroupIds = JSON.parse(row.value); } catch (_) {}
    } else if (row.key === 'durations') {
      try { durationsEnabled = { 30: true, 60: true, 90: true, ...JSON.parse(row.value) }; } catch (_) {}
    }
  });
  // Clear cached token so it re-authenticates with potentially new credentials
  Object.keys(panelTokenCache).forEach(key => {
    panelTokenCache[key] = { token: null, expiry: 0, detectedApiPath: null };
  });
}

function saveSettings() {
  db.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)").run('buttonStyles', String(buttonStyles));
  db.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)").run('buttonColors', JSON.stringify(buttonColors));
  db.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)").run('botOff', String(botOff));
  db.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)").run('referralReward', String(referralReward));
  db.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)").run('minCharge', String(minCharge));
  db.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)").run('maxCharge', String(maxCharge));
  db.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)").run('welcomeMessage', String(welcomeMessage));
  db.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)").run('welcomeImage', String(welcomeImage));
  db.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)").run('channelMessage', String(channelMessage));
  db.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)").run('ADMIN_USERNAME', String(ADMIN_USERNAME));
  db.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)").run('CARD_NUMBER', String(CARD_NUMBER));
  db.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)").run('CARD_OWNER', String(CARD_OWNER));
  db.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)").run('CHANNEL_USERNAME', String(CHANNEL_USERNAME));
  db.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)").run('PANEL_URL', String(PANEL_URL));
  db.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)").run('PANEL_USERNAME', String(PANEL_USERNAME));
  db.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)").run('PANEL_PASSWORD', String(PANEL_PASSWORD));
  db.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)").run('group_ids', JSON.stringify(discoveredGroupIds));
  db.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)").run('durations', JSON.stringify(durationsEnabled));
  // Clear all panel token caches so they re-authenticate with potentially new credentials
  Object.keys(panelTokenCache).forEach(key => {
    panelTokenCache[key] = { token: null, expiry: 0, detectedApiPath: null };
  });
  Object.keys(panelTokenCache).forEach(key => {
    panelTokenCache[key] = { token: null, expiry: 0, detectedApiPath: null };
  });
  // Re-discover groups for all active panels
  getActivePanels().forEach(p => discoverGroupIds(p.name).catch(() => {}));
}

loadSettings();
// Fresh recovery boot after quarantining a corrupt DB: stay OFF until admin re-enables.
if (dbRecoveredFresh) {
  botOff = true;
  try { db.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)").run('botOff', 'true'); } catch (_) {}
}
// Discover group IDs on startup for all active panels
getActivePanels().forEach(p => discoverGroupIds(p.name).catch(() => {}));

// Cleanup orphan plans: plans whose panel no longer exists
try {
  const activePanels = db.prepare('SELECT name FROM panels').all().map(p => p.name);
  const orphanPlans = db.prepare(`SELECT * FROM plans WHERE panel NOT IN (${activePanels.map(() => '?').join(',')})`).all(...activePanels);
  if (orphanPlans.length > 0) {
    const deleteRes = db.prepare(`DELETE FROM plans WHERE panel NOT IN (${activePanels.map(() => '?').join(',')})`).run(...activePanels);
    console.log(`[CLEANUP] Removed ${deleteRes.changes} orphan plans (panel deleted but plans remained)`);
  }
  const orphanCp = db.prepare(`SELECT * FROM custom_pricing WHERE panel NOT IN (${activePanels.map(() => '?').join(',')})`).all(...activePanels);
  if (orphanCp.length > 0) {
    const delCp = db.prepare(`DELETE FROM custom_pricing WHERE panel NOT IN (${activePanels.map(() => '?').join(',')})`).run(...activePanels);
    console.log(`[CLEANUP] Removed ${delCp.changes} orphan custom_pricing rows`);
  }
} catch (e) {
  console.warn('[CLEANUP] Orphan plan cleanup warning:', e.message);
}

function ensureUser(ctx) {
  const userId = ctx.from.id;
  const username = ctx.from.username || '';
  const firstName = ctx.from.first_name || '';
  const existing = db.prepare('SELECT * FROM users WHERE user_id = ?').get(userId);
  if (!existing) {
    db.prepare('INSERT INTO users (user_id, username, first_name) VALUES (?, ?, ?)').run(userId, username, firstName);
  }
  return db.prepare('SELECT * FROM users WHERE user_id = ?').get(userId);
}

function isBanned(userId) {
  const user = db.prepare('SELECT banned FROM users WHERE user_id = ?').get(userId);
  return user && user.banned === 1;
}

// لیست کانال/گروههای عضویت اجباری — در تنظیمات با کاما یا خط جدید جدا میشوند
function getMandatoryChats() {
  return String(CHANNEL_USERNAME || '')
    .split(/[,\n\r،٬]+/)
    .map((s) => s.trim().replace(/^@/, ''))
    .filter(Boolean);
}

function setMandatoryChats(list) {
  const clean = [];
  for (const item of list) {
    const c = String(item || '').trim().replace(/^@/, '');
    if (c && !clean.includes(c)) clean.push(c);
  }
  CHANNEL_USERNAME = clean.join(',');
  saveSettings();
  return clean;
}

function chatApiId(chat) { return /^-?\d+$/.test(chat) ? Number(chat) : `@${chat}`; }
function chatDisplay(chat) { return /^-?\d+$/.test(chat) ? chat : `@${chat}`; }
function chatUrl(chat) { return /^-?\d+$/.test(chat) ? null : `https://t.me/${chat}`; }

async function isChannelMember(userId) {
  const chats = getMandatoryChats();
  if (chats.length === 0) return true;

  for (const chat of chats) {
    const target = chatApiId(chat);
    let ok = false;
    try {
      const member = await bot.telegram.getChatMember(target, userId);
      ok = ['member', 'administrator', 'creator'].includes(member.status);
    } catch (err) {
      // Fallback: اگر از قبل عضو است، unban با USER_ALREADY_PARTICIPANT خطا میدهد
      try {
        await bot.telegram.unbanChatMember(target, userId, { only_if_banned: true });
        ok = true;
      } catch (inviteErr) {
        const msg = inviteErr.message || '';
        if (msg.includes('USER_ALREADY_PARTICIPANT') || msg.includes('already a member') || msg.includes('user is already')) ok = true;
        else console.error('Channel check error:', chat, err.message, '| Fallback:', msg);
      }
    }
    if (!ok) return false; // باید عضو «همه» کانال/گروهها باشد
  }
  return true;
}

const FA_DIGITS = ['۰', '۱', '۲', '۳', '۴', '۵', '۶', '۷', '۸', '۹'];
function faNum(n) { return String(n).replace(/\d/g, (d) => FA_DIGITS[+d]); }

async function channelJoinMessage() {
  const chats = getMandatoryChats();
  const buttons = [];
  let i = 0;
  for (const c of chats) {
    i++;
    let url = chatUrl(c);
    if (!url) {
      // گروه خصوصی — لینک دعوت را از تلگرام بگیر
      try { url = await bot.telegram.exportChatInviteLink(chatApiId(c)); }
      catch (_) { url = `https://t.me/c/${String(c).replace(/^-100/, '')}`; }
    }
    // اسم کانال در دکمه نیاید — فقط شماره
    const label = chats.length > 1 ? `📢 عضویت ${faNum(i)}` : '📢 عضویت';
    buttons.push([Markup.button.url(label, url)]);
  }
  buttons.push([Markup.button.callback('✅ عضو شدم', 'check_membership')]);

  // لینک/اسم کانالها فقط توی دکمهها بیاید، توی متن نه
  const text = channelMessage
    .replace(/@?\{CHANNEL\}/g, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim();

  return {
    text,
    ...Markup.inlineKeyboard(buttons),
  };
}

function getWallet(userId) {
  const user = db.prepare('SELECT wallet FROM users WHERE user_id = ?').get(userId);
  return user ? user.wallet : 0;
}

function formatNumber(n) {
  return n.toLocaleString('en-US');
}

function escapeMarkdown(s) {
  // Escape فقط کاراکترهایی که در Markdown قدیمی تلگرام (parse_mode: 'Markdown') خاص هستند.
  // کاراکترهای MarkdownV2 مثل ( ) . - ! | { } نباید escape شوند چون در حالت قدیمی
  // اسلش آن‌ها به صورت متن لیترال نمایش داده می‌شود (مثلاً \(مستقیم\)).
  // NOTE: '+' is intentionally NOT escaped - Telegram renders '\+' literally.
  // A raw '+' never starts Markdown formatting, so leaving it is safe.
  return String(s).replace(/[_*`[\\]/g, '\\$&');
}

function escapeHtml(s) {
  return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

// Custom emoji helper for HTML format
// Usage: e('⚡️', '5456140674028019486') returns <tg-emoji emoji-id="5456140674028019486">⚡️</tg-emoji>
function e(emoji, emojiId) {
  return `<tg-emoji emoji-id="${emojiId}">${emoji}</tg-emoji>`;
}

async function safeAnswer(ctx, msg, alert) {
  try { await ctx.answerCbQuery(msg, alert); } catch (_) {}
}

async function safeEdit(ctx, text, options = {}) {
  // روی پیام‌های رسانه‌ای (مثل عکس رسید) باید caption ویرایش شود، نه متن —
  // وگرنه editMessageText خطا می‌ده و بازخوردی به ادمین داده نمی‌شود.
  const cbMsg = ctx.callbackQuery && ctx.callbackQuery.message;
  const isMedia = !!(cbMsg && !cbMsg.text &&
    (cbMsg.photo || cbMsg.video || cbMsg.document || cbMsg.animation || cbMsg.audio || cbMsg.voice));
  const doEdit = isMedia
    ? (t, o) => ctx.editMessageCaption(t, o)
    : (t, o) => ctx.editMessageText(t, o);
  try {
    await doEdit(text, options);
  } catch (e1) {
    // Retry without parse_mode: a Markdown parsing error in dynamic
    // content (e.g. panel description) must not silently freeze the screen.
    try {
      const { parse_mode, ...rest } = options;
      await doEdit(text, rest);
    } catch (e2) {
      // Last resort: send as a new message so feedback is never lost
      try {
        await ctx.reply(text, options);
      } catch (e3) {
        console.error('safeEdit failed:', e1.message, '| reply failed:', e3.message);
      }
    }
  }
}

// ==================== تایید خودکار شارژ از طریق پیامک بانکی ====================
// پیامک واریز بلو بانک (نمونه):
//   بلو
//   واریز پول
//   محمدامین عزیز، 2,500,000ریال به حساب شما نشست.
//   موجودی: 44,993,666 ریال
//   ۱۳:۴۷
//   ۱۴۰۵.۰۹.۲۱
// نکته: مبلغ به «ریال» اعلام می‌شود ولی ربات با «تومان» کار می‌کند (۱ تومان = ۱۰ ریال)

// تبدیل ارقام فارسی/عربی به لاتین
function toLatinDigits(s) {
  return String(s)
    .replace(/[۰-۹]/g, (d) => '۰۱۲۳۴۵۶۷۸۹'.indexOf(d))
    .replace(/[٠-٩]/g, (d) => '٠١٢٣٤٥٦٧٨٩'.indexOf(d));
}

// استخراج مبلغ واریزی (به تومان) از متن پیامک بانکی
// اگر پیامک واریز نباشد یا مبلغی پیدا نشود، null برمی‌گرداند
function parseDepositSms(text) {
  if (!text) return null;
  const t = toLatinDigits(text);

  // باید پیامک واریز باشد (نه برداشت/انتقال)
  const isDeposit = /واریز/.test(t) && (/نشست/.test(t) || /واریز شد/.test(t) || /به حساب شما/.test(t));
  if (!isDeposit) return null;

  // مبلغ را از خطی که «به حساب شما» یا «نشست» دارد استخراج کن
  const lines = t.split('\n');
  for (const line of lines) {
    if (/به حساب شما/.test(line) || /نشست/.test(line)) {
      // اولین عدد با جداکننده هزارگان در این خط = مبلغ واریزی (ریال)
      const m = line.match(/(\d[\d,]*)\s*ریال/);
      if (m) {
        const rials = parseInt(m[1].replace(/,/g, ''), 10);
        if (!isNaN(rials) && rials > 0) {
          return Math.round(rials / 10); // ریال → تومان
        }
      }
    }
  }

  // فال‌بک: اولین «عدد + ریال» در کل متن (معمولاً مبلغ واریز قبل از موجودی است)
  const fallback = t.match(/(\d[\d,]*)\s*ریال/);
  if (fallback) {
    const rials = parseInt(fallback[1].replace(/,/g, ''), 10);
    if (!isNaN(rials) && rials > 0) return Math.round(rials / 10);
  }
  return null;
}

// تولید مبلغ منحصربفرد: مبلغ درخواستی + کارمزد تصادفی ۱۰۰ تا ۹۹۹ تومان
// هدف: هر درخواست شارژ یک عدد یکتا داشته باشد تا تطبیق پیامک بدون اشتباه انجام شود
function generateUniquePayAmount(baseAmount) {
  const fee = 100 + Math.floor(Math.random() * 900); // 100..999
  return baseAmount + fee;
}

// تایید خودکار شارژ: وقتی مبلغ پیامک با pay_amount یک شارژ در انتظار برابر بود
async function tryAutoConfirmBySms(smsAmountToman) {
  if (!smsAmountToman || smsAmountToman <= 0) return false;

  // سوییچ تایید خودکار از منوی ادمین (پیش‌فرض روشن)
  if (settingsVal('smsAutoConfirm', 'true') === 'false') {
    console.log(`[SMS_AUTO] disabled by admin toggle — skipping auto-confirm (${smsAmountToman} Toman)`);
    return false;
  }

  // شارژهای در انتظار (pending یا waiting_admin) که pay_amount برابر مبلغ پیامک دارند
  const candidates = db.prepare(
    `SELECT * FROM charges
     WHERE pay_amount = ? AND status IN ('pending', 'waiting_admin')
     ORDER BY created_at DESC LIMIT 1`
  ).all(smsAmountToman);

  if (candidates.length === 0) return false;
  const charge = candidates[0];

  // جلوگیری از تایید دوباره
  const updated = db.prepare(
    `UPDATE charges SET status = 'confirmed', auto_confirmed = 1
     WHERE id = ? AND status IN ('pending', 'waiting_admin')`
  ).run(charge.id);
  if (updated.changes === 0) return false;

  // شارژ کیف پول کاربر
  db.prepare('UPDATE users SET wallet = wallet + ? WHERE user_id = ?').run(charge.amount, charge.user_id);

  // پاک کردن state کاربر (اگر هنوز در حالت انتظار رسید است)
  if (userState[charge.user_id] && userState[charge.user_id].action === 'wait_charge_receipt') {
    delete userState[charge.user_id];
  }

  console.log(`[SMS_AUTO] charge #${charge.id} auto-confirmed: user=${charge.user_id} amount=${charge.amount} pay_amount=${charge.pay_amount}`);

  // اطلاع‌رسانی به کاربر
  try {
    await bot.telegram.sendMessage(
      charge.user_id,
      `✅ *شارژ خودکار تایید شد!*\n\n` +
      `💵 مبلغ واریزی: *${formatNumber(charge.pay_amount)}* تومان\n` +
      `💰 به کیف پول اضافه شد: *${formatNumber(charge.amount)}* تومان\n` +
      `🏦 موجودی فعلی: *${formatNumber(getWallet(charge.user_id))}* تومان`,
      { parse_mode: 'Markdown', ...mainMenu() }
    );
  } catch (e) {
    console.error('[SMS_AUTO] notify user failed:', e.message);
  }

  return { charge };
}

// ==================== پایان تایید خودکار ====================

// Feature 3: Loading message helper
async function showLoading(ctx, message = '⏳ در حال پردازش...') {
  try {
    return await ctx.reply(message);
  } catch (_) { return null; }
}

async function deleteMessage(ctx, msg) {
  if (!msg || !msg.message_id) return;
  try {
    await ctx.telegram.deleteMessage(ctx.chat.id, msg.message_id);
  } catch (_) {}
}

// Custom emoji helper - use emoji character in text, bot renders it as custom emoji
// Example: b('🔧 تنظیمات', 'settings', 'settings', '5456140674028019486')
function b(text, data, colorKey, customEmojiId) {
  const btn = Markup.button.callback(text, data);
  if (buttonStyles && colorKey && buttonColors[colorKey]) {
    btn.style = buttonColors[colorKey];
  }
  return btn;
}

function getPlans() {
  return db.prepare('SELECT * FROM plans WHERE active = 1 ORDER BY price ASC').all();
}

function getPlansByPanel(panel) {
  return db.prepare('SELECT * FROM plans WHERE active = 1 AND panel = ? ORDER BY price ASC').all(panel);
}

function getPlanByGb(gb, panel = 'pasarguard') {
  return db.prepare('SELECT * FROM plans WHERE gb = ? AND active = 1 AND panel = ?').get(gb, panel);
}

function getPlanById(id) {
  return db.prepare('SELECT * FROM plans WHERE id = ?').get(id);
}

function getPlanByGbValidity(gb, validity, panel) {
  return db.prepare('SELECT * FROM plans WHERE gb = ? AND validity = ? AND panel = ? AND active = 1').get(gb, validity, panel);
}

// Duration sections: plans are grouped by validity into 30/60/90-day buckets.
// Current 31-day plans fall into the 30-day bucket (no migration needed).
const DURATION_OPTIONS = [30, 60, 90];
const DURATION_LABELS = { 30: '30 روزه', 60: '60 روزه', 90: '90 روزه' };
function durationBucket(validity) {
  const v = Number(validity);
  if (v <= 45) return 30;
  if (v <= 75) return 60;
  return 90;
}
function durationRange(days) {
  if (days === 30) return [1, 45];
  if (days === 60) return [46, 75];
  return [76, 999999];
}
function normalizeDuration(days) {
  const d = Number(days);
  if (d === 30 || d === 60 || d === 90) return d;
  return durationBucket(d);
}
function countPlansInBucket(panel, days) {
  const [min, max] = durationRange(days);
  return db.prepare('SELECT COUNT(*) as c FROM plans WHERE active = 1 AND panel = ? AND validity >= ? AND validity <= ?').get(panel, min, max).c;
}
function getPlansInBucket(panel, days) {
  const [min, max] = durationRange(days);
  return db.prepare('SELECT * FROM plans WHERE active = 1 AND panel = ? AND validity >= ? AND validity <= ? ORDER BY price ASC').all(panel, min, max);
}

// Custom (per-GB) pricing helpers
function getCustomPricing(panel, bucket) {
  return db.prepare('SELECT * FROM custom_pricing WHERE panel = ? AND bucket = ?').get(panel, bucket);
}
function setCustomPricing(panel, bucket, pricePerGb, minGb, maxGb, validity, active) {
  const existing = getCustomPricing(panel, bucket);
  if (existing) {
    db.prepare('UPDATE custom_pricing SET price_per_gb = ?, min_gb = ?, max_gb = ?, validity = ?, active = ? WHERE id = ?')
      .run(pricePerGb, minGb, maxGb, validity, active, existing.id);
  } else {
    db.prepare('INSERT INTO custom_pricing (panel, bucket, price_per_gb, min_gb, max_gb, validity, active) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run(panel, bucket, pricePerGb, minGb, maxGb, validity, active);
  }
}
function isCustomPricingReady(panel, bucket) {
  const cp = getCustomPricing(panel, bucket);
  return !!(cp && cp.active && cp.price_per_gb > 0);
}

function getActivePanels() {
  return db.prepare('SELECT * FROM panels WHERE active = 1 ORDER BY id ASC').all();
}

function getAllPanels() {
  return db.prepare('SELECT * FROM panels ORDER BY id ASC').all();
}

function getPanelByName(name) {
  return db.prepare('SELECT * FROM panels WHERE name = ?').get(name);
}

// Get panel credentials (with fallback to global env vars)
function getPanelCredentials(panelName) {
  const panel = db.prepare('SELECT * FROM panels WHERE name = ?').get(panelName);

  // Parse group_ids from DB (works even if url/username/password are null)
  let manualGroupIds = [];
  if (panel && panel.group_ids) {
    try {
      manualGroupIds = JSON.parse(panel.group_ids);
    } catch (_) {}
  }

  if (panel && panel.url && panel.username && panel.password) {
    // Clean URL - remove trailing /dashboard or /api
    let cleanUrl = panel.url.replace(/\/+$/, '').replace(/\/dashboard$/, '').replace(/\/api$/, '');
    return {
      url: cleanUrl,
      username: panel.username,
      password: panel.password,
      groupIds: manualGroupIds
    };
  }
  // Fallback to global settings, but keep DB group_ids if set
  return {
    url: PANEL_URL,
    username: PANEL_USERNAME,
    password: PANEL_PASSWORD,
    groupIds: manualGroupIds
  };
}

function getAllPlans() {
  return db.prepare('SELECT * FROM plans ORDER BY price ASC').all();
}

function mainMenu() {
  return Markup.inlineKeyboard([
    [b('خرید سرویس 🔐', 'buy_sub', 'buy')],
    [b('تست رایگان 🎁', 'free_test', 'trials')],
    [b('کیف پول + شارژ 💰', 'wallet', 'wallet'), b('سرویس‌های من 🛍️', 'my_services', 'myServices')],
    [b('دعوت دوستان 👥', 'referral', 'referral'), b('پشتیبانی 👤', 'support', 'support')],
  ]);
}

function adminMenu() {
  const pendingOrders = db.prepare("SELECT COUNT(*) as c FROM orders WHERE status = 'pending'").get().c;
  const pendingCharges = db.prepare("SELECT COUNT(*) as c FROM charges WHERE status = 'waiting_admin'").get().c;
  const totalUsers = db.prepare("SELECT COUNT(*) as c FROM users").get().c;
  const totalTrials = db.prepare("SELECT COUNT(*) as c FROM free_trials WHERE active = 1").get().c;
  const totalPanels = db.prepare("SELECT COUNT(*) as c FROM panels WHERE active = 1").get().c;
  const botStatus = botOff ? '🔴 ربات خاموش است' : '🟢 ربات روشن است';

  return Markup.inlineKeyboard([
    [b('📊 آمار و داشبورد', 'admin_dashboard', 'dashboard')],
    [b('📈 گزارش روزانه', 'admin_daily_report', 'dashboard')],
    [
      b(`🖥 پنل‌ها (${totalPanels})`, 'admin_panels', 'panels'),
      b(`📦 مدیریت پلن‌ها`, 'admin_plans', 'plans'),
    ],
    [
      b(`🎁 تست رایگان (${totalTrials})`, 'admin_free_trials', 'trials'),
      b(`📋 سفارشات (${pendingOrders})`, 'admin_orders', 'orders'),
      b(`💰 شارژها (${pendingCharges})`, 'admin_charges', 'charges'),
    ],
    [
      b(`👥 کاربران (${totalUsers})`, 'admin_users', 'users'),
      b(`🔍 جستجوی کاربر`, 'admin_search_user', 'search'),
    ],
    [
      b(`📢 پیام همگانی`, 'admin_broadcast', 'broadcast'),
      b(`${botStatus}`, 'admin_toggle_bot', 'botStatus'),
    ],
    [b('⚙️ تنظیمات ربات', 'admin_bot_settings', 'settings')],
    [b('🎨 تنظیمات رنگ دکمه‌ها', 'admin_color_settings', 'toggle')],
    [b('💾 بکاپ کامل', 'admin_backup', 'settings')],
    [b('♻️ ریستور دیتابیس', 'admin_restore', 'settings')],
  ]);
}

// === Referral processing (idempotent) ===
// Extracted from bot.start so it can also run in the middleware.
// WHY: bot.use blocks non-channel-members before bot.start ever runs,
// which would silently drop the ?start=ref_XXX payload. Processing here
// (right after ensureUser) preserves the referral. The
// "already has referral" guard makes double-processing a safe no-op.
async function processReferral(newUserId, payload, alreadyMember = false) {
  if (!payload || !payload.startsWith('ref_')) return;
  if (isBanned(newUserId)) return;
  const referrerId = Number(payload.replace('ref_', ''));
  console.log('[REFERRAL] Payload:', payload, 'ReferrerId:', referrerId, 'NewUserId:', newUserId);

  // جایزه فقط وقتی داده میشود که کاربر عضو کانال/گروه اجباری باشد
  if (!alreadyMember && !(await isChannelMember(newUserId))) {
    db.prepare('UPDATE users SET pending_referral = ? WHERE user_id = ?').run(referrerId, newUserId);
    console.log('[REFERRAL] ⏳ در انتظار عضویت کانال/گروه:', referrerId, 'user:', newUserId);
    return;
  }
  // کاربر عضو است — رفرال در انتظار پاک میشود
  db.prepare('UPDATE users SET pending_referral = NULL WHERE user_id = ?').run(newUserId);

  // Validate referral reward amount
  if (referralReward <= 0) {
    console.log('[REFERRAL] ❌ Skip: referralReward is', referralReward);
  }

  // Only give reward if user has no referral yet
  const currentUser = db.prepare('SELECT referred_by FROM users WHERE user_id = ?').get(newUserId);
  console.log('[REFERRAL] CurrentUser referred_by:', currentUser?.referred_by);

  if (referrerId && referrerId !== newUserId && referralReward > 0 && (!currentUser || !currentUser.referred_by)) {
    const referrer = db.prepare('SELECT * FROM users WHERE user_id = ?').get(referrerId);
    console.log('[REFERRAL] Referrer row:', referrer ? { id: referrer.user_id, banned: referrer.banned, username: referrer.username } : 'NOT FOUND');

    if (referrer && !referrer.banned && referrerId !== ADMIN_ID) {
      const insertReferral = db.transaction((referrerId, userId) => {
        db.prepare('UPDATE users SET referred_by = ? WHERE user_id = ?').run(referrerId, userId);
        db.prepare('UPDATE users SET wallet = wallet + ? WHERE user_id = ?').run(referralReward, referrerId);
      });
      try {
        insertReferral(referrerId, newUserId);
        console.log('[REFERRAL] ✅ Reward given to:', referrerId, 'amount:', referralReward);
        bot.telegram.sendMessage(referrerId, `🎉 کاربر جدید با لینک دعوت شما وارد ربات شد!\n\n💰 *${formatNumber(referralReward)} تومان* به کیف پول شما اضافه شد!`, { parse_mode: 'Markdown' }).catch(() => {});
      } catch (err) {
        console.error('[REFERRAL] ❌ Transaction error:', err.message);
        bot.telegram.sendMessage(ADMIN_ID, `❌ خطای دیتابیس در رفرال:\n${err.message}\nReferrer: ${referrerId}, New: ${newUserId}`).catch(() => {});
      }
    } else if (!referrer) {
      console.log('[REFERRAL] ❌ Skip: referrer not in database (never started bot)');
      bot.telegram.sendMessage(ADMIN_ID, `⚠️ رفرال ناموفق: دعوت‌کننده (${referrerId}) در دیتابیس نیست. او ربات رو استارت نزده.`).catch(() => {});
    } else if (referrer.banned) {
      console.log('[REFERRAL] ❌ Skip: referrer is banned');
    } else if (referrerId === ADMIN_ID) {
      console.log('[REFERRAL] ❌ Skip: referrer is admin');
    }
  } else if (currentUser && currentUser.referred_by) {
    console.log('[REFERRAL] ❌ Skip: user already has referral (ID:', newUserId, ')');
  } else if (referrerId === newUserId) {
    console.log('[REFERRAL] ❌ Skip: self-referral');
  } else if (referralReward <= 0) {
    console.log('[REFERRAL] ❌ Skip: referralReward <= 0');
    bot.telegram.sendMessage(ADMIN_ID, `⚠️ رفرال ناموفق: مبلغ جایزه (referralReward) روی ${referralReward} ست شده. در تنظیمات ادمین اصلاح کنید.`).catch(() => {});
  } else {
    console.log('[REFERRAL] ❌ Skip: invalid referrer or condition not met');
  }
}

// پاداش رفرالهایی که قبل از عضویت ثبت شدهاند، بعد از تأیید عضویت پرداخت میشود
async function flushPendingReferral(userId) {
  const row = db.prepare('SELECT pending_referral FROM users WHERE user_id = ?').get(userId);
  if (!row || !row.pending_referral) return;
  console.log('[REFERRAL] ✅ عضو شد — پرداخت رفرال در انتظار:', row.pending_referral, 'user:', userId);
  await processReferral(userId, `ref_${row.pending_referral}`, true);
}

bot.use(async (ctx, next) => {
  // Register user IMMEDIATELY on any interaction (before channel check)
  if (ctx.from && ctx.from.id !== ADMIN_ID) {
    ensureUser(ctx);
  }

  // Process referral payload BEFORE the channel-membership gate.
  // Otherwise a new user who hasn't joined the channel yet never reaches
  // bot.start and their ?start=ref_XXX payload is lost forever.
  // processReferral is idempotent (bot.start calls it again safely).
  if (ctx.from && ctx.from.id !== ADMIN_ID && ctx.message && typeof ctx.message.text === 'string') {
    const m = ctx.message.text.match(/^\/start\s+(\S+)/);
    if (m && m[1]) {
      try { await processReferral(ctx.from.id, m[1]); } catch (e) { console.error('[REFERRAL] middleware error:', e.message); }
    }
  }

  if (botOff && ctx.from && ctx.from.id !== ADMIN_ID) {
    if (ctx.updateType === 'callback_query') {
      await safeAnswer(ctx);
      return safeEdit(ctx, '🔴 ربات در حال حاضر خاموش است.\nلطفاً بعداً تلاش کنید.');
    }
  }

  if (ctx.from && ctx.from.id !== ADMIN_ID) {
    if (ctx.updateType === 'callback_query' && ctx.callbackQuery.data === 'check_membership') {
      await safeAnswer(ctx);
      const isMember = await isChannelMember(ctx.from.id);
      if (isMember) {
        // جایزه رفرال فقط بعد از عضویت پرداخت میشود
        await flushPendingReferral(ctx.from.id);
        return safeEdit(ctx, '✅ عضویت شما تایید شد!\n\nاکنون می‌توانید از ربات استفاده کنید.', mainMenu());
      }
      const join = await channelJoinMessage();
      return safeEdit(ctx, join.text, { parse_mode: 'Markdown', reply_markup: join.reply_markup });
    }

    const isMember = await isChannelMember(ctx.from.id);
    if (!isMember) {
      if (ctx.updateType === 'callback_query') {
        await safeAnswer(ctx);
        // Try edit first, fallback to reply
        const join = await channelJoinMessage();
        const channelText = join.text;
        const channelButtons = { reply_markup: join.reply_markup };
        try {
          await ctx.editMessageText(channelText, { parse_mode: 'Markdown', ...channelButtons });
        } catch (_) {
          try {
            await ctx.reply(channelText, { parse_mode: 'Markdown', ...channelButtons });
          } catch (_) {}
        }
        return;
      }
      const joinPrompt = await channelJoinMessage();
      return ctx.reply(joinPrompt.text, { parse_mode: 'Markdown', reply_markup: joinPrompt.reply_markup });
    }

    // عضویت تأیید شد — اگر رفرال در انتظار هست، پاداش بده
    await flushPendingReferral(ctx.from.id);
  }

  if (ctx.updateType === 'callback_query') {
  }
  return next();
});

bot.start(async (ctx) => {
  const existingUser = db.prepare('SELECT * FROM users WHERE user_id = ?').get(ctx.from.id);
  // NOTE: middleware already ran ensureUser, so existingUser is always set.
  // Detect a truly NEW user by row age (SQLite CURRENT_TIMESTAMP is UTC).
  let isNewUser = !existingUser;
  try {
    const createdMs = Date.parse(String(existingUser?.created_at || '').replace(' ', 'T') + 'Z');
    if (!isNaN(createdMs) && Date.now() - createdMs < 5 * 60 * 1000) isNewUser = true;
  } catch (_) {}
  const user = ensureUser(ctx);
  if (isBanned(ctx.from.id)) return ctx.reply('❌ حساب شما مسدود شده است.');

  const payload = ctx.startPayload;
  console.log('[START] User:', ctx.from.id, 'Existing:', !!existingUser, 'Payload:', payload);

  if (payload && payload.startsWith('ref_')) {
    await processReferral(ctx.from.id, payload);
  }

  if (ctx.from.id === ADMIN_ID) {
    return ctx.reply('🔒 پنل مدیریت', adminMenu());
  }
  if (botOff) {
    return ctx.reply('🔴 ربات در حال حاضر خاموش است.\nلطفاً بعداً تلاش کنید.');
  }

  // Feature 1: Welcome with image - only for NEW users
  if (welcomeImage && isNewUser) {
    try {
      await ctx.replyWithPhoto(welcomeImage, {
        caption: welcomeMessage,
        parse_mode: 'Markdown',
        ...mainMenu(),
      });
      return;
    } catch (_) {}
  }
  ctx.reply(welcomeMessage, mainMenu());
});

bot.command('admin', (ctx) => {
  if (ctx.from.id !== ADMIN_ID) return;
  ctx.reply('🔒 پنل مدیریت', adminMenu());
});

bot.command('buy', (ctx) => {
  ensureUser(ctx);
  if (isBanned(ctx.from.id)) return ctx.reply('❌ حساب شما مسدود شده است.');
  if (botOff) return ctx.reply('🔴 ربات در حال حاضر خاموش است.\nلطفاً بعداً تلاش کنید.');
  ctx.reply('📦 *خرید سرویس*\n\nپنل مورد نظر خود را انتخاب کنید:', {
    parse_mode: 'Markdown',
    ...Markup.inlineKeyboard([
      ...getActivePanels().map(p => [b(`🔹 ${p.display_name}`, `select_${p.name}`, 'primary')]),
      [b('بازگشت ◀️', 'back_to_menu', 'back')],
    ]),
  });
});

bot.command('menu', (ctx) => {
  ensureUser(ctx);
  if (isBanned(ctx.from.id)) return ctx.reply('❌ حساب شما مسدود شده است.');
  if (ctx.from.id === ADMIN_ID) return ctx.reply('🔒 پنل مدیریت', adminMenu());
  ctx.reply('لطفاً یکی از گزینه‌های زیر را انتخاب کنید:', mainMenu());
});

bot.command('renew', (ctx) => {
  ensureUser(ctx);
  if (isBanned(ctx.from.id)) return ctx.reply('❌ حساب شما مسدود شده است.');
  if (botOff) return ctx.reply('🔴 ربات در حال حاضر خاموش است.\nلطفاً بعداً تلاش کنید.');
  const orders = db.prepare("SELECT * FROM orders WHERE user_id = ? AND status = 'delivered' ORDER BY created_at DESC").all(ctx.from.id);
  if (orders.length === 0) return ctx.reply('❌ شما سرویس فعالی ندارید.\nابتدا یک اشتراک خریداری کنید.', mainMenu());
  const latest = orders[0];
  const panelName = latest.panel || 'pasarguard';
  const plan = getPlanByGbValidity(latest.plan_gb, latest.validity, panelName);
  const wallet = getWallet(ctx.from.id);

  if (!plan) {
    // No matching preset plan (custom-volume order, or plan edited/removed):
    // renew through per-GB custom pricing when it is configured for this bucket.
    const cp = getCustomPricing(panelName, durationBucket(latest.validity));
    if (cp && cp.active && cp.price_per_gb > 0) {
      const price = Math.round(cp.price_per_gb * latest.plan_gb);
      const canPay = wallet >= price;
      if (canPay) {
        userState[ctx.from.id] = {
          action: 'custom_confirm', panel: panelName,
          days: durationBucket(latest.validity), validity: latest.validity,
          gb: latest.plan_gb, price,
        };
      }
      return ctx.reply(
        `♻️ *تمدید سرویس (سفارشی)*\n\n` +
        `🔹 سرویس قبلی: ${escapeMarkdown(latest.plan_name)}\n` +
        `🔹 حجم: ${latest.plan_gb} گیگابایت\n` +
        `🔹 مدت: ${latest.validity} روز\n` +
        `🔹 قیمت: ${formatNumber(price)} تومان (${formatNumber(cp.price_per_gb)} × ${latest.plan_gb}GB)\n` +
        `💰 موجودی کیف پول: ${formatNumber(wallet)} تومان\n\n` +
        (canPay ? `✅ موجودی کافی است` : `❌ موجودی کافی نیست`),
        { parse_mode: 'Markdown', ...Markup.inlineKeyboard([
          canPay
            ? [b(`💳 تمدید - ${formatNumber(price)} تومان`, 'cpay', 'primary')]
            : [b('💰 افزایش موجودی', 'add_balance', 'addBalance')],
          [b('بازگشت ◀️', 'back_to_menu', 'back')],
        ])}
      );
    }
    return ctx.reply('❌ پلن این سرویس دیگر موجود نیست.\nبرای خرید سرویس جدید از منو استفاده کنید.', mainMenu());
  }
  const canPay = wallet >= plan.price;

  ctx.reply(
    `♻️ *تمدید سرویس*\n\n` +
    `🔹 سرویس قبلی: ${escapeMarkdown(plan.name)}\n` +
    `🔹 مدت: ${plan.validity} روز\n` +
    `🔹 قیمت: ${formatNumber(plan.price)} تومان\n` +
    `💰 موجودی کیف پول: ${formatNumber(wallet)} تومان\n\n` +
    (canPay ? `✅ موجودی کافی است` : `❌ موجودی کافی نیست`),
    { parse_mode: 'Markdown', ...Markup.inlineKeyboard([
      canPay
        ? [b(`💳 تمدید - ${formatNumber(plan.price)} تومان`, `payid_${plan.id}`, 'primary')]
        : [b('💰 افزایش موجودی', 'add_balance', 'addBalance')],
      [b('بازگشت ◀️', 'back_to_menu', 'back')],
    ])}
  );
});

bot.command('services', (ctx) => {
  ensureUser(ctx);
  if (isBanned(ctx.from.id)) return ctx.reply('❌ حساب شما مسدود شده است.');
  const orders = db.prepare("SELECT * FROM orders WHERE user_id = ? AND status = 'delivered' ORDER BY created_at DESC").all(ctx.from.id);
  if (orders.length === 0) return ctx.reply('🛍️ شما هنوز سرویسی خریداری نکرده‌اید.', mainMenu());
  let text = '🛍️ *سرویس‌های شما*\n\n';
  orders.forEach((o, i) => {
    text += `${i + 1}. ${escapeMarkdown(o.plan_name)} | ${o.validity} روز | ${formatNumber(o.price)} تومان\n   📅 ${o.created_at}\n\n`;
  });
  ctx.reply(text, { parse_mode: 'Markdown', ...Markup.inlineKeyboard([[b('بازگشت به منوی اصلی ◀️', 'back_to_menu', 'back')]]) });
});

bot.command('wallet', (ctx) => {
  ensureUser(ctx);
  if (isBanned(ctx.from.id)) return ctx.reply('❌ حساب شما مسدود شده است.');
  const wallet = getWallet(ctx.from.id);
  ctx.reply(accountInfoText(ctx.from.id), {
    parse_mode: 'Markdown',
    ...Markup.inlineKeyboard([
      [Markup.button.callback('➕ افزایش موجودی', 'add_balance')],
      [b('بازگشت به منوی اصلی ◀️', 'back_to_menu', 'back')],
    ]),
  });
});

bot.command('support', (ctx) => {
  ctx.reply(`👤 پشتیبانی\n\nبرای ارتباط با پشتیبانی:\n🆔 @${ADMIN_USERNAME}\n⏰ پاسخگویی در ساعات کاری.`, {
    reply_markup: {
      inline_keyboard: [
        [{ text: '📞 پیام به پشتیبانی', url: `https://t.me/${ADMIN_USERNAME}` }],
        [{ text: 'بازگشت به منوی اصلی ◀️', callback_data: 'back_to_menu', style: buttonStyles ? 'danger' : undefined }],
      ],
    },
  });
});

bot.command('referral', (ctx) => {
  ensureUser(ctx);
  if (isBanned(ctx.from.id)) return ctx.reply('❌ حساب شما مسدود شده است.');
  const userId = ctx.from.id;
  const referralCount = db.prepare('SELECT COUNT(*) as c FROM users WHERE referred_by = ?').get(userId).c;
  const botInfo = bot.botInfo;
  const referralLink = `https://t.me/${botInfo.username}?start=ref_${userId}`;
  const shareUrl = `https://t.me/share/url?url=${encodeURIComponent(referralLink)}&text=${encodeURIComponent('🚀 با استفاده از این لینک به ربات fastxlinebot بپیوندید و از تخفیف ویژه بهره‌مند شوید:')}`;
  ctx.reply(
    `👥 *سیستم دعوت دوستان*\n\n` +
    `🎁 با دعوت هر دوستان خود *${formatNumber(referralReward)} تومان* جایزه بگیرید!\n\n` +
    `🔗 لینک دعوت شما:\n\`${referralLink}\`\n\n` +
    `📊 آمار دعوت:\n` +
    `   ▫️ تعداد دعوت شده: *${referralCount}* نفر`,
    { parse_mode: 'Markdown', ...Markup.inlineKeyboard([
      [Markup.button.url('📤 ارسال لینک دعوت', shareUrl)],
      [b('بازگشت ◀️', 'back_to_menu', 'back')],
    ]) }
  );
});

bot.action('back_to_menu', async (ctx) => {
  safeAnswer(ctx);
  delete userState[ctx.from.id];
  delete adminState[ctx.from.id];
  if (ctx.from.id === ADMIN_ID) {
    try {
      await ctx.editMessageText('🔒 پنل مدیریت', adminMenu());
    } catch (_) {
      await ctx.reply('🔒 پنل مدیریت', adminMenu());
    }
    return;
  }
  try {
    await ctx.editMessageText('لطفاً یکی از گزینه‌های زیر را انتخاب کنید:', mainMenu());
  } catch (_) {
    await ctx.reply('لطفاً یکی از گزینه‌های زیر را انتخاب کنید:', mainMenu());
  }
});

bot.action('referral', (ctx) => {
  safeAnswer(ctx);
  if (isBanned(ctx.from.id)) return;
  const userId = ctx.from.id;
  const referralCount = db.prepare('SELECT COUNT(*) as c FROM users WHERE referred_by = ?').get(userId).c;
  const botInfo = bot.botInfo;
  const referralLink = `https://t.me/${botInfo.username}?start=ref_${userId}`;
  const shareUrl = `https://t.me/share/url?url=${encodeURIComponent(referralLink)}&text=${encodeURIComponent('🚀 با استفاده از این لینک به ربات fastxlinebot بپیوندید و از تخفیف ویژه بهره‌مند شوید:')}`;
  safeEdit(ctx,
    `👥 *سیستم دعوت دوستان*\n\n` +
    `🎁 با دعوت هر دوستان خود *${formatNumber(referralReward)} تومان* جایزه بگیرید!\n\n` +
    `🔗 لینک دعوت شما:\n\`${referralLink}\`\n\n` +
    `📊 آمار دعوت:\n` +
    `   ▫️ تعداد دعوت شده: *${referralCount}* نفر`,
    { parse_mode: 'Markdown', ...Markup.inlineKeyboard([
      [Markup.button.url('📤 ارسال لینک دعوت', shareUrl)],
      [b('بازگشت ◀️', 'back_to_menu', 'back')],
    ]) }
  );
});

bot.action('admin_toggle_bot', (ctx) => {
  safeAnswer(ctx);
  if (ctx.from.id !== ADMIN_ID) return;
  botOff = !botOff;
  db.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)").run('botOff', String(botOff));
  const status = botOff ? '🔴 ربات خاموش شد' : '🟢 ربات روشن شد';
  safeEdit(ctx, `✅ ${status}\n\n${botOff ? 'کاربران اکنون پیام خاموشی دریافت می‌کنند.' : 'ربات به حالت عادی بازگشت.'}`);
  setTimeout(() => safeEdit(ctx, '🔒 پنل مدیریت', adminMenu()), 2000);
});

bot.action('admin_color_settings', (ctx) => {
  safeAnswer(ctx);
  if (ctx.from.id !== ADMIN_ID) return;
  const s = buttonStyles ? 'فعال ✅' : 'غیرفعال ❌';
  const colorNames = { default: '⬜', primary: '🔵', success: '🟢', danger: '🔴' };
  const btnNames = {
    dashboard: '📊 داشبورد', panels: '🖥 پنل‌ها', plans: '📦 پلن‌ها',
    trials: '🎁 تست رایگان', orders: '📋 سفارشات', charges: '💰 شارژها',
    users: '👥 کاربران', search: '🔍 جستجو', broadcast: '📢 پیام همگانی', botStatus: '🟢/🔴 وضعیت ربات',
    buy: '🔐 خرید سرویس', myServices: '🛍️ سرویس‌های من',
    wallet: '🏦 کیف پول', referral: '👥 دعوت دوستان', support: '👤 پشتیبانی',
    serviceItem: '🛍️ آیتم سرویس', trialItem: '🎁 آیتم تست',
    panelSelect: '🔹 انتخاب پنل', planSelect: '📦 انتخاب پلن', payment: '💳 پرداخت',
    addBalance: '➕ افزایش موجودی',
    chargeConfirm: '✅ تایید شارژ', chargeReject: '❌ رد شارژ',
    discount: '🏷️ کد تخفیف', settings: '⚙️ تنظیمات',
    back: '◀️ بازگشت', toggle: '🔄 تغییر وضعیت', delete: '🗑️ حذف', edit: '✏️ ویرایش',
  };

  const mkBtn = (key) => ({
    text: `${btnNames[key]}: ${colorNames[buttonColors[key]]} ${buttonColors[key]}`,
    callback_data: `admin_set_color_${key}`,
    style: buttonStyles ? buttonColors[key] : undefined,
  });

  safeEdit(ctx, `🎨 *تنظیمات رنگ دکمه‌ها*\nوضعیت: ${s}`, {
    parse_mode: 'Markdown',
    ...Markup.inlineKeyboard([
      // Admin panel section
      [{ text: '── پنل مدیریت ──', callback_data: 'noop' }],
      [mkBtn('dashboard')],
      [mkBtn('panels'), mkBtn('plans')],
      [mkBtn('trials'), mkBtn('orders')],
      [mkBtn('charges'), mkBtn('users')],
      [mkBtn('search'), mkBtn('broadcast')],
      [mkBtn('botStatus')],
      // User menu section
      [{ text: '── منوی کاربر ──', callback_data: 'noop' }],
      [mkBtn('buy')],
      [mkBtn('myServices')],
      [mkBtn('wallet')],
      [mkBtn('referral'), mkBtn('support')],
      // Buy flow section
      [{ text: '── فرآیند خرید ──', callback_data: 'noop' }],
      [mkBtn('panelSelect'), mkBtn('planSelect')],
      // My services section
      [{ text: '── سرویس‌های من ──', callback_data: 'noop' }],
      [mkBtn('serviceItem'), mkBtn('trialItem')],
      // Wallet section
      [{ text: '── کیف پول ──', callback_data: 'noop' }],
      [mkBtn('addBalance')],
      // Admin actions section
      [{ text: '── اقدامات ادمین ──', callback_data: 'noop' }],
      [mkBtn('chargeConfirm'), mkBtn('chargeReject')],
      [mkBtn('discount'), mkBtn('settings')],
      // Common section
      [{ text: '── عمومی ──', callback_data: 'noop' }],
      [mkBtn('back'), mkBtn('toggle')],
      [mkBtn('delete'), mkBtn('edit')],
      // Controls
      [{ text: buttonStyles ? '⬜ غیرفعال کردن رنگ‌ها' : '🎨 فعال کردن رنگ‌ها', callback_data: 'admin_toggle_style' }],
      [{ text: 'بازگشت ◀️', callback_data: 'back_to_menu', style: buttonStyles ? 'danger' : undefined }],
    ]),
  });
});

bot.action('noop', (ctx) => { safeAnswer(ctx); });

bot.action('admin_cancel_ban', (ctx) => {
  safeAnswer(ctx);
  if (ctx.from.id !== ADMIN_ID) return;
  delete adminState[ADMIN_ID];
  ctx.reply('❌ عملیات مسدودیت لغو شد.');
});

bot.action(/^admin_reply_support_(\d+)$/, (ctx) => {
  safeAnswer(ctx);
  if (ctx.from.id !== ADMIN_ID) return;
  const targetId = Number(ctx.match[1]);
  adminState[ADMIN_ID] = { action: 'reply_support', targetId };
  ctx.reply(`✉️ در حال پاسخ به کاربر ${targetId}\n\nپیام خود را ارسال کنید:`, Markup.inlineKeyboard([
    [b('لغو', 'admin_cancel_reply', 'back')],
  ]));
});

bot.action('admin_cancel_reply', (ctx) => {
  safeAnswer(ctx);
  if (ctx.from.id !== ADMIN_ID) return;
  delete adminState[ADMIN_ID];
  ctx.reply('❌ پاسخ لغو شد.');
});

bot.action(/^admin_set_color_(\w+)$/, (ctx) => {
  safeAnswer(ctx);
  if (ctx.from.id !== ADMIN_ID) return;
  const colorKey = ctx.match[1];
  if (!buttonColors.hasOwnProperty(colorKey)) return;

  const currentColor = buttonColors[colorKey];
  const colorOptions = ['default', 'primary', 'success', 'danger'];
  const colorNames = { default: '⬜ خاکستری', primary: '🔵 آبی', success: '🟢 سبز', danger: '🔴 قرمز' };

  const buttons = colorOptions.map(c => ({
    text: `${colorNames[c]}${c === currentColor ? ' ✅' : ''}`,
    callback_data: `admin_pick_color_${colorKey}_${c}`,
    style: buttonStyles ? c : undefined,
  }));

  const btnNames = {
    // Admin panel
    dashboard: 'داشبورد', panels: 'پنل‌ها', plans: 'پلن‌ها', trials: 'تست رایگان',
    orders: 'سفارشات', charges: 'شارژها', users: 'کاربران', search: 'جستجو',
    broadcast: 'پیام همگانی', botStatus: 'وضعیت ربات',
    // User menu
    buy: 'خرید سرویس', myServices: 'سرویس‌های من',
    wallet: 'کیف پول', referral: 'دعوت دوستان', support: 'پشتیبانی',
    serviceItem: 'آیتم سرویس', trialItem: 'آیتم تست',
    // Buy flow
    panelSelect: 'انتخاب پنل', planSelect: 'انتخاب پلن', payment: 'پرداخت',
    // Wallet
    addBalance: 'افزایش موجودی',
    // Admin actions
    chargeConfirm: 'تایید شارژ', chargeReject: 'رد شارژ',
    discount: 'کد تخفیف', settings: 'تنظیمات',
    // Common
    back: 'بازگشت', toggle: 'تغییر وضعیت', delete: 'حذف', edit: 'ویرایش',
  };

  safeEdit(ctx, `🎨 رنگ "${btnNames[colorKey]}" را انتخاب کنید:`, Markup.inlineKeyboard([
    buttons,
    [{ text: 'بازگشت ◀️', callback_data: 'admin_color_settings' }],
  ]));
});

bot.action(/^admin_pick_color_(\w+)_(\w+)$/, (ctx) => {
  safeAnswer(ctx);
  if (ctx.from.id !== ADMIN_ID) return;
  const colorKey = ctx.match[1];
  const color = ctx.match[2];
  if (!buttonColors.hasOwnProperty(colorKey)) return;

  buttonColors[colorKey] = color;
  saveSettings();
  const colorNames = { default: 'خاکستری', primary: 'آبی', success: 'سبز', danger: 'قرمز' };
  const btnNames = {
    // Admin panel
    dashboard: 'داشبورد', panels: 'پنل‌ها', plans: 'پلن‌ها', trials: 'تست رایگان',
    orders: 'سفارشات', charges: 'شارژها', users: 'کاربران', search: 'جستجو',
    broadcast: 'پیام همگانی', botStatus: 'وضعیت ربات',
    // User menu
    buy: 'خرید سرویس', myServices: 'سرویس‌های من',
    wallet: 'کیف پول', referral: 'دعوت دوستان', support: 'پشتیبانی',
    serviceItem: 'آیتم سرویس', trialItem: 'آیتم تست',
    // Buy flow
    panelSelect: 'انتخاب پنل', planSelect: 'انتخاب پلن', payment: 'پرداخت',
    // Wallet
    addBalance: 'افزایش موجودی',
    // Admin actions
    chargeConfirm: 'تایید شارژ', chargeReject: 'رد شارژ',
    discount: 'کد تخفیف', settings: 'تنظیمات',
    // Common
    back: 'بازگشت', toggle: 'تغییر وضعیت', delete: 'حذف', edit: 'ویرایش',
  };

  safeEdit(ctx, `✅ رنگ "${btnNames[colorKey]}" به ${colorNames[color]} تغییر کرد.`);
  setTimeout(() => {
    bot.telegram.editMessageText(ctx.chat.id, ctx.callbackQuery.message.message_id, undefined,
      '🎨 تنظیمات رنگ هر دکمه', {
        ...Markup.inlineKeyboard([
          [{ text: 'بازگشت به تنظیمات ◀️', callback_data: 'admin_color_settings' }],
        ]),
      }
    );
  }, 1000);
});

bot.action('admin_toggle_style', (ctx) => {
  safeAnswer(ctx);
  if (ctx.from.id !== ADMIN_ID) return;
  buttonStyles = !buttonStyles;
  saveSettings();
  setTimeout(() => {
    bot.telegram.editMessageText(ctx.chat.id, ctx.callbackQuery.message.message_id, undefined,
      '🎨 تنظیمات رنگ هر دکمه', {
        ...Markup.inlineKeyboard([
          [{ text: 'بازگشت به تنظیمات ◀️', callback_data: 'admin_color_settings' }],
        ]),
      }
    );
  }, 500);
});

bot.action('cancel_charge', (ctx) => {
  safeAnswer(ctx);
  delete userState[ctx.from.id];
  safeEdit(ctx, '❌ درخواست شارژ لغو شد.', mainMenu());
});

bot.action('buy_sub', (ctx) => {
  safeAnswer(ctx);
  if (isBanned(ctx.from.id)) return;
  const panels = getActivePanels();
  const text =
    `📦 *خرید سرویس*\n\n` +
    `پنل مورد نظر خود را انتخاب کنید:\n\n` +
    panels.map(p => `🔹 *${escapeMarkdown(p.display_name)}*${p.description ? `\n   _${escapeMarkdown(p.description)}_` : ''}`).join('\n\n');

  const buttons = [
    ...panels.map(p => [b(`🔹 ${p.display_name}`, `select_${p.name}`, 'panelSelect')]),
    [b('بازگشت ◀️', 'back_to_menu', 'back')],
  ];

  safeEdit(ctx, text, { parse_mode: 'Markdown', ...Markup.inlineKeyboard(buttons) });
});

// 🎁 تست رایگان — کاربر پنل مورد نظرش را انتخاب میکند (هر پنل فقط یک بار)
bot.action('free_test', async (ctx) => {
  safeAnswer(ctx);
  if (isBanned(ctx.from.id)) return;

  const panels = getActivePanels();
  if (panels.length === 0) {
    return safeEdit(ctx, '❌ هیچ پنلی فعال نیست.', mainMenu());
  }

  const rows = panels.map((p) => {
    const used = db.prepare('SELECT 1 FROM free_test_claims WHERE user_id = ? AND panel = ?').get(ctx.from.id, p.name);
    return [b(
      `${used ? '✅' : '🎁'} ${p.display_name}${used ? ' (تست شد)' : ''}`,
      `free_test_panel_${p.name}`,
      used ? 'trialItem' : 'trials'
    )];
  });
  rows.push([b('بازگشت ◀️', 'back_to_menu', 'back')]);

  return safeEdit(ctx,
    `🎁 *تست رایگان*\n\n` +
    `سرویس مورد نظرتان را انتخاب کنید:\n` +
    `_هر سرویس را فقط یک بار می‌توانید تست کنید (۲۴ ساعت / ۱۰۰ مگابایت)._`,
    { parse_mode: 'Markdown', ...Markup.inlineKeyboard(rows) }
  );
});

// ساخت سرویس تست مخصوص یک پنل
async function createFreeTrialOnPanel(ctx, panel) {
  const creds = getPanelCredentials(panel.name);
  const panelUsername = 'fastxline_trial_' + Math.floor(1000 + Math.random() * 9000);
  const expireUnix = Math.floor(Date.now() / 1000) + 86400; // +24h
  const dataLimitBytes = 100 * 1024 * 1024; // 100 MB

  const discoveredGroups = await discoverGroupIds(panel.name);

  const userPayload = {
    username: panelUsername,
    data_limit: dataLimitBytes,
    expire: expireUnix,
    note: 'Free trial from bot | User: ' + ctx.from.id,
  };
  const effectiveGroups = creds.groupIds && creds.groupIds.length > 0 ? creds.groupIds : discoveredGroups;
  if (effectiveGroups.length > 0) {
    userPayload.group_ids = effectiveGroups;
  }

  const created = await panelApi(panel.name, 'POST', '/user', userPayload);
  if (!created || !created.username) {
    throw new Error(JSON.stringify(created));
  }

  const subUrl = created.subscription_url.startsWith('http')
    ? created.subscription_url
    : 'https://' + new URL(creds.url).host + created.subscription_url;

  const expireDate = created.expire ? new Date(created.expire).toLocaleDateString('fa-IR') : '۲۴ ساعت';
  const volumeMB = Math.round(dataLimitBytes / (1024 * 1024));

  const trialMessage =
    `🎁 *تست رایگان - ${escapeMarkdown(panel.display_name)}*\n\n` +
    `⏳ *مدت زمان:* ${expireDate}\n` +
    `🗜 *حجم سرویس:* ${volumeMB} مگابایت\n\n` +
    `🔗 *لینک اتصال:*\n\`${subUrl}\`\n\n` +
    `📱 برای اتصال از کلاینت‌های V2Ray استفاده کنید.`;

  const qrUrl = `https://api.qrserver.com/v1/create-qr-code/?size=400x400&data=${encodeURIComponent(subUrl)}`;

  await ctx.replyWithPhoto(qrUrl, {
    caption: trialMessage,
    parse_mode: 'Markdown',
  });

  // ذخیره تست تا در «سرویس‌های من» نمایش داده شود
  try {
    db.prepare('INSERT INTO free_trials (sub_link, active, claimed_by, panel, panel_username, claimed_at) VALUES (?, 1, ?, ?, ?, CURRENT_TIMESTAMP)').run(subUrl, ctx.from.id, panel.name, panelUsername);
  } catch (e) {
    console.error(`[FREE_TRIAL] DB insert failed for ${panel.name}:`, e.message);
  }

  // اعلان جزئیات تست رایگان برای ادمین
  const adminMsg = orderAdminNotification(ctx, {
    title: '🎉 *جزئیات تست رایگان ربات شما ثبت شد.*',
    configName: created.username || panelUsername,
    panelName: panel.display_name,
    volume: `${volumeMB} MB`,
  });
  bot.telegram.sendMessage(ADMIN_ID, adminMsg.text, {
    parse_mode: 'Markdown',
    reply_markup: adminMsg.reply_markup,
  }).catch(() => {});
}

bot.action(/^free_test_panel_(.+)$/, async (ctx) => {
  safeAnswer(ctx);
  if (isBanned(ctx.from.id)) return;

  const panelName = ctx.match[1];
  const panel = getPanelByName(panelName);
  if (!panel) return safeEdit(ctx, '❌ سرویس یافت نشد.', mainMenu());

  // رزرو فوری — جلوگیری از تست دوباره روی همان پنل
  const claim = db.prepare('INSERT OR IGNORE INTO free_test_claims (user_id, panel) VALUES (?, ?)').run(ctx.from.id, panel.name);
  if (claim.changes === 0) {
    return safeEdit(ctx,
      `⚠️ قبلاً از سرویس *${escapeMarkdown(panel.display_name)}* تست رایگان گرفتید.\n\n` +
      `از سرویس دیگری می‌توانید تست بگیرید.`,
      { parse_mode: 'Markdown', ...mainMenu() }
    );
  }

  try {
    await ctx.editMessageText(
      `🎁 *تست رایگان - ${escapeMarkdown(panel.display_name)}*\n\n🔄 در حال ایجاد سرویس تست... لطفاً صبر کنید.`,
      { parse_mode: 'Markdown' }
    );
    await createFreeTrialOnPanel(ctx, panel);
    await ctx.reply(
      `✅ *تست رایگان ${escapeMarkdown(panel.display_name)} آماده شد!*\n\n` +
      `💡 لینک اتصال بالا را در کلاینت V2Ray وارد کنید.\n` +
      `همچنین می‌توانید از سرویس دیگری هم تست بگیرید.`,
      { parse_mode: 'Markdown', ...Markup.inlineKeyboard([[b('بازگشت ◀️', 'back_to_menu', 'back')]]) }
    );
  } catch (err) {
    // در صورت خطا، رزرو آزاد میشود تا کاربر دوباره تلاش کند
    db.prepare('DELETE FROM free_test_claims WHERE user_id = ? AND panel = ?').run(ctx.from.id, panel.name);
    console.error(`[FREE_TRIAL] error for ${panel.name}:`, err.message);
    try {
      await ctx.editMessageText('❌ خطا در ایجاد سرویس تست.\nلطفاً بعداً تلاش کنید یا با پشتیبانی تماس بگیرید.', mainMenu());
    } catch (_) {
      await ctx.reply('❌ خطا در ایجاد سرویس تست.\nلطفاً بعداً تلاش کنید یا با پشتیبانی تماس بگیرید.', mainMenu());
    }
  }
});
bot.action(/^select_([\w]+)$/, (ctx) => {
  safeAnswer(ctx);
  if (isBanned(ctx.from.id)) return;
  delete userState[ctx.from.id];
  const panelName = ctx.match[1];
  const panel = getPanelByName(panelName);
  if (!panel) return safeEdit(ctx, '❌ پنل یافت نشد.', mainMenu());

  // Step 1: choose duration (30/60/90 days)
  const panelDesc = panel.description ? `\n📝 ${escapeMarkdown(panel.description)}` : '';
  const enabledDurations = DURATION_OPTIONS.filter(d => durationsEnabled[d]);
  if (enabledDurations.length === 0) {
    return safeEdit(ctx, `📦 *پلن‌های ${escapeMarkdown(panel.display_name)}*${panelDesc}\n\n❌ در حال حاضر فروشی فعال نیست.`, {
      parse_mode: 'Markdown',
      ...Markup.inlineKeyboard([[b('بازگشت ◀️', 'buy_sub', 'back')]]),
    });
  }
  const buttons = enabledDurations.map((d) => [
    b(`🔹 ${DURATION_LABELS[d]}`, `duration_${panelName}_${d}`, 'planSelect'),
  ]);
  buttons.push([b('بازگشت ◀️', 'buy_sub', 'back')]);
  safeEdit(ctx, `📦 *پلن‌های ${escapeMarkdown(panel.display_name)}*${panelDesc}\n\n⏳ مدت زمان سرویس را انتخاب کنید:`, { parse_mode: 'Markdown', ...Markup.inlineKeyboard(buttons) });
});

bot.action(/^duration_([\w]+)_(\d+)$/, (ctx) => {
  safeAnswer(ctx);
  if (isBanned(ctx.from.id)) return;
  delete userState[ctx.from.id];
  const panelName = ctx.match[1];
  const days = normalizeDuration(ctx.match[2]);
  const panel = getPanelByName(panelName);
  if (!panel) return safeEdit(ctx, '❌ پنل یافت نشد.', mainMenu());
  if (!durationsEnabled[days]) {
    return safeEdit(ctx, '❌ این بخش در حال حاضر غیرفعال است.', Markup.inlineKeyboard([
      [b('بازگشت ◀️', `select_${panelName}`, 'back')],
    ]));
  }

  // Step 2: plans in this duration bucket
  const plans = getPlansInBucket(panelName, days);
  const customReady = isCustomPricingReady(panelName, days);
  if (plans.length === 0 && !customReady) {
    return safeEdit(ctx, `📦 *${escapeMarkdown(panel.display_name)} | ${DURATION_LABELS[days]}*\n\n❌ پلنی در این بخش موجود نیست.`, {
      parse_mode: 'Markdown',
      ...Markup.inlineKeyboard([[b('بازگشت ◀️', `select_${panelName}`, 'back')]]),
    });
  }
  const buttons = plans.map((p) => [
    b(`\u200F${formatNumber(p.price)} تومان • ${p.name}`, `planid_${p.id}`, 'planSelect'),
  ]);
  if (customReady) {
    buttons.push([b('📝 سفارشی (حجم دلخواه)', `cbuy_${panelName}_${days}`, 'planSelect')]);
  }
  buttons.push([b('بازگشت ◀️', `select_${panelName}`, 'back')]);
  safeEdit(ctx, `🧩 *نوع سرویس را انتخاب کن*\n━━━━━━━━━━━━━━━━━━━━\n\n📅 مدت انتخاب‌شده: *${DURATION_LABELS[days]}*\n📊 پنل انتخاب‌شده: *${escapeMarkdown(panel.display_name)}*`, { parse_mode: 'Markdown', ...Markup.inlineKeyboard(buttons) });
});

// === Custom (user-defined volume) purchase flow ===
bot.action(/^cbuy_([\w]+)_(\d+)$/, (ctx) => {
  safeAnswer(ctx);
  if (isBanned(ctx.from.id)) return;
  const panelName = ctx.match[1];
  const days = normalizeDuration(ctx.match[2]);
  const panel = getPanelByName(panelName);
  if (!panel) return safeEdit(ctx, '❌ پنل یافت نشد.', mainMenu());
  const cp = getCustomPricing(panelName, days);
  if (!cp || !cp.active || cp.price_per_gb <= 0) {
    return safeEdit(ctx, '❌ خرید سفارشی برای این بخش غیرفعال است.', Markup.inlineKeyboard([
      [b('بازگشت ◀️', `select_${panelName}`, 'back')],
    ]));
  }
  userState[ctx.from.id] = { action: 'wait_custom_gb', panel: panelName, days };
  safeEdit(ctx,
    `📝 *سفارشی (حجم دلخواه)*\n━━━━━━━━━━━━━━━━━━━━\n\n` +
    `📊 پنل: *${escapeMarkdown(panel.display_name)}*\n` +
    `📅 مدت: *${DURATION_LABELS[days]}*\n` +
    `💸 قیمت هر گیگابایت: *${formatNumber(cp.price_per_gb)} تومان*\n\n` +
    `📏 حجم مجاز: *${cp.min_gb}* تا *${cp.max_gb}* گیگابایت\n\n` +
    `✏️ حجم مورد نظر خود را به گیگابایت ارسال کنید:`,
    { parse_mode: 'Markdown', ...Markup.inlineKeyboard([[b('لغو', `select_${panelName}`, 'back')]]) });
});

// Pay a custom (user-defined volume) order
bot.action('cpay', async (ctx) => {
  safeAnswer(ctx);
  if (isBanned(ctx.from.id)) return;
  const st = userState[ctx.from.id];
  if (!st || typeof st !== 'object' || st.action !== 'custom_confirm') {
    return safeEdit(ctx, '❌ این سفارش منقضی شده است. لطفاً دوباره تلاش کنید.', mainMenu());
  }
  const userId = ctx.from.id;
  const price = st.price;
  if (getWallet(userId) < price) {
    delete userState[userId];
    return ctx.reply('❌ موجودی کیف پول شما کافی نیست.\nلطفاً ابتدا کیف پول خود را شارژ کنید.', mainMenu());
  }

  delete userState[userId];
  const loadingMsg = await showLoading(ctx, '⏳ در حال پردازش سفارش...');

  db.prepare('UPDATE users SET wallet = wallet - ? WHERE user_id = ?').run(price, userId);
  db.prepare('INSERT INTO orders (user_id, plan_name, plan_gb, validity, price, status, panel) VALUES (?, ?, ?, ?, ?, ?, ?)')
    .run(userId, `سفارشی ${st.gb}GB`, st.gb, st.validity, price, 'pending', st.panel);

  const order = db.prepare('SELECT id FROM orders WHERE user_id = ? ORDER BY id DESC LIMIT 1').get(userId);
  const delivered = await autoDeliverOrder(order.id, ctx);
  const stPanel = getPanelByName(st.panel);
  const adminMsg = orderAdminNotification(ctx, {
    configName: delivered && delivered.panelUsername,
    panelName: stPanel ? stPanel.display_name : st.panel,
    volume: `${st.gb} GB`,
  });
  bot.telegram.sendMessage(ADMIN_ID, adminMsg.text, {
    parse_mode: 'Markdown',
    reply_markup: adminMsg.reply_markup,
  });
  deleteMessage(ctx, loadingMsg);
});

bot.action(/^planid_(\d+)$/, (ctx) => {
  safeAnswer(ctx);
  if (isBanned(ctx.from.id)) return;
  const plan = getPlanById(Number(ctx.match[1]));
  if (!plan || !plan.active) return safeEdit(ctx, '❌ این پلن دیگر موجود نیست.', mainMenu());

  const validity = plan.validity;
  const price = plan.price;
  const wallet = getWallet(ctx.from.id);
  const text =
    `📋 *جزئیات سفارش*\n\n` +
    `🔹 نام سرویس: ${escapeMarkdown(plan.name)}\n` +
    `🔹 مدت اعتبار: ${validity} روز\n` +
    `🔹 قیمت: ${formatNumber(price)} تومان\n` +
    `🔹 موجودی کیف پول شما: ${formatNumber(wallet)} تومان`;

  const payAction = `payid_${plan.id}`;
  const buttons = [
    [b('💳 پرداخت و دریافت سرویس', payAction, 'payment')],
    [b('🏷️ استفاده از کد تخفیف', `discount_apply_${plan.id}`, 'discount')],
    [b('بازگشت به منوی اصلی ◀️', 'back_to_menu', 'back')],
  ];

  safeEdit(ctx, text, { parse_mode: 'Markdown', ...Markup.inlineKeyboard(buttons) });
});

bot.action(/^discount_apply_(\d+)$/, (ctx) => {
  safeAnswer(ctx);
  if (isBanned(ctx.from.id)) return;
  const planId = Number(ctx.match[1]);
  const plan = getPlanById(planId);
  if (!plan || !plan.active) return safeEdit(ctx, '❌ این پلن دیگر موجود نیست.', mainMenu());
  userState[ctx.from.id] = { action: 'wait_discount_code', planId };
  safeEdit(ctx, '🏷️ *کد تخفیف*\n\n📝 کد تخفیف خود را ارسال کنید:', {
    parse_mode: 'Markdown',
    ...Markup.inlineKeyboard([[b('لغو', 'back_to_menu', 'back')]]),
  });
});

bot.action(/^payid_(\d+)$/, async (ctx) => {
  safeAnswer(ctx);
  if (isBanned(ctx.from.id)) return;
  const plan = getPlanById(Number(ctx.match[1]));
  if (!plan || !plan.active) return safeEdit(ctx, '❌ این پلن دیگر موجود نیست.', mainMenu());
  const panel = plan.panel;
  const userId = ctx.from.id;
  const currentWallet = getWallet(userId);

  const validity = plan.validity;
  const price = plan.price;

  if (currentWallet < price) {
    return ctx.reply('❌ موجودی کیف پول شما کافی نیست.\nلطفاً ابتدا کیف پول خود را شارژ کنید.', mainMenu());
  }

  // Feature 3: Show loading
  const loadingMsg = await showLoading(ctx, '⏳ در حال پردازش سفارش...');

  db.prepare('UPDATE users SET wallet = wallet - ? WHERE user_id = ?').run(price, userId);
  db.prepare('INSERT INTO orders (user_id, plan_name, plan_gb, validity, price, status, panel) VALUES (?, ?, ?, ?, ?, ?, ?)').run(
    userId, plan.name, plan.gb, validity, price, 'pending', panel
  );

  const order = db.prepare('SELECT id FROM orders WHERE user_id = ? ORDER BY id DESC LIMIT 1').get(userId);

  // Auto-deliver immediately
  const delivered = await autoDeliverOrder(order.id, ctx);

  // Feature 3: Delete loading message
  deleteMessage(ctx, loadingMsg);

  const pData = getPanelByName(panel);
  const adminMsg = orderAdminNotification(ctx, {
    configName: delivered && delivered.panelUsername,
    panelName: pData ? pData.display_name : panel,
    volume: `${plan.gb} GB`,
  });
  bot.telegram.sendMessage(ADMIN_ID, adminMsg.text, {
    parse_mode: 'Markdown',
    reply_markup: adminMsg.reply_markup,
  });
});

// Pay with discount code
bot.action(/^pay_discount_(\d+)_(.+)$/, async (ctx) => {
  safeAnswer(ctx);
  if (isBanned(ctx.from.id)) return;
  const plan = getPlanById(Number(ctx.match[1]));
  const code = ctx.match[2];
  const panel = plan ? plan.panel : null;
  if (!plan || !plan.active) return safeEdit(ctx, '❌ این پلن دیگر موجود نیست.', mainMenu());

  const discount = db.prepare('SELECT * FROM discount_codes WHERE code = ? AND active = 1').get(code);
  if (!discount) return safeEdit(ctx, '❌ کد تخفیف معتبر نیست.', mainMenu());
  if (discount.max_uses !== -1 && discount.used_count >= discount.max_uses) {
    return safeEdit(ctx, '❌ کد تخفیف به حداکثر استفاده رسیده.', mainMenu());
  }

  const userId = ctx.from.id;
  const currentWallet = getWallet(userId);
  const originalPrice = plan.price;
  const discountAmount = Math.round(originalPrice * discount.percent / 100);
  const finalPrice = originalPrice - discountAmount;

  if (currentWallet < finalPrice) {
    return ctx.reply(`❌ موجودی کیف پول شما کافی نیست.\nموجودی: ${formatNumber(currentWallet)} تومان\nنیاز: ${formatNumber(finalPrice)} تومان`, mainMenu());
  }

  db.prepare('UPDATE users SET wallet = wallet - ? WHERE user_id = ?').run(finalPrice, userId);
  db.prepare('INSERT INTO orders (user_id, plan_name, plan_gb, validity, price, status, panel) VALUES (?, ?, ?, ?, ?, ?, ?)').run(
    userId, plan.name, plan.gb, plan.validity, finalPrice, 'pending', panel
  );
  db.prepare('UPDATE discount_codes SET used_count = used_count + 1 WHERE id = ?').run(discount.id);

  const order = db.prepare('SELECT id FROM orders WHERE user_id = ? ORDER BY id DESC LIMIT 1').get(userId);

  // Auto-deliver immediately
  const delivered = await autoDeliverOrder(order.id, ctx);
  const panelData2 = getPanelByName(panel);
  const panelLabel2 = panelData2 ? panelData2.display_name : panel;

  const adminMsg = orderAdminNotification(ctx, {
    configName: delivered && delivered.panelUsername,
    panelName: panelLabel2,
    volume: `${plan.gb} GB`,
  });
  bot.telegram.sendMessage(ADMIN_ID, adminMsg.text, {
    parse_mode: 'Markdown',
    reply_markup: adminMsg.reply_markup,
  });
});

// تاریخ و زمان فارسی (ذخیره در دیتابیس به UTC است → +۳:۳۰ وقت تهران)
function persianDateTimeParts(dateInput) {
  const shifted = new Date(new Date(dateInput).getTime() + TEHRAN_OFFSET_MIN * 60000);
  const parts = new Intl.DateTimeFormat('fa-IR', {
    timeZone: 'UTC', year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
  }).formatToParts(shifted);
  const get = (t) => (parts.find((p) => p.type === t) || {}).value || '';
  return {
    date: `${get('year')}/${get('month')}/${get('day')}`,
    time: `${get('hour')}:${get('minute')}:${get('second')}`,
  };
}

// اعلان جزئیات سفارش / تست رایگان برای ادمین (کارت جزئیات + دکمه مدیریت کاربر)
function orderAdminNotification(ctx, opts = {}) {
  const userId = ctx.from.id;
  const now = persianDateTimeParts(new Date());
  const vol = opts.volume || '---';
  return {
    text:
      (opts.title || '🎉 *جزئیات سفارش جدید ربات شما ثبت شد.*') + '\n\n' +
      `» ▪️ آیدی عددی کاربر: ${userId}\n` +
      `» ▪️ نام کاربری کاربر: @${escapeMarkdown(ctx.from.username || 'ندارد')}\n` +
      `» ▪️ اسم کانفیگ: ${escapeMarkdown(opts.configName || '---')}\n` +
      `» ▪️ نام کاربر: ${escapeMarkdown(ctx.from.first_name || 'ندارد')}\n` +
      `» ▪️ موقعیت سرویس 🚀: ${escapeMarkdown(opts.panelName || '---')}\n` +
      `» ▪️ حجم خریداری شده: ${escapeMarkdown(vol)}\n` +
      `» ▪️ زمان خرید: ${now.date} ${now.time}`,
    ...Markup.inlineKeyboard([
      [Markup.button.callback('🧑‍💻 مدیریت کاربر', `order_manage_user_${userId}`)],
    ]),
  };
}

bot.action(/^order_manage_user_(\d+)$/, (ctx) => {
  safeAnswer(ctx);
  if (ctx.from.id !== ADMIN_ID) return;
  const userId = Number(ctx.match[1]);
  // کارت جزئیات میماند و صفحه مدیریت کاربر به صورت پیام جدا ارسال میشود
  showUserDetailMsg(ctx, userId);
});

// متن مشخصات حساب کاربری (برای دکمه «کیف پول + شارژ» و دستور /wallet)
function accountInfoText(userId) {
  const u = db.prepare('SELECT first_name, created_at FROM users WHERE user_id = ?').get(userId) || {};
  const wallet = getWallet(userId);
  const services = db.prepare("SELECT COUNT(*) c FROM orders WHERE user_id = ? AND status = 'delivered'").get(userId).c;
  const invoices = db.prepare("SELECT COUNT(*) c FROM charges WHERE user_id = ? AND status = 'confirmed'").get(userId).c;
  const refs = db.prepare('SELECT COUNT(*) c FROM users WHERE referred_by = ?').get(userId).c;
  const reg = persianDateTimeParts(u.created_at || new Date());
  const now = persianDateTimeParts(new Date());

  return `🗂 *اطلاعات حساب کاربری شما :*\n\n` +
    `🪪 شناسه کاربری: ${userId}\n` +
    `👤 نام: ${escapeMarkdown(u.first_name || '---')}\n` +
    `⌚️زمان ثبت نام : ${reg.date} ${reg.time}\n` +
    `💰 موجودی: ${formatNumber(wallet)} تومان\n` +
    `🛒 تعداد سرویس های خریداری شده : ${services} عدد\n` +
    `📑 تعداد فاکتور های پرداخت شده : ${invoices} عدد\n` +
    `🤝 تعداد زیر مجموعه های شما : ${refs} نفر\n\n` +
    `📆 ${now.date} → ⏰ ${now.time}`;
}

bot.action('wallet', (ctx) => {
  safeAnswer(ctx);
  if (isBanned(ctx.from.id)) return;
  const text = accountInfoText(ctx.from.id);
  const buttons = [
    [b('➕ افزایش موجودی', 'add_balance', 'addBalance')],
    [b('بازگشت به منوی اصلی ◀️', 'back_to_menu', 'back')],
  ];
  safeEdit(ctx, text, { parse_mode: 'Markdown', ...Markup.inlineKeyboard(buttons) });
});

bot.action('add_balance', (ctx) => {
  safeAnswer(ctx);
  if (isBanned(ctx.from.id)) return;
  userState[ctx.from.id] = 'wait_amount';
  safeEdit(ctx,
    `💰 مبلغ مورد نظر برای شارژ را وارد کنید:\nحداقل: ${formatNumber(minCharge)} تومان\nحداکثر: ${formatNumber(maxCharge)} تومان`,
    Markup.inlineKeyboard([[b('بازگشت ◀️', 'back_to_menu', 'back')]])
  );
});

// === Broadcast: send admin's message (text/media/forward) to all users as-is ===
async function runBroadcast(ctx) {
  const msg = ctx.message;
  const allUsers = db.prepare('SELECT user_id FROM users WHERE banned = 0').all();
  let sent = 0;
  let failed = 0;
  ctx.reply(`📢 ارسال پیام همگانی شروع شد...\n👥 تعداد کاربران: ${allUsers.length}`);
  // If the admin forwarded a message, keep the "Forwarded from..." header
  const isForwarded = !!(msg.forward_origin || msg.forward_from || msg.forward_from_chat || msg.forward_sender_name);
  for (const u of allUsers) {
    try {
      if (isForwarded) {
        await bot.telegram.forwardMessage(u.user_id, msg.chat.id, msg.message_id);
      } else if (msg.text) {
        // No wrapper/prefix — send the text exactly as written
        try {
          await bot.telegram.sendMessage(u.user_id, msg.text, { parse_mode: 'Markdown' });
        } catch (_) {
          await bot.telegram.sendMessage(u.user_id, msg.text);
        }
      } else {
        // photo / video / document / sticker etc. — copy without forward header
        await bot.telegram.copyMessage(u.user_id, msg.chat.id, msg.message_id);
      }
      sent++;
    } catch (_) { failed++; }
    // Rate limiting: pause every 20 messages to avoid Telegram flood
    if (sent > 0 && sent % 20 === 0) await new Promise(r => setTimeout(r, 1500));
  }
  ctx.reply(`📢 ارسال پیام همگانی کامل شد.\n✅ موفق: ${sent}\n❌ ناموفق: ${failed}`);
  delete adminState[ctx.from.id];
}

// Intercept ANY admin message (text, photo, video, document, forward...) during broadcast state
bot.use(async (ctx, next) => {
  if (ctx.message && ctx.from && ctx.from.id === ADMIN_ID &&
      adminState[ADMIN_ID] && adminState[ADMIN_ID].action === 'broadcast') {
    try {
      await runBroadcast(ctx);
    } catch (err) {
      console.error('Broadcast error:', err);
      ctx.reply('❌ خطا در ارسال پیام همگانی.');
      delete adminState[ADMIN_ID];
    }
    return;
  }
  return next();
});

// Feature 1: Handle photo for welcome image
bot.on('photo', async (ctx) => {
  const userId = ctx.from.id;

  // Admin welcome image
  if (userId === ADMIN_ID && adminState[userId] && adminState[userId].action === 'edit_setting_welcome_image') {
    const photo = ctx.message.photo[ctx.message.photo.length - 1];
    const fileId = photo.file_id;

    welcomeImage = fileId;
    saveSettings();
    delete adminState[userId];

    ctx.reply('✅ تصویر خوش‌آمدگویی با موفقیت تنظیم شد!');
    try {
      await ctx.reply(adminBotSettingsText(), { parse_mode: 'Markdown', ...adminBotSettingsKeyboard() });
    } catch (_) {
      await ctx.reply(adminBotSettingsText().replace(/[*_`]/g, ''), { ...adminBotSettingsKeyboard() });
    }
    return;
  }

  // Admin trial QR
  if (userId === ADMIN_ID && adminState[userId] && adminState[userId].action === 'add_trial_qr') {
    const fileId = ctx.message.photo[ctx.message.photo.length - 1].file_id;
    adminState[userId].qrFileId = fileId;
    adminState[userId].action = 'add_trial_link';
    ctx.reply('✅ QR کد دریافت شد.\n\nمرحله ۲: لینک اشتراک را ارسال کنید:');
    return;
  }

  // User charge receipt
  if (botOff) {
    return ctx.reply('🔴 ربات در حال حاضر خاموش است.\nلطفاً بعداً تلاش کنید.');
  }

  const state = userState[ctx.from.id];
  if (state && state.action === 'wait_charge_receipt') {
    const charge = db.prepare('SELECT * FROM charges WHERE id = ? AND status = ?').get(state.chargeId, 'pending');
    if (!charge) {
      delete userState[ctx.from.id];
      return ctx.reply('❌ این درخواست قبلاً پردازش شده است.');
    }

    db.prepare('UPDATE charges SET status = ? WHERE id = ?').run('waiting_admin', state.chargeId);
    const receiptFileId = ctx.message.photo[ctx.message.photo.length - 1].file_id;

    const caption =
      `💰 *فیش شارژ جدید*\n\n` +
      `🆔 #${state.chargeId}\n` +
      `👤 کاربر: @${escapeMarkdown(ctx.from.username || 'ندارد')} (${ctx.from.id})\n` +
      `💵 مبلغ: ${formatNumber(charge.amount)} تومان`;

    try {
      await bot.telegram.sendPhoto(ADMIN_ID, receiptFileId, {
        caption,
        parse_mode: 'Markdown',
        ...Markup.inlineKeyboard([
          [{ text: '✅ تایید شارژ', callback_data: `admin_confirm_${state.chargeId}`, style: 'success' }],
          [{ text: '❌ رد شارژ', callback_data: `admin_reject_${state.chargeId}`, style: 'danger' }],
        ]),
      });
      console.log('[CHARGE] Receipt sent to admin for charge:', state.chargeId);
    } catch (err) {
      console.error('[CHARGE] Failed to send to admin:', err.message);
      return ctx.reply('❌ خطا در ارسال به ادمین. لطفاً دوباره تلاش کنید.');
    }

    ctx.reply('✅ فیش واریزی شما دریافت شد و به ادمین ارسال شد.\n⏳ منتظر تایید ادمین باشید...', mainMenu());
    delete userState[ctx.from.id];
    return;
  }

  // Support mode: forward user photo to admin (ONCE)
  if (userState[ctx.from.id] && userState[ctx.from.id].action === 'support_mode') {
    const photoFileId = ctx.message.photo[ctx.message.photo.length - 1].file_id;
    const orderCount = db.prepare('SELECT COUNT(*) as c FROM orders WHERE user_id = ?').get(ctx.from.id).c;
    const wallet = getWallet(ctx.from.id);
    const header =
      `📨 *درخواست پشتیبانی جدید (تصویر)*\n\n` +
      `👤 کاربر: @${escapeMarkdown(ctx.from.username || 'ندارد')}\n` +
      `🔹 آیدی عددی: \`${ctx.from.id}\`\n` +
      `🔹 نام: ${escapeMarkdown(ctx.from.first_name || 'ندارد')}\n` +
      `🔹 تعداد سفارشات: ${orderCount}\n` +
      `🔹 موجودی کیف پول: ${formatNumber(wallet)} تومان`;
    try {
      await bot.telegram.sendPhoto(ADMIN_ID, photoFileId, {
        caption: header,
        parse_mode: 'Markdown',
        reply_markup: {
          inline_keyboard: [[{ text: '✉️ پاسخ', callback_data: `admin_reply_support_${ctx.from.id}` }]],
        },
      });
      ctx.reply('✅ تصویر شما برای پشتیبانی ارسال شد. منتظر پاسخ باشید.', Markup.inlineKeyboard([
        [b('بازگشت به منوی اصلی ◀️', 'back_to_menu', 'back')],
      ]));
    } catch (e) {
      ctx.reply('❌ خطا در ارسال تصویر. لطفاً دوباره تلاش کنید یا با @' + ADMIN_USERNAME + ' تماس بگیرید.');
    }
    delete userState[ctx.from.id];
    return;
  }
});

// === In-app database restore (admin only) ===
// Admin taps "♻️ ریستور دیتابیس" then sends the backup .db as a DOCUMENT.
// The file is validated (SQLite + integrity + required tables + non-empty
// users) and only swapped in after explicit confirmation, so a wrong file
// can never wipe the live database.
bot.on('document', async (ctx) => {
  if (!ctx.from || ctx.from.id !== ADMIN_ID) return;
  const st = adminState[ADMIN_ID];
  if (!st || st.action !== 'restore_wait_file') return;

  const doc = ctx.message && ctx.message.document;
  if (!doc || !doc.file_name || !doc.file_name.toLowerCase().endsWith('.db')) {
    return ctx.reply('❌ لطفاً فایل دیتابیس (.db) را به صورت فایل ارسال کنید.');
  }
  if ((doc.file_size || 0) > 20 * 1024 * 1024) {
    return ctx.reply('❌ حجم فایل بیش از حد مجاز است (حداکثر ۲۰ مگابایت).');
  }

  const tmp = dbPath + '.restore-incoming';
  ctx.reply('⏳ در حال دریافت و بررسی فایل...');
  try {
    const link = await ctx.telegram.getFileLink(doc.file_id);
    await new Promise((resolve, reject) => {
      https.get(link.href, (res) => {
        if (res.statusCode !== 200) return reject(new Error('download failed: ' + res.statusCode));
        const ws = fs.createWriteStream(tmp);
        res.pipe(ws);
        ws.on('finish', () => ws.close(resolve));
        ws.on('error', reject);
      }).on('error', reject);
    });

    // Validate before touching anything live
    const vdb = new Database(tmp, { readonly: true });
    let summary = null;
    try {
      const iv = vdb.pragma('integrity_check', { simple: true });
      if (iv !== 'ok') throw new Error('integrity_check failed');
      const tables = vdb.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map(r => r.name);
      for (const t of ['users', 'orders', 'charges', 'plans', 'panels', 'settings']) {
        if (!tables.includes(t)) throw new Error('missing table: ' + t);
      }
      const users = vdb.prepare('SELECT COUNT(*) as c FROM users').get().c;
      const orders = vdb.prepare('SELECT COUNT(*) as c FROM orders').get().c;
      if (!users || users < 1) throw new Error('users table is empty');
      summary = { users, orders };
    } finally {
      try { vdb.close(); } catch (_) {}
    }

    adminState[ADMIN_ID] = { action: 'restore_confirm', file: tmp };
    return ctx.reply(
      `✅ فایل معتبر است:\n\n👥 کاربران: ${summary.users}\n📦 سفارشات: ${summary.orders}\n\n⚠️ با تایید، دیتابیس فعلی جایگزین می‌شود و ربات ری‌استارت می‌شود.`,
      Markup.inlineKeyboard([
        [Markup.button.callback('✅ اجرا و ری‌استارت', 'admin_restore_confirm')],
        [b('❌ لغو', 'back_to_menu', 'back')],
      ])
    );
  } catch (e) {
    try { fs.unlinkSync(tmp); } catch (_) {}
    console.error('[RESTORE] failed:', e.message);
    return ctx.reply('❌ فایل معتبر نیست: ' + e.message + '\nدوباره تلاش کنید یا لغو کنید.');
  }
});

// Admin shortcut: /setgroups <panelName> <id1,id2,...>
// Sets manual group_ids for a panel (used when auto-discovery can't read groups).
// Example: /setgroups tunnel 2,3,4,5,6,7
bot.hears(/^\/setgroups\s+(\S+)\s+(.+)$/, async (ctx) => {
  const userId = ctx.from.id;
  if (userId !== ADMIN_ID) return; // only admin
  const panelName = ctx.match[1];
  const ids = ctx.match[2].split(',').map(s => parseInt(s.trim(), 10)).filter(n => !isNaN(n) && n > 0);
  if (ids.length === 0) {
    return ctx.reply('❌ فرمت نادرست. مثال:\n/setgroups tunnel 2,3,4,5,6,7');
  }
  const panel = db.prepare('SELECT * FROM panels WHERE name = ?').get(panelName);
  if (!panel) {
    return ctx.reply(`❌ پنل «${panelName}» یافت نشد. پنل‌های موجود را چک کنید.`);
  }
  db.prepare('UPDATE panels SET group_ids = ? WHERE name = ?').run(JSON.stringify(ids), panelName);
  delete discoveredGroupIdsCache[panelName];
  // Clear token cache so next call re-reads creds
  if (panelTokenCache[panelName]) panelTokenCache[panelName] = { token: null, expiry: 0, detectedApiPath: null };
  ctx.reply(`✅ group_ids پنل «${panelName}» روی [${ids.join(', ')}] ست شد.`);
  return;
});

bot.on('text', async (ctx) => {
  const user = ensureUser(ctx);
  const userId = ctx.from.id;

  // ==================== تایید خودکار از پیامک بانکی ====================
  // پیامک واریز (فوروارد شده از گوشی ادمین یا اپ SMS Forwarder) را پردازش کن
  try {
    const smsAmount = parseDepositSms(ctx.message.text);
    if (smsAmount) {
      // تایید خودکار خاموش باشد → پیامک واریز اصلاً شناسایی نمی‌شود (بی‌صدا نادیده گرفته شود)
      if (settingsVal('smsAutoConfirm', 'true') === 'false') {
        console.log('[SMS_AUTO] disabled by admin — deposit SMS ignored silently');
        return;
      }
      const result = await tryAutoConfirmBySms(smsAmount);
      if (result && result.charge) {
        // پیامک معتبر بود و شارژ تایید شد — دیگه به هندلر عادی نرو
        await ctx.reply(
          `✅ *پیامک واریز شناسایی شد و شارژ تایید خودکار شد!*\n\n` +
          `🆔 شارژ #${result.charge.id}\n` +
          `👤 کاربر: \`${result.charge.user_id}\`\n` +
          `💵 مبلغ پیامک: *${formatNumber(smsAmount)}* تومان\n` +
          `💰 شارژ شده: *${formatNumber(result.charge.amount)}* تومان`,
          { parse_mode: 'Markdown' }
        );
        return;
      }
      // پیامک واریز بود ولی با هیچ شارژ در انتظاری تطبیق نداشت — فقط لاگ
      console.log(`[SMS_AUTO] deposit SMS parsed (${smsAmount} Toman) but no matching pending charge`);
    }
  } catch (e) {
    console.error('[SMS_AUTO] parse error:', e.message);
  }
  // ==================== پایان چک پیامک ====================

  if (userId === ADMIN_ID && adminState[userId]) {
    const state = adminState[userId];

    if (state.action === 'add_trial_qr') {
      if (ctx.message.text === 'رد کردن') {
        adminState[userId] = { action: 'add_trial_link' };
        return ctx.reply('✅ QR کد رد شد.\n\nمرحله ۲: لینک اشتراک را ارسال کنید:');
      }
      return ctx.reply('❌ لطفاً یک تصویر (QR کد) ارسال کنید.\nیا "رد کردن" تایپ کنید.');
    }

    if (state.action === 'add_trial_link') {
      const link = ctx.message.text.trim();
      if (!link.startsWith('http')) {
        return ctx.reply('❌ لطفاً یک لینک معتبر وارد کنید:');
      }
      if (state.qrFileId) {
        db.prepare('INSERT INTO free_trials (qr_file_id, sub_link) VALUES (?, ?)').run(state.qrFileId, link);
      } else {
        db.prepare('INSERT INTO free_trials (sub_link) VALUES (?)').run(link);
      }
      delete adminState[userId];
      ctx.reply(`✅ تست رایگان جدید اضافه شد.`);
      // Re-show free trials list (limited to avoid message-too-long errors)
      const allTrials = db.prepare('SELECT ft.*, u.username FROM free_trials ft LEFT JOIN users u ON ft.claimed_by = u.user_id ORDER BY ft.created_at DESC').all();
      const MAX_TRIALS = 15;
      const trials = allTrials.slice(0, MAX_TRIALS);
      const extraCount = allTrials.length - trials.length;
      let text = '🎁 مدیریت تست رایگان\n\n';
      trials.forEach((t) => {
        const status = t.claimed_by ? `📨 @${t.username || t.claimed_by}` : (t.active ? '✅ موجود' : '❌ غیرفعال');
        text += `#${t.id} | ${status}\n   🔗 \`${t.sub_link.substring(0, 35)}${t.sub_link.length > 35 ? '...' : ''}\`\n`;
      });
      if (extraCount > 0) text += `\n... و ${extraCount} مورد قدیمی‌تر`;
      const buttons = [[Markup.button.callback('➕ افزودن تست جدید', 'admin_add_trial')]];
      trials.forEach((t) => {
        buttons.push([
          Markup.button.callback('🗑️ حذف', `admin_delete_trial_${t.id}`),
        ]);
      });
      buttons.push([b('بازگشت ◀️', 'back_to_menu', 'back')]);
      return ctx.reply(text, Markup.inlineKeyboard(buttons));
    }

    if (state.action === 'manual_charge') {
      const amount = parseInt(ctx.message.text.replace(/[^0-9]/g, ''));
      if (isNaN(amount) || amount < 1000) {
        return ctx.reply('❌ مبلغ نامعتبر است. حداقل ۱,۰۰۰ تومان.');
      }
      db.prepare('UPDATE users SET wallet = wallet + ? WHERE user_id = ?').run(amount, state.targetUserId);
      db.prepare("INSERT INTO charges (user_id, amount, status) VALUES (?, ?, 'confirmed')").run(state.targetUserId, amount);
      ctx.reply(`✅ کاربر ${state.targetUserId} به مبلغ ${formatNumber(amount)} تومان شارژ شد.`);
      bot.telegram.sendMessage(state.targetUserId, `✅ کیف پول شما به مبلغ *${formatNumber(amount)} تومان* شارژ شد!\nموجودی فعلی: *${formatNumber(getWallet(state.targetUserId))}* تومان`, { parse_mode: 'Markdown' });
      delete adminState[userId];
      return;
    }

    if (state.action === 'manual_deduct') {
      const amount = parseInt(ctx.message.text.replace(/[^0-9]/g, ''));
      if (isNaN(amount) || amount < 1000) {
        return ctx.reply('❌ مبلغ نامعتبر است. حداقل ۱,۰۰۰ تومان.');
      }
      const currentWallet = getWallet(state.targetUserId);
      if (amount > currentWallet) {
        return ctx.reply(`❌ موجودی کیف پول کاربر کافی نیست.\nموجودی فعلی: ${formatNumber(currentWallet)} تومان`);
      }
      db.prepare('UPDATE users SET wallet = wallet - ? WHERE user_id = ?').run(amount, state.targetUserId);
      ctx.reply(`✅ ${formatNumber(amount)} تومان از کیف پول کاربر ${state.targetUserId} کسر شد.`);
      delete adminState[userId];
      return;
    }

    if (state.action === 'add_plan_name_gb') {
      const input = ctx.message.text.trim();
      const gbMatch = input.match(/(\d+)\s*[Gg][Bb]/);
      const gb = gbMatch ? parseInt(gbMatch[1]) : parseInt(input.replace(/[^0-9]/g, ''));
      const name = input;
      if (name.length < 1 || name.length > 50) {
        return ctx.reply('❌ نام پلن باید بین ۱ تا ۵۰ کاراکتر باشد.');
      }
      if (isNaN(gb) || gb < 1) {
        return ctx.reply('❌ حجم نامعتبر است. مثال: 20GB');
      }
      adminState[userId] = { action: 'add_plan_validity', name, gb, panel: state.panel, days: state.days };
      return ctx.reply(`✅ نام: ${name} | حجم: ${gb}GB\n\n📅 مدت اشتراک (روز) را وارد کنید:\n(مثال: 31 برای ۱ ماه)`);
    }

    if (state.action === 'add_plan_name') {
      const name = ctx.message.text.trim();
      if (name.length < 1 || name.length > 50) {
        return ctx.reply('❌ نام پلن باید بین ۱ تا ۵۰ کاراکتر باشد.');
      }
      adminState[userId] = { action: 'add_plan_gb', name, panel: state.panel, validity: state.validity };
      return ctx.reply('💾 حجم پلن (GB) را وارد کنید:');
    }

    if (state.action === 'add_plan_gb') {
      const gb = parseInt(ctx.message.text.replace(/[^0-9]/g, ''));
      if (isNaN(gb) || gb < 1) {
        return ctx.reply('❌ حجم نامعتبر است. یک عدد صحیح وارد کنید.');
      }
      adminState[userId] = { action: 'add_plan_price', name: state.name, gb, panel: state.panel, validity: state.validity };
      return ctx.reply('💰 قیمت (تومان) را وارد کنید:');
    }

    if (state.action === 'add_plan_validity') {
      const validity = parseInt(ctx.message.text.replace(/[^0-9]/g, ''));
      if (isNaN(validity) || validity < 1) {
        return ctx.reply('❌ مدت نامعتبر است. یک عدد صحیح وارد کنید.');
      }
      if (state.days && durationBucket(validity) !== state.days) {
        const [min, max] = durationRange(state.days);
        return ctx.reply(`❌ این مدت در بخش ${DURATION_LABELS[state.days]} نیست.\nلطفاً عددی بین ${min} تا ${max} روز وارد کنید (یا برگردید و از بخش درست اضافه کنید).`);
      }
      adminState[userId] = { action: 'add_plan_price', name: state.name, gb: state.gb, panel: state.panel, validity, days: state.days };
      return ctx.reply(`✅ نام: ${state.name} | حجم: ${state.gb}GB | مدت: ${validity} روز\n\n💰 قیمت (تومان) را وارد کنید:`);
    }

    if (state.action === 'add_plan_price') {
      const price = parseInt(ctx.message.text.replace(/[^0-9]/g, ''));
      if (isNaN(price) || price < 1000) {
        return ctx.reply('❌ قیمت نامعتبر است. حداقل ۱,۰۰۰ تومان.');
      }
      db.prepare('INSERT INTO plans (name, gb, validity, price, panel) VALUES (?, ?, ?, ?, ?)').run(state.name, state.gb, state.validity, price, state.panel);
      delete adminState[userId];
      const bucketNote = state.days ? ` (بخش ${DURATION_LABELS[state.days]})` : '';
      ctx.reply(`✅ پلن ${state.name} با موفقیت اضافه شد.${bucketNote}`);
      // Show all plans for this panel
      const plans = db.prepare('SELECT * FROM plans WHERE active = 1 AND panel = ? ORDER BY validity ASC, price ASC').all(state.panel);
      let text = `📦 پلن‌های پنل ${state.panel}\n\n`;
      plans.forEach(p => {
        text += `▫️ ${p.name} | ${p.gb}GB | ${p.validity} روز | ${formatNumber(p.price)} تومان\n`;
      });
      return ctx.reply(text);
    }

    if (state.action === 'edit_plan_name') {
      const name = ctx.message.text.trim();
      if (name.length < 1 || name.length > 50) {
        return ctx.reply('❌ نام پلن باید بین ۱ تا ۵۰ کاراکتر باشد.');
      }
      db.prepare('UPDATE plans SET name = ? WHERE id = ?').run(name, state.planId);
      const plan = db.prepare('SELECT * FROM plans WHERE id = ?').get(state.planId);
      delete adminState[userId];
      ctx.reply(`✅ نام پلن به ${name} تغییر یافت.`);
      return showPlanList(ctx, plan.panel);
    }

    if (state.action === 'edit_plan_gb') {
      const gb = parseInt(ctx.message.text.replace(/[^0-9]/g, ''));
      if (isNaN(gb) || gb < 1) {
        return ctx.reply('❌ حجم نامعتبر است. یک عدد صحیح وارد کنید.');
      }
      db.prepare('UPDATE plans SET gb = ? WHERE id = ?').run(gb, state.planId);
      const plan = db.prepare('SELECT * FROM plans WHERE id = ?').get(state.planId);
      delete adminState[userId];
      ctx.reply(`✅ حجم پلن به ${gb}GB تغییر یافت.`);
      return showPlanList(ctx, plan.panel);
    }

    if (state.action === 'edit_plan_validity') {
      const validity = parseInt(ctx.message.text.replace(/[^0-9]/g, ''));
      if (isNaN(validity) || validity < 1) {
        return ctx.reply('❌ مدت نامعتبر است. یک عدد صحیح وارد کنید.');
      }
      db.prepare('UPDATE plans SET validity = ? WHERE id = ?').run(validity, state.planId);
      const plan = db.prepare('SELECT * FROM plans WHERE id = ?').get(state.planId);
      delete adminState[userId];
      ctx.reply(`✅ مدت اعتبار پلن به ${validity} روز تغییر یافت.`);
      return showPlanList(ctx, plan.panel);
    }

    if (state.action === 'edit_plan_price') {
      const price = parseInt(ctx.message.text.replace(/[^0-9]/g, ''));
      if (isNaN(price) || price < 1000) {
        return ctx.reply('❌ قیمت نامعتبر است. حداقل ۱,۰۰۰ تومان.');
      }
      db.prepare('UPDATE plans SET price = ? WHERE id = ?').run(price, state.planId);
      const plan = db.prepare('SELECT * FROM plans WHERE id = ?').get(state.planId);
      delete adminState[userId];
      ctx.reply(`✅ قیمت پلن به ${formatNumber(price)} تومان تغییر یافت.`);
      return showPlanList(ctx, plan.panel);
    }

    if (state.action === 'edit_custom_pricing') {
      const cur = getCustomPricing(state.panel, state.days) || { price_per_gb: 0, min_gb: 1, max_gb: 100, validity: state.days, active: 0 };
      if (state.field === 'price') {
        const v = parseInt(ctx.message.text.replace(/[^0-9]/g, ''));
        if (isNaN(v) || v < 100) return ctx.reply('❌ قیمت نامعتبر است. حداقل ۱۰۰ تومان.');
        setCustomPricing(state.panel, state.days, v, cur.min_gb, cur.max_gb, cur.validity, cur.active);
      } else if (state.field === 'min') {
        const v = parseFloat(ctx.message.text.replace(/[^0-9.]/g, ''));
        if (isNaN(v) || v <= 0) return ctx.reply('❌ حجم نامعتبر است. یک عدد وارد کنید.');
        if (v > cur.max_gb) return ctx.reply(`❌ حداقل نمی‌تواند بیشتر از حداکثر (${cur.max_gb} گیگابایت) باشد.`);
        setCustomPricing(state.panel, state.days, cur.price_per_gb, v, cur.max_gb, cur.validity, cur.active);
      } else if (state.field === 'max') {
        const v = parseFloat(ctx.message.text.replace(/[^0-9.]/g, ''));
        if (isNaN(v) || v <= 0) return ctx.reply('❌ حجم نامعتبر است. یک عدد وارد کنید.');
        if (v < cur.min_gb) return ctx.reply(`❌ حداکثر نمی‌تواند کمتر از حداقل (${cur.min_gb} گیگابایت) باشد.`);
        setCustomPricing(state.panel, state.days, cur.price_per_gb, cur.min_gb, v, cur.validity, cur.active);
      } else if (state.field === 'days') {
        const v = parseInt(ctx.message.text.replace(/[^0-9]/g, ''));
        if (isNaN(v) || v < 1) return ctx.reply('❌ مدت نامعتبر است. یک عدد صحیح وارد کنید.');
        setCustomPricing(state.panel, state.days, cur.price_per_gb, cur.min_gb, cur.max_gb, v, cur.active);
      }
      delete adminState[userId];
      return showCustomPricingMenu(ctx, state.panel, state.days, true);
    }

    if (state.action === 'add_panel_name') {
      const name = ctx.message.text.trim().toLowerCase().replace(/[^a-z0-9_]/g, '');
      if (name.length < 2 || name.length > 30) {
        return ctx.reply('❌ نام پنل باید بین ۲ تا ۳۰ کاراکتر باشد (فقط حروف انگلیسی، اعداد و underscore).');
      }
      const existing = getPanelByName(name);
      if (existing) {
        return ctx.reply('❌ این نام پنل قبلاً استفاده شده است.');
      }
      adminState[userId] = { action: 'add_panel_display_name', name };
      return ctx.reply('✅ نام تایید شد.\n\nنام نمایشی پنل را وارد کنید:\n(مثال: پنل ویژه)');
    }

    if (state.action === 'add_panel_display_name') {
      const displayName = ctx.message.text.trim();
      if (displayName.length < 1 || displayName.length > 50) {
        return ctx.reply('❌ نام نمایشی باید بین ۱ تا ۵۰ کاراکتر باشد.');
      }
      adminState[userId] = { action: 'add_panel_description', name: state.name, display_name: displayName };
      return ctx.reply('توضیحات پنل را وارد کنید:\n(یا "رد کردن" برای بدون توضیحات)');
    }

    if (state.action === 'add_panel_description') {
      const description = ctx.message.text === 'رد کردن' ? null : ctx.message.text.trim();
      adminState[userId] = { action: 'add_panel_url', name: state.name, display_name: state.display_name, description };
      return ctx.reply('🔗 آدرس پنل (URL) را وارد کنید:\n(مثال: https://panel.example.com:2096\nیا "رد کردن" برای استفاده از تنظیمات پیش‌فرض)');
    }

    if (state.action === 'add_panel_url') {
      const url = ctx.message.text === 'رد کردن' ? '' : ctx.message.text.trim().replace(/\/+$/, '');
      adminState[userId] = { action: 'add_panel_username', name: state.name, display_name: state.display_name, description: state.description, url };
      return ctx.reply('👤 یوزرنیم پنل را وارد کنید:\n(یا "رد کردن" برای استفاده از تنظیمات پیش‌فرض)');
    }

    if (state.action === 'add_panel_username') {
      const username = ctx.message.text === 'رد کردن' ? '' : ctx.message.text.trim();
      adminState[userId] = { action: 'add_panel_password', name: state.name, display_name: state.display_name, description: state.description, url: state.url, username };
      return ctx.reply('🔒 پسورد پنل را وارد کنید:\n(یا "رد کردن" برای استفاده از تنظیمات پیش‌فرض)');
    }

    if (state.action === 'add_panel_password') {
      const password = ctx.message.text === 'رد کردن' ? '' : ctx.message.text.trim();
      db.prepare('INSERT INTO panels (name, display_name, description, url, username, password) VALUES (?, ?, ?, ?, ?, ?)')
        .run(state.name, state.display_name, state.description, state.url, state.username, password);
      delete adminState[userId];

      // Auto-discover groups for new panel
      let groupInfo = '';
      try {
        // Clear cache for this panel first
        delete discoveredGroupIdsCache[state.name];
        const discoveredGroups = await discoverGroupIds(state.name);
        if (discoveredGroups.length > 0) {
          db.prepare('UPDATE panels SET group_ids = ? WHERE name = ?').run(JSON.stringify(discoveredGroups), state.name);
          groupInfo = `\n📦 گروه‌ها: ${discoveredGroups.length} گروه (خودکار انتخاب شد)`;
        } else {
          groupInfo = '\n📦 گروه‌ها: همه (پیش‌فرض)';
        }
      } catch (e) {
        groupInfo = '\n📦 گروه‌ها: همه (پیش‌فرض)';
      }

      ctx.reply(`✅ پنل ${state.display_name} با موفقیت اضافه شد.${groupInfo}`);
      // Re-show panels list
      const panels = getAllPanels();
      let text = '🖥 مدیریت پنل‌ها\n\n';
      panels.forEach((p) => {
        const status = p.active ? '✅ فعال' : '❌ غیرفعال';
        const planCount = db.prepare("SELECT COUNT(*) as c FROM plans WHERE panel = ? AND active = 1").get(p.name).c;
        text += `#${p.id} | ${p.display_name} (${p.name}) | ${status} | ${planCount} پلن\n`;
        if (p.description) text += `   ${p.description}\n`;
      });
      const buttons = [[Markup.button.callback('➕ افزودن پنل جدید', 'admin_add_panel')]];
      panels.forEach((p) => {
        buttons.push([
          Markup.button.callback(`🔍 جزئیات #${p.id}`, `admin_panel_detail_${p.id}`),
          Markup.button.callback(`${p.active ? '❌ غیرفعال' : '✅ فعال'} #${p.id}`, `admin_toggle_panel_${p.id}`),
          Markup.button.callback('🗑️ حذف', `admin_delete_panel_${p.id}`),
        ]);
      });
      buttons.push([b('بازگشت ◀️', 'back_to_menu', 'back')]);
      return ctx.reply(text, Markup.inlineKeyboard(buttons));
    }

    if (state.action === 'edit_panel_display') {
      const displayName = ctx.message.text.trim();
      if (displayName.length < 1 || displayName.length > 50) {
        return ctx.reply('❌ نام نمایشی باید بین ۱ تا ۵۰ کاراکتر باشد.');
      }
      db.prepare('UPDATE panels SET display_name = ? WHERE id = ?').run(displayName, state.panelId);
      delete adminState[userId];
      const panel = db.prepare('SELECT * FROM panels WHERE id = ?').get(state.panelId);
      ctx.reply(`✅ نام نمایشی پنل به "${displayName}" تغییر یافت.`);
      // Re-show detail
      const planCount = db.prepare("SELECT COUNT(*) as c FROM plans WHERE panel = ? AND active = 1").get(panel.name).c;
      const totalPlanCount = db.prepare("SELECT COUNT(*) as c FROM plans WHERE panel = ?").get(panel.name).c;
      const orderCount = db.prepare("SELECT COUNT(*) as c FROM orders WHERE panel = ?").get(panel.name).c;
      const status = panel.active ? '✅ فعال' : '❌ غیرفعال';
      let text2 = '🔍 جزئیات پنل\n\n';
      text2 += `شناسه: #${panel.id}\n`;
      text2 += `نام: ${panel.name}\n`;
      text2 += `نام نمایشی: ${panel.display_name}\n`;
      text2 += `توضیحات: ${panel.description || '---'}\n`;
      text2 += `وضعیت: ${status}\n`;
      text2 += `پلن‌های فعال: ${planCount}\n`;
      text2 += `کل پلن‌ها: ${totalPlanCount}\n`;
      text2 += `سفارشات: ${orderCount}\n`;
      text2 += `تاریخ ایجاد: ${panel.created_at}\n`;
      const buttons = [
        [
          Markup.button.callback('📝 ویرایش نام نمایشی', `admin_edit_panel_display_${panel.id}`),
          Markup.button.callback('📝 ویرایش توضیحات', `admin_edit_panel_desc_${panel.id}`),
        ],
        [
          Markup.button.callback(`${panel.active ? '❌ غیرفعال' : '✅ فعال'} کردن`, `admin_toggle_panel_${panel.id}`),
          Markup.button.callback('🗑️ حذف', `admin_delete_panel_${panel.id}`),
        ],
        [b('بازگشت ◀️', 'admin_panels', 'back')],
      ];
      return ctx.reply(text2, Markup.inlineKeyboard(buttons));
    }

    if (state.action === 'edit_panel_desc') {
      const description = ctx.message.text === 'رد کردن' ? null : ctx.message.text.trim();
      db.prepare('UPDATE panels SET description = ? WHERE id = ?').run(description, state.panelId);
      delete adminState[userId];
      const panel = db.prepare('SELECT * FROM panels WHERE id = ?').get(state.panelId);
      ctx.reply(`✅ توضیحات پنل بروزرسانی شد.`);
      // Re-show detail
      const planCount = db.prepare("SELECT COUNT(*) as c FROM plans WHERE panel = ? AND active = 1").get(panel.name).c;
      const totalPlanCount = db.prepare("SELECT COUNT(*) as c FROM plans WHERE panel = ?").get(panel.name).c;
      const orderCount = db.prepare("SELECT COUNT(*) as c FROM orders WHERE panel = ?").get(panel.name).c;
      const status = panel.active ? '✅ فعال' : '❌ غیرفعال';
      let text3 = '🔍 جزئیات پنل\n\n';
      text3 += `شناسه: #${panel.id}\n`;
      text3 += `نام: ${panel.name}\n`;
      text3 += `نام نمایشی: ${panel.display_name}\n`;
      text3 += `توضیحات: ${panel.description || '---'}\n`;
      text3 += `وضعیت: ${status}\n`;
      text3 += `پلن‌های فعال: ${planCount}\n`;
      text3 += `کل پلن‌ها: ${totalPlanCount}\n`;
      text3 += `سفارشات: ${orderCount}\n`;
      text3 += `تاریخ ایجاد: ${panel.created_at}\n`;
      const buttons = [
        [
          Markup.button.callback('📝 ویرایش نام نمایشی', `admin_edit_panel_display_${panel.id}`),
          Markup.button.callback('📝 ویرایش توضیحات', `admin_edit_panel_desc_${panel.id}`),
        ],
        [
          Markup.button.callback('🔗 ویرایش URL', `admin_edit_panel_url_${panel.id}`),
          Markup.button.callback('👤 ویرایش یوزرنیم', `admin_edit_panel_username_${panel.id}`),
        ],
        [
          Markup.button.callback('🔒 ویرایش پسورد', `admin_edit_panel_password_${panel.id}`),
        ],
        [
          Markup.button.callback('📦 ویرایش گروه‌ها (IDs)', `admin_edit_panel_groups_${panel.id}`),
        ],
        [
          Markup.button.callback(`${panel.active ? '❌ غیرفعال' : '✅ فعال'} کردن`, `admin_toggle_panel_${panel.id}`),
          Markup.button.callback('🗑️ حذف', `admin_delete_panel_${panel.id}`),
        ],
        [b('بازگشت ◀️', 'admin_panels', 'back')],
      ];
      return ctx.reply(text3, Markup.inlineKeyboard(buttons));
    }

    if (state.action === 'edit_panel_url') {
      try {
        const url = ctx.message.text === 'رد کردن' ? '' : ctx.message.text.trim().replace(/\/+$/, '');
        if (!state.panelId) throw new Error('panelId missing in adminState');
        db.prepare('UPDATE panels SET url = ? WHERE id = ?').run(url, state.panelId);
        delete adminState[userId];
        const panel = db.prepare('SELECT * FROM panels WHERE id = ?').get(state.panelId);
        if (!panel) throw new Error('panel not found after update: ' + state.panelId);
        // Clear token cache for this panel
        panelTokenCache[panel.name] = { token: null, expiry: 0, detectedApiPath: null };
        ctx.reply(`✅ آدرس پنل بروزرسانی شد.`);
        // Re-show detail
        const planCount = db.prepare("SELECT COUNT(*) as c FROM plans WHERE panel = ? AND active = 1").get(panel.name).c;
        const totalPlanCount = db.prepare("SELECT COUNT(*) as c FROM plans WHERE panel = ?").get(panel.name).c;
        const orderCount = db.prepare("SELECT COUNT(*) as c FROM orders WHERE panel = ?").get(panel.name).c;
        const status = panel.active ? '✅ فعال' : '❌ غیرفعال';
        let text3 = '🔍 جزئیات پنل\n\n';
        text3 += `شناسه: #${panel.id}\n`;
        text3 += `نام: ${panel.name}\n`;
        text3 += `نام نمایشی: ${panel.display_name}\n`;
        text3 += `توضیحات: ${panel.description || '---'}\n`;
        text3 += `وضعیت: ${status}\n`;
        text3 += `پلن‌های فعال: ${planCount}\n`;
        text3 += `کل پلن‌ها: ${totalPlanCount}\n`;
        text3 += `سفارشات: ${orderCount}\n`;
        text3 += `تاریخ ایجاد: ${panel.created_at}\n`;
        const buttons = [
          [
            Markup.button.callback('📝 ویرایش نام نمایشی', `admin_edit_panel_display_${panel.id}`),
            Markup.button.callback('📝 ویرایش توضیحات', `admin_edit_panel_desc_${panel.id}`),
          ],
          [
            Markup.button.callback('🔗 ویرایش URL', `admin_edit_panel_url_${panel.id}`),
            Markup.button.callback('👤 ویرایش یوزرنیم', `admin_edit_panel_username_${panel.id}`),
          ],
          [
            Markup.button.callback('🔒 ویرایش پسورد', `admin_edit_panel_password_${panel.id}`),
          ],
          [
            Markup.button.callback('📦 ویرایش گروه‌ها (IDs)', `admin_edit_panel_groups_${panel.id}`),
          ],
          [
            Markup.button.callback(`${panel.active ? '❌ غیرفعال' : '✅ فعال'} کردن`, `admin_toggle_panel_${panel.id}`),
            Markup.button.callback('🗑️ حذف', `admin_delete_panel_${panel.id}`),
          ],
          [b('بازگشت ◀️', 'admin_panels', 'back')],
        ];
        return ctx.reply(text3, Markup.inlineKeyboard(buttons));
      } catch (e) {
        console.error('[EDIT_PANEL_URL] error:', e.message);
        delete adminState[userId];
        ctx.reply('❌ خطا در بروزرسانی آدرس پنل: ' + e.message);
      }
      return;
    }

    if (state.action === 'edit_panel_username') {
      const username = ctx.message.text === 'رد کردن' ? '' : ctx.message.text.trim();
      db.prepare('UPDATE panels SET username = ? WHERE id = ?').run(username, state.panelId);
      delete adminState[userId];
      const panel = db.prepare('SELECT * FROM panels WHERE id = ?').get(state.panelId);
      // Clear token cache for this panel
      panelTokenCache[panel.name] = { token: null, expiry: 0, detectedApiPath: null };
      ctx.reply(`✅ یوزرنیم پنل بروزرسانی شد.`);
      // Re-show detail
      const planCount = db.prepare("SELECT COUNT(*) as c FROM plans WHERE panel = ? AND active = 1").get(panel.name).c;
      const totalPlanCount = db.prepare("SELECT COUNT(*) as c FROM plans WHERE panel = ?").get(panel.name).c;
      const orderCount = db.prepare("SELECT COUNT(*) as c FROM orders WHERE panel = ?").get(panel.name).c;
      const status = panel.active ? '✅ فعال' : '❌ غیرفعال';
      let text3 = '🔍 جزئیات پنل\n\n';
      text3 += `شناسه: #${panel.id}\n`;
      text3 += `نام: ${panel.name}\n`;
      text3 += `نام نمایشی: ${panel.display_name}\n`;
      text3 += `توضیحات: ${panel.description || '---'}\n`;
      text3 += `وضعیت: ${status}\n`;
      text3 += `پلن‌های فعال: ${planCount}\n`;
      text3 += `کل پلن‌ها: ${totalPlanCount}\n`;
      text3 += `سفارشات: ${orderCount}\n`;
      text3 += `تاریخ ایجاد: ${panel.created_at}\n`;
      const buttons = [
        [
          Markup.button.callback('📝 ویرایش نام نمایشی', `admin_edit_panel_display_${panel.id}`),
          Markup.button.callback('📝 ویرایش توضیحات', `admin_edit_panel_desc_${panel.id}`),
        ],
        [
          Markup.button.callback('🔗 ویرایش URL', `admin_edit_panel_url_${panel.id}`),
          Markup.button.callback('👤 ویرایش یوزرنیم', `admin_edit_panel_username_${panel.id}`),
        ],
        [
          Markup.button.callback('🔒 ویرایش پسورد', `admin_edit_panel_password_${panel.id}`),
        ],
        [
          Markup.button.callback('📦 ویرایش گروه‌ها (IDs)', `admin_edit_panel_groups_${panel.id}`),
        ],
        [
          Markup.button.callback(`${panel.active ? '❌ غیرفعال' : '✅ فعال'} کردن`, `admin_toggle_panel_${panel.id}`),
          Markup.button.callback('🗑️ حذف', `admin_delete_panel_${panel.id}`),
        ],
        [b('بازگشت ◀️', 'admin_panels', 'back')],
      ];
      return ctx.reply(text3, Markup.inlineKeyboard(buttons));
    }

    if (state.action === 'edit_panel_password') {
      const password = ctx.message.text === 'رد کردن' ? '' : ctx.message.text.trim();
      db.prepare('UPDATE panels SET password = ? WHERE id = ?').run(password, state.panelId);
      delete adminState[userId];
      const panel = db.prepare('SELECT * FROM panels WHERE id = ?').get(state.panelId);
      // Clear token cache for this panel
      panelTokenCache[panel.name] = { token: null, expiry: 0, detectedApiPath: null };
      ctx.reply(`✅ پسورد پنل بروزرسانی شد.`);
      // Re-show detail
      const planCount = db.prepare("SELECT COUNT(*) as c FROM plans WHERE panel = ? AND active = 1").get(panel.name).c;
      const totalPlanCount = db.prepare("SELECT COUNT(*) as c FROM plans WHERE panel = ?").get(panel.name).c;
      const orderCount = db.prepare("SELECT COUNT(*) as c FROM orders WHERE panel = ?").get(panel.name).c;
      const status = panel.active ? '✅ فعال' : '❌ غیرفعال';
      let text3 = '🔍 جزئیات پنل\n\n';
      text3 += `شناسه: #${panel.id}\n`;
      text3 += `نام: ${panel.name}\n`;
      text3 += `نام نمایشی: ${panel.display_name}\n`;
      text3 += `توضیحات: ${panel.description || '---'}\n`;
      text3 += `وضعیت: ${status}\n`;
      text3 += `پلن‌های فعال: ${planCount}\n`;
      text3 += `کل پلن‌ها: ${totalPlanCount}\n`;
      text3 += `سفارشات: ${orderCount}\n`;
      text3 += `تاریخ ایجاد: ${panel.created_at}\n`;
      const buttons = [
        [
          Markup.button.callback('📝 ویرایش نام نمایشی', `admin_edit_panel_display_${panel.id}`),
          Markup.button.callback('📝 ویرایش توضیحات', `admin_edit_panel_desc_${panel.id}`),
        ],
        [
          Markup.button.callback('🔗 ویرایش URL', `admin_edit_panel_url_${panel.id}`),
          Markup.button.callback('👤 ویرایش یوزرنیم', `admin_edit_panel_username_${panel.id}`),
        ],
        [
          Markup.button.callback('🔒 ویرایش پسورد', `admin_edit_panel_password_${panel.id}`),
        ],
        [
          Markup.button.callback('📦 ویرایش گروه‌ها (IDs)', `admin_edit_panel_groups_${panel.id}`),
        ],
        [
          Markup.button.callback(`${panel.active ? '❌ غیرفعال' : '✅ فعال'} کردن`, `admin_toggle_panel_${panel.id}`),
          Markup.button.callback('🗑️ حذف', `admin_delete_panel_${panel.id}`),
        ],
        [b('بازگشت ◀️', 'admin_panels', 'back')],
      ];
      return ctx.reply(text3, Markup.inlineKeyboard(buttons));
    }

    if (state.action === 'edit_panel_groups') {
      const input = ctx.message.text.trim();
      let groupIds;
      if (input === 'رد کردن' || input === '' || input === 'پاک کن') {
        groupIds = null;
      } else {
        // Parse comma-separated IDs
        groupIds = input.split(',').map(s => parseInt(s.trim())).filter(n => !isNaN(n) && n > 0);
        if (groupIds.length === 0) {
          return ctx.reply('❌ هیچ ID معتبری وارد نشد. لطفاً اعداد را با کاما جدا کنید (مثال: 1,2,3)');
        }
        groupIds = JSON.stringify(groupIds);
      }
      db.prepare('UPDATE panels SET group_ids = ? WHERE id = ?').run(groupIds, state.panelId);
      delete adminState[userId];
      const panel = db.prepare('SELECT * FROM panels WHERE id = ?').get(state.panelId);
      // Clear token cache for this panel
      panelTokenCache[panel.name] = { token: null, expiry: 0, detectedApiPath: null };
      ctx.reply(`✅ گروه‌های پنل بروزرسانی شد.`);
      // Re-show detail
      const planCount = db.prepare("SELECT COUNT(*) as c FROM plans WHERE panel = ? AND active = 1").get(panel.name).c;
      const totalPlanCount = db.prepare("SELECT COUNT(*) as c FROM plans WHERE panel = ?").get(panel.name).c;
      const orderCount = db.prepare("SELECT COUNT(*) as c FROM orders WHERE panel = ?").get(panel.name).c;
      const status = panel.active ? '✅ فعال' : '❌ غیرفعال';
      let text3 = '🔍 جزئیات پنل\n\n';
      text3 += `شناسه: #${panel.id}\n`;
      text3 += `نام: ${panel.name}\n`;
      text3 += `نام نمایشی: ${panel.display_name}\n`;
      text3 += `توضیحات: ${panel.description || '---'}\n`;
      text3 += `وضعیت: ${status}\n`;
      text3 += `پلن‌های فعال: ${planCount}\n`;
      text3 += `کل پلن‌ها: ${totalPlanCount}\n`;
      text3 += `سفارشات: ${orderCount}\n`;
      text3 += `تاریخ ایجاد: ${panel.created_at}\n`;
      const buttons = [
        [
          Markup.button.callback('📝 ویرایش نام نمایشی', `admin_edit_panel_display_${panel.id}`),
          Markup.button.callback('📝 ویرایش توضیحات', `admin_edit_panel_desc_${panel.id}`),
        ],
        [
          Markup.button.callback('🔗 ویرایش URL', `admin_edit_panel_url_${panel.id}`),
          Markup.button.callback('👤 ویرایش یوزرنیم', `admin_edit_panel_username_${panel.id}`),
        ],
        [
          Markup.button.callback('🔒 ویرایش پسورد', `admin_edit_panel_password_${panel.id}`),
        ],
        [
          Markup.button.callback('📦 ویرایش گروه‌ها (IDs)', `admin_edit_panel_groups_${panel.id}`),
        ],
        [
          Markup.button.callback(`${panel.active ? '❌ غیرفعال' : '✅ فعال'} کردن`, `admin_toggle_panel_${panel.id}`),
          Markup.button.callback('🗑️ حذف', `admin_delete_panel_${panel.id}`),
        ],
        [b('بازگشت ◀️', 'admin_panels', 'back')],
      ];
      return ctx.reply(text3, Markup.inlineKeyboard(buttons));
    }

    if (state.action === 'search_user') {
      const query = ctx.message.text.trim();
      let user = null;

      if (/^\d+$/.test(query)) {
        user = db.prepare('SELECT * FROM users WHERE user_id = ?').get(Number(query));
      }
      if (!user) {
        user = db.prepare('SELECT * FROM users WHERE username = ? OR username = ?').get(query, query.replace('@', ''));
      }

      delete adminState[userId];

      if (!user) {
        return ctx.reply('❌ کاربری یافت نشد.', Markup.inlineKeyboard([
          [Markup.button.callback('🔍 جستجوی مجدد', 'admin_search_user')],
          [b('بازگشت ◀️', 'back_to_menu', 'back')],
        ]));
      }

      return showUserDetailMsg(ctx, user.user_id);
    }
  }

  // === Ban user with reason ===
  if (userId === ADMIN_ID && adminState[userId] && adminState[userId].action === 'ban_user_with_reason') {
    const targetId = adminState[userId].targetId;
    const reason = ctx.message.text.trim();
    const skip = (reason === 'رد کردن' || reason === 'حذف' || reason === 'بدون دلیل');
    const finalReason = skip ? null : reason;

    db.prepare('UPDATE users SET banned = 1, ban_reason = ? WHERE user_id = ?').run(finalReason, targetId);
    delete adminState[userId];

    const user = db.prepare('SELECT * FROM users WHERE user_id = ?').get(targetId);
    ctx.reply(`✅ کاربر @${escapeMarkdown(user.username || targetId)} مسدود شد.${finalReason ? `\n📝 دلیل: ${finalReason}` : ''}`);

    let userMsg = '❌ حساب شما توسط مدیر مسدود شد.';
    if (finalReason) userMsg += `\n📝 دلیل: ${finalReason}`;
    bot.telegram.sendMessage(targetId, userMsg).catch(() => {});

    // Re-show user detail
    return showUserDetailMsg(ctx, targetId);
  }

  // === Admin reply to support message ===
  if (userId === ADMIN_ID && adminState[userId] && adminState[userId].action === 'reply_support') {
    const targetId = adminState[userId].targetId;
    const message = ctx.message.text.trim();
    delete adminState[userId];
    try {
      await bot.telegram.sendMessage(targetId, `👤 پشتیبانی:\n\n${message}`, {
        parse_mode: 'Markdown',
        ...Markup.inlineKeyboard([
          [b('💬 پاسخ به پشتیبانی', 'user_reply_support', 'support')],
          [b('بازگشت به منوی اصلی ◀️', 'back_to_menu', 'back')],
        ]),
      });
      ctx.reply(`✅ پاسخ برای کاربر ${targetId} ارسال شد.`);
    } catch (e) {
      ctx.reply(`❌ خطا در ارسال پاسخ: ${e.message}`);
    }
    return;
  }

  // === Admin settings text input handlers ===
  if (userId === ADMIN_ID && adminState[userId] && adminState[userId].action === 'edit_setting_referral') {
    const val = parseInt(ctx.message.text.replace(/[^0-9]/g, ''));
    if (isNaN(val) || val < 0) return ctx.reply('❌ مبلغ نامعتبر است.');
    referralReward = val;
    saveSettings();
    delete adminState[userId];
    ctx.reply(`✅ پاداش دعوت به ${formatNumber(val)} تومان تغییر کرد.`);
    // Return to settings page
    try {
      await ctx.reply(adminBotSettingsText(), { parse_mode: 'Markdown', ...adminBotSettingsKeyboard() });
    } catch (_) {
      await ctx.reply(adminBotSettingsText().replace(/[*_`]/g, ''), { ...adminBotSettingsKeyboard() });
    }
    return;
  }

  if (userId === ADMIN_ID && adminState[userId] && adminState[userId].action === 'edit_setting_card_number') {
    CARD_NUMBER = ctx.message.text.trim();
    saveSettings();
    delete adminState[userId];
    ctx.reply(`✅ شماره کارت به ${CARD_NUMBER} تغییر کرد.`);
    try {
      await ctx.reply(adminBotSettingsText(), { parse_mode: 'Markdown', ...adminBotSettingsKeyboard() });
    } catch (_) {
      await ctx.reply(adminBotSettingsText().replace(/[*_`]/g, ''), { ...adminBotSettingsKeyboard() });
    }
    return;
  }

  if (userId === ADMIN_ID && adminState[userId] && adminState[userId].action === 'edit_setting_card_owner') {
    CARD_OWNER = ctx.message.text.trim();
    saveSettings();
    delete adminState[userId];
    ctx.reply(`✅ نام صاحب کارت به ${CARD_OWNER} تغییر کرد.`);
    try {
      await ctx.reply(adminBotSettingsText(), { parse_mode: 'Markdown', ...adminBotSettingsKeyboard() });
    } catch (_) {
      await ctx.reply(adminBotSettingsText().replace(/[*_`]/g, ''), { ...adminBotSettingsKeyboard() });
    }
    return;
  }

  if (userId === ADMIN_ID && adminState[userId] && adminState[userId].action === 'edit_setting_min_charge') {
    const val = parseInt(ctx.message.text.replace(/[^0-9]/g, ''));
    if (isNaN(val) || val < 100) return ctx.reply('❌ مبلغ نامعتبر است.');
    minCharge = val;
    saveSettings();
    delete adminState[userId];
    ctx.reply(`✅ حداقل شارژ به ${formatNumber(val)} تومان تغییر کرد.`);
    try {
      await ctx.reply(adminBotSettingsText(), { parse_mode: 'Markdown', ...adminBotSettingsKeyboard() });
    } catch (_) {
      await ctx.reply(adminBotSettingsText().replace(/[*_`]/g, ''), { ...adminBotSettingsKeyboard() });
    }
    return;
  }

  if (userId === ADMIN_ID && adminState[userId] && adminState[userId].action === 'edit_setting_max_charge') {
    const val = parseInt(ctx.message.text.replace(/[^0-9]/g, ''));
    if (isNaN(val) || val < 1000) return ctx.reply('❌ مبلغ نامعتبر است.');
    maxCharge = val;
    saveSettings();
    delete adminState[userId];
    ctx.reply(`✅ حداکثر شارژ به ${formatNumber(val)} تومان تغییر کرد.`);
    try {
      await ctx.reply(adminBotSettingsText(), { parse_mode: 'Markdown', ...adminBotSettingsKeyboard() });
    } catch (_) {
      await ctx.reply(adminBotSettingsText().replace(/[*_`]/g, ''), { ...adminBotSettingsKeyboard() });
    }
    return;
  }

  if (userId === ADMIN_ID && adminState[userId] && adminState[userId].action === 'edit_setting_welcome') {
    welcomeMessage = ctx.message.text;
    saveSettings();
    delete adminState[userId];
    ctx.reply(`✅ پیام خوش‌آمدگویی بروزرسانی شد.`);
    try {
      await ctx.reply(adminBotSettingsText(), { parse_mode: 'Markdown', ...adminBotSettingsKeyboard() });
    } catch (_) {
      await ctx.reply(adminBotSettingsText().replace(/[*_`]/g, ''), { ...adminBotSettingsKeyboard() });
    }
    return;
  }

  if (userId === ADMIN_ID && adminState[userId] && adminState[userId].action === 'edit_setting_channel_msg') {
    channelMessage = ctx.message.text;
    saveSettings();
    delete adminState[userId];
    ctx.reply(`✅ پیام عضویت اجباری بروزرسانی شد.`);
    try {
      await ctx.reply(adminBotSettingsText(), { parse_mode: 'Markdown', ...adminBotSettingsKeyboard() });
    } catch (_) {
      await ctx.reply(adminBotSettingsText().replace(/[*_`]/g, ''), { ...adminBotSettingsKeyboard() });
    }
    return;
  }

  if (userId === ADMIN_ID && adminState[userId] && adminState[userId].action === 'add_channel') {
    const chat = String(ctx.message.text || '').trim().replace(/^@/, '');
    if (!chat) return ctx.reply('❌ نام کانال/گروه معتبر نیست.');
    const chats = getMandatoryChats();
    chats.push(chat);
    setMandatoryChats(chats);
    delete adminState[userId];
    ctx.reply(`✅ ${escapeMarkdown(chatDisplay(chat))} اضافه شد.`);
    safeEdit(ctx, channelsSettingsText(), { parse_mode: 'Markdown', ...channelsSettingsKeyboard() });
    return;
  }

  if (userId === ADMIN_ID && adminState[userId] && adminState[userId].action === 'edit_setting_support') {
    ADMIN_USERNAME = ctx.message.text.trim().replace('@', '');
    saveSettings();
    delete adminState[userId];
    ctx.reply(`✅ نام کاربری پشتیبانی به @${ADMIN_USERNAME} تغییر کرد.`);
    try {
      await ctx.reply(adminBotSettingsText(), { parse_mode: 'Markdown', ...adminBotSettingsKeyboard() });
    } catch (_) {
      await ctx.reply(adminBotSettingsText().replace(/[*_`]/g, ''), { ...adminBotSettingsKeyboard() });
    }
    return;
  }

  if (userId === ADMIN_ID && adminState[userId] && adminState[userId].action === 'edit_setting_welcome_image') {
    const input = ctx.message.text.trim();
    if (input === 'حذف' || input === 'پاک کن' || input === 'حذف کن') {
      welcomeImage = '';
      saveSettings();
      delete adminState[userId];
      ctx.reply('✅ تصویر خوش‌آمدگویی حذف شد.');
      try {
        await ctx.reply(adminBotSettingsText(), { parse_mode: 'Markdown', ...adminBotSettingsKeyboard() });
      } catch (_) {
        await ctx.reply(adminBotSettingsText().replace(/[*_`]/g, ''), { ...adminBotSettingsKeyboard() });
      }
      return;
    }
    // If not delete, they need to send a photo, not text
    return ctx.reply('❌ لطفاً یک تصویر ارسال کنید (نه متن).\nیا "حذف" تایپ کنید.');
  }

  if (userId === ADMIN_ID && adminState[userId] && adminState[userId].action === 'edit_setting_panel_url') {
    PANEL_URL = ctx.message.text.trim().replace(/\/+$/, '');
    // Clear all panel token caches since global URL changed
    Object.keys(panelTokenCache).forEach(key => {
      panelTokenCache[key] = { token: null, expiry: 0, detectedApiPath: null };
    });
    saveSettings();
    const from = adminState[userId].from;
    delete adminState[userId];
    ctx.reply(`✅ آدرس پنل پیش‌فرض به \`${PANEL_URL}\` تغییر کرد.`, { parse_mode: 'Markdown' });
    // Return to quick panel menu if came from there
    if (from === 'admin_quick_panel') {
      return adminQuickPanel(ctx);
    }
    try {
      await ctx.reply(adminBotSettingsText(), { parse_mode: 'Markdown', ...adminBotSettingsKeyboard() });
    } catch (_) {
      await ctx.reply(adminBotSettingsText().replace(/[*_`]/g, ''), { ...adminBotSettingsKeyboard() });
    }
    return;
  }

  if (userId === ADMIN_ID && adminState[userId] && adminState[userId].action === 'edit_setting_panel_username') {
    PANEL_USERNAME = ctx.message.text.trim();
    // Clear all panel token caches since global username changed
    Object.keys(panelTokenCache).forEach(key => {
      panelTokenCache[key] = { token: null, expiry: 0, detectedApiPath: null };
    });
    saveSettings();
    const from = adminState[userId].from;
    delete adminState[userId];
    ctx.reply(`✅ یوزرنیم پنل پیش‌فرض به \`${PANEL_USERNAME}\` تغییر کرد.`, { parse_mode: 'Markdown' });
    // Return to quick panel menu if came from there
    if (from === 'admin_quick_panel') {
      return adminQuickPanel(ctx);
    }
    try {
      await ctx.reply(adminBotSettingsText(), { parse_mode: 'Markdown', ...adminBotSettingsKeyboard() });
    } catch (_) {
      await ctx.reply(adminBotSettingsText().replace(/[*_`]/g, ''), { ...adminBotSettingsKeyboard() });
    }
    return;
  }

  if (userId === ADMIN_ID && adminState[userId] && adminState[userId].action === 'edit_setting_panel_password') {
    PANEL_PASSWORD = ctx.message.text.trim();
    // Clear all panel token caches since global password changed
    Object.keys(panelTokenCache).forEach(key => {
      panelTokenCache[key] = { token: null, expiry: 0, detectedApiPath: null };
    });
    saveSettings();
    const from = adminState[userId].from;
    delete adminState[userId];
    ctx.reply('✅ پسورد پنل پیش‌فرض با موفقیت تغییر کرد.');
    // Return to quick panel menu if came from there
    if (from === 'admin_quick_panel') {
      return adminQuickPanel(ctx);
    }
    try {
      await ctx.reply(adminBotSettingsText(), { parse_mode: 'Markdown', ...adminBotSettingsKeyboard() });
    } catch (_) {
      await ctx.reply(adminBotSettingsText().replace(/[*_`]/g, ''), { ...adminBotSettingsKeyboard() });
    }
    return;
  }

  // === Discount Code Creation (3 steps) ===
  if (userId === ADMIN_ID && adminState[userId] && adminState[userId].action === 'add_discount_code') {
    const code = ctx.message.text.trim().toUpperCase();
    if (code.length < 3 || code.length > 20) return ctx.reply('❌ نام کد باید بین ۳ تا ۲۰ کاراکتر باشد.');
    const exists = db.prepare('SELECT id FROM discount_codes WHERE code = ?').get(code);
    if (exists) return ctx.reply('❌ این کد قبلاً وجود دارد. کد دیگری وارد کنید.');
    adminState[userId] = { action: 'add_discount_percent', code };
    return ctx.reply(`✅ کد: \`${code}\`\n\n💰 درصد تخفیف را وارد کنید:\n(مثال: 20 یعنی ۲۰٪ تخفیف)`, { parse_mode: 'Markdown' });
  }

  if (userId === ADMIN_ID && adminState[userId] && adminState[userId].action === 'add_discount_percent') {
    const percent = parseInt(ctx.message.text.replace(/[^0-9]/g, ''));
    if (isNaN(percent) || percent < 1 || percent > 99) return ctx.reply('❌ درصد باید بین ۱ تا ۹۹ باشد.');
    adminState[userId] = { action: 'add_discount_max_uses', code: adminState[userId].code, percent };
    return ctx.reply(`✅ کد: \`${adminState[userId].code}\` | تخفیف: ${percent}%\n\n🔢 حداکثر تعداد استفاده را وارد کنید:\n(-1 برای نامحدود)`, { parse_mode: 'Markdown' });
  }

  if (userId === ADMIN_ID && adminState[userId] && adminState[userId].action === 'add_discount_max_uses') {
    const maxUses = parseInt(ctx.message.text.replace(/[^0-9-]/g, ''));
    if (isNaN(maxUses) || maxUses < -1 || maxUses === 0) return ctx.reply('❌ مقدار نامعتبر است. عددی وارد کنید (یا -1 برای نامحدود).');
    const { code, percent } = adminState[userId];
    try {
      db.prepare('INSERT INTO discount_codes (code, percent, max_uses) VALUES (?, ?, ?)').run(code, percent, maxUses);
      delete adminState[userId];
      const usageText = maxUses === -1 ? 'نامحدود' : maxUses;
      // ۱) پیام جداگانه اطلاعات کد ساخته‌شده
      await ctx.reply(
        `✅ *کد تخفیف ساخته شد!*\n\n🏷️ کد: \`${code}\`\n💰 تخفیف: ${percent}%\n🔢 حداکثر استفاده: ${usageText}`,
        { parse_mode: 'Markdown' }
      );
      // ۲) لیست کامل کدها با دکمه‌ها (پیام جدا)
      await ctx.reply(discountCodesList(), { parse_mode: 'Markdown', ...discountCodesKeyboard() });
    } catch (err) {
      delete adminState[userId];
      ctx.reply('❌ خطا در ساخت کد: ' + err.message);
    }
    return;
  }

  if (isBanned(userId)) return ctx.reply('❌ حساب شما مسدود شده است.');

  if (botOff && userId !== ADMIN_ID) {
    return ctx.reply('🔴 ربات در حال حاضر خاموش است.\nلطفاً بعداً تلاش کنید.');
  }

  // === User Discount Code Input ===
  const userStateObj = userState[userId];
  if (userStateObj && typeof userStateObj === 'object' && userStateObj.action === 'wait_discount_code') {
    const code = ctx.message.text.trim().toUpperCase();
    const discount = db.prepare('SELECT * FROM discount_codes WHERE code = ? AND active = 1').get(code);
    if (!discount) {
      return ctx.reply('❌ کد تخفیف معتبر نیست یا غیرفعال است.\n\n📝 کد دیگری وارد کنید یا برگردید.', Markup.inlineKeyboard([
        [b('🔙 بازگشت به انتخاب پلن', 'buy_sub', 'backToPlans')],
      ]));
    }
    if (discount.max_uses !== -1 && discount.used_count >= discount.max_uses) {
      return ctx.reply('❌ این کد تخفیف به حداکثر استفاده رسیده است.', Markup.inlineKeyboard([
        [b('🔙 بازگشت', 'buy_sub', 'back')],
      ]));
    }
    const plan = getPlanById(userStateObj.planId);
    if (!plan || !plan.active) {
      delete userState[userId];
      return ctx.reply('❌ پلن یافت نشد.', mainMenu());
    }
    const originalPrice = plan.price;
    const discountAmount = Math.round(originalPrice * discount.percent / 100);
    const finalPrice = originalPrice - discountAmount;
    const wallet = getWallet(userId);

    const text =
      `📋 *جزئیات سفارش با تخفیف*\n\n` +
      `🔹 نام سرویس: ${escapeMarkdown(plan.name)}\n` +
      `🔹 مدت اعتبار: ${plan.validity} روز\n` +
      `🔹 قیمت اصلی: ${formatNumber(originalPrice)} تومان\n` +
      `🏷️ کد تخفیف: \`${code}\` (${discount.percent}%)\n` +
      `🔻 مبلغ تخفیف: -${formatNumber(discountAmount)} تومان\n` +
      `💰 قیمت نهایی: *${formatNumber(finalPrice)} تومان*\n` +
      `🔹 موجودی کیف پول شما: ${formatNumber(wallet)} تومان`;

    const payAction = `pay_discount_${plan.id}_${code}`;
    const buttons = [
      [b(`💳 پرداخت ${formatNumber(finalPrice)} تومان`, payAction, 'success')],
      [b('🔙 بازگشت به انتخاب پلن', 'buy_sub', 'backToPlans')],
    ];

    delete userState[userId];
    ctx.reply(text, { parse_mode: 'Markdown', ...Markup.inlineKeyboard(buttons) });
    return;
  }

  // === Custom volume order: user typed their desired GB ===
  if (userStateObj && typeof userStateObj === 'object' && userStateObj.action === 'wait_custom_gb') {
    const st = userStateObj;
    const cp = getCustomPricing(st.panel, st.days);
    if (!cp || !cp.active || cp.price_per_gb <= 0) {
      delete userState[userId];
      return ctx.reply('❌ خرید سفارشی در حال حاضر غیرفعال است.', mainMenu());
    }
    let gb = parseFloat(ctx.message.text.replace(/[^0-9.]/g, ''));
    if (isNaN(gb) || gb <= 0) {
      return ctx.reply(`❌ حجم نامعتبر است.\nیک عدد بین ${cp.min_gb} و ${cp.max_gb} گیگابایت وارد کنید.`);
    }
    gb = Math.round(gb * 100) / 100;
    if (gb < cp.min_gb || gb > cp.max_gb) {
      return ctx.reply(`❌ حجم خارج از محدوده مجاز است.\nمجاز: ${cp.min_gb} تا ${cp.max_gb} گیگابایت`);
    }
    const price = Math.round(cp.price_per_gb * gb);
    const wallet = getWallet(userId);
    const panelData = getPanelByName(st.panel);
    const panelLabel = panelData ? panelData.display_name : st.panel;
    userState[userId] = { action: 'custom_confirm', panel: st.panel, days: st.days, validity: cp.validity, gb, price };
    const text =
      `📋 *جزئیات سفارش سفارشی*\n\n` +
      `🔹 نام سرویس: سفارشی ${gb}GB\n` +
      `🔹 پنل: ${escapeMarkdown(panelLabel)}\n` +
      `🔹 مدت اعتبار: ${cp.validity} روز\n` +
      `🔹 حجم: ${gb} گیگابایت\n` +
      `🔹 قیمت هر گیگ: ${formatNumber(cp.price_per_gb)} تومان\n` +
      `💰 قیمت نهایی: *${formatNumber(price)} تومان*\n` +
      `🔹 موجودی کیف پول شما: ${formatNumber(wallet)} تومان`;
    ctx.reply(text, { parse_mode: 'Markdown', ...Markup.inlineKeyboard([
      [b('💳 پرداخت و دریافت سرویس', 'cpay', 'payment')],
      [b('🔙 بازگشت به انتخاب پلن', `select_${st.panel}`, 'back')],
    ]) });
    return;
  }

  if (userState[userId] === 'wait_amount') {
    const amount = parseInt(ctx.message.text.replace(/[^0-9]/g, ''));
    if (isNaN(amount) || amount < minCharge || amount > maxCharge) {
      return ctx.reply(`❌ مبلغ وارد شده معتبر نیست.\nلطفاً مبلغی بین ${formatNumber(minCharge)} تا ${formatNumber(maxCharge)} تومان وارد کنید.`);
    }

    // مبلغ منحصربفرد برای تایید خودکار: مبلغ درخواستی + کارمزد تصادفی
    // اگر تایید خودکار خاموش باشد: مبلغ رند، بدون کارمزد شناسایی
    const smsAutoOn = settingsVal('smsAutoConfirm', 'true') !== 'false';
    const payAmount = smsAutoOn ? generateUniquePayAmount(amount) : amount;

    db.prepare('INSERT INTO charges (user_id, amount, pay_amount) VALUES (?, ?, ?)').run(userId, amount, payAmount);
    const charge = db.prepare('SELECT id FROM charges WHERE user_id = ? AND status = ? ORDER BY id DESC LIMIT 1').get(userId, 'pending');

    userState[userId] = { action: 'wait_charge_receipt', chargeId: charge.id };

    const feeLine = smsAutoOn ? `🔧 کارمزد شناسایی: *${formatNumber(payAmount - amount)}* تومان\n` : '';
    // متن راهنما: در حالت روشن از تایید خودکار می‌گوید، در حالت خاموش فقط رسید می‌خواهد
    const payNote = smsAutoOn
      ? `⚠️ *دقیقاً ${formatNumber(payAmount)} تومان* واریز کنید تا پرداخت شما خودکار تایید شود.\n` +
        `پس از واریز، کیف پول شما ظرف چند ثانیه شارژ می‌شود.\n\n` +
        `_در صورت عدم تایید خودکار، می‌توانید تصویر فیش را نیز ارسال کنید._`
      : `⚠️ *دقیقاً ${formatNumber(payAmount)} تومان* واریز کنید.\n` +
        `پس از واریز، تصویر فیش را ارسال کنید تا پرداخت تایید شود.`;
    const text =
      `✅ *درخواست شارژ ثبت شد*\n\n` +
      `💵 مبلغ سفارش: *${formatNumber(amount)}* تومان\n` +
      feeLine +
      `💸 *مبلغ قابل واریز: ${formatNumber(payAmount)}* تومان\n\n` +
      `شماره کارت:\n\`${CARD_NUMBER}\`\n\n` +
      `به نام:\n*${escapeMarkdown(CARD_OWNER || '')}*\n\n` +
      payNote;

    const buttons = [
      [
        { text: 'کپی مبلغ (ریال)', copy_text: { text: String(Number(payAmount) * 10) } },
        { text: 'کپی شماره کارت', copy_text: { text: CARD_NUMBER || '' } },
      ],
      [b('لغو', 'cancel_charge', 'back')],
    ];

    ctx.reply(text, { parse_mode: 'Markdown', ...Markup.inlineKeyboard(buttons) });
    return;
  }

  // === Support mode: forward user text to admin (ONCE) ===
  if (userState[userId] && userState[userId].action === 'support_mode') {
    const orderCount = db.prepare('SELECT COUNT(*) as c FROM orders WHERE user_id = ?').get(userId).c;
    const wallet = getWallet(userId);

    const adminInfo =
      `📨 *درخواست پشتیبانی جدید*\n\n` +
      `👤 کاربر: @${escapeMarkdown(ctx.from.username || 'ندارد')}\n` +
      `🔹 آیدی عددی: \`${userId}\`\n` +
      `🔹 نام: ${escapeMarkdown(ctx.from.first_name || 'ندارد')}\n` +
      `🔹 تعداد سفارشات: ${orderCount}\n` +
      `🔹 موجودی کیف پول: ${formatNumber(wallet)} تومان\n\n` +
      `📝 پیام کاربر:\n"${escapeMarkdown(ctx.message.text)}"`;

    try {
      await bot.telegram.sendMessage(ADMIN_ID, adminInfo, {
        parse_mode: 'Markdown',
        reply_markup: {
          inline_keyboard: [[{ text: '✉️ پاسخ', callback_data: `admin_reply_support_${userId}` }]],
        },
      });
      ctx.reply('✅ پیام شما برای پشتیبانی ارسال شد. منتظر پاسخ باشید.', Markup.inlineKeyboard([
        [b('بازگشت به منوی اصلی ◀️', 'back_to_menu', 'back')],
      ]));
    } catch (e) {
      ctx.reply('❌ خطا در ارسال پیام. لطفاً دوباره تلاش کنید یا با @' + ADMIN_USERNAME + ' تماس بگیرید.');
    }
    delete userState[userId]; // clear so repeated messages won't spam admin
    return;
  }

});

bot.action(/^admin_confirm_(\d+)$/, (ctx) => {
  safeAnswer(ctx);
  if (ctx.from.id !== ADMIN_ID) return;

  const chargeId = Number(ctx.match[1]);
  const charge = db.prepare('SELECT * FROM charges WHERE id = ? AND status = ?').get(chargeId, 'waiting_admin');

  if (!charge) {
    return safeEdit(ctx,'❌ این درخواست قبلاً پردازش شده است.');
  }

  db.prepare('UPDATE charges SET status = ? WHERE id = ?').run('confirmed', chargeId);
  db.prepare('UPDATE users SET wallet = wallet + ? WHERE user_id = ?').run(charge.amount, charge.user_id);

  safeEdit(ctx, `✅ شارژ با موفقیت تایید شد.\nکاربر ${charge.user_id} به مبلغ ${formatNumber(charge.amount)} تومان شارژ شد.`, { reply_markup: { inline_keyboard: [] } });

  bot.telegram.sendMessage(
    charge.user_id,
    `✅ کیف پول شما به مبلغ *${formatNumber(charge.amount)} تومان* شارژ شد!\n\nموجودی فعلی: *${formatNumber(getWallet(charge.user_id))}* تومان`,
    { parse_mode: 'Markdown', ...mainMenu() }
  ).catch((e) => console.error('[CHARGE] notify user failed:', e.message));
});

bot.action(/^admin_reject_(\d+)$/, (ctx) => {
  safeAnswer(ctx);
  if (ctx.from.id !== ADMIN_ID) return;

  const chargeId = Number(ctx.match[1]);
  const charge = db.prepare('SELECT * FROM charges WHERE id = ? AND status = ?').get(chargeId, 'waiting_admin');

  if (!charge) {
    return safeEdit(ctx,'❌ این درخواست قبلاً پردازش شده است.');
  }

  db.prepare('UPDATE charges SET status = ? WHERE id = ?').run('rejected', chargeId);
  safeEdit(ctx, `❌ شارژ کاربر ${charge.user_id} رد شد.`, { reply_markup: { inline_keyboard: [] } });
  bot.telegram.sendMessage(charge.user_id, '❌ پرداخت شما توسط ادمین تایید نشد.\nلطفاً با پشتیبانی تماس بگیرید.', mainMenu())
    .catch((e) => console.error('[CHARGE] notify reject failed:', e.message));
});

bot.action(/^admin_order_reject_(\d+)$/, (ctx) => {
  safeAnswer(ctx);
  if (ctx.from.id !== ADMIN_ID) return;

  const orderId = Number(ctx.match[1]);
  const order = db.prepare('SELECT * FROM orders WHERE id = ? AND status = ?').get(orderId, 'pending');

  if (!order) {
    return safeEdit(ctx,'❌ این سفارش قبلاً پردازش شده است.');
  }

  db.prepare("UPDATE orders SET status = 'rejected' WHERE id = ?").run(orderId);
  db.prepare('UPDATE users SET wallet = wallet + ? WHERE user_id = ?').run(order.price, order.user_id);

  safeEdit(ctx, `❌ سفارش #${orderId} رد شد. مبلغ ${formatNumber(order.price)} تومان به کیف پول کاربر برگردانده شد.`, { reply_markup: { inline_keyboard: [] } });
  bot.telegram.sendMessage(order.user_id, '❌ سفارش شما توسط ادمین رد شد.\nمبلغ به کیف پول شما بازگردانده شد.', mainMenu())
    .catch((e) => console.error('[ORDER] notify reject failed:', e.message));
});

bot.action(/^admin_order_retry_(\d+)$/, async (ctx) => {
  safeAnswer(ctx);
  if (ctx.from.id !== ADMIN_ID) return;

  const orderId = Number(ctx.match[1]);
  const order = db.prepare('SELECT * FROM orders WHERE id = ? AND status = ?').get(orderId, 'pending');

  if (!order) {
    return safeEdit(ctx, '❌ این سفارش در انتظار نیست (قبلاً پردازش شده است).');
  }

  await safeEdit(ctx, `🔄 در حال تلاش مجدد برای تحویل سفارش #${orderId}...\n⏳ لطفاً صبر کنید.`);
  const result = await autoDeliverOrder(orderId, null, { quiet: true });

  if (result && result.ok) {
    return safeEdit(ctx, `✅ سفارش #${orderId} با موفقیت تحویل داده شد و برای کاربر ارسال شد.`);
  }
  return safeEdit(ctx, `❌ تحویل مجدد سفارش #${orderId} ناموفق بود.\n\nخطا: ${result && result.error ? result.error : 'نامشخص'}\n\nمی‌توانید دوباره تلاش کنید یا دستی تحویل دهید.`);
});

bot.action('prices', (ctx) => {
  safeAnswer(ctx);
  safeEdit(ctx, '💰 *لیست قیمت‌ها*\n\nمدت اشتراک را انتخاب کنید:', {
    parse_mode: 'Markdown',
    ...Markup.inlineKeyboard([
      [Markup.button.callback('📅 قیمت ۱ ماهه', 'show_prices_1m')],
      [Markup.button.callback('📅 قیمت ۲ ماهه', 'show_prices_2m')],
      [b('بازگشت به منوی اصلی ◀️', 'back_to_menu', 'back')],
    ]),
  });
});

bot.action('show_prices_1m', (ctx) => {
  safeAnswer(ctx);
  const panels = getActivePanels();
  const validity = 31;

  let text = '💰 *لیست قیمت ۱ ماهه*\n';
  text += '━━━━━━━━━━━━━━━━━━\n\n';

  panels.forEach((panel) => {
    const plans = db.prepare('SELECT * FROM plans WHERE active = 1 AND panel = ? AND validity = ? ORDER BY price ASC').all(panel.name, validity);
    if (plans.length > 0) {
      text += `🔹 *${escapeMarkdown(panel.display_name)}*\n`;
      plans.forEach((p) => {
        text += `▫️ ${p.gb}GB | ${p.validity} روز | ${formatNumber(p.price)} تومان\n`;
      });
      text += '\n';
    }
  });

  if (panels.length === 0) {
    text += 'پلنی موجود نیست.\n\n';
  }

  text += '━━━━━━━━━━━━━━━━━━\n';
  text += '⚠️ قیمت‌ها به تومان می‌باشند.';
  const buttons = [[b('بازگشت ◀️', 'prices', 'back')]];
  safeEdit(ctx, text, { parse_mode: 'Markdown', ...Markup.inlineKeyboard(buttons) });
});

bot.action('show_prices_2m', (ctx) => {
  safeAnswer(ctx);
  const panels = getActivePanels();
  const validity = 60;

  let text = '💰 *لیست قیمت ۲ ماهه*\n';
  text += '━━━━━━━━━━━━━━━━━━\n\n';

  panels.forEach((panel) => {
    const plans = db.prepare('SELECT * FROM plans WHERE active = 1 AND panel = ? AND validity = ? ORDER BY price ASC').all(panel.name, validity);
    if (plans.length > 0) {
      text += `🔹 *${escapeMarkdown(panel.display_name)}*\n`;
      plans.forEach((p) => {
        text += `▫️ ${p.gb}GB | ${p.validity} روز | ${formatNumber(p.price)} تومان\n`;
      });
      text += '\n';
    }
  });

  if (panels.length === 0) {
    text += 'پلنی موجود نیست.\n\n';
  }

  text += '━━━━━━━━━━━━━━━━━━\n';
  text += '⚠️ قیمت‌ها به تومان می‌باشند.';
  const buttons = [[b('بازگشت ◀️', 'prices', 'back')]];
  safeEdit(ctx, text, { parse_mode: 'Markdown', ...Markup.inlineKeyboard(buttons) });
});

bot.action('my_services', async (ctx) => {
  if (isBanned(ctx.from.id)) return;
  try { await ctx.answerCbQuery(); } catch (_) {}
  const userId = ctx.from.id;

  // Purchased services (show panel username as saved on the panel)
  const orders = db.prepare("SELECT * FROM orders WHERE user_id = ? AND status = 'delivered' ORDER BY created_at DESC").all(userId);
  // Free trials claimed from the bot (expired/exhausted ones are auto-deactivated)
  const trials = db.prepare('SELECT ft.*, p.display_name as panel_display FROM free_trials ft LEFT JOIN panels p ON p.name = ft.panel WHERE ft.claimed_by = ? AND ft.active = 1 ORDER BY ft.created_at DESC').all(userId);

  if (orders.length === 0 && trials.length === 0) {
    const text = '🛍️ شما هنوز سرویسی ندارید.\n\n🎁 می‌توانید یک تست رایگان دریافت کنید!';
    const opts = Markup.inlineKeyboard([
      [b('🎁 تست رایگان', 'free_test', 'trials')],
      [b('🏠 بازگشت به منوی اصلی ◀️', 'back_to_menu', 'back')],
    ]);
    try { await ctx.reply(text, opts); } catch (_) {}
    return;
  }

  let text = '🛍️ <b>سرویس‌های شما</b>\n\nیک سرویس را انتخاب کنید:';
  const buttons = [];

  if (orders.length > 0) {
    text += '\n\n🛒 <b>خریداری‌شده:</b>\n';
    orders.forEach((o, i) => {
      const svcName = o.panel_username || o.plan_name;
      text += `${i + 1}. <code>${escapeHtml(svcName)}</code> | ${o.validity} روز\n`;
      const shortName = svcName.length > 22 ? svcName.substring(0, 22) + '…' : svcName;
      buttons.push([b(`${i + 1}. ${shortName} • ${o.validity} روز`, `service_detail_order_${o.id}`, 'serviceItem')]);
    });
  }

  if (trials.length > 0) {
    text += '\n🎁 <b>تست رایگان:</b>\n';
    trials.forEach((t, i) => {
      const svcName = t.panel_username || `#${t.id}`;
      const panelBit = t.panel_display ? ` (${t.panel_display})` : '';
      text += `${i + 1}. <code>${escapeHtml(svcName)}</code>${escapeHtml(panelBit)}\n`;
      const shortName = svcName.length > 24 ? svcName.substring(0, 24) + '…' : svcName;
      buttons.push([b(`🎁 ${shortName}`, `service_detail_trial_${t.id}`, 'trialItem')]);
    });
  }

  buttons.push([b('🏠 بازگشت به منوی اصلی ◀️', 'back_to_menu', 'back')]);

  const options = { parse_mode: 'HTML', ...Markup.inlineKeyboard(buttons) };

  try { 
    await ctx.reply(text, options); 
  } catch (err) {
    console.error('[MY_SERVICES] Reply FAILED:', err.message);
    try { await ctx.reply(text.replace(/<[^>]+>/g, ''), { ...Markup.inlineKeyboard(buttons) }); } catch (_) {}
  }
});

// Trial detail text in the requested layout (MB + hours, dynamic values).
// live: null | { volMB, remainMB, remainHours } (numbers, null when unknown)
function trialDetailText(trial, live) {
  const vol = live && Number.isFinite(live.volMB) && live.volMB > 0 ? Math.round(live.volMB) : 100;
  const remainMB = live && Number.isFinite(live.remainMB) && live.remainMB >= 0 ? Math.round(live.remainMB) : null;
  let remainH = live && Number.isFinite(live.remainHours) ? Math.max(0, Math.ceil(live.remainHours)) : null;
  if (remainH === null && trial.created_at) {
    const elapsedH = (Date.now() - new Date(trial.created_at).getTime()) / 3600000;
    if (isFinite(elapsedH)) remainH = Math.max(0, Math.floor(24 - elapsedH));
  }
  const title = `🧪 تست رایگان ${vol} مگابایت - 24 ساعت`;
  const sep = '━━━━━━━━━━━━━━━━━━━━';
  const total = `📊 حجم کل: ${vol} مگابایت`;
  const remain = `📤 حجم باقی‌مانده: ${remainMB !== null ? remainMB + ' مگابایت' : 'نامشخص'}`;
  const dur = '⏳ مدت سرویس: 24 ساعت';
  const left = `⌛ زمان باقی‌مانده: ${remainH !== null ? remainH + ' ساعت' : 'نامشخص'}`;
  const linkLabel = '🔗 لینک اشتراک:';
  const html =
    `${escapeHtml(title)}\n${sep}\n` +
    `${escapeHtml(total)}\n` +
    `${escapeHtml(remain)}\n` +
    `${escapeHtml(dur)}\n` +
    `${escapeHtml(left)}\n\n` +
    `${escapeHtml(linkLabel)}\n<code>${escapeHtml(trial.sub_link)}</code>`;
  const markdown =
    `${title}\n${sep}\n` +
    `${total}\n` +
    `${remain}\n` +
    `${dur}\n` +
    `${left}\n\n` +
    `${linkLabel}\n\`${trial.sub_link}\``;
  return { html, markdown };
}

// Remaining trial hours from the panel expire timestamp (unix seconds).
// Returns null when expire is missing/unusable (caller falls back to created_at).
function trialRemainHours(expire) {
  const e = Number(expire);
  if (!expire || !isFinite(e) || e <= 0) return null;
  return Math.max(0, Math.ceil((e - Date.now() / 1000) / 3600));
}

// Service detail for free trial
bot.action(/^service_detail_trial_(\d+)$/, async (ctx) => {
  if (isBanned(ctx.from.id)) return;
  try { await ctx.answerCbQuery(); } catch (_) {}
  const trialId = Number(ctx.match[1]);

  const trial = db.prepare('SELECT * FROM free_trials WHERE id = ? AND claimed_by = ?').get(trialId, ctx.from.id);
  if (!trial) {
    return safeEdit(ctx, '❌ تست رایگان یافت نشد.', mainMenu());
  }
  if (trial.active !== 1) {
    return safeEdit(ctx, '⌛ این تست رایگان منقضی شده و از فهرست حذف شده است.', mainMenu());
  }

  const buttons = [
    [Markup.button.callback('📱 دریافت QR کد', `qr_trial_${trialId}`)],
    [b('بازگشت ◀️', 'my_services', 'back')],
  ];

  // Show basic info immediately by editing the list message (single message, no duplicate)
  safeEdit(ctx, trialDetailText(trial, null).html, { parse_mode: 'HTML', ...Markup.inlineKeyboard(buttons) });
  console.log('[SERVICE_DETAIL_TRIAL] Basic info shown for trial:', trialId);

  // Fetch live info in background and update the SAME message
  try {
    const panelName = trial.panel || 'pasarguard';
    const lookupUsername = trial.panel_username || ('ft' + ctx.from.id);
    const userInfo = await Promise.race([
      fetchPanelUserInfo(panelName, lookupUsername),
      new Promise((_, reject) => setTimeout(() => reject(new Error('Timeout')), 8000))
    ]);
    if (userInfo && userInfo.username) {
      const live = {
        volMB: userInfo.data_limit ? userInfo.data_limit / (1024 * 1024) : null,
        remainMB: (userInfo.data_limit && userInfo.used_traffic !== undefined)
          ? Math.max(0, (userInfo.data_limit - userInfo.used_traffic) / (1024 * 1024)) : null,
        remainHours: trialRemainHours(userInfo.expire),
      };
      safeEdit(ctx, trialDetailText(trial, live).markdown, { parse_mode: 'Markdown', ...Markup.inlineKeyboard(buttons) });
    }
  } catch (err) {
    // Silent fail - basic info already shown
  }
});

// QR code handler for free trial - resend the trial QR code
bot.action(/^qr_trial_(\d+)$/, async (ctx) => {
  safeAnswer(ctx);
  if (isBanned(ctx.from.id)) return;
  const trialId = Number(ctx.match[1]);

  const trial = db.prepare('SELECT * FROM free_trials WHERE id = ? AND claimed_by = ?').get(trialId, ctx.from.id);
  if (!trial || !trial.sub_link) {
    return safeEdit(ctx, '❌ لینک اشتراک برای این تست ثبت نشده است.', mainMenu());
  }

  const qrUrl = `https://api.qrserver.com/v1/create-qr-code/?size=400x400&data=${encodeURIComponent(trial.sub_link)}`;
  try {
    await ctx.replyWithPhoto(qrUrl, {
      caption: `📱 QR کد تست رایگان` + (trial.panel_username ? `\n👤 \`${trial.panel_username}\`` : ''),
      parse_mode: 'Markdown',
    });
  } catch (e) {
    return safeEdit(ctx, '❌ خطا در دریافت QR کد. لطفاً دوباره تلاش کنید.');
  }
});

// Service detail for order
bot.action(/^service_detail_order_(\d+)$/, async (ctx) => {
  safeAnswer(ctx);
  if (isBanned(ctx.from.id)) return;
  const orderId = Number(ctx.match[1]);

  const order = db.prepare("SELECT * FROM orders WHERE id = ? AND user_id = ? AND status = 'delivered'").get(orderId, ctx.from.id);
  if (!order) {
    return safeEdit(ctx, '❌ سفارش یافت نشد.', mainMenu());
  }

  // Send QR code photo if available
  if (order.qr_file_id) {
    try {
      await ctx.replyWithPhoto(order.qr_file_id, {
        caption: `📱 QR کد سرویس: ${escapeMarkdown(order.plan_name)}`,
      });
    } catch (err) {}
  }

  // Try to fetch live data from panel
  let liveData = null;
  if (order.panel_username) {
    const panel = order.panel || 'pasarguard';
    liveData = await fetchPanelUserInfo(panel, order.panel_username);
  }

  let text = `📦 *${escapeMarkdown(order.plan_name)}*\n━━━━━━━━━━━━━━━━━━\n\n`;

  if (liveData) {
    // Live data from panel
    const dataLimitGB = liveData.data_limit ? (liveData.data_limit / (1024 * 1024 * 1024)).toFixed(1) : order.plan_gb;
    const usedGB = liveData.used_traffic ? (liveData.used_traffic / (1024 * 1024 * 1024)).toFixed(1) : '0';
    const totalGB = order.plan_gb;
    const usagePercent = Math.min(100, Math.round((usedGB / totalGB) * 100));

    let expireText = 'نامحدود';
    let remainingDays = 0;
    if (liveData.expire) {
      const expDate = new Date(liveData.expire);
      if (!isNaN(expDate.getTime()) && expDate.getTime() > 0) {
        remainingDays = Math.ceil((expDate - Date.now()) / (1024 * 60 * 60 * 24));
        expireText = `${expDate.toLocaleDateString('fa-IR')} (${remainingDays} روز باقی‌مانده)`;
      }
    }

    const statusText = liveData.status === 'active' ? '✅ فعال' : '❌ غیرفعال';

    // Create usage progress bar
    const barLength = 10;
    const filledBars = Math.round((usagePercent / 100) * barLength);
    const emptyBars = barLength - filledBars;
    const usageBar = '█'.repeat(filledBars) + '░'.repeat(emptyBars);

    // Create time progress bar
    const timePercent = order.validity > 0 ? Math.min(100, Math.round(((order.validity - remainingDays) / order.validity) * 100)) : 0;
    const timeFilled = Math.round((timePercent / 100) * barLength);
    const timeEmpty = barLength - timeFilled;
    const timeBar = '█'.repeat(timeFilled) + '░'.repeat(timeEmpty);

    text +=
      `👤 *نام کاربری پنل:* \`${liveData.username}\`\n` +
      `📊 *وضعیت:* ${statusText}\n\n` +
      `🗜 *حجم مصرف شده:*\n` +
      `\`${usageBar}\` ${usagePercent}%\n` +
      `${usedGB} گیگابایت از ${totalGB} گیگابایت\n` +
      `✅ باقی‌مانده: ${(totalGB - usedGB).toFixed(1)} گیگابایت\n\n` +
      `⏳ *زمان باقی‌مانده:*\n` +
      `\`${timeBar}\` ${timePercent}%\n` +
      `${expireText}\n\n` +
      (order.sub_link ? `🔗 *لینک اشتراک:*\n\`${order.sub_link}\`` : '');
  } else {
    // Fallback to DB data
    const createdDate = new Date(order.created_at).toLocaleDateString('fa-IR');
    const expiryDate = new Date(new Date(order.created_at).getTime() + order.validity * 24 * 60 * 60 * 1000).toLocaleDateString('fa-IR');

    // Calculate time progress
    const daysPassed = Math.floor((Date.now() - new Date(order.created_at).getTime()) / (1000 * 60 * 60 * 24));
    const timePercent = Math.min(100, Math.round((daysPassed / order.validity) * 100));
    const barLength = 10;
    const timeFilled = Math.round((timePercent / 100) * barLength);
    const timeEmpty = barLength - timeFilled;
    const timeBar = '█'.repeat(timeFilled) + '░'.repeat(timeEmpty);

    text +=
      `📅 تاریخ فعال‌سازی: ${createdDate}\n` +
      `📅 تاریخ انقضا: ${expiryDate}\n\n` +
      `⏱ *زمان سپری شده:*\n` +
      `\`${timeBar}\` ${timePercent}%\n` +
      `${daysPassed} روز از ${order.validity} روز\n\n` +
      `🗜 حجم اشتراک: ${order.plan_gb} گیگابایت\n` +
      `💰 مبلغ پرداختی: ${formatNumber(order.price)} تومان\n` +
      `🖥 پنل: 🔹 ${escapeMarkdown((getPanelByName(order.panel) || {}).display_name || order.panel || 'نامشخص')}\n` +
      (order.panel_username ? `\n👤 *نام کاربری:* \`${order.panel_username}\`` : '') +
      (order.sub_link ? `\n🔗 لینک اشتراک:\n\`${order.sub_link}\`` : '') +
      `\n\n⚠️ اطلاعات زنده از پنل دریافت نشد.`;
  }

  const buttons = [];

  // QR + delete side by side in one row (half-width buttons)
  const actionRow = [];
  if (order.sub_link) {
    actionRow.push(Markup.button.callback('📱 دریافت QR کد', `qr_service_${orderId}`));
  }
  actionRow.push(Markup.button.callback('🗑 حذف سرویس', `delete_service_${order.id}`));
  buttons.push(actionRow);
  buttons.push([b('بازگشت ◀️', 'my_services', 'back')]);

  safeEdit(ctx, text, { parse_mode: 'Markdown', ...Markup.inlineKeyboard(buttons) });
});

// QR code handler - resend the service QR code
bot.action(/^qr_service_(\d+)$/, async (ctx) => {
  safeAnswer(ctx);
  if (isBanned(ctx.from.id)) return;
  const orderId = Number(ctx.match[1]);

  const order = db.prepare("SELECT * FROM orders WHERE id = ? AND user_id = ? AND status = 'delivered'").get(orderId, ctx.from.id);
  if (!order || !order.sub_link) {
    return safeEdit(ctx, '❌ لینک اشتراک برای این سرویس ثبت نشده است.', mainMenu());
  }

  const qrUrl = `https://api.qrserver.com/v1/create-qr-code/?size=400x400&data=${encodeURIComponent(order.sub_link)}`;
  try {
    await ctx.replyWithPhoto(qrUrl, {
      caption: `📱 QR کد سرویس: ${escapeMarkdown(order.plan_name)}` + (order.panel_username ? `\n👤 \`${order.panel_username}\`` : ''),
      parse_mode: 'Markdown',
    });
  } catch (e) {
    return safeEdit(ctx, '❌ خطا در دریافت QR کد. لطفاً دوباره تلاش کنید.');
  }
});

// Delete service handler
bot.action(/^delete_service_(\d+)$/, async (ctx) => {
  safeAnswer(ctx);
  if (isBanned(ctx.from.id)) return;
  const orderId = Number(ctx.match[1]);

  const order = db.prepare("SELECT * FROM orders WHERE id = ? AND user_id = ? AND status = 'delivered'").get(orderId, ctx.from.id);
  if (!order) {
    return safeEdit(ctx, '❌ سرویس یافت نشد.', mainMenu());
  }

  // Confirmation
  safeEdit(ctx, `⚠️ آیا از حذف سرویس ${escapeMarkdown(order.plan_name)} اطمینان دارید?\n\nاین عمل قابل بازگشت نیست.`, {
    parse_mode: 'Markdown',
    ...Markup.inlineKeyboard([
      [Markup.button.callback('✅ بله، حذف شود', `confirm_delete_${orderId}`)],
      [b('❌ خیر، بازگشت', `service_detail_order_${orderId}`, 'backFromDelete')],
    ]),
  });
});

// Confirm delete handler
bot.action(/^confirm_delete_(\d+)$/, async (ctx) => {
  safeAnswer(ctx);
  if (isBanned(ctx.from.id)) return;
  const orderId = Number(ctx.match[1]);

  const order = db.prepare("SELECT * FROM orders WHERE id = ? AND user_id = ? AND status = 'delivered'").get(orderId, ctx.from.id);
  if (!order) {
    return safeEdit(ctx, '❌ سرویس یافت نشد.', mainMenu());
  }

  // Delete user from panel if panel_username exists
  if (order.panel_username) {
    try {
      const panel = order.panel || 'pasarguard';
      await panelApi(panel, 'DELETE', `/user/${order.panel_username}`);
    } catch (e) {}
  }

  // Delete from orders table
  db.prepare("DELETE FROM orders WHERE id = ?").run(orderId);

  safeEdit(ctx, `✅ سرویس ${escapeMarkdown(order.plan_name)} حذف شد.`, mainMenu());

  // Notify admin
  bot.telegram.sendMessage(ADMIN_ID,
    `🗑 سرویس #${orderId} توسط کاربر حذف شد\n👤 @${escapeMarkdown(ctx.from.username || 'ندارد')} (${ctx.from.id})\n🔹 ${escapeMarkdown(order.plan_name)}`,
    { parse_mode: 'Markdown' }
  ).catch(() => {});
});

// Copy link handler
bot.action(/^copy_link_(.+)$/, (ctx) => {
  safeAnswer(ctx, '🔗 لینک کپی شد! (در کلیپ‌بورد خودتان جایگذاری کنید)', true);
});

bot.action('renew_service', (ctx) => {
  safeAnswer(ctx);
  if (isBanned(ctx.from.id)) return;
  const orders = db.prepare("SELECT * FROM orders WHERE user_id = ? AND status = 'delivered' ORDER BY created_at DESC").all(ctx.from.id);

  if (orders.length === 0) {
    return safeEdit(ctx,'❌ شما سرویس فعالی ندارید.\nابتدا یک اشتراک خریداری کنید.', mainMenu());
  }

  const latest = orders[0];
  const plan = getPlanByGbValidity(latest.plan_gb, latest.validity, latest.panel || 'pasarguard');
  if (!plan) {
    return safeEdit(ctx,'❌ پلن یافت نشد.', mainMenu());
  }

  const wallet = getWallet(ctx.from.id);
  const canPay = wallet >= plan.price;

  const text =
    `♻️ *تمدید سرویس*\n\n` +
    `🔹 سرویس قبلی: ${escapeMarkdown(plan.name)}\n` +
    `🔹 مدت: ${plan.validity} روز\n` +
    `🔹 قیمت: ${formatNumber(plan.price)} تومان\n` +
    `💰 موجودی کیف پول: ${formatNumber(wallet)} تومان\n\n` +
    (canPay
      ? `✅ موجودی کافی است`
      : `❌ موجودی کافی نیست\nلطفاً ابتدا کیف پول خود را شارژ کنید`);

  const buttons = [];
  if (canPay) {
    buttons.push([Markup.button.callback(`💳 تمدید - ${formatNumber(plan.price)} تومان`, `payid_${plan.id}`)]);
  } else {
    buttons.push([b('💰 افزایش موجودی', 'add_balance', 'addBalance')]);
  }
  buttons.push([b('بازگشت ◀️', 'back_to_menu', 'back')]);

  safeEdit(ctx,text, { parse_mode: 'Markdown', ...Markup.inlineKeyboard(buttons) });
});

bot.action('support', (ctx) => {
  safeAnswer(ctx);
  userState[ctx.from.id] = { action: 'support_mode' };
  const text =
    `👤 پشتیبانی\n\n` +
    `پیام یا عکس خود را ارسال کنید، مستقیماً برای پشتیبانی فرستاده می‌شود.\n\n` +
    `⏰ پاسخگویی در ساعات کاری انجام می‌شود.`;

  safeEdit(ctx, text, {
    reply_markup: {
      inline_keyboard: [
        [{ text: 'بازگشت به منوی اصلی ◀️', callback_data: 'back_to_menu', style: buttonStyles ? 'danger' : undefined }],
      ],
    },
  });
});

// User taps "پاسخ به پشتیبانی" on an admin reply → re-enter support mode
bot.action('user_reply_support', (ctx) => {
  safeAnswer(ctx);
  userState[ctx.from.id] = { action: 'support_mode' };
  const text =
    `💬 پاسخ به پشتیبانی\n\n` +
    `پیام خود را ارسال کنید، مستقیماً برای پشتیبانی فرستاده می‌شود.`;

  safeEdit(ctx, text, {
    reply_markup: {
      inline_keyboard: [
        [{ text: 'بازگشت به منوی اصلی ◀️', callback_data: 'back_to_menu', style: buttonStyles ? 'danger' : undefined }],
      ],
    },
  });
});

bot.action('admin_dashboard', (ctx) => {
  safeAnswer(ctx);
  if (ctx.from.id !== ADMIN_ID) return;

  const totalUsers = db.prepare('SELECT COUNT(*) as c FROM users').get().c;
  const activeUsers = db.prepare('SELECT COUNT(*) as c FROM users WHERE banned = 0').get().c;
  const bannedUsers = db.prepare('SELECT COUNT(*) as c FROM users WHERE banned = 1').get().c;
  const newUsersToday = db.prepare("SELECT COUNT(*) as c FROM users WHERE date(created_at) = date('now')").get().c;
  const newUsersWeek = db.prepare("SELECT COUNT(*) as c FROM users WHERE created_at >= datetime('now', '-7 days')").get().c;

  const totalOrders = db.prepare('SELECT COUNT(*) as c FROM orders').get().c;
  const pendingOrders = db.prepare("SELECT COUNT(*) as c FROM orders WHERE status = 'pending'").get().c;
  const deliveredOrders = db.prepare("SELECT COUNT(*) as c FROM orders WHERE status = 'delivered'").get().c;
  const rejectedOrders = db.prepare("SELECT COUNT(*) as c FROM orders WHERE status = 'rejected'").get().c;

  const totalCharges = db.prepare('SELECT COUNT(*) as c FROM charges').get().c;
  const pendingCharges = db.prepare("SELECT COUNT(*) as c FROM charges WHERE status = 'waiting_admin'").get().c;
  const confirmedCharges = db.prepare("SELECT COUNT(*) as c FROM charges WHERE status = 'confirmed'").get().c;
  const rejectedCharges = db.prepare("SELECT COUNT(*) as c FROM charges WHERE status = 'rejected'").get().c;

  const totalRevenue = db.prepare("SELECT COALESCE(SUM(price), 0) as s FROM orders WHERE status = 'delivered'").get().s;
  const totalWalletBalance = db.prepare('SELECT COALESCE(SUM(wallet), 0) as s FROM users').get().s;
  const totalChargeAmount = db.prepare("SELECT COALESCE(SUM(amount), 0) as s FROM charges WHERE status = 'confirmed'").get().s;

  const todayOrders = db.prepare("SELECT COUNT(*) as c FROM orders WHERE date(created_at) = date('now')").get().c;
  const todayRevenue = db.prepare("SELECT COALESCE(SUM(price), 0) as s FROM orders WHERE status = 'delivered' AND date(created_at) = date('now')").get().s;
  const weekOrders = db.prepare("SELECT COUNT(*) as c FROM orders WHERE created_at >= datetime('now', '-7 days')").get().c;
  const weekRevenue = db.prepare("SELECT COALESCE(SUM(price), 0) as s FROM orders WHERE status = 'delivered' AND created_at >= datetime('now', '-7 days')").get().s;

  const topPlan = db.prepare("SELECT plan_name, COUNT(*) as c FROM orders WHERE status = 'delivered' GROUP BY plan_name ORDER BY c DESC LIMIT 1").get();

  let text = '📊 *داشبورد مدیریت*\n';
  text += '━━━━━━━━━━━━━━━━━━\n\n';

  text += '👥 *کاربران*\n';
  text += `   ▫️ کل: ${totalUsers}\n`;
  text += `   ▫️ فعال: ${activeUsers} | مسدود: ${bannedUsers}\n`;
  text += `   ▫️ امروز: ${newUsersToday} | هفته: ${newUsersWeek}\n\n`;

  const totalReferrals = db.prepare('SELECT COUNT(*) as c FROM users WHERE referred_by IS NOT NULL').get().c;
  text += '👥 *دعوت‌ها*\n';
  text += `   ▫️ کل دعوت شده: ${totalReferrals}\n\n`;

  text += '📋 *سفارشات*\n';
  text += `   ▫️ کل: ${totalOrders}\n`;
  text += `   ▫️ در انتظار: ${pendingOrders}\n`;
  text += `   ▫️ تحویل شده: ${deliveredOrders} | رد شده: ${rejectedOrders}\n`;
  text += `   ▫️ امروز: ${todayOrders} | هفته: ${weekOrders}\n\n`;

  text += '💰 *شارژها*\n';
  text += `   ▫️ کل: ${totalCharges}\n`;
  text += `   ▫️ در انتظار: ${pendingCharges}\n`;
  text += `   ▫️ تایید شده: ${confirmedCharges} | رد شده: ${rejectedCharges}\n\n`;

  text += '💵 *درآمد*\n';
  text += `   ▫️ کل درآمد: ${formatNumber(totalRevenue)} ت\n`;
  text += `   ▫️ درآمد امروز: ${formatNumber(todayRevenue)} ت\n`;
  text += `   ▫️ درآمد هفته: ${formatNumber(weekRevenue)} ت\n`;
  text += `   ▫️ کل شارژها: ${formatNumber(totalChargeAmount)} ت\n`;
  text += `   ▫️ موجودی کیف‌پول‌ها: ${formatNumber(totalWalletBalance)} ت\n\n`;

  if (topPlan) {
    text += '🔥 *پر فروش‌ترین پلن*\n';
    text += `   ▫️ ${escapeMarkdown(topPlan.plan_name)} (${topPlan.c} فروش)\n`;
  }

  const trialUsers = db.prepare("SELECT COUNT(DISTINCT user_id) as c FROM free_test_claims").get().c;
  const panelUsers = db.prepare("SELECT COUNT(*) as c FROM free_trials WHERE active = 1").get().c;
  text += '\n🎁 *تست رایگان*\n';
  text += `   ▫️ کاربرانی که تست گرفتن: ${trialUsers}\n`;
  text += `   ▫️ پنل‌های تست فعال: ${panelUsers}\n\n`;

  text += '\n━━━━━━━━━━━━━━━━━━';

  const buttons = [
    [Markup.button.callback('👥 لیست دعوت‌ها', 'admin_referral_list')],
    [Markup.button.callback('🗑️ پاک کردن سفارشات', 'admin_reset_orders_confirm')],
    [Markup.button.callback('🗑️ پاک کردن شارژها', 'admin_reset_charges_confirm')],
    [Markup.button.callback('💰 صفر کردن کیف پول‌ها', 'admin_reset_wallets_confirm')],
    [Markup.button.callback('🎁 ریست تست رایگان', 'admin_reset_trials_confirm')],
    [Markup.button.callback('💣 پاک کردن همه', 'admin_reset_all_confirm')],
    [b('🏷️ مدیریت کد تخفیف', 'admin_discount_codes', 'discount')],
    [b('بازگشت ◀️', 'back_to_menu', 'back')],
  ];
  safeEdit(ctx, text, { parse_mode: 'Markdown', ...Markup.inlineKeyboard(buttons) });
});

bot.action('admin_referral_list', async (ctx) => {
  await safeAnswer(ctx);
  if (ctx.from.id !== ADMIN_ID) return;

  try {
    // Simple query without JOIN first
    const referredUsers = db.prepare(`
      SELECT user_id, username, first_name, created_at, referred_by
      FROM users
      WHERE referred_by IS NOT NULL
      ORDER BY created_at DESC
      LIMIT 50
    `).all();

    const totalReferrals = db.prepare('SELECT COUNT(*) as c FROM users WHERE referred_by IS NOT NULL').get().c;

    let text = `👥 *لیست دعوت‌ها*\n━━━━━━━━━━━━━━━━━━\n\n`;
    text += `📊 کل دعوت شده: ${totalReferrals}\n\n`;

    if (referredUsers.length === 0) {
      text += 'هیچ دعوتی ثبت نشده است.';
    } else {
      referredUsers.forEach((u, i) => {
        const displayName = u.username ? `@${escapeMarkdown(u.username)}` : escapeMarkdown(u.first_name || String(u.user_id));
        text += `${i + 1}. ${displayName} (ID: ${u.user_id})\n`;
        text += `   📅 ${new Date(u.created_at).toLocaleDateString('fa-IR')}\n\n`;
      });
    }

    const buttons = [
      [b('بازگشت ◀️', 'admin_dashboard', 'back')],
    ];

    await ctx.editMessageText(text, { parse_mode: 'Markdown', ...Markup.inlineKeyboard(buttons) });
  } catch (err) {
    console.error('[REFERRAL_LIST] Error:', err.message);
    await ctx.reply('❌ خطا در نمایش لیست دعوت‌ها: ' + err.message).catch(() => {});
  }
});

bot.action('admin_reset_orders_confirm', (ctx) => {
  safeAnswer(ctx);
  if (ctx.from.id !== ADMIN_ID) return;
  safeEdit(ctx, '⚠️ آیا مطمئنید که می‌خواهید تمام سفارشات را پاک کنید؟\n\nاین عمل غیرقابل بازگشت است!', Markup.inlineKeyboard([
    [Markup.button.callback('✅ بله، پاک کن', 'admin_reset_orders')],
    [b('❌ انصراف', 'admin_dashboard', 'back')],
  ]));
});

bot.action('admin_reset_orders', (ctx) => {
  safeAnswer(ctx);
  if (ctx.from.id !== ADMIN_ID) return;
  db.prepare('DELETE FROM orders').run();
  safeEdit(ctx, '✅ تمام سفارشات پاک شدند.');
  setTimeout(() => bot.telegram.editMessageText(ctx.chat.id, ctx.callbackQuery.message.message_id, undefined, '✅ تمام سفارشات پاک شدند.\n\n📊 /admin برای بازگشت', { parse_mode: 'Markdown' }), 1000);
});

bot.action('admin_reset_charges_confirm', (ctx) => {
  safeAnswer(ctx);
  if (ctx.from.id !== ADMIN_ID) return;
  safeEdit(ctx, '⚠️ آیا مطمئنید که می‌خواهید تمام شارژها را پاک کنید؟\n\nاین عمل غیرقابل بازگشت است!', Markup.inlineKeyboard([
    [Markup.button.callback('✅ بله، پاک کن', 'admin_reset_charges')],
    [b('❌ انصراف', 'admin_dashboard', 'back')],
  ]));
});

bot.action('admin_reset_charges', (ctx) => {
  safeAnswer(ctx);
  if (ctx.from.id !== ADMIN_ID) return;
  db.prepare('DELETE FROM charges').run();
  safeEdit(ctx, '✅ تمام شارژها پاک شدند.\n\n📊 /admin برای بازگشت');
});

bot.action('admin_reset_wallets_confirm', (ctx) => {
  safeAnswer(ctx);
  if (ctx.from.id !== ADMIN_ID) return;
  safeEdit(ctx, '⚠️ آیا مطمئنید که می‌خواهید موجودی تمام کیف پول‌ها را صفر کنید؟\n\nاین عمل غیرقابل بازگشت است!', Markup.inlineKeyboard([
    [Markup.button.callback('✅ بله، صفر کن', 'admin_reset_wallets')],
    [b('❌ انصراف', 'admin_dashboard', 'back')],
  ]));
});

bot.action('admin_reset_wallets', (ctx) => {
  safeAnswer(ctx);
  if (ctx.from.id !== ADMIN_ID) return;
  db.prepare('UPDATE users SET wallet = 0').run();
  safeEdit(ctx, '✅ موجودی تمام کیف پول‌ها صفر شد.\n\n📊 /admin برای بازگشت');
});

bot.action('admin_reset_all_confirm', (ctx) => {
  safeAnswer(ctx);
  if (ctx.from.id !== ADMIN_ID) return;
  safeEdit(ctx, '⚠️ آیا مطمئنید که می‌خواهید همه چیز را پاک کنید؟\n\n✅ تمام سفارشات\n✅ تمام شارژها\n✅ موجودی تمام کیف پول‌ها\n\nاین عمل غیرقابل بازگشت است!', Markup.inlineKeyboard([
    [Markup.button.callback('✅ بله، همه را پاک کن', 'admin_reset_all')],
    [b('❌ انصراف', 'admin_dashboard', 'back')],
  ]));
});

bot.action('admin_reset_all', (ctx) => {
  safeAnswer(ctx);
  if (ctx.from.id !== ADMIN_ID) return;
  db.prepare('DELETE FROM orders').run();
  db.prepare('DELETE FROM charges').run();
  db.prepare('UPDATE users SET wallet = 0').run();
  safeEdit(ctx, '✅ همه چیز پاک شد:\n\n✅ سفارشات پاک شدند\n✅ شارژها پاک شدند\n✅ کیف پول‌ها صفر شدند\n\n📊 /admin برای بازگشت');
});

bot.action('admin_reset_trials_confirm', (ctx) => {
  safeAnswer(ctx);
  if (ctx.from.id !== ADMIN_ID) return;
  const count = db.prepare("SELECT COUNT(DISTINCT user_id) as c FROM free_test_claims").get().c;
  safeEdit(ctx, `⚠️ آیا مطمئنید که می‌خواهید تست رایگان را ریست کنید?\n\n🔄 ${count} کاربر دوباره می‌توانند تست رایگان بگیرند.\n\nاین عمل غیرقابل بازگشت است!`, Markup.inlineKeyboard([
    [Markup.button.callback('✅ بله، ریست کن', 'admin_reset_trials')],
    [b('❌ انصراف', 'admin_dashboard', 'back')],
  ]));
});

bot.action('admin_reset_trials', (ctx) => {
  safeAnswer(ctx);
  if (ctx.from.id !== ADMIN_ID) return;
  const result = db.prepare('DELETE FROM free_test_claims').run();
  db.prepare('UPDATE users SET used_free_test = 0 WHERE used_free_test = 1').run();
  safeEdit(ctx, `✅ تست رایگان ریست شد!\n\n🔄 ${result.changes} تست پاک شد — کاربران دوباره می‌توانند تست بگیرند.\n\n📊 /admin برای بازگشت`);
});

// === Discount Codes Management ===
function discountCodesList() {
  const codes = db.prepare('SELECT * FROM discount_codes ORDER BY created_at DESC').all();
  let text = '🏷️ *مدیریت کد تخفیف*\n━━━━━━━━━━━━━━━━━━\n\n';
  if (codes.length === 0) {
    text += 'هیچ کد تخفیفی وجود ندارد.';
  } else {
    codes.forEach((c, i) => {
      const status = c.active ? '✅' : '❌';
      const usage = c.max_uses === -1 ? '∞' : `${c.used_count}/${c.max_uses}`;
      text += `${faNum(i + 1)}. ${status} \`${c.code}\` | ${c.percent}% | استفاده: ${usage}\n`;
    });
  }
  return text;
}

function discountCodesKeyboard() {
  const codes = db.prepare('SELECT * FROM discount_codes ORDER BY created_at DESC').all();
  const rows = [];
  codes.forEach((c) => {
    rows.push([
      Markup.button.callback(`${c.active ? '✅ فعال' : '❌ غیرفعال'} ${c.code}`, `admin_toggle_discount_${c.id}`),
      Markup.button.callback('🗑️ حذف', `admin_delete_discount_${c.id}`),
    ]);
  });
  rows.push([Markup.button.callback('➕ ساخت کد جدید', 'admin_add_discount_code')]);
  rows.push([b('بازگشت ◀️', 'back_to_menu', 'back')]);
  return Markup.inlineKeyboard(rows);
}

bot.action('admin_discount_codes', (ctx) => {
  safeAnswer(ctx);
  if (ctx.from.id !== ADMIN_ID) return;
  safeEdit(ctx, discountCodesList(), { parse_mode: 'Markdown', ...discountCodesKeyboard() });
});

bot.action('admin_add_discount_code', (ctx) => {
  safeAnswer(ctx);
  if (ctx.from.id !== ADMIN_ID) return;
  adminState[ADMIN_ID] = { action: 'add_discount_code' };
  safeEdit(ctx, '🏷️ *ساخت کد تخفیف جدید*\n\n📝 نام کد تخفیف را وارد کنید:\n(مثال: RAMADAN20)', {
    parse_mode: 'Markdown',
    ...Markup.inlineKeyboard([[b('لغو', 'admin_discount_codes', 'back')]]),
  });
});

bot.action(/^admin_toggle_discount_(\d+)$/, (ctx) => {
  safeAnswer(ctx);
  if (ctx.from.id !== ADMIN_ID) return;
  const id = Number(ctx.match[1]);
  const code = db.prepare('SELECT * FROM discount_codes WHERE id = ?').get(id);
  if (!code) return safeEdit(ctx, '❌ کد یافت نشد.', { ...discountCodesKeyboard() });
  const newStatus = code.active ? 0 : 1;
  db.prepare('UPDATE discount_codes SET active = ? WHERE id = ?').run(newStatus, id);
  safeEdit(ctx, `✅ کد \`${code.code}\` ${newStatus ? 'فعال' : 'غیرفعال'} شد.\n\n` + discountCodesList(), { parse_mode: 'Markdown', ...discountCodesKeyboard() });
});

bot.action(/^admin_delete_discount_(\d+)$/, (ctx) => {
  safeAnswer(ctx);
  if (ctx.from.id !== ADMIN_ID) return;
  const id = Number(ctx.match[1]);
  const code = db.prepare('SELECT * FROM discount_codes WHERE id = ?').get(id);
  if (!code) return safeEdit(ctx, '❌ کد یافت نشد.', { ...discountCodesKeyboard() });
  db.prepare('DELETE FROM discount_codes WHERE id = ?').run(id);
  safeEdit(ctx, `🗑️ کد \`${code.code}\` حذف شد.\n\n` + discountCodesList(), { parse_mode: 'Markdown', ...discountCodesKeyboard() });
});

bot.action('admin_orders', (ctx) => {
  safeAnswer(ctx);
  if (ctx.from.id !== ADMIN_ID) return;

  const orders = db.prepare("SELECT o.*, u.username FROM orders o LEFT JOIN users u ON o.user_id = u.user_id WHERE o.status = 'pending' ORDER BY o.created_at DESC").all();

  if (orders.length === 0) {
    return safeEdit(ctx,'📋 سفارش در انتظاری وجود ندارد.', adminMenu());
  }

  let text = '📋 *سفارشات در انتظار*\n\n';
  orders.forEach((o) => {
    text += `🆔 #${o.id} | @${escapeMarkdown(o.username || 'ندارد')}\n`;
    text += `🔹 ${escapeMarkdown(o.plan_name)} | ${o.validity} روز | ${formatNumber(o.price)} تومان\n`;
    text += `📅 ${o.created_at}\n\n`;
  });

  const buttons = orders.map((o) => [
    Markup.button.callback(`🔄 تلاش مجدد #${o.id}`, `admin_order_retry_${o.id}`),
    Markup.button.callback(`❌ رد #${o.id}`, `admin_order_reject_${o.id}`),
  ]);
  buttons.push([b('بازگشت ◀️', 'back_to_menu', 'back')]);

  safeEdit(ctx,text, { parse_mode: 'Markdown', ...Markup.inlineKeyboard(buttons) });
});

bot.action('admin_charges', (ctx) => {
  safeAnswer(ctx);
  if (ctx.from.id !== ADMIN_ID) return;

  const charges = db.prepare("SELECT c.*, u.username FROM charges c LEFT JOIN users u ON c.user_id = u.user_id WHERE c.status = 'waiting_admin' ORDER BY c.created_at DESC").all();

  if (charges.length === 0) {
    return safeEdit(ctx,'💰 شارژ در انتظاری وجود ندارد.', adminMenu());
  }

  let text = '💰 *شارژهای در انتظار*\n\n';
  charges.forEach((c) => {
    text += `🆔 #${c.id} | @${escapeMarkdown(c.username || 'ندارد')} (${c.user_id})\n`;
    text += `💵 مبلغ: ${formatNumber(c.amount)} تومان\n`;
    if (c.pay_amount) text += `🔢 مبلغ قابل واریز: ${formatNumber(c.pay_amount)} تومان\n`;
    text += `📅 ${c.created_at}\n\n`;
  });

  const buttons = charges.map((c) => [
    Markup.button.callback(`✅ #${c.id}`, `admin_confirm_${c.id}`),
    Markup.button.callback(`❌ #${c.id}`, `admin_reject_${c.id}`),
  ]);
  buttons.push([b('بازگشت ◀️', 'back_to_menu', 'back')]);

  safeEdit(ctx,text, { parse_mode: 'Markdown', ...Markup.inlineKeyboard(buttons) });
});

bot.action('admin_users', (ctx) => {
  safeAnswer(ctx);
  if (ctx.from.id !== ADMIN_ID) return;
  showUsers(ctx, 0);
});

bot.action(/^admin_users_page_(\d+)$/, (ctx) => {
  safeAnswer(ctx);
  if (ctx.from.id !== ADMIN_ID) return;
  showUsers(ctx, Number(ctx.match[1]));
});

bot.action('admin_search_user', (ctx) => {
  safeAnswer(ctx);
  if (ctx.from.id !== ADMIN_ID) return;
  adminState[ADMIN_ID] = { action: 'search_user' };
  safeEdit(ctx, '🔍 *جستجوی کاربر*\n\nنام کاربری یا آیدی عددی کاربر را وارد کنید:', {
    parse_mode: 'Markdown',
    ...Markup.inlineKeyboard([[b('لغو', 'back_to_menu', 'back')]]),
  });
});

bot.action(/^admin_user_(\d+)$/, (ctx) => {
  safeAnswer(ctx);
  if (ctx.from.id !== ADMIN_ID) return;
  const userId = Number(ctx.match[1]);
  showUserDetail(ctx, userId);
});

// === Users list: sorting & filtering (admin) ===
let adminUsersSort = 'newest';
let adminUsersFilter = 'all';
const USER_SORTS = {
  newest: { label: '🕓 جدیدترین', sql: 'u.created_at DESC, u.user_id DESC' },
  oldest: { label: '🕔 قدیمی‌ترین', sql: 'u.created_at ASC, u.user_id ASC' },
  wallet_desc: { label: '💰 موجودی: زیاد به کم', sql: 'u.wallet DESC, u.user_id DESC' },
  wallet_asc: { label: '💰 موجودی: کم به زیاد', sql: 'u.wallet ASC, u.user_id ASC' },
  spent_desc: { label: '🛒 بیشترین خرید', sql: 'spent DESC, u.wallet DESC' },
};
const USER_FILTERS = {
  all: { label: 'همه', where: '' },
  banned: { label: '🚫 مسدودها', where: 'WHERE u.banned = 1' },
  zero: { label: '💸 بدون موجودی', where: 'WHERE u.wallet <= 0' },
  has_balance: { label: '💰 با موجودی', where: 'WHERE u.wallet > 0' },
};

function showUsers(ctx, page) {
  const perPage = 10;
  const sort = USER_SORTS[adminUsersSort] || USER_SORTS.newest;
  const filter = USER_FILTERS[adminUsersFilter] || USER_FILTERS.all;
  const from = `FROM users u ${filter.where}`;
  const total = db.prepare(`SELECT COUNT(*) as c ${from}`).get().c;
  const totalWallet = db.prepare(`SELECT COALESCE(SUM(u.wallet), 0) as s ${from}`).get().s;
  const totalPages = Math.max(1, Math.ceil(total / perPage));
  if (page >= totalPages) page = totalPages - 1;
  if (page < 0) page = 0;
  const users = db.prepare(
    `SELECT u.*, (SELECT COALESCE(SUM(o.price), 0) FROM orders o WHERE o.user_id = u.user_id AND o.status = 'delivered') as spent ${from} ORDER BY ${sort.sql} LIMIT ? OFFSET ?`
  ).all(perPage, page * perPage);

  let text = `👥 *کاربران* (${page + 1}/${totalPages}) | کل: ${total}\n`;
  text += `🔀 مرتب‌سازی: ${sort.label}\n`;
  text += `🎛 فیلتر: ${filter.label}\n`;
  text += `💰 جمع موجودی: ${formatNumber(totalWallet)} تومان\n\n`;
  users.forEach((u, i) => {
    const status = u.banned ? '🚫' : '✅';
    const displayName = u.username ? `@${u.username}` : (u.first_name || `${u.user_id}`);
    text += `${page * perPage + i + 1}. ${status} ${escapeMarkdown(displayName)} | 💰${formatNumber(u.wallet)}\n`;
  });

  const buttons = users.map((u) => {
    const label = u.username ? `@${u.username}` : `${u.first_name || 'کاربر'} (${u.user_id})`;
    return [Markup.button.callback(label, `admin_user_${u.user_id}`)];
  });

  const nav = [];
  if (page > 0) nav.push(Markup.button.callback('◀️ قبلی', `admin_users_page_${page - 1}`));
  if (page < totalPages - 1) nav.push(Markup.button.callback('بعدی ▶️', `admin_users_page_${page + 1}`));
  if (nav.length) buttons.push(nav);
  buttons.push([
    Markup.button.callback(`🔀 ${sort.label}`, 'admin_users_sortmenu'),
    Markup.button.callback(`🎛 ${filter.label}`, 'admin_users_filtermenu'),
  ]);
  buttons.push([b('بازگشت ◀️', 'back_to_menu', 'back')]);

  safeEdit(ctx, text, { parse_mode: 'Markdown', ...Markup.inlineKeyboard(buttons) });
}

function showUsersSubmenu(ctx, title, map, current, prefix) {
  const buttons = Object.entries(map).map(([key, v]) => [
    Markup.button.callback(`${key === current ? '✅ ' : ''}${v.label}`, `${prefix}${key}`),
  ]);
  buttons.push([b('بازگشت ◀️', 'admin_users', 'back')]);
  safeEdit(ctx, title, Markup.inlineKeyboard(buttons));
}

bot.action('admin_users_sortmenu', (ctx) => {
  safeAnswer(ctx);
  if (ctx.from.id !== ADMIN_ID) return;
  showUsersSubmenu(ctx, '🔀 مرتب‌سازی کاربران:', USER_SORTS, adminUsersSort, 'admin_users_sort_');
});

bot.action(/^admin_users_sort_(\w+)$/, (ctx) => {
  safeAnswer(ctx);
  if (ctx.from.id !== ADMIN_ID) return;
  const key = ctx.match[1];
  if (!USER_SORTS[key]) return showUsers(ctx, 0);
  adminUsersSort = key;
  showUsers(ctx, 0);
});

bot.action('admin_users_filtermenu', (ctx) => {
  safeAnswer(ctx);
  if (ctx.from.id !== ADMIN_ID) return;
  showUsersSubmenu(ctx, '🎛 فیلتر کاربران:', USER_FILTERS, adminUsersFilter, 'admin_users_filter_');
});

bot.action(/^admin_users_filter_(\w+)$/, (ctx) => {
  safeAnswer(ctx);
  if (ctx.from.id !== ADMIN_ID) return;
  const key = ctx.match[1];
  if (!USER_FILTERS[key]) return showUsers(ctx, 0);
  adminUsersFilter = key;
  showUsers(ctx, 0);
});

function buildUserDetailText(userId) {
  const user = db.prepare('SELECT * FROM users WHERE user_id = ?').get(userId);
  if (!user) return null;

  const orders = db.prepare("SELECT COUNT(*) as c FROM orders WHERE user_id = ?").get(userId).c;
  const deliveredOrders = db.prepare("SELECT COUNT(*) as c FROM orders WHERE user_id = ? AND status = 'delivered'").get(userId).c;
  const totalSpent = db.prepare("SELECT COALESCE(SUM(price), 0) as s FROM orders WHERE user_id = ? AND status = 'delivered'").get(userId).s;
  const charges = db.prepare("SELECT COALESCE(SUM(amount), 0) as s FROM charges WHERE user_id = ? AND status = 'confirmed'").get(userId).s;
  const status = user.banned ? '🚫 مسدود' : '✅ فعال';
  const recentOrders = db.prepare("SELECT * FROM orders WHERE user_id = ? ORDER BY created_at DESC LIMIT 5").all(userId);

  let text = '👤 *اطلاعات کاربر*\n';
  text += '━━━━━━━━━━━━━━━━━━\n\n';
  text += `🔹 آیدی عددی: \`${user.user_id}\`\n`;
  text += `🔹 نام کاربری: @${escapeMarkdown(user.username || 'ندارد')}\n`;
  text += `🔹 نام: ${escapeMarkdown(user.first_name || 'ندارد')}\n`;
  text += `🔹 وضعیت: ${status}\n`;
  if (user.banned && user.ban_reason) {
    text += `🔹 دلیل مسدودیت: ${escapeMarkdown(user.ban_reason)}\n`;
  }
  text += `🔹 موجودی کیف پول: ${formatNumber(user.wallet)} تومان\n`;
  text += `🔹 تاریخ عضویت: ${user.created_at}\n\n`;
  text += '📋 *آمار*\n';
  text += `   ▫️ کل سفارشات: ${orders}\n`;
  text += `   ▫️ تحویل شده: ${deliveredOrders}\n`;
  text += `   ▫️ کل خرید: ${formatNumber(totalSpent)} تومان\n`;
  text += `   ▫️ کل شارژ: ${formatNumber(charges)} تومان\n\n`;

  if (recentOrders.length > 0) {
    text += '📦 *سفارشات اخیر*\n';
    recentOrders.forEach((o) => {
      const statusEmoji = o.status === 'delivered' ? '✅' : o.status === 'pending' ? '⏳' : '❌';
      text += `   ${statusEmoji} ${escapeMarkdown(o.plan_name)} | ${o.validity} روز | ${formatNumber(o.price)} تومان | ${o.created_at}\n`;
    });
  }

  text += '\n━━━━━━━━━━━━━━━━━━';

  const buttons = [];
  if (user.username) {
    buttons.push([Markup.button.url('👤 مشاهده پروفایل', `https://t.me/${user.username}`)]);
  }
  buttons.push([
    Markup.button.callback(`${user.banned ? '🟢 فعال' : '🔴 مسدود'}`, `admin_toggle_ban_${user.user_id}`),
    Markup.button.callback('➕ شارژ', `admin_charge_user_${user.user_id}`),
    Markup.button.callback('➖ کسر', `admin_deduct_user_${user.user_id}`),
  ]);
  buttons.push([Markup.button.callback('🔍 جستجوی کاربر دیگر', 'admin_search_user')]);
  buttons.push([Markup.button.callback('👥 لیست کاربران', 'admin_users')]);
  buttons.push([b('بازگشت ◀️', 'back_to_menu', 'back')]);

  return { text, buttons };
}

function showUserDetail(ctx, userId) {
  const result = buildUserDetailText(userId);
  if (!result) return safeEdit(ctx, '❌ کاربر یافت نشد.', adminMenu());
  safeEdit(ctx, result.text, { parse_mode: 'Markdown', ...Markup.inlineKeyboard(result.buttons) });
}

function showUserDetailMsg(ctx, userId) {
  const result = buildUserDetailText(userId);
  if (!result) return ctx.reply('❌ کاربر یافت نشد.');
  ctx.reply(result.text, { parse_mode: 'Markdown', ...Markup.inlineKeyboard(result.buttons) });
}

bot.action(/^admin_toggle_ban_(\d+)$/, (ctx) => {
  safeAnswer(ctx);
  if (ctx.from.id !== ADMIN_ID) return;
  const targetId = Number(ctx.match[1]);
  const user = db.prepare('SELECT * FROM users WHERE user_id = ?').get(targetId);
  if (!user) return ctx.reply('❌ کاربر یافت نشد.');

  // If user is already banned, unban without asking for reason
  if (user.banned) {
    db.prepare('UPDATE users SET banned = 0, ban_reason = NULL WHERE user_id = ?').run(targetId);
    ctx.reply(`✅ کاربر @${escapeMarkdown(user.username || targetId)} فعال شد.`);
    bot.telegram.sendMessage(targetId, '✅ حساب شما توسط مدیر فعال شد.').catch(() => {});
    return;
  }

  // Ask for ban reason
  adminState[ADMIN_ID] = { action: 'ban_user_with_reason', targetId };
  ctx.reply(
    `🚫 *مسدود کردن کاربر*\n\nکاربر: @${escapeMarkdown(user.username || targetId)} (${targetId})\n\nدلیل مسدودیت را وارد کنید:\n(یا "رد کردن" برای مسدودیت بدون دلیل)`,
    { parse_mode: 'Markdown', ...Markup.inlineKeyboard([[b('لغو', 'admin_cancel_ban', 'back')]]) }
  );
});

// Text handler for ban reason (inside adminState block)
// This is checked in the main bot.on('text') handler via adminState[userId].action === 'ban_user_with_reason'

bot.action(/^admin_charge_user_(\d+)$/, (ctx) => {
  safeAnswer(ctx);
  if (ctx.from.id !== ADMIN_ID) return;
  const targetId = Number(ctx.match[1]);
  adminState[ADMIN_ID] = { action: 'manual_charge', targetUserId: targetId };
  ctx.reply(`💰 مبلغ شارژ برای کاربر ${targetId} را وارد کنید:`);
});

bot.action(/^admin_deduct_user_(\d+)$/, (ctx) => {
  safeAnswer(ctx);
  if (ctx.from.id !== ADMIN_ID) return;
  const targetId = Number(ctx.match[1]);
  adminState[ADMIN_ID] = { action: 'manual_deduct', targetUserId: targetId };
  ctx.reply(`💰 مبلغ کاهش از کیف پول کاربر ${targetId} را وارد کنید:`);
});

bot.action('admin_broadcast', (ctx) => {
  safeAnswer(ctx);
  if (ctx.from.id !== ADMIN_ID) return;
  adminState[ADMIN_ID] = { action: 'broadcast' };
  safeEdit(ctx,'📢 پیام همگانی را ارسال کنید:\n(متن، عکس، ویدیو یا پیام فوروارد شده — همان‌طور که هست برای کاربران ارسال می‌شود)');
});

bot.action('admin_panels', async (ctx) => {
  safeAnswer(ctx);
  if (ctx.from.id !== ADMIN_ID) return;
  const panels = getAllPanels();

  let text = '🖥 مدیریت پنل‌ها\n\n';
  if (panels.length === 0) {
    text += 'هیچ پنلی وجود ندارد.';
  } else {
    panels.forEach((p) => {
      const status = p.active ? '✅ فعال' : '❌ غیرفعال';
      const planCount = db.prepare("SELECT COUNT(*) as c FROM plans WHERE panel = ? AND active = 1").get(p.name).c;
      text += `#${p.id} | ${p.display_name} (${p.name}) | ${status} | ${planCount} پلن\n`;
      if (p.description) text += `   ${p.description}\n`;
    });
  }

  const buttons = [
    [Markup.button.callback('➕ افزودن پنل جدید', 'admin_add_panel')],
  ];

  if (panels.length > 0) {
    panels.forEach((p) => {
      buttons.push([
        Markup.button.callback(`🔍 جزئیات #${p.id}`, `admin_panel_detail_${p.id}`),
        Markup.button.callback(`${p.active ? '❌ غیرفعال' : '✅ فعال'} #${p.id}`, `admin_toggle_panel_${p.id}`),
        Markup.button.callback('🗑️ حذف', `admin_delete_panel_${p.id}`),
      ]);
    });
  }

  buttons.push([b('بازگشت ◀️', 'back_to_menu', 'back')]);
  try {
    await ctx.editMessageText(text, Markup.inlineKeyboard(buttons));
  } catch (_) {
    await ctx.reply(text, Markup.inlineKeyboard(buttons));
  }
});

bot.action('admin_add_panel', (ctx) => {
  safeAnswer(ctx);
  if (ctx.from.id !== ADMIN_ID) return;
  adminState[ADMIN_ID] = { action: 'add_panel_name' };
  safeEdit(ctx, '🖥 نام پنل جدید را وارد کنید:\n(مثال: mypanel - فقط حروف انگلیسی و اعداد و underscores)', Markup.inlineKeyboard([[b('لغو', 'admin_panels', 'back')]]));
});

bot.action(/^admin_panel_detail_(\d+)$/, async (ctx) => {
  safeAnswer(ctx);
  if (ctx.from.id !== ADMIN_ID) return;
  const panelId = Number(ctx.match[1]);
  const panel = db.prepare('SELECT * FROM panels WHERE id = ?').get(panelId);
  if (!panel) return safeEdit(ctx, '❌ پنل یافت نشد.');

  const status = panel.active ? '✅ فعال' : '❌ غیرفعال';
  const planCount = db.prepare("SELECT COUNT(*) as c FROM plans WHERE panel = ? AND active = 1").get(panel.name).c;
  const totalPlanCount = db.prepare("SELECT COUNT(*) as c FROM plans WHERE panel = ?").get(panel.name).c;
  const orderCount = db.prepare("SELECT COUNT(*) as c FROM orders WHERE panel = ?").get(panel.name).c;

  const creds = getPanelCredentials(panel.name);
  const hasCustomCreds = creds.url !== PANEL_URL || creds.username !== PANEL_USERNAME || creds.password !== PANEL_PASSWORD;

  let text = '🔍 جزئیات پنل\n\n';
  text += `شناسه: #${panel.id}\n`;
  text += `نام: ${panel.name}\n`;
  text += `نام نمایشی: ${panel.display_name}\n`;
  text += `توضیحات: ${panel.description || '---'}\n`;
  text += `وضعیت: ${status}\n`;
  text += `پلن‌های فعال: ${planCount}\n`;
  text += `کل پلن‌ها: ${totalPlanCount}\n`;
  text += `سفارشات: ${orderCount}\n`;
  text += `تاریخ ایجاد: ${panel.created_at}\n`;
  if (hasCustomCreds) {
    text += `\n🔐 credentials: ✅ تنظیم شده (اختصاصی)\n`;
    text += `   URL: ${creds.url}\n`;
    text += `   Username: ${creds.username}\n`;
  } else {
    text += `\n🔐 credentials: 🌐 استفاده از تنظیمات سراسری\n`;
  }
  // Show group_ids
  const groupIds = panel.group_ids ? JSON.parse(panel.group_ids) : [];
  text += `\n📦 گروه‌ها: ${groupIds.length > 0 ? groupIds.join(', ') : '--- (خودکار)'}\n`;

  const buttons = [
    [
      Markup.button.callback('📝 ویرایش نام نمایشی', `admin_edit_panel_display_${panel.id}`),
      Markup.button.callback('📝 ویرایش توضیحات', `admin_edit_panel_desc_${panel.id}`),
    ],
    [
      Markup.button.callback('🔗 ویرایش URL', `admin_edit_panel_url_${panel.id}`),
      Markup.button.callback('👤 ویرایش یوزرنیم', `admin_edit_panel_username_${panel.id}`),
    ],
    [
      Markup.button.callback('🔒 ویرایش پسورد', `admin_edit_panel_password_${panel.id}`),
    ],
    [
      Markup.button.callback('📦 ویرایش گروه‌ها (IDs)', `admin_edit_panel_groups_${panel.id}`),
    ],
    [
      Markup.button.callback('🧪 تست اتصال', `admin_test_panel_${panel.id}`),
    ],
    [
      Markup.button.callback(`${panel.active ? '❌ غیرفعال' : '✅ فعال'} کردن`, `admin_toggle_panel_${panel.id}`),
      Markup.button.callback('🗑️ حذف', `admin_delete_panel_${panel.id}`),
    ],
    [b('بازگشت ◀️', 'admin_panels', 'back')],
  ];

  try {
    await ctx.editMessageText(text, Markup.inlineKeyboard(buttons));
  } catch (_) {
    await ctx.reply(text, Markup.inlineKeyboard(buttons));
  }
});

bot.action(/^admin_edit_panel_display_(\d+)$/, async (ctx) => {
  safeAnswer(ctx);
  if (ctx.from.id !== ADMIN_ID) return;
  const panelId = Number(ctx.match[1]);
  const panel = db.prepare('SELECT * FROM panels WHERE id = ?').get(panelId);
  if (!panel) return safeEdit(ctx, '❌ پنل یافت نشد.');
  adminState[ADMIN_ID] = { action: 'edit_panel_display', panelId };
  ctx.reply(`📝 نام نمایشی فعلی: ${panel.display_name}\n\nنام نمایشی جدید را وارد کنید:`, Markup.inlineKeyboard([[b('لغو', `admin_panel_detail_${panelId}`, 'back')]]));
});

bot.action(/^admin_edit_panel_desc_(\d+)$/, async (ctx) => {
  safeAnswer(ctx);
  if (ctx.from.id !== ADMIN_ID) return;
  const panelId = Number(ctx.match[1]);
  const panel = db.prepare('SELECT * FROM panels WHERE id = ?').get(panelId);
  if (!panel) return safeEdit(ctx, '❌ پنل یافت نشد.');
  adminState[ADMIN_ID] = { action: 'edit_panel_desc', panelId };
  ctx.reply(`📝 توضیحات فعلی: ${panel.description || '---'}\n\nتوضیحات جدید را وارد کنید:\n(یا "رد کردن" برای حذف توضیحات)`, Markup.inlineKeyboard([[b('لغو', `admin_panel_detail_${panelId}`, 'back')]]));
});

bot.action(/^admin_edit_panel_url_(\d+)$/, async (ctx) => {
  safeAnswer(ctx);
  if (ctx.from.id !== ADMIN_ID) return;
  const panelId = Number(ctx.match[1]);
  const panel = db.prepare('SELECT * FROM panels WHERE id = ?').get(panelId);
  if (!panel) return safeEdit(ctx, '❌ پنل یافت نشد.');
  const creds = getPanelCredentials(panel.name);
  const currentUrl = creds.url || '--- (تنظیمات سراسری)';
  adminState[ADMIN_ID] = { action: 'edit_panel_url', panelId };
  ctx.reply(`🔗 آدرس فعلی: ${currentUrl}\n\nآدرس جدید را وارد کنید:\n(یا "رد کردن" برای پاک کردن و استفاده از تنظیمات سراسری)`, Markup.inlineKeyboard([[b('لغو', `admin_panel_detail_${panelId}`, 'back')]]));
});

bot.action(/^admin_edit_panel_username_(\d+)$/, async (ctx) => {
  safeAnswer(ctx);
  if (ctx.from.id !== ADMIN_ID) return;
  const panelId = Number(ctx.match[1]);
  const panel = db.prepare('SELECT * FROM panels WHERE id = ?').get(panelId);
  if (!panel) return safeEdit(ctx, '❌ پنل یافت نشد.');
  const creds = getPanelCredentials(panel.name);
  const currentUser = creds.username || '--- (تنظیمات سراسری)';
  adminState[ADMIN_ID] = { action: 'edit_panel_username', panelId };
  ctx.reply(`👤 یوزرنیم فعلی: ${currentUser}\n\nیوزرنیم جدید را وارد کنید:\n(یا "رد کردن" برای پاک کردن و استفاده از تنظیمات سراسری)`, Markup.inlineKeyboard([[b('لغو', `admin_panel_detail_${panelId}`, 'back')]]));
});

bot.action(/^admin_edit_panel_password_(\d+)$/, async (ctx) => {
  safeAnswer(ctx);
  if (ctx.from.id !== ADMIN_ID) return;
  const panelId = Number(ctx.match[1]);
  const panel = db.prepare('SELECT * FROM panels WHERE id = ?').get(panelId);
  if (!panel) return safeEdit(ctx, '❌ پنل یافت نشد.');
  adminState[ADMIN_ID] = { action: 'edit_panel_password', panelId };
  ctx.reply(`🔒 پسورد فعلی: ********\n\nپسورد جدید را وارد کنید:\n(یا "رد کردن" برای پاک کردن و استفاده از تنظیمات سراسری)`, Markup.inlineKeyboard([[b('لغو', `admin_panel_detail_${panelId}`, 'back')]]));
});

bot.action(/^admin_edit_panel_groups_(\d+)$/, async (ctx) => {
  safeAnswer(ctx);
  if (ctx.from.id !== ADMIN_ID) return;
  const panelId = Number(ctx.match[1]);
  const panel = db.prepare('SELECT * FROM panels WHERE id = ?').get(panelId);
  if (!panel) return safeEdit(ctx, '❌ پنل یافت نشد.');

  const currentGroups = panel.group_ids ? panel.group_ids : '--- (خودکار)';
  adminState[ADMIN_ID] = { action: 'edit_panel_groups', panelId };
  ctx.reply(
    `📦 گروه‌های فعلی: ${currentGroups}\n\n` +
    `لیست IDهای گروه را با کاما جدا کنید:\n` +
    `(مثال: 1,2,3)\n` +
    `یا "رد کردن" برای پاک کردن و استفاده از خودکار)`,
    Markup.inlineKeyboard([[b('لغو', `admin_panel_detail_${panelId}`, 'back')]])
  );
});

bot.action(/^admin_test_panel_(\d+)$/, async (ctx) => {
  safeAnswer(ctx);
  if (ctx.from.id !== ADMIN_ID) return;
  const panelId = Number(ctx.match[1]);
  const panel = db.prepare('SELECT * FROM panels WHERE id = ?').get(panelId);
  if (!panel) return safeEdit(ctx, '❌ پنل یافت نشد.');

  await ctx.editMessageText(`🧪 در حال تست اتصال پنل ${panel.display_name}...`);

  try {
    // Clear cache for this panel
    panelTokenCache[panel.name] = { token: null, expiry: 0, detectedApiPath: null };

    const token = await getPanelToken(panel.name);

    // Try different user listing endpoints (some panels use /api/users, others /api/user)
    let userCount = '?';
    try {
      const users = await panelApi(panel.name, 'GET', '/users');
      if (users && users.users) userCount = users.users.length;
      else if (Array.isArray(users)) userCount = users.length;
    } catch (_) {
      try {
        const users = await panelApi(panel.name, 'GET', '/user?limit=1');
        userCount = users.total || '?';
      } catch (_) {}
    }

    // Get the detected API path for this panel
    const cache = panelTokenCache[panel.name];
    const apiPath = cache?.detectedApiPath || 'نامشخص';

    // Also test group discovery
    const groupIds = await discoverGroupIds(panel.name);

    await ctx.reply(
      `✅ اتصال برقرار!\n\n` +
      `🔗 پنل: ${panel.display_name} (${panel.name})\n` +
      `🌐 URL: ${panel.url || '--- (سراسری)'}\n` +
      `👤 Username: ${panel.username || '--- (سراسری)'}\n` +
      `📡 مسیر API: ${apiPath}\n` +
      `👥 کاربران: ${userCount}\n` +
      `📦 گروه‌ها: ${groupIds.length > 0 ? groupIds.join(', ') : 'پیش‌فرض/همه'}`,
      Markup.inlineKeyboard([[b('بازگشت ◀️', `admin_panel_detail_${panelId}`, 'back')]])
    );
  } catch (err) {
    await ctx.reply(
      `❌ خطا در اتصال پنل ${panel.display_name}:\n\n` +
      `🔗 ${panel.url || '---'}\n` +
      `👤 ${panel.username || '---'}\n\n` +
      `خطا: ${err.message}`,
      Markup.inlineKeyboard([[b('بازگشت ◀️', `admin_panel_detail_${panelId}`, 'back')]])
    );
  }
});

bot.action(/^admin_toggle_panel_(\d+)$/, async (ctx) => {
  safeAnswer(ctx);
  if (ctx.from.id !== ADMIN_ID) return;
  const panelId = Number(ctx.match[1]);
  const panel = db.prepare('SELECT * FROM panels WHERE id = ?').get(panelId);
  if (!panel) return safeEdit(ctx, '❌ پنل یافت نشد.');

  const newStatus = panel.active ? 0 : 1;
  db.prepare('UPDATE panels SET active = ? WHERE id = ?').run(newStatus, panelId);
  const statusText = newStatus ? 'فعال' : 'غیرفعال';
  ctx.reply(`✅ پنل ${panel.display_name} ${statusText} شد.`);
  // Re-show list
  const panels = getAllPanels();
  let text = '🖥 مدیریت پنل‌ها\n\n';
  panels.forEach((p) => {
    const status = p.active ? '✅ فعال' : '❌ غیرفعال';
    const planCount = db.prepare("SELECT COUNT(*) as c FROM plans WHERE panel = ? AND active = 1").get(p.name).c;
    text += `#${p.id} | ${p.display_name} (${p.name}) | ${status} | ${planCount} پلن\n`;
    if (p.description) text += `   ${p.description}\n`;
  });
  const buttons = [[Markup.button.callback('➕ افزودن پنل جدید', 'admin_add_panel')]];
  panels.forEach((p) => {
    buttons.push([
      Markup.button.callback(`🔍 جزئیات #${p.id}`, `admin_panel_detail_${p.id}`),
      Markup.button.callback(`${p.active ? '❌ غیرفعال' : '✅ فعال'} #${p.id}`, `admin_toggle_panel_${p.id}`),
      Markup.button.callback('🗑️ حذف', `admin_delete_panel_${p.id}`),
    ]);
  });
  buttons.push([b('بازگشت ◀️', 'back_to_menu', 'back')]);
  safeEdit(ctx, text, Markup.inlineKeyboard(buttons));
});

bot.action(/^admin_delete_panel_(\d+)$/, async (ctx) => {
  safeAnswer(ctx);
  if (ctx.from.id !== ADMIN_ID) return;
  const panelId = Number(ctx.match[1]);
  const panel = db.prepare('SELECT * FROM panels WHERE id = ?').get(panelId);
  if (!panel) return safeEdit(ctx, '❌ پنل یافت نشد.');

  const planCount = db.prepare("SELECT COUNT(*) as c FROM plans WHERE panel = ?").get(panel.name).c;
  if (planCount > 0) {
    // Auto-delete orphan plans instead of blocking
    db.prepare('DELETE FROM plans WHERE panel = ?').run(panel.name);
    console.log(`[PANEL DELETE] Auto-deleted ${planCount} plans for panel ${panel.name}`);
  }
  db.prepare('DELETE FROM custom_pricing WHERE panel = ?').run(panel.name);

  db.prepare('DELETE FROM panels WHERE id = ?').run(panelId);
  ctx.reply(`🗑️ پنل ${panel.display_name} و ${planCount} پلن مربوطه حذف شدند.`);
  // Re-show list
  const panels = getAllPanels();
  let text = '🖥 مدیریت پنل‌ها\n\n';
  if (panels.length === 0) {
    text += 'هیچ پنلی وجود ندارد.';
  } else {
    panels.forEach((p) => {
      const status = p.active ? '✅ فعال' : '❌ غیرفعال';
      const planCount2 = db.prepare("SELECT COUNT(*) as c FROM plans WHERE panel = ? AND active = 1").get(p.name).c;
      text += `#${p.id} | ${p.display_name} (${p.name}) | ${status} | ${planCount2} پلن\n`;
      if (p.description) text += `   ${p.description}\n`;
    });
  }
  const buttons = [[Markup.button.callback('➕ افزودن پنل جدید', 'admin_add_panel')]];
  panels.forEach((p) => {
    buttons.push([
      Markup.button.callback(`🔍 جزئیات #${p.id}`, `admin_panel_detail_${p.id}`),
      Markup.button.callback(`${p.active ? '❌ غیرفعال' : '✅ فعال'} #${p.id}`, `admin_toggle_panel_${p.id}`),
      Markup.button.callback('🗑️ حذف', `admin_delete_panel_${p.id}`),
    ]);
  });
  buttons.push([b('بازگشت ◀️', 'back_to_menu', 'back')]);
  safeEdit(ctx, text, Markup.inlineKeyboard(buttons));
});

bot.action('admin_plans', (ctx) => {
  safeAnswer(ctx);
  if (ctx.from.id !== ADMIN_ID) return;
  const panels = getActivePanels();
  const buttons = panels.map(p => [Markup.button.callback(`🔹 ${p.display_name}`, `admin_plans_${p.name}`)]);
  buttons.push([Markup.button.callback('➕ افزودن پلن جدید', 'admin_plan_add')]);
  buttons.push([b('بازگشت ◀️', 'back_to_menu', 'back')]);
  safeEdit(ctx, '📦 مدیریت پلن‌ها\n\nپنل مورد نظر را انتخاب کنید:', Markup.inlineKeyboard(buttons));
});

bot.action(/^admin_plans_([\w]+)_(\d+)$/, (ctx) => {
  safeAnswer(ctx);
  if (ctx.from.id !== ADMIN_ID) return;
  const panel = ctx.match[1];
  const days = normalizeDuration(ctx.match[2]);
  const panelData = getPanelByName(panel);
  if (!panelData) return safeEdit(ctx, '❌ پنل یافت نشد.', adminMenu());
  const panelText = escapeMarkdown(panelData.display_name);

  const plans = getPlansInBucket(panel, days);

  let text = `📦 *${panelText} | ${DURATION_LABELS[days]}*\n\n`;
  if (plans.length === 0) {
    text += 'هیچ پلنی وجود ندارد.';
  } else {
    plans.forEach((p) => {
      text += `▫️ *${escapeMarkdown(p.name)}* | ${p.gb}GB | ${p.validity} روز | ${formatNumber(p.price)} تومان\n`;
    });
  }

  const buttons = [];
  buttons.push([Markup.button.callback('➕ افزودن پلن جدید', `admin_plan_add_${panel}_${days}`)]);

  const cpReady = isCustomPricingReady(panel, days);
  buttons.push([Markup.button.callback(`${cpReady ? '🟢' : '⚪️'} قیمت سفارشی (حجم دلخواه)`, `acp_${panel}_${days}`)]);

  plans.forEach((p) => {
    buttons.push([
      Markup.button.callback(`✏️ ${p.name}`, `admin_plan_edit_${p.id}`),
      Markup.button.callback(`🗑️`, `admin_plan_delete_${p.id}`),
    ]);
  });

  const backAction = `admin_plans_${panel}`;
  buttons.push([b('بازگشت ◀️', backAction, 'back')]);

  safeEdit(ctx, text, { parse_mode: 'Markdown', ...Markup.inlineKeyboard(buttons) });
});

// === Admin: custom (per-GB) pricing menu ===
function showCustomPricingMenu(ctx, panel, days, viaReply) {
  const panelData = getPanelByName(panel);
  if (!panelData) return safeEdit(ctx, '❌ پنل یافت نشد.', adminMenu());
  const cp = getCustomPricing(panel, days) || { price_per_gb: 0, min_gb: 1, max_gb: 100, validity: days, active: 0 };
  const text =
    `🧮 *قیمت سفارشی (حجم دلخواه)*\n` +
    `━━━━━━━━━━━━━━━━━━━━\n\n` +
    `📦 پنل: *${escapeMarkdown(panelData.display_name)}*\n` +
    `📅 بخش: *${DURATION_LABELS[days]}*\n\n` +
    `🔹 قیمت هر گیگابایت: ${cp.price_per_gb > 0 ? `*${formatNumber(cp.price_per_gb)} تومان*` : '—'}\n` +
    `🔹 حداقل حجم: *${cp.min_gb}* گیگابایت\n` +
    `🔹 حداکثر حجم: *${cp.max_gb}* گیگابایت\n` +
    `🔹 مدت اعتبار سفارشی: *${cp.validity}* روز\n` +
    `🔹 وضعیت: ${cp.active ? '🟢 فعال' : '⚪️ غیرفعال'}\n\n` +
    `💡 کاربر حجم دلخواهش را وارد می‌کند و قیمت = قیمت هر گیگ × حجم.`;
  const buttons = [
    [Markup.button.callback('💰 قیمت هر گیگابایت', `acpp_${panel}_${days}`)],
    [Markup.button.callback('⬇️ حداقل حجم (GB)', `acpm_${panel}_${days}`)],
    [Markup.button.callback('⬆️ حداکثر حجم (GB)', `acpx_${panel}_${days}`)],
    [Markup.button.callback('📅 مدت اعتبار (روز)', `acpd_${panel}_${days}`)],
    [Markup.button.callback(`${cp.active ? '🟢 غیرفعال کردن' : '⚪️ فعال کردن'}`, `acpt_${panel}_${days}`)],
    [b('بازگشت ◀️', `admin_plans_${panel}_${days}`, 'back')],
  ];
  const opts = { parse_mode: 'Markdown', ...Markup.inlineKeyboard(buttons) };
  if (viaReply) return ctx.reply(text, opts);
  return safeEdit(ctx, text, opts);
}

bot.action(/^acp_([\w]+)_(\d+)$/, (ctx) => {
  safeAnswer(ctx);
  if (ctx.from.id !== ADMIN_ID) return;
  const panel = ctx.match[1];
  const days = normalizeDuration(ctx.match[2]);
  if (!getCustomPricing(panel, days)) setCustomPricing(panel, days, 0, 1, 100, days, 0);
  showCustomPricingMenu(ctx, panel, days);
});

bot.action(/^acpp_([\w]+)_(\d+)$/, (ctx) => {
  safeAnswer(ctx);
  if (ctx.from.id !== ADMIN_ID) return;
  adminState[ADMIN_ID] = { action: 'edit_custom_pricing', field: 'price', panel: ctx.match[1], days: normalizeDuration(ctx.match[2]) };
  ctx.reply('💰 قیمت هر گیگابایت (تومان) را وارد کنید:\n(مثال: 5500)');
});

bot.action(/^acpm_([\w]+)_(\d+)$/, (ctx) => {
  safeAnswer(ctx);
  if (ctx.from.id !== ADMIN_ID) return;
  adminState[ADMIN_ID] = { action: 'edit_custom_pricing', field: 'min', panel: ctx.match[1], days: normalizeDuration(ctx.match[2]) };
  ctx.reply('⬇️ حداقل حجم مجاز (گیگابایت) را وارد کنید:\n(مثال: 1)');
});

bot.action(/^acpx_([\w]+)_(\d+)$/, (ctx) => {
  safeAnswer(ctx);
  if (ctx.from.id !== ADMIN_ID) return;
  adminState[ADMIN_ID] = { action: 'edit_custom_pricing', field: 'max', panel: ctx.match[1], days: normalizeDuration(ctx.match[2]) };
  ctx.reply('⬆️ حداکثر حجم مجاز (گیگابایت) را وارد کنید:\n(مثال: 500)');
});

bot.action(/^acpd_([\w]+)_(\d+)$/, (ctx) => {
  safeAnswer(ctx);
  if (ctx.from.id !== ADMIN_ID) return;
  adminState[ADMIN_ID] = { action: 'edit_custom_pricing', field: 'days', panel: ctx.match[1], days: normalizeDuration(ctx.match[2]) };
  ctx.reply('📅 مدت اعتبار سفارشی (روز) را وارد کنید:\n(مثال: 31)');
});

bot.action(/^acpt_([\w]+)_(\d+)$/, (ctx) => {
  safeAnswer(ctx);
  if (ctx.from.id !== ADMIN_ID) return;
  const panel = ctx.match[1];
  const days = normalizeDuration(ctx.match[2]);
  const cp = getCustomPricing(panel, days);
  if (!cp || cp.price_per_gb <= 0) {
    return safeEdit(ctx, '❌ ابتدا قیمت هر گیگابایت را وارد کنید.', Markup.inlineKeyboard([
      [b('بازگشت ◀️', `acp_${panel}_${days}`, 'back')],
    ]));
  }
  setCustomPricing(panel, days, cp.price_per_gb, cp.min_gb, cp.max_gb, cp.validity, cp.active ? 0 : 1);
  showCustomPricingMenu(ctx, panel, days);
});

bot.action(/^admin_plans_([\w]+)$/, (ctx) => {
  safeAnswer(ctx);
  if (ctx.from.id !== ADMIN_ID) return;
  const panel = ctx.match[1];
  const panelData = getPanelByName(panel);
  if (!panelData) return safeEdit(ctx, '❌ پنل یافت نشد.', adminMenu());

  // Duration sections overview
  let text = `📦 *مدیریت پلن‌های ${panelData.display_name}*\n\nبخش زمانی را انتخاب کنید:\n\n`;
  const buttons = DURATION_OPTIONS.map((d) => {
    const count = countPlansInBucket(panel, d);
    return [Markup.button.callback(`🔹 ${DURATION_LABELS[d]} (${count} پلن)`, `admin_plans_${panel}_${d}`)];
  });
  buttons.push([Markup.button.callback('➕ افزودن پلن جدید', `admin_plan_add_${panel}`)]);
  buttons.push([b('بازگشت ◀️', 'admin_plans', 'back')]);

  safeEdit(ctx, text, { parse_mode: 'Markdown', ...Markup.inlineKeyboard(buttons) });
});

bot.action(/^admin_plan_add_([\w]+)_(\d+)$/, (ctx) => {
  safeAnswer(ctx);
  if (ctx.from.id !== ADMIN_ID) return;
  const panel = ctx.match[1];
  const days = normalizeDuration(ctx.match[2]);
  const panelData = getPanelByName(panel);
  if (!panelData) return safeEdit(ctx, '❌ پنل یافت نشد.', adminMenu());
  adminState[ADMIN_ID] = { action: 'add_plan_name_gb', panel, days };
  safeEdit(ctx, `📦 افزودن پلن جدید در بخش *${DURATION_LABELS[days]}* پنل ${escapeMarkdown(panelData.display_name)}\n\nنام و حجم پلن را وارد کنید:\n(مثال: 20GB)`, {
    parse_mode: 'Markdown',
    ...Markup.inlineKeyboard([[b('لغو', `admin_plans_${panel}_${days}`, 'back')]]),
  });
});

bot.action(/^admin_plan_add_(.+)$/, (ctx) => {
  safeAnswer(ctx);
  if (ctx.from.id !== ADMIN_ID) return;
  const panel = ctx.match[1];
  adminState[ADMIN_ID] = { action: 'add_plan_name_gb', panel };
  safeEdit(ctx, '📦 نام و حجم پلن را وارد کنید:\n(مثال: 20GB)', Markup.inlineKeyboard([[b('لغو', `admin_plans_${panel}`, 'back')]]));
});

bot.action('admin_plan_add', (ctx) => {
  safeAnswer(ctx);
  if (ctx.from.id !== ADMIN_ID) return;
  const panels = getActivePanels();
  const buttons = panels.map(p => [Markup.button.callback(`🔹 ${p.display_name}`, `admin_plan_add_${p.name}`)]);
  buttons.push([b('لغو', 'admin_plans', 'back')]);
  safeEdit(ctx, '📦 پنل مورد نظر را انتخاب کنید:', Markup.inlineKeyboard(buttons));
});

bot.action(/^admin_plan_duration_(\d+)$/, (ctx) => {
  safeAnswer(ctx);
  if (ctx.from.id !== ADMIN_ID) return;
  const validity = Number(ctx.match[1]);
  const state = adminState[ADMIN_ID];
  if (!state || state.action !== 'add_plan_duration') return;
  adminState[ADMIN_ID] = { action: 'add_plan_name_gb', panel: state.panel, validity };
  safeEdit(ctx, '📦 نام و حجم پلن را وارد کنید:\n(مثال: 20GB)', Markup.inlineKeyboard([[b('لغو', 'admin_plans', 'back')]]));
});

bot.action(/^admin_plan_edit_(\d+)$/, (ctx) => {
  safeAnswer(ctx);
  if (ctx.from.id !== ADMIN_ID) return;
  const planId = Number(ctx.match[1]);
  const plan = db.prepare('SELECT * FROM plans WHERE id = ?').get(planId);
  if (!plan) return safeEdit(ctx, '❌ پلن یافت نشد.', adminMenu());

  const text =
    `✏️ *ویرایش پلن*\n\n` +
    `🔹 نام: ${escapeMarkdown(plan.name)}\n` +
    `🔹 حجم: ${plan.gb} GB\n` +
    `🔹 مدت: ${plan.validity} روز\n` +
    `🔹 قیمت: ${formatNumber(plan.price)} تومان\n\n` +
    `کدام مورد را می‌خواهید تغییر دهید؟`;

  const buttons = [
    [Markup.button.callback('📝 نام', `admin_plan_set_name_${planId}`)],
    [Markup.button.callback('💾 حجم (GB)', `admin_plan_set_gb_${planId}`)],
    [Markup.button.callback('📅 مدت (روز)', `admin_plan_set_validity_${planId}`)],
    [Markup.button.callback('💰 قیمت (تومان)', `admin_plan_set_price_${planId}`)],
    [Markup.button.callback('🗑️ حذف پلن', `admin_plan_delete_${planId}`)],
    [b('بازگشت ◀️', 'admin_plans', 'back')],
  ];

  safeEdit(ctx, text, { parse_mode: 'Markdown', ...Markup.inlineKeyboard(buttons) });
});

bot.action(/^admin_plan_set_name_(\d+)$/, (ctx) => {
  safeAnswer(ctx);
  if (ctx.from.id !== ADMIN_ID) return;
  const planId = Number(ctx.match[1]);
  adminState[ADMIN_ID] = { action: 'edit_plan_name', planId };
  ctx.reply('📝 نام جدید پلن را وارد کنید:');
});

bot.action(/^admin_plan_set_gb_(\d+)$/, (ctx) => {
  safeAnswer(ctx);
  if (ctx.from.id !== ADMIN_ID) return;
  const planId = Number(ctx.match[1]);
  adminState[ADMIN_ID] = { action: 'edit_plan_gb', planId };
  ctx.reply('💾 حجم جدید (GB) را وارد کنید:');
});

bot.action(/^admin_plan_set_validity_(\d+)$/, (ctx) => {
  safeAnswer(ctx);
  if (ctx.from.id !== ADMIN_ID) return;
  const planId = Number(ctx.match[1]);
  adminState[ADMIN_ID] = { action: 'edit_plan_validity', planId };
  ctx.reply('📅 مدت اعتبار جدید (روز) را وارد کنید:');
});

bot.action(/^admin_plan_set_price_(\d+)$/, (ctx) => {
  safeAnswer(ctx);
  if (ctx.from.id !== ADMIN_ID) return;
  const planId = Number(ctx.match[1]);
  adminState[ADMIN_ID] = { action: 'edit_plan_price', planId };
  ctx.reply('💰 قیمت جدید (تومان) را وارد کنید:');
});

bot.action(/^admin_plan_delete_(\d+)$/, (ctx) => {
  safeAnswer(ctx);
  if (ctx.from.id !== ADMIN_ID) return;
  const planId = Number(ctx.match[1]);
  const plan = db.prepare('SELECT * FROM plans WHERE id = ?').get(planId);
  if (!plan) return safeEdit(ctx, '❌ پلن یافت نشد.');

  db.prepare('DELETE FROM plans WHERE id = ?').run(planId);
  ctx.reply(`🗑️ پلن ${plan.name} حذف شد.`);
  showPlanList(ctx, plan.panel);
});

bot.action(/^admin_plan_toggle_(\d+)$/, (ctx) => {
  safeAnswer(ctx);
  if (ctx.from.id !== ADMIN_ID) return;
  const planId = Number(ctx.match[1]);
  const plan = db.prepare('SELECT * FROM plans WHERE id = ?').get(planId);
  if (!plan) return safeEdit(ctx, '❌ پلن یافت نشد.');

  const newStatus = plan.active ? 0 : 1;
  db.prepare('UPDATE plans SET active = ? WHERE id = ?').run(newStatus, planId);
  const statusText = newStatus ? 'فعال' : 'غیرفعال';
  ctx.reply(`✅ پلن ${plan.name} ${statusText} شد.`);
  showPlanList(ctx, plan.panel);
});

bot.action('admin_free_trials', async (ctx) => {
  safeAnswer(ctx);
  if (ctx.from.id !== ADMIN_ID) return;
  const allTrials = db.prepare('SELECT ft.*, u.username FROM free_trials ft LEFT JOIN users u ON ft.claimed_by = u.user_id ORDER BY ft.created_at DESC').all();
  const MAX_TRIALS = 15;
  const trials = allTrials.slice(0, MAX_TRIALS);
  const extraCount = allTrials.length - trials.length;

  let text = '🎁 مدیریت تست رایگان\n\n';
  if (allTrials.length === 0) {
    text += 'هیچ تست رایگانی وجود ندارد.';
  } else {
    trials.forEach((t) => {
      const status = t.claimed_by ? `📨 @${t.username || t.claimed_by}` : (t.active ? '✅ موجود' : '❌ غیرفعال');
      text += `#${t.id} | ${status}\n   🔗 \`${t.sub_link.substring(0, 35)}${t.sub_link.length > 35 ? '...' : ''}\`\n`;
    });
    if (extraCount > 0) text += `\n... و ${extraCount} مورد قدیمی‌تر (از بازگشت نشان داده نمی‌شود)`;
  }

  const claimedCount = db.prepare('SELECT COUNT(*) as c FROM free_trials WHERE claimed_by IS NOT NULL').get().c;

  const buttons = [
    [Markup.button.callback('➕ افزودن تست جدید', 'admin_add_trial')],
  ];
  if (claimedCount > 0) {
    buttons.push([Markup.button.callback(`🗑 حذف همه تست‌های گرفته‌شده (${claimedCount})`, 'admin_purge_trials')]);
  }

  if (trials.length > 0) {
    trials.forEach((t) => {
      buttons.push([
        Markup.button.callback(`🔍 جزئیات #${t.id}`, `admin_trial_detail_${t.id}`),
        Markup.button.callback('🗑️ حذف', `admin_delete_trial_${t.id}`),
      ]);
    });
  }

  buttons.push([b('بازگشت ◀️', 'back_to_menu', 'back')]);
  try {
    await ctx.editMessageText(text, Markup.inlineKeyboard(buttons));
  } catch (_) {
    await ctx.reply(text, Markup.inlineKeyboard(buttons));
  }
});

bot.action('admin_purge_trials', (ctx) => {
  safeAnswer(ctx);
  if (ctx.from.id !== ADMIN_ID) return;
  const count = db.prepare('SELECT COUNT(*) as c FROM free_trials WHERE claimed_by IS NOT NULL').get().c;
  if (count === 0) return safeEdit(ctx, 'هیچ تست گرفته‌شده‌ای وجود ندارد.', mainMenu());
  safeEdit(ctx,
    `⚠️ تأیید حذف\n\n${count} تست رایگان گرفته‌شده حذف شود؟\n\n(از لیست «سرویس‌های من» کاربران پاک و تلاش می‌شود از پنل هم حذف شود)`,
    Markup.inlineKeyboard([
      [Markup.button.callback('✅ بله، حذف کن', 'admin_purge_trials_confirm')],
      [b('انصراف ◀️', 'admin_free_trials', 'back')],
    ])
  );
});

bot.action('admin_purge_trials_confirm', async (ctx) => {
  safeAnswer(ctx, 'در حال حذف...');
  if (ctx.from.id !== ADMIN_ID) return;
  const trials = db.prepare('SELECT * FROM free_trials WHERE claimed_by IS NOT NULL').all();
  let panelOk = 0;
  for (const t of trials) {
    if (t.panel && t.panel_username) {
      try { await panelApi(t.panel, 'DELETE', `/user/${t.panel_username}`); panelOk++; } catch (_) {}
    }
  }
  const res = db.prepare('DELETE FROM free_trials WHERE claimed_by IS NOT NULL').run();
  console.log(`[ADMIN] Purged ${res.changes} claimed trials (panel delete ok: ${panelOk})`);
  safeEdit(ctx,
    `✅ حذف انجام شد\n\n🗑 ${res.changes} تست گرفته‌شده از دیتابیس حذف شد\n🖥 ${panelOk} مورد از پنل حذف شد`,
    Markup.inlineKeyboard([[b('بازگشت ◀️', 'admin_free_trials', 'back')]])
  );
});

bot.action('admin_add_trial', (ctx) => {
  safeAnswer(ctx);
  if (ctx.from.id !== ADMIN_ID) return;
  adminState[ADMIN_ID] = { action: 'add_trial_qr' };
  safeEdit(ctx,
    '🎁 *افزودن تست رایگان*\n\n' +
    'مرحله ۱: تصویر QR کد را ارسال کنید.\n' +
    '(اگر نمی‌خواهید QR بفرستید، متن "رد کردن" را ارسال کنید)',
    { parse_mode: 'Markdown', ...Markup.inlineKeyboard([[b('لغو', 'admin_free_trials', 'back')]]) }
  );
});

bot.action(/^admin_toggle_trial_(\d+)$/, (ctx) => {
  safeAnswer(ctx);
  if (ctx.from.id !== ADMIN_ID) return;
  const trialId = Number(ctx.match[1]);
  const trial = db.prepare('SELECT * FROM free_trials WHERE id = ?').get(trialId);
  if (!trial) return safeEdit(ctx, '❌ تست یافت نشد.');

  const newStatus = trial.active ? 0 : 1;
  db.prepare('UPDATE free_trials SET active = ? WHERE id = ?').run(newStatus, trialId);
  const statusText = newStatus ? 'فعال' : 'غیرفعال';
  ctx.reply(`✅ تست #${trialId} ${statusText} شد.`);
  // Re-show the list (limited to avoid message-too-long errors)
  const allTrialsT = db.prepare('SELECT ft.*, u.username FROM free_trials ft LEFT JOIN users u ON ft.claimed_by = u.user_id ORDER BY ft.created_at DESC').all();
  const MAX_TRIALS_T = 15;
  const trials = allTrialsT.slice(0, MAX_TRIALS_T);
  const extraCountT = allTrialsT.length - trials.length;
  let text = '🎁 مدیریت تست رایگان\n\n';
  if (allTrialsT.length === 0) {
    text += 'هیچ تست رایگانی وجود ندارد.';
  } else {
    trials.forEach((t) => {
      const status = t.claimed_by ? `📨 @${t.username || t.claimed_by}` : (t.active ? '✅ موجود' : '❌ غیرفعال');
      text += `#${t.id} | ${status}\n   🔗 \`${t.sub_link.substring(0, 35)}${t.sub_link.length > 35 ? '...' : ''}\`\n`;
    });
    if (extraCountT > 0) text += `\n... و ${extraCountT} مورد قدیمی‌تر`;
  }
  const buttons = [[Markup.button.callback('➕ افزودن تست جدید', 'admin_add_trial')]];
  trials.forEach((t) => {
    buttons.push([
      Markup.button.callback('🗑️ حذف', `admin_delete_trial_${t.id}`),
    ]);
  });
  buttons.push([b('بازگشت ◀️', 'back_to_menu', 'back')]);
  safeEdit(ctx, text, Markup.inlineKeyboard(buttons));
});

bot.action(/^admin_delete_trial_(\d+)$/, (ctx) => {
  safeAnswer(ctx);
  if (ctx.from.id !== ADMIN_ID) return;
  const trialId = Number(ctx.match[1]);
  const trial = db.prepare('SELECT * FROM free_trials WHERE id = ?').get(trialId);
  if (!trial) return safeEdit(ctx, '❌ تست یافت نشد.');

  db.prepare('DELETE FROM free_trials WHERE id = ?').run(trialId);
  ctx.reply(`🗑️ تست #${trialId} حذف شد.`);
  // Re-show the list (limited to avoid message-too-long errors)
  const allTrialsD = db.prepare('SELECT ft.*, u.username FROM free_trials ft LEFT JOIN users u ON ft.claimed_by = u.user_id ORDER BY ft.created_at DESC').all();
  const MAX_TRIALS_D = 15;
  const trials = allTrialsD.slice(0, MAX_TRIALS_D);
  const extraCountD = allTrialsD.length - trials.length;
  let text = '🎁 مدیریت تست رایگان\n\n';
  if (allTrialsD.length === 0) {
    text += 'هیچ تست رایگانی وجود ندارد.';
  } else {
    trials.forEach((t) => {
      const status = t.claimed_by ? `📨 @${t.username || t.claimed_by}` : (t.active ? '✅ موجود' : '❌ غیرفعال');
      text += `#${t.id} | ${status}\n   🔗 \`${t.sub_link.substring(0, 35)}${t.sub_link.length > 35 ? '...' : ''}\`\n`;
    });
    if (extraCountD > 0) text += `\n... و ${extraCountD} مورد قدیمی‌تر`;
  }
  const buttons = [[Markup.button.callback('➕ افزودن تست جدید', 'admin_add_trial')]];
  trials.forEach((t) => {
    buttons.push([
      Markup.button.callback('🗑️ حذف', `admin_delete_trial_${t.id}`),
    ]);
  });
  buttons.push([b('بازگشت ◀️', 'back_to_menu', 'back')]);
  safeEdit(ctx, text, Markup.inlineKeyboard(buttons));
});

bot.action(/^admin_trial_detail_(\d+)$/, async (ctx) => {
  safeAnswer(ctx);
  if (ctx.from.id !== ADMIN_ID) return;
  const trialId = Number(ctx.match[1]);
  const trial = db.prepare('SELECT ft.*, u.username, u.first_name FROM free_trials ft LEFT JOIN users u ON ft.claimed_by = u.user_id WHERE ft.id = ?').get(trialId);
  if (!trial) return safeEdit(ctx, '❌ تست یافت نشد.');

  const status = trial.claimed_by ? `📨 ارسال شده` : (trial.active ? '✅ موجود' : '❌ غیرفعال');
  const claimedBy = trial.claimed_by ? `@${trial.username || 'ندارد'} (${trial.claimed_by})\n   نام: ${trial.first_name || 'ندارد'}` : '---';
  const hasQR = trial.qr_file_id ? '✅ دارد' : '❌ ندارد';

  let text = '🔍 جزئیات تست رایگان\n\n';
  text += `شناسه: #${trial.id}\n`;
  text += `وضعیت: ${status}\n`;
  text += `تاریخ ایجاد: ${trial.created_at}\n`;
  text += ` QR: ${hasQR}\n`;
  text += `ارسال شده به: ${claimedBy}\n\n`;
  text += `لینک اشتراک:\n${trial.sub_link}`;

  const buttons = [
    [Markup.button.callback('🗑️ حذف', `admin_delete_trial_${trial.id}`)],
    [b('بازگشت ◀️', 'admin_free_trials', 'back')],
  ];

  if (trial.qr_file_id && trial.claimed_by) {
    buttons.unshift([Markup.button.callback('📤 ارسال مجدد QR', `admin_resend_trial_${trial.id}`)]);
  }

  try {
    await ctx.editMessageText(text, Markup.inlineKeyboard(buttons));
  } catch (_) {
    await ctx.reply(text, Markup.inlineKeyboard(buttons));
  }
});

bot.action(/^admin_resend_trial_(\d+)$/, async (ctx) => {
  safeAnswer(ctx);
  if (ctx.from.id !== ADMIN_ID) return;
  const trialId = Number(ctx.match[1]);
  const trial = db.prepare('SELECT * FROM free_trials WHERE id = ?').get(trialId);
  if (!trial || !trial.claimed_by || !trial.qr_file_id) return safeEdit(ctx, '❌ اطلاعات کافی وجود ندارد.');

  try {
    await bot.telegram.sendPhoto(trial.claimed_by, trial.qr_file_id, {
      caption: `🔄 QR کد تست رایگان شما مجدداً ارسال شد.\n\n🔗 لینک اشتراک:\n${trial.sub_link}`,
    });
    ctx.reply(`✅ QR کد مجدداً برای کاربر ${trial.claimed_by} ارسال شد.`);
  } catch (err) {
    ctx.reply(`❌ خطا در ارسال: ${err.message}`);
  }
});

function adminBotSettingsText() {
  const maskedPass = PANEL_PASSWORD ? '••••••••' : '---';
  const welcomeImgStatus = welcomeImage ? '✅ تنظیم شده' : '❌ تنظیم نشده';

  // Get panels info
  const panels = getAllPanels();
  let panelsText = '';
  panels.forEach((p) => {
    const creds = getPanelCredentials(p.name);
    const hasCustomCreds = creds.url !== PANEL_URL || creds.username !== PANEL_USERNAME || creds.password !== PANEL_PASSWORD;
    panelsText += `   🔹 ${escapeMarkdown(p.display_name)} (${escapeMarkdown(p.name)}): ${hasCustomCreds ? '✅ اختصاصی' : '🌐 سراسری'}\n`;
    if (hasCustomCreds) {
      panelsText += `      URL: ${escapeMarkdown(creds.url)}\n`;
      panelsText += `      Username: ${escapeMarkdown(creds.username)}\n`;
    }
  });
  if (!panelsText) panelsText = '   (هیچ پنلی تعریف نشده)';

  return `⚙️ *تنظیمات ربات*\n━━━━━━━━━━━━━━━━━━\n\n` +
    `💰 *مالی*\n` +
    `   📌 پاداش دعوت: ${formatNumber(referralReward)} تومان\n` +
    `   💳 شماره کارت: ${escapeMarkdown(CARD_NUMBER || '---')}\n` +
    `   👤 نام صاحب کارت: ${escapeMarkdown(CARD_OWNER || '---')}\n` +
    `   💰 حداقل شارژ: ${formatNumber(minCharge)} تومان\n` +
    `   💰 حداکثر شارژ: ${formatNumber(maxCharge)} تومان\n` +
    `   ⏳ بخش‌های زمانی: ${DURATION_OPTIONS.map(d => `${DURATION_LABELS[d]}${durationsEnabled[d] ? '✅' : '❌'}`).join(' ')}\n\n` +
    `🌐 *تنظیمات API پنل VPN (سراسری)*\n` +
    `   🔗 آدرس پنل: \`${PANEL_URL}\`\n` +
    `   👤 یوزرنیم: \`${PANEL_USERNAME}\`\n` +
    `   🔒 پسورد: \`${maskedPass}\`\n\n` +
    `🖥 *پنل‌ها و credentials اختصاصی:*\n` +
    panelsText + '\n' +
    `📝 *پیام‌ها*\n` +
    `   👋 پیام خوش‌آمدگویی (${welcomeMessage.length} کاراکتر)\n` +
    `   🖼 تصویر خوش‌آمدگویی: ${welcomeImgStatus}\n` +
    `   📢 پیام عضویت اجباری (${channelMessage.length} کاراکتر)\n\n` +
    `📈 *گزارش روزانه:* ${settingsVal('dailyReportOn', 'true') !== 'false' ? '✅ خودکار، هر نیمه‌شب ساعت ۲۴' : '❌ خاموش'}\n` +
    `⏳ *یادآوری انقضا (۳ روز قبل):* ${expiryOn('expiryReminders') ? '✅' : '❌'}\n` +
    `🔄 *تمدید خودکار از کیف‌پول:* ${expiryOn('autoRenew') ? '✅' : '❌'}\n\n` +
    `🔗 *کانال و پشتیبانی*\n` +
    `   📢 کانال/گروههای اجباری: ${getMandatoryChats().map((c) => escapeMarkdown(chatDisplay(c))).join('، ') || '---'}\n` +
    `   👤 پشتیبانی: @${escapeMarkdown(ADMIN_USERNAME)}\n\n` +
    `━━━━━━━━━━━━━━━━━━`;
}

function adminBotSettingsKeyboard() {
  return Markup.inlineKeyboard([
    [Markup.button.callback('📌 پاداش دعوت', 'admin_edit_referral')],
    [Markup.button.callback('💳 شماره کارت', 'admin_edit_card_number'), Markup.button.callback('👤 نام صاحب کارت', 'admin_edit_card_owner')],
    [Markup.button.callback('💰 حداقل شارژ', 'admin_edit_min_charge'), Markup.button.callback('💰 حداکثر شارژ', 'admin_edit_max_charge')],
    [Markup.button.callback('⏳ بخش‌های زمانی (30/60/90 روزه)', 'admin_durations')],
    [Markup.button.callback('👋 پیام خوش‌آمدگویی', 'admin_edit_welcome')],
    [Markup.button.callback('🖼 تصویر خوش‌آمدگویی', 'admin_edit_welcome_image')],
    [Markup.button.callback('📢 پیام عضویت', 'admin_edit_channel_msg')],
    [Markup.button.callback('📢 کانال/گروههای اجباری', 'admin_channels')],
    [Markup.button.callback('👤 پشتیبانی', 'admin_edit_support_username')],
    [Markup.button.callback('🖥 مدیریت پنل‌ها', 'admin_panels')],
    [Markup.button.callback(`📈 گزارش خودکار: ${settingsVal('dailyReportOn', 'true') !== 'false' ? '🟢 روشن' : '🔴 خاموش'}`, 'admin_toggle_daily_report')],
    [Markup.button.callback(`⏳ یادآوری انقضا: ${expiryOn('expiryReminders') ? '🟢 روشن' : '🔴 خاموش'}`, 'admin_toggle_expiry_reminder')],
    [Markup.button.callback(`🔄 تمدید خودکار: ${expiryOn('autoRenew') ? '🟢 روشن' : '🔴 خاموش'}`, 'admin_toggle_auto_renew')],
    [Markup.button.callback(`📩 تایید خودکار شارژ با پیامک: ${settingsVal('smsAutoConfirm', 'true') !== 'false' ? '🟢 روشن' : '🔴 خاموش'}`, 'admin_toggle_sms_auto')],
    [b('بازگشت ◀️', 'back_to_menu', 'back')],
  ]);
}

function durationsSettingsText() {
  return `⏳ *بخش‌های زمانی فروش*\n\nهر بخش را فعال یا غیرفعال کنید:\n(پلن‌های فعلی 31 روزه در بخش 30 روزه هستند)`;
}

function durationsSettingsKeyboard() {
  const rows = DURATION_OPTIONS.map((d) => [
    Markup.button.callback(
      `${DURATION_LABELS[d]}: ${durationsEnabled[d] ? '✅ فعال' : '❌ غیرفعال'}`,
      `admin_duration_toggle_${d}`
    ),
  ]);
  rows.push([b('بازگشت ◀️', 'admin_bot_settings', 'back')]);
  return Markup.inlineKeyboard(rows);
}

bot.action('admin_durations', (ctx) => {
  safeAnswer(ctx);
  if (ctx.from.id !== ADMIN_ID) return;
  safeEdit(ctx, durationsSettingsText(), { parse_mode: 'Markdown', ...durationsSettingsKeyboard() });
});

bot.action(/^admin_duration_toggle_(\d+)$/, (ctx) => {
  safeAnswer(ctx);
  if (ctx.from.id !== ADMIN_ID) return;
  const days = Number(ctx.match[1]);
  if (!DURATION_OPTIONS.includes(days)) return;
  durationsEnabled[days] = !durationsEnabled[days];
  saveSettings();
  safeEdit(ctx, durationsSettingsText(), { parse_mode: 'Markdown', ...durationsSettingsKeyboard() });
});

bot.action('admin_bot_settings', async (ctx) => {
  safeAnswer(ctx);
  if (ctx.from.id !== ADMIN_ID) return;
  try {
    await ctx.editMessageText(adminBotSettingsText(), { parse_mode: 'Markdown', ...adminBotSettingsKeyboard() });
  } catch (err) {
    console.error('admin_bot_settings error:', err.message);
    try {
      await ctx.editMessageText(adminBotSettingsText().replace(/[*_`]/g, ''), { ...adminBotSettingsKeyboard() });
    } catch (err2) {
      console.error('admin_bot_settings retry error:', err2.message);
      await ctx.reply('❌ خطا در باز کردن تنظیمات: ' + err2.message);
    }
  }
});

bot.action('admin_edit_referral', (ctx) => {
  safeAnswer(ctx);
  if (ctx.from.id !== ADMIN_ID) return;
  adminState[ADMIN_ID] = { action: 'edit_setting_referral' };
  safeEdit(ctx, `📌 پاداش دعوت فعلی: *${formatNumber(referralReward)}* تومان\n\nمبلغ جدید را ارسال کنید:`, {
    parse_mode: 'Markdown',
    ...Markup.inlineKeyboard([[b('لغو', 'admin_bot_settings', 'back')]]),
  });
});

bot.action('admin_edit_card_number', (ctx) => {
  safeAnswer(ctx);
  if (ctx.from.id !== ADMIN_ID) return;
  adminState[ADMIN_ID] = { action: 'edit_setting_card_number' };
  safeEdit(ctx, `💳 شماره کارت فعلی: \`${CARD_NUMBER || '---'}\`\n\nشماره کارت جدید را ارسال کنید:`, {
    parse_mode: 'Markdown',
    ...Markup.inlineKeyboard([[b('لغو', 'admin_bot_settings', 'back')]]),
  });
});

bot.action('admin_edit_card_owner', (ctx) => {
  safeAnswer(ctx);
  if (ctx.from.id !== ADMIN_ID) return;
  adminState[ADMIN_ID] = { action: 'edit_setting_card_owner' };
  safeEdit(ctx, `👤 نام صاحب کارت فعلی: ${CARD_OWNER || '---'}\n\nنام جدید را ارسال کنید:`, {
    ...Markup.inlineKeyboard([[b('لغو', 'admin_bot_settings', 'back')]]),
  });
});

bot.action('admin_edit_min_charge', (ctx) => {
  safeAnswer(ctx);
  if (ctx.from.id !== ADMIN_ID) return;
  adminState[ADMIN_ID] = { action: 'edit_setting_min_charge' };
  safeEdit(ctx, `💰 حداقل شارژ فعلی: *${formatNumber(minCharge)}* تومان\n\nمبلغ جدید را ارسال کنید:`, {
    parse_mode: 'Markdown',
    ...Markup.inlineKeyboard([[b('لغو', 'admin_bot_settings', 'back')]]),
  });
});

bot.action('admin_edit_max_charge', (ctx) => {
  safeAnswer(ctx);
  if (ctx.from.id !== ADMIN_ID) return;
  adminState[ADMIN_ID] = { action: 'edit_setting_max_charge' };
  safeEdit(ctx, `💰 حداکثر شارژ فعلی: *${formatNumber(maxCharge)}* تومان\n\nمبلغ جدید را ارسال کنید:`, {
    parse_mode: 'Markdown',
    ...Markup.inlineKeyboard([[b('لغو', 'admin_bot_settings', 'back')]]),
  });
});

bot.action('admin_edit_welcome', (ctx) => {
  safeAnswer(ctx);
  if (ctx.from.id !== ADMIN_ID) return;
  adminState[ADMIN_ID] = { action: 'edit_setting_welcome' };
  safeEdit(ctx, `👋 *پیام خوش‌آمدگویی فعلی:*\n\n${welcomeMessage}\n\n📝 متن جدید را ارسال کنید:`, {
    parse_mode: 'Markdown',
    ...Markup.inlineKeyboard([[b('لغو', 'admin_bot_settings', 'back')]]),
  });
});

function channelsSettingsText() {
  const chats = getMandatoryChats();
  const list = chats.length
    ? chats.map((c, i) => `${i + 1}. ${escapeMarkdown(chatDisplay(c))}`).join('\n')
    : '(هیچ کانالی تنظیم نشده)';
  return `📢 *کانال/گروههای عضویت اجباری*\n\n${list}\n\n` +
    `⚠️ کاربر باید عضو «همه» موارد بالا باشد.\n` +
    `💰 جایزه رفرال هم فقط بعد از عضویت داده میشود.`;
}

function channelsSettingsKeyboard() {
  const rows = getMandatoryChats().map((c, i) => [
    Markup.button.callback(`🗑️ حذف ${chatDisplay(c)}`, `admin_remove_channel_${i}`),
  ]);
  rows.unshift([Markup.button.callback('➕ اضافه کردن کانال/گروه', 'admin_add_channel')]);
  rows.push([b('بازگشت ◀️', 'admin_bot_settings', 'back')]);
  return Markup.inlineKeyboard(rows);
}

bot.action('admin_channels', (ctx) => {
  safeAnswer(ctx);
  if (ctx.from.id !== ADMIN_ID) return;
  safeEdit(ctx, channelsSettingsText(), { parse_mode: 'Markdown', ...channelsSettingsKeyboard() });
});

bot.action('admin_add_channel', (ctx) => {
  safeAnswer(ctx);
  if (ctx.from.id !== ADMIN_ID) return;
  adminState[ADMIN_ID] = { action: 'add_channel' };
  safeEdit(ctx, `📢 نام کانال یا گروه را ارسال کنید:\n(مثلاً: @mychannel یا آیدی عددی -1001234567890)`, Markup.inlineKeyboard([[b('لغو', 'admin_channels', 'back')]]));
});

bot.action(/^admin_remove_channel_(\d+)$/, (ctx) => {
  safeAnswer(ctx);
  if (ctx.from.id !== ADMIN_ID) return;
  const idx = Number(ctx.match[1]);
  const chats = getMandatoryChats();
  if (idx < 0 || idx >= chats.length) return;
  const removed = chats.splice(idx, 1)[0];
  setMandatoryChats(chats);
  console.log(`[CHANNELS] removed: ${removed}`);
  safeEdit(ctx, `✅ ${escapeMarkdown(chatDisplay(removed))} حذف شد.\n\n` + channelsSettingsText(), { parse_mode: 'Markdown', ...channelsSettingsKeyboard() });
});

bot.action('admin_edit_channel_msg', (ctx) => {
  safeAnswer(ctx);
  if (ctx.from.id !== ADMIN_ID) return;
  adminState[ADMIN_ID] = { action: 'edit_setting_channel_msg' };
  safeEdit(ctx, `📢 *پیام عضویت اجباری فعلی:*\n\n${channelMessage.replace('{CHANNEL}', getMandatoryChats().map(chatDisplay).join('\n') || '---')}\n\n📝 متن جدید را ارسال کنید:\n(از @{CHANNEL} برای نام کانال استفاده کنید)`, {
    parse_mode: 'Markdown',
    ...Markup.inlineKeyboard([[b('لغو', 'admin_bot_settings', 'back')]]),
  });
});

bot.action('admin_edit_support_username', (ctx) => {
  safeAnswer(ctx);
  if (ctx.from.id !== ADMIN_ID) return;
  adminState[ADMIN_ID] = { action: 'edit_setting_support' };
  safeEdit(ctx, `👤 نام کاربری پشتیبانی فعلی: @${ADMIN_USERNAME}\n\nنام کاربری جدید را ارسال کنید: (بدون @)`, {
    ...Markup.inlineKeyboard([[b('لغو', 'admin_bot_settings', 'back')]]),
  });
});

bot.action('admin_edit_welcome_image', (ctx) => {
  safeAnswer(ctx);
  if (ctx.from.id !== ADMIN_ID) return;
  adminState[ADMIN_ID] = { action: 'edit_setting_welcome_image' };
  const currentStatus = welcomeImage ? '✅ تصویر فعلی تنظیم شده' : '❌ تنظیم نشده';
  safeEdit(ctx, `🖼 *تصویر خوش‌آمدگویی*\n\n${currentStatus}\n\n📸 یک تصویر ارسال کنید:\n(یا "حذف" برای غیرفعال کردن)`, {
    parse_mode: 'Markdown',
    ...Markup.inlineKeyboard([[b('لغو', 'admin_bot_settings', 'back')]]),
  });
});

bot.action('admin_edit_panel_url', (ctx) => {
  safeAnswer(ctx);
  if (ctx.from.id !== ADMIN_ID) return;
  adminState[ADMIN_ID] = { action: 'edit_setting_panel_url' };
  safeEdit(ctx, `🔗 *آدرس فعلی پنل:*\n\`${PANEL_URL}\`\n\n📝 آدرس جدید را ارسال کنید:\n(مثال: https://panel.example.com)`, {
    parse_mode: 'Markdown',
    ...Markup.inlineKeyboard([[b('لغو', 'admin_bot_settings', 'back')]]),
  });
});

bot.action('admin_edit_panel_username', (ctx) => {
  safeAnswer(ctx);
  if (ctx.from.id !== ADMIN_ID) return;
  adminState[ADMIN_ID] = { action: 'edit_setting_panel_username' };
  safeEdit(ctx, `👤 یوزرنیم فعلی پنل:\n\`${PANEL_USERNAME}\`\n\n📝 یوزرنیم جدید را ارسال کنید:`, {
    parse_mode: 'Markdown',
    ...Markup.inlineKeyboard([[b('لغو', 'admin_bot_settings', 'back')]]),
  });
});

bot.action('admin_edit_panel_password', (ctx) => {
  safeAnswer(ctx);
  if (ctx.from.id !== ADMIN_ID) return;
  adminState[ADMIN_ID] = { action: 'edit_setting_panel_password' };
  const maskedPass = PANEL_PASSWORD ? '••••••••' : '---';
  safeEdit(ctx, `🔒 پسورد فعلی پنل: ${maskedPass}\n\n📝 پسورد جدید را ارسال کنید:`, {
    ...Markup.inlineKeyboard([[b('لغو', 'admin_bot_settings', 'back')]]),
  });
});

bot.action('admin_backup', async (ctx) => {
  safeAnswer(ctx);
  if (ctx.from.id !== ADMIN_ID) return;

  const fs = require('fs');
  const path = require('path');
  const crypto = require('crypto');

  const dbPath = process.env.DB_PATH || '/data/bot.db';

  if (!fs.existsSync(dbPath)) {
    return ctx.reply('❌ فایل دیتابیس پیدا نشد: ' + dbPath);
  }

  // Force WAL checkpoint to ensure all data is in the main .db file
  try {
    db.pragma('wal_checkpoint = TRUNCATE');
    console.log('[BACKUP] WAL checkpoint completed');
  } catch (e) {
    console.warn('[BACKUP] WAL checkpoint warning:', e.message);
  }

  const stats = fs.statSync(dbPath);
  const fileSizeKB = (stats.size / 1024).toFixed(2);
  const fileSizeMB = (stats.size / (1024 * 1024)).toFixed(2);

  // List all .db files in /data for debugging
  let dbFilesInfo = '';
  try {
    const dataDir = path.dirname(dbPath);
    const files = fs.readdirSync(dataDir).filter(f => f.endsWith('.db') || f.endsWith('.db-shm') || f.endsWith('.db-wal'));
    dbFilesInfo = '\n📂 فایل‌های دیتابیس در ' + dataDir + ':\n' + files.map(f => {
      const fpath = path.join(dataDir, f);
      const fstat = fs.statSync(fpath);
      return `   ▫️ ${f} (${(fstat.size/1024).toFixed(1)} KB)`;
    }).join('\n');
  } catch (e) {
    dbFilesInfo = '\n📂 خطا در لیست فایل‌ها: ' + e.message;
  }

  // Calculate MD5 checksum for file verification
  const fileBuffer = fs.readFileSync(dbPath);
  const md5Hash = crypto.createHash('md5').update(fileBuffer).digest('hex').substring(0, 8);

  // Count records in each table for verification + sample users
  let counts = {};
  let sampleUsers = '';
  try {
    counts = {
      users: db.prepare('SELECT COUNT(*) as c FROM users').get().c,
      orders: db.prepare('SELECT COUNT(*) as c FROM orders').get().c,
      charges: db.prepare('SELECT COUNT(*) as c FROM charges').get().c,
      plans: db.prepare('SELECT COUNT(*) as c FROM plans').get().c,
      panels: db.prepare('SELECT COUNT(*) as c FROM panels').get().c,
      free_trials: db.prepare('SELECT COUNT(*) as c FROM free_trials').get().c,
      discount_codes: db.prepare('SELECT COUNT(*) as c FROM discount_codes').get().c,
      settings: db.prepare('SELECT COUNT(*) as c FROM settings').get().c,
    };
    // Get sample of users
    const users = db.prepare('SELECT user_id, username, wallet, referred_by, created_at FROM users ORDER BY created_at DESC LIMIT 5').all();
    if (users.length > 0) {
      sampleUsers = '\n👥 نمونه کاربران (آخرین ۵):\n' + users.map(u => `   ▫️ ${u.user_id} | @${u.username || '---'} | ${u.wallet} تومان | ref: ${u.referred_by || '---'} | ${u.created_at}`).join('\n');
    }
  } catch (e) {
    counts = { error: e.message };
  }

  // Filename with timestamp and hash
  const timestamp = new Date().toISOString().replace(/[:.]/g, '-').substring(0, 19);
  const filename = `bot-backup-${timestamp}-${md5Hash}.db`;

  // Send database file directly
  await ctx.replyWithDocument({
    source: dbPath,
    filename: filename
  }, {
    caption: `✅ بکاپ دیتابیس (Railway Volume /data)\n\n📅 ${new Date().toLocaleString('fa-IR')}\n📁 فایل: ${filename}\n📦 حجم: ${fileSizeKB} KB (${fileSizeMB} MB)\n🔐 MD5: ${md5Hash}\n📍 مسیر دیتابیس: ${dbPath}${dbFilesInfo}\n\n📊 تعداد رکوردها:\n` +
    Object.entries(counts).map(([k, v]) => `   ▫️ ${k}: ${v}`).join('\n') +
    sampleUsers +
    `\n\n💡 برای ریستور: این فایل رو به /data/bot.db کپی کنید`
  });
});

bot.action('admin_restore', (ctx) => {
  safeAnswer(ctx);
  if (ctx.from.id !== ADMIN_ID) return;
  adminState[ADMIN_ID] = { action: 'restore_wait_file' };
  safeEdit(ctx, '♻️ *ریستور دیتابیس*\n\nفایل بکاپ (.db) را به صورت *فایل* (نه عکس) همینجا ارسال کنید.\n\n⚠️ فایل ابتدا بررسی می‌شود و فقط با تایید شما جایگزین می‌گردد.', {
    parse_mode: 'Markdown',
    ...Markup.inlineKeyboard([[b('لغو', 'back_to_menu', 'back')]]),
  });
});

bot.action('admin_restore_confirm', async (ctx) => {
  safeAnswer(ctx);
  if (ctx.from.id !== ADMIN_ID) return;
  const st = adminState[ADMIN_ID];
  if (!st || st.action !== 'restore_confirm' || !st.file) {
    return safeEdit(ctx, '❌ فایلی برای ریستور آماده نیست. دوباره تلاش کنید.');
  }
  const tmp = st.file;
  delete adminState[ADMIN_ID];
  try {
    // Final re-validation
    const vdb = new Database(tmp, { readonly: true });
    try {
      if (vdb.pragma('integrity_check', { simple: true }) !== 'ok') throw new Error('corrupt');
      vdb.prepare('SELECT COUNT(*) as c FROM users').get();
    } finally {
      try { vdb.close(); } catch (_) {}
    }
    // Quiesce: block money-moving actions during the swap.
    botOff = true;
    try { db.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)").run('botOff', 'true'); } catch (_) {}
    db.close();
    try { fs.unlinkSync(dbPath + '-wal'); } catch (_) {}
    try { fs.unlinkSync(dbPath + '-shm'); } catch (_) {}
    fs.renameSync(tmp, dbPath);
    await ctx.reply('✅ دیتابیس جایگزین شد. ربات در حال ری‌استارت است...');
    setTimeout(() => process.exit(1), 1500); // Railway restarts on failure exit
  } catch (e) {
    console.error('[RESTORE] swap failed:', e.message);
    try { fs.unlinkSync(tmp); } catch (_) {}
    ctx.reply('❌ خطا در جایگزینی: ' + e.message);
  }
});

bot.catch((err, ctx) => {
  console.error(`Error for ${ctx.updateType}:`, err.message);
  console.error(err.stack);
});

// Show ☰ menu button on left of input bar for all users
bot.telegram.setChatMenuButton({ type: 'commands' }).catch(() => {});

async function adminQuickPanel(ctx) {
  const panels = getAllPanels();
  let text = `🔄 <b>تغییر پنل VPN (سراسری)</b>\n\n`;
  text += `🔗 <b>آدرس پیش‌فرض:</b> ${PANEL_URL}\n`;
  text += `👤 <b>یوزرنیم پیش‌فرض:</b> ${PANEL_USERNAME}\n`;
  text += `🔑 <b>رمز پیش‌فرض:</b> ${"*".repeat((PANEL_PASSWORD || '').length)}\n\n`;
  text += `📝 برای تغییر تنظیمات سراسری یا مدیریت پنل‌های اختصاصی، گزینه زیر را انتخاب کنید:`;

  const buttons = [
    [Markup.button.callback('🔗 تغییر آدرس پیش‌فرض', 'admin_quick_url')],
    [Markup.button.callback('👤 تغییر یوزرنیم پیش‌فرض', 'admin_quick_user')],
    [Markup.button.callback('🔑 تغییر رمز پیش‌فرض', 'admin_quick_pass')],
    [Markup.button.callback('🧪 تست اتصال پیش‌فرض', 'admin_quick_test')],
    [Markup.button.callback('🖥 مدیریت پنل‌ها (اختصاصی)', 'admin_panels')],
    [b('◀️ بازگشت', 'back_to_menu', 'back')],
  ];

  await safeEdit(ctx, text, {
    parse_mode: 'HTML',
    ...Markup.inlineKeyboard(buttons),
  });
}

// Quick panel change handler
bot.action('admin_quick_panel', async (ctx) => {
  safeAnswer(ctx);
  if (ctx.from.id !== ADMIN_ID) return;
  await adminQuickPanel(ctx);
});

bot.action('admin_quick_url', (ctx) => {
  safeAnswer(ctx);
  if (ctx.from.id !== ADMIN_ID) return;
  adminState[ADMIN_ID] = { action: 'edit_setting_panel_url', from: 'admin_quick_panel' };
  safeEdit(ctx, `🔗 آدرس فعلی: <code>${PANEL_URL}</code>\n\n📝 آدرس جدید را ارسال کنید:`, {
    parse_mode: 'HTML',
    ...Markup.inlineKeyboard([[b('لغو', 'admin_quick_panel', 'back')]]),
  });
});

bot.action('admin_quick_user', (ctx) => {
  safeAnswer(ctx);
  if (ctx.from.id !== ADMIN_ID) return;
  adminState[ADMIN_ID] = { action: 'edit_setting_panel_username', from: 'admin_quick_panel' };
  safeEdit(ctx, `👤 یوزرنیم فعلی: <code>${PANEL_USERNAME}</code>\n\n📝 یوزرنیم جدید را ارسال کنید:`, {
    parse_mode: 'HTML',
    ...Markup.inlineKeyboard([[b('لغو', 'admin_quick_panel', 'back')]]),
  });
});

bot.action('admin_quick_pass', (ctx) => {
  safeAnswer(ctx);
  if (ctx.from.id !== ADMIN_ID) return;
  adminState[ADMIN_ID] = { action: 'edit_setting_panel_password', from: 'admin_quick_panel' };
  safeEdit(ctx, `🔑 رمز فعلی: <code>${'*'.repeat(8)}</code>\n\n📝 رمز جدید را ارسال کنید:`, {
    parse_mode: 'HTML',
    ...Markup.inlineKeyboard([[b('لغو', 'admin_quick_panel', 'back')]]),
  });
});

bot.action('admin_quick_test', async (ctx) => {
  safeAnswer(ctx);
  if (ctx.from.id !== ADMIN_ID) return;
  try {
    await ctx.editMessageText('🧪 در حال تست اتصال پنل پیش‌فرض...');
    const panelName = 'pasarguard';
    panelTokenCache[panelName] = { token: null, expiry: 0, detectedApiPath: null };
    const token = await getPanelToken(panelName);
    let userCount = '?';
    try {
      const users = await panelApi(panelName, 'GET', '/users');
      if (users && users.users) userCount = users.users.length;
      else if (Array.isArray(users)) userCount = users.length;
    } catch (_) {
      try {
        const users = await panelApi(panelName, 'GET', '/user?limit=1');
        userCount = users.total || '?';
      } catch (_) {}
    }
    const cache = panelTokenCache[panelName];
    const apiPath = cache?.detectedApiPath || 'نامشخص';
    await ctx.reply(`✅ اتصال برقرار!\n\n🔗 ${PANEL_URL}\n👤 ${PANEL_USERNAME}\n📡 مسیر API: ${apiPath}\n👥 کاربران: ${userCount}`);
  } catch (err) {
    await ctx.reply(`❌ خطا در اتصال:\n\n🔗 ${PANEL_URL}\n👤 ${PANEL_USERNAME}\n\nخطا: ${err.message}`);
  }
  adminQuickPanel(ctx);
});

// === Auto-cleanup of free trials ===
// Removes finished trials (24h passed OR traffic exhausted OR panel user gone)
// from the panel AND from "سرویس‌های من" automatically.
function trialTimestampMs(ts) {
  if (!ts) return null;
  let s = String(ts).trim();
  if (!(/[zZ]$/.test(s) || /[+-]\d\d:?\d\d$/.test(s))) s = s.replace(' ', 'T') + 'Z';
  const ms = new Date(s).getTime();
  return isFinite(ms) ? ms : null;
}

async function cleanupFreeTrials() {
  const now = Date.now();
  const trials = db.prepare('SELECT * FROM free_trials WHERE active = 1 AND claimed_by IS NOT NULL').all();
  for (const t of trials) {
    const createdMs = trialTimestampMs(t.created_at);
    const past24h = createdMs !== null && now - createdMs > 24 * 3600 * 1000;
    let finished = past24h;
    let userExistsOnPanel = false;

    if (t.panel && t.panel_username && !finished) {
      try {
        const info = await panelApi(t.panel, 'GET', `/user/${t.panel_username}`);
        if (info && info.username) {
          userExistsOnPanel = true;
          const nowSec = Math.floor(now / 1000);
          const exp = Number(info.expire);
          const expired = Number.isFinite(exp) && exp > 0 && exp <= nowSec;
          const exhausted = Number(info.data_limit) > 0 && Number(info.used_traffic) >= Number(info.data_limit);
          if (expired || exhausted) finished = true;
        } else {
          finished = true; // panel answered but user is already gone
        }
      } catch (_) {
        // panel unreachable - only the hard 24h fallback applies
      }
    }

    if (!finished) continue;

    if ((userExistsOnPanel || past24h) && t.panel && t.panel_username) {
      try { await panelApi(t.panel, 'DELETE', `/user/${t.panel_username}`); } catch (_) {}
    }
    try {
      db.prepare('UPDATE free_trials SET active = 0 WHERE id = ?').run(t.id);
      console.log(`[TRIAL_CLEANUP] Trial #${t.id} finished -> removed from panel + my_services`);
    } catch (e) {
      console.error('[TRIAL_CLEANUP] db update failed:', e.message);
    }
  }
}

// === 📈 گزارش روزانه (Daily Report) ===
// هر نیمه‌شب ساعت ۰۰:۰۰ به وقت تهران، گزارش روز گذشته برای ادمین ارسال می‌شود.
// آخرین روزِ گزارش‌شده در settings (dailyReportLast) ذخیره می‌شود تا با ری‌استارت
// (مثلاً deploy روی Railway) دوباره ارسال نشود.
const TEHRAN_OFFSET_MIN = 210; // UTC+3:30 — ایران ساعت تابستانی ندارد

function settingsVal(key, def = null) {
  const row = db.prepare('SELECT value FROM settings WHERE key = ?').get(key);
  return row ? row.value : def;
}

function settingsSet(key, value) {
  db.prepare('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)').run(key, String(value));
}

function dailyReportOn() {
  return settingsVal('dailyReportOn', 'true') !== 'false';
}

// تاریخ میلادی به وقت تهران (YYYY-MM-DD)؛ offsetDays=−1 یعنی دیروز
function tehranDateStr(offsetDays = 0) {
  const d = new Date(Date.now() + TEHRAN_OFFSET_MIN * 60000);
  d.setUTCDate(d.getUTCDate() + offsetDays);
  return d.toISOString().slice(0, 10);
}

function tehranMinutesNow() {
  const d = new Date(Date.now() + TEHRAN_OFFSET_MIN * 60000);
  return d.getUTCHours() * 60 + d.getUTCMinutes();
}

// شمارش‌های یک روز مشخص (created_at به UTC ذخیره می‌شود ⇒ +210 دقیقه = وقت تهران)
function buildDailyReport(dayStr, title) {
  const D = `date(created_at, '+210 minutes') = '${dayStr}'`;
  const TD = `date(claimed_at, '+210 minutes') = '${dayStr}'`;
  const one = (sql, col = 'c') => db.prepare(sql).get()[col];

  const newUsers = one(`SELECT COUNT(*) c FROM users WHERE ${D}`);
  const newReferrals = one(`SELECT COUNT(*) c FROM users WHERE ${D} AND referred_by IS NOT NULL`);

  const ordersTotal = one(`SELECT COUNT(*) c FROM orders WHERE ${D}`);
  const ordersDelivered = one(`SELECT COUNT(*) c FROM orders WHERE ${D} AND status = 'delivered'`);
  const ordersPending = one(`SELECT COUNT(*) c FROM orders WHERE ${D} AND status = 'pending'`);
  const ordersRejected = one(`SELECT COUNT(*) c FROM orders WHERE ${D} AND status = 'rejected'`);
  const dayRevenue = one(`SELECT COALESCE(SUM(price), 0) s FROM orders WHERE ${D} AND status = 'delivered'`, 's');
  const topPlan = db.prepare(`SELECT plan_name, COUNT(*) c FROM orders WHERE ${D} AND status = 'delivered' GROUP BY plan_name ORDER BY c DESC LIMIT 1`).get();

  const trialsClaimed = one(`SELECT COUNT(*) c FROM free_trials WHERE ${TD}`);

  const chargesTotal = one(`SELECT COUNT(*) c FROM charges WHERE ${D}`);
  const chargesConfirmed = one(`SELECT COALESCE(SUM(amount), 0) s FROM charges WHERE ${D} AND status = 'confirmed'`, 's');
  const chargesWaitingDay = one(`SELECT COUNT(*) c FROM charges WHERE ${D} AND status = 'waiting_admin'`);

  // وضعیت فعلی (کل دیتابیس) — چیزی که الان منتظر تأیید ادمین است
  const waitOrders = one(`SELECT COUNT(*) c FROM orders WHERE status = 'pending'`);
  const waitCharges = one(`SELECT COUNT(*) c FROM charges WHERE status = 'waiting_admin'`);

  let faDate;
  try {
    faDate = new Date(dayStr + 'T12:00:00Z').toLocaleDateString('fa-IR', {
      timeZone: 'Asia/Tehran', weekday: 'long', year: 'numeric', month: 'long', day: 'numeric',
    });
  } catch (_) { faDate = dayStr; }

  let text = `${title}\n`;
  text += `📅 ${faDate} (${dayStr})\n`;
  text += '━━━━━━━━━━━━━━━━━━\n\n';

  text += '👥 *کاربران و دعوت*\n';
  text += `   ▫️ کاربران جدید: ${newUsers}\n`;
  text += `   ▫️ دعوت‌های جدید: ${newReferrals}\n\n`;

  text += '🛒 *خریدها*\n';
  text += `   ▫️ کل سفارشات: ${ordersTotal}\n`;
  text += `   ▫️ تحویل شده: ${ordersDelivered} | در انتظار: ${ordersPending} | رد شده: ${ordersRejected}\n`;
  text += `   ▫️ درآمد: ${formatNumber(dayRevenue)} ت\n`;
  if (topPlan) text += `   🔥 پرفروش‌ترین پلن: ${escapeMarkdown(topPlan.plan_name)} (${topPlan.c} فروش)\n`;
  text += '\n';

  text += '🎁 *تست رایگان*\n';
  text += `   ▫️ تست‌های ادعاشده: ${trialsClaimed}\n\n`;

  text += '💳 *شارژها*\n';
  text += `   ▫️ کل: ${chargesTotal} | تایید شده: ${formatNumber(chargesConfirmed)} ت\n`;
  text += `   ▫️ در انتظار تأیید (امروز): ${chargesWaitingDay}\n\n`;

  text += '⏳ *در انتظار شما (کل)*\n';
  text += `   ▫️ سفارش در انتظار تأیید: ${waitOrders}\n`;
  text += `   ▫️ شارژ در انتظار تأیید: ${waitCharges}\n`;

  text += '━━━━━━━━━━━━━━━━━━';
  return text;
}

async function sendDailyReport(dayStr, note = '') {
  const text = buildDailyReport(dayStr, '📈 *گزارش روزانه ربات*') + (note ? `\n\n${note}` : '');
  await bot.telegram.sendMessage(ADMIN_ID, text, { parse_mode: 'Markdown' });
}

// هر دقیقه بررسی می‌کند: آیا از نیمه‌شب تهران گذشته و گزارشِ دیروز ارسال نشده؟
async function dailyReportTick() {
  try {
    if (!dailyReportOn()) return;
    const yesterday = tehranDateStr(-1);
    const last = settingsVal('dailyReportLast', null);
    if (last === yesterday) return;

    const mins = tehranMinutesNow();

    if (!last) {
      // اولین اجرای ربات: فقط روز اول علامت می‌خورد تا گزارش بی‌مورد ارسال نشود
      // (مگر اینکه کمتر از ۳۰ دقیقه از نیمه‌شب گذشته باشد — پس گزارش همان نیمه‌شب)
      settingsSet('dailyReportLast', yesterday);
      if (mins > 30) return;
    } else {
      settingsSet('dailyReportLast', yesterday);
    }

    const note = mins <= 30 ? '' : '⏰ ارسال جبرانی — ربات در نیمه‌شب روشن نبود.';
    await sendDailyReport(yesterday, note);
    console.log(`[DAILY_REPORT] sent for ${yesterday}`);
  } catch (e) {
    console.error('[DAILY_REPORT] tick failed:', e.message);
  }
}

// دکمه‌ی گزارش دستی از منوی ادمین (آمار امروز تا این لحظه)
bot.action('admin_daily_report', (ctx) => {
  safeAnswer(ctx);
  if (ctx.from.id !== ADMIN_ID) return;
  const text = buildDailyReport(tehranDateStr(0), '📊 *گزارش امروز (تا این لحظه)*');
  safeEdit(ctx, text, { parse_mode: 'Markdown', ...Markup.inlineKeyboard([[b('بازگشت ◀️', 'admin_dashboard', 'back')]]) });
});

// ویرایش امن پیام تنظیمات: اول با Markdown، وگرنه بدون فرمت (جلوگیری از کرش)
async function safeEditSettings(ctx) {
  try {
    await ctx.editMessageText(adminBotSettingsText(), { parse_mode: 'Markdown', ...adminBotSettingsKeyboard() });
  } catch (err) {
    console.error('settings edit error:', err.message);
    try {
      await ctx.editMessageText(adminBotSettingsText().replace(/[*_`]/g, ''), { ...adminBotSettingsKeyboard() });
    } catch (e2) {
      console.error('settings edit fallback error:', e2.message);
    }
  }
}

// روشن/خاموش کردن گزارش خودکار از تنظیمات ربات
bot.action('admin_toggle_daily_report', async (ctx) => {
  safeAnswer(ctx);
  if (ctx.from.id !== ADMIN_ID) return;
  settingsSet('dailyReportOn', String(!dailyReportOn()));
  await safeEditSettings(ctx);
});

// سوییچ‌های یادآوری انقضا و تمدید خودکار
['admin_toggle_expiry_reminder:expiryReminders', 'admin_toggle_auto_renew:autoRenew'].forEach((spec) => {
  const [action, key] = spec.split(':');
  bot.action(action, async (ctx) => {
    safeAnswer(ctx);
    if (ctx.from.id !== ADMIN_ID) return;
    settingsSet(key, String(!expiryOn(key)));
    await safeEditSettings(ctx);
  });
});

// سوییچ تایید خودکار شارژ با پیامک (وب‌هوک و فوروارد دستی)
bot.action('admin_toggle_sms_auto', async (ctx) => {
  safeAnswer(ctx);
  if (ctx.from.id !== ADMIN_ID) return;
  const on = settingsVal('smsAutoConfirm', 'true') !== 'false';
  settingsSet('smsAutoConfirm', String(!on));
  console.log(`[SMS_AUTO] auto-confirm toggled ${on ? 'OFF' : 'ON'} by admin`);
  await safeEditSettings(ctx);
});

// شبکه‌ی ایمنی: جلوگیری از کرش ربات به خاطر خطاهای async
// (مثلاً خطای Markdown تلگرام یا پاسخ به کاربری که ربات رو بلاک کرده)
process.on('unhandledRejection', (err) => {
  console.error('[UNHANDLED_REJECTION]', err && err.message ? err.message : err);
});
process.on('uncaughtException', (err) => {
  console.error('[UNCAUGHT_EXCEPTION]', err && err.stack ? err.stack : err);
});

setInterval(() => { dailyReportTick(); }, 60 * 1000);
setTimeout(() => { dailyReportTick(); }, 45 * 1000);

// === ⏳ یادآوری انقضا و تمدید خودکار از کیف‌پول ===
// هر دقیقه سفارش‌های تحویل‌شده بررسی می‌شوند:
//   • ۳ روز قبل از انقضا  → پیام یادآوری + دکمه‌ی تمدید
//   • لحظه‌ی انقضا        → تمدید خودکار از موجودی کیف‌پول (اگه روشن باشد)
//   یادآوری با reminded_at و تمدید با auto_renewed_at علامت می‌خورد تا تکرار نشود.
const EXPIRY_WINDOW_SECS = 3 * 86400;
// پیش‌فرض‌ها: یادآوری روشن، تمدید خودکار خاموش (خرج از کیف‌پول فقط با دکمه‌ی خود کاربر)
const EXPIRY_DEFAULTS = { expiryReminders: 'true', autoRenew: 'false' };
let expiryBusy = false;

function expiryOn(key) {
  return settingsVal(key, EXPIRY_DEFAULTS[key] || 'true') !== 'false';
}

// تمدید یک سفارش: اول روی همان کاربر پنل (لینک عوض نمی‌شود)،
// وگرنه مثل دکمه‌ی تمدید فعلی: سفارش جدید + تحویل اتوماتیک.
async function renewOrder(order) {
  const panel = order.panel || 'pasarguard';
  const plan = getPlanByGbValidity(order.plan_gb, order.validity, panel);
  if (!plan) return { ok: false, error: 'پلن این سفارش دیگر موجود نیست.' };

  const wallet = getWallet(order.user_id);
  if (wallet < plan.price) {
    return { ok: false, error: 'موجودی کیف‌پول کافی نیست.', needCharge: true, price: plan.price };
  }

  const nowSec = Math.floor(Date.now() / 1000);
  const newExpire = nowSec + order.validity * 86400;

  let extended = false;
  if (order.panel_username) {
    try {
      const r = await panelApi(panel, 'PUT', `/user/${order.panel_username}`, { expire: newExpire });
      extended = !!(r && r.username);
    } catch (_) {}
  }

  db.prepare('UPDATE users SET wallet = wallet - ? WHERE user_id = ?').run(plan.price, order.user_id);

  if (extended) {
    // همان سرویس تمدید شد — یادآوری برای دوره‌ی بعد صفر می‌شود
    db.prepare('UPDATE orders SET expires_at = ?, reminded_at = NULL, auto_renewed_at = NULL WHERE id = ?')
      .run(newExpire, order.id);
    return { ok: true, mode: 'extend', price: plan.price, expire: newExpire };
  }

  // پشتیبان: سفارش جدید + تحویل اتوماتیک (رفتار همان دکمه‌ی تمدید فعلی)
  db.prepare('INSERT INTO orders (user_id, plan_name, plan_gb, validity, price, status, panel) VALUES (?, ?, ?, ?, ?, ?, ?)')
    .run(order.user_id, plan.name, plan.gb, plan.validity, plan.price, 'pending', panel);
  const created = db.prepare('SELECT id FROM orders WHERE user_id = ? ORDER BY id DESC LIMIT 1').get(order.user_id);
  const delivered = await autoDeliverOrder(created.id, null, { quiet: true });

  const marked = Math.floor(Date.now() / 1000);
  db.prepare('UPDATE orders SET reminded_at = ?, auto_renewed_at = ? WHERE id = ?')
    .run(marked, marked, order.id);

  if (!delivered.ok) {
    bot.telegram.sendMessage(ADMIN_ID,
      `⚠️ تمدید خودکار سفارش #${order.id} ناموفق بود: ${delivered.error}\n` +
      `📦 سفارش جدید #${created.id} در انتظار تحویل است (از داشبورد ادمین ریتری کنید).`,
      { parse_mode: 'Markdown' }).catch(() => {});
    return { ok: false, error: delivered.error || 'تحویل سفارش جدید ناموفق بود', price: plan.price };
  }
  return { ok: true, mode: 'new_order', price: plan.price, expire: newExpire };
}

async function sendToUser(chatId, text, keyboard) {
  try {
    await bot.telegram.sendMessage(chatId, text, {
      parse_mode: 'Markdown',
      ...(keyboard ? Markup.inlineKeyboard(keyboard) : {}),
    });
    return true;
  } catch (e) {
    console.log(`[EXPIRY] message to ${chatId} failed: ${e.message}`);
    return false;
  }
}

async function expiryCheckTick() {
  if (expiryBusy) return;
  expiryBusy = true;
  try {
    if (botOff) return;
    const now = Math.floor(Date.now() / 1000);

    const due = db.prepare(
      `SELECT * FROM orders WHERE status = 'delivered' AND expires_at IS NOT NULL AND expires_at <= ?
       ORDER BY expires_at ASC`
    ).all(now + EXPIRY_WINDOW_SECS);

    for (const order of due) {
      const expired = order.expires_at <= now;
      const uid = order.user_id;
      let text = null;
      let keyboard = null;
      let planPrice = order.price;

      if (expired) {
        const noticeNeeded = order.reminded_at == null || order.reminded_at < order.expires_at;
        const latest = db.prepare("SELECT id FROM orders WHERE user_id = ? AND status = 'delivered' ORDER BY id DESC LIMIT 1").get(uid);
        const isLatest = latest && latest.id === order.id;
        const autoOn = expiryOn('autoRenew');

        if (autoOn && isLatest && order.auto_renewed_at == null) {
          const r = await renewOrder(order);
          if (r.ok) {
            planPrice = r.price;
            const newWallet = getWallet(uid);
            const expDate = new Date(r.expire * 1000).toLocaleDateString('fa-IR');
            text =
              (r.mode === 'extend' ? '🔄 *تمدید خودکار انجام شد!*' : '🔄 *تمدید خودکار انجام شد!*') + '\n\n' +
              `🔹 سرویس: ${escapeMarkdown(order.plan_name)}\n` +
              `🔹 تا تاریخ: ${expDate}\n` +
              `💸 مبلغ کسرشده: ${formatNumber(planPrice)} تومان\n` +
              `💰 موجودی باقی‌مانده: ${formatNumber(newWallet)} تومان` +
              (r.mode === 'new_order' ? '\n\n📦 لینک سرویس جدید در پیام قبلی ارسال شد.' : '');
            keyboard = [[b('سرویس‌های من 📦', 'my_services', 'myServices')]];
          } else if (r.needCharge) {
            if (noticeNeeded) {
              const wallet = getWallet(uid);
              text =
                `🔴 *سرویس شما منقضی شده است!*\n\n` +
                `🔹 سرویس: ${escapeMarkdown(order.plan_name)}\n` +
                `💳 قیمت تمدید: ${formatNumber(planPrice)} تومان\n` +
                `💰 موجودی کیف‌پول: ${formatNumber(wallet)} تومان\n\n` +
                `💡 به‌محض شارژ کیف‌پول، تمدید خودکار انجام می‌شود.`;
              keyboard = [b('💰 افزایش موجودی', 'add_balance', 'addBalance'), b('بازگشت ◀️', 'back_to_menu', 'back')];
            }
          } else {
            bot.telegram.sendMessage(ADMIN_ID,
              `⚠️ خطا در تمدید خودکار سفارش #${order.id}: ${r.error}`,
              { parse_mode: 'Markdown' }).catch(() => {});
            if (noticeNeeded) {
              text = `⚠️ *تمدید سرویس با خطا مواجه شد*\n\n🔹 سرویس: ${escapeMarkdown(order.plan_name)}\n🔹 خطا: ${escapeMarkdown(String(r.error))}\n\n⏰ از پشتیبانی بخواهید دستی بررسی کند.`;
              keyboard = [b('بازگشت ◀️', 'back_to_menu', 'back')];
            }
          }
        } else if (noticeNeeded) {
          const wallet = getWallet(uid);
          text =
            `🔴 *سرویس شما منقضی شده است!*\n\n` +
            `🔹 سرویس: ${escapeMarkdown(order.plan_name)}\n` +
            `💳 قیمت تمدید: ${formatNumber(planPrice)} تومان\n` +
            `💰 موجودی کیف‌پول: ${formatNumber(wallet)} تومان\n\n` +
            (autoOn ? '🔄 برای تمدید روی دکمه بزنید.' : '');
          keyboard = wallet >= planPrice
            ? [Markup.button.callback(`💳 تمدید - ${formatNumber(planPrice)} تومان`, `exprenew_${order.id}`)]
            : [b('💰 افزایش موجودی', 'add_balance', 'addBalance')];
          keyboard.push(b('بازگشت ◀️', 'back_to_menu', 'back'));
          keyboard = [keyboard];
        }

        if (text) {
          await sendToUser(uid, text, keyboard);
          db.prepare('UPDATE orders SET reminded_at = ? WHERE id = ?').run(now, order.id);
        }
      } else if (expiryOn('expiryReminders') && order.reminded_at == null) {
        // پنجره‌ی یادآوری: ۳ روز (یا کمتر) تا انقضا
        const daysLeft = Math.max(1, Math.ceil((order.expires_at - now) / 86400));
        const wallet = getWallet(uid);
        const plan = getPlanByGbValidity(order.plan_gb, order.validity, order.panel || 'pasarguard');
        planPrice = plan ? plan.price : order.price;
        const canRenew = wallet >= planPrice;

        text =
          `⏳ *یادآوری انقضا*\n\n` +
          `🔹 سرویس: ${escapeMarkdown(order.plan_name)}\n` +
          `🕐 تا انقضا: ${daysLeft} روز (تا ${new Date(order.expires_at * 1000).toLocaleDateString('fa-IR')})\n` +
          `💳 قیمت تمدید: ${formatNumber(planPrice)} تومان\n` +
          `💰 موجودی کیف‌پول: ${formatNumber(wallet)} تومان\n\n` +
          (canRenew
            ? '✅ موجودی برای تمدید کافیه — با دکمه‌ی زیر تمدید بده.'
            : '❌ برای تمدید اول کیف‌پول رو شارژ کن.');

        keyboard = canRenew
          ? [[Markup.button.callback(`💳 تمدید - ${formatNumber(planPrice)} تومان`, `exprenew_${order.id}`)],
             [b('بازگشت ◀️', 'back_to_menu', 'back')]]
          : [[b('💰 افزایش موجودی', 'add_balance', 'addBalance')],
             [b('بازگشت ◀️', 'back_to_menu', 'back')]];

        await sendToUser(uid, text, keyboard);
        db.prepare('UPDATE orders SET reminded_at = ? WHERE id = ?').run(now, order.id);
      }
    }
  } catch (e) {
    console.error('[EXPIRY] tick failed:', e.message);
  } finally {
    expiryBusy = false;
  }
}

// دکمه‌ی «تمدید» داخل پیام یادآوری
bot.action(/^exprenew_(\d+)$/, async (ctx) => {
  safeAnswer(ctx);
  if (isBanned(ctx.from.id) || botOff) return;
  const order = db.prepare("SELECT * FROM orders WHERE id = ? AND user_id = ? AND status = 'delivered'")
    .get(Number(ctx.match[1]), ctx.from.id);
  if (!order) return;

  const loading = await showLoading(ctx, '⏳ در حال تمدید سرویس...');
  const r = await renewOrder(order);
  deleteMessage(ctx, loading);

  if (r.ok) {
    const newWallet = getWallet(ctx.from.id);
    const expDate = new Date(r.expire * 1000).toLocaleDateString('fa-IR');
    const text =
      `✅ *تمدید انجام شد*\n\n` +
      `🔹 سرویس: ${escapeMarkdown(order.plan_name)}\n` +
      `🔹 تا تاریخ: ${expDate}\n` +
      `💸 مبلغ کسرشده: ${formatNumber(r.price)} تومان\n` +
      `💰 موجودی باقی‌مانده: ${formatNumber(newWallet)} تومان` +
      (r.mode === 'new_order' ? '\n\n📦 لینک سرویس جدید در پیام قبلی ارسال شد.' : '');
    safeEdit(ctx, text, { parse_mode: 'Markdown', ...Markup.inlineKeyboard([[b('بازگشت ◀️', 'back_to_menu', 'back')]]) });
  } else if (r.needCharge) {
    safeEdit(ctx,
      `❌ ${r.error}\n\n💰 موجودی کیف‌پول: ${formatNumber(getWallet(ctx.from.id))} تومان`,
      { parse_mode: 'Markdown', ...Markup.inlineKeyboard([
        [b('💰 افزایش موجودی', 'add_balance', 'addBalance')],
        [b('بازگشت ◀️', 'back_to_menu', 'back')],
      ]) });
  } else {
    safeEdit(ctx, `❌ تمدید ناموفق: ${escapeMarkdown(String(r.error))}`,
      { parse_mode: 'Markdown', ...Markup.inlineKeyboard([[b('بازگشت ◀️', 'back_to_menu', 'back')]]) });
  }
});

setInterval(() => { expiryCheckTick(); }, 60 * 1000);
setTimeout(() => { expiryCheckTick(); }, 90 * 1000);

setInterval(() => { cleanupFreeTrials().catch(e => console.error('[TRIAL_CLEANUP]', e.message)); }, 5 * 60 * 1000);
setTimeout(() => { cleanupFreeTrials().catch(e => console.error('[TRIAL_CLEANUP]', e.message)); }, 30 * 1000);

bot.launch();
console.log('🤖 Bot is running...');
try {
  const st = fs.statSync(dbPath);
  const counts = {
    users: db.prepare('SELECT COUNT(*) as c FROM users').get().c,
    orders: db.prepare('SELECT COUNT(*) as c FROM orders').get().c,
    charges: db.prepare('SELECT COUNT(*) as c FROM charges').get().c,
    panels: db.prepare('SELECT COUNT(*) as c FROM panels').get().c,
  };
  console.log(`[BOOT] dbPath=${dbPath} size=${st.size} users=${counts.users} orders=${counts.orders} charges=${counts.charges} panels=${counts.panels} botOff=${botOff}`);
} catch (e) {
  console.log('[BOOT] diagnostics failed:', e.message);
}

// ==================== HTTP Webhook: دریافت پیامک بانکی از SMS Forwarder ====================
// آدرس: POST https://vittori-bot11-production.up.railway.app/sms/<API_KEY>
// اپ SMS Forwarder این آدرس رو به عنوان Slack Webhook تنظیم میکنه
const SMS_WEBHOOK_KEY = process.env.SMS_WEBHOOK_KEY || 'vittori-sms-2026';

// استخراج متن پیامک از بدنه‌ی درخواست (فرمت‌های مختلف)
function extractSmsText(body) {
  if (!body) return null;
  // اگه string خام باشه
  if (typeof body === 'string') {
    // تلاش برای JSON
    try {
      const j = JSON.parse(body);
      return extractSmsText(j);
    } catch (_) {
      return body;
    }
  }
  // اگه object باشه — فرمت‌های رایج Slack/SMS Forwarder
  if (typeof body === 'object') {
    // فرمت Slack: { text: "..." }
    if (body.text) return String(body.text);
    // فرمت SMS Forwarder: { message: "...", body: "...", sms: "...", content: "..." }
    if (body.message) return String(body.message);
    if (body.body) return String(body.body);
    if (body.sms) return String(body.sms);
    if (body.content) return String(body.content);
    // فرمت‌های دیگه: { data: { message: "..." } }
    if (body.data) return extractSmsText(body.data);
    // fallback: همه‌ی مقادیر string رو به هم وصل کن
    const parts = Object.values(body).filter(v => typeof v === 'string');
    if (parts.length > 0) return parts.join('\n');
  }
  return null;
}

const smsServer = http.createServer(async (req, res) => {
  // CORS headers
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');

  if (req.method === 'OPTIONS') {
    res.writeHead(204);
    return res.end();
  }

  // فقط POST به مسیر /sms/<key> قبول میشه
  const urlPath = (req.url || '').split('?')[0];
  const expectedPath = '/sms/' + SMS_WEBHOOK_KEY;

  if (req.method !== 'POST' || urlPath !== expectedPath) {
    res.writeHead(404, { 'Content-Type': 'application/json' });
    return res.end(JSON.stringify({ ok: false, error: 'not found' }));
  }

  // خوندن بدنه‌ی درخواست
  let raw = '';
  req.on('data', (chunk) => { raw += chunk; });
  req.on('end', async () => {
    try {
      const smsText = extractSmsText(raw);
      if (!smsText) {
        console.log('[SMS_HOOK] no text in body:', raw.substring(0, 200));
        res.writeHead(400, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify({ ok: false, error: 'no text' }));
      }

      console.log('[SMS_HOOK] received:', smsText.substring(0, 200));

      // تایید خودکار خاموش باشد → پیامک اصلاً شناسایی و پارس نمی‌شود
      if (settingsVal('smsAutoConfirm', 'true') === 'false') {
        console.log('[SMS_HOOK] auto-confirm disabled by admin — SMS ignored, not parsed');
        res.writeHead(200, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify({ ok: true, matched: false, reason: 'auto-confirm disabled' }));
      }

      // پارس مبلغ واریزی
      const amount = parseDepositSms(smsText);
      if (!amount) {
        console.log('[SMS_HOOK] not a deposit SMS or no amount found');
        res.writeHead(200, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify({ ok: true, matched: false, reason: 'not a deposit sms' }));
      }

      // تلاش برای تایید خودکار
      const result = await tryAutoConfirmBySms(amount);

      if (result && result.charge) {
        console.log(`[SMS_HOOK] AUTO-CONFIRMED charge #${result.charge.id} for user ${result.charge.user_id} (${amount} Toman SMS)`);
        // اطلاع به ادمین
        try {
          await bot.telegram.sendMessage(
            ADMIN_ID,
            `🤖 *تایید خودکار پیامکی*\n\n` +
            `🆔 شارژ #${result.charge.id}\n` +
            `👤 کاربر: \`${result.charge.user_id}\`\n` +
            `💵 مبلغ پیامک: *${formatNumber(amount)}* تومان\n` +
            `💰 شارژ شده: *${formatNumber(result.charge.amount)}* تومان`,
            { parse_mode: 'Markdown' }
          );
        } catch (e) {
          console.error('[SMS_HOOK] notify admin failed:', e.message);
        }

        res.writeHead(200, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify({ ok: true, matched: true, chargeId: result.charge.id, amount }));
      } else {
        console.log(`[SMS_HOOK] deposit SMS parsed (${amount} Toman) but no matching pending charge`);
        res.writeHead(200, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify({ ok: true, matched: false, amount, reason: 'no matching charge' }));
      }
    } catch (e) {
      console.error('[SMS_HOOK] error:', e.message);
      res.writeHead(500, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: false, error: e.message }));
    }
  });
});

const SMS_PORT = process.env.PORT || 3000;
smsServer.listen(SMS_PORT, () => {
  console.log(`[SMS_HOOK] HTTP webhook server listening on port ${SMS_PORT}`);
  console.log(`[SMS_HOOK] Webhook URL: https://vittori-bot11-production.up.railway.app/sms/${SMS_WEBHOOK_KEY}`);
});
// ==================== پایان HTTP Webhook ====================

