'use client';
/**
 * QnA 모음.
 *
 * · QnA 한 묶음 = 문서(행) 하나 (컬렉션 `qna`). 쓰기는 관리자만 — 규칙에서 따로 막는다.
 * · 한 묶음 안은 **메시지 순서 목록**(msgs)이다. 각 메시지가 질문(q)인지 답변(a)인지 스스로 갖고 있어
 *   q·a·q·a 처럼 번갈아 이어지는 문답도 그대로 담는다. 메시지마다 번역(tr)을 따로 둘 수 있다.
 * · 예전 형식({ q, a[] })으로 저장된 묶음은 읽을 때 msgs 로 바꿔 보여 주고, 다음에 저장될 때 새 형식으로 바뀐다.
 * · 한 버전 안의 순서 = 목록 배열 순서. 번호(QnA 1, 2, …)는 그 순서로 매긴다.
 * · 버전 목록·캐릭터 태그 목록은 설정 한 칸(`ohome.qnameta.v1`)에 둔다.
 */
import { useCallback, useEffect, useMemo, useState } from 'react';
import { useLocalList, newId } from './postStore';
import { getSetting, setSetting, onSettingChange } from './settingStore';
import { backend, isServerMode } from './backend';

export const QNA_KEY = 'ohome.qna.v1';
export const QNA_META_KEY = 'ohome.qnameta.v1';

export type QnaRole = 'q' | 'a';

export interface QnaMsg {
  role: QnaRole;
  author: string;
  time: string;      // 'YYYY-MM-DD HH:MM' (원문 그대로)
  text: string;      // 원문
  tr?: string;       // 번역 (없으면 원문만)
  cid?: string;      // 블로그 댓글 번호 — 원문 링크·새 댓글 대조용
}

export interface QnaItem {
  id: string;
  version: string;
  msgs: QnaMsg[];
  tags: string[];
  /* 'private' = 관리자만 (DB 읽기 권한에서 걸러져 다른 사람에겐 아예 내려가지 않는다) */
  visibility?: 'public' | 'private';
  /* 다른 사이트 정리본에서 가져온 것 — 블로그에서 가져온 버전과 섞지 않고 「가져온 버전」에서만 보인다 */
  imported?: boolean;
  /* 가져온 것의 원래 출처 (0.5.13 · DMs · Discord …) */
  src?: string;
}

export interface QnaVersion { name: string; url?: string }
export interface QnaMeta {
  versions: QnaVersion[];   // 위가 최신
  characters: string;       // 한 줄에 「표시 이름 | 찾을 단어, 단어」
}

export const DEFAULT_CHARACTERS = [
  '로빈 | Robin', '휘트니 | Whitney', '에덴 | Eden', '카일라 | Kylar', '시드니 | Sydney',
  '에이버리 | Avery', '알렉스 | Alex', '거대한 매 | Great Hawk, Great hawk, Hawk',
  '검은 늑대 | Black Wolf, Black wolf, black wolf', '아이보리 레이스 | Ivory Wraith, Wraith, wraith',
  '베일리 | Bailey', '렌 | Wren', '레이튼 | Leighton', '시리스 | Sirris', '도렌 | Doren',
  '윈터 | Winter', '리버 | River', '메이슨 | Mason', '하퍼 | Harper', '조던 | Jordan',
  '브라이어 | Briar', '랜드리 | Landry', '니키 | Niki', '레미 | Remy', '모건 | Morgan',
  '찰리 | Charlie', '대릴 | Darryl', '퀸 | Quinn', '그웰란 | Gwylan', '제퍼 | Zephyr', '제나 | Jenna',
].join('\n');

const EMPTY_META: QnaMeta = { versions: [], characters: DEFAULT_CHARACTERS };

/** 작가 계정 이름 (소문자) — 블로그에서 가져올 때 답변을 골라내는 데 쓴다 */
export const isAnswerer = (name: string) => name.trim().toLowerCase() === 'vrelnir';

/* ---------- 예전 형식 호환 ---------- */

type OldMsg = Omit<QnaMsg, 'role'>;
type Stored = QnaItem & { q?: OldMsg | null; a?: OldMsg[] };

