const $ = (selector, root = document) => root.querySelector(selector);
const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];

const api = async (path, options = {}) => {
  const response = await fetch(`/api/${path}`, {
    credentials: 'same-origin',
    ...options,
    headers: { 'content-type': 'application/json', ...(options.headers || {}) }
  });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(payload.error || '요청 실패');
  return payload;
};

const state = {
  me: null,
  posts: [],
  comments: [],
  events: [],
  settings: {},
  pendingUsers: [],
  allUsers: [],
  members: [],
  expandedPosts: new Set(),
  eventView: 'calendar',
  calMonth: new Date(),
  boardFilter: 'all',
  eventFilter: 'all',
  eventPeriod: 'all',
  eventStatus: 'all',
  eventDate: '',
  rankPeriod: 'total',
  rankCategory: 'all'
};

// 지난 일정에도 참석(RSVP)을 허용할지. 과거 일정 백필용으로 임시 true.
// 백필이 끝나면 false로 바꾸면 지난 일정 참석 버튼이 다시 잠깁니다. (api.mjs의 같은 플래그도 함께 변경)
const ALLOW_PAST_RSVP = true;

const POST_CATEGORIES = ['공지사항', '자유게시판'];
const POST_CATEGORY_COLORS = { '공지사항': '#d94141', '자유게시판': '#2b7cff' };
function postCategoryColor(cat) {
  return POST_CATEGORY_COLORS[cat] || POST_CATEGORY_COLORS['자유게시판'];
}
function makeBadge(text, color) {
  const span = document.createElement('span');
  span.className = 'cat-badge';
  span.textContent = text;
  span.style.background = color;
  return span;
}
function renderFilterChips(container, cats, current, onSelect) {
  if (!container) return;
  container.innerHTML = '';
  ['all', ...cats].forEach(c => {
    const chip = document.createElement('button');
    chip.type = 'button';
    chip.className = 'filter-chip' + (current === c ? ' active' : '');
    chip.textContent = c === 'all' ? '전체' : c;
    chip.addEventListener('click', () => onSelect(c));
    container.append(chip);
  });
}
function renderBoardFilter() {
  renderFilterChips($('#boardFilter'), POST_CATEGORIES, state.boardFilter, c => {
    state.boardFilter = c; renderBoardFilter(); renderPosts();
  });
}
function renderEventFilter() {
  renderFilterChips($('#eventFilter'), EVENT_CATEGORIES, state.eventFilter, c => {
    state.eventFilter = c; renderEventFilter(); renderEvents();
  });
}

function formatDate(value) {
  if (!value) return '';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return new Intl.DateTimeFormat('ko-KR', {
    month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit'
  }).format(date);
}
function timeValue(value) {
  const t = new Date(value || 0).getTime();
  return Number.isNaN(t) ? 0 : t;
}

// ===== 화면 전환 =====
function showAuth() {
  $('#authScreen').classList.remove('hidden');
  $('#appScreen').classList.add('hidden');
}
function enterApp(me) {
  state.me = me;
  $('#authScreen').classList.add('hidden');
  $('#appScreen').classList.remove('hidden');
  $('#meName').textContent = me.id;
  $('#adminTabBtn').classList.toggle('hidden', me.role !== 'admin' && me.role !== 'staff');
  loadFeed();
}

// ===== 인증 =====
async function fetchMe() {
  try {
    const { me } = await api('me');
    return me;
  } catch {
    return null;
  }
}

function authMsg(text, isError = true) {
  const el = $('#authMsg');
  el.textContent = text || '';
  el.style.color = isError ? 'var(--danger)' : 'var(--primary-dark)';
}

async function doLogin(username, password) {
  const { me } = await api('login', { method: 'POST', body: JSON.stringify({ username, password }) });
  enterApp(me);
}

async function doRegister(username, password) {
  const result = await api('register', { method: 'POST', body: JSON.stringify({ username, password }) });
  if (result.firstAdmin) {
    enterApp(result.me);
  } else {
    authMsg('가입 신청 완료! 관리자 승인 후 로그인할 수 있어요.', false);
    switchAuthTab('login');
    $('#loginUser').value = username;
  }
}

async function doLogout() {
  try { await api('logout', { method: 'POST' }); } catch {}
  state.me = null;
  showAuth();
}

function switchAuthTab(tab) {
  const login = tab === 'login';
  $('#tabLogin').classList.toggle('active', login);
  $('#tabRegister').classList.toggle('active', !login);
  $('#loginForm').classList.toggle('hidden', !login);
  $('#registerForm').classList.toggle('hidden', login);
  authMsg('');
}

// ===== 피드 =====
function updateFromFeed(feed) {
  if (feed.me) state.me = feed.me;
  state.posts = feed.posts || [];
  state.comments = feed.comments || [];
  state.events = feed.events || [];
  state.settings = feed.settings || {};
  state.pendingUsers = feed.pendingUsers || [];
  state.allUsers = feed.allUsers || [];
  state.members = feed.members || [];
  applySettings();
  renderBoardFilter();
  renderPosts();
  renderEventFilter();
  renderEvents();
  renderMembers();
  renderRanking();
  renderAdmin();
}

async function loadFeed() {
  showStatus('불러오는 중...');
  try {
    const feed = await api('feed');
    updateFromFeed(feed);
  } catch (error) {
    if (/로그인/.test(error.message)) { showAuth(); return; }
    showStatus(`불러오기 실패: ${error.message}`, true);
  }
}

function applySettings() {
  // 제목/소제목/공지는 index.html에 적은 정적 문구를 그대로 사용합니다.
  document.title = 'WAVY';
}

function showStatus(message, isError = false) {
  const el = $('#status');
  el.textContent = message;
  el.style.color = isError ? 'var(--danger)' : '';
  el.classList.remove('hidden');
}

function commentsFor(postId) {
  return state.comments
    .filter(c => c.postId === postId)
    .sort((a, b) => timeValue(a.createdAt) - timeValue(b.createdAt));
}

function eventCommentsFor(eventId) {
  return state.comments
    .filter(c => c.eventId === eventId)
    .sort((a, b) => timeValue(a.createdAt) - timeValue(b.createdAt));
}

const ROLE_LABELS = { admin: '관리자', staff: '운영자', member: '일반회원', user: '일반회원' };
function roleLabel(r) { return ROLE_LABELS[r] || '일반회원'; }

function canModerate(item) {
  return item.mine || state.me?.role === 'admin' || state.me?.role === 'staff';
}

// ===== 투표 =====
async function vote(kind, id, dir, onChange) {
  try {
    const action = kind === 'post' ? 'vote-post' : 'vote-comment';
    const payload = kind === 'post' ? { postId: id, dir } : { commentId: id, dir };
    const result = await api(action, { method: 'POST', body: JSON.stringify(payload) });
    updateFromFeed(result.feed);
    onChange?.();
  } catch (error) {
    alert(error.message);
  }
}
function buildVoteWidget(kind, item, onChange) {
  const wrap = document.createElement('div');
  wrap.className = 'vote-widget';
  const up = document.createElement('button');
  up.type = 'button';
  up.className = 'vote-btn up' + (item.myVote === 'up' ? ' active' : '');
  up.textContent = `👍 ${item.up || 0}`;
  up.addEventListener('click', () => vote(kind, item.id, 'up', onChange));
  const down = document.createElement('button');
  down.type = 'button';
  down.className = 'vote-btn down' + (item.myVote === 'down' ? ' active' : '');
  down.textContent = `👎 ${item.down || 0}`;
  down.addEventListener('click', () => vote(kind, item.id, 'down', onChange));
  wrap.append(up, down);
  return wrap;
}

// ===== 삭제 =====
async function deleteItem(kind, id, onChange) {
  if (!confirm('삭제할까요?')) return;
  try {
    const result = await api(`delete-${kind}`, { method: 'POST', body: JSON.stringify({ id }) });
    updateFromFeed(result.feed);
    onChange?.();
  } catch (error) {
    alert(error.message);
  }
}

