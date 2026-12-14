const SESSION_KEY = 'xuanwu-session';

function newSessionId() {
  return crypto.randomUUID
    ? crypto.randomUUID()
    : `${Date.now()}-${Math.random().toString(16).slice(2)}`;
}

let sessionId = localStorage.getItem(SESSION_KEY);
if (!sessionId) {
  sessionId = newSessionId();
  localStorage.setItem(SESSION_KEY, sessionId);
}

const chat = document.getElementById('chat');
const hero = document.getElementById('hero');
const form = document.getElementById('composerForm');
const input = document.getElementById('input');
const sendBtn = document.getElementById('sendBtn');
const aiStatus = document.getElementById('aiStatus');
const statusText = document.getElementById('statusText');
const modal = document.getElementById('modal');
const modalGo = document.getElementById('modalGo');
const modalPlatform = document.getElementById('modalPlatform');
const modalDomain = document.getElementById('modalDomain');
const modalAd = document.getElementById('modalAd');
const toast = document.getElementById('toast');
const tabs = document.getElementById('tabs');
const views = {
  chat: document.getElementById('view-chat'),
  favorites: document.getElementById('view-favorites'),
  history: document.getElementById('view-history'),
  compare: document.getElementById('view-compare'),
};

const favoritesList = document.getElementById('favoritesList');
const appRoot = document.getElementById('appRoot');
const authGate = document.getElementById('authGate');
const authTabs = document.getElementById('authTabs');
const authForm = document.getElementById('authForm');
const authUser = document.getElementById('authUser');
const authPass = document.getElementById('authPass');
const authPass2 = document.getElementById('authPass2');
const confirmField = document.getElementById('confirmField');
const authError = document.getElementById('authError');
const authSubmit = document.getElementById('authSubmit');
const userBox = document.getElementById('userBox');
const userName = document.getElementById('userName');
const logoutBtn = document.getElementById('logoutBtn');
const favoritesMeta = document.getElementById('favoritesMeta');
const compareSelectedBtn = document.getElementById('compareSelectedBtn');
const historyList = document.getElementById('historyList');
const historyMeta = document.getElementById('historyMeta');
const compareList = document.getElementById('compareList');
const compareMeta = document.getElementById('compareMeta');

const EXAMPLES = [
  '500 元以内、通勤用的降噪耳机',
  '1000 元内、适合家用的空气炸锅',
  '送长辈的礼物，300 元以内',
  '办公室零食，健康一点的',
];

const PLATFORMS = [
  { key: 'taobao', name: '淘宝', domain: 'taobao.com' },
  { key: 'jd', name: '京东', domain: 'jd.com' },
  { key: 'pdd', name: '拼多多', domain: 'yangkeduo.com' },
];

function platformLinks(name) {
  const query = encodeURIComponent(name);
  return {
    taobao: `https://s.taobao.com/search?q=${query}`,
    jd: `https://search.jd.com/Search?keyword=${query}&enc=utf-8`,
    pdd: `https://mobile.yangkeduo.com/search_result.html?search_key=${query}`,
  };
}

const GLYPH = { 数码: '数', 家电: '家', 美妆个护: '妆', 食品: '食', 运动: '运', 日用: '日' };
const CAT_CLASS = {
  数码: 'cat-digital',
  家电: 'cat-appliance',
  美妆个护: 'cat-beauty',
  食品: 'cat-food',
  运动: 'cat-sport',
  日用: 'cat-daily',
};

const LOADING_STAGES = [
  '正在理解你的需求…',
  '正在筛选候选商品…',
  '正在生成推荐理由…',
];

let busy = false;
let pendingLink = null;
let toastTimer = null;
let favorites = [];
let selectedFavoriteIds = new Set();
let historyItems = [];
let comparisons = [];
let currentUser = null;
let authMode = 'login';

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text != null) node.textContent = text;
  return node;
}

async function api(path, options = {}) {
  const init = { ...options, headers: { ...(options.headers || {}) } };
  if (init.body && typeof init.body !== 'string') {
    init.headers['Content-Type'] = 'application/json';
    init.body = JSON.stringify(init.body);
  }
  const res = await fetch(path, init);
  if (res.status === 401 && !path.startsWith('/api/auth/')) {
    showAuth('login');
    throw new Error('登录已过期，请重新登录');
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.message || '请求失败，请稍后重试');
  return data;
}

