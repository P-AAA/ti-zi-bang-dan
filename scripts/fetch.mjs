// fetch.mjs — 梯子榜单：只用真实监测数据，推广推荐榜单一律不用（2026-12-14 用户要求）
// 数据源（均为持续监测/探测，非推荐文案）：
//  1. GateRank 全量榜 gate-rank.com/rankings/all + 各家详情页
//     监测 84 家：综合分、30天可用率、中位延迟、下载速率、失败率、健康记录、节点数、月付、Clash订阅支持。
//     局限：入驻商家付测试/数据采集费，停付可隐藏分数（无分者不入榜），站内有推广链接，监测口径未完全公开。
//  2. 机场监测 jichang.watch：每小时节点拨测（9 家），作交叉验证。局限：覆盖少，站内有广告位。
//  3. 跨进通机场状态监测：每周探测官网 HTTP/TLS/DNS（31 家），只作风险信号。局限：测官网不测节点，链接带归因标记。
//  4. 梯子实验室 tizilab.cc/api/status.json：每约30分钟海外检测点拨测28家官网/面板。局限：测面板不测节点，
//     海外检测点易被面板风控批量拦截（down≠跑路），与当前入榜19家暂无重叠，仅作交叉信号储备。
//  5. limbopro/Paolujichang 社区跑路反馈（GitHub Issues）：用户投稿异常/跑路信号。局限：单方反馈非确认，
//     只统计近180天提及条数作风险提示，不定性。仓库禁广告。
//  6. GreatFire Circumvention Central：用户众包实测（速度/延迟/稳定性中位数）。局限：自愿样本、名称混杂、
//     稳定性≠可用率，与入榜者重叠极少，仅在数据源说明中标注，未并入评分。
// 深挖结论（2026-12-14）：中文/GitHub/英文三方向共核40+候选，无第二个节点级持续拨测站；其余均为推广返佣/一次性测速，已排除。
// 硬筛：GateRank 有监测分 + 状态正常 + 支持 Clash 通用订阅（不用官方客户端）。无真实数据者不入榜。
// 抓不到就保留旧 data.json 并退出 1，绝不编数字。
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DATA_PATH = path.join(ROOT, 'data.json');
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const nowIso = () => new Date().toISOString();
const nameKey = (n) => String(n || '').toLowerCase().replace(/[\s·・\-_]/g, '');

async function fetchText(url) {
  const res = await fetch(url, { headers: { 'User-Agent': UA }, redirect: 'follow', signal: AbortSignal.timeout(30000) });
  if (!res.ok) throw new Error(`HTTP ${res.status} ${url}`);
  return res.text();
}
function stripTags(s) {
  return s.replace(/<script[\s\S]*?<\/script>/gi, ' ').replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]*>/g, ' ').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/\s+/g, ' ').trim();
}

// ---------- GateRank ----------
function parseGateRankPage(html) {
  const i = html.indexOf('{"kind":"full_ranking"');
  if (i < 0) throw new Error('GateRank 页面结构变化：找不到 full_ranking 数据');
  const jsonText = html.slice(i).split('</script>')[0];
  return JSON.parse(jsonText).payload;
}
async function fetchGateRankAll() {
  const first = parseGateRankPage(await fetchText('https://gate-rank.com/rankings/all'));
  const items = [...first.items];
  for (let p = 2; p <= first.total_pages; p++) {
    await sleep(800);
    const page = parseGateRankPage(await fetchText(`https://gate-rank.com/rankings/all?page=${p}`));
    items.push(...page.items);
  }
  return { items, date: first.date, total: first.total };
}
function parseDetail(html) {
  const t = stripTags(html);
  const num = (re) => { const m = t.match(re); return m ? parseFloat(m[1]) : null; };
  return {
    availability30d: num(/30 天可用率\s*([\d.]+)%/),
    latencyMs: num(/中位延迟\s*([\d.]+)\s*ms/),
    downloadMbps: num(/下载速率\s*([\d.]+)\s*Mbps/),
    failureRate: num(/代理请求失败率\s*([\d.]+)%/),
    healthDays: num(/健康记录\s*(\d+)\s*天/),
  };
}

