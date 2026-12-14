import path from 'node:path';
import express from 'express';
import { ROOT, loadEnv, aiReady, aiConfig } from './env.js';

loadEnv();

import { CATEGORIES, toCard } from './catalog.js';
import { hashPassword, verifyPassword } from './auth.js';
import { chatJSON } from './deepseek.js';
import { bochaReady, searchWebProducts, classifyProductUrl, webItemId, platformSearchLink } from './search.js';
import {
  detectBlocked,
  parseIntentHeuristic,
  sanitizeIntent,
  mergeConditions,
  filterCandidates,
  fallbackRecommend,
  buildSuggestions,
  heuristicCompare,
} from './intent.js';
import {
  initDb, stats, favoriteIds, listFavorites, addFavorite, updateFavoriteNote, removeFavorite,
  listConversations, getConversation, getMessages, deleteConversation,
  upsertConversation, addMessage, getRecentMessages,
  listComparisons, addComparison, deleteComparison,
  getProductsByIds, addFeedback, brokenLinks, upsertExternalProduct,
  findUserByUsername, createUser, createAuthToken, getUserByToken, deleteAuthToken,
} from './db.js';

const SYSTEM_PARSE = `你是购物需求解析器。把用户的中文购物需求解析为 JSON，只输出 JSON 对象：
{
  "category": "数码|家电|美妆个护|食品|运动|日用|null",
  "budgetMin": 数字或 null,
  "budgetMax": 数字或 null,
  "scenario": "通勤|家用|送礼|办公|运动|学生|旅行|户外|早餐|减脂|敏感肌|厨房|清洁|收纳|游戏|跑步|防晒|护肤|null",
  "brands": ["用户明确要求的品牌"],
  "excludeBrands": ["用户明确排除的品牌"],
  "excludeCategories": ["用户明确排除的品类"],
  "needClarify": true 或 false,
  "clarifyQuestion": "需要追问时的中文问题",
  "clarifyOptions": ["选项1", "选项2"]
}
规则：category 只能取给定值；预算单位为元；用户没有提到的字段填 null 或空数组；禁止猜测；只输出 JSON。`;

const SYSTEM_RECOMMEND = `你是中文商品导购助手。你只能从候选商品中选择，禁止编造商品、价格、参数、链接或品牌。
输出 JSON：
{"recommendations":[{"productId":"候选商品中的 productId","reason":"推荐理由，80字以内，只能引用给定字段","suitableFor":"适合人群，20字以内","tradeoff":"一个关键取舍，30字以内"}]}
要求：候选不少于 4 个时必须输出 4 个推荐；不足 4 个时返回全部可用商品；按与用户需求的匹配度排序；同一平台最多 2 个；若候选无法满足用户的核心条件，返回 {"recommendations":[]}。只输出 JSON。`;

const SYSTEM_COMPARE = `你是中文商品对比助手。根据给定的商品字段做简明对比，150 字以内，不能编造字段之外的参数或价格。输出 JSON：{"comparison":"对比结论"}。只输出 JSON。`;

const SYSTEM_WEB = `你是商品筛选助手。根据候选搜索结果，为用户挑选最多 4 个真实存在的商品。
只能使用 candidates 中的商品信息，禁止编造品牌、型号、价格或参数。
输出 JSON：
{"products":[{"url":"该商品对应的候选 url","name":"清理后的商品名，去掉站点名、店铺名、【】和促销词","price":数字或null,"params":["参数1","参数2"],"reason":"推荐理由，60字以内，只能引用标题或摘要","suitableFor":"适合人群，20字以内","tradeoff":"一个取舍，30字以内"}]}
要求：商品必须与用户想买的产品类型一致，候选里没有该品类就返回 {"products":[]}，不要用相近品类凑数；name 不能包含店铺名（如“其他家”“XX旗舰店”）；排除二手、翻新、配件、杂牌、工厂货；优先知名品牌；price 只有标题或摘要明确出现时才填写，否则 null；同一型号只保留一个；按匹配度排序；最多 4 个。只输出 JSON。`;

const DISCLAIMER = '价格与库存以跳转页面为准';
const COOKIE_NAME = 'xuanwu_auth';
const COOKIE_MAX_AGE = 7 * 24 * 60 * 60 * 1000;