function autoGrow() {
  input.style.height = 'auto';
  input.style.height = `${Math.min(input.scrollHeight, 120)}px`;
}

function scrollToNode(node, offset = 84) {
  if (!node) return;
  const top = node.getBoundingClientRect().top - chat.getBoundingClientRect().top + chat.scrollTop - offset;
  chat.scrollTo({ top: Math.max(top, 0), behavior: 'smooth' });
}

function hideHero() {
  if (hero) hero.hidden = true;
}

function showToast(message) {
  toast.textContent = message;
  toast.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    toast.hidden = true;
  }, 2400);
}

function formatTime(ts) {
  return new Date(ts).toLocaleString('zh-CN', {
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function priceText(value) {
  return value == null ? '价格见页面' : `¥${value}`;
}

function domainOfLink(link) {
  try {
    return new URL(link).hostname;
  } catch {
    return '';
  }
}

/* ---------- 导航 ---------- */

function switchView(name) {
  Object.entries(views).forEach(([key, node]) => {
    node.hidden = key !== name;
    node.classList.toggle('active', key === name);
  });
  tabs.querySelectorAll('.tab').forEach((tab) => {
    tab.classList.toggle('active', tab.dataset.view === name);
  });
  if (name === 'favorites') loadFavorites();
  if (name === 'history') loadHistory();
  if (name === 'compare') loadComparisons();
  if (name === 'chat') setTimeout(() => chat.scrollTo({ top: chat.scrollHeight }), 0);
}

/* ---------- 对话 ---------- */

function appendUser(text) {
  const wrap = el('div', 'message user');
  wrap.append(el('div', 'bubble user', text));
  chat.append(wrap);
  scrollToNode(wrap);
}

function createAssistantMessage() {
  const wrap = el('div', 'message assistant');
  const head = el('div', 'assistant-head');
  head.append(el('span', 'mini-mark', '选'), el('span', '', '导购助手'));
  const content = el('div', 'assistant-content');
  wrap.append(head, content);
  chat.append(wrap);
  return { wrap, content };
}

function appendLoader() {
  const { wrap, content } = createAssistantMessage();
  const bubble = el('div', 'bubble assistant');
  const loading = el('div', 'loading');
  const dots = el('span', 'dots');
  dots.append(el('i'), el('i'), el('i'));
  const stage = el('span', '', LOADING_STAGES[0]);
  loading.append(dots, stage);
  bubble.append(loading);
  content.append(bubble);

  let index = 0;
  const timer = setInterval(() => {
    index = Math.min(index + 1, LOADING_STAGES.length - 1);
    stage.textContent = LOADING_STAGES[index];
  }, 1500);

  return {
    stop() {
      clearInterval(timer);
      wrap.remove();
    },
  };
}

function textBubble(text) {
  const bubble = el('div', 'bubble assistant');
  bubble.append(el('p', '', text));
  return bubble;
}

function chipGroup(items, onPick) {
  const chips = el('div', 'tip-chips');
  for (const item of items) {
    const button = el('button', 'chip', item);
    button.type = 'button';
    button.addEventListener('click', () => {
      chips.remove();
      onPick(item);
    });
    chips.append(button);
  }
  return chips;
}

function bindFeedback(button, item, type, successText) {
  button.addEventListener('click', async () => {
    button.disabled = true;
    try {
      await api('/api/feedback', {
        method: 'POST',
        body: { sessionId, productId: item.id, link: item.link, type },
      });
      button.classList.add('active');
      showToast(successText);
    } catch {
      button.disabled = false;
      showToast('反馈提交失败，请稍后再试');
    }
  });
}

async function toggleFavorite(button, item) {
  const favorited = item.favorited;
  button.disabled = true;
  try {
    if (favorited) {
      await api(`/api/favorites/${item.id}`, { method: 'DELETE' });
      item.favorited = false;
      button.textContent = '收藏';
      button.classList.remove('active');
      showToast('已取消收藏');
    } else {
      await api('/api/favorites', { method: 'POST', body: { productId: item.id } });
      item.favorited = true;
      button.textContent = '已收藏';
      button.classList.add('active');
      showToast('已加入收藏清单');
    }
  } catch (error) {
    showToast(error.message);
  } finally {
    button.disabled = false;
  }
}

function buildCard(item) {
  const card = el('article', 'card');

  const media = el('div', `card-media ${CAT_CLASS[item.category] || ''}`);
  media.append(el('span', 'glyph', GLYPH[item.category] || item.platform.slice(0, 1)));
  const badges = el('div', 'badges');
  badges.append(el('span', 'pill', item.platform));
  if (item.web) badges.append(el('span', 'pill web', '全网'));
  if (item.affiliate) badges.append(el('span', 'pill ad', '广告'));
  media.append(badges);
  card.append(media);

  const body = el('div', 'card-body');
  body.append(el('h3', 'card-title', item.name));

  const priceRow = el('div', 'price-row');
  const price = el('div', 'price');
  if (item.price == null) {
    price.append(document.createTextNode('价格见页面'));
  } else {
    price.append(el('small', '', '¥'), document.createTextNode(String(item.price)));
  }
  priceRow.append(price, el('span', 'updated', item.web ? '来自全网检索' : `价格更新于 ${item.updatedText}`));
  body.append(priceRow);

  const reason = el('div', 'reason');
  reason.append(el('b', '', '推荐理由'), document.createTextNode(item.reason || '暂无推荐说明'));
  body.append(reason);

  if (item.suitableFor) {
    const line = el('div', 'meta-line');
    line.append(el('span', 'k', '适合'), el('span', '', item.suitableFor));
    body.append(line);
  }
  if (item.tradeoff) {
    const line = el('div', 'meta-line');
    line.append(el('span', 'k', '取舍'), el('span', '', item.tradeoff));
    body.append(line);
  }

  if (Array.isArray(item.params) && item.params.length) {
    const params = el('div', 'params');
    for (const param of item.params) params.append(el('span', 'param', param));
    body.append(params);
  }

  const buyRow = el('div', 'buy-links');
  buyRow.append(el('span', 'buy-label', '购买'));
  const links = { ...platformLinks(item.name), ...(item.links || {}) };
  for (const platform of PLATFORMS) {
    const button = el('button', `btn platform ${platform.key}`, platform.name);
    button.type = 'button';
    button.addEventListener('click', () => openModal(item, platform.key, links[platform.key]));
    buyRow.append(button);
  }
  body.append(buyRow);

  const actions = el('div', 'card-actions');

  const fav = el('button', `btn mini${item.favorited ? ' active' : ''}`, item.favorited ? '已收藏' : '收藏');
  fav.type = 'button';
  fav.addEventListener('click', () => toggleFavorite(fav, item));

  const useful = el('button', 'btn mini', '有用');
  useful.type = 'button';
  bindFeedback(useful, item, 'useful', '已记录：这条推荐有帮助');

  const useless = el('button', 'btn mini', '没用');
  useless.type = 'button';
  bindFeedback(useless, item, 'useless', '已记录：会减少类似推荐');

  const broken = el('button', 'btn mini', '链接失效');
  broken.type = 'button';
  bindFeedback(broken, item, 'link_broken', '已上报链接问题，我们会尽快核实');

  actions.append(fav, useful, useless, broken);
  body.append(actions);
  card.append(body);

  return card;
}

function buildResults(data) {
  const wrapper = el('div', 'results');

  if (data.source === 'web') {
    const banner = el('div', 'banner info');
    banner.append(el('strong', '', '全网检索'), el('span', '', '：商品线索来自京东、天猫、淘宝的公开页面，购买入口为平台搜索页，价格以页面为准。'));
    wrapper.append(banner);
  }

  if (data.degraded) {
    const banner = el('div', 'banner');
    banner.append(el('strong', '', '规则筛选'), el('span', '', `：${data.degradedReason || 'AI 暂不可用'}，以下为规则排序结果。`));
    wrapper.append(banner);
  }

  const grid = el('div', 'card-grid');
  for (const item of data.items || []) grid.append(buildCard(item));
  wrapper.append(grid);

  if (data.disclaimer) {
    wrapper.append(el('p', 'disclaimer', `说明：${data.disclaimer}。`));
  }

  if (data.canMore) {
    const more = el('div', 'more-wrap');
    const button = el('button', 'btn', '换一批看看');
    button.type = 'button';
    button.addEventListener('click', () => {
      more.remove();
      send('换一批');
    });
    more.append(button);
    wrapper.append(more);
  }

  return wrapper;
}

function renderResponse(data) {
  const { wrap, content } = createAssistantMessage();

  if (data.type === 'blocked') {
    content.append(textBubble(data.message));
  } else if (data.type === 'conflict') {
    const bubble = el('div', 'bubble assistant');
    bubble.append(el('p', '', data.message));
    bubble.append(chipGroup(data.options || [], (option) => send(option)));
    content.append(bubble);
  } else if (data.type === 'clarify') {
    const bubble = el('div', 'bubble assistant');
    bubble.append(el('p', '', data.question));
    bubble.append(chipGroup(data.options || [], (option) => send(option)));
    content.append(bubble);
  } else if (data.type === 'empty') {
    const bubble = el('div', 'bubble assistant');
    bubble.append(el('p', '', '暂时没找到完全匹配的商品，可以试试这些调整：'));
    bubble.append(chipGroup(data.suggestions || [], (option) => send(option)));
    content.append(bubble);
  } else if (data.type === 'comparison') {
    const bubble = el('div', 'bubble assistant');
    bubble.append(el('p', '', data.text));
    if (Array.isArray(data.items) && data.items.length) {
      const list = el('div', 'compare-list');
      for (const item of data.items) {
        const row = el('div', 'compare-row');
        row.append(el('strong', '', item.name), el('span', 'price-sm', `¥${item.price}`));
        list.append(row);
      }
      bubble.append(list);

      const save = el('button', 'btn', '保存这次对比');
      save.type = 'button';
      save.addEventListener('click', async () => {
        save.disabled = true;
        try {
          await api('/api/comparisons', {
            method: 'POST',
            body: { productIds: data.items.map((i) => i.id) },
          });
          showToast('已保存到对比记录');
        } catch (error) {
          showToast(error.message);
          save.disabled = false;
        }
      });
      bubble.append(save);
    }
    content.append(bubble);
  } else if (data.type === 'results') {
    content.append(buildResults(data));
  } else {
    content.append(textBubble('出了点问题，请稍后重试。'));
  }

  scrollToNode(wrap);
}

function errorBubble(message, retryText) {
  const bubble = el('div', 'bubble assistant');
  bubble.append(el('p', '', message || '请求失败，请稍后重试。'));
  const retry = el('button', 'btn', '重试');
  retry.type = 'button';
  retry.addEventListener('click', () => {
    retry.closest('.message')?.remove();
    send(retryText);
  });
  bubble.append(retry);
  return bubble;
}

async function send(rawText) {
  const text = String(rawText || '').trim();
  if (!text || busy) return;

  busy = true;
  sendBtn.disabled = true;
  hideHero();
  appendUser(text);
  input.value = '';
  autoGrow();

  const loader = appendLoader();

  try {
    const data = await api('/api/recommend', { method: 'POST', body: { sessionId, message: text } });
    if (data.sessionId && data.sessionId !== sessionId) {
      sessionId = data.sessionId;
      localStorage.setItem(SESSION_KEY, sessionId);
    }
    loader.stop();
    renderResponse(data);
  } catch (error) {
    loader.stop();
    const { wrap, content } = createAssistantMessage();
    content.append(errorBubble(error.message, text));
    scrollToNode(wrap);
  } finally {
    busy = false;
    sendBtn.disabled = false;
    input.focus();
  }
}

function resetChat(showHero, notice) {
  chat.replaceChildren(hero);
  hero.hidden = !showHero;
  if (notice) {
    const { content } = createAssistantMessage();
    content.append(textBubble(notice));
  }
}

/* ---------- 收藏 ---------- */

function renderEmpty(container, title, description, actionText, action) {
  container.replaceChildren();
  const empty = el('div', 'empty-state');
  empty.append(el('h3', '', title), el('p', '', description));
  if (actionText && action) {
    const button = el('button', 'btn', actionText);
    button.type = 'button';
    button.addEventListener('click', action);
    empty.append(button);
  }
  container.append(empty);
}

function renderFavoritesError(message) {
  favoritesList.replaceChildren();
  const box = el('div', 'empty-state');
  box.append(el('h3', '', '收藏加载失败'), el('p', '', message));
  const retry = el('button', 'btn', '重试');
  retry.type = 'button';
  retry.addEventListener('click', loadFavorites);
  box.append(retry);
  favoritesList.append(box);
}

async function loadFavorites() {
  favoritesMeta.textContent = '加载中…';
  favoritesList.replaceChildren(el('p', 'muted padded', '正在读取收藏…'));
  try {
    const data = await api('/api/favorites');
    favorites = data.items || [];
    selectedFavoriteIds = new Set([...selectedFavoriteIds].filter((id) => favorites.some((f) => f.product.id === id)));
    renderFavorites();
  } catch (error) {
    favoritesMeta.textContent = '加载失败';
    renderFavoritesError(error.message);
  }
}

function renderFavorites() {
  favoritesMeta.textContent = favorites.length
    ? `${favorites.length} 件商品 · 勾选 2–3 件可生成对比`
    : '暂时还没有收藏';

  compareSelectedBtn.disabled = selectedFavoriteIds.size < 2 || selectedFavoriteIds.size > 3;

  if (!favorites.length) {
    renderEmpty(favoritesList, '还没有收藏', '在推荐结果里点「收藏」，之后可以在这里统一管理并生成对比。', '去推荐页看看', () => switchView('chat'));
    return;
  }

  favoritesList.replaceChildren();
  const list = el('div', 'fav-list');

  for (const entry of favorites) {
    const product = entry.product;
    const row = el('article', 'fav-row');

    const check = el('input');
    check.type = 'checkbox';
    check.className = 'fav-check';
    check.checked = selectedFavoriteIds.has(product.id);
    check.addEventListener('change', () => {
      if (check.checked) {
        if (selectedFavoriteIds.size >= 3) {
          check.checked = false;
          showToast('最多选择 3 件商品');
          return;
        }
        selectedFavoriteIds.add(product.id);
      } else {
        selectedFavoriteIds.delete(product.id);
      }
      compareSelectedBtn.disabled = selectedFavoriteIds.size < 2 || selectedFavoriteIds.size > 3;
      compareSelectedBtn.textContent = selectedFavoriteIds.size
        ? `对比选中的 ${selectedFavoriteIds.size} 件商品`
        : '对比选中的商品';
    });

    const glyph = el('div', `fav-glyph ${CAT_CLASS[product.category] || ''}`, GLYPH[product.category] || '物');

    const main = el('div', 'fav-main');
    main.append(el('h3', '', product.name));
    const meta = el('div', 'fav-meta');
    meta.append(
      el('span', 'pill', product.platform),
      el('span', 'price-sm', priceText(product.price)),
      el('span', 'muted', `收藏于 ${formatTime(entry.createdAt)}`),
    );
    main.append(meta);

    const note = el('input', 'note-input');
    note.placeholder = '添加备注，例如：送妈妈 / 等降价';
    note.value = entry.note || '';
    note.maxLength = 100;
    note.addEventListener('change', async () => {
      try {
        await api(`/api/favorites/${product.id}`, { method: 'PATCH', body: { note: note.value.trim() } });
        entry.note = note.value.trim();
        showToast('备注已保存');
      } catch (error) {
        showToast(error.message);
      }
    });
    main.append(note);

    const favLinks = platformLinks(product.name);
    const buyRow = el('div', 'fav-buy');
    buyRow.append(el('span', 'buy-label', '购买'));
    for (const platform of PLATFORMS) {
      const button = el('button', `btn platform ${platform.key}`, platform.name);
      button.type = 'button';
      button.addEventListener('click', () => openModal(product, platform.key, favLinks[platform.key]));
      buyRow.append(button);
    }
    main.append(buyRow);

    const actions = el('div', 'fav-actions');
    const remove = el('button', 'btn mini danger', '删除');
    remove.type = 'button';
    remove.addEventListener('click', async () => {
      if (!window.confirm(`确定从收藏中删除「${product.name}」？`)) return;
      try {
        await api(`/api/favorites/${product.id}`, { method: 'DELETE' });
        selectedFavoriteIds.delete(product.id);
        favorites = favorites.filter((f) => f.product.id !== product.id);
        renderFavorites();
        showToast('已删除');
      } catch (error) {
        showToast(error.message);
      }
    });
    actions.append(remove);

    row.append(check, glyph, main, actions);
    list.append(row);
  }

  favoritesList.append(list);
}

/* ---------- 历史 ---------- */

async function loadHistory() {
  historyMeta.textContent = '加载中…';
  historyList.replaceChildren(el('p', 'muted padded', '正在读取历史…'));
  try {
    const data = await api('/api/history');
    historyItems = data.items || [];
    renderHistory();
  } catch (error) {
    historyMeta.textContent = '加载失败';
    historyList.replaceChildren();
    const box = el('div', 'empty-state');
    box.append(el('h3', '', '历史加载失败'), el('p', '', error.message));
    const retry = el('button', 'btn', '重试');
    retry.type = 'button';
    retry.addEventListener('click', loadHistory);
    box.append(retry);
    historyList.append(box);
  }
}

function renderHistory() {
  historyMeta.textContent = historyItems.length
    ? `共 ${historyItems.length} 条会话记录`
    : '还没有历史会话';

  if (!historyItems.length) {
    renderEmpty(historyList, '还没有历史会话', '每次推荐都会自动保存到这里，方便回看和继续追问。', '开始第一次推荐', () => switchView('chat'));
    return;
  }

  historyList.replaceChildren();
  const list = el('div', 'history-list');

  for (const item of historyItems) {
    const row = el('article', 'history-row');
    const main = el('div', 'history-main');
    main.append(el('h3', '', item.title || '未命名会话'));
    main.append(el('p', 'muted', `${item.messageCount} 条消息 · 更新于 ${formatTime(item.updatedAt)}`));

    const actions = el('div', 'history-actions');

    const resume = el('button', 'btn mini', '继续');
    resume.type = 'button';
    resume.addEventListener('click', () => {
      sessionId = item.id;
      localStorage.setItem(SESSION_KEY, sessionId);
      switchView('chat');
      resetChat(false, `已切换到「${item.title || '历史会话'}」，可以继续追问。`);
    });

    const view = el('button', 'btn mini', '查看');
    view.type = 'button';
    const detail = el('div', 'history-detail');
    detail.hidden = true;
    view.addEventListener('click', async () => {
      if (!detail.hidden) {
        detail.hidden = true;
        view.textContent = '查看';
        return;
      }
      detail.hidden = false;
      view.textContent = '收起';
      detail.replaceChildren(el('p', 'muted', '正在读取…'));
      try {
        const data = await api(`/api/history/${item.id}`);
        detail.replaceChildren();
        for (const message of data.messages || []) {
          const line = el('div', `history-msg ${message.role}`);
          line.append(el('span', 'who', message.role === 'user' ? '我' : '导购'));
          line.append(el('span', '', message.content));
          detail.append(line);
        }
        if (!(data.messages || []).length) detail.append(el('p', 'muted', '这条会话没有消息内容。'));
      } catch (error) {
        detail.replaceChildren(el('p', 'muted', error.message));
      }
    });

    const remove = el('button', 'btn mini danger', '删除');
    remove.type = 'button';
    remove.addEventListener('click', async () => {
      if (!window.confirm('确定删除这条历史会话？')) return;
      try {
        const data = await api(`/api/history/${item.id}`, { method: 'DELETE' });
        historyItems = data.items || [];
        renderHistory();
        if (sessionId === item.id) {
          sessionId = newSessionId();
          localStorage.setItem(SESSION_KEY, sessionId);
        }
        showToast('已删除历史会话');
      } catch (error) {
        showToast(error.message);
      }
    });

    actions.append(resume, view, remove);
    row.append(main, actions);
    row.append(detail);
    list.append(row);
  }

  historyList.append(list);
}

/* ---------- 对比 ---------- */

async function loadComparisons() {
  compareMeta.textContent = '加载中…';
  compareList.replaceChildren(el('p', 'muted padded', '正在读取对比记录…'));
  try {
    const data = await api('/api/comparisons');
    comparisons = data.items || [];
    renderComparisons();
  } catch (error) {
    compareMeta.textContent = '加载失败';
    compareList.replaceChildren();
    const box = el('div', 'empty-state');
    box.append(el('h3', '', '对比记录加载失败'), el('p', '', error.message));
    const retry = el('button', 'btn', '重试');
    retry.type = 'button';
    retry.addEventListener('click', loadComparisons);
    box.append(retry);
    compareList.append(box);
  }
}

function renderComparisons() {
  compareMeta.textContent = comparisons.length
    ? `共 ${comparisons.length} 条对比记录`
    : '还没有对比记录';

  if (!comparisons.length) {
    renderEmpty(compareList, '还没有对比记录', '在收藏页勾选 2–3 件商品，或把对话里的对比结果保存下来。', '去收藏页选商品', () => switchView('favorites'));
    return;
  }

  compareList.replaceChildren();
  for (const record of comparisons) {
    const card = el('article', 'compare-card');
    const head = el('div', 'compare-head');
    head.append(el('span', 'muted', formatTime(record.createdAt)));

    const remove = el('button', 'btn mini danger', '删除');
    remove.type = 'button';
    remove.addEventListener('click', async () => {
      if (!window.confirm('确定删除这条对比记录？')) return;
      try {
        const data = await api(`/api/comparisons/${record.id}`, { method: 'DELETE' });
        comparisons = data.items || [];
        renderComparisons();
        showToast('已删除对比记录');
      } catch (error) {
        showToast(error.message);
      }
    });
    head.append(remove);
    card.append(head);

    const products = el('div', 'compare-products');
    for (const product of record.products || []) {
      const box = el('div', 'compare-product');
      box.append(el('strong', '', product.name));
      box.append(el('span', 'muted', `${product.platform} · ${priceText(product.price)}`));
      products.append(box);
    }
    card.append(products);

    card.append(el('p', 'compare-conclusion', record.conclusion || '暂无对比结论'));
    compareList.append(card);
  }
}

/* ---------- 弹窗与事件 ---------- */

function openModal(item, platformKey = 'taobao', link = '') {
  const platform = PLATFORMS.find((p) => p.key === platformKey) || PLATFORMS[0];
  pendingLink = link || item.link || '';
  modalPlatform.textContent = platform.name;
  modalDomain.textContent = domainOfLink(pendingLink) || platform.domain;
  modalAd.hidden = !item.affiliate;
  modal.hidden = false;
  document.body.style.overflow = 'hidden';
  modalGo.focus();
}

function closeModal() {
  modal.hidden = true;
  pendingLink = null;
  document.body.style.overflow = '';
}

function bindEvents() {
  authTabs.addEventListener('click', (event) => {
    const tab = event.target.closest('.auth-tab');
    if (tab) setAuthMode(tab.dataset.mode);
  });

  authForm.addEventListener('submit', submitAuth);
  logoutBtn.addEventListener('click', logout);

  tabs.addEventListener('click', (event) => {
    const tab = event.target.closest('.tab');
    if (tab) switchView(tab.dataset.view);
  });

  form.addEventListener('submit', (event) => {
    event.preventDefault();
    send(input.value);
  });

  input.addEventListener('input', autoGrow);
  input.addEventListener('keydown', (event) => {
    if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
      event.preventDefault();
      send(input.value);
    }
  });

  document.querySelectorAll('[data-close]').forEach((node) => {
    node.addEventListener('click', closeModal);
  });

  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && !modal.hidden) closeModal();
  });

  modalGo.addEventListener('click', () => {
    if (pendingLink) {
      window.open(pendingLink, '_blank', 'noopener,noreferrer');
      showToast('已在新标签页打开第三方电商');
    }
    closeModal();
  });

  compareSelectedBtn.addEventListener('click', async () => {
    if (selectedFavoriteIds.size < 2) {
      showToast('至少选择 2 件商品');
      return;
    }
    compareSelectedBtn.disabled = true;
    const original = compareSelectedBtn.textContent;
    compareSelectedBtn.textContent = '正在生成对比…';
    try {
      await api('/api/comparisons', { method: 'POST', body: { productIds: [...selectedFavoriteIds] } });
      selectedFavoriteIds.clear();
      compareSelectedBtn.textContent = '对比选中的商品';
      switchView('compare');
      showToast('对比已生成并保存');
    } catch (error) {
      showToast(error.message);
      compareSelectedBtn.textContent = original;
      compareSelectedBtn.disabled = false;
    }
  });

  document.getElementById('newChatBtn').addEventListener('click', () => {
    sessionId = newSessionId();
    localStorage.setItem(SESSION_KEY, sessionId);
    switchView('chat');
    resetChat(true);
    input.focus();
    showToast('已开始新对话');
  });

  document.getElementById('goFavoritesBtn').addEventListener('click', () => switchView('favorites'));
}

