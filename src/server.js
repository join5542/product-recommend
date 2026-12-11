import path from 'node:path';
import express from 'express';
import { ROOT, loadEnv, aiReady, aiConfig } from './env.js';

loadEnv();

import { CATEGORIES, toCard } from './catalog.js';
import { chatJSON } from './deepseek.js';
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
  getProductsByIds, addFeedback, brokenLinks,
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
要求：推荐 3-5 个；按与用户需求的匹配度排序；同一平台最多 2 个；若候选无法满足用户的核心条件，返回 {"recommendations":[]}。只输出 JSON。`;

const SYSTEM_COMPARE = `你是中文商品对比助手。根据给定的商品字段做简明对比，150 字以内，不能编造字段之外的参数或价格。输出 JSON：{"comparison":"对比结论"}。只输出 JSON。`;

const DISCLAIMER = '价格与库存以跳转页面为准';

function clampText(value, max) {
  if (typeof value !== 'string') return '';
  return value.replace(/\s+/g, ' ').trim().slice(0, max);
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
    if (picked.length >= 5) break;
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

function loadConv(id) {
  return getConversation(id) || {
    id,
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

const app = express();
app.disable('x-powered-by');
app.use(express.json({ limit: '64kb' }));

app.get('/api/status', (req, res) => {
  res.json({
    aiReady: aiReady(),
    model: aiReady() ? aiConfig().model : null,
    catalogSize: stats().products,
    categories: CATEGORIES,
    counts: stats(),
  });
});

app.post('/api/recommend', async (req, res) => {
  try {
    const { sessionId, message } = req.body || {};
    if (typeof sessionId !== 'string' || !sessionId.trim() || sessionId.length > 64) {
      return res.status(400).json({ error: 'INVALID_SESSION', message: '会话标识无效' });
    }
    if (typeof message !== 'string' || !message.trim()) {
      return res.status(400).json({ error: 'INVALID_MESSAGE', message: '请输入你的需求' });
    }

    const text = message.trim().slice(0, 200);
    const conv = loadConv(sessionId.trim());
    const excluded = new Set(conv.excluded);
    const invalidLinks = brokenLinks();
    const favSet = new Set(favoriteIds());

    const blocked = detectBlocked(text);
    if (blocked) {
      const reply = `抱歉，暂不支持推荐「${blocked}」相关商品。你可以换一个需求试试。`;
      saveTurn(conv, text, reply);
      return res.json({ type: 'blocked', message: reply });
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
      return res.json({ type: 'comparison', text: comparison, items: picked.map((i) => cardWithFavorite(i, favSet)) });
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
      return res.json({
        type: 'conflict',
        message: reply,
        options: [`预算提高到 ${raised} 元`, `看看 ${budgetMax} 元内的实惠款`],
      });
    }

    if (conv.conditions.needClarify) {
      const options = aiIntent?.clarifyOptions?.length ? aiIntent.clarifyOptions : CATEGORIES;
      const question = aiIntent?.clarifyQuestion || '你想买哪一类商品？告诉我品类或使用场景，我来帮你挑。';
      saveTurn(conv, text, question);
      return res.json({ type: 'clarify', question, options });
    }

    if (wantsMore) {
      for (const item of conv.lastItems) excluded.add(item.id);
    }

    const candidates = filterCandidates(conv.conditions, excluded, invalidLinks, text);
    if (!candidates.length) {
      const suggestions = buildSuggestions(conv.conditions);
      saveTurn(conv, text, '没有找到匹配的商品，已给出调整建议。', { excluded: [...excluded] });
      return res.json({ type: 'empty', suggestions });
    }

    const pool = candidates.slice(0, 20);
    let items = [];
    let degraded = false;
    let degradedReason = '';

    if (aiReady()) {
      try {
        items = await recommendAI(pool, conv.conditions, getRecentMessages(conv.id, 6));
        if (items.length < 3 && pool.length >= 3) {
          const retried = await recommendAI(pool, conv.conditions, getRecentMessages(conv.id, 6)).catch(() => []);
          if (retried.length > items.length) items = retried;
        }
      } catch (err) {
        degraded = true;
        degradedReason = 'AI 服务暂时不可用';
        console.error('[recommend-ai]', err.message);
      }
      if (items.length < 3 && pool.length >= 3) {
        degraded = true;
        degradedReason = degradedReason || 'AI 推荐结果不足';
        items = [];
      }
    } else {
      degraded = true;
      degradedReason = '未配置 DeepSeek API Key';
    }

    if (!items.length) {
      items = fallbackRecommend(candidates, conv.conditions);
      degraded = true;
      degradedReason = degradedReason || '已按规则筛选';
    }

    saveTurn(conv, text, summarizeItems(items), {
      lastItems: items,
      excluded: [...excluded],
    });

    return res.json({
      type: 'results',
      items: items.map((i) => cardWithFavorite(i, favSet)),
      degraded,
      degradedReason: degraded ? degradedReason : undefined,
      disclaimer: DISCLAIMER,
      canMore: candidates.length > items.length,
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
  const result = addFeedback({ conversationId: sessionId, productId, link, type });
  return res.json({ ok: true, ...result });
});

app.get('/api/favorites', (req, res) => {
  res.json({ items: listFavorites() });
});

app.post('/api/favorites', (req, res) => {
  const { productId, note } = req.body || {};
  const products = getProductsByIds([String(productId || '')]);
  if (!products.length) return res.status(400).json({ error: 'INVALID_PRODUCT', message: '商品不存在' });
  addFavorite(products[0].id, typeof note === 'string' ? note.slice(0, 100) : '');
  res.json({ ok: true, items: listFavorites() });
});

app.patch('/api/favorites/:productId', (req, res) => {
  const { note } = req.body || {};
  updateFavoriteNote(req.params.productId, typeof note === 'string' ? note.slice(0, 100) : '');
  res.json({ ok: true, items: listFavorites() });
});

app.delete('/api/favorites/:productId', (req, res) => {
  removeFavorite(req.params.productId);
  res.json({ ok: true, items: listFavorites() });
});

app.get('/api/history', (req, res) => {
  res.json({ items: listConversations(50) });
});

app.get('/api/history/:id', (req, res) => {
  const conv = getConversation(req.params.id);
  if (!conv) return res.status(404).json({ error: 'NOT_FOUND', message: '会话不存在' });
  res.json({
    id: conv.id,
    title: conv.title,
    updatedAt: conv.updatedAt,
    messages: getMessages(conv.id),
  });
});

app.delete('/api/history/:id', (req, res) => {
  deleteConversation(req.params.id);
  res.json({ ok: true, items: listConversations(50) });
});

app.get('/api/comparisons', (req, res) => {
  res.json({ items: listComparisons() });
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
    const id = addComparison(products.map((p) => p.id), conclusion);
    res.json({ ok: true, id, items: listComparisons() });
  } catch (err) {
    console.error('[comparisons]', err);
    res.status(500).json({ error: 'SERVER_ERROR', message: '对比生成失败，请稍后重试' });
  }
});

app.delete('/api/comparisons/:id', (req, res) => {
  deleteComparison(Number(req.params.id));
  res.json({ ok: true, items: listComparisons() });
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
  console.log(`DeepSeek: ${aiReady() ? '已配置' : '未配置（将使用规则降级）'} | 商品: ${s.products} | 会话: ${s.conversations} | 收藏: ${s.favorites} | 对比: ${s.comparisons}`);
});
