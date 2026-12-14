import fs from 'node:fs';
import path from 'node:path';
import { ROOT } from './env.js';

const raw = JSON.parse(fs.readFileSync(path.join(ROOT, 'data', 'catalog.json'), 'utf8'));

const now = Date.now();

const SUBCATEGORY_KEYWORDS = [
  ['洗衣凝珠', '洗衣凝珠'],
  ['扫地机器人', '扫地机器人'],
  ['空气炸锅', '空气炸锅'],
  ['电动牙刷', '电动牙刷'],
  ['挂耳咖啡', '挂耳咖啡'],
  ['跑步鞋', '跑步鞋'],
  ['电热水壶', '电热水壶'],
  ['瑜伽垫', '瑜伽垫'],
  ['保温杯', '保温杯'],
  ['收纳箱', '收纳箱'],
  ['榨汁杯', '榨汁杯'],
  ['显示器', '显示器'],
  ['充电器', '充电器'],
  ['洗面奶', '洁面'],
  ['热水壶', '电热水壶'],
  ['燕麦', '燕麦片'],
  ['坚果', '坚果'],
  ['咖啡', '挂耳咖啡'],
  ['跑鞋', '跑步鞋'],
  ['键盘', '键盘'],
  ['鼠标', '鼠标'],
  ['塔扇', '塔扇'],
  ['风扇', '塔扇'],
  ['洁面', '洁面'],
  ['精华', '精华'],
  ['面霜', '面霜'],
  ['防晒', '防晒'],
  ['洗衣', '洗衣凝珠'],
  ['收纳', '收纳箱'],
  ['杯子', '保温杯'],
  ['跳绳', '跳绳'],
  ['耳机', '耳机'],
  ['手机', '手机'],
  ['平板', '平板'],
  ['音箱', '音箱'],
  ['充电宝', '充电宝'],
  ['智能手表', '智能手表'],
  ['电饭煲', '电饭煲'],
  ['微波炉', '微波炉'],
  ['空气净化器', '空气净化器'],
  ['净化器', '空气净化器'],
  ['加湿器', '加湿器'],
  ['吸尘器', '吸尘器'],
  ['电热毯', '电热毯'],
  ['洗发水', '洗发水'],
  ['身体乳', '身体乳'],
  ['面膜', '面膜'],
  ['吹风机', '吹风机'],
  ['剃须刀', '电动剃须刀'],
  ['牛奶', '牛奶'],
  ['巧克力', '巧克力'],
  ['饼干', '饼干'],
  ['茶叶', '茶叶'],
  ['篮球', '篮球'],
  ['羽毛球拍', '羽毛球拍'],
  ['泳镜', '泳镜'],
  ['哑铃', '哑铃'],
  ['背包', '背包'],
  ['行李箱', '行李箱'],
  ['炒锅', '炒锅'],
  ['四件套', '四件套'],
].sort((a, b) => b[0].length - a[0].length);

export function detectSubcategory(text) {
  if (!text || typeof text !== 'string') return null;
  const hit = SUBCATEGORY_KEYWORDS.find(([keyword]) => text.includes(keyword));
  return hit ? hit[1] : null;
}

export const CATALOG = raw.map((item) => ({
  ...item,
  subcategory: detectSubcategory(item.name),
  updatedAt: now - (item.updatedHoursAgo ?? 0) * 3600 * 1000,
}));

export const CATEGORIES = [...new Set(CATALOG.map((i) => i.category))];
export const BRANDS = [...new Set(CATALOG.map((i) => i.brand))];

export const PRICE_FRESH_HOURS = 24;

export function isFresh(item) {
  return (Date.now() - item.updatedAt) / 3600 / 1000 <= PRICE_FRESH_HOURS;
}

export function timeAgo(ts) {
  const hours = Math.floor((Date.now() - ts) / 3600 / 1000);
  if (hours < 1) return '刚刚';
  if (hours < 24) return `${hours} 小时前`;
  return `${Math.floor(hours / 24)} 天前`;
}

export function domainOf(url) {
  try {
    return new URL(url).hostname;
  } catch {
    return '';
  }
}

export function toCard(item) {
  return {
    id: item.id,
    name: item.name,
    brand: item.brand,
    category: item.category,
    platform: item.platform,
    price: item.price,
    params: item.params,
    tags: item.tags,
    reason: item.reason || '',
    suitableFor: item.suitableFor || '',
    tradeoff: item.tradeoff || '',
    link: item.link,
    domain: domainOf(item.link),
    affiliate: Boolean(item.affiliate),
    web: Boolean(item.web),
    links: item.links || null,
    updatedText: timeAgo(item.updatedAt),
  };
}
