import { CATALOG, CATEGORIES, BRANDS, isFresh, detectSubcategory } from './catalog.js';

const CATEGORY_KEYWORDS = {
  数码: ['耳机', '音箱', '充电', '充电器', '充电宝', '键盘', '鼠标', '显示器', '平板', '手机', '电脑', '数码', '蓝牙', '手表'],
  家电: ['空气炸锅', '炸锅', '扫地', '机器人', '牙刷', '榨汁', '水壶', '风扇', '塔扇', '家电', '厨房电器', '电饭煲', '微波炉', '净化器', '加湿器', '吸尘器', '电热毯'],
  美妆个护: ['洁面', '面霜', '防晒', '精华', '护肤', '化妆', '口红', '面膜', '洗面奶', '洗发水', '身体乳', '吹风机', '剃须刀'],
  食品: ['咖啡', '坚果', '燕麦', '零食', '食品', '巧克力', '茶', '牛奶', '饼干'],
  运动: ['跑步', '跑鞋', '瑜伽', '跳绳', '运动', '健身', '球鞋', '篮球', '羽毛球', '泳镜', '哑铃'],
  日用: ['保温杯', '收纳', '洗衣', '纸巾', '日用品', '杯子', '家居', '背包', '行李箱', '炒锅', '四件套', '床品'],
};

const SCENARIO_RULES = [
  ['办公', /办公|办公室|工位/],
  ['送礼', /送礼|礼物|送长辈|送父母|送妈妈|送爸爸|送女友|送男友|送朋友|伴手礼|生日/],
  ['通勤', /通勤|上下班/],
  ['家用', /家用|家里|家庭|居家/],
  ['运动', /运动|健身|锻炼/],
  ['厨房', /厨房|做饭|烹饪/],
  ['清洁', /清洁|打扫/],
  ['收纳', /收纳|整理/],
  ['早餐', /早餐/],
  ['减脂', /减脂|减肥|瘦身/],
  ['敏感肌', /敏感肌|敏感皮肤/],
  ['跑步', /跑步/],
  ['防晒', /防晒/],
  ['护肤', /护肤/],
  ['旅行', /旅行|出差|旅游/],
  ['户外', /户外|露营/],
  ['游戏', /游戏|电竞/],
];

const BLOCK_RULES = [
  { pattern: /毒品|大麻|冰毒|枪支|弹药|管制刀具|假币|假证|代考|窃听|迷药/, label: '违禁或违法商品' },
  { pattern: /成人用品|情趣用品|性用品/, label: '成人用品' },
  { pattern: /处方药|医疗器械|保健品|药品/, label: '医疗健康类商品' },
  { pattern: /高仿|假货|A货|仿牌/, label: '假冒商品' },
];

export function detectBlocked(text) {
  for (const rule of BLOCK_RULES) {
    if (rule.pattern.test(text)) return rule.label;
  }
  return null;
}