export function normalize(it: Stored): QnaItem {
  if (Array.isArray(it.msgs)) {
    return it.msgs.every(m => m.role === 'q' || m.role === 'a') ? it
      : { ...it, msgs: it.msgs.map(m => ({ ...m, role: m.role === 'q' ? 'q' : 'a' })) };
  }
  const msgs: QnaMsg[] = [
    ...(it.q ? [{ ...it.q, role: 'q' as const }] : []),
    ...(it.a ?? []).map(m => ({ ...m, role: 'a' as const })),
  ];
  return { id: it.id, version: it.version, msgs, tags: it.tags ?? [], visibility: it.visibility };
}

/* ---------- 저장소 훅 ---------- */

/* 서버 모드: 지난번 받은 목록을 이 브라우저에 보관해 두고, 서버 응답이 오기 전엔 그걸로 먼저 그린다
   (휴대폰에서 매번 빈 화면으로 기다리지 않게). 저장·수정은 서버 목록을 받은 뒤(loaded)에만 — 페이지가 막는다. */
const CACHE_KEY = 'ohome.qnacache.v1';

export function useQnaList(): [QnaItem[], (next: QnaItem[]) => void, boolean] {
  const [raw, set, loaded] = useLocalList<Stored>(QNA_KEY, []);
  const [cached, setCached] = useState<Stored[] | null>(null);
  useEffect(() => {
    if (!isServerMode()) return;
    try { const c = localStorage.getItem(CACHE_KEY); if (c) setCached(JSON.parse(c)); } catch { /* 없음 */ }
  }, []);
  useEffect(() => {
    if (!loaded || !isServerMode()) return;
    const t = setTimeout(() => {
      try { localStorage.setItem(CACHE_KEY, JSON.stringify(raw.filter(it => !it.imported))); } catch { /* 용량 초과 — 보관 생략 */ }
    }, 800);
    return () => clearTimeout(t);
  }, [raw, loaded]);
  const src = loaded || !cached ? raw : cached;
  const list = useMemo(() => src.map(normalize), [src]);
  return [list, set as (next: QnaItem[]) => void, loaded];
}

export function useQnaMeta(): [QnaMeta, (next: QnaMeta) => void] {
  const read = () => ({ ...EMPTY_META, ...getSetting<Partial<QnaMeta>>(QNA_META_KEY, {}) });
  const [meta, setMeta] = useState<QnaMeta>(EMPTY_META);
  useEffect(() => {
    setMeta(read());
    return onSettingChange(k => { if (k === QNA_META_KEY) setMeta(read()); });
  }, []);
  const save = useCallback((next: QnaMeta) => { setMeta(next); setSetting(QNA_META_KEY, next); }, []);
  return [meta, save];
}

/* ---------- 캐릭터 태그 ---------- */

export interface CharRule { name: string; re: RegExp }

export function parseCharacters(text: string): CharRule[] {
  const out: CharRule[] = [];
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#') || !line.includes('|')) continue;
    const i = line.indexOf('|');
    const name = line.slice(0, i).trim();
    const words = line.slice(i + 1).split(',').map(w => w.trim()).filter(Boolean)
      .map(w => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
    if (name && words.length) out.push({ name, re: new RegExp(`\\b(?:${words.join('|')})\\b`) });
  }
  return out;
}

export function autoTags(item: Pick<QnaItem, 'msgs'>, chars: CharRule[]): string[] {
  const text = item.msgs.map(m => m.text).join('\n');
  return chars.filter(c => c.re.test(text)).map(c => c.name);
}

/* ---------- txt 가져오기 (vrel_replies.py 출력) ---------- */

