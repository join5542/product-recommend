import fs from 'node:fs';
import path from 'node:path';
import initSqlJs from 'sql.js';
import { ROOT } from './env.js';
import { CATALOG } from './catalog.js';

const DB_FILE = path.join(ROOT, 'data', 'app.sqlite');

const SCHEMA = `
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
  product_id TEXT NOT NULL UNIQUE,
  note TEXT DEFAULT '',
  created_at INTEGER
);
CREATE TABLE IF NOT EXISTS comparisons (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  product_ids TEXT NOT NULL,
  conclusion TEXT,
  created_at INTEGER
);
CREATE TABLE IF NOT EXISTS feedback (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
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

function seedProducts() {
  const { n } = get('SELECT COUNT(*) AS n FROM products');
  if (n > 0) return;
  const now = Date.now();
  for (const item of CATALOG) {
    db.run(
      `INSERT INTO products
        (id, name, brand, category, subcategory, platform, price, rating, sales, tags, params, link, affiliate, status, updated_at, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'active', ?, ?)`,
      [
        item.id, item.name, item.brand, item.category, item.subcategory, item.platform,
        item.price, item.rating, item.sales, JSON.stringify(item.tags), JSON.stringify(item.params),
        item.link, item.affiliate ? 1 : 0, item.updatedAt, now,
      ],
    );
  }
}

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

export function listFavorites() {
  return all(
    `SELECT f.product_id, f.note, f.created_at, p.*
     FROM favorites f JOIN products p ON p.id = f.product_id
     ORDER BY f.created_at DESC`,
  ).map((row) => ({
    product: rowToProduct(row),
    note: row.note || '',
    createdAt: row.created_at,
  }));
}

export function addFavorite(productId, note = '') {
  run('INSERT OR IGNORE INTO favorites (product_id, note, created_at) VALUES (?, ?, ?)', [productId, note, Date.now()]);
  if (note) run('UPDATE favorites SET note = ? WHERE product_id = ?', [note, productId]);
}

export function updateFavoriteNote(productId, note) {
  return run('UPDATE favorites SET note = ? WHERE product_id = ?', [note, productId]);
}

export function removeFavorite(productId) {
  return run('DELETE FROM favorites WHERE product_id = ?', [productId]);
}

export function favoriteIds() {
  return all('SELECT product_id FROM favorites').map((r) => r.product_id);
}

export function getConversation(id) {
  const row = get('SELECT * FROM conversations WHERE id = ?', [id]);
  if (!row) return null;
  return {
    id: row.id,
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
  const existing = get('SELECT id FROM conversations WHERE id = ?', [conv.id]);
  const title = (conv.title || '').slice(0, 40);
  if (existing) {
    run(
      'UPDATE conversations SET title = ?, conditions = ?, last_items = ?, excluded = ?, updated_at = ? WHERE id = ?',
      [title, JSON.stringify(conv.conditions || {}), JSON.stringify(conv.lastItems || []), JSON.stringify(conv.excluded || []), now, conv.id],
    );
  } else {
    run(
      'INSERT INTO conversations (id, title, conditions, last_items, excluded, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
      [conv.id, title, JSON.stringify(conv.conditions || {}), JSON.stringify(conv.lastItems || []), JSON.stringify(conv.excluded || []), now, now],
    );
  }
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

export function listConversations(limit = 50) {
  return all(
    `SELECT c.id, c.title, c.updated_at,
            (SELECT COUNT(*) FROM messages m WHERE m.conversation_id = c.id) AS message_count
     FROM conversations c
     WHERE c.title IS NOT NULL AND c.title != ''
     ORDER BY c.updated_at DESC
     LIMIT ?`,
    [limit],
  ).map((r) => ({ id: r.id, title: r.title, updatedAt: r.updated_at, messageCount: r.message_count }));
}

export function getMessages(conversationId) {
  return all(
    'SELECT role, content, created_at FROM messages WHERE conversation_id = ? ORDER BY id ASC',
    [conversationId],
  ).map((r) => ({ role: r.role, content: r.content, createdAt: r.created_at }));
}

export function deleteConversation(id) {
  run('DELETE FROM messages WHERE conversation_id = ?', [id]);
  run('DELETE FROM conversations WHERE id = ?', [id]);
}

export function listComparisons() {
  return all('SELECT * FROM comparisons ORDER BY created_at DESC').map((row) => ({
    id: row.id,
    products: getProductsByIds(JSON.parse(row.product_ids || '[]')),
    conclusion: row.conclusion || '',
    createdAt: row.created_at,
  }));
}

export function addComparison(productIds, conclusion) {
  run(
    'INSERT INTO comparisons (product_ids, conclusion, created_at) VALUES (?, ?, ?)',
    [JSON.stringify(productIds), conclusion, Date.now()],
  );
  return get('SELECT last_insert_rowid() AS id').id;
}

export function deleteComparison(id) {
  return run('DELETE FROM comparisons WHERE id = ?', [id]);
}

export function addFeedback({ conversationId, productId, link, type }) {
  run(
    'INSERT INTO feedback (conversation_id, product_id, link, type, created_at) VALUES (?, ?, ?, ?, ?)',
    [conversationId || '', productId || '', link || '', type, Date.now()],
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
    conversations: one('SELECT COUNT(*) AS n FROM conversations'),
    favorites: one('SELECT COUNT(*) AS n FROM favorites'),
    comparisons: one('SELECT COUNT(*) AS n FROM comparisons'),
  };
}
