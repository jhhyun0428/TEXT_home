'use client';
/**
 * QnA 모음 — 블로그 댓글에서 뽑은 「질문 + 작가 답변」을 한 묶음씩 모아 보는 곳.
 *
 * · QnA 한 묶음 = 문서(행) 하나 (컬렉션 `qna`). 쓰기는 관리자만 — 규칙에서 따로 막는다.
 * · 한 버전 안의 순서 = 목록 배열 순서. 번호(QnA 1, 2, …)는 그 순서로 매긴다 — 따로 저장하지 않으므로
 *   순서를 바꾸거나 지워도 번호가 저절로 맞는다.
 * · 버전 목록·캐릭터 태그 목록은 설정 한 칸(`ohome.qnameta.v1`)에 둔다.
 * · 가져오기 형식은 vrel_replies.py 가 만드는 txt 그대로다.
 */
import { useCallback, useEffect, useState } from 'react';
import { useLocalList, newId } from './postStore';
import { getSetting, setSetting, onSettingChange } from './settingStore';
import { backend } from './backend';

export const QNA_KEY = 'ohome.qna.v1';
export const QNA_META_KEY = 'ohome.qnameta.v1';

export interface QnaMsg {
  author: string;
  time: string;      // 'YYYY-MM-DD HH:MM' (원문 그대로)
  text: string;
  cid?: string;      // 블로그 댓글 번호 — 원문 링크용
}

