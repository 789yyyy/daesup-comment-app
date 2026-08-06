import { getStore } from '@netlify/blobs';
import { createHmac, scryptSync, randomBytes, timingSafeEqual } from 'node:crypto';

const STORE_NAME = 'wavy-free-board';
const DATA_KEY = 'data';
const SESSION_TTL_DAYS = 7;
const COOKIE_NAME = 'wavy_sid';
const EVENT_CATEGORIES = ['방탈출', '크라임씬', '보드게임', '기타'];
const COUNTED_EVENT_CATEGORIES = new Set(['방탈출', '크라임씬', '보드게임']); // 참여 카운트 대상(기타 제외)
const POST_CATEGORIES = ['공지사항', '자유게시판'];

// 지난 일정에도 참석(RSVP)을 허용할지. 과거 일정 백필용으로 임시 true.
// 백필이 끝나면 false로 바꾸면 다시 지난 일정 참석이 막힙니다.
const ALLOW_PAST_RSVP = true;

// KST 기준 오늘 날짜(YYYY-MM-DD). 이 날짜 이전(지난) 일정만 참여로 집계.
function kstToday() {
  return new Date(Date.now() + 9 * 3600000).toISOString().slice(0, 10);
}

// 사용자의 실제 이벤트 참석 총합(카운트 대상 카테고리, RSVP yes, 지난 일정만). 연방은 슬롯별 합산.
function actualEventCount(data, userId) {
  const todayKst = kstToday();
  let n = 0;
  for (const e of data.events) {
    if (e.status === '숨김') continue;
    if (String(e.start).slice(0, 10) >= todayKst) continue; // 오늘·미래 일정 제외
    if (e.federation) {
      for (const p of e.parts || []) {
        if (COUNTED_EVENT_CATEGORIES.has(p.category) && (p.attendance || {})[userId] === 'yes') n += 1;
      }
    } else if (COUNTED_EVENT_CATEGORIES.has(e.category) && (e.attendance || {})[userId] === 'yes') {
      n += 1;
    }
  }
  return n;
}

function sessionSecret() {
  return process.env.SESSION_SECRET || 'dev-insecure-secret-change-me';
}

const baseHeaders = {
  'content-type': 'application/json; charset=utf-8',
  'cache-control': 'no-store'
};

function json(payload, status = 200, extra = {}) {
  return new Response(JSON.stringify(payload), { status, headers: { ...baseHeaders, ...extra } });
}

function nowISO() {
  return new Date().toISOString();
}

function makeId(prefix) {
  const id = crypto?.randomUUID?.() || `${Date.now()}-${Math.random().toString(16).slice(2)}`;
  return `${prefix}_${id}`;
}

function cleanText(value, max = 1000) {
  return String(value ?? '').replace(/\r\n/g, '\n').trim().slice(0, max);
}

function oneLine(value, max = 200) {
  return String(value ?? '').replace(/\s+/g, ' ').trim().slice(0, max);
}

// 정원(참석 최대 인원). 0 또는 미지정 = 무제한
function capNum(value) {
  const n = Math.floor(Number(value));
  return Number.isFinite(n) && n > 0 ? n : 0;
}

// ===== 비밀번호 해시 (scrypt + 랜덤 솔트) =====
function hashPassword(password, salt) {
  return scryptSync(String(password), salt, 64).toString('hex');
}

