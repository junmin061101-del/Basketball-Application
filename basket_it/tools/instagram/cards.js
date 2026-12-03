#!/usr/bin/env node
'use strict';

/**
 * 인스타그램 카드(1080×1350 JPEG)를 만든다.
 *
 *   node tools/instagram/cards.js game [경기 id]      경기 결과 한 장(빼면 가장 최근 경기)
 *   node tools/instagram/cards.js kbl-night [날짜]   KBL 하룻밤 결과 캐러셀(표지 + 경기별, 한 게시물)
 *   node tools/instagram/cards.js nba-night [날짜]   NBA 하룻밤 결과 캐러셀(미국 날짜)
 *   node tools/instagram/cards.js today [YYYY-MM-DD]  오늘의 경기(빼면 오늘)
 *   node tools/instagram/cards.js standings           KBL 순위
 *   node tools/instagram/cards.js leaders             득점·리바운드·어시스트 TOP 5(3장)
 *   node tools/instagram/cards.js news                KBL 뉴스 브리핑
 *   node tools/instagram/cards.js nba-schedule [날짜]  NBA 경기 일정 캐러셀(표지 + 일정, 한국 날짜·빼면 다음 경기일)
 *   node tools/instagram/cards.js kbl-schedule [날짜]  KBL 경기 일정 캐러셀
 *
 * 우리가 모은 데이터(GitHub Pages)로만 만든다. 팀 로고·선수 사진·기사 사진은 사용
 * 허가 전이라 쓰지 않고 팀색으로 구분한다. 배경은 두 색을 대각선으로 나눈다(앱의
 * 경기 날 카드와 같은 느낌). HTML을 Playwright(Chromium)로 찍는다. 글꼴은 앱과 같은
 * Pretendard(assets/fonts). 출력은 build/cards/.
 */

const fs = require('fs');
const path = require('path');
const { chromium } = require('playwright');

// 시험할 때 CARDS_DATA_BASE로 다른 곳(로컬 서버)의 데이터를 쓸 수 있다.
const PAGES = process.env.CARDS_DATA_BASE ?? 'https://junmin061101-del.github.io/Basketball-Application';
const FONTS = path.join(__dirname, '..', '..', 'assets', 'fonts');
const OUT = path.join(__dirname, '..', '..', 'build', 'cards');
const WEEKDAYS = ['일', '월', '화', '수', '목', '금', '토'];
const BRAND = '#F97316';
const NAVY = '#0F172A';
/** 긴 구단 이름은 팬들이 부르는 이름으로(앱의 team_label.dart와 같다). */
const SHORT = { 한국가스공사: '페가수스', 현대모비스: '모비스' };

const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
// 자동 게시는 수집기가 막 올린 데이터를 봐야 해서 Pages 캐시(10분)를 비켜 간다.
const getJson = (p) => fetch(`${PAGES}/${p}.json?t=${Date.now()}`).then((r) => {
  if (!r.ok) throw new Error(`${p}.json HTTP ${r.status}`);
  return r.json();
});
const short = (team) => SHORT[team.shortName] ?? team.shortName;

/** 한국 시각 Date의 "11.18 (수)". */
function kstLabel(date) {
  const k = new Date(date.getTime() + 9 * 3600e3);
  return `${k.getUTCMonth() + 1}.${k.getUTCDate()} (${WEEKDAYS[k.getUTCDay()]})`;
}
const kstDay = (date) => new Date(date.getTime() + 9 * 3600e3).toISOString().slice(0, 10);

/** 순위표: 승률 순으로 매긴 { teamId: {rank, wins, losses, gamesBehind} }. */
function rankTable(standings) {
  const pct = (s) => s.wins / (s.wins + s.losses || 1);
  const rows = [...(standings.standings ?? [])].sort((a, b) => pct(b) - pct(a) || b.wins - a.wins);
  return rows.map((s, i) => ({ ...s, rank: i + 1, pct: pct(s) }));
}

// ---------------------------------------------------------------- 공통 틀

function frame({ colors: [a, b], meta, kicker, title, body, css = '' }) {
  const font = (w, file) => `@font-face{font-family:P;font-weight:${w};src:url("file://${path.join(FONTS, file)}")}`;
  return `<!doctype html><html><head><meta charset="utf-8"><style>
${font(400, 'Pretendard-Regular.otf')}${font(600, 'Pretendard-SemiBold.otf')}${font(700, 'Pretendard-Bold.otf')}${font(800, 'Pretendard-ExtraBold.otf')}
*{box-sizing:border-box;margin:0}
/* 한글은 낱말 중간에서 줄을 바꾸지 않는다 */
body{word-break:keep-all;overflow-wrap:break-word}
body{width:1080px;height:1350px;font-family:P,sans-serif;color:#fff;display:flex;flex-direction:column;padding:64px 60px 60px;
  background:linear-gradient(135deg,${a} 0%,${a} 50%,${b} 50%,${b} 100%)}
.head{display:flex;justify-content:flex-end}
.meta{text-align:right;font-size:28px;font-weight:600;color:rgba(255,255,255,.85);line-height:1.35}
.kicker{margin-top:56px;font-size:30px;font-weight:800;letter-spacing:6px}
.title{margin-top:8px;font-size:64px;font-weight:800;letter-spacing:-1px}
.panel{margin-top:44px;flex:1;background:rgba(15,23,42,.8);border-radius:32px;padding:20px 40px;display:flex;flex-direction:column}
.num{font-variant-numeric:tabular-nums}
.dim{color:#E2E8F0}
.chip{display:inline-block;width:14px;height:44px;border-radius:7px;vertical-align:middle}
${css}
</style></head><body>
  <div class="head"><div class="meta">${meta}</div></div>
  <div class="kicker">${kicker}</div>
  <div class="title">${title}</div>
  ${body}
</body></html>`;
}