// ===== 렌더링: 댓글 =====
function renderComment(comment, box, onChange) {
  const wrap = document.createElement('div');
  wrap.className = 'comment';

  const author = document.createElement('strong');
  author.textContent = comment.author;
  const text = document.createElement('span');
  text.textContent = ` ${comment.content}`;
  const meta = document.createElement('small');
  meta.textContent = formatDate(comment.createdAt);
  wrap.append(author, text, meta);
  wrap.append(buildVoteWidget('comment', comment, onChange));

  if (canModerate(comment)) {
    const del = document.createElement('button');
    del.className = 'danger-text';
    del.type = 'button';
    del.textContent = '삭제';
    del.addEventListener('click', () => deleteItem('comment', comment.id, onChange));
    wrap.append(del);
  }
  box.append(wrap);
}

// ===== 렌더링: 게시글 =====
function renderPosts() {
  const list = $('#postList');
  const template = $('#postTemplate');
  list.innerHTML = '';

  const filtered = (state.boardFilter === 'all'
    ? state.posts
    : state.posts.filter(p => p.category === state.boardFilter))
    // 공지사항을 항상 위로 (같은 분류 안에서는 서버 정렬=최신순 유지)
    .slice().sort((a, b) => (a.category === '공지사항' ? 0 : 1) - (b.category === '공지사항' ? 0 : 1));

  if (!filtered.length) {
    showStatus(state.posts.length ? '이 분류에는 글이 없어요.' : '아직 글이 없어요. 첫 글을 남겨보세요!');
    return;
  }
  $('#status').classList.add('hidden');

  for (const post of filtered) {
    const node = template.content.cloneNode(true);
    const card = $('.post-card', node);
    card.dataset.postId = post.id;
    $('.post-author', node).textContent = post.author;
    $('.post-left-meta', node).prepend(makeBadge(post.category, postCategoryColor(post.category)));
    $('.date', node).textContent = formatDate(post.createdAt) + (post.edited ? ' (수정됨)' : '');

    const titleEl = $('.post-title', node);
    if (post.title) titleEl.textContent = post.title; else titleEl.remove();
    $('.post-content', node).textContent = post.content || '';
    $('.post-votes', node).append(buildVoteWidget('post', post));

    const box = $('.comments', node);
    const comments = commentsFor(post.id);
    comments.forEach(c => renderComment(c, box));

    const label = comments.length ? `💬 댓글 ${comments.length}개` : '💬 아직 댓글이 없어요';
    const countEl = $('.comment-count', node);
    const open = state.expandedPosts.has(post.id);
    card.classList.toggle('comments-open', open);
    const paint = () => {
      countEl.textContent = `${label}  ${card.classList.contains('comments-open') ? '▾' : '▸'}`;
    };
    paint();
    countEl.addEventListener('click', () => {
      const nowOpen = !card.classList.contains('comments-open');
      card.classList.toggle('comments-open', nowOpen);
      if (nowOpen) state.expandedPosts.add(post.id); else state.expandedPosts.delete(post.id);
      paint();
    });

    const form = $('.comment-form', node);
    form.addEventListener('submit', async event => {
      event.preventDefault();
      const content = String(form.elements.content.value || '').trim();
      if (!content) return;
      try {
        form.querySelector('button').disabled = true;
        const result = await api('comment', { method: 'POST', body: JSON.stringify({ postId: post.id, content }) });
        state.expandedPosts.add(post.id);
        updateFromFeed(result.feed);
      } catch (error) {
        alert(error.message);
      } finally {
        form.querySelector('button').disabled = false;
      }
    });

    const del = $('.delete-post', node);
    if (canModerate(post)) {
      const edit = document.createElement('button');
      edit.className = 'edit-text';
      edit.type = 'button';
      edit.textContent = '수정';
      edit.addEventListener('click', () => openWriteModal(post));
      del.parentNode.insertBefore(edit, del);
      del.classList.remove('hidden');
      del.addEventListener('click', () => deleteItem('post', post.id));
    }

    list.append(card);
  }
}

// ===== 렌더링: 멤버 (모두 볼 수 있음) =====
function memberRow(u) {
  const row = document.createElement('div');
  row.className = 'user-row clickable';
  const name = document.createElement('span');
  name.className = 'user-name';
  name.textContent = u.id + (u.id === state.me?.id ? ' (나)' : '');

  const right = document.createElement('div');
  right.className = 'member-right';
  const stat = document.createElement('span');
  stat.className = 'member-stat';
  stat.textContent = `이번달 ${u.month || 0} · 총 ${u.total || 0}`;
  stat.title = '일정 참석(✅) 횟수 · 이번 달 / 전체';
  const badge = document.createElement('span');
  badge.className = 'role-badge';
  badge.textContent = roleLabel(u.role);
  right.append(stat, badge);
  row.append(name, right);
  row.addEventListener('click', () => openMemberDetail(u));
  return row;
}

function renderMembers() {
  const host = $('#memberList');
  if (!host) return;
  const active = state.members.filter(u => (u.month || 0) > 0);
  const ghosts = state.members.filter(u => (u.month || 0) === 0);

  const count = $('#memberCount');
  if (count) count.textContent = `${state.members.length}명`;
  host.innerHTML = '';
  active.forEach(u => host.append(memberRow(u)));

  const ghostHost = $('#ghostList');
  const ghostPanel = $('#ghostPanel');
  const ghostCount = $('#ghostCount');
  if (ghostHost) {
    ghostHost.innerHTML = '';
    ghosts.forEach(u => ghostHost.append(memberRow(u)));
  }
  if (ghostCount) ghostCount.textContent = `${ghosts.length}명`;
  if (ghostPanel) ghostPanel.classList.toggle('hidden', ghosts.length === 0);
}

const COUNTED_CATEGORIES = new Set(['방탈출', '크라임씬', '보드게임']);

async function setMemberCount(userId, total) {
  try {
    const result = await api('set-count', { method: 'POST', body: JSON.stringify({ userId, total }) });
    updateFromFeed(result.feed);
    const fresh = state.members.find(m => m.id === userId);
    document.querySelector('.modal-overlay')?.remove();
    if (fresh) openMemberDetail(fresh);
  } catch (error) {
    alert(error.message);
  }
}