function clampText(value, max) {
  if (typeof value !== 'string') return '';
  return value.replace(/\s+/g, ' ').trim().slice(0, max);
}

function parseCookies(req) {
  const raw = req.headers.cookie || '';
  const out = {};
  for (const part of raw.split(';')) {
    const index = part.indexOf('=');
    if (index > 0) out[part.slice(0, index).trim()] = decodeURIComponent(part.slice(index + 1).trim());
  }
  return out;
}

function readToken(req) {
  return parseCookies(req)[COOKIE_NAME] || '';
}

function isSecure(req) {
  return req.secure || req.headers['x-forwarded-proto'] === 'https';
}

function setAuthCookie(req, res, token) {
  res.cookie(COOKIE_NAME, token, {
    httpOnly: true,
    sameSite: 'lax',
    secure: isSecure(req),
    maxAge: COOKIE_MAX_AGE,
    path: '/',
  });
}

function clearAuthCookie(res) {
  res.clearCookie(COOKIE_NAME, { httpOnly: true, sameSite: 'lax', path: '/' });
}

async function parseIntentAI(text) {
  const data = await chatJSON([
    { role: 'system', content: SYSTEM_PARSE },
    { role: 'user', content: text },
  ], { timeoutMs: 20000, maxTokens: 400 });
  return sanitizeIntent(data);
}

async function recommendAI(pool, conditions, turns) {
  const candidates = pool.map((c) => ({
    productId: c.id,
    name: c.name,
    brand: c.brand,
    platform: c.platform,
    price: c.price,
    params: c.params,
    tags: c.tags,
    rating: c.rating,
    sales: c.sales,
  }));
  const recentConversation = turns
    .slice(-6)
    .map((t) => `${t.role === 'user' ? '用户' : '助手'}：${t.content}`)
    .join('\n');

  const data = await chatJSON([
    { role: 'system', content: SYSTEM_RECOMMEND },
    {
      role: 'user',
      content: JSON.stringify({ userConditions: conditions, recentConversation, candidates }),
    },
  ], { timeoutMs: 30000, maxTokens: 1200 });

  const list = Array.isArray(data?.recommendations) ? data.recommendations : [];
  const byId = new Map(pool.map((c) => [c.id, c]));
  const seen = new Set();
  const platformCount = new Map();
  const picked = [];

  for (const rec of list) {
    if (picked.length >= 4) break;
    const id = clampText(rec?.productId, 40);
    if (!byId.has(id) || seen.has(id)) continue;
    const item = byId.get(id);
    const count = platformCount.get(item.platform) || 0;
    if (count >= 2) continue;
    seen.add(id);
    platformCount.set(item.platform, count + 1);
    picked.push({
      ...item,
      reason: clampText(rec.reason, 90),
      suitableFor: clampText(rec.suitableFor, 40),
      tradeoff: clampText(rec.tradeoff, 50),
    });
  }

  return picked;
}

async function compareAI(items, question) {
  const data = await chatJSON([
    { role: 'system', content: SYSTEM_COMPARE },
    {
      role: 'user',
      content: JSON.stringify({
        question,
        products: items.map((c) => ({
          name: c.name,
          brand: c.brand,
          platform: c.platform,
          price: c.price,
          params: c.params,
          tags: c.tags,
        })),
      }),
    },
  ], { timeoutMs: 20000, maxTokens: 500 });
  return clampText(data?.comparison, 300);
}

function cleanProductName(raw) {
  return String(raw || '')
    .replace(/【[^】]*】/g, ' ')
    .replace(/^(其他家|京东|天猫|淘宝|拼多多|自营|旗舰店|专卖店|专营店)\s*/g, '')
    .replace(/[-—]?\s*(京东|天猫|淘宝|拼多多)\s*$/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 80);
}

function buildWebItem(rec, conditions) {
  const url = String(rec?.url || '');
  const rule = classifyProductUrl(url);
  if (!rule) return null;
  const name = cleanProductName(rec.name);
  if (name.length < 4) return null;
  const price = Number(rec.price);
  const params = Array.isArray(rec.params)
    ? rec.params.map((p) => clampText(p, 40)).filter(Boolean).slice(0, 3)
    : [];
  return {
    id: webItemId(url),
    name,
    brand: '',
    category: conditions.category || '其他',
    subcategory: conditions.subcategory || null,
    platform: rule.platform,
    price: Number.isFinite(price) && price > 0 ? price : null,
    rating: 0,
    sales: 0,
    tags: [],
    params,
    link: platformSearchLink(rule.platform, name),
    affiliate: false,
    status: 'web',
    web: true,
    updatedAt: Date.now(),
    reason: clampText(rec.reason, 90),
    suitableFor: clampText(rec.suitableFor, 40),
    tradeoff: clampText(rec.tradeoff, 50),
  };
}

