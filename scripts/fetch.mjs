// fetch.mjs — 梯子榜单独立版：每周/手动抓取 13 个来源榜单，更新 data.json
// Node 20+，零 npm 依赖（只用全局 fetch + 正则解析）。
// 原则：抓不到、解析不了的来源只记录状态、保留旧数据，绝不编数字。
// 退出码：至少 1 个来源成功解析返回 0；全部失败返回 1。
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DATA_PATH = path.join(ROOT, 'data.json');
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const nowIso = () => new Date().toISOString();

// ---------- 小工具 ----------
function decodeEntities(s) {
  return s
    .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)))
    .replace(/&#x([0-9a-fA-F]+);/g, (_, n) => String.fromCharCode(parseInt(n, 16)))
    .replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'");
}
function stripTags(s) {
  return decodeEntities(s.replace(/<[^>]*>/g, ' ')).replace(/\s+/g, ' ').trim();
}
// 提取页面里所有 <table>：返回 [{ headers: string[], rows: string[][], rawRows: string[][] }]
// rows 是去标签后的文本；rawRows 是单元格原始 HTML（用于从链接里取品牌名）
function extractTables(html) {
  const out = [];
  for (const m of html.matchAll(/<table[\s\S]*?<\/table>/gi)) {
    const tableHtml = m[0];
    const trs = [...tableHtml.matchAll(/<tr[\s\S]*?<\/tr>/gi)].map((x) => x[0]);
    if (trs.length < 2) continue;
    const cellsOf = (tr) => [...tr.matchAll(/<t[dh][^>]*>([\s\S]*?)<\/t[dh]>/gi)].map((c) => c[1]);
    const headers = cellsOf(trs[0]).map(stripTags);
    const rawRows = trs.slice(1).map(cellsOf);
    const rows = rawRows.map((r) => r.map(stripTags)).filter((r) => r.length >= 2 && r.some((c) => c));
    const rawFiltered = rawRows.filter((r) => r.length >= 2 && r.map(stripTags).some((c) => c));
    out.push({ headers, rows, rawRows: rawFiltered });
  }
  return out;
}
function colIndex(headers, keywords) {
  for (let i = 0; i < headers.length; i++) {
    if (keywords.some((k) => headers[i].includes(k))) return i;
  }
  return -1;
}
function cleanName(name) {
  return stripTags(name)
    .replace(/(主推推荐|主推|置顶|推荐|\(主推\)|（主推）)$/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}
function parseScore(text) {
  if (!text) return null;
  const m = text.replace(/,/g, '').match(/(\d+(?:\.\d+)?)/);
  if (!m) return null;
  const v = parseFloat(m[1]);
  return v >= 0 && v <= 100 ? v : null;
}
function parsePrice(text) {
  // 只认“月付价”：¥25/月 150GB、¥17/月 月付、¥75 / 月、月付¥19
  if (!text) return null;
  const money = text.match(/¥\s*(\d+(?:\.\d+)?)/);
  const gb = text.match(/(\d+(?:\.\d+)?)\s*GB/i);
  if (!money) return null;
  return { priceCny: parseFloat(money[1]), trafficGb: gb ? parseFloat(gb[1]) : null };
}
async function fetchHtml(url) {
  const res = await fetch(url, {
    headers: { 'User-Agent': UA, Accept: 'text/html,application/xhtml+xml' },
    redirect: 'follow',
    signal: AbortSignal.timeout(25000),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return await res.text();
}

// ---------- 通用表格解析 ----------
// cfg: { nameKeys, scoreKeys, priceKeys, rankKeys, cap, rankFromRow(bool), note: (row, idx) => string }
function parseRankingTable(html, cfg) {
  const tables = extractTables(html);
  let best = null;
  for (const t of tables) {
    const nameCol = colIndex(t.headers, cfg.nameKeys);
    const scoreCol = cfg.scoreKeys ? colIndex(t.headers, cfg.scoreKeys) : -1;
    if (nameCol < 0) continue;
    if (cfg.scoreKeys && scoreCol < 0) continue;
    const priceCol = cfg.priceKeys ? colIndex(t.headers, cfg.priceKeys) : -1;
    const rankCol = cfg.rankKeys ? colIndex(t.headers, cfg.rankKeys) : -1;
    const entries = [];
    for (let i = 0; i < t.rows.length && entries.length < cfg.cap; i++) {
      const row = t.rows[i];
      // 品牌名优先取单元格里第一个链接的文字（有的站把简介也塞在同一格里）
      const rawNameCell = (t.rawRows[i] && t.rawRows[i][nameCol]) || '';
      const linkName = (rawNameCell.match(/<a[^>]*>([\s\S]*?)<\/a>/i) || [])[1];
      const name = cleanName(linkName ? stripTags(linkName) : (row[nameCol] || ''));
      if (!name || name.length > 30) continue;
      let rank = cfg.rankFromRow ? i + 1 : null;
      if (rankCol >= 0) {
        const rm = (row[rankCol] || '').match(/(\d+)/);
        if (rm) rank = parseInt(rm[1], 10);
      }
      if (rank == null) rank = entries.length + 1;
      const score = scoreCol >= 0 ? parseScore(row[scoreCol]) : null;
      const priceText = priceCol >= 0 ? (row[priceCol] || '') : '';
      const note = cfg.note ? cfg.note(row, { nameCol, scoreCol, priceCol, rankCol }) : priceText;
      entries.push({ name, rank, score, note: stripTags(note || '').slice(0, 120), priceText: stripTags(priceText) });
    }
    // 同一页可能有多张相似表（比如分榜小表和总表），取条目最多的那张
    if (entries.length >= 3 && (!best || entries.length > best.length)) best = entries;
  }
  return best;
}

// ---------- 各站解析 ----------
// 机场X：表头 排名/品牌/评分/价格
function parseJichangx(html) {
  return parseRankingTable(html, {
    nameKeys: ['品牌'], scoreKeys: ['评分'], priceKeys: ['价格'], rankKeys: ['排名'], cap: 8,
    note: (r, c) => `${r[4] || ''}；${r[c.priceCol] || ''}`,
  });
}
// 机场通天梯榜：主表 76 行，取前 12
function parseJichangt(html) {
  return parseRankingTable(html, {
    nameKeys: ['机场品牌'], scoreKeys: ['综合评分'], priceKeys: ['最低价格'], rankKeys: ['#'], cap: 12,
    note: (r, c) => `${r[2] || ''}；${r[c.priceCol] || ''} ${r[5] || ''}`,
  });
}
// 机场推荐 76 家：主表 77 行，取前 10
function parseJichangl(html) {
  return parseRankingTable(html, {
    nameKeys: ['机场'], scoreKeys: ['评分'], priceKeys: ['月付起'], rankKeys: ['#'], cap: 10,
    note: (r, c) => `${r[3] || ''}；月付起 ${r[c.priceCol] || ''} ${r[5] || ''}`,
  });
}
// 机场推荐 111 家：主表 112 行，取前 10
function parseJichangk(html) {
  return parseRankingTable(html, {
    nameKeys: ['机场'], scoreKeys: ['资料分'], priceKeys: ['月付起步'], rankKeys: ['#'], cap: 10,
    note: (r, c) => `${r[c.priceCol] || ''}；${r[6] || ''}`,
  });
}
// 月付机场推荐榜：指数表，取全部 12 行
function parseYuefu(html) {
  return parseRankingTable(html, {
    nameKeys: ['机场'], scoreKeys: ['指数'], priceKeys: ['入门价'], rankKeys: ['#'], cap: 12,
    note: (r, c) => `${r[c.priceCol] || ''} ${r[4] || ''}；${r[6] || ''}`,
  });
}
// Clash机场排行榜：综合分表，取 29 行
function parseClash(html) {
  return parseRankingTable(html, {
    nameKeys: ['机场'], scoreKeys: ['综合分'], priceKeys: ['折合月价'], rankKeys: ['排名'], cap: 29,
    note: (r, c) => `${r[4] || ''}；折合 ${r[c.priceCol] || ''}/月 ${r[3] || ''}`,
  });
}
// GateRank：分数 0-100，取 20 行
function parseGaterank(html) {
  return parseRankingTable(html, {
    nameKeys: ['机场'], scoreKeys: ['分数'], priceKeys: ['月付'], rankKeys: ['排名'], cap: 20,
    note: (r, c) => `月付 ${r[c.priceCol] || ''}；观察 ${String(r[5] || '').split('·')[0].trim()}；${r[2] || ''}`,
  });
}
// 高端机场榜：登机口是编号不是名次，用行号作名次，取 13 行
function parseHaojichang(html) {
  return parseRankingTable(html, {
    nameKeys: ['机场'], scoreKeys: ['综合评分'], priceKeys: ['入门价'], rankKeys: null, cap: 13, rankFromRow: true,
    note: (r, c) => `${r[2] || ''}；${r[c.priceCol] || ''} ${r[4] || ''}`,
  });
}
// 翻墙岛横评：第一张表是产品线打勾表，无分数；note 由打勾的类别 + 档数/起步价组成
function parseFanqiangdao(html) {
  const tables = extractTables(html);
  for (const t of tables) {
    if (!t.headers.some((h) => h.includes('住宅/原生IP'))) continue;
    const cats = ['住宅/原生IP', '独享带宽', '不限时包', '大流量月付', '低价入门', '多设备'];
    const entries = [];
    for (let i = 0; i < t.rows.length && entries.length < 19; i++) {
      const row = t.rows[i];
      const name = cleanName(row[0] || '');
      if (!name || name.length > 30) continue;
      const hit = [];
      for (let k = 0; k < cats.length; k++) {
        const col = colIndex(t.headers, [cats[k]]);
        if (col >= 0 && (row[col] || '').includes('✓')) hit.push(cats[k].replace('大流量月付', '大流量月付≥1TB').replace('低价入门', '低价入门'));
      }
      const last = row[row.length - 1] || '';
      entries.push({ name, rank: entries.length + 1, score: null, note: `${hit.join('+') || '—'}；${last}`.slice(0, 120), priceText: last });
    }
    if (entries.length >= 3) return entries;
  }
  return null;
}
// 住宅/家宽指南：品牌表，无分数
function parseAirporttuijian(html) {
  return parseRankingTable(html, {
    nameKeys: ['品牌名称'], scoreKeys: null, priceKeys: ['官方起步套餐'], rankKeys: null, cap: 12, rankFromRow: true,
    note: (r, c) => `${r[1] || ''}；${r[c.priceCol] || ''}；${r[5] || ''}`,
  });
}
// 魔法上网指南：索引页只列评测链接；少于 12 个就视为解析不完整，保留旧数据
function parseMofa(html) {
  const slugs = [...new Set([...html.matchAll(/\/guide\/review-([a-z0-9-]+)/g)].map((m) => m[1]))];
  if (slugs.length < 12) return { incomplete: true, count: slugs.length };
  return slugs.slice(0, 16).map((s, i) => ({ name: s, rank: i + 1, score: null, note: '证据等级：见该站评测页（本站不打分）', priceText: '' }));
}
// 机长CN：只试抓，失败即记录（该站 2026-12-04 起显示域名待售页）
async function parseJichangcn(html) {
  const text = stripTags(html);
  if (/域名待售|domain for sale|出售/i.test(text.slice(0, 400))) return { forSale: true };
  if (!/机场/.test(text)) return { parked: true }; // 停放页：全文无“机场”二字
  return parseRankingTable(html, {
    nameKeys: ['机场'], scoreKeys: ['评分'], priceKeys: ['价格'], rankKeys: ['排名'], cap: 15,
    note: (r, c) => r[c.priceCol] || '',
  });
}

// ---------- 名称 → 供应商映射 ----------
const ALIAS = {
  'Nexitally': 'Nexitally（奶昔）', 'Nexitally 奶昔': 'Nexitally（奶昔）',
  '暮光加速': '暮光网络', '暮光': '暮光网络',
  '微风': '微风网络',
  '无忧': '无忧链接',
  '灵猫': '灵猫网络',
  'Now加速·家宽机场': 'Now 加速', 'Now加速': 'Now 加速',
  '仙路湾': '仙路湾',
};

// 名称规范化：去空格/分隔符后比较，避免「Now 加速 / Now加速」这类同名异写被当成两家
function nameKey(name) {
  return String(name || '').toLowerCase().replace(/[\s·・\-_]/g, '');
}
// 供应商去重：规范化名称相同视为同一家，保留字段更全的一条，合并标签与上榜记录
function dedupeProviders(providers) {
  const byKeyMap = new Map();
  const removed = [];
  const richness = (p) => Object.values(p).filter((v) => v != null && v !== '' && !(Array.isArray(v) && !v.length)).length
    + (p.allAppearances || []).length + (p.listAppearances || []).length;
  for (const p of providers) {
    const key = nameKey(ALIAS[p.name] || p.name);
    const prev = byKeyMap.get(key);
    if (!prev) { byKeyMap.set(key, p); continue; }
    const keep = richness(p) > richness(prev) ? p : prev;
    const drop = keep === p ? prev : p;
    keep.tags = [...new Set([...(keep.tags || []), ...(drop.tags || [])])];
    for (const field of ['allAppearances', 'listAppearances']) {
      const seen = new Set((keep[field] || []).map((a) => `${a.sourceName}#${a.rank}`));
      for (const a of drop[field] || []) if (!seen.has(`${a.sourceName}#${a.rank}`)) (keep[field] ||= []).push(a);
    }
    byKeyMap.set(key, keep);
    removed.push(drop.name);
  }
  return { providers: [...byKeyMap.values()], removed };
}

// 综合分重算（文档化近似公式；输入缺失则保留旧分）：
//   综合分 = 上榜分(50) + 运营分(15) + 性价比分(15) + 安全分(20)
//   上榜分 = 50 * min(1, Σmax(0, 11-名次) / 40)，只算 4 个打分主榜（机场X/机场通/76家/111家）
//   运营分 = 15 * min(1, 运营年数 / 6)
//   性价比分 = 15 * clamp((0.25 - 每GB单价) / 0.15, 0, 1)
//   安全分 = safetyScore（0-20）
function recomputeComposite(provider) {
  if (provider.yearsActive == null || provider.safetyScore == null || provider.perGb == null) return null;
  const apps = provider.listAppearances || [];
  if (!apps.length) return null;
  let pts = 0;
  for (const a of apps) pts += Math.max(0, 11 - a.rank);
  const listScore = 50 * Math.min(1, pts / 40);
  const yearsScore = 15 * Math.min(1, provider.yearsActive / 6);
  const valueScore = 15 * Math.min(1, Math.max(0, (0.25 - provider.perGb) / 0.15));
  return Math.round((listScore + yearsScore + valueScore + provider.safetyScore) * 10) / 10;
}

const SOURCES = [
  { key: 'jichangx', url: 'https://jichangx.co/airport/', parse: parseJichangx, priceOk: true },
  { key: 'jichangt', url: 'https://jichangt.world/ranking/', parse: parseJichangt, priceOk: false },
  { key: 'jichangl', url: 'https://jichangl.world/', parse: parseJichangl, priceOk: false },
  { key: 'jichangk', url: 'https://jichangk.com/', parse: parseJichangk, priceOk: true },
  { key: 'fanqiangdao', url: 'https://fanqiangdao.com/post/airport-product-line-substitution-review-2026/', parse: parseFanqiangdao, priceOk: false },
  { key: 'haojichang', url: 'https://www.haojichang.top/tuijian/gaoduan/', parse: parseHaojichang, priceOk: false },
  { key: 'kuajintong', url: 'https://link.kuajintong.com/posts/page/3/', parse: null, priceOk: false }, // 特殊处理：读仙路湾评测页
  { key: 'airporttuijian', url: 'https://www.airporttuijian.com/wiki/residential-airport-guide/', parse: parseAirporttuijian, priceOk: false },
  { key: 'yuefu', url: 'https://jichangz.world/recommend/monthly/', parse: parseYuefu, priceOk: false },
  { key: 'clashjichang', url: 'https://clashjichang.com.cn/jichang-paihangbang/', parse: parseClash, priceOk: false },
  { key: 'mofa', url: 'https://mofa.gg/guide/airports-index', parse: parseMofa, priceOk: false },
  { key: 'gaterank', url: 'https://gate-rank.com/rankings/all', parse: parseGaterank, priceOk: false },
  { key: 'jichangcn', url: 'https://jichangcn.cc/', parse: parseJichangcn, priceOk: false },
];
const SCORED_MAINS = ['jichangx', 'jichangt', 'jichangl', 'jichangk']; // 计入综合分的 4 个打分主榜

async function main() {
  const data = JSON.parse(readFileSync(DATA_PATH, 'utf8'));
  const deduped = dedupeProviders(data.providers);
  data.providers = deduped.providers;
  const byKey = new Map(data.sourceRankings.map((s) => [s.sourceKey, s]));
  const byName = new Map(data.providers.map((p) => [p.name, p]));
  const byNorm = new Map(data.providers.map((p) => [nameKey(p.name), p]));
  const findProvider = (name) => byName.get(ALIAS[name] || name) || byNorm.get(nameKey(ALIAS[name] || name));
  const results = [];
  let okCount = 0;
  const priceChanges = [];
  const noticedNew = [];

  for (const src of SOURCES) {
    const rec = byKey.get(src.key);
    if (!rec) { results.push(`${src.key}：配置中无此来源，跳过`); continue; }
    try {
      const html = await fetchHtml(src.url);
      // ---- 跨进通：不解析列表页，改为读仙路湾评测页更新仙路湾一条 ----
      if (src.key === 'kuajintong') {
        try {
          const review = await fetchHtml('https://tools.kuajintong.com/airports/reviews/xianluwan/');
          const text = stripTags(review);
          const m = text.match(/¥\s*10\s*\/\s*50\s*G/i);
          const p = byName.get('仙路湾');
          if (m && p) {
            const before = p.priceCny;
            p.priceCny = 10; p.trafficGb = 50; p.perGb = 0.2;
            if (before !== 10) priceChanges.push(`仙路湾 月付价 ${before}→10（跨进通评测页）`);
          }
          rec.status = { ok: true, lastChecked: nowIso(), note: '仙路湾评测页已读，仙路湾一条已按评测页核对' };
          okCount++;
          results.push('kuajintong：评测页已读，仙路湾一条已核对');
        } catch (e) {
          rec.status = { ok: false, lastChecked: nowIso(), note: `仙路湾评测页读取失败：${String(e).slice(0, 80)}，旧数据保留` };
          results.push(`kuajintong：评测页失败（${String(e).slice(0, 60)}），旧数据保留`);
        }
        await sleep(1500);
        continue;
      }
      const parsed = await src.parse(html);
      if (parsed && parsed.forSale) {
        rec.status = { ok: false, lastChecked: nowIso(), note: '该站显示域名待售页，无榜单数据，已跳过，旧数据保留' };
        results.push('jichangcn：域名待售页，跳过，旧数据保留');
        await sleep(1500);
        continue;
      }
      if (parsed && parsed.parked) {
        rec.status = { ok: false, lastChecked: nowIso(), note: '该站返回停放页，全文无榜单内容，已跳过，旧数据保留' };
        results.push('jichangcn：停放页、无榜单内容，跳过，旧数据保留');
        await sleep(1500);
        continue;
      }
      if (parsed && parsed.incomplete) {
        rec.status = { ok: false, lastChecked: nowIso(), note: `索引页仅列出 ${parsed.count} 个评测链接，少于已收录数，解析不完整，未写回，旧数据保留` };
        results.push(`mofa：仅读到 ${parsed.count} 个评测链接，解析不完整，未写回`);
        await sleep(1500);
        continue;
      }
      if (!parsed || parsed.length < 3) {
        rec.status = { ok: false, lastChecked: nowIso(), note: '页面结构变化，未能解析出榜单，旧数据保留' };
        results.push(`${src.key}：未能解析，旧数据保留`);
        await sleep(1500);
        continue;
      }
      // 写回该来源的 entries（只保留解析到的条目）
      rec.entries = parsed.map((e) => ({ name: e.name, rank: e.rank, score: e.score, note: e.note }));
      rec.status = { ok: true, lastChecked: nowIso(), note: `本次刷新读到 ${parsed.length} 条` };
      okCount++;
      results.push(`${src.key}：读到 ${parsed.length} 条`);
      // 价格更新（只认“月付价”：价格格里要有“月”、要有流量 GB、且不能是年付折算；
      // 只从机场X、机场推荐 111 家两站取主打档价；多站不一致时以后跑的站为准，并在日志留痕）
      if (src.priceOk) {
        for (const e of parsed) {
          const pname = ALIAS[e.name] || e.name;
          const p = findProvider(e.name);
          if (!p) { noticedNew.push(`${e.name}（${rec.sourceName} #${e.rank}，未收录）`); continue; }
          const priceText = e.priceText || '';
          const pr = parsePrice(priceText);
          if (pr && pr.trafficGb && /月/.test(priceText) && !/年付/.test(priceText) && pr.priceCny > 0 && pr.priceCny < 500) {
            if (p.priceCny !== pr.priceCny || p.trafficGb !== pr.trafficGb) {
              priceChanges.push(`${p.name} 月付价 ${p.priceCny}→${pr.priceCny} / ${pr.trafficGb}GB（${rec.sourceName}）`);
              p.priceCny = pr.priceCny;
              p.trafficGb = pr.trafficGb;
              p.perGb = Math.round((pr.priceCny / pr.trafficGb) * 100) / 100;
            }
          }
        }
      } else {
        for (const e of parsed) {
          const pname = ALIAS[e.name] || e.name;
          if (!findProvider(e.name)) noticedNew.push(`${e.name}（${rec.sourceName} #${e.rank}，未收录）`);
        }
      }
    } catch (e) {
      rec.status = { ok: false, lastChecked: nowIso(), note: `抓取失败：${String(e).slice(0, 100)}，旧数据保留` };
      results.push(`${src.key}：抓取失败（${String(e).slice(0, 80)}），旧数据保留`);
    }
    await sleep(1500);
  }

  // ---- 重建 appearances + 重算综合分 ----
  const entryMap = new Map(); // sourceKey -> Map(name -> entry)
  for (const s of data.sourceRankings) {
    const m = new Map();
    for (const e of s.entries || []) m.set(nameKey(ALIAS[e.name] || e.name), e);
    entryMap.set(s.sourceKey, m);
  }
  let recomputed = 0, kept = 0;
  for (const p of data.providers) {
    const oldList = JSON.stringify(p.listAppearances || []);
    const oldAll = JSON.stringify(p.allAppearances || []);
    const list = [];
    for (const key of SCORED_MAINS) {
      const e = entryMap.get(key)?.get(nameKey(p.name));
      if (e) list.push({ rank: e.rank, score: e.score ?? null, sourceName: byKey.get(key).sourceName });
    }
    const all = [];
    for (const s of data.sourceRankings) {
      if (s.sourceKey === 'gaterank') continue; // GateRank 不计入综合分与统计（见“?”说明）
      const e = entryMap.get(s.sourceKey)?.get(nameKey(p.name));
      if (e) all.push({ rank: e.rank, score: e.score ?? null, sourceName: s.sourceName });
    }
    p.listAppearances = list;
    p.allAppearances = all;
    const changed = JSON.stringify(list) !== oldList || JSON.stringify(all) !== oldAll;
    if (!changed && !priceChanges.some((c) => c.startsWith(p.name + ' '))) { kept++; continue; }
    const next = recomputeComposite(p);
    if (next == null) { kept++; continue; }
    if (next !== p.compositeScore) {
      p.compositeScore = next;
      recomputed++;
    } else kept++;
  }

  // ---- 写回 ----
  const prevUpdatedAt = data.updatedAt;
  data.updatedAt = nowIso();
  const noteParts = [
    `本次刷新读到 ${okCount}/13 个来源`,
    priceChanges.length ? `价格更新 ${priceChanges.length} 处：${priceChanges.slice(0, 5).join('；')}${priceChanges.length > 5 ? '…' : ''}` : '无价格变动',
    `综合分重算 ${recomputed} 家、保留 ${kept} 家`,
  ];
  if (deduped.removed.length) noteParts.push(`去重合并 ${deduped.removed.length} 条重复供应商：${deduped.removed.join('、')}`);
  const failed = results.filter((r) => /失败|跳过|未写回|未能解析/.test(r));
  if (failed.length) noteParts.push(`未写回：${failed.join('；')}`);
  if (noticedNew.length) noteParts.push(`榜单中有但本站未收录的供应商（仅记录，未自动入库）：${[...new Set(noticedNew)].slice(0, 6).join('；')}`);
  const maxId = data.refreshLog.reduce((m, r) => Math.max(m, r.id || 0), 0);
  data.refreshLog.unshift({
    id: maxId + 1,
    createdAt: data.updatedAt,
    trigger: process.env.REFRESH_TRIGGER || 'manual',
    status: okCount > 0 ? 'success' : 'failed',
    note: noteParts.join('；'),
  });
  data.refreshLog = data.refreshLog.slice(0, 10);
  writeFileSync(DATA_PATH, JSON.stringify(data, null, 1) + '\n', 'utf8');
  console.log(`updatedAt: ${prevUpdatedAt} -> ${data.updatedAt}`);
  for (const r of results) console.log(' -', r);
  console.log('priceChanges:', priceChanges.length, '| recomputed:', recomputed, '| kept:', kept);
  if (okCount === 0) { console.error('全部来源抓取失败'); process.exit(1); }
}

main().catch((e) => { console.error(e); process.exit(1); });
