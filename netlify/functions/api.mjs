import { getStore } from '@netlify/blobs';
import { createHash } from 'node:crypto';

const STORE_NAME = 'daesup-comment-app';
const DATA_KEY = 'data';
const DEFAULT_ADMIN_PIN = '1234';

const headers = {
  'content-type': 'application/json; charset=utf-8',
  'cache-control': 'no-store'
};

function json(payload, status = 200) {
  return new Response(JSON.stringify(payload), { status, headers });
}

function nowISO() {
  return new Date().toISOString();
}

function makeId(prefix) {
  const id = crypto?.randomUUID?.() || `${Date.now()}-${Math.random().toString(16).slice(2)}`;
  return `${prefix}_${id}`;
}

function hash(value) {
  return createHash('sha1').update(String(value ?? '')).digest('hex');
}

// 원본 IP는 저장하지 않고, 해시 지문만 만들기 위한 클라이언트 IP 추출
function clientIp(req, context) {
  const raw =
    req.headers.get('x-nf-client-connection-ip') ||
    req.headers.get('x-forwarded-for') ||
    req.headers.get('client-ip') ||
    '';
  const first = String(raw).split(',')[0].trim();
  return first || context?.ip || '';
}

// 닉네임·카테고리처럼 한 줄이어야 하는 값: 모든 공백을 한 칸으로 접는다.
function cleanText(value, max = 1000) {
  return String(value ?? '').replace(/\s+/g, ' ').trim().slice(0, max);
}

// 글 본문처럼 여러 줄이 의미 있는 값: 줄바꿈은 살리고 나머지 공백만 정리한다.
function cleanMultiline(value, max = 1000) {
  return String(value ?? '')
    .replace(/\r\n?/g, '\n')            // CRLF·CR → LF로 통일
    .replace(/[^\S\n]+/g, ' ')          // 줄바꿈이 아닌 공백(탭·전각공백 등)만 한 칸으로
    .replace(/[ \t]*\n[ \t]*/g, '\n')   // 줄 끝·줄 앞에 남은 공백 제거
    .replace(/\n{3,}/g, '\n\n')         // 빈 줄 도배 방지 (최대 한 줄까지만)
    .trim()
    .slice(0, max);
}

function defaultData() {
  return {
    version: 2,
    settings: {
      appTitle: '대나무숲',
      appSubtitle: 'WAVY 익명 소통 공간',
      notice: '서로 불편하지 않게, 선 넘는 내용은 운영진이 정리할 수 있어요.'
    },
    posts: [],
    comments: [],
    // 투표는 글/댓글 id 기준 별도 보관
    votes: { post: {}, comment: {} }
  };
}

// 예전 구글시트 동기화가 글에 붙여두던 개인정보(이메일·실명·전화번호 등).
// 앱에서 한 번도 쓰지 않는 값이라 수집을 중단했고, 남아 있는 것도 읽는 즉시 지운다.
const LEGACY_PRIVATE_KEYS = ['adminMeta'];

function stripLegacyPrivateFields(data) {
  let removed = 0;
  for (const list of [data.posts, data.comments]) {
    for (const item of list) {
      if (!item || typeof item !== 'object') continue;
      for (const key of LEGACY_PRIVATE_KEYS) {
        if (Object.prototype.hasOwnProperty.call(item, key)) {
          delete item[key];
          removed += 1;
        }
      }
    }
  }
  return removed;
}

// 예전 구글시트 연동 글은 id가 시트 행번호(sheet_row_N)라서, 시트에서 행이 지워지면
// 번호가 밀려 댓글·투표가 엉뚱한 글에 붙었다. 연동은 끝났고, 남은 글의 id를
// 작성시각·닉네임·내용으로 만든 해시로 바꿔 고정한다. 댓글·투표도 새 id로 옮긴다.
const LEGACY_SHEET_ID_PREFIX = 'sheet_row_';

function stablePostId(post, taken) {
  const base = `sheet_${hash(`${post.createdAt}|${post.nickname}|${post.content}`).slice(0, 16)}`;
  let id = base;
  for (let n = 2; taken.has(id); n += 1) id = `${base}_${n}`;   // 완전히 같은 글이 둘 이상일 때
  return id;
}