function verifyPassword(password, salt, expectedHex) {
  const actual = Buffer.from(hashPassword(password, salt), 'hex');
  const expected = Buffer.from(String(expectedHex || ''), 'hex');
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

// ===== 세션 토큰 (HMAC 서명, 상태 비저장) =====
function b64url(buf) {
  return Buffer.from(buf).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
function b64urlDecode(str) {
  return Buffer.from(String(str).replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8');
}
function signToken(userId) {
  const payload = { uid: userId, exp: Date.now() + SESSION_TTL_DAYS * 86400000 };
  const body = b64url(JSON.stringify(payload));
  const sig = createHmac('sha256', sessionSecret()).update(body).digest('base64url');
  return `${body}.${sig}`;
}
function verifyToken(token) {
  if (!token || typeof token !== 'string' || !token.includes('.')) return null;
  const [body, sig] = token.split('.');
  const expected = createHmac('sha256', sessionSecret()).update(body).digest('base64url');
  if (sig !== expected) return null;
  try {
    const payload = JSON.parse(b64urlDecode(body));
    if (!payload.uid || !payload.exp || Date.now() > payload.exp) return null;
    return payload.uid;
  } catch {
    return null;
  }
}

function parseCookies(req) {
  const raw = req.headers.get('cookie') || '';
  const out = {};
  raw.split(';').forEach(part => {
    const idx = part.indexOf('=');
    if (idx < 0) return;
    out[part.slice(0, idx).trim()] = decodeURIComponent(part.slice(idx + 1).trim());
  });
  return out;
}

function sessionCookie(token, url) {
  const secure = url.protocol === 'https:' ? ' Secure;' : '';
  const maxAge = SESSION_TTL_DAYS * 86400;
  return `${COOKIE_NAME}=${encodeURIComponent(token)}; HttpOnly; Path=/; SameSite=Lax;${secure} Max-Age=${maxAge}`;
}
function clearCookie(url) {
  const secure = url.protocol === 'https:' ? ' Secure;' : '';
  return `${COOKIE_NAME}=; HttpOnly; Path=/; SameSite=Lax;${secure} Max-Age=0`;
}

// ===== 저장소 =====
function defaultData() {
  return {
    version: 3,
    settings: {
      appTitle: 'WAVY',
      appSubtitle: '우리끼리 나누는 자유게시판 · 일정',
      notice: '서로 존중하며 자유롭게 이야기해요.'
    },
    users: [],
    posts: [],
    comments: [],
    events: [],
    votes: { post: {}, comment: {} }
  };
}

async function getData() {
  const store = getStore({ name: STORE_NAME, consistency: 'strong' });
  const data = await store.get(DATA_KEY, { type: 'json', consistency: 'strong' });
  const seed = defaultData();
  if (!data || typeof data !== 'object') {
    await store.setJSON(DATA_KEY, seed);
    return seed;
  }
  return {
    ...seed,
    ...data,
    settings: { ...seed.settings, ...(data.settings || {}) },
    users: Array.isArray(data.users) ? data.users : [],
    posts: Array.isArray(data.posts) ? data.posts : [],
    comments: Array.isArray(data.comments) ? data.comments : [],
    events: Array.isArray(data.events) ? data.events : [],
    votes: {
      post: (data.votes && data.votes.post) || {},
      comment: (data.votes && data.votes.comment) || {}
    }
  };
}

async function saveData(data) {
  const store = getStore({ name: STORE_NAME, consistency: 'strong' });
  data.updatedAt = nowISO();
  await store.setJSON(DATA_KEY, data);
  return data;
}

async function readBody(req) {
  try {
    return await req.json();
  } catch {
    return {};
  }
}

function getAction(url) {
  const fromQuery = url.searchParams.get('action');
  if (fromQuery) return fromQuery;
  const parts = url.pathname.split('/').filter(Boolean);
  const apiIndex = parts.lastIndexOf('api');
  if (apiIndex >= 0 && parts[apiIndex + 1]) return parts[apiIndex + 1];
  return 'feed';
}

// ===== 현재 사용자 =====
function currentUser(req, data) {
  const token = parseCookies(req)[COOKIE_NAME];
  const uid = verifyToken(token);
  if (!uid) return null;
  const user = data.users.find(u => u.id === uid);
  if (!user || user.status !== 'approved') return null;
  return user;
}

function publicUser(user) {
  if (!user) return null;
  return { id: user.id, role: user.role, status: user.status };
}

// ===== 투표 집계 =====
function tallyVotes(votesMap, id, uid) {
  const votes = (votesMap && votesMap[id]) || {};
  const values = Object.values(votes);
  return {
    up: values.filter(v => v === 'up').length,
    down: values.filter(v => v === 'down').length,
    myVote: uid ? (votes[uid] || null) : null
  };
}

function timeValue(value) {
  const t = new Date(value || 0).getTime();
  return Number.isNaN(t) ? 0 : t;
}

// ===== 공개 피드 데이터 =====
function feedData(data, user) {
  const admin = user?.role === 'admin';
  const uid = user?.id || '';
  // 아이디가 곧 이름이자 표시이름. 사용자가 삭제됐으면 표시만 대체.
  const nameOf = id => (data.users.some(u => u.id === id) ? id : '(삭제된 사용자)');

  const posts = data.posts
    .filter(p => p.status !== '숨김')
    .sort((a, b) => timeValue(b.createdAt) - timeValue(a.createdAt))
    .map(p => {
      const v = tallyVotes(data.votes.post, p.id, uid);
      return {
        id: p.id,
        authorId: p.authorId,
        author: nameOf(p.authorId),
        title: p.title || '',
        category: p.category || '자유게시판',
        content: p.content || '',
        createdAt: p.createdAt,
        edited: Boolean(p.editedAt),
        mine: p.authorId === uid,
        up: v.up, down: v.down, myVote: v.myVote
      };
    });
  const visibleIds = new Set(posts.map(p => p.id));
  const visibleEventIds = new Set(data.events.filter(e => e.status !== '숨김').map(e => e.id));
  const comments = data.comments
    .filter(c => c.status !== '숨김' && (visibleIds.has(c.postId) || visibleEventIds.has(c.eventId)))
    .sort((a, b) => timeValue(a.createdAt) - timeValue(b.createdAt))
    .map(c => {
      const v = tallyVotes(data.votes.comment, c.id, uid);
      return {
        id: c.id,
        postId: c.postId,
        eventId: c.eventId,
        authorId: c.authorId,
        author: nameOf(c.authorId),
        content: c.content || '',
        createdAt: c.createdAt,
        mine: c.authorId === uid,
        up: v.up, down: v.down, myVote: v.myVote
      };
    });
  const summarize = att => {
    const entries = Object.entries(att || {});
    return {
      going: entries.filter(([, s]) => s === 'yes').map(([id]) => nameOf(id)),
      maybe: entries.filter(([, s]) => s === 'maybe').map(([id]) => nameOf(id)),
      notGoing: entries.filter(([, s]) => s === 'no').length,
      myRsvp: uid ? ((att || {})[uid] || null) : null
    };
  };
  const events = data.events
    .filter(e => e.status !== '숨김')
    .sort((a, b) => timeValue(a.start) - timeValue(b.start))
    .map(e => {
      const common = {
        id: e.id,
        authorId: e.authorId,
        author: nameOf(e.authorId),
        title: e.title || '',
        start: e.start,
        end: e.end || '',
        allDay: Boolean(e.allDay),
        location: e.location || '',
        description: e.description || '',
        edited: Boolean(e.editedAt),
        closed: Boolean(e.closed),
        mine: e.authorId === uid
      };
      if (e.federation) {
        return {
          ...common,
          federation: true,
          parts: (e.parts || []).map(p => ({ id: p.id, category: p.category, name: p.name || '', capacity: capNum(p.capacity), ...summarize(p.attendance) }))
        };
      }
      return { ...common, category: e.category || '기타', capacity: capNum(e.capacity), ...summarize(e.attendance) };
    });

  const staffOrAdmin = admin || user?.role === 'staff';
  const roleOrder = { admin: 0, staff: 1 };
  // 참여 = 지난 일정에 참석(RSVP 'yes')한 횟수. 이번 달(KST 기준)/전체
  const kstNow = new Date(Date.now() + 9 * 3600000);
  const curYm = `${kstNow.getUTCFullYear()}-${String(kstNow.getUTCMonth() + 1).padStart(2, '0')}`;
  const todayKst = kstNow.toISOString().slice(0, 10);
  // 오늘·미래 일정은 아직 '참석 예정'이라 집계 제외, 지난 일정만 카운트
  const visibleEvents = data.events.filter(e => e.status !== '숨김' && String(e.start).slice(0, 10) < todayKst);
  const participation = user => {
    let actual = 0;
    let month = 0;
    const inMonth = e => String(e.start).slice(0, 7) === curYm;
    const hit = e => { actual += 1; if (inMonth(e)) month += 1; };
    for (const e of visibleEvents) {
      if (e.federation) {
        for (const p of e.parts || []) {
          if (COUNTED_EVENT_CATEGORIES.has(p.category) && (p.attendance || {})[user.id] === 'yes') hit(e);
        }
      } else if (COUNTED_EVENT_CATEGORIES.has(e.category) && (e.attendance || {})[user.id] === 'yes') {
        hit(e);
      }
    }
    const base = Number(user.countAdjust) || 0; // 관리자 수동 조정(이전 기록)
    return { month, total: actual + base, base };
  };
  const result = {
    settings: data.settings,
    me: publicUser(user),
    posts, comments, events,
    // 모든 회원이 보는 멤버 목록(승인된 사용자, 등급·참여횟수)
    members: data.users
      .filter(u => u.status === 'approved')
      .sort((a, b) => (roleOrder[a.role] ?? 2) - (roleOrder[b.role] ?? 2) || a.id.localeCompare(b.id))
      .map(u => ({ id: u.id, role: u.role, ...participation(u) }))
  };
  // 대기 목록: 관리자·운영자 / 전체 사용자(등급관리): 관리자만
  if (staffOrAdmin) {
    result.pendingUsers = data.users
      .filter(u => u.status === 'pending')
      .map(u => ({ id: u.id, createdAt: u.createdAt }));
  }
  if (admin) {
    result.allUsers = data.users
      .map(u => ({ id: u.id, role: u.role, status: u.status, createdAt: u.createdAt }));
  }
  return result;
}

// ===== 검증 =====
// 아이디 = 이름(표시이름 겸용). 한글/영문/숫자/밑줄, 공백 없이 2~20자.
const USERNAME_RE = /^[\p{L}\p{N}_]{2,20}$/u;

function normalizeUsername(value) {
  return String(value ?? '').trim();
}

export default async (req) => {
  const url = new URL(req.url);
  if (req.method === 'OPTIONS') return new Response('', { status: 204, headers: baseHeaders });

  try {
    const action = getAction(url);
    const data = await getData();
    const me = currentUser(req, data);

    // ---------- 인증 (로그인 불필요) ----------
    if (req.method === 'GET' && action === 'me') {
      return json({ me: publicUser(me) });
    }

    if (req.method === 'POST' && action === 'register') {
      const body = await readBody(req);
      const username = normalizeUsername(body.username);
      const password = String(body.password || '');
      if (!USERNAME_RE.test(username)) return json({ error: '이름(아이디)은 공백 없이 2~20자여야 해요.' }, 400);
      if (password.length < 6) return json({ error: '비밀번호는 6자 이상이어야 해요.' }, 400);
      if (data.users.some(u => u.id === username)) return json({ error: '이미 쓰이는 이름이에요.' }, 409);

      const salt = randomBytes(16).toString('hex');
      const isFirst = data.users.length === 0;
      const user = {
        id: username,
        salt,
        hash: hashPassword(password, salt),
        role: isFirst ? 'admin' : 'member',
        status: isFirst ? 'approved' : 'pending',
        createdAt: nowISO()
      };
      data.users.push(user);
      await saveData(data);
      if (isFirst) {
        const token = signToken(user.id);
        return json({ ok: true, firstAdmin: true, me: publicUser(user) }, 200, { 'set-cookie': sessionCookie(token, url) });
      }
      return json({ ok: true, pending: true });
    }

    if (req.method === 'POST' && action === 'login') {
      const body = await readBody(req);
      const username = normalizeUsername(body.username);
      const password = String(body.password || '');
      const user = data.users.find(u => u.id === username);
      if (!user || !verifyPassword(password, user.salt, user.hash)) {
        return json({ error: '아이디 또는 비밀번호가 맞지 않아요.' }, 401);
      }
      if (user.status === 'pending') return json({ error: '아직 관리자 승인 대기 중이에요.' }, 403);
      if (user.status !== 'approved') return json({ error: '사용할 수 없는 계정이에요.' }, 403);
      const token = signToken(user.id);
      return json({ ok: true, me: publicUser(user) }, 200, { 'set-cookie': sessionCookie(token, url) });
    }

    if (req.method === 'POST' && action === 'logout') {
      return json({ ok: true }, 200, { 'set-cookie': clearCookie(url) });
    }

    // ---------- 여기부터 로그인 필수 ----------
    if (!me) return json({ error: '로그인이 필요해요.' }, 401);

    if (req.method === 'GET' && action === 'feed') {
      return json(feedData(data, me));
    }

    const body = req.method === 'POST' ? await readBody(req) : {};
    const isAdmin = me.role === 'admin';
    const isStaff = me.role === 'staff';
    const canModerate = isAdmin || isStaff; // 콘텐츠 삭제 권한

    // ----- 게시글 -----
    if (req.method === 'POST' && action === 'post') {
      const title = oneLine(body.title || '', 100);
      const content = cleanText(body.content, 5000);
      if (!content) return json({ error: '내용을 입력해 주세요.' }, 400);
      const category = POST_CATEGORIES.includes(body.category) ? body.category : '자유게시판';
      if (category === '공지사항' && !canModerate) return json({ error: '공지사항은 관리자·운영자만 작성할 수 있어요.' }, 403);
      data.posts.unshift({
        id: makeId('post'), authorId: me.id, title, content, category,
        createdAt: nowISO(), status: '게시'
      });
      await saveData(data);
      return json({ ok: true, feed: feedData(data, me) });
    }

    if (req.method === 'POST' && action === 'edit-post') {
      const post = data.posts.find(p => p.id === oneLine(body.id, 100) && p.status !== '숨김');
      if (!post) return json({ error: '글을 찾을 수 없어요.' }, 404);
      if (post.authorId !== me.id && !canModerate) return json({ error: '수정 권한이 없어요.' }, 403);
      const content = cleanText(body.content, 5000);
      if (!content) return json({ error: '내용을 입력해 주세요.' }, 400);
      const category = POST_CATEGORIES.includes(body.category) ? body.category : post.category;
      if (category === '공지사항' && !canModerate) return json({ error: '공지사항은 관리자·운영자만 쓸 수 있어요.' }, 403);
      post.title = oneLine(body.title || '', 100);
      post.content = content;
      post.category = category;
      post.editedAt = nowISO();
      await saveData(data);
      return json({ ok: true, feed: feedData(data, me) });
    }

    if (req.method === 'POST' && action === 'comment') {
      const content = cleanText(body.content, 1000);
      const postId = oneLine(body.postId, 100);
      if (!content) return json({ error: '댓글 내용을 입력해 주세요.' }, 400);
      const target = data.posts.find(p => p.id === postId && p.status !== '숨김');
      if (!target) return json({ error: '글을 찾을 수 없어요.' }, 404);
      data.comments.push({
        id: makeId('comment'), postId, authorId: me.id, content,
        createdAt: nowISO(), status: '게시'
      });
      await saveData(data);
      return json({ ok: true, feed: feedData(data, me) });
    }

    if (req.method === 'POST' && action === 'event-comment') {
      const content = cleanText(body.content, 1000);
      const eventId = oneLine(body.eventId, 100);
      if (!content) return json({ error: '댓글 내용을 입력해 주세요.' }, 400);
      const target = data.events.find(e => e.id === eventId && e.status !== '숨김');
      if (!target) return json({ error: '일정을 찾을 수 없어요.' }, 404);
      data.comments.push({
        id: makeId('comment'), eventId, authorId: me.id, content,
        createdAt: nowISO(), status: '게시'
      });
      await saveData(data);
      return json({ ok: true, feed: feedData(data, me) });
    }

    // ----- 일정 -----
    if (req.method === 'POST' && action === 'event') {
      const title = oneLine(body.title || '', 100);
      const start = oneLine(body.start || '', 40);
      if (!title) return json({ error: '일정 제목을 입력해 주세요.' }, 400);
      if (!start || Number.isNaN(new Date(start).getTime())) return json({ error: '시작 날짜/시간이 올바르지 않아요.' }, 400);
      const end = oneLine(body.end || '', 40);
      const base = {
        id: makeId('event'), authorId: me.id, title, start,
        end: end && !Number.isNaN(new Date(end).getTime()) ? end : '',
        allDay: Boolean(body.allDay),
        location: oneLine(body.location || '', 100),
        description: cleanText(body.description || '', 1000),
        createdAt: nowISO(), status: '게시'
      };
      if (body.federation) {
        // 연방모드: 한 일정에 여러 카테고리 슬롯, 참석은 슬롯별
        const parts = (Array.isArray(body.parts) ? body.parts : [])
          .map(p => ({
            id: makeId('part'),
            category: EVENT_CATEGORIES.includes(p.category) ? p.category : '기타',
            name: oneLine(p.name || '', 40),
            capacity: capNum(p.capacity),
            attendance: {}
          }))
          .slice(0, 12);
        if (!parts.length) return json({ error: '연방모드는 카테고리 슬롯을 1개 이상 추가해 주세요.' }, 400);
        data.events.push({ ...base, federation: true, parts });
      } else {
        const category = EVENT_CATEGORIES.includes(body.category) ? body.category : '기타';
        data.events.push({ ...base, category, capacity: capNum(body.capacity), attendance: {} });
      }
      await saveData(data);
      return json({ ok: true, feed: feedData(data, me) });
    }

    if (req.method === 'POST' && action === 'edit-event') {
      const ev = data.events.find(e => e.id === oneLine(body.id, 100) && e.status !== '숨김');
      if (!ev) return json({ error: '일정을 찾을 수 없어요.' }, 404);
      if (ev.authorId !== me.id && !canModerate) return json({ error: '수정 권한이 없어요.' }, 403);
      const title = oneLine(body.title || '', 100);
      const start = oneLine(body.start || '', 40);
      if (!title) return json({ error: '일정 제목을 입력해 주세요.' }, 400);
      if (!start || Number.isNaN(new Date(start).getTime())) return json({ error: '시작 날짜/시간이 올바르지 않아요.' }, 400);
      ev.title = title;
      ev.start = start;
      ev.allDay = Boolean(body.allDay);
      ev.location = oneLine(body.location || '', 100);
      ev.description = cleanText(body.description || '', 1000);
      if (ev.federation) {
        // 슬롯 id로 병합: 기존 id는 참석 보존, 새 슬롯은 빈 참석, 빠진 슬롯은 제거
        const oldById = new Map((ev.parts || []).map(p => [p.id, p]));
        const parts = (Array.isArray(body.parts) ? body.parts : []).map(p => {
          const existing = p.id && oldById.get(p.id);
          return {
            id: existing ? existing.id : makeId('part'),
            category: EVENT_CATEGORIES.includes(p.category) ? p.category : '기타',
            name: oneLine(p.name || '', 40),
            capacity: capNum(p.capacity),
            attendance: existing ? (existing.attendance || {}) : {}
          };
        }).slice(0, 12);
        if (!parts.length) return json({ error: '연방모드는 슬롯을 1개 이상 남겨 주세요.' }, 400);
        ev.parts = parts;
      } else {
        ev.category = EVENT_CATEGORIES.includes(body.category) ? body.category : ev.category;
        ev.capacity = capNum(body.capacity);
      }
      ev.editedAt = nowISO();
      await saveData(data);
      return json({ ok: true, feed: feedData(data, me) });
    }

    // ----- 참석 마감/해제: 작성자 본인 또는 관리자 -----
    if (req.method === 'POST' && action === 'close-event') {
      const ev = data.events.find(e => e.id === oneLine(body.id, 100) && e.status !== '숨김');
      if (!ev) return json({ error: '일정을 찾을 수 없어요.' }, 404);
      if (ev.authorId !== me.id && !canModerate) return json({ error: '마감 권한이 없어요.' }, 403);
      ev.closed = Boolean(body.closed);
      await saveData(data);
      return json({ ok: true, feed: feedData(data, me) });
    }

    // ----- 참석 여부(RSVP) -----
    if (req.method === 'POST' && action === 'rsvp') {
      const id = oneLine(body.eventId, 100);
      const status = ['yes', 'no', 'maybe'].includes(body.status) ? body.status : '';
      if (!id || !status) return json({ error: '잘못된 참석 요청이에요.' }, 400);
      const ev = data.events.find(e => e.id === id && e.status !== '숨김');
      if (!ev) return json({ error: '일정을 찾을 수 없어요.' }, 404);
      const todayKst = new Date(Date.now() + 9 * 3600000).toISOString().slice(0, 10);
      if (!ALLOW_PAST_RSVP && String(ev.start).slice(0, 10) < todayKst) return json({ error: '지난 일정에는 참석할 수 없어요.' }, 400);
      if (ev.closed) return json({ error: '마감된 일정이라 참석할 수 없어요.' }, 400);
      let target;
      let capacity = 0;
      if (ev.federation) {
        const part = (ev.parts || []).find(p => p.id === oneLine(body.partId, 100));
        if (!part) return json({ error: '참석할 항목을 찾을 수 없어요.' }, 404);
        part.attendance = part.attendance || {};
        target = part.attendance;
        capacity = capNum(part.capacity);
      } else {
        ev.attendance = ev.attendance || {};
        target = ev.attendance;
        capacity = capNum(ev.capacity);
      }
      // 정원 초과 차단: 새로 '참석'을 누르는 경우만 검사
      if (status === 'yes' && target[me.id] !== 'yes' && capacity > 0) {
        const yesCount = Object.values(target).filter(s => s === 'yes').length;
        if (yesCount >= capacity) return json({ error: '참석 정원이 찼어요.' }, 400);
      }
      if (target[me.id] === status) delete target[me.id]; // 같은 버튼 → 취소
      else target[me.id] = status;
      await saveData(data);
      return json({ ok: true, feed: feedData(data, me) });
    }

    // ----- 투표 -----
    if (req.method === 'POST' && (action === 'vote-post' || action === 'vote-comment')) {
      const isPost = action === 'vote-post';
      const id = oneLine(isPost ? body.postId : body.commentId, 100);
      const dir = body.dir === 'down' ? 'down' : (body.dir === 'up' ? 'up' : '');
      if (!id || !dir) return json({ error: '잘못된 투표 요청이에요.' }, 400);
      const target = isPost
        ? data.posts.find(p => p.id === id && p.status !== '숨김')
        : data.comments.find(c => c.id === id && c.status !== '숨김');
      if (!target) return json({ error: '대상을 찾을 수 없어요.' }, 404);
      const bucket = isPost ? data.votes.post : data.votes.comment;
      const map = bucket[id] || (bucket[id] = {});
      if (map[me.id] === dir) delete map[me.id];
      else map[me.id] = dir;
      await saveData(data);
      return json({ ok: true, feed: feedData(data, me) });
    }

    // ----- 삭제(숨김): 작성자 본인 또는 관리자 -----
    if (req.method === 'POST' && (action === 'delete-post' || action === 'delete-comment' || action === 'delete-event')) {
      const kind = action.replace('delete-', '');
      const list = kind === 'post' ? data.posts : kind === 'comment' ? data.comments : data.events;
      const id = oneLine(body.id || body.postId || body.commentId || body.eventId, 100);
      const item = list.find(x => x.id === id);
      if (!item) return json({ error: '대상을 찾을 수 없어요.' }, 404);
      if (item.authorId !== me.id && !canModerate) return json({ error: '삭제 권한이 없어요.' }, 403);
      item.status = '숨김';
      await saveData(data);
      return json({ ok: true, feed: feedData(data, me) });
    }

    // ---------- 관리자 전용 ----------
    if (req.method === 'POST' && action === 'approve-user') {
      if (!canModerate) return json({ error: '관리자·운영자만 할 수 있어요.' }, 403);
      const user = data.users.find(u => u.id === oneLine(body.userId, 40));
      if (!user) return json({ error: '사용자를 찾을 수 없어요.' }, 404);
      user.status = 'approved';
      await saveData(data);
      return json({ ok: true, feed: feedData(data, me) });
    }

    if (req.method === 'POST' && action === 'reject-user') {
      if (!canModerate) return json({ error: '관리자·운영자만 할 수 있어요.' }, 403);
      const targetId = oneLine(body.userId, 40);
      if (targetId === me.id) return json({ error: '자신은 거절할 수 없어요.' }, 400);
      const target = data.users.find(u => u.id === targetId);
      if (target && target.status !== 'pending') return json({ error: '가입 대기 중인 사용자만 거절할 수 있어요.' }, 400);
      data.users = data.users.filter(u => u.id !== targetId);
      await saveData(data);
      return json({ ok: true, feed: feedData(data, me) });
    }

    if (req.method === 'POST' && action === 'delete-user') {
      if (!isAdmin) return json({ error: '관리자만 할 수 있어요.' }, 403);
      const targetId = oneLine(body.userId, 40);
      if (targetId === me.id) return json({ error: '자신은 삭제할 수 없어요.' }, 400);
      if (!data.users.some(u => u.id === targetId)) return json({ error: '사용자를 찾을 수 없어요.' }, 404);
      data.users = data.users.filter(u => u.id !== targetId);
      await saveData(data);
      return json({ ok: true, feed: feedData(data, me) });
    }

    if (req.method === 'POST' && action === 'set-count') {
      if (!isAdmin) return json({ error: '관리자만 할 수 있어요.' }, 403);
      const targetId = oneLine(body.userId, 40);
      const total = Math.floor(Number(body.total));
      if (!Number.isFinite(total) || total < 0) return json({ error: '횟수 값이 올바르지 않아요.' }, 400);
      const user = data.users.find(u => u.id === targetId);
      if (!user) return json({ error: '사용자를 찾을 수 없어요.' }, 404);
      // 표시 총합 = 실제 참석 + 조정값 → 원하는 총합이 되도록 조정값 계산
      user.countAdjust = total - actualEventCount(data, targetId);
      await saveData(data);
      return json({ ok: true, feed: feedData(data, me) });
    }

    if (req.method === 'POST' && action === 'set-role') {
      if (!isAdmin) return json({ error: '관리자만 할 수 있어요.' }, 403);
      const targetId = oneLine(body.userId, 40);
      const role = ['admin', 'staff', 'member'].includes(body.role) ? body.role : '';
      if (!role) return json({ error: '등급 값이 올바르지 않아요.' }, 400);
      if (targetId === me.id) return json({ error: '자신의 등급은 바꿀 수 없어요.' }, 400);
      const user = data.users.find(u => u.id === targetId);
      if (!user) return json({ error: '사용자를 찾을 수 없어요.' }, 404);
      user.role = role;
      await saveData(data);
      return json({ ok: true, feed: feedData(data, me) });
    }

    if (req.method === 'POST' && action === 'settings') {
      if (!isAdmin) return json({ error: '관리자만 할 수 있어요.' }, 403);
      data.settings = {
        ...data.settings,
        appTitle: oneLine(body.appTitle || data.settings.appTitle, 60),
        appSubtitle: oneLine(body.appSubtitle || data.settings.appSubtitle, 120),
        notice: oneLine(body.notice || data.settings.notice, 200)
      };
      await saveData(data);
      return json({ ok: true, feed: feedData(data, me) });
    }

    return json({ error: '요청을 처리할 수 없어요.' }, 404);
  } catch (error) {
    console.error(error);
    return json({ error: '서버 오류가 났어요.', detail: error?.message || String(error) }, 500);
  }
};
