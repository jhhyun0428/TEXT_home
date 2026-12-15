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