async function extractWebProducts(need, conditions, results, excluded) {
  const usable = results.filter((r) => !excluded.has(webItemId(r.url)));
  if (usable.length < 2) return [];

  const data = await chatJSON([
    { role: 'system', content: SYSTEM_WEB },
    {
      role: 'user',
      content: JSON.stringify({
        userNeed: need,
        budgetMax: conditions.budgetMax ?? null,
        candidates: usable.map(({ title, url, platform, snippet }) => ({ title, url, platform, snippet })),
      }),
    },
  ], { timeoutMs: 30000, maxTokens: 1400 });

  const list = Array.isArray(data?.products) ? data.products : [];
  const seen = new Set();
  const seenNames = new Set();
  const items = [];

  for (const rec of list) {
    const item = buildWebItem(rec, conditions);
    if (!item || seen.has(item.id) || excluded.has(item.id)) continue;
    const nameKey = item.name.replace(/[\s【】\[\]（）()]/g, '').slice(0, 14);
    if (seenNames.has(nameKey)) continue;
    seen.add(item.id);
    seenNames.add(nameKey);
    items.push(item);
    if (items.length >= 4) break;
  }

  return items;
}

function searchKeyword(text) {
  return String(text || '')
    .replace(/[零一二三四五六七八九十百千万两\d]+\s*(元|块|钱)?\s*(以内|以下|左右|上下|内)?/g, ' ')
    .replace(/(预算|价位|价格|不超过|最多|最好|想要|想买|帮我|推荐|一个|一款|买|的|请|找)/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 20);
}

function loadConv(userId, id) {
  return getConversation(userId, id) || {
    id,
    userId,
    title: '',
    conditions: {},
    lastItems: [],
    excluded: [],
    createdAt: Date.now(),
    updatedAt: Date.now(),
  };
}

function cardWithFavorite(item, favSet) {
  return { ...toCard(item), favorited: favSet.has(item.id) };
}

function summarizeItems(items) {
  return `已推荐 ${items.length} 个商品：${items.map((i) => i.name).join('、')}`;
}

function saveTurn(conv, userText, assistantText, extra = {}) {
  if (!conv.title) conv.title = userText.slice(0, 30);
  Object.assign(conv, extra);
  upsertConversation(conv);
  addMessage(conv.id, 'user', userText);
  addMessage(conv.id, 'assistant', assistantText);
}

function respond(res, conv, payload) {
  res.json({ ...payload, sessionId: conv.id });
}

const app = express();
app.disable('x-powered-by');
app.use(express.json({ limit: '64kb' }));

app.get('/api/status', (req, res) => {
  const s = stats();
  res.json({
    aiReady: aiReady(),
    model: aiReady() ? aiConfig().model : null,
    catalogSize: s.products,
    categories: CATEGORIES,
  });
});

/* ---------- 注册 / 登录 ---------- */

const failures = new Map();

function tooManyAttempts(ip) {
  const record = failures.get(ip);
  if (!record) return false;
  if (Date.now() > record.resetAt) {
    failures.delete(ip);
    return false;
  }
  return record.count >= 10;
}

function recordFailure(ip) {
  const now = Date.now();
  const record = failures.get(ip);
  if (!record || now > record.resetAt) {
    failures.set(ip, { count: 1, resetAt: now + 10 * 60 * 1000 });
  } else {
    record.count += 1;
  }
}

app.post('/api/auth/register', (req, res) => {
  const username = String(req.body?.username || '').trim();
  const password = String(req.body?.password || '');

  if (!/^[A-Za-z0-9_\u4e00-\u9fa5]{3,20}$/.test(username)) {
    return res.status(400).json({ error: 'INVALID_USERNAME', message: '用户名需为 3–20 位字母、数字、下划线或中文' });
  }
  if (password.length < 8 || password.length > 64) {
    return res.status(400).json({ error: 'INVALID_PASSWORD', message: '密码长度需为 8–64 位' });
  }
  if (findUserByUsername(username)) {
    return res.status(409).json({ error: 'USER_EXISTS', message: '该用户名已被注册' });
  }

  const { salt, hash } = hashPassword(password);
  const user = createUser({ username, passwordHash: hash, salt });
  const token = createAuthToken(user.id);
  setAuthCookie(req, res, token);
  return res.json({ ok: true, user: { username: user.username, createdAt: user.createdAt } });
});