function openMemberDetail(member) {
  const { body } = createModal(`${member.id} · ${roleLabel(member.role)}`);
  const todayKey = ymd(new Date());
  const attended = [];
  state.events.forEach(e => {
    if (eventDateKey(e.start) >= todayKey) return; // 지난 일정만 참여 내역에 포함
    if (e.federation) {
      (e.parts || []).forEach(p => {
        if (COUNTED_CATEGORIES.has(p.category) && (p.going || []).includes(member.id)) attended.push({ category: p.category, start: e.start });
      });
    } else if (COUNTED_CATEGORIES.has(e.category) && (e.going || []).includes(member.id)) {
      attended.push({ category: e.category, start: e.start });
    }
  });
  attended.sort((a, b) => timeValue(b.start) - timeValue(a.start));
  const base = member.base || 0;
  const total = member.total || 0;

  const sum = document.createElement('p');
  sum.className = 'help';
  sum.textContent = `참여 내역 (방탈출·크라임씬·보드게임) · 총 ${total}회`;
  body.append(sum);

  // 카테고리별 횟수 (실제 참석 기준)
  const catRow = document.createElement('div');
  catRow.className = 'cat-counts';
  ['방탈출', '크라임씬', '보드게임'].forEach(c => {
    const n = attended.filter(e => e.category === c).length;
    const item = document.createElement('div');
    item.className = 'cat-count-item';
    item.append(categoryBadge(c));
    const num = document.createElement('span');
    num.className = 'cat-count-num';
    num.textContent = `${n}회`;
    item.append(num);
    catRow.append(item);
  });
  body.append(catRow);

  // 월별 (실제 참석)
  const groups = {};
  attended.forEach(e => {
    const ym = String(e.start).slice(0, 7);
    (groups[ym] = groups[ym] || []).push(e);
  });
  Object.keys(groups).sort().reverse().forEach(ym => {
    const [y, m] = ym.split('-');
    const row = document.createElement('div');
    row.className = 'month-row';
    row.textContent = `${y}년 ${Number(m)}월 · ${groups[ym].length}회`;
    body.append(row);
  });

  // 이전(수동) 기록
  if (base) {
    const row = document.createElement('div');
    row.className = 'month-row base-row';
    row.textContent = `이전 참여 기록 · ${base > 0 ? '+' : ''}${base}회`;
    body.append(row);
  }
  if (!attended.length && !base) {
    const p = document.createElement('p');
    p.className = 'help';
    p.textContent = '아직 참여한 일정이 없어요.';
    body.append(p);
  }

  // 관리자: 총 횟수 수정 (이후 일정 참석마다 +1)
  if (state.me?.role === 'admin') {
    const form = document.createElement('form');
    form.className = 'count-edit';
    const label = document.createElement('span');
    label.className = 'count-edit-label';
    label.textContent = '총 횟수 수정';
    const input = document.createElement('input');
    input.type = 'number';
    input.min = '0';
    input.value = String(total);
    input.className = 'count-input';
    const btn = document.createElement('button');
    btn.className = 'primary-btn';
    btn.type = 'submit';
    btn.textContent = '저장';
    form.append(label, input, btn);
    form.addEventListener('submit', event => {
      event.preventDefault();
      setMemberCount(member.id, Number(input.value));
    });
    body.append(form);
  }
}

// ===== 내 정보 팝업 (오른쪽 상단 아이디 클릭) =====
function openMyProfile() {
  const me = state.me;
  if (!me) return;
  const mine = state.members.find(m => m.id === me.id);
  const total = mine?.total || 0;
  const month = mine?.month || 0;

  const { body, close } = createModal(me.id);

  const roleRow = document.createElement('div');
  roleRow.className = 'detail-badge';
  roleRow.append(makeBadge(roleLabel(me.role), '#6c8196'));
  body.append(roleRow);

  // 참여 통계 (총 / 이번 달)
  const stats = document.createElement('div');
  stats.className = 'profile-stats';
  const tile = (label, value) => {
    const t = document.createElement('div');
    t.className = 'profile-stat';
    const v = document.createElement('span');
    v.className = 'profile-stat-num';
    v.textContent = `${value}회`;
    const l = document.createElement('span');
    l.className = 'profile-stat-label';
    l.textContent = label;
    t.append(v, l);
    return t;
  };
  stats.append(tile('총 참여', total), tile('이번 달', month));
  body.append(stats);

  // 내가 참석(✅) 눌러놓은 다가오는 일정
  const heading = document.createElement('h4');
  heading.className = 'event-comments-title';
  heading.textContent = '✅ 참석 예정인 일정';
  body.append(heading);

  const todayKey = ymd(new Date());
  const attending = [];
  state.events.forEach(ev => {
    if (eventDateKey(ev.start) < todayKey) return; // 다가오는 일정만
    if (ev.federation) {
      (ev.parts || []).forEach(p => { if (p.myRsvp === 'yes') attending.push({ ev, part: p }); });
    } else if (ev.myRsvp === 'yes') {
      attending.push({ ev, part: null });
    }
  });
  attending.sort((a, b) => timeValue(a.ev.start) - timeValue(b.ev.start));

  if (!attending.length) {
    const empty = document.createElement('p');
    empty.className = 'help';
    empty.textContent = '참석 예정인 다가오는 일정이 없어요.';
    body.append(empty);
  } else {
    const list = document.createElement('div');
    list.className = 'day-event-list';
    attending.forEach(({ ev, part }) => {
      const cat = part ? part.category : ev.category;
      const row = document.createElement('button');
      row.type = 'button';
      row.className = 'day-event-row';
      row.style.borderLeftColor = ev.federation ? FED_COLOR : categoryColor(cat);
      const when = document.createElement('span');
      when.className = 'day-event-time';
      when.textContent = eventWhenLabel(ev);
      const title = document.createElement('span');
      title.className = 'day-event-title';
      title.textContent = ev.title + (part && part.name ? ` · ${part.name}` : '');
      row.append(when, categoryBadge(cat), title);
      if (ev.closed) row.append(makeBadge('🔒 마감', '#6c8196'));
      row.addEventListener('click', () => { close(); openEventDetail(ev); });
      list.append(row);
    });
    body.append(list);
  }
}

// ===== 렌더링: 랭킹 =====
function computeRanking(period, category) {
  // period: 'total' | 'month', category: 'all' | 방탈출/크라임씬/보드게임
  if (category === 'all') {
    return state.members.map(m => ({ id: m.id, role: m.role, count: period === 'month' ? (m.month || 0) : (m.total || 0) }));
  }
  const todayKey = ymd(new Date());
  const curYm = todayKey.slice(0, 7);
  const counts = {};
  state.members.forEach(m => { counts[m.id] = 0; });
  const add = (uid, start) => {
    if (!(uid in counts)) return;
    if (eventDateKey(start) >= todayKey) return; // 오늘·미래 일정 제외 (지난 일정만)
    if (period === 'month' && String(start).slice(0, 7) !== curYm) return;
    counts[uid] += 1;
  };
  state.events.forEach(e => {
    if (e.federation) {
      (e.parts || []).forEach(p => { if (p.category === category) (p.going || []).forEach(n => add(n, e.start)); });
    } else if (e.category === category) {
      (e.going || []).forEach(n => add(n, e.start));
    }
  });
  return state.members.map(m => ({ id: m.id, role: m.role, count: counts[m.id] || 0 }));
}

function renderRanking() {
  const host = $('#rankList');
  if (!host) return;

  // 기간 칩
  const periodBox = $('#rankPeriod');
  if (periodBox) {
    periodBox.innerHTML = '';
    [['total', '전체'], ['month', '이번 달']].forEach(([val, label]) => {
      const chip = document.createElement('button');
      chip.type = 'button';
      chip.className = 'filter-chip' + (state.rankPeriod === val ? ' active' : '');
      chip.textContent = label;
      chip.addEventListener('click', () => { state.rankPeriod = val; renderRanking(); });
      periodBox.append(chip);
    });
  }
  // 카테고리 칩
  renderFilterChips($('#rankCategory'), ['방탈출', '크라임씬', '보드게임'], state.rankCategory, c => {
    state.rankCategory = c; renderRanking();
  });

  const data = computeRanking(state.rankPeriod, state.rankCategory)
    .filter(x => x.count > 0)
    .sort((a, b) => b.count - a.count || a.id.localeCompare(b.id));

  host.innerHTML = '';
  if (!data.length) {
    host.innerHTML = '<p class="help">아직 참여 기록이 없어요.</p>';
    return;
  }
  let rank = 0;
  let prev = null;
  data.forEach((x, i) => {
    if (x.count !== prev) { rank = i + 1; prev = x.count; }
    const row = document.createElement('div');
    row.className = 'rank-row' + (rank <= 3 ? ` top top${rank}` : '');
    const medal = rank === 1 ? '🥇' : rank === 2 ? '🥈' : rank === 3 ? '🥉' : `${rank}`;
    const rk = document.createElement('span');
    rk.className = 'rank-num';
    rk.textContent = medal;
    const nm = document.createElement('span');
    nm.className = 'rank-name';
    nm.textContent = x.id + (x.id === state.me?.id ? ' (나)' : '');
    const cnt = document.createElement('span');
    cnt.className = 'rank-count';
    cnt.textContent = `${x.count}회`;
    row.append(rk, nm, cnt);
    row.addEventListener('click', () => {
      const m = state.members.find(mm => mm.id === x.id);
      if (m) openMemberDetail(m);
    });
    host.append(row);
  });
}