async function render(cards) {
  fs.mkdirSync(OUT, { recursive: true });
  // Actions에선 러너에 깔린 Chrome을 써서(CARDS_CHROME_CHANNEL=chrome) 브라우저를 받지 않는다.
  const browser = await chromium.launch({ channel: process.env.CARDS_CHROME_CHANNEL });
  const page = await browser.newPage({ viewport: { width: 1080, height: 1350 } });
  const files = [];
  for (const { name, html } of cards) {
    const htmlFile = path.join(OUT, `${name}.html`);
    fs.writeFileSync(htmlFile, html);
    await page.goto(`file://${htmlFile}`);
    await page.evaluate(() => document.fonts.ready);
    // 인스타 게시 API는 사진으로 JPEG만 받는다.
    const jpg = path.join(OUT, `${name}.jpg`);
    await page.screenshot({ path: jpg, type: 'jpeg', quality: 92 });
    files.push(jpg);
  }
  await browser.close();
  return files;
}

// ---------------------------------------------------------------- 경기 결과

/** 팀에서 가장 활약한 선수: 득점 → 리바운드 → 어시스트 순. */
function topPlayer(lines, teamId) {
  return lines
    .filter((l) => l.teamId === teamId)
    .sort((a, b) => b.points - a.points || (b.oreb + b.dreb) - (a.oreb + a.dreb) || b.ast - a.ast)[0];
}

/** 팀 합계: 야투율, 3점슛, 리바운드, 어시스트. 기록이 없으면 null. */
function teamTotals(lines, teamId) {
  const mine = lines.filter((l) => l.teamId === teamId);
  if (!mine.length) return null;
  const sum = (k) => mine.reduce((n, l) => n + (l[k] ?? 0), 0);
  const fga = sum('fga');
  return [
    ['야투율', fga ? `${Math.round((sum('fgm') / fga) * 100)}%` : '-'],
    ['3점슛', `${sum('tpm')}개`],
    ['리바운드', `${sum('oreb') + sum('dreb')}`],
    ['어시스트', `${sum('ast')}`],
  ];
}

/**
 * 경기 한 장. home/away: { name, color, city?, rec? }. extra(team side): 팀 기록 줄
 * [[이름, 값]]과 최다 득점 선수(KBL만, NBA 무료 데이터엔 없다). quarters: 쿼터별 점수.
 */
