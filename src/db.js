import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import initSqlJs from 'sql.js';
import { ROOT } from './env.js';
import { CATALOG } from './catalog.js';

const DATA_DIR = process.env.APP_DATA_DIR || path.join(ROOT, 'data');
fs.mkdirSync(DATA_DIR, { recursive: true });
const DB_FILE = path.join(DATA_DIR, 'app.sqlite');

const SCHEMA = `
CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  username TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  salt TEXT NOT NULL,
  created_at INTEGER
);
CREATE TABLE IF NOT EXISTS auth_sessions (
  token TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  created_at INTEGER,
  expires_at INTEGER
);
CREATE TABLE IF NOT EXISTS products (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  brand TEXT,
  category TEXT,
  subcategory TEXT,
  platform TEXT,
  price REAL,
  rating REAL,
  sales INTEGER,
  tags TEXT,
  params TEXT,
  link TEXT,
  affiliate INTEGER DEFAULT 0,
  status TEXT DEFAULT 'active',
  updated_at INTEGER,
  created_at INTEGER
);
CREATE TABLE IF NOT EXISTS conversations (
  id TEXT PRIMARY KEY,
  user_id TEXT,
  title TEXT,
  conditions TEXT,
  last_items TEXT,
  excluded TEXT,
  created_at INTEGER,
  updated_at INTEGER
);
CREATE TABLE IF NOT EXISTS messages (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  conversation_id TEXT NOT NULL,
  role TEXT NOT NULL,
  content TEXT NOT NULL,
  created_at INTEGER
);
CREATE TABLE IF NOT EXISTS favorites (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id TEXT NOT NULL,
  product_id TEXT NOT NULL,
  note TEXT DEFAULT '',
  created_at INTEGER,
  UNIQUE(user_id, product_id)
);
CREATE TABLE IF NOT EXISTS comparisons (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id TEXT,
  product_ids TEXT NOT NULL,
  conclusion TEXT,
  created_at INTEGER
);
CREATE TABLE IF NOT EXISTS feedback (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id TEXT,
  conversation_id TEXT,
  product_id TEXT,
  link TEXT,
  type TEXT,
  created_at INTEGER
);
CREATE INDEX IF NOT EXISTS idx_messages_conversation ON messages(conversation_id);
CREATE INDEX IF NOT EXISTS idx_feedback_link ON feedback(link);
`;

let db = null;

function persist() {
  fs.writeFileSync(DB_FILE, Buffer.from(db.export()));
}

export async function initDb() {
  const SQL = await initSqlJs({
    locateFile: (file) => path.join(ROOT, 'node_modules', 'sql.js', 'dist', file),
  });
  db = fs.existsSync(DB_FILE)
    ? new SQL.Database(fs.readFileSync(DB_FILE))
    : new SQL.Database();
  db.run(SCHEMA);
  migrate();
  seedProducts();
  persist();
  return db;
}

export function all(sql, params = []) {
  const stmt = db.prepare(sql);
  stmt.bind(params);
  const rows = [];
  while (stmt.step()) rows.push(stmt.getAsObject());
  stmt.free();
  return rows;
}

export function get(sql, params = []) {
  return all(sql, params)[0] || null;
}

export function run(sql, params = []) {
  db.run(sql, params);
  persist();
}

function hasColumn(table, column) {
  return all(`PRAGMA table_info(${table})`).some((row) => row.name === column);
}

function migrate() {
  for (const table of ['conversations', 'comparisons', 'feedback']) {
    if (!hasColumn(table, 'user_id')) {
      db.run(`ALTER TABLE ${table} ADD COLUMN user_id TEXT`);
    }
  }

  if (!hasColumn('favorites', 'user_id')) {
    db.run('ALTER TABLE favorites RENAME TO favorites_legacy');
    db.run(`CREATE TABLE favorites (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id TEXT NOT NULL,
      product_id TEXT NOT NULL,
      note TEXT DEFAULT '',
      created_at INTEGER,
      UNIQUE(user_id, product_id)
    )`);
    db.run(`INSERT INTO favorites (user_id, product_id, note, created_at)
            SELECT '', product_id, note, created_at FROM favorites_legacy`);
    db.run('DROP TABLE favorites_legacy');
  }

  db.run('CREATE INDEX IF NOT EXISTS idx_conv_user ON conversations(user_id)');
  db.run('CREATE INDEX IF NOT EXISTS idx_compare_user ON comparisons(user_id)');
  db.run('CREATE INDEX IF NOT EXISTS idx_fav_user ON favorites(user_id)');
  db.run('CREATE INDEX IF NOT EXISTS idx_auth_expires ON auth_sessions(expires_at)');
}

function seedProducts() {
  const now = Date.now();
  for (const item of CATALOG) {
    db.run(
      `INSERT INTO products
        (id, name, brand, category, subcategory, platform, price, rating, sales, tags, params, link, affiliate, status, updated_at, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'active', ?, ?)
       ON CONFLICT(id) DO UPDATE SET
         name = excluded.name,
         price = excluded.price,
         rating = excluded.rating,
         sales = excluded.sales,
         tags = excluded.tags,
         params = excluded.params,
         link = excluded.link,
         updated_at = excluded.updated_at`,
      [
        item.id, item.name, item.brand, item.category, item.subcategory, item.platform,
        item.price, item.rating, item.sales, JSON.stringify(item.tags), JSON.stringify(item.params),
        item.link, item.affiliate ? 1 : 0, item.updatedAt, now,
      ],
    );
  }
}

