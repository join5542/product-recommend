import { createHash } from 'node:crypto';

const SEARCH_URL = 'https://api.bocha.cn/v1/web-search';

const PLATFORM_RULES = [
  { key: 'jd', platform: '京东', host: 'item.jd.com', pattern: /^https?:\/\/item\.jd\.com\/\d+\.html/i },
  { key: 'taobao', platform: '天猫', host: 'detail.tmall.com', pattern: /^https?:\/\/detail\.tmall\.com\/item\.htm\?id=\d+/i },
  { key: 'taobao', platform: '淘宝', host: 'item.taobao.com', pattern: /^https?:\/\/item\.taobao\.com\/item\.htm\?id=\d+/i },
];

const BAD_TITLE = /(二手|翻新|配件|维修|工厂|仿|山寨|适用|通用|保护套|替换|拆机|9成新|99新)/;

export function bochaReady() {
  return Boolean(process.env.BOCHA_API_KEY);
}

export function classifyProductUrl(url) {
  if (!url) return null;
  return PLATFORM_RULES.find((rule) => rule.pattern.test(url)) || null;
}

export function webItemId(url) {
  return `web-${createHash('md5').update(url).digest('hex').slice(0, 12)}`;
}

export function platformSearchLink(platform, name) {
  const query = encodeURIComponent(name);
  if (platform === '京东') return `https://search.jd.com/Search?keyword=${query}&enc=utf-8`;
  if (platform === '拼多多') return `https://mobile.yangkeduo.com/search_result.html?search_key=${query}`;
  if (platform === '淘宝') return `https://s.taobao.com/search?q=${query}`;
  return `https://list.tmall.com/search_product.htm?q=${query}`;
}

async function searchOnce(query) {
  const res = await fetch(SEARCH_URL, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${process.env.BOCHA_API_KEY}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ query, summary: true, count: 10 }),
    signal: AbortSignal.timeout(12000),
  });
  if (!res.ok) throw new Error(`搜索接口返回 ${res.status}`);
  const data = await res.json();
  if (data.code !== 200) throw new Error(data.msg || '搜索失败');
  return data?.data?.webPages?.value || [];
}

export async function searchWebProducts({ keyword }) {
  if (!bochaReady()) return [];
  const base = String(keyword || '').trim();
  if (!base) return [];

  const queries = [
    `site:item.jd.com ${base}`,
    `site:detail.tmall.com ${base}`,
    `site:item.taobao.com ${base}`,
  ];

  const settled = await Promise.allSettled(queries.map(searchOnce));
  const seen = new Set();
  const results = [];

  for (const entry of settled) {
    if (entry.status !== 'fulfilled') continue;
    for (const raw of entry.value) {
      let url = '';
      try {
        const parsed = new URL(raw.url);
        url = parsed.origin + parsed.pathname + parsed.search;
      } catch {
        url = '';
      }
      const rule = classifyProductUrl(url);
      if (!rule || seen.has(url)) continue;
      const title = String(raw.name || '').replace(/\s+/g, ' ').trim();
      if (!title || BAD_TITLE.test(title)) continue;
      seen.add(url);
      results.push({
        title: title.slice(0, 120),
        url,
        platform: rule.platform,
        host: rule.host,
        snippet: String(raw.snippet || raw.summary || '').replace(/\s+/g, ' ').trim().slice(0, 220),
      });
      if (results.length >= 24) break;
    }
    if (results.length >= 24) break;
  }

  return results;
}