function gameSlide({ name, meta, home, away, homeScore, awayScore, homeExtra = {}, awayExtra = {}, quarters = null }) {
  const homeWon = homeScore > awayScore;
  const side = (team, score, won, { stats, top }) => `
    <div class="side ${won ? 'won' : 'lost'}">
      <div class="band">
        ${team.city ? `<div class="city">${esc(team.city)}</div>` : ''}
        <div class="name">${esc(team.name)}</div>
        ${team.rec ? `<div class="rec">${esc(team.rec)}</div>` : ''}
      </div>
      <div class="score num ${won ? '' : 'lose'}">${score}</div>
      <div class="tag ${won ? '' : 'ghost'}">${won ? 'WIN' : '&nbsp;'}</div>
      ${stats ? `<div class="stats">${stats.map(([k, v]) => `<div><span>${k}</span><b class="num">${v}</b></div>`).join('')}</div>` : ''}
      ${top ? `<div class="top"><div class="lbl">최다 득점</div><div class="pname">${esc(top.name)}</div>
        <div class="line"><b>${top.points}</b>점 <b>${top.oreb + top.dreb}</b>리바 <b>${top.ast}</b>어시</div></div>` : ''}
    </div>`;
  return {
    name,
    html: frame({
      colors: [home.color, away.color],
      meta,
      kicker: 'FINAL',
      title: `${esc(home.short ?? home.name)} ${homeScore} : ${awayScore} ${esc(away.short ?? away.name)}`,
      body: `<div class="board">${side(home, homeScore, homeWon, homeExtra)}${side(away, awayScore, !homeWon, awayExtra)}</div>
        ${quarters ? lineScore(home, away, quarters, homeScore, awayScore) : ''}`,
      css: `
.board{margin-top:44px;display:flex;gap:28px;flex:${quarters ? '0 0 auto' : 1}}
.side{padding-bottom:${quarters ? 34 : 0}px}
.ls{margin-top:28px;background:rgba(15,23,42,.8);border-radius:32px;padding:30px 36px;flex:1;display:flex;flex-direction:column;justify-content:center}
.ls table{width:100%;border-collapse:collapse}
.ls th{font-size:24px;font-weight:600;color:#CBD5E1;padding-bottom:14px;text-align:center}
.ls th:first-child,.ls td:first-child{text-align:left}
.ls td{font-size:38px;font-weight:700;text-align:center;padding:12px 0;border-top:2px solid rgba(255,255,255,.12)}
.ls td:first-child{font-size:32px;font-weight:800}
.ls td.t{font-weight:800;color:${BRAND}}
.ls tr.lost td,.ls tr.lost td.t{color:rgba(255,255,255,.4)}
.side{flex:1;background:rgba(15,23,42,.8);border-radius:32px;overflow:hidden;display:flex;flex-direction:column;align-items:center}
.band{width:100%;padding:30px 24px 26px;text-align:center}
.city{font-size:28px;font-weight:600;opacity:.85}
.name{font-size:52px;font-weight:800;line-height:1.15;letter-spacing:-1px}
.rec{margin-top:6px;font-size:24px;font-weight:600;opacity:.85}
.score{margin-top:34px;font-size:168px;font-weight:800;line-height:1;letter-spacing:-4px}
.score.lose{color:rgba(255,255,255,.7)}
.side.won{box-shadow:inset 0 0 0 5px ${BRAND}}
.side.lost{background:rgba(15,23,42,.9)}
.side.lost,.side.lost .stats div,.side.lost .stats b,.side.lost .lbl,.side.lost .line,.side.lost .line b{color:rgba(255,255,255,.42)}
.side.lost .score.lose{color:rgba(255,255,255,.35)}
.tag{margin-top:14px;padding:6px 20px;border-radius:999px;background:${BRAND};font-size:24px;font-weight:800;letter-spacing:3px}
.tag.ghost{background:transparent}
.stats{margin-top:30px;width:100%;padding:0 40px;display:grid;grid-template-columns:1fr 1fr;gap:14px 24px}
.stats div{display:flex;justify-content:space-between;align-items:baseline;font-size:26px;color:#E2E8F0}
.stats b{font-size:32px;font-weight:800;color:#fff}
.top{margin-top:auto;width:100%;padding:28px 24px 34px;border-top:2px solid rgba(255,255,255,.18);text-align:center}
.lbl{font-size:24px;font-weight:600;color:#E2E8F0}
.pname{margin-top:6px;font-size:44px;font-weight:800}
.line{margin-top:6px;font-size:28px;color:#F1F5F9}
.line b{color:#fff;font-weight:800;font-size:34px}`,
    }),
  };
}

/** 쿼터별 점수 표(라인 스코어). */
function lineScore(home, away, q, homeScore, awayScore) {
  const heads = q.home.map((_, i) => (i < 4 ? `${i + 1}Q` : `OT${i > 4 ? i - 3 : ''}`));
  const row = (team, pts, total, won) =>
    `<tr class="${won ? '' : 'lost'}"><td>${esc(team.short ?? team.name)}</td>${pts.map((v) => `<td class="num">${v}</td>`).join('')}<td class="t num">${total}</td></tr>`;
  return `<div class="ls"><table><tr><th></th>${heads.map((h) => `<th>${h}</th>`).join('')}<th>합계</th></tr>
    ${row(home, q.home, homeScore, homeScore > awayScore)}${row(away, q.away, awayScore, awayScore > homeScore)}</table></div>`;
}

/** 하룻밤 결과 표지: "TODAY'S NBA"와 날짜·경기 수만. 결과는 넘겨서 경기별로 본다. */
function nightCover({ name, colors, league, dateLabel, count, accent = BRAND }) {
  return {
    name,
    html: frame({
      colors,
      meta: '',
      kicker: '',
      title: '',
      body: `<div class="cover">
        <div class="date">${dateLabel}</div>
        <div class="big">TODAY'S<br><span style="color:${accent}">${league}</span></div>
        <div class="sub">경기 결과 <b class="num">${count}</b>경기</div>
        <div class="swipe">넘겨서 보기 →</div>
      </div>`,
      css: `
.kicker,.title{display:none}
.cover{flex:1;display:flex;flex-direction:column;justify-content:center;padding:0 12px}
.date{font-size:40px;font-weight:700;color:rgba(255,255,255,.85)}
.big{margin-top:24px;font-size:168px;font-weight:800;line-height:.95;letter-spacing:-4px}
.big span{display:block}
.sub{margin-top:48px;font-size:44px;font-weight:700}
.sub b{font-size:56px;font-weight:800}
.swipe{position:absolute;right:60px;bottom:60px;font-size:28px;color:#CBD5E1;font-weight:700}`,
    }),
  };
}

/**
 * 표지 + 경기별 카드를 인스타 캐러셀 게시물 하나(최대 10장)로 만든다.
 * 인스타가 한 게시물에 10장까지만 받으므로 그 뒤 경기는 넣지 않는다(표지 없는
 * 분할 게시물은 만들지 않는다 — 캡션에 "(2/2)"도 붙지 않는다).
 */