/* ---------- 账号 ---------- */

export function findUserByUsername(username) {
  return get('SELECT * FROM users WHERE username = ?', [username]);
}

export function createUser({ username, passwordHash, salt }) {
  const id = randomUUID();
  run(
    'INSERT INTO users (id, username, password_hash, salt, created_at) VALUES (?, ?, ?, ?, ?)',
    [id, username, passwordHash, salt, Date.now()],
  );
  return { id, username, createdAt: Date.now() };
}

export function createAuthToken(userId, ttlMs = 7 * 24 * 60 * 60 * 1000) {
  const token = randomUUID().replace(/-/g, '') + randomUUID().replace(/-/g, '');
  const now = Date.now();
  run(
    'INSERT INTO auth_sessions (token, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)',
    [token, userId, now, now + ttlMs],
  );
  return token;
}

export function getUserByToken(token) {
  if (!token) return null;
  const row = get(
    `SELECT u.id, u.username, u.created_at, s.expires_at
     FROM auth_sessions s JOIN users u ON u.id = s.user_id
     WHERE s.token = ?`,
    [token],
  );
  if (!row) return null;
  if (row.expires_at < Date.now()) {
    run('DELETE FROM auth_sessions WHERE token = ?', [token]);
    return null;
  }
  return { id: row.id, username: row.username, createdAt: row.created_at };
}

export function deleteAuthToken(token) {
  if (!token) return;
  run('DELETE FROM auth_sessions WHERE token = ?', [token]);
}

/* ---------- 商品 ---------- */

export function rowToProduct(row) {
  if (!row) return null;
  return {
    id: row.id,
    name: row.name,
    brand: row.brand,
    category: row.category,
    subcategory: row.subcategory,
    platform: row.platform,
    price: row.price,
    rating: row.rating,
    sales: row.sales,
    tags: JSON.parse(row.tags || '[]'),
    params: JSON.parse(row.params || '[]'),
    link: row.link,
    affiliate: Boolean(row.affiliate),
    status: row.status,
    updatedAt: row.updated_at,
  };
}

export function listProducts() {
  return all("SELECT * FROM products WHERE status = 'active'").map(rowToProduct);
}

export function getProduct(id) {
  return rowToProduct(get('SELECT * FROM products WHERE id = ?', [id]));
}

export function getProductsByIds(ids) {
  if (!ids.length) return [];
  const placeholders = ids.map(() => '?').join(',');
  const rows = all(`SELECT * FROM products WHERE id IN (${placeholders})`, ids);
  const map = new Map(rows.map((r) => [r.id, rowToProduct(r)]));
  return ids.map((id) => map.get(id)).filter(Boolean);
}

/* ---------- 收藏（按用户隔离） ---------- */

export function listFavorites(userId) {
  return all(
    `SELECT f.product_id, f.note, f.created_at, p.*
     FROM favorites f JOIN products p ON p.id = f.product_id
     WHERE f.user_id = ?
     ORDER BY f.created_at DESC`,
    [userId],
  ).map((row) => ({
    product: rowToProduct(row),
    note: row.note || '',
    createdAt: row.created_at,
  }));
}

export function addFavorite(userId, productId, note = '') {
  run(
    'INSERT OR IGNORE INTO favorites (user_id, product_id, note, created_at) VALUES (?, ?, ?, ?)',
    [userId, productId, note, Date.now()],
  );
  if (note) run('UPDATE favorites SET note = ? WHERE user_id = ? AND product_id = ?', [note, userId, productId]);
}

export function updateFavoriteNote(userId, productId, note) {
  return run('UPDATE favorites SET note = ? WHERE user_id = ? AND product_id = ?', [note, userId, productId]);
}

export function removeFavorite(userId, productId) {
  return run('DELETE FROM favorites WHERE user_id = ? AND product_id = ?', [userId, productId]);
}

export function favoriteIds(userId) {
  return all('SELECT product_id FROM favorites WHERE user_id = ?', [userId]).map((r) => r.product_id);
}

/* ---------- 会话（按用户隔离） ---------- */