function showAuthError(message) {
  authError.textContent = message;
  authError.hidden = false;
}

function setAuthMode(mode) {
  authMode = mode;
  authTabs.querySelectorAll('.auth-tab').forEach((tab) => {
    tab.classList.toggle('active', tab.dataset.mode === mode);
  });
  confirmField.hidden = mode !== 'register';
  authSubmit.textContent = mode === 'register' ? '注册并登录' : '登录';
  authPass.autocomplete = mode === 'register' ? 'new-password' : 'current-password';
  authError.hidden = true;
}

function showAuth(mode = 'login') {
  currentUser = null;
  appRoot.hidden = true;
  userBox.hidden = true;
  authGate.hidden = false;
  setAuthMode(mode);
  document.body.style.overflow = 'hidden';
  authUser.focus();
}

function startApp() {
  authGate.hidden = true;
  appRoot.hidden = false;
  userBox.hidden = false;
  userName.textContent = currentUser.username;
  document.body.style.overflow = '';
  checkStatus();
  input.focus();
}

async function submitAuth(event) {
  event.preventDefault();
  const username = authUser.value.trim();
  const password = authPass.value;
  authError.hidden = true;

  if (!/^[A-Za-z0-9_\u4e00-\u9fa5]{3,20}$/.test(username)) {
    showAuthError('用户名需为 3–20 位字母、数字、下划线或中文');
    return;
  }
  if (password.length < 8) {
    showAuthError('密码至少 8 位');
    return;
  }
  if (authMode === 'register' && password !== authPass2.value) {
    showAuthError('两次输入的密码不一致');
    return;
  }

  authSubmit.disabled = true;
  try {
    const data = await api(`/api/auth/${authMode}`, { method: 'POST', body: { username, password } });
    currentUser = data.user;
    sessionId = newSessionId();
    localStorage.setItem(SESSION_KEY, sessionId);
    authPass.value = '';
    authPass2.value = '';
    resetChat(true);
    switchView('chat');
    startApp();
    showToast(authMode === 'register' ? '注册成功，已自动登录' : `欢迎回来，${currentUser.username}`);
  } catch (error) {
    showAuthError(error.message);
  } finally {
    authSubmit.disabled = false;
  }
}

