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
  expandedPosts: new Set()
};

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
  $('#adminTabBtn').classList.toggle('hidden', me.role !== 'admin');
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
  applySettings();
  renderPosts();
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
  const s = state.settings || {};
  $('#appTitle').textContent = s.appTitle || 'WAVY';
  $('#appSubtitle').textContent = s.appSubtitle || '';
  $('#notice').textContent = s.notice || '';
  document.title = s.appTitle || 'WAVY';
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

function canModerate(item) {
  return item.mine || state.me?.role === 'admin';
}

// ===== 투표 =====
async function vote(kind, id, dir) {
  try {
    const action = kind === 'post' ? 'vote-post' : 'vote-comment';
    const payload = kind === 'post' ? { postId: id, dir } : { commentId: id, dir };
    const result = await api(action, { method: 'POST', body: JSON.stringify(payload) });
    updateFromFeed(result.feed);
  } catch (error) {
    alert(error.message);
  }
}
function buildVoteWidget(kind, item) {
  const wrap = document.createElement('div');
  wrap.className = 'vote-widget';
  const up = document.createElement('button');
  up.type = 'button';
  up.className = 'vote-btn up' + (item.myVote === 'up' ? ' active' : '');
  up.textContent = `👍 ${item.up || 0}`;
  up.addEventListener('click', () => vote(kind, item.id, 'up'));
  const down = document.createElement('button');
  down.type = 'button';
  down.className = 'vote-btn down' + (item.myVote === 'down' ? ' active' : '');
  down.textContent = `👎 ${item.down || 0}`;
  down.addEventListener('click', () => vote(kind, item.id, 'down'));
  wrap.append(up, down);
  return wrap;
}

// ===== 삭제 =====
async function deleteItem(kind, id) {
  if (!confirm('삭제할까요?')) return;
  try {
    const result = await api(`delete-${kind}`, { method: 'POST', body: JSON.stringify({ id }) });
    updateFromFeed(result.feed);
  } catch (error) {
    alert(error.message);
  }
}

// ===== 렌더링: 댓글 =====
function renderComment(comment, box) {
  const wrap = document.createElement('div');
  wrap.className = 'comment';

  const author = document.createElement('strong');
  author.textContent = comment.author;
  const text = document.createElement('span');
  text.textContent = ` ${comment.content}`;
  const meta = document.createElement('small');
  meta.textContent = formatDate(comment.createdAt);
  wrap.append(author, text, meta);
  wrap.append(buildVoteWidget('comment', comment));

  if (canModerate(comment)) {
    const del = document.createElement('button');
    del.className = 'danger-text';
    del.type = 'button';
    del.textContent = '삭제';
    del.addEventListener('click', () => deleteItem('comment', comment.id));
    wrap.append(del);
  }
  box.append(wrap);
}

// ===== 렌더링: 게시글 =====
function renderPosts() {
  const list = $('#postList');
  const template = $('#postTemplate');
  list.innerHTML = '';

  if (!state.posts.length) {
    showStatus('아직 글이 없어요. 첫 글을 남겨보세요!');
    return;
  }
  $('#status').classList.add('hidden');

  for (const post of state.posts) {
    const node = template.content.cloneNode(true);
    const card = $('.post-card', node);
    card.dataset.postId = post.id;
    $('.post-author', node).textContent = post.author;
    $('.date', node).textContent = formatDate(post.createdAt);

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
      del.classList.remove('hidden');
      del.addEventListener('click', () => deleteItem('post', post.id));
    }

    list.append(card);
  }
}

// ===== 렌더링: 관리자 =====
function renderAdmin() {
  const pending = $('#pendingList');
  const users = $('#userList');
  if (!pending || !users) return;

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
    const badge = u.role === 'admin' ? ' 🛡관리자' : '';
    const st = u.status === 'approved' ? '' : ` (${u.status})`;
    name.textContent = `${u.id}${badge}${st}`;
    row.append(name);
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

function openWriteModal() {
  const { body, close } = createModal('글쓰기');
  const form = document.createElement('form');
  form.className = 'modal-form';
  form.innerHTML = `
    <label class="field"><span>제목 (선택)</span><input name="title" type="text" maxlength="100" placeholder="제목" /></label>
    <label class="field"><span>내용</span><textarea name="content" rows="6" maxlength="5000" placeholder="자유롭게 적어주세요" required></textarea></label>
  `;
  const submit = document.createElement('button');
  submit.className = 'primary-btn';
  submit.type = 'submit';
  submit.textContent = '등록';
  form.append(submit);
  body.append(form);
  setTimeout(() => form.elements.content?.focus(), 0);

  form.addEventListener('submit', async event => {
    event.preventDefault();
    const content = String(form.elements.content.value || '').trim();
    const title = String(form.elements.title.value || '').trim();
    if (!content) return;
    try {
      submit.disabled = true;
      const result = await api('post', { method: 'POST', body: JSON.stringify({ title, content }) });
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

  $('#logoutBtn').addEventListener('click', doLogout);
  $('#writeBtn').addEventListener('click', openWriteModal);
  $('#refreshBtn').addEventListener('click', loadFeed);
  $$('.tab-btn').forEach(b => b.addEventListener('click', () => switchTab(b.dataset.tab)));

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