// ---------- 机场监测 jichang.watch（交叉验证）----------
async function fetchWatch() {
  const html = await fetchText('https://jichang.watch/');
  const t = stripTags(html);
  const out = new Map();
  // 卡片文本形如：名称 最后同步 HH:MM · 每 1 小时自动更新 85.9 B 级 总节点 140 可用节点 119 宕机节点 21 昨日晚高峰 … 本次拨测 608 ms
  const re = /([^\s]+(?:\s[^\s]+)?)\s+最后同步\s*[\d:]+\s*·\s*每\s*1\s*小时自动更新\s*([\d.]+)\s*[A-E]\s*级\s*总节点\s*(\d+)\s*可用节点\s*(\d+)\s*宕机节点\s*(\d+)\s*昨日晚高峰\s*(?:i\s*)?([\d—-]+)\s*(?:ms\s*)?本次拨测\s*([\d—-]+)\s*(?:ms)?/g;
  for (const m of t.matchAll(re)) {
    out.set(nameKey(m[1]), {
      name: m[1], score: parseFloat(m[2]), totalNodes: +m[3], onlineNodes: +m[4], downNodes: +m[5],
      peakLatencyMs: /^\d+$/.test(m[6]) ? +m[6] : null,
      probeLatencyMs: /^\d+$/.test(m[7]) ? +m[7] : null,
    });
  }
  if (out.size < 3) throw new Error(`机场监测解析到 ${out.size} 家，结构可能变化`);
  return out;
}

// ---------- 跨进通官网探测（风险信号）----------
async function fetchKuajintong() {
  const html = await fetchText('https://link.kuajintong.com/post/airport-status-board-2026/');
  const out = new Map();
  for (const m of html.matchAll(/<tr[\s\S]*?<\/tr>/gi)) {
    const cells = [...m[0].matchAll(/<t[dh][^>]*>([\s\S]*?)<\/t[dh]>/gi)].map((c) => stripTags(c[1]));
    if (cells.length >= 7 && cells[0] && cells[0] !== '机场') {
      out.set(nameKey(cells[0]), { name: cells[0], status: cells[1], lastProbe: cells[cells.length - 1] });
    }
  }
  if (out.size < 5) throw new Error(`跨进通状态表解析到 ${out.size} 家，结构可能变化`);
  return out;
}

// ---------- 梯子实验室面板拨测（交叉信号）----------
async function fetchTizilab() {
  const j = JSON.parse(await fetchText('https://tizilab.cc/api/status.json'));
  const out = new Map();
  for (const a of j.airports || []) out.set(nameKey(a.name), { name: a.name, state: a.state, label: a.label, failingMinutes: a.failingMinutes, lastOkAt: a.lastOkAt });
  if (out.size < 5) throw new Error(`梯子实验室解析到 ${out.size} 家`);
  return out;
}

// ---------- limbopro 社区跑路反馈（风险信号）----------
async function fetchLimbopro() {
  const issues = [];
  for (let page = 1; page <= 3; page++) {
    const j = JSON.parse(await fetchText(`https://api.github.com/repos/limbopro/Paolujichang/issues?state=all&per_page=100&page=${page}`));
    issues.push(...j.filter((i) => !i.pull_request));
    if (j.length < 100) break;
    await sleep(500);
  }
  const cutoff = Date.now() - 180 * 86400000;
  return issues.filter((i) => new Date(i.created_at).getTime() >= cutoff)
    .map((i) => ({ title: i.title, createdAt: i.created_at, url: i.html_url }));
}

