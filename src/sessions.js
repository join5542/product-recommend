const sessions = new Map();
const SESSION_TTL = 2 * 3600 * 1000;

export function getSession(id) {
  const now = Date.now();
  let session = sessions.get(id);
  if (!session) {
    session = {
      id,
      conditions: {},
      excluded: new Set(),
      lastItems: [],
      turns: [],
      createdAt: now,
      updatedAt: now,
    };
    sessions.set(id, session);
  }
  session.updatedAt = now;
  return session;
}

setInterval(() => {
  const now = Date.now();
  for (const [key, value] of sessions) {
    if (now - value.updatedAt > SESSION_TTL) sessions.delete(key);
  }
}, 10 * 60 * 1000).unref();

export const invalidLinks = new Set();
const linkReports = new Map();

export function reportFeedback({ sessionId, productId, link, type }) {
  if (type !== 'link_broken' || !link) return {};
  const reporters = linkReports.get(link) || new Set();
  reporters.add(`${sessionId}:${productId}`);
  linkReports.set(link, reporters);
  if (reporters.size >= 3) invalidLinks.add(link);
  return { reports: reporters.size, invalidated: invalidLinks.has(link) };
}