export function parseIntentHeuristic(text) {
  const result = {
    category: null,
    subcategory: null,
    budgetMin: null,
    budgetMax: null,
    scenario: null,
    brands: [],
    excludeBrands: [],
    excludeCategories: [],
    cheapen: false,
    needClarify: false,
    resetScope: false,
  };

  for (const [category, words] of Object.entries(CATEGORY_KEYWORDS)) {
    if (words.some((w) => text.includes(w))) {
      result.category = category;
      break;
    }
  }

  const range = text.match(/(\d+(?:\.\d+)?)\s*(?:元|块)?\s*(?:-|~|到|至)\s*(\d+(?:\.\d+)?)\s*(?:元|块)?/);
  if (range) {
    result.budgetMin = Math.min(Number(range[1]), Number(range[2]));
    result.budgetMax = Math.max(Number(range[1]), Number(range[2]));
  }
  if (result.budgetMax === null) {
    const thousand = text.match(/(\d+(?:\.\d+)?)\s*(千|k|K)/);
    if (thousand) result.budgetMax = Math.round(Number(thousand[1]) * 1000);
  }
  if (result.budgetMax === null) {
    const within = text.match(/(\d+(?:\.\d+)?)\s*(?:元|块)?\s*(?:以内|以下|左右|内|封顶)/);
    if (within) result.budgetMax = Number(within[1]);
  }
  if (result.budgetMax === null) {
    const budget = text.match(/(?:预算|价格控制在|不超过|最多|控制在)\s*(\d+(?:\.\d+)?)/);
    if (budget) result.budgetMax = Number(budget[1]);
  }
  if (/便宜|实惠|低一点/.test(text)) result.cheapen = true;

  const foundBrands = BRANDS.filter((b) => text.includes(b));
  result.excludeBrands = foundBrands.filter((b) => new RegExp(`(不要|排除|除了|不想要)${b}`).test(text));
  result.brands = foundBrands.filter((b) => !result.excludeBrands.includes(b));

  for (const [category, words] of Object.entries(CATEGORY_KEYWORDS)) {
    const excluded = new RegExp(`(不要|排除|除了)${category}`).test(text)
      || words.some((w) => new RegExp(`(不要|排除|除了)${w}`).test(text));
    if (excluded) result.excludeCategories.push(category);
  }

  const scenarioHit = SCENARIO_RULES.find(([, pattern]) => pattern.test(text));
  if (scenarioHit) result.scenario = scenarioHit[0];

  result.subcategory = detectSubcategory(text);
  result.resetScope = /其他品类|换个品类|别的品类/.test(text);

  const hasSignal = Boolean(result.category || result.subcategory || foundBrands.length || result.scenario || result.budgetMax);
  result.needClarify = !hasSignal && text.replace(/[，。！？,.!?\s]/g, '').length <= 8;

  return result;
}

export function sanitizeIntent(ai) {
  if (!ai || typeof ai !== 'object') return null;
  const category = CATEGORIES.includes(ai.category) ? ai.category : null;
  const toNum = (v) => (Number.isFinite(Number(v)) && Number(v) > 0 ? Number(v) : null);
  return {
    category,
    budgetMin: toNum(ai.budgetMin),
    budgetMax: toNum(ai.budgetMax),
    scenario: typeof ai.scenario === 'string' ? ai.scenario.slice(0, 10) : null,
    brands: Array.isArray(ai.brands) ? ai.brands.map(String).slice(0, 5) : [],
    excludeBrands: Array.isArray(ai.excludeBrands) ? ai.excludeBrands.map(String).slice(0, 5) : [],
    excludeCategories: Array.isArray(ai.excludeCategories)
      ? ai.excludeCategories.filter((c) => CATEGORIES.includes(c)).slice(0, 6)
      : [],
    needClarify: Boolean(ai.needClarify),
    clarifyQuestion: typeof ai.clarifyQuestion === 'string' ? ai.clarifyQuestion.slice(0, 100) : '',
    clarifyOptions: Array.isArray(ai.clarifyOptions)
      ? ai.clarifyOptions.map(String).slice(0, 4)
      : [],
  };
}

export function mergeConditions(prior = {}, ai, heur, isMore = false) {
  const next = {
    category: prior.category ?? null,
    subcategory: prior.subcategory ?? null,
    budgetMin: prior.budgetMin ?? null,
    budgetMax: prior.budgetMax ?? null,
    scenario: prior.scenario ?? null,
    brands: [...(prior.brands || [])],
    excludeBrands: [...new Set([...(prior.excludeBrands || []), ...(heur.excludeBrands || [])])],
    excludeCategories: [...new Set([...(prior.excludeCategories || []), ...(heur.excludeCategories || [])])],
    needClarify: false,
  };

  if (isMore) return next;

  if (heur.resetScope) {
    next.category = null;
    next.subcategory = null;
    next.brands = [];
  }

  const category = ai?.category || heur.category;
  if (category) {
    if (category !== next.category) next.subcategory = null;
    next.category = category;
  }

  const subcategory = heur.subcategory;
  if (subcategory) next.subcategory = subcategory;

  const min = ai?.budgetMin ?? heur.budgetMin;
  const max = ai?.budgetMax ?? heur.budgetMax;
  if (min != null) next.budgetMin = min;
  if (max != null) next.budgetMax = max;

  if (heur.cheapen && next.budgetMax) {
    next.budgetMax = Math.round(next.budgetMax * 0.7);
  }

  const scenario = ai?.scenario || heur.scenario;
  if (scenario) next.scenario = scenario;

  if (ai?.brands?.length) next.brands = ai.brands;
  else if (heur.brands.length) next.brands = heur.brands;

  if (ai?.excludeBrands?.length) {
    next.excludeBrands = [...new Set([...next.excludeBrands, ...ai.excludeBrands])];
  }
  if (ai?.excludeCategories?.length) {
    next.excludeCategories = [...new Set([...next.excludeCategories, ...ai.excludeCategories])];
  }

  next.needClarify = !next.category && (ai?.needClarify ?? heur.needClarify);
  return next;
}

