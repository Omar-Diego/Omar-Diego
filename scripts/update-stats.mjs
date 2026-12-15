import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';

const USERNAME = process.env.GITHUB_USERNAME || 'Omar-Diego';
const EXCLUDED_REPOS = new Set([
  'Omar-Diego',
  'openproject',
  'erpnext',
  'rocketchat-latest',
  'plane-latest',
  'one-click-hugo-cms',
]);

// Curated language palette (no violet/lavender, cohesive with cobalt brand)
const LANG_COLORS = {
  TypeScript: '#3b82f6',
  JavaScript: '#eab308',
  Kotlin: '#0ea5e9',
  Astro: '#f97316',
  Python: '#22c55e',
  HTML: '#ef4444',
  CSS: '#64748b',
  Shell: '#10b981',
  PHP: '#0284c7',
  Dockerfile: '#06b6d4',
};
const FALLBACK_COLORS = ['#3b82f6', '#0ea5e9', '#f97316', '#22c55e', '#64748b'];

const QUERY = `
query($login: String!) {
  user(login: $login) {
    repositories(first: 100, ownerAffiliations: OWNER, isFork: false) {
      totalCount
      nodes {
        name
        isPrivate
        stargazerCount
        languages(first: 8, orderBy: { field: SIZE, direction: DESC }) {
          edges {
            size
            node { name }
          }
        }
      }
    }
    contributionsCollection {
      totalCommitContributions
      totalPullRequestContributions
      totalIssueContributions
      restrictedContributionsCount
      contributionCalendar {
        totalContributions
        weeks {
          contributionDays {
            contributionCount
            date
          }
        }
      }
    }
  }
}`;

function esc(value) {
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function fmtNum(n) {
  return Number(n).toLocaleString('en-US');
}

async function fetchStats(fromJsonPath) {
  if (fromJsonPath) {
    const buf = fs.readFileSync(fromJsonPath);
    // Support both UTF-8 and PowerShell UTF-16LE dumps
    const text =
      buf[0] === 0xff && buf[1] === 0xfe
        ? buf.toString('utf16le').replace(/^\uFEFF/, '')
        : buf.toString('utf8').replace(/^\uFEFF/, '');
    const parsed = JSON.parse(text);
    assert.ok(parsed?.data?.user, 'Invalid JSON snapshot: missing data.user');
    return parsed.data.user;
  }

  const token = process.env.STATS_TOKEN || process.env.GITHUB_TOKEN;
  if (!token) {
    throw new Error('Missing STATS_TOKEN or GITHUB_TOKEN environment variable.');
  }

  const res = await fetch('https://api.github.com/graphql', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
      'User-Agent': `${USERNAME}-profile-stats`,
    },
    body: JSON.stringify({ query: QUERY, variables: { login: USERNAME } }),
  });

  if (!res.ok) {
    throw new Error(`GitHub GraphQL error: HTTP ${res.status}`);
  }
  const json = await res.json();
  if (json.errors?.length) {
    throw new Error(`GraphQL errors: ${json.errors.map((e) => e.message).join('; ')}`);
  }
  assert.ok(json?.data?.user, 'GitHub GraphQL returned no user data.');
  return json.data.user;
}

function summarize(user) {
  const cc = user.contributionsCollection;
  const weeks = cc.contributionCalendar.weeks;
  const allDays = weeks.flatMap((w) => w.contributionDays);
  const activeDays = allDays.filter((d) => d.contributionCount > 0).length;

  // Last 20 complete/current weeks for the activity bar chart
  const recentWeeks = weeks.slice(-20).map((w) => ({
    total: w.contributionDays.reduce((sum, d) => sum + d.contributionCount, 0),
    start: w.contributionDays[0]?.date || '',
  }));
  const recentTotal = recentWeeks.reduce((s, w) => s + w.total, 0);
  const maxWeek = Math.max(1, ...recentWeeks.map((w) => w.total));

  // Owned non-mirror repos for language breakdown
  const ownRepos = user.repositories.nodes.filter((r) => !EXCLUDED_REPOS.has(r.name));
  const langTotals = new Map();
  for (const repo of ownRepos) {
    for (const edge of repo.languages.edges) {
      const name = edge.node.name;
      if (name === 'MDX' || name === 'SCSS') continue;
      langTotals.set(name, (langTotals.get(name) || 0) + edge.size);
    }
  }

  const sortedLangs = [...langTotals.entries()].sort((a, b) => b[1] - a[1]).slice(0, 5);
  const totalBytes = Math.max(
    1,
    sortedLangs.reduce((sum, [, size]) => sum + size, 0),
  );
  const languages = sortedLangs.map(([name, size], i) => ({
    name,
    pct: (size / totalBytes) * 100,
    color: LANG_COLORS[name] || FALLBACK_COLORS[i % FALLBACK_COLORS.length],
  }));

  return {
    contributions: cc.contributionCalendar.totalContributions,
    activeDays,
    pullRequests: cc.totalPullRequestContributions,
    repos: ownRepos.length,
    recentWeeks,
    recentTotal,
    maxWeek,
    languages,
    updatedDate: new Date().toISOString().slice(0, 10),
  };
}