// ===== 렌더링: 관리자 =====
function renderAdmin() {
  const pending = $('#pendingList');
  const users = $('#userList');
  if (!pending || !users) return;
  // 전체 사용자(등급 변경·삭제)는 관리자만
  $('#userMgmtPanel')?.classList.toggle('hidden', state.me?.role !== 'admin');

  pending.innerHTML = '';
  if (!state.pendingUsers.length) {
    pending.innerHTML = '<p class="help">승인 대기 중인 신청이 없어요.</p>';
  } else {
    for (const u of state.pendingUsers) {
      const row = document.createElement('div');
      row.className = 'user-row';
      const name = document.createElement('span');
      name.className = 'user-name';
      name.textContent = `${u.id} · ${formatDate(u.createdAt)}`;
      const approve = document.createElement('button');
      approve.className = 'primary-btn';
      approve.type = 'button';
      approve.textContent = '승인';
      approve.addEventListener('click', () => adminUser('approve-user', u.id));
      const reject = document.createElement('button');
      reject.className = 'danger-light-btn';
      reject.type = 'button';
      reject.textContent = '거절';
      reject.addEventListener('click', () => { if (confirm(`${u.id} 신청을 거절할까요?`)) adminUser('reject-user', u.id); });
      const actions = document.createElement('div');
      actions.className = 'row gap';
      actions.append(approve, reject);
      row.append(name, actions);
      pending.append(row);
    }
  }

  users.innerHTML = '';
  for (const u of state.allUsers) {
    const row = document.createElement('div');
    row.className = 'user-row';
    const name = document.createElement('span');
    name.className = 'user-name';
    const st = u.status === 'approved' ? '' : ` · ${u.status}`;
    const isMe = u.id === state.me?.id;
    name.textContent = `${u.id}${isMe ? ' (나)' : ''}${st}`;
    row.append(name);

    const actions = document.createElement('div');
    actions.className = 'row gap wrap';
    if (isMe) {
      const badge = document.createElement('span');
      badge.className = 'role-badge';
      badge.textContent = roleLabel(u.role);
      actions.append(badge);
    } else {
      const sel = document.createElement('select');
      sel.className = 'role-select';
      [['admin', '관리자'], ['staff', '운영자'], ['member', '일반회원']].forEach(([val, label]) => {
        const opt = document.createElement('option');
        opt.value = val;
        opt.textContent = label;
        if (val === u.role || (val === 'member' && !['admin', 'staff'].includes(u.role))) opt.selected = true;
        sel.append(opt);
      });
      sel.addEventListener('change', () => setUserRole(u.id, sel.value));
      const del = document.createElement('button');
      del.className = 'danger-light-btn';
      del.type = 'button';
      del.textContent = '삭제';
      del.addEventListener('click', () => deleteUser(u.id));
      actions.append(sel, del);
    }
    row.append(actions);
    users.append(row);
  }
}

async function adminUser(action, userId) {
  try {
    const result = await api(action, { method: 'POST', body: JSON.stringify({ userId }) });
    updateFromFeed(result.feed);
  } catch (error) {
    alert(error.message);
  }
}

async function setUserRole(userId, role) {
  try {
    const result = await api('set-role', { method: 'POST', body: JSON.stringify({ userId, role }) });
    updateFromFeed(result.feed);
  } catch (error) {
    alert(error.message);
    renderAdmin();
  }
}

async function deleteUser(userId) {
  if (!confirm(`${userId} 사용자를 삭제할까요? 되돌릴 수 없어요.`)) return;
  try {
    const result = await api('delete-user', { method: 'POST', body: JSON.stringify({ userId }) });
    updateFromFeed(result.feed);
  } catch (error) {
    alert(error.message);
  }
}

// ===== 일정 =====
function ymd(date) {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}
function eventDateKey(start) {
  const m = String(start).match(/^(\d{4})-(\d{2})-(\d{2})/);
  return m ? `${m[1]}-${m[2]}-${m[3]}` : '';
}
function eventTimeLabel(ev) {
  if (ev.allDay) return '종일';
  const m = String(ev.start).match(/T(\d{2}):(\d{2})/);
  return m ? `${m[1]}:${m[2]}` : '';
}
function eventWhenLabel(ev) {
  const key = eventDateKey(ev.start);
  if (!key) return String(ev.start);
  const [y, m, d] = key.split('-').map(Number);
  const dow = '일월화수목금토'[new Date(y, m - 1, d).getDay()];
  const time = ev.allDay ? '종일' : eventTimeLabel(ev);
  return `${m}/${d}(${dow}) ${time}`.trim();
}

const EVENT_CATEGORIES = ['방탈출', '크라임씬', '보드게임', '기타'];
const CATEGORY_COLORS = {
  '방탈출': '#2b7cff',
  '크라임씬': '#b5485f',
  '보드게임': '#22a06b',
  '기타': '#6c8196'
};
function categoryColor(cat) {
  return CATEGORY_COLORS[cat] || CATEGORY_COLORS['기타'];
}
function categoryBadge(cat) {
  const span = document.createElement('span');
  span.className = 'cat-badge';
  span.textContent = cat || '기타';
  span.style.background = categoryColor(cat);
  return span;
}

// 기간(날짜 기준)과 상태(마감 여부)는 서로 독립된 필터 → 각 그룹에서 하나씩 골라 AND로 조합
const EVENT_PERIODS = [['all', '전체'], ['upcoming', '다가오는'], ['past', '지난']];
const EVENT_STATUSES = [['all', '전체'], ['open', '모집중'], ['closed', '마감']];
function renderEventPeriod() {
  const c = $('#eventPeriod');
  if (c) {
    c.innerHTML = '';
    EVENT_PERIODS.forEach(([val, label]) => {
      const chip = document.createElement('button');
      chip.type = 'button';
      chip.className = 'filter-chip' + (!state.eventDate && state.eventPeriod === val ? ' active' : '');
      chip.textContent = label;
      chip.addEventListener('click', () => {
        state.eventPeriod = val;
        state.eventDate = '';
        const inp = $('#eventDateInput'); if (inp) inp.value = '';
        renderEvents();
      });
      c.append(chip);
    });
  }
  const s = $('#eventStatus');
  if (s) {
    s.innerHTML = '';
    EVENT_STATUSES.forEach(([val, label]) => {
      const chip = document.createElement('button');
      chip.type = 'button';
      chip.className = 'filter-chip' + (state.eventStatus === val ? ' active' : '');
      chip.textContent = label;
      chip.addEventListener('click', () => {
        state.eventStatus = val;
        renderEvents();
      });
      s.append(chip);
    });
  }
}

function renderEvents() {
  const cal = state.eventView !== 'list';
  $('#calendarView').classList.toggle('hidden', !cal);
  $('#listView').classList.toggle('hidden', cal);
  $('#eventDateBar').classList.toggle('hidden', cal);
  $('#viewCalendar').classList.toggle('active', cal);
  $('#viewList').classList.toggle('active', !cal);
  if (cal) {
    renderCalendar();
  } else {
    renderEventPeriod();
    renderEventList();
  }
}

function makeBtn(text, onClick, className = 'cal-nav') {
  const b = document.createElement('button');
  b.type = 'button';
  b.className = className;
  b.textContent = text;
  b.addEventListener('click', onClick);
  return b;
}