function toPost(prefix, cover, slides) {
  return [cover, ...slides]
    .slice(0, 10)
    .map((c, i) => ({ ...c, name: `${prefix}-${String(i + 1).padStart(2, '0')}` }));
}

/** 그날 경기가 모두 끝났는지(취소 등으로 경기가 없으면 false). 자동 게시가 이걸 보고 올린다. */
const nightComplete = (games) => games.length > 0 && games.every((g) => g.status === 'finished');

/** 한 경기 카드(KBL). 날짜별 캐러셀은 kbl-night. */
async function gameCards(wantId) {
  const kbl = await loadKbl();
  const finished = kbl.games.filter((g) => g.status === 'finished').sort((a, b) => a.startTime.localeCompare(b.startTime));
  const game = wantId ? kbl.games.find((g) => g.id === wantId) : finished.at(-1);
  if (!game) throw new Error('경기를 찾지 못했어요');
  return [await kblSlide(kbl, game, `game-${game.id}`)];
}

async function loadKbl() {
  const [{ games }, { teams }, standings] = await Promise.all([getJson('kbl/games'), getJson('kbl/teams'), getJson('kbl/standings')]);
  const teamById = Object.fromEntries(teams.map((t) => [t.id, t]));
  const rankOf = Object.fromEntries(rankTable(standings).map((r) => [r.teamId, r]));
  return { games, teamById, rankOf };
}

async function kblSlide({ teamById, rankOf }, game, name) {
  const box = await getJson(`kbl/boxscores/${game.id}`).catch(() => ({ lines: [] }));
  const team = (id) => {
    const t = teamById[id];
    const r = rankOf[id];
    return { city: t.city, name: short(t), color: t.color, rec: r ? `${r.rank}위 · ${r.wins}승 ${r.losses}패` : null };
  };
  const extra = (id) => ({ stats: teamTotals(box.lines, id), top: topPlayer(box.lines, id) });
  return gameSlide({
    name,
    meta: `KBL 정규시즌<br>${kstLabel(new Date(game.startTime))}`,
    home: team(game.homeTeamId),
    away: team(game.awayTeamId),
    homeScore: game.homeScore,
    awayScore: game.awayScore,
    homeExtra: extra(game.homeTeamId),
    awayExtra: extra(game.awayTeamId),
  });
}

/** KBL 하룻밤 결과 캐러셀(한국 날짜, 빼면 가장 최근 경기일). */
async function kblNightCards(day) {
  const kbl = await loadKbl();
  const date = day ?? [...new Set(kbl.games.filter((g) => g.status === 'finished').map((g) => kstDay(new Date(g.startTime))))].sort().at(-1);
  const all = kbl.games.filter((g) => kstDay(new Date(g.startTime)) === date).sort((a, b) => a.startTime.localeCompare(b.startTime));
  const done = all.filter((g) => g.status === 'finished');
  if (!done.length) return [];
  const cover = nightCover({
    name: 'cover',
    colors: [BRAND, NAVY],
    league: 'KBL',
    dateLabel: `${kstLabel(new Date(`${date}T12:00:00+09:00`))} · KBL 정규시즌`,
    count: done.length,
    accent: NAVY, // 배경 절반이 브랜드 색이라 리그 이름은 남색으로(주황 위 주황 방지)
  });
  const slides = [];
  for (const g of done) slides.push(await kblSlide(kbl, g, g.id));
  return toPost(`kbl-${date}`, cover, slides);
}

/** NBA 하룻밤 결과 캐러셀(미국 날짜, 빼면 가장 최근 경기일). 무료 데이터라 선수 기록은 없고 쿼터 점수가 있으면 넣는다. */
async function nbaNightCards(wantDate) {
  const [{ games }, { teams }] = await Promise.all([getJson('nba/games'), getJson('nba/teams')]);
  const teamById = Object.fromEntries(teams.map((t) => [t.id, t]));
  const date = wantDate ?? [...new Set(games.filter((g) => g.status === 'finished').map((g) => g.date))].sort().at(-1);
  const all = games.filter((g) => g.date === date);
  const done = all.filter((g) => g.status === 'finished');
  if (!done.length) return [];
  const [, m, d] = date.split('-').map(Number);
  const meta = `NBA 정규시즌<br>${m}.${d} 경기 (미국 현지)`;
  const cover = nightCover({
    name: 'cover',
    colors: ['#1D428A', NAVY],
    league: 'NBA',
    dateLabel: `${m}.${d} (미국 현지) · NBA 정규시즌`,
    count: done.length,
  });
  const slides = done.map((g) => gameSlide({
    name: g.id,
    meta,
    home: teamById[g.homeTeamId],
    away: teamById[g.awayTeamId],
    homeScore: g.homeScore,
    awayScore: g.awayScore,
    quarters: g.quarters,
  }));
  return toPost(`nba-${date}`, cover, slides);
}

// ---------------------------------------------------------------- 오늘의 경기