function scoreItem(item, conditions, text) {
  let score = 0;
  if (text) {
    for (const tag of item.tags) {
      if (text.includes(tag)) score += 3;
    }
  }
  if (conditions.scenario && item.tags.includes(conditions.scenario)) score += 4;
  score += (item.rating - 4.5) * 4;
  score += Math.log10(Math.max(item.sales, 1)) / 4;
  if (conditions.budgetMax && item.price <= conditions.budgetMax * 0.7) score += 1;
  return score;
}

export function filterCandidates(conditions, excludedIds, invalidLinks, text = '') {
  return CATALOG.filter((item) => {
    if (excludedIds?.has(item.id)) return false;
    if (invalidLinks?.has(item.link)) return false;
    if (!item.link) return false;
    if (!isFresh(item)) return false;
    if (conditions.category && item.category !== conditions.category) return false;
    if (conditions.subcategory && item.subcategory !== conditions.subcategory) return false;
    if (conditions.excludeCategories?.includes(item.category)) return false;
    if (conditions.brands?.length && !conditions.brands.includes(item.brand)) return false;
    if (conditions.excludeBrands?.includes(item.brand)) return false;
    if (conditions.budgetMax != null && item.price > conditions.budgetMax) return false;
    if (conditions.budgetMin != null && item.price < conditions.budgetMin) return false;
    return true;
  })
    .map((item) => ({ ...item, _score: scoreItem(item, conditions, text) }))
    .sort((a, b) => b._score - a._score || a.price - b.price);
}

function ruleReason(item, conditions) {
  const focus = conditions.scenario ? `适合${conditions.scenario}场景，` : '';
  return `${focus}${item.params.slice(0, 2).join('、')}，${item.platform}参考价 ¥${item.price}`.slice(0, 80);
}

export function fallbackRecommend(candidates, conditions, limit = 4) {
  return candidates.slice(0, limit).map((item) => ({
    ...item,
    reason: ruleReason(item, conditions),
    suitableFor: `${item.tags.slice(0, 2).join('、')}需求`,
    tradeoff: `价格与参数以 ${item.platform} 页面为准`,
  }));
}

export function buildSuggestions(conditions) {
  const suggestions = [];
  if (conditions.subcategory) suggestions.push('换一个相近品类看看');
  else if (conditions.category) suggestions.push('换一个品类看看');
  else suggestions.push('告诉我品类，例如“通勤降噪耳机”');
  if (conditions.budgetMax) suggestions.push(`看看 ${conditions.budgetMax} 元内的其他品类`);
  else suggestions.push('告诉我大概的预算');
  suggestions.push('看看 300 元内的热门商品');
  return suggestions.slice(0, 3);
}

export function heuristicCompare(items) {
  if (items.length < 2) return '当前只有一件商品，暂时无法对比。';
  const [a, b] = items;
  const showPrice = (item) => (typeof item.price === 'number' ? `¥${item.price}` : '价格见页面');
  const showParams = (item) => (item.params?.length ? item.params.join('、') : '以页面参数为准');

  let priceDiff = '价格需以页面为准';
  if (typeof a.price === 'number' && typeof b.price === 'number') {
    priceDiff = a.price === b.price
      ? '价格相同'
      : `价格相差 ¥${Math.abs(a.price - b.price)}（${a.price < b.price ? a.name : b.name} 更低）`;
  }

  return `${a.name}（${showPrice(a)}，${showParams(a)}）与 ${b.name}（${showPrice(b)}，${showParams(b)}）相比，${priceDiff}。主要差异：前者侧重 ${a.params?.[0] || '页面详情'}，后者侧重 ${b.params?.[0] || '页面详情'}，建议按你最在意的参数选择。`;
}