app.post('/api/auth/login', (req, res) => {
  const ip = req.ip || 'unknown';
  if (tooManyAttempts(ip)) {
    return res.status(429).json({ error: 'TOO_MANY', message: '尝试次数过多，请 10 分钟后再试' });
  }

  const username = String(req.body?.username || '').trim();
  const password = String(req.body?.password || '');
  const row = findUserByUsername(username);

  if (!row || !verifyPassword(password, row.salt, row.password_hash)) {
    recordFailure(ip);
    return res.status(401).json({ error: 'BAD_CREDENTIALS', message: '用户名或密码错误' });
  }

  failures.delete(ip);
  const token = createAuthToken(row.id);
  setAuthCookie(req, res, token);
  return res.json({ ok: true, user: { username: row.username, createdAt: row.created_at } });
});

/* ---------- 登录校验 ---------- */

app.use('/api', (req, res, next) => {
  const token = readToken(req);
  const user = getUserByToken(token);
  if (!user) {
    return res.status(401).json({ error: 'UNAUTHORIZED', message: '请先登录后再使用' });
  }
  req.user = user;
  req.authToken = token;
  next();
});

app.get('/api/auth/me', (req, res) => {
  res.json({ user: { username: req.user.username, createdAt: req.user.createdAt } });
});

app.post('/api/auth/logout', (req, res) => {
  deleteAuthToken(req.authToken);
  clearAuthCookie(res);
  res.json({ ok: true });
});

/* ---------- 推荐 ---------- */