function migrateLegacySheetIds(data) {
  const taken = new Set(data.posts.map(post => String(post?.id || '')));
  const renamed = new Map();
  for (const post of data.posts) {
    const oldId = String(post?.id || '');
    if (!oldId.startsWith(LEGACY_SHEET_ID_PREFIX)) continue;
    const newId = stablePostId(post, taken);
    taken.add(newId);
    renamed.set(oldId, newId);
    post.id = newId;
  }
  if (!renamed.size) return 0;

  for (const comment of data.comments) {
    if (comment && renamed.has(comment.postId)) comment.postId = renamed.get(comment.postId);
  }
  const postVotes = data.votes.post;
  for (const [oldId, newId] of renamed) {
    if (!postVotes[oldId]) continue;
    postVotes[newId] = { ...(postVotes[newId] || {}), ...postVotes[oldId] };
    delete postVotes[oldId];
  }
  return renamed.size;
}

async function getData() {
  const store = getStore({ name: STORE_NAME, consistency: 'strong' });
  const data = await store.get(DATA_KEY, { type: 'json', consistency: 'strong' });
  const seed = defaultData();
  if (!data || typeof data !== 'object') {
    await store.setJSON(DATA_KEY, seed);
    return seed;
  }
  const merged = {
    ...seed,
    ...data,
    settings: { ...seed.settings, ...(data.settings || {}) },
    posts: Array.isArray(data.posts) ? data.posts : [],
    comments: Array.isArray(data.comments) ? data.comments : [],
    votes: {
      post: (data.votes && data.votes.post) || {},
      comment: (data.votes && data.votes.comment) || {}
    }
  };

  // 바꿀 게 있을 때만 저장 → 첫 요청에서 한 번 정리되고 이후로는 그냥 통과한다.
  const removed = stripLegacyPrivateFields(merged);
  const migrated = migrateLegacySheetIds(merged);
  const hadSync = Object.prototype.hasOwnProperty.call(merged, 'sync');
  // 부제목이 예전 기본 문구 그대로면 새 기본 문구로 (관리자가 직접 바꾼 문구는 유지)
  const oldSubtitle = merged.settings.appSubtitle === '익명으로 남긴 속마음 · 건의 · 칭찬';
  if (oldSubtitle) merged.settings.appSubtitle = seed.settings.appSubtitle;
  delete merged.sync;   // 구글시트 연동 상태값(더 이상 안 씀)
  if (removed > 0 || migrated > 0 || hadSync || oldSubtitle) {
    await saveData(merged);
    if (removed) console.log(`[privacy] 저장돼 있던 개인정보 필드 ${removed}건을 삭제했습니다.`);
    if (migrated) console.log(`[migrate] 구글시트 글 ${migrated}건의 id를 해시 id로 바꿨습니다.`);
  }

  return merged;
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

function adminPin() {
  return process.env.ADMIN_PIN || DEFAULT_ADMIN_PIN;
}

function isAdmin(req, body, url) {
  const received = req.headers.get('x-admin-pin') || body?.adminPin || url.searchParams.get('pin');
  return Boolean(received) && received === adminPin();
}

function getAction(url) {
  const fromQuery = url.searchParams.get('action');
  if (fromQuery) return fromQuery;
  const parts = url.pathname.split('/').filter(Boolean);
  const apiIndex = parts.lastIndexOf('api');
  if (apiIndex >= 0 && parts[apiIndex + 1]) return parts[apiIndex + 1];
  return 'feed';
}

function normalizePost(input = {}) {
  return {
    id: makeId('post'),
    createdAt: nowISO(),
    category: cleanText(input.category || '속마음', 30) || '속마음',
    nickname: cleanText(input.nickname || '익명', 30) || '익명',
    content: cleanMultiline(input.content, 2000),
    status: '게시',
    source: cleanText(input.source || 'manual', 40) || 'manual'
  };
}

function normalizeComment(input = {}) {
  return {
    id: makeId('comment'),
    postId: cleanText(input.postId, 100),
    createdAt: nowISO(),
    nickname: cleanText(input.nickname || '익명', 30) || '익명',
    content: cleanText(input.content, 600),
    status: '게시'
  };
}

function timeValue(value) {
  const time = new Date(value || 0).getTime();
  return Number.isNaN(time) ? 0 : time;
}

function tallyVotes(votesMap, id, viewerHash) {
  const votes = (votesMap && votesMap[id]) || {};
  const values = Object.values(votes);
  return {
    up: values.filter(v => v === 'up').length,
    down: values.filter(v => v === 'down').length,
    myVote: viewerHash ? (votes[viewerHash] || null) : null
  };
}

function publicData(data, { admin = false, viewerHash = '' } = {}) {
  const postVotes = (data.votes && data.votes.post) || {};
  const commentVotes = (data.votes && data.votes.comment) || {};
  const posts = data.posts
    .filter(post => post.status !== '숨김')
    .sort((a, b) => timeValue(b.createdAt) - timeValue(a.createdAt))
    .map(post => {
      const v = tallyVotes(postVotes, post.id, viewerHash);
      const publicPost = {
        id: post.id,
        createdAt: post.createdAt,
        category: post.category || '속마음',
        nickname: post.nickname || '익명',
        content: post.content || '',
        status: post.status || '게시',
        source: post.source || 'manual',
        up: v.up,
        down: v.down,
        myVote: v.myVote
      };
      // 관리자 화면에서만 IP 해시의 앞 8자리를 지문으로 노출 (원본 IP·전체 해시는 비공개)
      if (admin && post.ipHash) publicPost.ipHash = String(post.ipHash).slice(0, 8);
      return publicPost;
    });
  const visiblePostIds = new Set(posts.map(post => post.id));
  const comments = data.comments
    .filter(comment => comment.status !== '숨김' && visiblePostIds.has(comment.postId))
    .sort((a, b) => timeValue(b.createdAt) - timeValue(a.createdAt))
    .map(comment => {
      const v = tallyVotes(commentVotes, comment.id, viewerHash);
      const publicComment = {
        id: comment.id,
        postId: comment.postId,
        createdAt: comment.createdAt,
        nickname: comment.nickname || '익명',
        content: comment.content || '',
        status: comment.status || '게시',
        up: v.up,
        down: v.down,
        myVote: v.myVote
      };
      // 관리자 화면에서만 IP 해시의 앞 8자리를 지문으로 노출 (원본 IP·전체 해시는 비공개)
      if (admin && comment.ipHash) publicComment.ipHash = String(comment.ipHash).slice(0, 8);
      return publicComment;
    });
  const result = {
    settings: data.settings,
    posts,
    comments,
    adminDefaultPin: !process.env.ADMIN_PIN,
    adminView: admin
  };
  // 관리자 화면에만 숨긴 글·댓글 목록을 함께 내려줌
  if (admin) {
    result.hiddenPosts = data.posts
      .filter(post => post.status === '숨김')
      .sort((a, b) => timeValue(b.createdAt) - timeValue(a.createdAt))
      .map(post => ({
        id: post.id,
        createdAt: post.createdAt,
        category: post.category || '속마음',
        nickname: post.nickname || '익명',
        content: post.content || '',
        source: post.source || 'manual',
        ipHash: post.ipHash ? String(post.ipHash).slice(0, 8) : ''
      }));
    result.hiddenComments = data.comments
      .filter(comment => comment.status === '숨김')
      .sort((a, b) => timeValue(b.createdAt) - timeValue(a.createdAt))
      .map(comment => ({
        id: comment.id,
        postId: comment.postId,
        createdAt: comment.createdAt,
        nickname: comment.nickname || '익명',
        content: comment.content || '',
        ipHash: comment.ipHash ? String(comment.ipHash).slice(0, 8) : ''
      }));
  }
  return result;
}

export default async (req, context) => {
  const url = new URL(req.url);

  if (req.method === 'OPTIONS') {
    return new Response('', { status: 204, headers });
  }

  try {
    const action = getAction(url);
    let data = await getData();
    const viewerIp = clientIp(req, context);
    const viewerHash = viewerIp ? hash(viewerIp) : '';

    if (req.method === 'GET') {
      if (action === 'feed') {
        return json(publicData(data, { viewerHash }));
      }
      return json({ error: '없는 API예요.' }, 404);
    }

    const body = await readBody(req);

    if (req.method === 'POST' && action === 'comment') {
      const comment = normalizeComment(body);
      if (!comment.postId || !comment.content) return json({ error: '댓글 내용을 입력해 주세요.' }, 400);
      const target = data.posts.find(post => post.id === comment.postId && post.status !== '숨김');
      if (!target) return json({ error: '글을 찾을 수 없어요.' }, 404);
      const ip = clientIp(req, context);
      comment.ipHash = ip ? hash(ip) : '';
      data.comments.push(comment);
      await saveData(data);
      return json({ ok: true, feed: publicData(data, { viewerHash }) });
    }

    if (req.method === 'POST' && action === 'create-post') {
      // 누구나 글쓰기 가능. id·status는 사용자 입력을 신뢰하지 않음(주입 방지).
      const post = normalizePost({
        category: body.category,
        nickname: body.nickname,
        content: body.content,
        source: 'user'
      });
      if (!post.content) return json({ error: '글 내용을 입력해 주세요.' }, 400);
      const ip = clientIp(req, context);
      post.ipHash = ip ? hash(ip) : '';
      data.posts.unshift(post);
      await saveData(data);
      return json({ ok: true, feed: publicData(data, { viewerHash }) });
    }

    if (req.method === 'POST' && (action === 'vote-post' || action === 'vote-comment')) {
      const isPost = action === 'vote-post';
      const id = cleanText(isPost ? body.postId : body.commentId, 100);
      const dir = body.dir === 'down' ? 'down' : (body.dir === 'up' ? 'up' : '');
      if (!id || !dir) return json({ error: '잘못된 투표 요청이에요.' }, 400);
      if (!viewerHash) return json({ error: '지금은 투표할 수 없어요.' }, 400);
      const target = isPost
        ? data.posts.find(item => item.id === id && item.status !== '숨김')
        : data.comments.find(item => item.id === id && item.status !== '숨김');
      if (!target) return json({ error: '대상을 찾을 수 없어요.' }, 404);
      const bucket = isPost ? data.votes.post : data.votes.comment;
      const map = bucket[id] || (bucket[id] = {});
      if (map[viewerHash] === dir) delete map[viewerHash];   // 같은 버튼 다시 → 취소
      else map[viewerHash] = dir;                            // 새로 투표 / 반대로 전환
      await saveData(data);
      return json({ ok: true, feed: publicData(data, { viewerHash }) });
    }

    const adminActions = ['admin-feed', 'delete-post', 'restore-post', 'delete-comment', 'restore-comment', 'settings'];
    if (adminActions.includes(action) && !isAdmin(req, body, url)) {
      return json({ error: '관리자 PIN이 맞지 않아요.' }, 401);
    }

    if (req.method === 'POST' && action === 'admin-feed') {
      return json({ ok: true, feed: publicData(data, { admin: true, viewerHash }) });
    }

    if (req.method === 'POST' && action === 'delete-post') {
      const postId = cleanText(body.postId, 100);
      const post = data.posts.find(item => item.id === postId);
      if (!post) return json({ error: '글을 찾을 수 없어요.' }, 404);
      post.status = '숨김';
      await saveData(data);
      return json({ ok: true, feed: publicData(data, { admin: true, viewerHash }) });
    }

    if (req.method === 'POST' && action === 'restore-post') {
      const postId = cleanText(body.postId, 100);
      const post = data.posts.find(item => item.id === postId);
      if (!post) return json({ error: '글을 찾을 수 없어요.' }, 404);
      post.status = '게시';
      await saveData(data);
      return json({ ok: true, feed: publicData(data, { admin: true, viewerHash }) });
    }

    if (req.method === 'POST' && action === 'delete-comment') {
      const commentId = cleanText(body.commentId, 100);
      const comment = data.comments.find(item => item.id === commentId);
      if (!comment) return json({ error: '댓글을 찾을 수 없어요.' }, 404);
      comment.status = '숨김';
      await saveData(data);
      return json({ ok: true, feed: publicData(data, { admin: true, viewerHash }) });
    }

    if (req.method === 'POST' && action === 'restore-comment') {
      const commentId = cleanText(body.commentId, 100);
      const comment = data.comments.find(item => item.id === commentId);
      if (!comment) return json({ error: '댓글을 찾을 수 없어요.' }, 404);
      comment.status = '게시';
      await saveData(data);
      return json({ ok: true, feed: publicData(data, { admin: true, viewerHash }) });
    }

    if (req.method === 'POST' && action === 'settings') {
      data.settings = {
        ...data.settings,
        appTitle: cleanText(body.appTitle || data.settings.appTitle, 60),
        appSubtitle: cleanText(body.appSubtitle || data.settings.appSubtitle, 120),
        notice: cleanMultiline(body.notice || data.settings.notice, 200)
      };
      await saveData(data);
      return json({ ok: true, settings: data.settings, feed: publicData(data, { admin: true, viewerHash }) });
    }

    return json({ error: '요청을 처리할 수 없어요.' }, 404);
  } catch (error) {
    console.error(error);
    return json({ error: '서버 오류가 났어요.', detail: error?.message || String(error) }, 500);
  }
};