async function todayCards(day = kstDay(new Date())) {
  const [{ games }, { teams }, standings] = await Promise.all([getJson('kbl/games'), getJson('kbl/teams'), getJson('kbl/standings')]);
  const teamById = Object.fromEntries(teams.map((t) => [t.id, t]));
  const rankOf = Object.fromEntries(rankTable(standings).map((r) => [r.teamId, r]));
  const todays = games
    .filter((g) => kstDay(new Date(g.startTime)) === day)
    .sort((a, b) => a.startTime.localeCompare(b.startTime));
  if (!todays.length) return [];

  const teamCell = (t, align) => {
    const r = rankOf[t.id];
    return `<div class="t ${align}"><div class="tn"><span class="chip" style="background:${t.color}"></span>${esc(short(t))}</div>
      <div class="tr dim">${r ? `${r.rank}위 · ${r.wins}승 ${r.losses}패` : ''}</div></div>`;
  };
  const time = (g) => {
    const k = new Date(new Date(g.startTime).getTime() + 9 * 3600e3);
    return `${String(k.getUTCHours()).padStart(2, '0')}:${String(k.getUTCMinutes()).padStart(2, '0')}`;
  };
  const rows = todays.map((g) => `
    <div class="row">
      ${teamCell(teamById[g.homeTeamId], 'l')}
      <div class="mid"><div class="time num">${time(g)}</div><div class="vs dim">홈 · 원정</div></div>
      ${teamCell(teamById[g.awayTeamId], 'r')}
    </div>`).join('');

  return [{
    name: `today-${day}`,
    html: frame({
      colors: [BRAND, NAVY],
      meta: `KBL 정규시즌<br>${kstLabel(new Date(`${day}T12:00:00+09:00`))}`,
      kicker: 'TODAY',
      title: `오늘의 경기 ${todays.length}`,
      body: `<div class="panel">${rows}</div>`,
      css: `
.panel{flex:0 0 auto;padding:12px 40px}
.row{display:flex;align-items:center;padding:40px 0;border-bottom:2px solid rgba(255,255,255,.12)}
.row:last-child{border-bottom:0}
.t{flex:1}.t.r{text-align:right}
.tn{font-size:46px;font-weight:800;display:flex;align-items:center;gap:16px}
.t.r .tn{flex-direction:row-reverse}
.tr{margin-top:6px;font-size:24px}
.mid{width:220px;text-align:center}
.time{font-size:52px;font-weight:800}
.vs{font-size:22px;margin-top:2px}`,
    }),
  }];
}

// ---------------------------------------------------------------- 순위

async function standingsCards() {
  const [{ teams }, standings] = await Promise.all([getJson('kbl/teams'), getJson('kbl/standings')]);
  const teamById = Object.fromEntries(teams.map((t) => [t.id, t]));
  const rows = rankTable(standings);
  const gb = (r) => (r.rank === 1 ? '-' : ((rows[0].wins - r.wins + r.losses - rows[0].losses) / 2).toFixed(1));
  const body = rows.map((r) => {
    const t = teamById[r.teamId];
    return `${r.rank === 7 ? '<div class="cut">6강 플레이오프</div>' : ''}
    <div class="row ${r.rank <= 6 ? '' : 'out'}">
      <div class="rk num">${r.rank}</div>
      <div class="tm"><span class="chip" style="background:${t.color}"></span>${esc(t.city)} ${esc(short(t))}</div>
      <div class="c num">${r.wins}</div><div class="c num">${r.losses}</div>
      <div class="c num">${r.pct.toFixed(3).replace(/^0/, '')}</div><div class="c num">${gb(r)}</div>
    </div>`;
  }).join('');
  return [{
    name: `standings-${kstDay(new Date())}`,
    html: frame({
      colors: [BRAND, NAVY],
      meta: `2026-27 정규시즌<br>${kstLabel(new Date())} 기준`,
      kicker: 'STANDINGS',
      title: 'KBL 순위',
      body: `<div class="panel"><div class="row hd dim"><div class="rk">순위</div><div class="tm">팀</div>
        <div class="c">승</div><div class="c">패</div><div class="c">승률</div><div class="c">승차</div></div>${body}</div>`,
      css: `
.row{display:flex;align-items:center;height:76px;font-size:34px;font-weight:700}
.row.hd{height:56px;font-size:24px;font-weight:600}
.row.out{color:rgba(255,255,255,.7)}
.rk{width:84px;font-weight:800}
.tm{flex:1;display:flex;align-items:center;gap:16px}
.tm .chip{height:36px}
.c{width:110px;text-align:right}
.cut{margin:4px 0;padding-top:8px;border-top:2px dashed rgba(255,255,255,.35);font-size:20px;font-weight:700;color:${BRAND}}`,
    }),
  }];
}

// ---------------------------------------------------------------- 기록 TOP 5