function renderCalendar() {
  const host = $('#calendarView');
  host.innerHTML = '';
  const view = state.calMonth;
  const year = view.getFullYear();
  const month = view.getMonth();
  const first = new Date(year, month, 1);
  const daysInMonth = new Date(year, month + 1, 0).getDate();
  const startDow = first.getDay();
  const todayKey = ymd(new Date());

  const header = document.createElement('div');
  header.className = 'cal-header';
  const title = document.createElement('div');
  title.className = 'cal-title';
  title.textContent = `${year}년 ${month + 1}월`;
  header.append(
    makeBtn('‹', () => { state.calMonth = new Date(year, month - 1, 1); renderCalendar(); }),
    title,
    makeBtn('›', () => { state.calMonth = new Date(year, month + 1, 1); renderCalendar(); }),
    makeBtn('오늘', () => { state.calMonth = new Date(); renderCalendar(); }, 'cal-today secondary-btn')
  );
  host.append(header);

  const wd = document.createElement('div');
  wd.className = 'cal-weekdays';
  ['일', '월', '화', '수', '목', '금', '토'].forEach((d, i) => {
    const s = document.createElement('span');
    s.textContent = d;
    if (i === 0) s.classList.add('sun');
    if (i === 6) s.classList.add('sat');
    wd.append(s);
  });
  host.append(wd);

  const byDate = {};
  filteredEvents().forEach(ev => {
    const k = eventDateKey(ev.start);
    if (k) (byDate[k] = byDate[k] || []).push(ev);
  });

  const grid = document.createElement('div');
  grid.className = 'cal-grid';
  const totalCells = Math.ceil((startDow + daysInMonth) / 7) * 7;
  for (let i = 0; i < totalCells; i++) {
    const dayNum = i - startDow + 1;
    const cell = document.createElement('div');
    cell.className = 'cal-cell';
    if (dayNum < 1 || dayNum > daysInMonth) { cell.classList.add('empty'); grid.append(cell); continue; }
    const dateObj = new Date(year, month, dayNum);
    const key = ymd(dateObj);
    const num = document.createElement('div');
    num.className = 'cal-day';
    num.textContent = dayNum;
    if (dateObj.getDay() === 0) num.classList.add('sun');
    if (dateObj.getDay() === 6) num.classList.add('sat');
    if (key === todayKey) cell.classList.add('today');
    cell.append(num);

    const evs = (byDate[key] || []).sort((a, b) => String(a.start).localeCompare(String(b.start)));
    evs.slice(0, 3).forEach(ev => {
      const chip = document.createElement('div');
      chip.className = 'cal-event';
      chip.textContent = (ev.federation ? '🔗 ' : '') + ev.title;
      chip.style.background = ev.federation ? FED_COLOR : categoryColor(ev.category);
      chip.addEventListener('click', e => { e.stopPropagation(); openEventDetail(ev); });
      cell.append(chip);
    });
    if (evs.length > 3) {
      const more = document.createElement('div');
      more.className = 'cal-more';
      more.textContent = `+${evs.length - 3}`;
      more.addEventListener('click', e => { e.stopPropagation(); openDayEvents(key, evs); });
      cell.append(more);
    }
    cell.addEventListener('click', () => openDayEvents(key, evs));
    grid.append(cell);
  }
  host.append(grid);
}

const FED_COLOR = '#7c5cff';
function eventHasCategory(e, cat) {
  return e.federation ? (e.parts || []).some(p => p.category === cat) : e.category === cat;
}
function eventGoingNames(e) {
  return e.federation ? [...new Set((e.parts || []).flatMap(p => p.going || []))] : (e.going || []);
}
function filteredEvents() {
  return state.eventFilter === 'all'
    ? state.events
    : state.events.filter(e => eventHasCategory(e, state.eventFilter));
}

function listFilteredEvents() {
  let evs = filteredEvents();
  const today = ymd(new Date());
  if (state.eventDate) {
    evs = evs.filter(e => eventDateKey(e.start) === state.eventDate);
  } else if (state.eventPeriod === 'upcoming') {
    evs = evs.filter(e => eventDateKey(e.start) >= today);
  } else if (state.eventPeriod === 'past') {
    evs = evs.filter(e => eventDateKey(e.start) < today);
  }
  // 상태(마감 여부) 필터는 기간과 독립적으로 AND 적용
  if (state.eventStatus === 'open') evs = evs.filter(e => !e.closed);
  else if (state.eventStatus === 'closed') evs = evs.filter(e => e.closed);
  return evs;
}

function renderEventList() {
  const host = $('#listView');
  host.innerHTML = '';
  const evs = listFilteredEvents();
  if (!evs.length) {
    host.innerHTML = `<div class="panel"><p class="help">${state.events.length ? '조건에 맞는 일정이 없어요.' : '등록된 일정이 없어요. 「일정 추가」를 눌러보세요.'}</p></div>`;
    return;
  }
  const sorted = [...evs].sort((a, b) => timeValue(a.start) - timeValue(b.start));
  const todayKey = ymd(new Date());
  for (const ev of sorted) {
    const card = document.createElement('div');
    card.className = 'event-card';
    if (eventDateKey(ev.start) < todayKey) card.classList.add('past');

    const when = document.createElement('div');
    when.className = 'event-when';
    when.textContent = eventWhenLabel(ev);

    const body = document.createElement('div');
    body.className = 'event-body';
    const titleRow = document.createElement('div');
    titleRow.className = 'event-title-row';
    const t = document.createElement('span');
    t.className = 'event-title';
    t.textContent = ev.title;
    titleRow.append(ev.federation ? makeBadge('🔗 연방', FED_COLOR) : categoryBadge(ev.category), t);
    if (ev.closed) titleRow.append(makeBadge('🔒 마감', '#6c8196'));
    const meta = document.createElement('div');
    meta.className = 'event-meta';
    meta.textContent = [ev.location, `🙂 ${ev.author}`].filter(Boolean).join(' · ');
    body.append(titleRow, meta);
    if (ev.federation) {
      const partsBox = document.createElement('div');
      partsBox.className = 'event-parts';
      (ev.parts || []).forEach(p => {
        const prow = document.createElement('div');
        prow.className = 'event-part-row';
        prow.append(categoryBadge(p.category));
        if (p.name) {
          const nm = document.createElement('span');
          nm.className = 'event-part-name';
          nm.textContent = p.name;
          prow.append(nm);
        }
        const pcap = p.capacity || 0;
        const pfull = pcap > 0 && p.going.length >= pcap;
        const att = document.createElement('span');
        att.className = 'event-part-att';
        att.textContent = p.going.length
          ? `✅ ${p.going.length}${pcap ? `/${pcap}` : ''}${pfull ? ' 마감' : ''}: ${p.going.join(', ')}`
          : (pcap ? `✅ 0/${pcap}` : '참석자 없음');
        prow.append(att);
        partsBox.append(prow);
      });
      body.append(partsBox);
    } else {
      const cap = ev.capacity || 0;
      const goingNames = ev.going || [];
      const full = cap > 0 && goingNames.length >= cap;
      if (goingNames.length || cap) {
        const att = document.createElement('div');
        att.className = 'event-attendees';
        att.textContent = `✅ 참석 ${goingNames.length}${cap ? `/${cap}` : ''}${full ? ' · 마감' : ''}${goingNames.length ? `: ${goingNames.join(', ')}` : ''}`;
        body.append(att);
      }
    }
    if (ev.description) {
      const desc = document.createElement('p');
      desc.className = 'event-desc';
      desc.textContent = ev.description;
      body.append(desc);
    }

    card.append(when, body);
    if (canModerate(ev)) {
      const del = document.createElement('button');
      del.className = 'danger-text';
      del.type = 'button';
      del.textContent = '삭제';
      del.addEventListener('click', () => deleteItem('event', ev.id));
      card.append(del);
    }
    card.addEventListener('click', e => { if (e.target.tagName !== 'BUTTON') openEventDetail(ev); });
    host.append(card);
  }
}

async function doRsvp(eventId, status, partId) {
  try {
    const result = await api('rsvp', { method: 'POST', body: JSON.stringify({ eventId, status, partId }) });
    updateFromFeed(result.feed); // 상태·배경 목록만 갱신 (모달은 그대로)
    return true;
  } catch (error) {
    alert(error.message);
    return false;
  }
}