const THEMES = {
  dark: {
    bgStart: '#111318',
    bgEnd: '#0d1117',
    card: '#161b22',
    border: '#262c36',
    divider: '#21262d',
    ink: '#ebecf3',
    sub: '#9ca3af',
    muted: '#6e7681',
    accent: '#3b82f6',
    accentSoft: '#1e3a5f',
    barTrack: '#1b222c',
  },
  light: {
    bgStart: '#ffffff',
    bgEnd: '#f8fafc',
    card: '#f1f5f9',
    border: '#d8dee4',
    divider: '#e2e8f0',
    ink: '#0f172a',
    sub: '#475569',
    muted: '#64748b',
    accent: '#1d4ed8',
    accentSoft: '#dbeafe',
    barTrack: '#e2e8f0',
  },
};

function renderSvg(stats, mode) {
  const t = THEMES[mode];
  const gradId = `act-bg-${mode}`;

  // 20-week vertical bar chart geometry (right-top panel, flush 356..824)
  const chartX = 356;
  const chartY = 72;
  const chartW = 468;
  const chartH = 47;
  const count = stats.recentWeeks.length;
  const gap = 5;
  const barW = (chartW - gap * (count - 1)) / count;

  const barsSvg = stats.recentWeeks
    .map((w, idx) => {
      const x = (chartX + idx * (barW + gap)).toFixed(2);
      const ratio = w.total / stats.maxWeek;
      const h = w.total === 0 ? 3 : Math.max(6, Math.round(ratio * chartH));
      const y = chartY + (chartH - h);
      const isPeak = w.total === stats.maxWeek && w.total > 0;
      const fill = w.total === 0 ? t.barTrack : t.accent;
      const opacity = w.total === 0 ? 0.9 : isPeak ? 1 : (0.38 + ratio * 0.52).toFixed(2);
      return `    <rect x="${x}" y="${y}" width="${barW.toFixed(2)}" height="${h}" rx="2.5" fill="${fill}" opacity="${opacity}" />`;
    })
    .join('\n');

  // Segmented language bar geometry (right-bottom panel)
  const langBarX = 356;
  const langBarY = 152;
  const langBarW = 468;
  const langBarH = 8;
  let cursorX = langBarX;
  const segments = stats.languages.map((lang, idx) => {
    const isLast = idx === stats.languages.length - 1;
    const w = isLast
      ? Math.max(4, langBarX + langBarW - cursorX)
      : Math.max(4, Math.round((lang.pct / 100) * langBarW) - 2);
    const seg = `    <rect x="${cursorX}" y="${langBarY}" width="${w}" height="${langBarH}" rx="2" fill="${lang.color}" />`;
    cursorX += w + 2;
    return seg;
  });

  // Evenly spaced 5-column language legend
  const legendColW = Math.floor(langBarW / Math.max(1, stats.languages.length));
  const legendSvg = stats.languages
    .map((lang, idx) => {
      const lx = langBarX + idx * legendColW;
      const pctStr = `${lang.pct.toFixed(1)}%`;
      return [
        `    <g transform="translate(${lx}, 178)">`,
        `      <circle cx="4" cy="-3.5" r="3.5" fill="${lang.color}" />`,
        `      <text x="13" y="0" class="mono" font-size="10.5" font-weight="600" fill="${t.ink}">${esc(lang.name)}</text>`,
        `      <text x="13" y="14" class="mono" font-size="9.5" fill="${t.muted}">${esc(pctStr)}</text>`,
        `    </g>`,
      ].join('\n');
    })
    .join('\n');

  const kpis = [
    { label: 'CONTRIBUTIONS', value: fmtNum(stats.contributions), x: 32, y: 54 },
    { label: 'ACTIVE DAYS', value: fmtNum(stats.activeDays), x: 184, y: 54 },
    { label: 'PULL REQUESTS', value: fmtNum(stats.pullRequests), x: 32, y: 128 },
    { label: 'OWNED REPOS', value: fmtNum(stats.repos), x: 184, y: 128 },
  ];

  const kpiSvg = kpis
    .map(
      (k) => `  <g transform="translate(${k.x}, ${k.y})">
    <rect x="0" y="0" width="140" height="62" rx="8" fill="${t.card}" stroke="${t.border}" stroke-width="1" />
    <text x="14" y="23" class="mono" font-size="9" font-weight="600" letter-spacing="0.08em" fill="${t.muted}">${esc(k.label)}</text>
    <text x="14" y="49" class="sans" font-size="23" font-weight="800" letter-spacing="-0.02em" fill="${t.ink}">${esc(k.value)}</text>
  </g>`,
    )
    .join('\n');

  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 860 218" width="860" height="218" role="img" aria-label="GitHub Activity Telemetry for ${esc(USERNAME)}">
  <title>GitHub Activity — ${esc(USERNAME)}</title>
  <defs>
    <linearGradient id="${gradId}" x1="0%" y1="0%" x2="100%" y2="100%">
      <stop offset="0%" stop-color="${t.bgStart}" />
      <stop offset="100%" stop-color="${t.bgEnd}" />
    </linearGradient>
    <style>
      .sans { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Inter, Helvetica, Arial, sans-serif; }
      .mono { font-family: ui-monospace, SFMono-Regular, "SF Mono", Menlo, Consolas, monospace; }
    </style>
  </defs>

  <!-- Container -->
  <rect x="1" y="1" width="858" height="216" rx="12" fill="url(#${gradId})" stroke="${t.border}" stroke-width="1" />

  <!-- Subtle corner ticks -->
  <g fill="none" stroke="${t.accent}" stroke-width="1.75" stroke-linecap="square" opacity="0.8">
    <path d="M14 26 V14 H26" />
    <path d="M846 26 V14 H834" />
    <path d="M14 192 V204 H26" />
    <path d="M846 192 V204 H834" />
  </g>

  <!-- Header row -->
  <text x="32" y="34" class="mono" font-size="10.5" font-weight="700" letter-spacing="0.1em" fill="${t.sub}">GITHUB TELEMETRY · 12-MONTH ROLLING WINDOW</text>
  <text x="824" y="34" text-anchor="end" class="mono" font-size="9.5" fill="${t.muted}">SYNCED ${esc(stats.updatedDate)} UTC</text>
  <line x1="32" y1="43" x2="824" y2="43" stroke="${t.divider}" stroke-width="1" />

  <!-- Left 2x2 KPI grid -->
${kpiSvg}

  <!-- Vertical separator -->
  <line x1="340" y1="54" x2="340" y2="194" stroke="${t.divider}" stroke-width="1" />

  <!-- Right top: 20-week activity pulse -->
  <text x="356" y="61" class="mono" font-size="9.5" font-weight="600" letter-spacing="0.08em" fill="${t.muted}">LAST 20 WEEKS</text>
  <text x="824" y="61" text-anchor="end" class="mono" font-size="9.5" font-weight="600" fill="${t.accent}">${esc(fmtNum(stats.recentTotal))} commits · peak ${esc(stats.maxWeek)}/wk</text>
  <line x1="356" y1="121" x2="824" y2="121" stroke="${t.divider}" stroke-width="1" />
${barsSvg}

  <!-- Right bottom: Language distribution -->
  <text x="356" y="143" class="mono" font-size="9.5" font-weight="600" letter-spacing="0.08em" fill="${t.muted}">CODEBASE MIX (AUTHORED REPOS)</text>
${segments.join('\n')}
${legendSvg}
</svg>
`;
}

function validateSvg(svg, label) {
  assert.ok(svg.startsWith('<svg ') && svg.trimEnd().endsWith('</svg>'), `${label}: invalid root`);
  assert.ok(!svg.includes('NaN') && !svg.includes('undefined'), `${label}: contains NaN/undefined`);
  assert.ok(svg.includes('GITHUB TELEMETRY'), `${label}: missing telemetry header`);
}

async function main() {
  const args = process.argv.slice(2);
  const fromIdx = args.indexOf('--from-json');
  const fromJsonPath = fromIdx !== -1 ? args[fromIdx + 1] : null;

  const user = await fetchStats(fromJsonPath);
  const stats = summarize(user);

  const outDir = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')), '..', 'assets');
  fs.mkdirSync(outDir, { recursive: true });

  for (const mode of ['dark', 'light']) {
    const svg = renderSvg(stats, mode);
    validateSvg(svg, `activity-${mode}.svg`);
    fs.writeFileSync(path.join(outDir, `activity-${mode}.svg`), svg, 'utf8');
  }

  console.log(
    `Updated activity SVGs: ${stats.contributions} contributions, ${stats.activeDays} active days, ${stats.pullRequests} PRs, ${stats.repos} repos.`,
  );
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