async function leaderCards() {
  const [{ teams }, { leaders, season }, { players }] = await Promise.all([getJson('kbl/teams'), getJson('kbl/leaders'), getJson('kbl/players')]);
  const teamById = Object.fromEntries(teams.map((t) => [t.id, t]));
  const nameOf = Object.fromEntries(players.map((p) => [p.id, p.name]));
  // 시즌 초 한두 경기만 뛴 선수가 1위에 오르지 않게, 가장 많이 뛴 선수의 절반
  // 이상 출전한 선수만 줄 세운다(카드 전용 기준. 앱 랭킹은 거르지 않는다).
  const maxGames = Math.max(...leaders.map((l) => l.gamesPlayed));
  const pool = leaders.filter((l) => l.gamesPlayed >= maxGames / 2 && nameOf[l.playerId]);
  const cats = [
    ['points', '득점', 'POINTS'],
    ['reb', '리바운드', 'REBOUNDS'],
    ['ast', '어시스트', 'ASSISTS'],
  ];
  return cats.map(([key, label, en]) => {
    const top = [...pool].sort((a, b) => b[key] - a[key]).slice(0, 5);
    const lead = teamById[top[0].teamId];
    const rows = top.map((l, i) => {
      const t = teamById[l.teamId];
      return `<div class="row ${i === 0 ? 'first' : ''}">
        <div class="rk num">${i + 1}</div>
        <div class="who"><div class="pn">${esc(nameOf[l.playerId])}</div>
          <div class="pt dim"><span class="chip" style="background:${t.color}"></span>${esc(t.city)} ${esc(short(t))} · ${l.gamesPlayed}경기</div></div>
        <div class="v num">${l[key].toFixed(1)}</div>
      </div>`;
    }).join('');
    return {
      name: `leaders-${key}`,
      html: frame({
        colors: [lead.color, NAVY],
        meta: `${esc(season ?? '')} 정규시즌<br>${kstLabel(new Date())} 기준`,
        kicker: `LEADERS · ${en}`,
        title: `${label} TOP 5`,
        body: `<div class="panel"><div class="unit dim">경기당 평균</div>${rows}</div>`,
        css: `
.panel{justify-content:space-between;padding:28px 40px}
.unit{text-align:right;font-size:22px}
.row{display:flex;align-items:center;gap:24px;padding:18px 0;border-bottom:2px solid rgba(255,255,255,.12)}
.row:last-child{border-bottom:0}
.rk{width:60px;font-size:44px;font-weight:800;color:rgba(255,255,255,.7)}
.first .rk{color:${BRAND}}
.who{flex:1}
.pn{font-size:46px;font-weight:800}
.first .pn{font-size:54px}
.pt{margin-top:4px;font-size:24px;display:flex;align-items:center;gap:12px}
.pt .chip{width:10px;height:26px}
.v{font-size:64px;font-weight:800}
.first .v{font-size:84px}`,
      }),
    };
  });
}

// ---------------------------------------------------------------- 뉴스 브리핑

async function newsCards() {
  const [{ teams }, { articles }] = await Promise.all([getJson('kbl/teams'), getJson('news/kbl')]);
  const teamByLabel = Object.fromEntries(teams.map((t) => [`${t.city} ${t.shortName}`, t]));
  const ago = (iso) => {
    const h = Math.round((Date.now() - Date.parse(iso)) / 3600e3);
    return h < 1 ? '방금 전' : h < 24 ? `${h}시간 전` : `${Math.round(h / 24)}일 전`;
  };
  // 기사는 제목과 언론사만 쓴다(본문·사진은 쓰지 않는다).
  const top = articles.slice(0, 5);
  const rows = top.map((a) => {
    const t = teamByLabel[a.team];
    return `<div class="row">
      ${t ? `<div class="tag" style="background:${t.color}">${esc(short(t))}</div>` : '<div class="tag kbl">KBL</div>'}
      <div class="hl">${esc(a.title.replace(/\s*\.\.\.$/, '…'))}</div>
      <div class="src dim">${esc(a.source)} · ${ago(a.pub_date)}</div>
    </div>`;
  }).join('');
  return [{
    name: `news-${kstDay(new Date())}`,
    html: frame({
      colors: [BRAND, NAVY],
      meta: `KBL 뉴스<br>${kstLabel(new Date())}`,
      kicker: 'NEWS',
      title: '오늘의 KBL 뉴스',
      body: `<div class="panel">${rows}</div>`,
      css: `
.panel{justify-content:space-evenly;padding:16px 40px}
.row{padding:20px 0;border-bottom:2px solid rgba(255,255,255,.12)}
.row:last-child{border-bottom:0}
.tag{display:inline-block;padding:4px 14px;border-radius:8px;font-size:22px;font-weight:800}
.tag.kbl{background:${BRAND}}
.hl{margin-top:10px;font-size:36px;font-weight:800;line-height:1.3;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden}
.src{margin-top:8px;font-size:22px}`,
    }),
  }];
}

// ---------------------------------------------------------------- 경기 일정(다음 날)

/** 한국 시각 "오전 9:00" / "오후 7:00". */
function kstTime(iso) {
  const k = new Date(Date.parse(iso) + 9 * 3600e3);
  const h = k.getUTCHours();
  return `${h < 12 ? '오전' : '오후'} ${h % 12 || 12}:${String(k.getUTCMinutes()).padStart(2, '0')}`;
}