async function checkAuth() {
  try {
    const data = await api('/api/auth/me');
    currentUser = data.user;
    startApp();
  } catch {
    showAuth('login');
  }
}

async function logout() {
  try {
    await api('/api/auth/logout', { method: 'POST' });
  } catch {
    /* 忽略退出失败，前端仍回到登录页 */
  }
  currentUser = null;
  sessionId = newSessionId();
  localStorage.setItem(SESSION_KEY, sessionId);
  favorites = [];
  selectedFavoriteIds.clear();
  historyItems = [];
  comparisons = [];
  resetChat(true);
  switchView('chat');
  showAuth('login');
  showToast('已退出登录');
}

function initExamples() {
  const container = document.getElementById('heroChips');
  if (!container) return;
  for (const example of EXAMPLES) {
    const button = el('button', 'chip', example);
    button.type = 'button';
    button.addEventListener('click', () => {
      input.value = example;
      autoGrow();
      input.focus();
    });
    container.append(button);
  }
}

async function checkStatus() {
  try {
    const data = await api('/api/status');
    if (data.aiReady) {
      aiStatus.classList.add('ready');
      statusText.textContent = 'DeepSeek 已连接';
      aiStatus.title = `模型：${data.model} · 商品库：${data.catalogSize} 件`;
    } else {
      statusText.textContent = '规则模式';
      aiStatus.title = '未配置 DeepSeek API Key，当前使用规则筛选';
    }
  } catch {
    statusText.textContent = '服务未连接';
    aiStatus.title = '无法连接后端服务';
  }
}

bindEvents();
initExamples();
checkAuth();