// 모달을 다시 만들지 않고, 이 참석 박스만 제자리에서 갱신
function buildRsvpBox(ev, part, lockReason) {
  const box = document.createElement('div');
  box.className = 'rsvp-box';

  const render = () => {
    const freshEv = state.events.find(e => e.id === ev.id) || ev;
    const target = part ? ((freshEv.parts || []).find(p => p.id === part.id) || part) : freshEv;
    box.innerHTML = '';
    const cap = target.capacity || 0;
    const full = cap > 0 && target.going.length >= cap;

    if (lockReason) {
      const note = document.createElement('p');
      note.className = 'help';
      note.textContent = lockReason;
      box.append(note);
    } else {
      const btns = document.createElement('div');
      btns.className = 'rsvp-btns';
      [['yes', '✅ 참석'], ['maybe', '🤔 미정'], ['no', '❌ 불참']].forEach(([st, label]) => {
        const b = document.createElement('button');
        b.type = 'button';
        const blockedFull = st === 'yes' && full && target.myRsvp !== 'yes';
        b.className = 'rsvp-btn' + (target.myRsvp === st ? ` active ${st}` : '');
        b.textContent = blockedFull ? '✅ 마감' : label;
        b.disabled = blockedFull;
        b.addEventListener('click', async () => {
          [...btns.children].forEach(c => { c.disabled = true; });
          const ok = await doRsvp(ev.id, st, part ? part.id : undefined);
          if (ok) render();
          else [...btns.children].forEach(c => { c.disabled = false; });
        });
        btns.append(b);
      });
      box.append(btns);
    }

    const summary = document.createElement('div');
    summary.className = 'rsvp-summary';
    const line = (label, names, count) => {
      const p = document.createElement('p');
      p.className = 'rsvp-line';
      const b = document.createElement('b');
      b.textContent = `${label} ${names ? names.length : count}`;
      p.append(b);
      if (names && names.length) p.append(document.createTextNode(` · ${names.join(', ')}`));
      summary.append(p);
    };
    const goP = document.createElement('p');
    goP.className = 'rsvp-line';
    const goB = document.createElement('b');
    goB.textContent = `✅ 참석 ${target.going.length}${cap ? `/${cap}` : ''}${full ? ' · 마감' : ''}`;
    goP.append(goB);
    if (target.going.length) goP.append(document.createTextNode(` · ${target.going.join(', ')}`));
    summary.append(goP);
    line('🤔 미정', target.maybe);
    line('❌ 불참', null, target.notGoing);
    box.append(summary);
  };

  render();
  return box;
}

// 달력에서 '+N' 클릭 시: 그 날의 일정 전체를 목록으로 보여주는 팝업
function openDayEvents(dateKey, evs) {
  const [y, m, d] = dateKey.split('-').map(Number);
  const dow = '일월화수목금토'[new Date(y, m - 1, d).getDay()];
  const { body, close } = createModal(`${m}월 ${d}일 (${dow}) 일정 ${evs.length}건`);

  if (!evs.length) {
    const empty = document.createElement('p');
    empty.className = 'help';
    empty.textContent = '이 날은 등록된 일정이 없어요.';
    body.append(empty);
  } else {
    const list = document.createElement('div');
    list.className = 'day-event-list';
    evs.forEach(ev => {
      const row = document.createElement('button');
      row.type = 'button';
      row.className = 'day-event-row';
      row.style.borderLeftColor = ev.federation ? FED_COLOR : categoryColor(ev.category);

      const time = document.createElement('span');
      time.className = 'day-event-time';
      time.textContent = ev.allDay ? '종일' : (eventTimeLabel(ev) || '');

      const title = document.createElement('span');
      title.className = 'day-event-title';
      title.textContent = ev.title.length > 15 ? ev.title.slice(0, 15) + '...' : ev.title;
      title.title = ev.title; // 전체 제목은 툴팁으로

      row.append(time, ev.federation ? makeBadge('🔗 연방', FED_COLOR) : categoryBadge(ev.category), title);
      if (ev.closed) row.append(makeBadge('🔒 마감', '#6c8196'));
      row.addEventListener('click', () => { close(); openEventDetail(ev); });
      list.append(row);
    });
    body.append(list);
  }

  const addBtn = document.createElement('button');
  addBtn.className = 'primary-btn';
  addBtn.type = 'button';
  addBtn.textContent = '+ 이 날에 일정 추가';
  addBtn.addEventListener('click', () => { close(); openEventModal(dateKey); });
  const closeBtn = document.createElement('button');
  closeBtn.className = 'secondary-btn close-btn';
  closeBtn.type = 'button';
  closeBtn.textContent = '닫기';
  closeBtn.addEventListener('click', close);
  const footer = document.createElement('div');
  footer.className = 'modal-footer';
  footer.append(addBtn, closeBtn);
  body.append(footer);
}

// 일정 상세 모달 안의 댓글 영역 (게시글 댓글 인프라 재사용)
function buildEventComments(ev) {
  const wrap = document.createElement('div');
  wrap.className = 'event-comments';
  const heading = document.createElement('h4');
  heading.className = 'event-comments-title';
  const list = document.createElement('div');
  list.className = 'comments modal-comments';
  wrap.append(heading, list);

  const render = () => {
    const items = eventCommentsFor(ev.id);
    heading.textContent = items.length ? `💬 댓글 ${items.length}` : '💬 댓글';
    list.innerHTML = '';
    items.forEach(c => renderComment(c, list, render));
  };
  render();

  const form = document.createElement('form');
  form.className = 'comment-form';
  const input = document.createElement('input');
  input.name = 'content';
  input.type = 'text';
  input.placeholder = '댓글 달기';
  input.maxLength = 1000;
  input.required = true;
  const btn = document.createElement('button');
  btn.type = 'submit';
  btn.textContent = '등록';
  form.append(input, btn);
  form.addEventListener('submit', async event => {
    event.preventDefault();
    const content = input.value.trim();
    if (!content) return;
    try {
      btn.disabled = true;
      const result = await api('event-comment', { method: 'POST', body: JSON.stringify({ eventId: ev.id, content }) });
      updateFromFeed(result.feed);
      input.value = '';
      render();
    } catch (error) {
      alert(error.message);
    } finally {
      btn.disabled = false;
    }
  });
  wrap.append(form);
  return wrap;
}

