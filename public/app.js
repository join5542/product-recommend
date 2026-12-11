const sessionId = (() => {
  const key = 'xuanwu-session';
  let id = localStorage.getItem(key);
  if (!id) {
    id = crypto.randomUUID
      ? crypto.randomUUID()
      : `${Date.now()}-${Math.random().toString(16).slice(2)}`;
    localStorage.setItem(key, id);
  }
  return id;
})();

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

const EXAMPLES = [
  '500 元以内、通勤用的降噪耳机',
  '1000 元内、适合家用的空气炸锅',
  '送长辈的礼物，300 元以内',
  '办公室零食，健康一点的',
];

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

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text != null) node.textContent = text;
  return node;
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

function scrollBottom() {
  chat.scrollTo({ top: chat.scrollHeight, behavior: 'smooth' });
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
      await fetch('/api/feedback', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ sessionId, productId: item.id, link: item.link, type }),
      });
      button.classList.add('active');
      showToast(successText);
    } catch {
      button.disabled = false;
      showToast('反馈提交失败，请稍后再试');
    }
  });
}

function buildCard(item) {
  const card = el('article', 'card');

  const media = el('div', `card-media ${CAT_CLASS[item.category] || ''}`);
  media.append(el('span', 'glyph', GLYPH[item.category] || item.platform.slice(0, 1)));
  const badges = el('div', 'badges');
  badges.append(el('span', 'pill', item.platform));
  if (item.affiliate) badges.append(el('span', 'pill ad', '广告'));
  media.append(badges);
  card.append(media);

  const body = el('div', 'card-body');
  body.append(el('h3', 'card-title', item.name));

  const priceRow = el('div', 'price-row');
  const price = el('div', 'price');
  price.append(el('small', '', '¥'), document.createTextNode(String(item.price)));
  priceRow.append(price, el('span', 'updated', `价格更新于 ${item.updatedText}`));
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

  const actions = el('div', 'card-actions');
  const buy = el('button', 'btn primary buy', '去购买');
  buy.type = 'button';
  buy.addEventListener('click', () => openModal(item));

  const useful = el('button', 'btn mini', '有用');
  useful.type = 'button';
  bindFeedback(useful, item, 'useful', '已记录：这条推荐有帮助');

  const useless = el('button', 'btn mini', '没用');
  useless.type = 'button';
  bindFeedback(useless, item, 'useless', '已记录：会减少类似推荐');

  const broken = el('button', 'btn mini', '链接失效');
  broken.type = 'button';
  bindFeedback(broken, item, 'link_broken', '已上报链接问题，我们会尽快核实');

  actions.append(buy, useful, useless, broken);
  body.append(actions);
  card.append(body);

  return card;
}

function buildResults(data) {
  const wrapper = el('div', 'results');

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
    const res = await fetch('/api/recommend', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sessionId, message: text }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.message || '请求失败，请稍后重试');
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

function openModal(item) {
  pendingLink = item.link;
  modalPlatform.textContent = item.platform;
  modalDomain.textContent = item.domain || '—';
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
    const res = await fetch('/api/status');
    const data = await res.json();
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
checkStatus();
input.focus();