/**
 * 하루 경기 일정 캐러셀. 1장은 표지(GAME SCHEDULE·리그·날짜·경기 수)이고, 넘기면 경기
 * 일정이 나온다(한 장에 최대 6경기, 경기가 많으면 여러 장 — 인스타 한도 10장 안).
 * 로고 대신 팀색 칸에 약칭. league: 'nba' | 'kbl'. day를 빼면 아직 시작 전 경기가 있는 가장 빠른 날.
 */
async function scheduleCards(league, day) {
  const [{ games }, { teams }] = await Promise.all([getJson(`${league}/games`), getJson(`${league}/teams`)]);
  const teamById = Object.fromEntries(teams.map((t) => [t.id, t]));
  const upcoming = games.filter((g) => g.status === 'scheduled' && g.startTime);
  const date = day ?? upcoming.map((g) => kstDay(new Date(g.startTime))).sort()[0];
  const list = upcoming.filter((g) => kstDay(new Date(g.startTime)) === date).sort((a, b) => a.startTime.localeCompare(b.startTime));
  if (!list.length) return [];
  const leagueLabel = league.toUpperCase();
  const dateLabel = kstLabel(new Date(`${date}T12:00:00+09:00`));
  // 표지 1장 + 일정 슬라이드(최대 9장). 경기가 아주 많아도 10장을 넘기지 않는다.
  const pages = scheduleChunks(list);
  const tag = `${league}-schedule-${date}`;
  const shared = { league, leagueLabel, dateLabel, teamById };
  return [
    { name: `${tag}-01`, html: scheduleCover({ ...shared, total: list.length }) },
    ...pages.map((chunk, i) => ({
      name: `${tag}-${String(i + 2).padStart(2, '0')}`,
      html: scheduleBoard({ ...shared, games: chunk, page: i + 1, pages: pages.length }),
    })),
  ];
}

/** 일정 슬라이드 한 장에 담는 경기 수. */
const SCHEDULE_PER_SLIDE = 6;

/** 경기 목록을 일정 슬라이드로 나눈다(표지 1장 + 최대 9장 = 인스타 10장 한도). */
function scheduleChunks(list, per = SCHEDULE_PER_SLIDE) {
  const pages = [];
  for (let i = 0; i < list.length && pages.length < 9; i += per) pages.push(list.slice(i, i + per));
  return pages;
}

/** 일정 카드 배경: 위쪽에 리그색을 옅게 깔고 아래로 남색(경기 카드와 같은 톤). */
const scheduleBg = (league) =>
  `body{background:radial-gradient(125% 64% at 50% 0%,${league === 'nba' ? '#2547A8' : '#9A3412'} 0%,${NAVY} 64%)}`;

/** 일정 표지: GAME SCHEDULE·리그·날짜·경기 수만. 일정은 넘겨서 본다. */
function scheduleCover({ league, leagueLabel, dateLabel, total }) {
  const accent = league === 'nba' ? '#C8102E' : BRAND;
  return frame({
    colors: league === 'nba' ? ['#1D428A', NAVY] : [BRAND, NAVY],
    meta: '',
    kicker: '',
    title: '',
    body: `<div class="cover">
      <div class="league">${leagueLabel} · 한국 시각</div>
      <div class="big">GAME<br><span>SCHEDULE</span></div>
      <div class="band"><span>${dateLabel} · <b class="num">${total}</b>경기</span></div>
      <div class="swipe">넘겨서 일정 확인 →</div>
    </div>`,
    css: `${scheduleBg(league)}
.kicker,.title{display:none}
.cover{flex:1;display:flex;flex-direction:column;justify-content:center;padding:0 12px}
.league{font-size:32px;font-weight:800;letter-spacing:9px;color:rgba(255,255,255,.8)}
.big{margin-top:26px;font-size:162px;font-weight:800;line-height:.93;letter-spacing:-6px}
.big span{color:${BRAND}}
.band{align-self:flex-start;margin-top:52px;padding:16px 44px;background:${accent};font-size:38px;font-weight:800;transform:skewX(-8deg)}
.band span{display:inline-block;transform:skewX(8deg)}
.band b{font-size:44px;font-weight:800}
.swipe{position:absolute;right:60px;bottom:64px;font-size:28px;font-weight:700;color:#CBD5E1}`,
  });
}

/**
 * 일정 본문(넘기면 뜨는 장). 팀색 칸에 약칭을 넣고 왼쪽이 원정, 오른쪽이 홈.
 * 경기 수에 따라 칸과 글자를 키우거나 줄인다(2~3경기는 크게, 5~6경기는 한눈에).
 */