function openEventDetail(ev) {
  const { body, close } = createModal(ev.title || '일정');
  const badgeRow = document.createElement('div');
  badgeRow.className = 'detail-badge';
  badgeRow.append(ev.federation ? makeBadge('🔗 연방', FED_COLOR) : categoryBadge(ev.category));
  if (ev.closed) badgeRow.append(makeBadge('🔒 마감', '#6c8196'));
  body.append(badgeRow);
  const add = (label, val) => {
    if (!val) return;
    const p = document.createElement('p');
    p.className = 'detail-row';
    const b = document.createElement('b');
    b.textContent = `${label} `;
    p.append(b, document.createTextNode(val));
    body.append(p);
  };
  add('🗓', eventWhenLabel(ev));
  add('📍', ev.location);
  add('🙂', ev.author);
  if (ev.description) {
    const desc = document.createElement('p');
    desc.className = 'event-desc';
    desc.textContent = ev.description;
    body.append(desc);
  }

  // ---- 참석 여부 ----
  const past = eventDateKey(ev.start) < ymd(new Date());
  const lockReason = ev.closed
    ? '작성자가 참석을 마감했어요.'
    : ((!ALLOW_PAST_RSVP && past) ? '지난 일정이라 참석 변경은 할 수 없어요.' : '');
  if (ev.federation) {
    (ev.parts || []).forEach(part => {
      const block = document.createElement('div');
      block.className = 'part-block';
      const head = document.createElement('div');
      head.className = 'part-head';
      head.append(categoryBadge(part.category));
      if (part.name) {
        const nm = document.createElement('span');
        nm.className = 'part-name';
        nm.textContent = part.name;
        head.append(nm);
      }
      block.append(head, buildRsvpBox(ev, part, lockReason));
      body.append(block);
    });
  } else {
    body.append(buildRsvpBox(ev, null, lockReason));
  }

  // ---- 댓글 ----
  body.append(buildEventComments(ev));

  const footer = document.createElement('div');
  footer.className = 'modal-footer';
  if (canModerate(ev)) {
    const closeToggle = document.createElement('button');
    closeToggle.className = 'secondary-btn del-small';
    closeToggle.type = 'button';
    closeToggle.textContent = ev.closed ? '🔓 마감 해제' : '🔒 참석 마감';
    closeToggle.addEventListener('click', async () => {
      try {
        closeToggle.disabled = true;
        const result = await api('close-event', { method: 'POST', body: JSON.stringify({ id: ev.id, closed: !ev.closed }) });
        updateFromFeed(result.feed);
        const fresh = state.events.find(e => e.id === ev.id);
        close();
        if (fresh) openEventDetail(fresh);
      } catch (error) {
        alert(error.message);
        closeToggle.disabled = false;
      }
    });
    footer.append(closeToggle);
    const edit = document.createElement('button');
    edit.className = 'edit-text del-small';
    edit.type = 'button';
    edit.textContent = '수정';
    edit.addEventListener('click', () => { close(); openEventModal(null, ev); });
    footer.append(edit);
    const del = document.createElement('button');
    del.className = 'danger-text del-small';
    del.type = 'button';
    del.textContent = '삭제';
    del.addEventListener('click', async () => { await deleteItem('event', ev.id); close(); });
    footer.append(del);
  }
  const closeBtn = document.createElement('button');
  closeBtn.className = 'secondary-btn close-btn';
  closeBtn.type = 'button';
  closeBtn.textContent = '닫기';
  closeBtn.addEventListener('click', close);
  footer.append(closeBtn);
  body.append(footer);
}

function openEventModal(prefillDate, editEvent) {
  const editing = !!editEvent;
  const { body, close } = createModal(editing ? '일정 수정' : '일정 추가');
  const form = document.createElement('form');
  form.className = 'modal-form';
  const date = editing ? (eventDateKey(editEvent.start) || ymd(new Date())) : (prefillDate || ymd(new Date()));
  const selCat = editing && !editEvent.federation ? editEvent.category : '';
  const catOptions = EVENT_CATEGORIES.map(c => `<option value="${c}"${c === selCat ? ' selected' : ''}>${c}</option>`).join('');
  form.innerHTML = `
    <label class="checkbox-field"><input name="federation" type="checkbox" /> <span>🔗 연방모드 (한 일정에 여러 카테고리)</span></label>
    <div class="single-cat">
      <label class="field"><span>카테고리</span><select name="category">${catOptions}</select></label>
      <label class="field"><span>참석 정원 (0 = 무제한)</span><input name="capacity" type="number" min="0" value="0" /></label>
    </div>
    <div class="fed-parts hidden">
      <div class="field"><span>카테고리 슬롯 (각각 참석·정원을 따로 받아요)</span></div>
      <div class="parts-list"></div>
      <button type="button" class="secondary-btn add-part">+ 슬롯 추가</button>
    </div>
    <label class="field"><span>제목</span><input name="title" type="text" maxlength="100" placeholder="일정 제목" required /></label>
    <label class="checkbox-field"><input name="allDay" type="checkbox" /> <span>종일</span></label>
    <label class="field"><span>날짜</span><input name="date" type="date" value="${date}" required /></label>
    <label class="field time-field"><span>시간</span><input name="time" type="time" value="19:00" /></label>
    <label class="field"><span>장소 (선택)</span><input name="location" type="text" maxlength="100" placeholder="장소" /></label>
    <label class="field"><span>설명 (선택)</span><textarea name="description" rows="3" maxlength="1000" placeholder="설명"></textarea></label>
  `;
  const submit = document.createElement('button');
  submit.className = 'primary-btn';
  submit.type = 'submit';
  submit.textContent = editing ? '수정' : '등록';
  form.append(submit);
  body.append(form);

  const partsList = $('.parts-list', form);
  const addPart = (part = {}) => {
    const row = document.createElement('div');
    row.className = 'part-row';
    if (part.id) row.dataset.partId = part.id;
    const sel = document.createElement('select');
    sel.className = 'part-cat';
    EVENT_CATEGORIES.forEach(c => {
      const o = document.createElement('option');
      o.value = c; o.textContent = c;
      if (c === (part.category || '방탈출')) o.selected = true;
      sel.append(o);
    });
    const nameInput = document.createElement('input');
    nameInput.className = 'part-name-input';
    nameInput.type = 'text';
    nameInput.placeholder = '이름(선택)';
    nameInput.maxLength = 40;
    nameInput.value = part.name || '';
    const capInput = document.createElement('input');
    capInput.className = 'part-cap-input';
    capInput.type = 'number';
    capInput.min = '0';
    capInput.value = String(part.capacity || 0);
    capInput.title = '정원(0=무제한)';
    const rm = document.createElement('button');
    rm.type = 'button';
    rm.className = 'danger-light-btn part-rm';
    rm.textContent = '×';
    rm.addEventListener('click', () => row.remove());
    row.append(sel, nameInput, capInput, rm);
    partsList.append(row);
  };

  const fed = form.elements.federation;
  const syncFed = () => {
    const on = fed.checked;
    $('.single-cat', form).classList.toggle('hidden', on);
    $('.fed-parts', form).classList.toggle('hidden', !on);
    if (on && !partsList.children.length) { addPart({ category: '방탈출' }); addPart({ category: '방탈출' }); }
  };
  fed.addEventListener('change', syncFed);
  $('.add-part', form).addEventListener('click', () => addPart());

  const allDay = form.elements.allDay;
  const timeField = $('.time-field', form);
  const syncTime = () => timeField.classList.toggle('hidden', allDay.checked);
  allDay.addEventListener('change', syncTime);

  // 수정 모드 프리필
  if (editing) {
    form.elements.title.value = editEvent.title || '';
    form.elements.allDay.checked = !!editEvent.allDay;
    form.elements.location.value = editEvent.location || '';
    form.elements.description.value = editEvent.description || '';
    const tm = String(editEvent.start).match(/T(\d{2}:\d{2})/);
    if (tm) form.elements.time.value = tm[1];
    if (editEvent.federation) {
      fed.checked = true;
      (editEvent.parts || []).forEach(p => addPart(p));
    } else {
      form.elements.capacity.value = String(editEvent.capacity || 0);
    }
    fed.disabled = true; // 수정 시 모드 전환 불가
  }
  syncFed();
  syncTime();

  form.addEventListener('submit', async event => {
    event.preventDefault();
    const title = form.elements.title.value.trim();
    const d = form.elements.date.value;
    if (!title || !d) return;
    const start = allDay.checked ? d : `${d}T${form.elements.time.value || '00:00'}`;
    const common = {
      title, start, allDay: allDay.checked,
      location: form.elements.location.value.trim(),
      description: form.elements.description.value.trim()
    };
    let payload;
    if (fed.checked) {
      const parts = [...partsList.querySelectorAll('.part-row')].map(r => ({
        id: r.dataset.partId || undefined,
        category: $('.part-cat', r).value,
        name: $('.part-name-input', r).value.trim(),
        capacity: Number($('.part-cap-input', r).value) || 0
      }));
      if (!parts.length) { alert('연방모드는 슬롯을 1개 이상 남겨 주세요.'); return; }
      payload = { ...common, federation: true, parts };
    } else {
      payload = { ...common, category: form.elements.category.value, capacity: Number(form.elements.capacity.value) || 0 };
    }
    try {
      submit.disabled = true;
      const result = editing
        ? await api('edit-event', { method: 'POST', body: JSON.stringify({ id: editEvent.id, ...payload }) })
        : await api('event', { method: 'POST', body: JSON.stringify(payload) });
      updateFromFeed(result.feed);
      close();
    } catch (error) {
      alert(error.message);
    } finally {
      submit.disabled = false;
    }
  });
}