app.post('/api/recommend', async (req, res) => {
  try {
    const userId = req.user.id;
    const { sessionId, message } = req.body || {};
    if (typeof sessionId !== 'string' || !sessionId.trim() || sessionId.length > 64) {
      return res.status(400).json({ error: 'INVALID_SESSION', message: '会话标识无效' });
    }
    if (typeof message !== 'string' || !message.trim()) {
      return res.status(400).json({ error: 'INVALID_MESSAGE', message: '请输入你的需求' });
    }

    const text = message.trim().slice(0, 200);
    const conv = loadConv(userId, sessionId.trim());
    const excluded = new Set(conv.excluded);
    const invalidLinks = brokenLinks();
    const favSet = new Set(favoriteIds(userId));

    const blocked = detectBlocked(text);
    if (blocked) {
      const reply = `抱歉，暂不支持推荐「${blocked}」相关商品。你可以换一个需求试试。`;
      saveTurn(conv, text, reply);
      return respond(res, conv, { type: 'blocked', message: reply });
    }

    const wantsMore = /换一批|再来(几|一)?(个|批)|其他的|别的|还有吗|再推荐/.test(text);
    const wantsCompare = /对比|区别|哪个好|怎么选/.test(text) && conv.lastItems.length >= 2;

    if (wantsCompare) {
      const picked = conv.lastItems.slice(0, 3);
      let comparison = '';
      if (aiReady()) {
        try {
          comparison = await compareAI(picked, text);
        } catch {
          comparison = '';
        }
      }
      if (!comparison) comparison = heuristicCompare(picked);
      saveTurn(conv, text, comparison);
      return respond(res, conv, {
        type: 'comparison',
        text: comparison,
        items: picked.map((i) => cardWithFavorite(i, favSet)),
      });
    }

    let aiIntent = null;
    if (aiReady() && !wantsMore) {
      try {
        aiIntent = await parseIntentAI(text);
      } catch {
        aiIntent = null;
      }
    }

    const heuristic = parseIntentHeuristic(text);
    conv.conditions = mergeConditions(conv.conditions, aiIntent, heuristic, wantsMore);

    const { budgetMax, budgetMin } = conv.conditions;
    if (/高端|旗舰|顶配/.test(text) && budgetMax != null && budgetMax < 800) {
      const raised = Math.max(1500, Math.round((budgetMax * 4) / 100) * 100);
      const reply = `「${budgetMin ? `${budgetMin}–` : ''}${budgetMax} 元以内」和「高端旗舰」较难同时满足。`;
      saveTurn(conv, text, reply);
      return respond(res, conv, {
        type: 'conflict',
        message: reply,
        options: [`预算提高到 ${raised} 元`, `看看 ${budgetMax} 元内的实惠款`],
      });
    }

    if (conv.conditions.needClarify) {
      const options = aiIntent?.clarifyOptions?.length ? aiIntent.clarifyOptions : CATEGORIES;
      const question = aiIntent?.clarifyQuestion || '你想买哪一类商品？告诉我品类或使用场景，我来帮你挑。';
      saveTurn(conv, text, question);
      return respond(res, conv, { type: 'clarify', question, options });
    }

    if (wantsMore) {
      for (const item of conv.lastItems) excluded.add(item.id);
    }

    const candidates = filterCandidates(conv.conditions, excluded, invalidLinks, text);
    const pool = candidates.slice(0, 20);

    let items = [];
    let source = 'catalog';
    let degraded = false;
    let degradedReason = '';

    const strongLocal = Boolean(conv.conditions.subcategory) && candidates.length >= 2;
    let webHandled = false;

    if (bochaReady() && !wantsMore && !strongLocal) {
      try {
        const keyword = searchKeyword(text);
        const results = await searchWebProducts({ keyword, budgetMax: conv.conditions.budgetMax });
        const webItems = await extractWebProducts(text, conv.conditions, results, excluded);
        webHandled = true;
        if (webItems.length) {
          items = webItems;
          source = 'web';
          for (const item of items) upsertExternalProduct(item);
        }
      } catch (err) {
        console.error('[web-search]', err.message);
      }
    }

    if (!items.length && webHandled) {
      const suggestions = buildSuggestions(conv.conditions);
      saveTurn(conv, text, '全网检索没有找到匹配的商品，已给出调整建议。', { excluded: [...excluded] });
      return respond(res, conv, { type: 'empty', suggestions });
    }

    if (!items.length && !candidates.length) {
      const suggestions = buildSuggestions(conv.conditions);
      saveTurn(conv, text, '没有找到匹配的商品，已给出调整建议。', { excluded: [...excluded] });
      return respond(res, conv, { type: 'empty', suggestions });
    }

    if (!items.length) {
      if (aiReady()) {
        try {
          items = await recommendAI(pool, conv.conditions, getRecentMessages(conv.id, 6));
          if (items.length < 4 && pool.length >= 4) {
            const retried = await recommendAI(pool, conv.conditions, getRecentMessages(conv.id, 6)).catch(() => []);
            if (retried.length > items.length) items = retried;
          }
          if (items.length > 0 && items.length < 4 && pool.length > items.length) {
            const chosen = new Set(items.map((i) => i.id));
            const extras = fallbackRecommend(
              pool.filter((c) => !chosen.has(c.id)),
              conv.conditions,
              4 - items.length,
            );
            items = items.concat(extras);
          }
        } catch (err) {
          degraded = true;
          degradedReason = 'AI 服务暂时不可用';
          console.error('[recommend-ai]', err.message);
        }
      } else {
        degraded = true;
        degradedReason = '未配置 DeepSeek API Key';
      }

      if (!items.length) {
        items = fallbackRecommend(candidates, conv.conditions, 4);
        degraded = true;
        degradedReason = degradedReason || '已按规则筛选';
      }
    }

    saveTurn(conv, text, summarizeItems(items), {
      lastItems: items,
      excluded: [...excluded],
    });

    return respond(res, conv, {
      type: 'results',
      items: items.map((i) => cardWithFavorite(i, favSet)),
      source,
      degraded,
      degradedReason: degraded ? degradedReason : undefined,
      disclaimer: DISCLAIMER,
      canMore: source === 'web' ? false : candidates.length > items.length,
    });
  } catch (err) {
    console.error('[recommend]', err);
    return res.status(500).json({ error: 'SERVER_ERROR', message: '服务暂时不可用，请稍后重试' });
  }
});

app.post('/api/feedback', (req, res) => {
  const { sessionId, productId, type, link } = req.body || {};
  if (!['useful', 'useless', 'link_broken'].includes(type)) {
    return res.status(400).json({ error: 'INVALID_TYPE', message: '反馈类型无效' });
  }
  const result = addFeedback({ userId: req.user.id, conversationId: sessionId, productId, link, type });
  return res.json({ ok: true, ...result });
});

