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

const QUERY = `
query($login: String!) {
  user(login: $login) {
    repositories(first: 100, ownerAffiliations: OWNER, isFork: false) {
      totalCount
      nodes {
        name
        isPrivate
        languages(first: 8, orderBy: { field: SIZE, direction: DESC }) {
          edges {
            size
            node { name }
          }
        }
      }
    }
    contributionsCollection {
      totalPullRequestContributions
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

  const recentWeeks = weeks.slice(-20).map((w) => ({
    total: w.contributionDays.reduce((sum, d) => sum + d.contributionCount, 0),
  }));
  const recentTotal = recentWeeks.reduce((s, w) => s + w.total, 0);
  const maxWeek = Math.max(1, ...recentWeeks.map((w) => w.total));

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
  const languages = sortedLangs.map(([name, size]) => ({
    name,
    pct: (size / totalBytes) * 100,
  }));

  const hasPrivate = ownRepos.some((r) => r.isPrivate);

  return {
    contributions: cc.contributionCalendar.totalContributions,
    activeDays,
    pullRequests: cc.totalPullRequestContributions,
    repos: ownRepos.length,
    repoLabel: hasPrivate ? 'Authored repos' : 'Public repos',
    recentWeeks,
    recentTotal,
    maxWeek,
    languages,
    updatedDate: new Date().toISOString().slice(0, 10),
  };
}

// Flat, native-canvas tokens matching GitHub Dark (#0d1117) and Light (#ffffff).
// One brand accent (cobalt) reserved strictly for peak week & primary language.
const THEMES = {
  dark: {
    ink: '#f0f6fc',
    secondary: '#c9d1d9',
    muted: '#8b949e',
    rule: '#30363d',
    barBase: '#484f58',
    barEmpty: '#21262d',
    barTrack: '#21262d',
    accent: '#3b82f6',
  },
  light: {
    ink: '#1f2328',
    secondary: '#32383f',
    muted: '#59636e',
    rule: '#d1d9e0',
    barBase: '#8c959f',
    barEmpty: '#e5e7eb',
    barTrack: '#eaeef2',
    accent: '#1d4ed8',
  },
};

function renderSvg(stats, mode) {
  const t = THEMES[mode];

  // Top tabular figures (no boxes, no borders — pure alignment)
  const figures = [
    { value: fmtNum(stats.contributions), label: 'Contributions (12m)', x: 0 },
    { value: fmtNum(stats.activeDays), label: 'Active days', x: 180 },
    { value: fmtNum(stats.pullRequests), label: 'Pull requests', x: 330 },
    { value: fmtNum(stats.repos), label: stats.repoLabel, x: 475 },
  ];

  const figuresSvg = figures
    .map(
      (f) => `  <g transform="translate(${f.x}, 0)">
    <text x="0" y="28" class="sans" font-size="24" font-weight="700" letter-spacing="-0.02em" fill="${t.ink}">${esc(f.value)}</text>
    <text x="0" y="48" class="sans" font-size="12" fill="${t.muted}">${esc(f.label)}</text>
  </g>`,
    )
    .join('\n');

  // Left half: 20-week commit bar chart (x: 0..420, y: 102..172)
  const chartX = 0;
  const chartY = 104;
  const chartW = 420;
  const chartH = 72;
  const count = stats.recentWeeks.length;
  const gap = 5;
  const barW = (chartW - gap * (count - 1)) / count;

  const barsSvg = stats.recentWeeks
    .map((w, idx) => {
      const x = (chartX + idx * (barW + gap)).toFixed(2);
      const ratio = w.total / stats.maxWeek;
      const h = w.total === 0 ? 2 : Math.max(4, Math.round(ratio * chartH));
      const y = chartY + (chartH - h);
      const isPeak = w.total === stats.maxWeek && w.total > 0;
      const fill = w.total === 0 ? t.barEmpty : isPeak ? t.accent : t.barBase;
      const opacity = w.total === 0 ? 1 : isPeak ? 1 : (0.55 + ratio * 0.45).toFixed(2);
      return `  <rect x="${x}" y="${y}" width="${barW.toFixed(2)}" height="${h}" rx="1.5" fill="${fill}" opacity="${opacity}" />`;
    })
    .join('\n');

  // Right half: 5 horizontal language rows (x: 470..860)
  const langX = 470;
  const barStartX = 562;
  const barMaxW = 240;
  const langRowsSvg = stats.languages
    .map((lang, idx) => {
      const y = 114 + idx * 16;
      const fillW = Math.max(3, Math.round((lang.pct / 100) * barMaxW));
      const fill = idx === 0 ? t.accent : t.barBase;
      const labelColor = idx === 0 ? t.ink : t.secondary;
      return [
        `  <text x="${langX}" y="${y}" class="sans" font-size="12" font-weight="${idx === 0 ? 600 : 400}" fill="${labelColor}">${esc(lang.name)}</text>`,
        `  <rect x="${barStartX}" y="${y - 6}" width="${barMaxW}" height="4" rx="1" fill="${t.barTrack}" />`,
        `  <rect x="${barStartX}" y="${y - 6}" width="${fillW}" height="4" rx="1" fill="${fill}" />`,
        `  <text x="860" y="${y}" text-anchor="end" class="mono" font-size="11" fill="${t.muted}">${esc(lang.pct.toFixed(1))}%</text>`,
      ].join('\n');
    })
    .join('\n');

  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 860 190" width="860" height="190" role="img" aria-label="GitHub activity for ${esc(USERNAME)}">
  <title>GitHub Activity — ${esc(USERNAME)}</title>
  <style>
    .sans { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Helvetica, Arial, sans-serif; }
    .mono { font-family: ui-monospace, SFMono-Regular, "SF Mono", Menlo, Consolas, monospace; font-variant-numeric: tabular-nums; }
  </style>

  <!-- Row 1: Inline tabular metrics -->
${figuresSvg}
  <text x="860" y="24" text-anchor="end" class="mono" font-size="11" fill="${t.muted}">Updated ${esc(stats.updatedDate)}</text>

  <!-- Divider -->
  <line x1="0" y1="66" x2="860" y2="66" stroke="${t.rule}" stroke-width="1" />

  <!-- Left column: 20-week cadence -->
  <text x="0" y="90" class="sans" font-size="12" font-weight="600" fill="${t.secondary}">Last 20 weeks</text>
  <text x="420" y="90" text-anchor="end" class="mono" font-size="11" fill="${t.muted}">${esc(fmtNum(stats.recentTotal))} commits · peak ${esc(stats.maxWeek)}/wk</text>
${barsSvg}
  <line x1="0" y1="178" x2="420" y2="178" stroke="${t.rule}" stroke-width="1" />

  <!-- Right column: Language distribution -->
  <text x="${langX}" y="90" class="sans" font-size="12" font-weight="600" fill="${t.secondary}">Languages</text>
${langRowsSvg}
</svg>
`;
}

function validateSvg(svg, label) {
  assert.ok(svg.startsWith('<svg ') && svg.trimEnd().endsWith('</svg>'), `${label}: invalid root`);
  assert.ok(!svg.includes('NaN') && !svg.includes('undefined'), `${label}: contains NaN/undefined`);
  assert.ok(!svg.includes('radialGradient') && !svg.includes('linearGradient'), `${label}: unexpected gradient`);
}

async function main() {
  const args = process.argv.slice(2);
  const fromIdx = args.indexOf('--from-json');
  const fromJsonPath = fromIdx !== -1 ? args[fromIdx + 1] : null;

  const user = await fetchStats(fromJsonPath);
  const stats = summarize(user);

  const outDir = path.resolve(
    path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')),
    '..',
    'assets',
  );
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