const SEP = /^={20,}\s*$/;
const HEAD = /^\[([^\]]+)\]\s+(.*?)\s+\(#c(\d+)\)\s*$/;           // [시간] 작성자  (#c번호)
const REPLY = /^\s*-->\s*\[([^\]]+)\]\s+(.*?)\s+\(#c(\d+)\)\s*$/; //   --> [시간] Vrelnir  (#c번호)
const ORPHAN = /^\[([^\]]+)\]\s+\(#c(\d+)\)\s*$/;                  // [시간] (#c번호)

function trimBlank(lines: string[]): string {
  let a = 0, b = lines.length;
  while (a < b && !lines[a].trim()) a++;
  while (b > a && !lines[b - 1].trim()) b--;
  return lines.slice(a, b).join('\n');
}

export interface ParsedExtract {
  url: string;
  version: string;      // 제목·주소에서 짐작한 버전명 (못 찾으면 '')
  items: Pick<QnaItem, 'msgs'>[];
}

export function parseExtract(text: string): ParsedExtract {
  const blocks: string[][] = [[]];
  for (const line of text.replace(/\r/g, '').split('\n')) {
    if (SEP.test(line)) blocks.push([]);
    else blocks[blocks.length - 1].push(line);
  }
  const head = blocks.shift()!;
  const url = (head.find(l => /^https?:\/\//.test(l.trim())) ?? '').trim();
  const title = (head.find(l => l.startsWith('제목:')) ?? '').slice(3);
  const items: ParsedExtract['items'] = [];
  type Acc = { role: QnaRole; author: string; time: string; cid: string; lines: string[] };
  const done = ({ lines, ...m }: Acc): QnaMsg => ({ ...m, text: trimBlank(lines) });

  for (let i = 0; i < blocks.length; i++) {
    const lines = blocks[i];
    const first = lines.findIndex(l => l.trim());
    if (first < 0) continue;
    const m = HEAD.exec(lines[first]);
    if (m) {
      const msgs: Acc[] = [{ role: 'q', author: m[2], time: m[1], cid: m[3], lines: [] }];
      for (const line of lines.slice(first + 1)) {
        const r = REPLY.exec(line);
        if (r) msgs.push({ role: 'a', author: r[2], time: r[1], cid: r[3], lines: [] });
        else msgs[msgs.length - 1].lines.push(msgs.length > 1 ? line.replace(/^ {2}/, '') : line);
      }
      items.push({ msgs: msgs.map(done) });
    } else if (lines[first].includes('연결되지 않은')) {
      // 원댓글을 못 찾은 답변 묶음 — 다음 블록에 들어 있다
      let cur: Acc | null = null;
      const flush = () => { if (cur) items.push({ msgs: [done(cur)] }); };
      for (const line of blocks[++i] ?? []) {
        const o = ORPHAN.exec(line);
        if (o) { flush(); cur = { role: 'a', author: 'Vrelnir', time: o[1], cid: o[2], lines: [] }; }
        else cur?.lines.push(line);
      }
      flush();
    }
  }
  return { url, version: guessVersion(title) || guessVersion(url), items };
}

/** 'Degrees of Lewdity version 0.5.13.5' → '0.5.13.5' (점이 없으면 '') */
export function guessVersion(s: string): string {
  return /\d+(?:\.\d+)+/.exec(s)?.[0] ?? '';
}

export const makeItem = (version: string, part: Pick<QnaItem, 'msgs'>, tags: string[]): QnaItem =>
  ({ id: newId() + Math.random().toString(36).slice(2, 6), version, msgs: part.msgs, tags, visibility: 'public' });

/* 직접 만든 메시지도 만든 시각을 남긴다 (화면엔 안 보이지만 나중에 조회용) — 블로그 댓글과 같은 모양 */
const nowStamp = () => {
  const d = new Date(), p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
};
export const emptyMsg = (role: QnaRole): QnaMsg =>
  ({ role, author: role === 'a' ? 'Vrelnir' : '', time: nowStamp(), text: '' });

export const blankItem = (version: string): QnaItem =>
  makeItem(version, { msgs: [emptyMsg('q'), emptyMsg('a')] }, []);

/* ---------- 블로그 글 주소로 바로 가져오기 (vrel_replies.py 와 같은 방식) ---------- */

/* eslint-disable @typescript-eslint/no-explicit-any */
type FeedEntry = any;

async function feed(url: string): Promise<any> {
  // 관리자 전용 통로 — 로그인 토큰을 실어 보낸다 (브라우저 저장 모드면 토큰 없이)
  const token = await backend()?.authToken();
  const res = await fetch(`/api/blogfeed?u=${encodeURIComponent(url)}`, {
    cache: 'no-store', headers: token ? { Authorization: `Bearer ${token}` } : {},
  });
  if (res.status === 401) throw new Error('관리자 로그인 필요');
  if (!res.ok) throw new Error('블로그를 읽지 못했습니다');
  return (await res.json()).feed;
}

/** 게시글 목록 피드에서 주소가 같은 글의 id·제목을 찾는다 */
async function findPost(host: string, path: string, progress: (s: string) => void) {
  for (let start = 1; ; ) {
    progress('게시글 찾는 중…');
    const entries: FeedEntry[] = (await feed(`https://${host}/feeds/posts/summary?alt=json&max-results=150&start-index=${start}`)).entry ?? [];
    if (!entries.length) break;
    for (const e of entries) {
      const alt = (e.link ?? []).find((l: any) => l.rel === 'alternate');
      if (alt && new URL(alt.href).pathname === path) {
        return { id: String(e.id.$t).split('post-').pop()!, title: String(e.title?.$t ?? '') };
      }
    }
    start += entries.length;
  }
  throw new Error('게시글을 찾지 못했습니다');
}

/** 댓글 전부 — 페이지 크기를 바꿔 두 번 읽고 합친다 (그 사이 새 댓글이 달려 목록이 밀려도 빠지지 않게) */
async function fetchComments(host: string, postId: string, progress: (s: string) => void) {
  const merged = new Map<string, FeedEntry>();
  for (const page of [500, 150]) {
    for (let start = 1; ; ) {
      progress(`댓글 ${merged.size}개`);
      const entries: FeedEntry[] = (await feed(`https://${host}/feeds/${postId}/comments/default?alt=json&max-results=${page}&start-index=${start}`)).entry ?? [];
      if (!entries.length) break;
      for (const e of entries) merged.set(e.id.$t, e);
      start += entries.length;
    }
  }
  return [...merged.values()];
}

function htmlToText(raw: string): string {
  const s = raw.replace(/<br\s*\/?>/gi, '\n').replace(/<\/p\s*>/gi, '\n').replace(/<[^>]+>/g, '');
  const t = document.createElement('textarea');   // 엔티티(&amp; 등)만 풀기 — textarea는 아무것도 실행하지 않는다
  t.innerHTML = s;
  return t.value.trim();
}

const lastId = (s?: string) => (s ?? '').match(/\d{6,}/g)?.pop() ?? null;

export async function fetchFromBlog(postUrl: string, progress: (s: string) => void = () => {}): Promise<ParsedExtract> {
  let u: URL;
  try { u = new URL(postUrl.trim()); } catch { throw new Error('주소가 올바르지 않습니다'); }
  const post = await findPost(u.host, u.pathname, progress);
  const raw = await fetchComments(u.host, post.id, progress);

  const comments = raw.map((e: FeedEntry) => {
    let parent: string | null = null;
    for (const l of e.link ?? []) if (l.rel === 'related') parent = lastId(l.href);
    if (!parent) {
      const ref = lastId(e['thr$in-reply-to']?.ref);
      if (ref && ref !== post.id) parent = ref;
    }
    return {
      id: String(e.id.$t).split('post-').pop()!,
      author: String(e.author?.[0]?.name?.$t ?? ''),
      uri: String(e.author?.[0]?.uri?.$t ?? ''),
      time: String(e.published?.$t ?? '').slice(0, 16).replace('T', ' '),
      parent,
      text: htmlToText(String((e.content ?? e.summary ?? {}).$t ?? '')),
    };
  });
  type C = typeof comments[number];
  const byId = new Map(comments.map(c => [c.id, c]));
  const vrelUris = new Set(comments.filter(c => isAnswerer(c.author) && c.uri).map(c => c.uri));
  const isVrel = (c: C) => isAnswerer(c.author) || (!!c.uri && vrelUris.has(c.uri));

  const threads = new Map<string, C[]>();
  const orphans: C[] = [];
  for (const c of comments) {
    if (!isVrel(c)) continue;
    if (c.parent && byId.has(c.parent)) {
      if (!threads.has(c.parent)) threads.set(c.parent, []);
      threads.get(c.parent)!.push(c);
    } else orphans.push(c);
  }
  const msg = (c: C, role: QnaRole): QnaMsg => ({ role, author: c.author, time: c.time, cid: c.id, text: c.text });
  const byTime = (a: { time: string }, b: { time: string }) => a.time.localeCompare(b.time);
  const items: ParsedExtract['items'] = [...threads.keys()]
    .sort((a, b) => byTime(byId.get(a)!, byId.get(b)!))
    .map(pid => ({ msgs: [msg(byId.get(pid)!, 'q'), ...threads.get(pid)!.sort(byTime).map(c => msg(c, 'a'))] }));
  orphans.sort(byTime).forEach(c => items.push({ msgs: [msg(c, 'a')] }));
  return { url: postUrl.trim(), version: guessVersion(post.title), items };
}

/**
 * 이미 가져온 버전에 새로 달린 것만 더하기 — 댓글 번호(cid)로 같은 것을 알아본다.
 * · 처음 보는 묶음 → 버전 맨 뒤에 새 QnA로
 * · 이미 있는 묶음에 새 답변이 달렸으면 → 그 QnA 끝에 덧붙임
 * 직접 고친 내용·번역·순서·태그는 건드리지 않는다.
 */
export function mergeNew(existing: QnaItem[], incoming: ParsedExtract['items']) {
  const keyOf = (p: Pick<QnaItem, 'msgs'>) => p.msgs[0]?.cid ?? '';
  const have = new Map(existing.map(it => [keyOf(it), it]));
  const updated: QnaItem[] = [];
  const added: ParsedExtract['items'] = [];
  for (const p of incoming) {
    const k = keyOf(p);
    const cur = k ? have.get(k) : undefined;
    if (!cur) { added.push(p); continue; }
    const known = new Set(cur.msgs.map(m => m.cid).filter(Boolean));
    const extra = p.msgs.filter(m => m.cid && !known.has(m.cid));
    if (extra.length) updated.push({ ...cur, msgs: [...cur.msgs, ...extra] });
  }
  return { updated, added };
}


/* ---------- 다른 사이트(DoL's Q&A) 내보내기 txt → 「가져온 버전」 ----------
   형식:  [ 출처  ·  날짜 ]  머리줄로 대화 하나가 시작하고, Q: / V: 쌍이 ----- 줄로 나뉜다.
   머리줄 없는 쌍은 앞 대화의 후속 질문. 출처(0.5.13 · DMs · Discord …)가 버전 이름이 된다. */

export const isDolqaExport = (text: string) => /^\uFEFF?DoL Q&A Archive/.test(text);

export function parseDolqa(text: string): { version: string; msgs: QnaMsg[] }[] {
  const body = text.replace(/\r/g, '').split(/^=+\s*$/m).slice(1).join('\n');
  const groups: { version: string; time: string; msgs: QnaMsg[] }[] = [];
  let cur: (typeof groups)[number] | null = null;
  for (const raw of body.split(/^-{10,}\s*$/m)) {
    let b = raw.trim();
    if (!b) continue;
    const h = b.match(/^\[ (.+?)\s+·\s+(.+?) \]\s*\n?/);
    if (h) { cur = { version: h[1].trim(), time: h[2].trim(), msgs: [] }; groups.push(cur); b = b.slice(h[0].length); }
    if (!cur) { cur = { version: '기타', time: '', msgs: [] }; groups.push(cur); }
    let m: QnaMsg | null = null;
    for (const line of b.split('\n')) {
      const mm = line.match(/^(Q|V):\s?(.*)$/);
      if (mm) {
        m = { role: mm[1] === 'Q' ? 'q' : 'a', author: mm[1] === 'V' ? 'Vrelnir' : '', time: cur.time, text: mm[2] };
        cur.msgs.push(m);
      } else if (m) m.text += '\n' + line;
      else if (line.trim()) { m = { role: 'q', author: '', time: cur.time, text: line }; cur.msgs.push(m); }
    }
  }
  return groups
    .map(g => ({ version: g.version, msgs: g.msgs.map(m => ({ ...m, text: m.text.trim() })).filter(m => m.text) }))
    .filter(g => g.msgs.length);
}

/** 같은 대화인지 — 다시 가져올 때 이미 있는 것은 건너뛴다 */
export const IMPORT_VER = '가져온 버전';
export const importKey = (it: { version: string; src?: string; msgs: QnaMsg[] }) =>
  (it.src ?? it.version) + '|' + (it.msgs[0]?.text ?? '').replace(/\s+/g, ' ').slice(0, 120);