export interface QnaItem {
  id: string;
  version: string;
  q: QnaMsg | null;  // 원댓글을 못 찾은 답변은 null
  a: QnaMsg[];       // 작가 답변 (보통 1개)
  tags: string[];
  visibility?: 'public';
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

/** 답변자로 볼 이름 (소문자) — 색 구분용 */
export const isAnswerer = (name: string) => name.trim().toLowerCase() === 'vrelnir';

/* ---------- 저장소 훅 ---------- */

export function useQnaList() {
  return useLocalList<QnaItem>(QNA_KEY, []);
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

export function autoTags(item: Pick<QnaItem, 'q' | 'a'>, chars: CharRule[]): string[] {
  const text = [item.q, ...item.a].filter(Boolean).map(m => m!.text).join('\n');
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
  items: Pick<QnaItem, 'q' | 'a'>[];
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

  for (let i = 0; i < blocks.length; i++) {
    const lines = blocks[i];
    const first = lines.findIndex(l => l.trim());
    if (first < 0) continue;
    const m = HEAD.exec(lines[first]);
    if (m) {
      const q = { author: m[2], time: m[1], cid: m[3], lines: [] as string[] };
      const replies: typeof q[] = [];
      let cur = q;
      for (const line of lines.slice(first + 1)) {
        const r = REPLY.exec(line);
        if (r) { cur = { author: r[2], time: r[1], cid: r[3], lines: [] }; replies.push(cur); }
        else cur.lines.push(cur === q ? line : line.replace(/^ {2}/, ''));
      }
      const msg = ({ author, time, cid, lines: ls }: typeof q): QnaMsg => ({ author, time, cid, text: trimBlank(ls) });
      items.push({ q: msg(q), a: replies.map(msg) });
    } else if (lines[first].includes('연결되지 않은')) {
      // 원댓글을 못 찾은 답변 묶음 — 다음 블록에 들어 있다
      const body = blocks[++i] ?? [];
      let cur: { time: string; cid: string; lines: string[] } | null = null;
      const flush = () => {
        if (cur) items.push({ q: null, a: [{ author: 'Vrelnir', time: cur.time, cid: cur.cid, text: trimBlank(cur.lines) }] });
      };
      for (const line of body) {
        const o = ORPHAN.exec(line);
        if (o) { flush(); cur = { time: o[1], cid: o[2], lines: [] }; }
        else cur?.lines.push(line);
      }
      flush();
    }
  }
  return { url, version: guessVersion(title) || guessVersion(url), items };
}

/** 'Degrees of Lewdity version 0.5.13.5' → '0.5.13.5', '...-version-05135.html' → '' (점이 없으면 모름) */
export function guessVersion(s: string): string {
  return /\d+(?:\.\d+)+/.exec(s)?.[0] ?? '';
}

export const makeItem = (version: string, part: Pick<QnaItem, 'q' | 'a'>, tags: string[]): QnaItem =>
  ({ id: newId() + Math.random().toString(36).slice(2, 6), version, q: part.q, a: part.a, tags, visibility: 'public' });

export const blankItem = (version: string): QnaItem =>
  makeItem(version, { q: { author: '', time: '', text: '' }, a: [{ author: 'Vrelnir', time: '', text: '' }] }, []);

/* ---------- 블로그 글 주소로 바로 가져오기 (vrel_replies.py 와 같은 방식) ---------- */

/* eslint-disable @typescript-eslint/no-explicit-any */
type FeedEntry = any;

async function feed(url: string): Promise<any> {
  // 관리자 전용 통로 — 로그인 토큰을 실어 보낸다 (브라우저 저장 모드면 토큰 없이)
  const token = await backend()?.authToken();
  const res = await fetch(`/api/blogfeed?u=${encodeURIComponent(url)}`, {
    cache: 'no-store', headers: token ? { Authorization: `Bearer ${token}` } : {},
  });
  if (res.status === 401) throw new Error('관리자로 로그인해야 가져올 수 있습니다');
  if (!res.ok) throw new Error('블로그에서 읽어 오지 못했습니다 — 주소를 확인하거나 잠시 뒤 다시 해 주세요');
  return (await res.json()).feed;
}

/** 게시글 목록 피드에서 주소가 같은 글의 id·제목을 찾는다 */
async function findPost(host: string, path: string, progress: (s: string) => void) {
  for (let start = 1; ; ) {
    progress(`게시글 찾는 중… (${start}번째 글부터)`);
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
  throw new Error('그 주소의 게시글을 찾지 못했습니다');
}

/** 댓글 전부 — 페이지 크기를 바꿔 두 번 읽고 합친다 (그 사이 새 댓글이 달려 목록이 밀려도 빠지지 않게) */
async function fetchComments(host: string, postId: string, progress: (s: string) => void) {
  const merged = new Map<string, FeedEntry>();
  for (const page of [500, 150]) {
    for (let start = 1; ; ) {
      progress(`댓글 읽는 중… ${merged.size}개`);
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
  try { u = new URL(postUrl.trim()); } catch { throw new Error('블로그 글 주소를 넣어 주세요'); }
  const post = await findPost(u.host, u.pathname, progress);
  const raw = await fetchComments(u.host, post.id, progress);
  progress('정리하는 중…');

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
  const byId = new Map(comments.map(c => [c.id, c]));
  const vrelUris = new Set(comments.filter(c => isAnswerer(c.author) && c.uri).map(c => c.uri));
  const isVrel = (c: typeof comments[number]) => isAnswerer(c.author) || (!!c.uri && vrelUris.has(c.uri));

  const threads = new Map<string, typeof comments>();
  const orphans: typeof comments = [];
  for (const c of comments) {
    if (!isVrel(c)) continue;
    if (c.parent && byId.has(c.parent)) {
      if (!threads.has(c.parent)) threads.set(c.parent, []);
      threads.get(c.parent)!.push(c);
    } else orphans.push(c);
  }
  const msg = (c: typeof comments[number]): QnaMsg => ({ author: c.author, time: c.time, cid: c.id, text: c.text });
  const byTime = (a: { time: string }, b: { time: string }) => a.time.localeCompare(b.time);
  const items: ParsedExtract['items'] = [...threads.keys()]
    .sort((a, b) => byTime(byId.get(a)!, byId.get(b)!))
    .map(pid => ({ q: msg(byId.get(pid)!), a: threads.get(pid)!.sort(byTime).map(msg) }));
  orphans.sort(byTime).forEach(c => items.push({ q: null, a: [msg(c)] }));
  return { url: postUrl.trim(), version: guessVersion(post.title), items };
}

/**
 * 이미 가져온 버전에 새로 달린 것만 더하기 — 댓글 번호(cid)로 같은 것을 알아본다.
 * · 처음 보는 질문(또는 원댓글 없는 답변) → 버전 맨 뒤에 새 QnA로
 * · 이미 있는 질문에 새 답변이 달렸으면 → 그 QnA에 답변만 덧붙임
 * 직접 고친 내용·순서·태그는 건드리지 않는다.
 */
export function mergeNew(existing: QnaItem[], incoming: ParsedExtract['items']) {
  const keyOf = (p: Pick<QnaItem, 'q' | 'a'>) => p.q?.cid ?? p.a[0]?.cid ?? '';
  const have = new Map(existing.map(it => [keyOf(it), it]));
  const updated: QnaItem[] = [];
  const added: ParsedExtract['items'] = [];
  for (const p of incoming) {
    const k = keyOf(p);
    const cur = k ? have.get(k) : undefined;
    if (!cur) { added.push(p); continue; }
    const known = new Set(cur.a.map(m => m.cid).filter(Boolean));
    const extra = p.a.filter(m => m.cid && !known.has(m.cid));
    if (extra.length) updated.push({ ...cur, a: [...cur.a, ...extra] });
  }
  return { updated, added };
}
