// Turso cloud database — persistent storage that survives Render's ephemeral disk.
// Used for traffic logs (pageviews). Falls back gracefully when not configured.
const { createClient } = require("@libsql/client");

const TURSO_URL = process.env.TURSO_URL;
const TURSO_TOKEN = process.env.TURSO_AUTH_TOKEN;

let client = null;
if (TURSO_URL && TURSO_TOKEN) {
  try {
    client = createClient({ url: TURSO_URL, authToken: TURSO_TOKEN });
  } catch (e) {
    console.error("Turso client init failed:", e.message);
    client = null;
  }
}

const enabled = () => !!client;

async function init() {
  if (!client) return;
  await client.execute(`
    CREATE TABLE IF NOT EXISTS pageviews (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      path TEXT NOT NULL,
      day TEXT NOT NULL,
      visitor_hash TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    )
  `);
  await client.execute(`CREATE INDEX IF NOT EXISTS idx_pageviews_day ON pageviews(day)`);
  await client.execute(`CREATE INDEX IF NOT EXISTS idx_pageviews_path_day ON pageviews(path, day)`);
  await client.execute(`
    CREATE TABLE IF NOT EXISTS game_events (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      event TEXT NOT NULL,
      day TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    )
  `);
  await client.execute(`CREATE INDEX IF NOT EXISTS idx_game_events_event_day ON game_events(event, day)`);
}

// Anonymous Lost Harbor play counter: event name + day only. No IDs, no IPs stored.
const GAME_EVENTS = new Set([
  "game_start", "tutorial_done", "chapter_1", "chapter_2", "chapter_3",
  "chapter_4", "chapter_5", "chapter_6", "lighthouse_lit", "bell_rung",
  "island_25", "island_50", "island_75", "island_100"
]);

function trackGameEvent(event) {
  if (!client || !GAME_EVENTS.has(event)) return;
  const day = new Date().toISOString().slice(0, 10);
  client.execute({
    sql: "INSERT INTO game_events (event, day) VALUES (?, ?)",
    args: [event, day]
  }).catch(() => {});
}

async function getGameStats() {
  if (!client) return null;
  const totals = await client.execute(`
    SELECT event, COUNT(*) AS count FROM game_events GROUP BY event ORDER BY count DESC
  `);
  const byDay = await client.execute(`
    SELECT day, COUNT(*) AS plays FROM game_events
    WHERE event = 'game_start' GROUP BY day ORDER BY day DESC LIMIT 30
  `);
  return { totals: totals.rows, plays_by_day: byDay.rows };
}

// Fire-and-forget: never block a request on analytics.
function trackPageview(path, day, visitorHash) {
  if (!client) return;
  client.execute({
    sql: "INSERT INTO pageviews (path, day, visitor_hash) VALUES (?, ?, ?)",
    args: [path, day, visitorHash]
  }).catch(() => {});
}

async function getTraffic() {
  if (!client) return null;
  const days = await client.execute(`
    SELECT day, COUNT(*) AS views, COUNT(DISTINCT visitor_hash) AS visitors
    FROM pageviews GROUP BY day ORDER BY day DESC LIMIT 30
  `);
  const pages = await client.execute(`
    SELECT path, COUNT(*) AS views, COUNT(DISTINCT visitor_hash) AS visitors
    FROM pageviews WHERE day >= date('now', '-30 days')
    GROUP BY path ORDER BY views DESC LIMIT 20
  `);
  const totals = await client.execute(`
    SELECT COUNT(*) AS views, COUNT(DISTINCT day || visitor_hash) AS visitors
    FROM pageviews WHERE day >= date('now', '-30 days')
  `);
  return {
    days: days.rows,
    pages: pages.rows,
    totals: totals.rows[0] || { views: 0, visitors: 0 }
  };
}

module.exports = { enabled, init, trackPageview, getTraffic, trackGameEvent, getGameStats };