/* ---------- 收藏 ---------- */

app.get('/api/favorites', (req, res) => {
  res.json({ items: listFavorites(req.user.id) });
});

app.post('/api/favorites', (req, res) => {
  const { productId, note } = req.body || {};
  const products = getProductsByIds([String(productId || '')]);
  if (!products.length) return res.status(400).json({ error: 'INVALID_PRODUCT', message: '商品不存在' });
  addFavorite(req.user.id, products[0].id, typeof note === 'string' ? note.slice(0, 100) : '');
  res.json({ ok: true, items: listFavorites(req.user.id) });
});

app.patch('/api/favorites/:productId', (req, res) => {
  const { note } = req.body || {};
  updateFavoriteNote(req.user.id, req.params.productId, typeof note === 'string' ? note.slice(0, 100) : '');
  res.json({ ok: true, items: listFavorites(req.user.id) });
});

app.delete('/api/favorites/:productId', (req, res) => {
  removeFavorite(req.user.id, req.params.productId);
  res.json({ ok: true, items: listFavorites(req.user.id) });
});

/* ---------- 历史 ---------- */

app.get('/api/history', (req, res) => {
  res.json({ items: listConversations(req.user.id, 50) });
});

app.get('/api/history/:id', (req, res) => {
  const conv = getConversation(req.user.id, req.params.id);
  if (!conv) return res.status(404).json({ error: 'NOT_FOUND', message: '会话不存在' });
  res.json({
    id: conv.id,
    title: conv.title,
    updatedAt: conv.updatedAt,
    messages: getMessages(conv.id),
  });
});

app.delete('/api/history/:id', (req, res) => {
  deleteConversation(req.user.id, req.params.id);
  res.json({ ok: true, items: listConversations(req.user.id, 50) });
});

/* ---------- 对比 ---------- */

app.get('/api/comparisons', (req, res) => {
  res.json({ items: listComparisons(req.user.id) });
});

app.post('/api/comparisons', async (req, res) => {
  try {
    const raw = Array.isArray(req.body?.productIds) ? req.body.productIds : [];
    const ids = [...new Set(raw.map(String))].slice(0, 3);
    const products = getProductsByIds(ids);
    if (products.length < 2) {
      return res.status(400).json({ error: 'NEED_MORE', message: '至少选择 2 件商品才能对比' });
    }
    let conclusion = '';
    if (aiReady()) {
      try {
        conclusion = await compareAI(products, '请对比这些商品的主要差异');
      } catch {
        conclusion = '';
      }
    }
    if (!conclusion) conclusion = heuristicCompare(products);
    const id = addComparison(req.user.id, products.map((p) => p.id), conclusion);
    res.json({ ok: true, id, items: listComparisons(req.user.id) });
  } catch (err) {
    console.error('[comparisons]', err);
    res.status(500).json({ error: 'SERVER_ERROR', message: '对比生成失败，请稍后重试' });
  }
});

app.delete('/api/comparisons/:id', (req, res) => {
  deleteComparison(req.user.id, Number(req.params.id));
  res.json({ ok: true, items: listComparisons(req.user.id) });
});

app.use('/api', (req, res) => {
  res.status(404).json({ error: 'NOT_FOUND' });
});

app.use(express.static(path.join(ROOT, 'public'), { extensions: ['html'] }));

app.use((req, res) => {
  res.status(404).send('Not found');
});

app.use((err, req, res, next) => {
  if (err?.type === 'entity.parse.failed') {
    return res.status(400).json({ error: 'INVALID_JSON', message: '请求格式错误' });
  }
  console.error('[server]', err);
  return res.status(500).json({ error: 'SERVER_ERROR', message: '服务暂时不可用' });
});

await initDb();

const port = Number(process.env.PORT) || 3000;
app.listen(port, '0.0.0.0', () => {
  const s = stats();
  console.log(`商品推荐服务已启动: http://localhost:${port}`);
  console.log(`DeepSeek: ${aiReady() ? '已配置' : '未配置（将使用规则降级）'} | 商品: ${s.products} | 用户: ${s.users} | 会话: ${s.conversations}`);
});