export function getConversation(userId, id) {
  const row = get('SELECT * FROM conversations WHERE id = ? AND user_id = ?', [id, userId]);
  if (!row) return null;
  return {
    id: row.id,
    userId: row.user_id,
    title: row.title || '',
    conditions: JSON.parse(row.conditions || '{}'),
    lastItems: JSON.parse(row.last_items || '[]'),
    excluded: JSON.parse(row.excluded || '[]'),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export function upsertConversation(conv) {
  const now = Date.now();
  const existing = get('SELECT id, user_id FROM conversations WHERE id = ?', [conv.id]);
  if (existing && existing.user_id !== conv.userId) {
    conv.id = randomUUID();
  }
  const title = (conv.title || '').slice(0, 40);
  if (existing && existing.user_id === conv.userId) {
    run(
      'UPDATE conversations SET title = ?, conditions = ?, last_items = ?, excluded = ?, updated_at = ? WHERE id = ?',
      [title, JSON.stringify(conv.conditions || {}), JSON.stringify(conv.lastItems || []), JSON.stringify(conv.excluded || []), now, conv.id],
    );
  } else {
    run(
      'INSERT INTO conversations (id, user_id, title, conditions, last_items, excluded, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
      [conv.id, conv.userId, title, JSON.stringify(conv.conditions || {}), JSON.stringify(conv.lastItems || []), JSON.stringify(conv.excluded || []), now, now],
    );
  }
  return conv;
}

export function addMessage(conversationId, role, content) {
  run(
    'INSERT INTO messages (conversation_id, role, content, created_at) VALUES (?, ?, ?, ?)',
    [conversationId, role, String(content).slice(0, 500), Date.now()],
  );
}

export function getRecentMessages(conversationId, limit = 6) {
  const rows = all(
    'SELECT role, content FROM messages WHERE conversation_id = ? ORDER BY id DESC LIMIT ?',
    [conversationId, limit],
  );
  return rows.reverse();
}

export function listConversations(userId, limit = 50) {
  return all(
    `SELECT c.id, c.title, c.updated_at,
            (SELECT COUNT(*) FROM messages m WHERE m.conversation_id = c.id) AS message_count
     FROM conversations c
     WHERE c.user_id = ? AND c.title IS NOT NULL AND c.title != ''
     ORDER BY c.updated_at DESC
     LIMIT ?`,
    [userId, limit],
  ).map((r) => ({ id: r.id, title: r.title, updatedAt: r.updated_at, messageCount: r.message_count }));
}

export function getMessages(conversationId) {
  return all(
    'SELECT role, content, created_at FROM messages WHERE conversation_id = ? ORDER BY id ASC',
    [conversationId],
  ).map((r) => ({ role: r.role, content: r.content, createdAt: r.created_at }));
}

export function deleteConversation(userId, id) {
  const owned = get('SELECT id FROM conversations WHERE id = ? AND user_id = ?', [id, userId]);
  if (!owned) return;
  run('DELETE FROM messages WHERE conversation_id = ?', [id]);
  run('DELETE FROM conversations WHERE id = ?', [id]);
}

/* ---------- 对比（按用户隔离） ---------- */

export function listComparisons(userId) {
  return all('SELECT * FROM comparisons WHERE user_id = ? ORDER BY created_at DESC', [userId]).map((row) => ({
    id: row.id,
    products: getProductsByIds(JSON.parse(row.product_ids || '[]')),
    conclusion: row.conclusion || '',
    createdAt: row.created_at,
  }));
}

export function addComparison(userId, productIds, conclusion) {
  run(
    'INSERT INTO comparisons (user_id, product_ids, conclusion, created_at) VALUES (?, ?, ?, ?)',
    [userId, JSON.stringify(productIds), conclusion, Date.now()],
  );
  return get('SELECT last_insert_rowid() AS id').id;
}

export function deleteComparison(userId, id) {
  return run('DELETE FROM comparisons WHERE user_id = ? AND id = ?', [userId, id]);
}

/* ---------- 反馈与统计 ---------- */

export function addFeedback({ userId, conversationId, productId, link, type }) {
  run(
    'INSERT INTO feedback (user_id, conversation_id, product_id, link, type, created_at) VALUES (?, ?, ?, ?, ?, ?)',
    [userId || '', conversationId || '', productId || '', link || '', type, Date.now()],
  );
  if (!link) return { count: 0, invalidated: false };
  const { n } = get('SELECT COUNT(*) AS n FROM feedback WHERE link = ? AND type = ?', [link, 'link_broken']);
  return { count: n, invalidated: n >= 3 };
}

export function brokenLinks() {
  return new Set(
    all("SELECT link FROM feedback WHERE type = 'link_broken' AND link != '' GROUP BY link HAVING COUNT(*) >= 3")
      .map((r) => r.link),
  );
}

export function stats() {
  const one = (sql) => get(sql).n;
  return {
    products: one('SELECT COUNT(*) AS n FROM products'),
    users: one('SELECT COUNT(*) AS n FROM users'),
    conversations: one('SELECT COUNT(*) AS n FROM conversations'),
    favorites: one('SELECT COUNT(*) AS n FROM favorites'),
    comparisons: one('SELECT COUNT(*) AS n FROM comparisons'),
  };
}

export function upsertExternalProduct(item) {
  run(
    `INSERT OR REPLACE INTO products
      (id, name, brand, category, subcategory, platform, price, rating, sales, tags, params, link, affiliate, status, updated_at, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'web', ?, ?)`,
    [
      item.id, item.name, item.brand || '', item.category || '', item.subcategory || null,
      item.platform, item.price ?? null, item.rating || 0, item.sales || 0,
      JSON.stringify(item.tags || []), JSON.stringify(item.params || []),
      item.link, item.affiliate ? 1 : 0, item.updatedAt || Date.now(), Date.now(),
    ],
  );
}