// ===== 모달 (글쓰기) =====
function createModal(titleText) {
  const overlay = document.createElement('div');
  overlay.className = 'modal-overlay';
  const modal = document.createElement('div');
  modal.className = 'modal';
  const head = document.createElement('div');
  head.className = 'modal-head';
  const title = document.createElement('h3');
  title.textContent = titleText;
  const closeBtn = document.createElement('button');
  closeBtn.className = 'ghost-btn';
  closeBtn.type = 'button';
  closeBtn.textContent = '닫기';
  head.append(title, closeBtn);
  const body = document.createElement('div');
  body.className = 'modal-body';
  modal.append(head, body);
  overlay.append(modal);
  document.body.append(overlay);
  const close = () => { overlay.remove(); document.removeEventListener('keydown', onEsc); };
  function onEsc(e) { if (e.key === 'Escape') close(); }
  closeBtn.addEventListener('click', close);
  overlay.addEventListener('click', e => { if (e.target === overlay) close(); });
  document.addEventListener('keydown', onEsc);
  return { body, close };
}

function openWriteModal(post) {
  const editing = !!post;
  const { body, close } = createModal(editing ? '글 수정' : '글쓰기');
  const form = document.createElement('form');
  form.className = 'modal-form';
  const canNotice = state.me?.role === 'admin' || state.me?.role === 'staff';
  const writable = canNotice ? POST_CATEGORIES : POST_CATEGORIES.filter(c => c !== '공지사항');
  const selCat = editing ? post.category : '자유게시판';
  const catOptions = writable.map(c => `<option value="${c}"${c === selCat ? ' selected' : ''}>${c}</option>`).join('');
  form.innerHTML = `
    <label class="field"><span>카테고리</span><select name="category">${catOptions}</select></label>
    <label class="field"><span>제목 (선택)</span><input name="title" type="text" maxlength="100" placeholder="제목" /></label>
    <label class="field"><span>내용</span><textarea name="content" rows="6" maxlength="5000" placeholder="자유롭게 적어주세요" required></textarea></label>
  `;
  if (editing) {
    form.elements.title.value = post.title || '';
    form.elements.content.value = post.content || '';
  }
  const submit = document.createElement('button');
  submit.className = 'primary-btn';
  submit.type = 'submit';
  submit.textContent = editing ? '수정' : '등록';
  form.append(submit);
  body.append(form);
  setTimeout(() => form.elements.content?.focus(), 0);

  form.addEventListener('submit', async event => {
    event.preventDefault();
    const content = String(form.elements.content.value || '').trim();
    const title = String(form.elements.title.value || '').trim();
    const category = form.elements.category.value;
    if (!content) return;
    try {
      submit.disabled = true;
      const result = editing
        ? await api('edit-post', { method: 'POST', body: JSON.stringify({ id: post.id, title, content, category }) })
        : await api('post', { method: 'POST', body: JSON.stringify({ title, content, category }) });
      updateFromFeed(result.feed);
      close();
    } catch (error) {
      alert(error.message);
    } finally {
      submit.disabled = false;
    }
  });
}

// ===== 탭 =====
function switchTab(tab) {
  $$('.tab-btn').forEach(b => b.classList.toggle('active', b.dataset.tab === tab));
  $('#tab-board').classList.toggle('hidden', tab !== 'board');
  $('#tab-events').classList.toggle('hidden', tab !== 'events');
  $('#tab-members').classList.toggle('hidden', tab !== 'members');
  $('#tab-ranking').classList.toggle('hidden', tab !== 'ranking');
  $('#tab-admin').classList.toggle('hidden', tab !== 'admin');
}

// ===== 다크모드 =====
function applyTheme(theme) {
  document.documentElement.setAttribute('data-theme', theme);
  const btn = $('#themeToggle');
  if (btn) btn.textContent = theme === 'dark' ? '☀️' : '🌙';
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.setAttribute('content', theme === 'dark' ? '#0f172a' : '#2b7cff');
}
function initTheme() {
  const saved = localStorage.getItem('wavyTheme');
  const prefersDark = window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches;
  applyTheme(saved || (prefersDark ? 'dark' : 'light'));
}

// ===== 앱 설치 =====
let deferredInstallPrompt = null;
const isIos = () => /iphone|ipad|ipod/i.test(navigator.userAgent);
const isStandalone = () =>
  window.matchMedia('(display-mode: standalone)').matches || window.navigator.standalone === true;
window.addEventListener('beforeinstallprompt', event => {
  event.preventDefault();
  deferredInstallPrompt = event;
  $('#installBtn')?.classList.remove('hidden');
});
window.addEventListener('appinstalled', () => {
  deferredInstallPrompt = null;
  $('#installBtn')?.classList.add('hidden');
});
function setupInstall() {
  const btn = $('#installBtn');
  if (!btn || isStandalone()) return;
  if (isIos()) btn.classList.remove('hidden');
  btn.addEventListener('click', async () => {
    if (deferredInstallPrompt) {
      deferredInstallPrompt.prompt();
      await deferredInstallPrompt.userChoice;
      deferredInstallPrompt = null;
      btn.classList.add('hidden');
    } else if (isIos()) {
      alert('아이폰: 하단 공유 버튼(⬆️) → "홈 화면에 추가"를 누르면 앱처럼 설치돼요.');
    } else {
      alert('브라우저 메뉴에서 "앱 설치" 또는 "홈 화면에 추가"를 선택하면 돼요.');
    }
  });
}

// ===== 이벤트 바인딩 =====
function bindGlobal() {
  $('#tabLogin').addEventListener('click', () => switchAuthTab('login'));
  $('#tabRegister').addEventListener('click', () => switchAuthTab('register'));

  $('#loginForm').addEventListener('submit', async event => {
    event.preventDefault();
    try {
      await doLogin($('#loginUser').value.trim(), $('#loginPass').value);
    } catch (error) {
      authMsg(error.message);
    }
  });
  $('#registerForm').addEventListener('submit', async event => {
    event.preventDefault();
    try {
      await doRegister($('#regUser').value.trim(), $('#regPass').value);
    } catch (error) {
      authMsg(error.message);
    }
  });

  $('#meName').addEventListener('click', openMyProfile);
  $('#logoutBtn').addEventListener('click', doLogout);
  $('#writeBtn').addEventListener('click', () => openWriteModal());
  $('#refreshBtn').addEventListener('click', loadFeed);
  $$('.tab-btn').forEach(b => b.addEventListener('click', () => switchTab(b.dataset.tab)));

  $('#addEventBtn').addEventListener('click', () => openEventModal());
  $('#viewCalendar').addEventListener('click', () => { state.eventView = 'calendar'; renderEvents(); });
  $('#viewList').addEventListener('click', () => { state.eventView = 'list'; renderEvents(); });
  $('#eventDateInput').addEventListener('change', e => { state.eventDate = e.target.value; renderEvents(); });
  $('#eventDateClear').addEventListener('click', () => {
    state.eventDate = '';
    $('#eventDateInput').value = '';
    renderEvents();
  });

  $('#themeToggle').addEventListener('click', () => {
    const next = document.documentElement.getAttribute('data-theme') === 'dark' ? 'light' : 'dark';
    localStorage.setItem('wavyTheme', next);
    applyTheme(next);
  });
}

// ===== 부팅 =====
async function boot() {
  initTheme();
  bindGlobal();
  setupInstall();
  const me = await fetchMe();
  if (me) enterApp(me); else showAuth();
}

if ('serviceWorker' in navigator) {
  window.addEventListener('load', () => navigator.serviceWorker.register('/sw.js').catch(console.warn));
}
boot();