async function main() {
  const old = JSON.parse(readFileSync(DATA_PATH, 'utf8'));
  const notes = [];

  const gr = await fetchGateRankAll();
  notes.push(`GateRank 全量榜 ${gr.items.length}/${gr.total} 家（${gr.date}）`);

  let watch = new Map(), kjt = new Map();
  try { watch = await fetchWatch(); notes.push(`机场监测交叉 ${watch.size} 家`); }
  catch (e) { notes.push(`机场监测抓取失败（${String(e).slice(0, 60)}），本次无交叉数据`); }
  try { kjt = await fetchKuajintong(); notes.push(`跨进通官网探测 ${kjt.size} 家`); }
  catch (e) { notes.push(`跨进通抓取失败（${String(e).slice(0, 60)}），本次无风险信号`); }
  let tz = new Map(), limbo = [];
  try { tz = await fetchTizilab(); notes.push(`梯子实验室面板拨测 ${tz.size} 家`); }
  catch (e) { notes.push(`梯子实验室抓取失败（${String(e).slice(0, 60)}）`); }
  try { limbo = await fetchLimbopro(); notes.push(`limbopro 近180天社区反馈 ${limbo.length} 条`); }
  catch (e) { notes.push(`limbopro 抓取失败（${String(e).slice(0, 60)}）`); }

  const supportsClashSub = (x) =>
    x.capabilities.clients.some((c) => c.key.startsWith('clash')) &&
    x.capabilities.import_methods.some((m) => m.key === 'subscription_link' || m.key === 'universal_subscription');

  const excluded = { noScore: 0, risk: 0, noClash: 0 };
  const selected = [];
  for (const x of gr.items) {
    if (x.score == null) { excluded.noScore++; continue; }
    if (x.status !== 'normal') { excluded.risk++; continue; }
    if (!supportsClashSub(x)) { excluded.noClash++; continue; }
    selected.push(x);
  }
  if (selected.length < 5) throw new Error(`硬筛后仅 ${selected.length} 家，疑似数据异常，保留旧数据`);

  const providers = [];
  for (const x of selected) {
    let detail = {};
    try {
      detail = parseDetail(await fetchText('https://gate-rank.com' + x.report_url));
    } catch (e) { notes.push(`${x.name} 详情页失败，监测指标留空`); }
    await sleep(600);
    const observedDays = x.created_at && x.score_date
      ? Math.max(0, Math.round((new Date(x.score_date) - new Date(x.created_at)) / 86400000)) : null;
    const w = watch.get(nameKey(x.name)) || null;
    const k = kjt.get(nameKey(x.name)) || null;
    const t = tz.get(nameKey(x.name)) || null;
    const shortName = x.name.split(/[·\-]/)[0].trim();
    const limboHits = limbo.filter((i) => i.title.toLowerCase().includes(shortName.toLowerCase()));
    const metrics = [
      detail.availability30d != null ? `30天可用率 ${detail.availability30d}%` : null,
      detail.latencyMs != null ? `中位延迟 ${detail.latencyMs}ms` : null,
      detail.downloadMbps != null ? `下载 ${detail.downloadMbps}Mbps` : null,
      detail.failureRate != null ? `失败率 ${detail.failureRate}%` : null,
      detail.healthDays != null ? `健康记录 ${detail.healthDays}天` : null,
    ].filter(Boolean).join(' · ');
    providers.push({
      id: x.airport_id,
      name: x.name,
      compositeScore: x.score, // GateRank 监测综合分（非本站自算）
      gateRank: x.rank,
      priceCny: x.plan_price_month,
      priceText: x.plan_price_month != null ? `¥${x.plan_price_month}/月起` : '价格未注明',
      trafficGb: null, perGb: null,
      hasMonthly: x.plan_price_month != null, hasQuarterly: false, hasYearly: false,
      nodeCount: x.node_count,
      observedDays,
      clashSubscription: true,
      metrics: {
        availability30d: detail.availability30d ?? null,
        latencyMs: detail.latencyMs ?? null,
        downloadMbps: detail.downloadMbps ?? null,
        failureRate: detail.failureRate ?? null,
        healthDays: detail.healthDays ?? null,
      },
      watch: w ? { score: w.score, totalNodes: w.totalNodes, onlineNodes: w.onlineNodes, probeLatencyMs: w.probeLatencyMs, peakLatencyMs: w.peakLatencyMs } : null,
      siteProbe: k ? { status: k.status, lastProbe: k.lastProbe } : null,
      panelProbe: t ? { state: t.state, label: t.label, failingMinutes: t.failingMinutes } : null,
      communityReports180d: limboHits.length,
      regions: x.capabilities.regions.map((r) => r.label).join('、'),
      tags: x.tags || [],
      ipIntro: metrics,
      rankReason: `GateRank 监测第 ${x.rank} 名 · ${x.node_count} 个节点 · 观察 ${observedDays ?? '—'} 天 · 支持 Clash 通用订阅${w ? ` · 机场监测交叉分 ${w.score}（可用节点 ${w.onlineNodes}/${w.totalNodes}）` : ''}${k && !/正常/.test(k.status) ? ` · ⚠ 跨进通官网探测：${k.status}` : ''}${limboHits.length ? ` · ⚠ 社区近180天异常反馈 ${limboHits.length} 条（用户投稿，非确认跑路）` : ''}`,
      listAppearances: [{ rank: x.rank, score: x.score, sourceName: 'GateRank 监测榜' }],
      allAppearances: [{ rank: x.rank, score: x.score, sourceName: 'GateRank 监测榜' }],
      sourceName: 'GateRank 监测榜',
      sourceDate: x.score_date,
      sourceUrl: 'https://gate-rank.com' + x.report_url,
      website: x.website || null,
    });
  }
  providers.sort((a, b) => b.compositeScore - a.compositeScore);

  const sourceRankings = [
    {
      sourceKey: 'gaterank', sourceName: 'GateRank 监测榜', group: 'main',
      sourceUrl: 'https://gate-rank.com/rankings/all', sourceDate: gr.date,
      method: `持续监测 ${gr.total} 家机场的可用率/延迟/下载速度/失败率，每日更新。本站硬筛：有监测分 + 状态正常 + 支持 Clash 通用订阅，入榜 ${providers.length} 家；无监测分 ${excluded.noScore} 家、风险状态 ${excluded.risk} 家、不支持 Clash 订阅 ${excluded.noClash} 家均不入榜。`,
      biasNote: '入驻商家需付测试/数据采集费，停付可隐藏分数（故无分者一律不入榜）；站内含推广链接，监测点地区/运营商与计算口径未完全公开。监测数据可参考，不能当唯一依据，买前月付试水。',
      status: { ok: true, lastChecked: nowIso(), note: `读到 ${gr.items.length} 家，硬筛入榜 ${providers.length} 家` },
      entries: providers.map((p) => ({ name: p.name, rank: p.gateRank, score: p.compositeScore, note: p.rankReason })),
    },
    {
      sourceKey: 'jichangwatch', sourceName: '机场监测（交叉验证）', group: 'other',
      sourceUrl: 'https://jichang.watch/', sourceDate: gr.date,
      method: '每小时对收录机场的节点做可用性拨测，给出近7日评分、可用/宕机节点数与拨测延迟。本站只用它交叉验证 GateRank 入榜者，不单独决定入榜。',
      biasNote: '仅覆盖 9 家，站内有广告位；节点口径与 GateRank 不同，两边分数不能直接比较。',
      status: { ok: watch.size > 0, lastChecked: nowIso(), note: watch.size ? `读到 ${watch.size} 家` : '本次抓取失败' },
      entries: [...watch.values()].sort((a, b) => b.score - a.score).map((w, i) => ({
        name: w.name, rank: i + 1, score: w.score,
        note: `可用节点 ${w.onlineNodes}/${w.totalNodes}${w.probeLatencyMs != null ? ` · 本次拨测 ${w.probeLatencyMs}ms` : ''}${w.peakLatencyMs != null ? ` · 昨日晚高峰 ${w.peakLatencyMs}ms` : ''}`,
      })),
    },
    {
      sourceKey: 'kuajintong', sourceName: '跨进通官网探测（风险信号）', group: 'other',
      sourceUrl: 'https://link.kuajintong.com/post/airport-status-board-2026/', sourceDate: gr.date,
      method: '每周探测收录机场官网的 HTTP/TLS/DNS 状态。本站只取状态作风险信号（异常/待观察会在卡片标注），不取其推荐排序。',
      biasNote: '测的是官网不是节点；机场名链接带归因标记。官网正常不代表节点好用。',
      status: { ok: kjt.size > 0, lastChecked: nowIso(), note: kjt.size ? `读到 ${kjt.size} 家` : '本次抓取失败' },
      entries: [...kjt.values()].map((k, i) => ({ name: k.name, rank: i + 1, score: null, note: `${k.status} · 末次探测 ${k.lastProbe}` })),
    },
    {
      sourceKey: 'tizilab', sourceName: '梯子实验室面板拨测（交叉信号）', group: 'other',
      sourceUrl: 'https://tizilab.cc/jiance/', sourceDate: gr.date,
      method: '每约30分钟从海外检测点请求28家机场官网/用户面板公开接口，记录可达状态与持续时长。本站只作交叉信号，与入榜者重叠时在卡片标注。',
      biasNote: '测的是面板不是节点，海外检测点易被面板风控批量拦截，无法访问≠跑路≠大陆不能用；该站另有测评排名，全站返佣情况未核实，故不取其排名。',
      status: { ok: tz.size > 0, lastChecked: nowIso(), note: tz.size ? `读到 ${tz.size} 家` : '本次抓取失败' },
      entries: [...tz.values()].map((t, i) => ({ name: t.name, rank: i + 1, score: null, note: `${t.label}${t.failingMinutes ? ` · 已持续 ${t.failingMinutes} 分钟` : ''}` })),
    },
    {
      sourceKey: 'limbopro', sourceName: 'limbopro 社区跑路反馈（风险信号）', group: 'other',
      sourceUrl: 'https://github.com/limbopro/Paolujichang/issues', sourceDate: gr.date,
      method: '社区用户在 GitHub Issues 投稿机场异常/疑似跑路（仓库禁广告）。本站只统计近180天标题提及入榜者的条数作风险提示。',
      biasNote: '单条投稿是用户单方反馈，未经核实，不等于确认跑路；无反馈也不等于安全。',
      status: { ok: limbo.length > 0, lastChecked: nowIso(), note: `近180天反馈 ${limbo.length} 条` },
      entries: limbo.slice(0, 30).map((i, idx) => ({ name: i.title.replace(/^\[机场跑路\/风险反馈\][：:]\s*/, ''), rank: idx + 1, score: null, note: i.createdAt.slice(0, 10) })),
    },
    {
      sourceKey: 'greatfire', sourceName: 'GreatFire 众包实测（未并入评分）', group: 'other',
      sourceUrl: 'https://cc.greatfire.org/en/', sourceDate: gr.date,
      method: '用户在浏览器实际运行下载测速/延迟/稳定性测试，近60天中位数排名，覆盖740个工具（大陆排名54个）。与本站入榜者重叠极少，本站仅标注其存在，不并入评分。',
      biasNote: '自愿众包样本，工具名自填、客户端与服务混杂，稳定性是图片加载完整率不等于可用率；其自有产品 GreatFireVPN 也在排名内。',
      status: { ok: true, lastChecked: nowIso(), note: '深挖核实于 2026-12-14，未程序化并入' },
      entries: [],
    },
  ];

  const data = {
    version: 2,
    updatedAt: nowIso(),
    autoRefreshEnabled: true,
    methodology: '只收录有真实监测数据的机场；推广推荐榜单（机场X、天梯榜等靠返佣排行）一律不用。硬筛：GateRank 有监测分 + 状态正常 + 支持 Clash 通用订阅。',
    providers,
    sourceRankings,
    refreshLog: [{
      id: ((old.refreshLog || []).reduce((m, r) => Math.max(m, r.id || 0), 0)) + 1,
      createdAt: nowIso(),
      trigger: process.env.REFRESH_TRIGGER || 'manual',
      status: 'success',
      note: notes.join('；') + `；硬筛入榜 ${providers.length} 家（排除无监测分 ${excluded.noScore}、风险 ${excluded.risk}、不支持Clash订阅 ${excluded.noClash}）`,
    }, ...(old.refreshLog || [])].slice(0, 10),
  };
  writeFileSync(DATA_PATH, JSON.stringify(data, null, 1) + '\n', 'utf8');
  console.log(notes.join('\n'));
  console.log(`入榜 ${providers.length} 家：`, providers.map((p) => `${p.name} ${p.compositeScore}`).join('、'));
}

main().catch((e) => { console.error('抓取失败，保留旧 data.json：', e); process.exit(1); });