function scheduleBoard({ league, leagueLabel, dateLabel, teamById, games, page, pages }) {
  const n = games.length;
  // 경기 수가 적으면 칸을 크게, 많으면 한눈에 들어오게 줄인다.
  const maxChip = n <= 3 ? 150 : n === 4 ? 108 : 92;
  const gap = 20;
  // 한 장에 들어가는 칸 높이를 어림해 그에 맞춰 칸·글자를 줄인다(배치는 flex가 맞춘다).
  const fitH = Math.min(maxChip * 2, Math.floor((873 - (n - 1) * gap) / n));
  const chip = Math.max(64, Math.min(maxChip, Math.round(fitH * 0.62)));
  const S = {
    chip,
    code: Math.round(chip * 0.34),
    time: Math.round(chip * 0.44),
    name: Math.round(chip * 0.22),
    pad: Math.round(chip * 0.34),
  };
  const teamW = S.chip + 22;
  const codeFont = (code) => {
    const len = [...code].length || 1;
    const base = league === 'nba' ? S.code : S.code * 0.75;
    // 칸 안에 넘치지 않게 글자 수로 한 번 더 줄인다(한글은 한 글자가 1em 폭).
    const fit = Math.floor((S.chip - 18) / (league === 'nba' ? len * 0.63 : len));
    return Math.min(base, fit);
  };
  // 팀 이름도 칸 밖으로 나가지 않게 줄인다(오클라호마시티처럼 긴 이름).
  const nameFont = (name) => Math.min(S.name, Math.floor((teamW + 10) / ([...name].length || 1)));
  // 팀색이 밝으면(소노 등) 흰 글씨가 안 보여서 남색 글씨로 바꾼다.
  const ink = (hex) => {
    const v = parseInt(String(hex).replace('#', ''), 16);
    const y = 0.299 * (v >> 16) + 0.587 * ((v >> 8) & 255) + 0.114 * (v & 255);
    return y > 165 ? NAVY : '#fff';
  };
  const team = (id) => {
    const t = teamById[id];
    const code = league === 'nba' ? id : short(t);
    const name = league === 'nba' ? t.name : t.city;
    return `<div class="team"><div class="chip" style="background:${t.color};color:${ink(t.color)};font-size:${codeFont(code)}px">${esc(code)}</div>
      <div class="tname" style="font-size:${nameFont(name)}px">${esc(name)}</div></div>`;
  };
  const tiles = games
    .map((g) => `<div class="tile">${team(g.awayTeamId)}<div class="time num">${kstTime(g.startTime)}</div>${team(g.homeTeamId)}</div>`)
    .join('');
  return frame({
    colors: league === 'nba' ? ['#1D428A', NAVY] : [BRAND, NAVY],
    meta: `${leagueLabel} 정규시즌<br>한국 시각`,
    kicker: pages > 1 ? `GAME SCHEDULE · ${page}/${pages}` : 'GAME SCHEDULE',
    title: `${dateLabel} · ${n}경기`,
    body: `<div class="board"><div class="stack">${tiles}</div></div>
      <div class="foot">왼쪽이 원정, 오른쪽이 홈 · 실시간 점수는 Baskit 앱에서</div>`,
    css: `${scheduleBg(league)}
.board{margin-top:34px;margin-bottom:14px;flex:1;min-height:0;display:flex}
.stack{flex:1;min-height:0;display:flex;flex-direction:column;justify-content:center;gap:${gap}px}
.tile{flex:1 1 0;max-height:${Math.round(chip * 2)}px;min-height:0;display:flex;align-items:center;justify-content:space-between;gap:16px;
  padding:0 ${S.pad}px;background:rgba(255,255,255,.07);border-radius:28px;box-shadow:inset 0 0 0 1.5px rgba(255,255,255,.12)}
.team{flex:none;width:${teamW}px;display:flex;flex-direction:column;align-items:center;gap:8px}
.chip{width:${S.chip}px;height:${S.chip}px;border-radius:${Math.round(S.chip * 0.27)}px;display:flex;align-items:center;justify-content:center;
  font-weight:800;letter-spacing:${league === 'nba' ? 1 : -0.5}px;box-shadow:inset 0 0 0 3px rgba(255,255,255,.22)}
.tname{font-weight:600;color:#CBD5E1;white-space:nowrap}
.time{flex:1;text-align:center;font-size:${S.time}px;font-weight:800;letter-spacing:-1px;white-space:nowrap}
.foot{margin-top:24px;text-align:center;font-size:24px;font-weight:600;color:#CBD5E1}`,
  });
}

// ----------------------------------------------------------------

const KINDS = {
  game: gameCards,
  'kbl-night': kblNightCards,
  'nba-night': nbaNightCards,
  today: todayCards,
  standings: standingsCards,
  leaders: leaderCards,
  news: newsCards,
  'nba-schedule': (day) => scheduleCards('nba', day),
  'kbl-schedule': (day) => scheduleCards('kbl', day),
};

async function main() {
  const [kind, arg] = process.argv.slice(2);
  const make = KINDS[kind];
  if (!make) {
    console.error(`사용: node tools/instagram/cards.js <${Object.keys(KINDS).join('|')}> [인자]`);
    process.exit(1);
  }
  const cards = await make(arg);
  if (!cards.length) return console.log('만들 카드가 없어요(오늘 경기 없음 등)');
  for (const f of await render(cards)) console.log(f);
}

if (require.main === module) {
  main().catch((e) => {
    console.error('실패:', e.message);
    process.exit(1);
  });
}

module.exports = {
  KINDS, render, frame, nightComplete, toPost, scheduleChunks, getJson, esc, short, kstLabel, kstDay, kstTime, BRAND, NAVY,
};
