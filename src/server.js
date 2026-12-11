import path from 'node:path';
import express from 'express';
import { ROOT, loadEnv, aiReady, aiConfig } from './env.js';

loadEnv();

import { CATALOG, CATEGORIES, toCard } from './catalog.js';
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
import { getSession, invalidLinks, reportFeedback } from './sessions.js';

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

const app = express();
app.disable('x-powered-by');
app.use(express.json({ limit: '64kb' }));

app.get('/api/status', (req, res) => {
  res.json({
    aiReady: aiReady(),
    model: aiReady() ? aiConfig().model : null,
    catalogSize: CATALOG.length,
    categories: CATEGORIES,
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
    const session = getSession(sessionId.trim());

    const blocked = detectBlocked(text);
    if (blocked) {
      return res.json({
        type: 'blocked',
        message: `抱歉，暂不支持推荐「${blocked}」相关商品。你可以换一个需求试试。`,
      });
    }

    const wantsMore = /换一批|再来(几|一)?(个|批)|其他的|别的|还有吗|再推荐/.test(text);
    const wantsCompare = /对比|区别|哪个好|怎么选/.test(text) && session.lastItems.length >= 2;

    session.turns.push({ role: 'user', content: text });

    if (wantsCompare) {
      const picked = session.lastItems.slice(0, 3);
      let comparison = '';
      if (aiReady()) {
        try {
          comparison = await compareAI(picked, text);
        } catch {
          comparison = '';
        }
      }
      if (!comparison) comparison = heuristicCompare(picked);
      session.turns.push({ role: 'assistant', content: comparison });
      return res.json({ type: 'comparison', text: comparison, items: picked.map(toCard) });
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
    session.conditions = mergeConditions(session.conditions, aiIntent, heuristic, wantsMore);

    const { budgetMax, budgetMin } = session.conditions;
    if (/高端|旗舰|顶配/.test(text) && budgetMax != null && budgetMax < 800) {
      const raised = Math.max(1500, Math.round((budgetMax * 4) / 100) * 100);
      return res.json({
        type: 'conflict',
        message: `「${budgetMin ? `${budgetMin}–` : ''}${budgetMax} 元以内」和「高端旗舰」较难同时满足。你可以选一条路继续：`,
        options: [`预算提高到 ${raised} 元`, `看看 ${budgetMax} 元内的实惠款`],
      });
    }

    if (session.conditions.needClarify) {
      const options = aiIntent?.clarifyOptions?.length ? aiIntent.clarifyOptions : CATEGORIES;
      return res.json({
        type: 'clarify',
        question: aiIntent?.clarifyQuestion || '你想买哪一类商品？告诉我品类或使用场景，我来帮你挑。',
        options,
      });
    }

    if (wantsMore) {
      for (const item of session.lastItems) session.excluded.add(item.id);
    }

    const candidates = filterCandidates(session.conditions, session.excluded, invalidLinks, text);
    if (!candidates.length) {
      return res.json({ type: 'empty', suggestions: buildSuggestions(session.conditions) });
    }

    const pool = candidates.slice(0, 20);
    let items = [];
    let degraded = false;
    let degradedReason = '';

    if (aiReady()) {
      try {
        items = await recommendAI(pool, session.conditions, session.turns);
        if (items.length < 3 && pool.length >= 3) {
          const retried = await recommendAI(pool, session.conditions, session.turns).catch(() => []);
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
      items = fallbackRecommend(candidates, session.conditions);
      degraded = true;
      degradedReason = degradedReason || '已按规则筛选';
    }

    session.lastItems = items;
    session.turns.push({ role: 'assistant', content: `已推荐 ${items.length} 个商品` });
    if (session.turns.length > 12) session.turns = session.turns.slice(-12);

    return res.json({
      type: 'results',
      items: items.map(toCard),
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
  const result = reportFeedback({ sessionId, productId, type, link });
  return res.json({ ok: true, ...result });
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

const port = Number(process.env.PORT) || 3000;
app.listen(port, '0.0.0.0', () => {
  console.log(`商品推荐服务已启动: http://localhost:${port}`);
  console.log(`DeepSeek: ${aiReady() ? '已配置' : '未配置（将使用规则降级）'} | 商品库: ${CATALOG.length} 件`);
});
