'use client';
/**
 * QnA 모음 — Twine SugarCube 기본 화면처럼 왼쪽 사이드바 + 본문 한 장(passage).
 *
 * 주소 (쿼리 하나로 화면이 정해진다 — 새로고침·링크 공유가 그대로 된다)
 *   /qna                     처음 화면 (버전 목록·캐릭터)
 *   /qna?v=0.5.13.5          버전 목차
 *   /qna?v=0.5.13.5&n=12     QnA 12
 *   /qna?tag=로빈            로빈 태그가 붙은 QnA 목록
 *   /qna?tag=로빈&n=3        그 목록의 3번째 — 이전/다음이 로빈 QnA끼리 오간다
 *   /qna?q=검색어            전체 버전 검색
 *   /qna?view=tags           캐릭터별 개수
 *   /qna?view=admin          관리 — 관리자가 아니면 처음 화면
 *
 * 한 QnA는 메시지 순서 목록(q·a·q·a …)이고 메시지마다 번역을 둘 수 있다 (lib/qnaStore).
 * 이 페이지에서는 홈의 상단 메뉴·BGM 바를 숨기고 QnA 상자만 화면 가득 보인다 (body.qna-solo).
 * 화면에 설명 문장을 넣지 않는다 (사용자 요청) — 제목·버튼·숫자만.
 */
import React, { Suspense, useCallback, useEffect, useMemo, useState } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { useAuth } from '@/lib/auth';
import {
  useQnaList, useQnaMeta, parseCharacters, autoTags, parseExtract, makeItem, blankItem, emptyMsg,
  fetchFromBlog, mergeNew, isDolqaExport, parseDolqa, importKey, IMPORT_VER, type QnaItem, type QnaMsg, type QnaRole, type ParsedExtract,
} from '@/lib/qnaStore';
import { useConfirmDelete } from '@/components/ui/Modal';
import { useToast } from '@/components/ui/Toast';

type Nav = Record<string, string | number | undefined>;

/* 가져온 버전에서 캐릭터 태그가 하나도 안 붙은 것 */
const UNTAGGED = '미분류';

const hrefOf = (p: Nav) => {
  const s = new URLSearchParams();
  Object.entries(p).forEach(([k, v]) => { if (v !== undefined && v !== '') s.set(k, String(v)); });
  const q = s.toString();
  return q ? `/qna?${q}` : '/qna';
};

/* ---------- 본문 글자 ---------- */

function MsgText({ text, className = 'qna-body' }: { text: string; className?: string }) {
  return (
    <div className={className}>
      {text.split('\n').map((line, i) => {
        const parts = line.split(/(https?:\/\/[^\s]+)/g).map((p, j) =>
          /^https?:\/\//.test(p) ? <a key={j} href={p} target="_blank" rel="noopener noreferrer">{p}</a> : p);
        return (
          <React.Fragment key={i}>
            {i > 0 && <br />}
            {/^\s*>/.test(line) ? <span className="qna-quote">{parts}</span> : parts}
          </React.Fragment>
        );
      })}
    </div>
  );
}

/* 작성자 이름·시간은 화면에 내지 않는다 (사용자 요청) — 시간·댓글 id(cid)는 데이터에 그대로 남아 있고,
   cid는 「원문」 링크로만 쓴다 */
const SrcLink = ({ m, src }: { m: QnaMsg; src?: string }) =>
  src && m.cid ? <a className="qna-src" href={`${src}#c${m.cid}`} target="_blank" rel="noopener noreferrer">원문</a> : null;

function Msg({ m, src }: { m: QnaMsg; src?: string }) {
  return (
    <div className={`qna-msg is-${m.role}`}>
      <div className="qna-who">
        <span className="qna-badge">{m.role === 'a' ? 'A' : 'Q'}</span>
        <SrcLink m={m} src={src} />
      </div>
      <MsgText text={m.text} />
      {m.tr?.trim() && <MsgText text={m.tr} className="qna-body qna-tr" />}
    </div>
  );
}

/* 질문이 여러 개인 QnA — 질문 하나와 그 뒤 답들을 한 상자로 묶는다 (답은 상자 안에 들여서) */
function Pairs({ msgs, src }: { msgs: QnaMsg[]; src?: string }) {
  const pairs: { q?: QnaMsg; as: QnaMsg[] }[] = [];
  for (const m of msgs) {
    if (m.role === 'q' || !pairs.length) pairs.push(m.role === 'q' ? { q: m, as: [] } : { as: [m] });
    else pairs[pairs.length - 1].as.push(m);
  }
  return (
    <>
      {pairs.map((p, i) => (
        <div className="qna-pair" key={i}>
          {p.q && (
            <div className="qna-pq">
              <SrcLink m={p.q} src={src} />
              <MsgText text={p.q.text} />
              {p.q.tr?.trim() && <MsgText text={p.q.tr} className="qna-body qna-tr" />}
            </div>
          )}
          {p.as.map((a, j) => (
            <div className="qna-pa" key={j}>
              <SrcLink m={a} src={src} />
              <MsgText text={a.text} />
              {a.tr?.trim() && <MsgText text={a.tr} className="qna-body qna-tr" />}
            </div>
          ))}
        </div>
      ))}
    </>
  );
}

/* ---------- 관리자: 한 QnA 고치기 ---------- */

function ItemEditor({ item, onSave, onCancel }: {
  item: QnaItem; onSave: (next: QnaItem) => void; onCancel: () => void;
}) {
  const [msgs, setMsgs] = useState<QnaMsg[]>(item.msgs);
  const [tags, setTags] = useState(item.tags.join(', '));
  const set = (i: number, m: QnaMsg) => setMsgs(msgs.map((x, j) => (j === i ? m : x)));
  const move = (i: number, d: -1 | 1) => {
    const j = i + d;
    if (j < 0 || j >= msgs.length) return;
    const next = [...msgs];
    [next[i], next[j]] = [next[j], next[i]];
    setMsgs(next);
  };
  const rows = (s: string) => Math.min(18, Math.max(3, s.split('\n').length + 1));
  /* 번역이 빈 메시지는 tr 칸을 아예 빼고 저장 */
  const clean = (m: QnaMsg): QnaMsg => {
    if (m.tr?.trim()) return m;
    const { tr: _drop, ...rest } = m;
    void _drop;
    return rest;
  };
  return (
    <div className="qna-editor">
      {msgs.map((m, i) => (
        <div key={i} className={`qna-edit-msg is-${m.role}`}>
          <div className="qna-edit-row">
            <select value={m.role} onChange={e => set(i, { ...m, role: e.target.value as QnaRole })}>
              <option value="q">Q</option>
              <option value="a">A</option>
            </select>
            <button type="button" className="qna-btn ghost" disabled={i === 0} onClick={() => move(i, -1)}>↑</button>
            <button type="button" className="qna-btn ghost" disabled={i === msgs.length - 1} onClick={() => move(i, 1)}>↓</button>
            <button type="button" className="qna-btn danger" onClick={() => setMsgs(msgs.filter((_, j) => j !== i))}>×</button>
          </div>
          <textarea value={m.text} placeholder="원문" rows={rows(m.text)} onChange={e => set(i, { ...m, text: e.target.value })} />
          <textarea value={m.tr ?? ''} placeholder="번역" rows={rows(m.tr ?? '')} className="qna-tr-input"
            onChange={e => set(i, { ...m, tr: e.target.value })} />
        </div>
      ))}
      <div className="qna-edit-actions">
        <button type="button" className="qna-btn ghost" onClick={() => setMsgs([...msgs, emptyMsg('q')])}>+ Q</button>
        <button type="button" className="qna-btn ghost" onClick={() => setMsgs([...msgs, emptyMsg('a')])}>+ A</button>
      </div>
      <label className="qna-edit-tags">태그
        <input value={tags} onChange={e => setTags(e.target.value)} placeholder="로빈, 휘트니" />
      </label>
      <div className="qna-edit-actions">
        <button type="button" className="qna-btn" onClick={() => onSave({
          ...item,
          msgs: msgs.map(clean),
          tags: [...new Set(tags.split(',').map(t => t.trim()).filter(Boolean))],
        })}>저장</button>
        <button type="button" className="qna-btn ghost" onClick={onCancel}>취소</button>
      </div>
    </div>
  );
}

/* ---------- 관리 화면 ---------- */

function AdminPanel({ list, setList, byVersion, versions, go }: {
  list: QnaItem[]; setList: (n: QnaItem[]) => void;
  byVersion: Map<string, QnaItem[]>; versions: string[]; go: (p: Nav) => void;
}) {
  const [meta, setMeta] = useQnaMeta();
  const toast = useToast();
  const confirm = useConfirmDelete();
  const [parsed, setParsed] = useState<ParsedExtract | null>(null);
  const [verName, setVerName] = useState('');
  const [newVer, setNewVer] = useState('');
  const [blogUrl, setBlogUrl] = useState('');
  const [busy, setBusy] = useState('');      // 블로그에서 읽는 중 진행 표시
  const [chars, setChars] = useState(meta.characters);
  useEffect(() => { setChars(meta.characters); }, [meta.characters]);

  const [ext, setExt] = useState<{ version: string; msgs: QnaMsg[] }[] | null>(null);
  const readText = (text: string) => {
    if (isDolqaExport(text)) { setParsed(null); setExt(parseDolqa(text)); return; }
    setExt(null);
    const p = parseExtract(text);
    setParsed(p);
    setVerName(p.version);
    if (!p.items.length) toast('0개');
  };
  const onFile = async (f: File | undefined) => { if (f) readText(await f.text()); };

  /* 블로그 글 주소 → 댓글을 읽어 QnA로. 이미 가져온 글이면 그 버전 이름을 채워 새 것만 더하게 */
  const readBlog = async () => {
    const url = blogUrl.trim();
    if (!url || busy) return;
    setParsed(null);
    setBusy('…');
    try {
      const p = await fetchFromBlog(url, setBusy);
      const strip = (s: string) => s.replace(/[?#].*$/, '');
      const known = meta.versions.find(x => x.url && strip(x.url) === strip(url));
      setParsed(p);
      setVerName(known?.name ?? p.version);
      if (!p.items.length) toast('0개');
    } catch (e) {
      toast(e instanceof Error ? e.message : '실패');
    }
    setBusy('');
  };
  const existingCount = byVersion.get(verName.trim())?.length ?? 0;

  /* 다른 사이트 정리본 → 「가져온 버전」 (관리자만 · 블로그 버전과 섞이지 않게). 다시 넣으면 없는 것만 */
  const importedCount = list.filter(it => it.imported).length;
  const doImportExt = () => {
    if (!ext) return;
    const rules = parseCharacters(meta.characters);
    const have = new Set(list.filter(it => it.imported).map(importKey));
    const add = ext.filter(g => !have.has(importKey(g)))
      .map(g => ({ ...makeItem(IMPORT_VER, g, autoTags(g, rules)), src: g.version, visibility: 'private' as const, imported: true }));
    setList([...list, ...add]);
    setExt(null);
    toast(`${add.length}개`);
    go({ imp: 1 });
  };

  const addVersionMeta = (name: string, url?: string) => {
    if (!meta.versions.some(v => v.name === name)) setMeta({ ...meta, versions: [{ name, url }, ...meta.versions] });
  };

  const doImport = () => {
    const name = verName.trim();
    if (!parsed || !name) return;
    const rules = parseCharacters(meta.characters);
    const have = byVersion.get(name) ?? [];
    if (have.length) {
      // 이미 있는 버전 — 새로 달린 것만 더한다 (고친 내용·번역·순서·태그는 그대로)
      const { updated, added } = mergeNew(have, parsed.items);
      const upd = new Map(updated.map(it => [it.id, { ...it, tags: [...new Set([...it.tags, ...autoTags(it, rules)])] }]));
      setList([...list.map(it => upd.get(it.id) ?? it), ...added.map(p => makeItem(name, p, autoTags(p, rules)))]);
      toast(`+${added.length} / 답변 추가 ${updated.length}`);
    } else {
      setList([...list, ...parsed.items.map(p => makeItem(name, p, autoTags(p, rules)))]);
      addVersionMeta(name, parsed.url || undefined);
      toast(`${parsed.items.length}개`);
    }
    setParsed(null);
    go({ v: name });
  };

  const makeEmpty = () => {
    const name = newVer.trim();
    if (!name) return;
    if (versions.includes(name)) { toast('이미 있는 버전'); return; }
    addVersionMeta(name);
    setList([...list, blankItem(name)]);
    setNewVer('');
    go({ v: name, n: 1, edit: 1 });
  };

  const moveVersion = (name: string, d: -1 | 1) => {
    const vs = [...meta.versions];
    const i = vs.findIndex(v => v.name === name);
    const j = i + d;
    if (i < 0 || j < 0 || j >= vs.length) return;
    [vs[i], vs[j]] = [vs[j], vs[i]];
    setMeta({ ...meta, versions: vs });
  };

  const removeVersion = (name: string) => confirm.ask(`${name} 삭제`, () => {
    setList(list.filter(it => it.version !== name));
    setMeta({ ...meta, versions: meta.versions.filter(v => v.name !== name) });
  }, `QnA ${byVersion.get(name)?.length ?? 0}개`);

  const setUrl = (name: string, url: string) =>
    setMeta({ ...meta, versions: meta.versions.map(v => (v.name === name ? { ...v, url } : v)) });

  const retag = () => {
    const rules = parseCharacters(chars);
    setList(list.map(it => {
      const add = autoTags(it, rules).filter(t => !it.tags.includes(t));
      return add.length ? { ...it, tags: [...it.tags, ...add] } : it;
    }));
  };

  return (
    <>
      <h1>관리</h1>

      <h2>블로그 글</h2>
      <form className="qna-edit-row" onSubmit={e => { e.preventDefault(); void readBlog(); }}>
        <input value={blogUrl} onChange={e => setBlogUrl(e.target.value)} placeholder="https://vrelnir.blogspot.com/…" />
        <button type="submit" className="qna-btn" disabled={!blogUrl.trim() || !!busy}>읽기</button>
      </form>
      {busy && <p className="qna-muted">{busy}</p>}

      {parsed && parsed.items.length > 0 && (
        <div className="qna-box">
          <p>QnA {parsed.items.length}</p>
          <div className="qna-edit-row">
            <input value={verName} onChange={e => setVerName(e.target.value)} placeholder="버전" />
            <button type="button" className="qna-btn" disabled={!verName.trim()} onClick={doImport}>
              {existingCount ? '새 것만 추가' : '가져오기'}
            </button>
          </div>
        </div>
      )}

      {ext && ext.length > 0 && (
        <div className="qna-box">
          <p><span className="qna-imp">가져온 버전</span> QnA {ext.length}</p>
          <button type="button" className="qna-btn" onClick={doImportExt}>{importedCount ? '새 것만 추가' : '가져오기'}</button>
        </div>
      )}

      <details className="qna-details">
        <summary>txt</summary>
        <input type="file" accept=".txt,text/plain" onChange={e => onFile(e.target.files?.[0])} />
        <textarea className="qna-paste" rows={4} onChange={e => { if (e.target.value.trim()) readText(e.target.value); }} />
      </details>

      <h2>버전</h2>
      <div className="qna-edit-row">
        <input value={newVer} onChange={e => setNewVer(e.target.value)} placeholder="버전" />
        <button type="button" className="qna-btn" onClick={makeEmpty}>새 버전</button>
      </div>
      <ul className="qna-admin-list">
        {meta.versions.map((v, i) => (
          <li key={v.name}>
            <b>{v.name}</b> <span className="qna-muted">{byVersion.get(v.name)?.length ?? 0}</span>
            <input defaultValue={v.url ?? ''} placeholder="원문 주소" onBlur={e => setUrl(v.name, e.target.value.trim())} />
            <button type="button" className="qna-btn ghost" disabled={i === 0} onClick={() => moveVersion(v.name, -1)}>↑</button>
            <button type="button" className="qna-btn ghost" disabled={i === meta.versions.length - 1} onClick={() => moveVersion(v.name, 1)}>↓</button>
            <button type="button" className="qna-btn danger" onClick={() => removeVersion(v.name)}>삭제</button>
          </li>
        ))}
      </ul>

      <h2>캐릭터</h2>
      <textarea className="qna-paste" rows={12} value={chars} onChange={e => setChars(e.target.value)} />
      <div className="qna-edit-actions">
        <button type="button" className="qna-btn" onClick={() => { setMeta({ ...meta, characters: chars }); toast('저장'); }}>저장</button>
        <button type="button" className="qna-btn ghost" onClick={() => { setMeta({ ...meta, characters: chars }); retag(); toast('저장'); }}>저장 + 태그 다시 붙이기</button>
      </div>
      {confirm.element}
    </>
  );
}

/* ---------- 사이드바 맨 아래: 로그인 / 로그아웃 ---------- */

function LoginBox() {
  const { user, login, logout } = useAuth();
  const [open, setOpen] = useState(false);
  const [id, setId] = useState('');
  const [pw, setPw] = useState('');
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);

  if (user) {
    return (
      <div className="qna-login">
        <span className="qna-muted">{user.nickname}</span>
        <button type="button" className="qna-btn ghost" onClick={() => { void logout(); }}>로그아웃</button>
      </div>
    );
  }
  if (!open) {
    return <div className="qna-login"><button type="button" className="qna-btn ghost" onClick={() => setOpen(true)}>로그인</button></div>;
  }
  return (
    <form className="qna-login-form" onSubmit={async e => {
      e.preventDefault();
      setErr(''); setBusy(true);
      const r = await login(id.trim(), pw);
      setBusy(false);
      if (!r.ok) { setErr(r.error ?? '실패'); return; }
      setPw(''); setOpen(false);
    }}>
      <input value={id} onChange={e => setId(e.target.value)} placeholder="아이디" autoComplete="username" autoFocus />
      <input type="password" value={pw} onChange={e => setPw(e.target.value)} placeholder="비밀번호" autoComplete="current-password" />
      {err && <p className="qna-login-err">{err}</p>}
      <div className="qna-edit-actions">
        <button type="submit" className="qna-btn" disabled={busy || !id.trim() || !pw}>로그인</button>
        <button type="button" className="qna-btn ghost" onClick={() => { setOpen(false); setErr(''); }}>취소</button>
      </div>
    </form>
  );
}

/* ---------- 페이지 ---------- */

function QnaInner() {
  const router = useRouter();
  const params = useSearchParams();
  const { isAdmin } = useAuth();
  const confirm = useConfirmDelete();
  const [list, setList, loaded] = useQnaList();
  const [meta] = useQnaMeta();
  /* 사이드바: null = 화면 폭에 맡김 (PC 펼침 · 휴대폰 접힘), true/false = 직접 펼치거나 접음 */
  const [barOpen, setBarOpen] = useState<boolean | null>(null);
  const narrow = () => window.matchMedia('(max-width: 760px)').matches;
  const [search, setSearch] = useState('');
  const [jump, setJump] = useState('');

  /* 「가져온 버전」 — 관리자만 보는 글 하나. 그 안의 링크·이전/다음·검색은 가져온 것끼리만 오간다 */
  const imp = params.get('imp') === '1' && isAdmin;
  const v = imp ? IMPORT_VER : (params.get('v') ?? '');
  const tag = params.get('tag') ?? '';
  const q = params.get('q') ?? '';
  const view = params.get('view') ?? '';
  const n = parseInt(params.get('n') ?? '', 10) || 0;
  const pool = useMemo(() => list.filter(it => !!it.imported === imp), [list, imp]);
  /* 서버 목록을 받기 전(보관본으로 그리는 동안)엔 고치지 못하게 */
  const canEdit = isAdmin && loaded;
  const editing = params.get('edit') === '1' && canEdit;

  /* go: 지금 보기(가져온 버전 여부)를 유지 · goOut: 일반 보기로 */
  const goOut = useCallback((p: Nav) => {
    router.push(hrefOf(p));
    if (narrow()) setBarOpen(null);
  }, [router]);
  const go = useCallback((p: Nav) => goOut(imp ? { imp: 1, ...p } : p), [goOut, imp]);

  /* 홈의 상단 메뉴·BGM 바 숨기기 — 이 페이지를 떠나면 원래대로 */
  useEffect(() => {
    document.body.classList.add('qna-solo');
    return () => document.body.classList.remove('qna-solo');
  }, []);

  useEffect(() => { setSearch(q); }, [q]);
  useEffect(() => { setJump(''); window.scrollTo({ top: 0 }); }, [v, tag, n, q, view, imp]);

  /* 버전 순서: 설정의 목록 순(위가 최신) → 목록엔 없는데 글은 있는 버전은 뒤에 */
  const byVersion = useMemo(() => {
    const m = new Map<string, QnaItem[]>();
    for (const it of pool) {
      if (!m.has(it.version)) m.set(it.version, []);
      m.get(it.version)!.push(it);
    }
    return m;
  }, [pool]);
  /* 일반 버전 목록 (가져온 것 제외) — 사이드바·처음 화면은 어느 보기에서든 이걸 보여 준다 */
  const mainVersions = useMemo(() => {
    const names = meta.versions.map(x => x.name);
    const extra = [...new Set(list.filter(it => !it.imported).map(it => it.version))].filter(x => !names.includes(x));
    return [...names, ...extra];
  }, [meta.versions, list]);
  const impCount = useMemo(() => (isAdmin ? list.filter(it => it.imported).length : 0), [list, isAdmin]);
  const versions = imp ? (pool.length ? [IMPORT_VER] : []) : mainVersions;
  const urlOf = (ver: string) => meta.versions.find(x => x.name === ver)?.url;
  const numOf = (it: QnaItem) => (byVersion.get(it.version)?.indexOf(it) ?? -1) + 1;

  const tagCounts = useMemo(() => {
    const c = new Map<string, number>();
    for (const it of pool) {
      if (!it.tags.length && imp) c.set(UNTAGGED, (c.get(UNTAGGED) ?? 0) + 1);
      for (const t of it.tags) c.set(t, (c.get(t) ?? 0) + 1);
    }
    return c;
  }, [pool, imp]);
  const charNames = useMemo(() => parseCharacters(meta.characters).map(c => c.name), [meta.characters]);
  const allTags = useMemo(() => {
    const rest = [...tagCounts.keys()].filter(t => !charNames.includes(t) && t !== UNTAGGED);
    return [...charNames, ...rest, ...(tagCounts.has(UNTAGGED) ? [UNTAGGED] : [])];
  }, [charNames, tagCounts]);
  const hasTag = (it: QnaItem, t: string) => (t === UNTAGGED ? !it.tags.length : it.tags.includes(t));
  const tagged = useMemo(() => (tag ? versions.flatMap(ver => (byVersion.get(ver) ?? []).filter(it => hasTag(it, tag))) : []),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [tag, versions, byVersion]);

  /* 지금 화면이 QnA 한 장이면: 무엇을 보여 주고, 이전/다음은 어디로 */
  const seq = tag ? tagged : (byVersion.get(v) ?? []);
  const current = n ? seq[n - 1] : undefined;
  const base: Nav = tag ? { tag } : { v };

  /* ←/→ 로 이전/다음 */
  useEffect(() => {
    if (!current || editing) return;
    const onKey = (e: KeyboardEvent) => {
      if ((e.target as HTMLElement).closest('input, textarea, select')) return;
      if (e.key === 'ArrowLeft' && n > 1) go({ ...base, n: n - 1 });
      if (e.key === 'ArrowRight' && n < seq.length) go({ ...base, n: n + 1 });
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  /* ---- 관리자 동작 (한 QnA) ---- */
  const replace = (next: QnaItem) => setList(list.map(it => (it.id === next.id ? next : it)));
  const blank = (ver: string): QnaItem => (imp ? { ...blankItem(ver), visibility: 'private', imported: true } : blankItem(ver));
  const addAfter = (it: QnaItem) => {
    const item = blank(it.version);
    const next = [...list];
    next.splice(list.indexOf(it) + 1, 0, item);
    setList(next);
    go({ v: it.version, n: numOf(it) + 1, edit: 1 });
  };
  const remove = (it: QnaItem) => confirm.ask(`${it.version} QnA ${numOf(it)} 삭제`, () => {
    setList(list.filter(x => x.id !== it.id));
    const left = seq.length - 1;
    if (!left) go(base); else go({ ...base, n: Math.min(n, left) });
  });

  /* ---- 화면별 본문 ---- */
  let body: React.ReactNode = null;
  let caption: { label: string; pos?: number; total: number } | null = null;
  const link = (p: Nav, label: React.ReactNode, cls?: string) => (
    <a href={hrefOf(imp ? { imp: 1, ...p } : p)} className={cls} onClick={e => { e.preventDefault(); go(p); }}>{label}</a>
  );
  const outLink = (p: Nav, label: React.ReactNode, cls?: string) => (
    <a href={hrefOf(p)} className={cls} onClick={e => { e.preventDefault(); goOut(p); }}>{label}</a>
  );
  const tagLinks = (tags: string[]) => tags.length > 0 && (
    <span className="qna-tags">{tags.map(t => <React.Fragment key={t}>{link({ tag: t }, t, 'qna-tag')}</React.Fragment>)}</span>
  );

  if (!loaded && !list.length) {
    body = null;
  } else if (view === 'admin' && isAdmin) {
    body = loaded ? <AdminPanel list={list} setList={setList} byVersion={byVersion} versions={versions} go={go} /> : null;
  } else if (view === 'tags') {
    body = (
      <>
        <h1>캐릭터별 보기</h1>
        <ul className="qna-toc qna-cols">
          {allTags.map(t => <li key={t}>{link({ tag: t }, t)} <span className="qna-muted">{tagCounts.get(t) ?? 0}</span></li>)}
        </ul>
      </>
    );
  } else if (q) {
    const needle = q.toLowerCase();
    const hits = versions.flatMap(ver => (byVersion.get(ver) ?? []).flatMap((it, i) => {
      for (const m of it.msgs) {
        const src = [m.text, m.tr ?? ''].find(s => s.toLowerCase().includes(needle));
        if (!src) continue;
        const pos = src.toLowerCase().indexOf(needle);
        const from = Math.max(0, pos - 60);
        const snip = src.slice(from, pos + needle.length + 100).replace(/\s+/g, ' ');
        const at = snip.toLowerCase().indexOf(needle);
        return [{ it, i, m, before: (from ? '…' : '') + snip.slice(0, at), hit: snip.slice(at, at + needle.length), after: snip.slice(at + needle.length) + '…' }];
      }
      return [];
    }));
    body = (
      <>
        <h1>{q}</h1>
        {hits.map(h => (
          <div className="qna-result" key={h.it.id}>
            {link({ v: h.it.version, n: h.i + 1 }, <><span className="qna-ver">{h.it.src ?? h.it.version}</span> QnA {h.i + 1}</>)}
            <div className="qna-snip">{h.before}<mark>{h.hit}</mark>{h.after}</div>
          </div>
        ))}
      </>
    );
  } else if (current) {
    const num = numOf(current);
    caption = { label: tag || v, pos: n, total: seq.length };
    body = (
      <>
        <div className="qna-from">{imp
          ? <>{link({}, IMPORT_VER, 'qna-imp')}{current.src && <span className="qna-ver">{current.src}</span>}</>
          : link({ v: current.version }, current.version, 'qna-ver')}</div>
        <h1>QnA {num}</h1>
        {editing ? (
          <ItemEditor key={current.id} item={current}
            onSave={next => { replace(next); go({ ...base, n }); }}
            onCancel={() => go({ ...base, n })} />
        ) : (
          <>
            {tagLinks(current.tags)}
            {current.msgs.filter(m => m.role === 'q').length > 1
              ? <Pairs msgs={current.msgs} src={urlOf(current.version)} />
              : current.msgs.map((m, i) => <Msg key={i} m={m} src={urlOf(current.version)} />)}
            {canEdit && (
              <div className="qna-admin-bar">
                {link({ ...base, n, edit: 1 }, '수정', 'qna-btn ghost')}
                <button type="button" className="qna-btn ghost" onClick={() => addAfter(current)}>+ 다음 QnA</button>
                <button type="button" className="qna-btn danger" onClick={() => remove(current)}>삭제</button>
              </div>
            )}
          </>
        )}
        <div className="qna-nav">
          {n > 1 ? link({ ...base, n: n - 1 }, '← 이전') : <span />}
          <span className="qna-nav-mid">{link(base, tag || '목차')}</span>
          {n < seq.length ? link({ ...base, n: n + 1 }, '다음 →') : <span />}
        </div>
      </>
    );
  } else if (tag) {
    caption = { label: tag, total: tagged.length };
    let lastVer = '';
    body = (
      <>
        <h1>{tag}</h1>
        {tagged.map((it, i) => {
          const from = it.src ?? it.version;
          const head = from !== lastVer ? <h2>{from}</h2> : null;
          lastVer = from;
          return (
            <React.Fragment key={it.id}>
              {head}
              <div className="qna-toc-row">{link({ tag, n: i + 1 }, <><span className="qna-ver">{it.src ?? it.version}</span> QnA {numOf(it)}</>)}{tagLinks(it.tags)}</div>
            </React.Fragment>
          );
        })}
      </>
    );
  } else if (imp) {
    caption = { label: IMPORT_VER, total: pool.length };
    body = (
      <>
        <h1>{IMPORT_VER} <span className="qna-muted">{pool.length}</span></h1>
        <h2>캐릭터별 보기</h2>
        <ul className="qna-toc qna-cols">
          {allTags.filter(t => tagCounts.get(t)).map(t => <li key={t}>{link({ tag: t }, t)} <span className="qna-muted">{tagCounts.get(t)}</span></li>)}
        </ul>
      </>
    );
  } else if (v) {
    const items = byVersion.get(v) ?? [];
    const url = urlOf(v);
    caption = { label: v, total: items.length };
    body = (
      <>
        <h1>{v}</h1>
        {url && <p className="qna-muted"><a href={url} target="_blank" rel="noopener noreferrer">원문</a></p>}
        {items.map((it, i) => (
          <div className="qna-toc-row" key={it.id}>{link({ v, n: i + 1 }, `QnA ${i + 1}`)}{tagLinks(it.tags)}</div>
        ))}
        {canEdit && (
          <div className="qna-admin-bar">
            <button type="button" className="qna-btn ghost" onClick={() => {
              setList([...list, blank(v)]);
              go({ v, n: items.length + 1, edit: 1 });
            }}>+ 새 QnA</button>
          </div>
        )}
      </>
    );
  } else {
    body = (
      <>
        <h1>QnA</h1>
        {(versions.length > 0 || impCount > 0) && (
          <>
            <h2>버전</h2>
            <ul className="qna-toc">
              {versions.map(ver => <li key={ver}>{link({ v: ver }, ver)} <span className="qna-muted">{byVersion.get(ver)?.length ?? 0}</span></li>)}
              {impCount > 0 && <li>{outLink({ imp: 1 }, IMPORT_VER, 'qna-imp')} <span className="qna-muted">{impCount}</span></li>}
            </ul>
          </>
        )}
        {allTags.some(t => tagCounts.get(t)) && (
          <>
            <h2>캐릭터별 보기</h2>
            <span className="qna-tags">{allTags.filter(t => tagCounts.get(t)).map(t => <React.Fragment key={t}>{link({ tag: t }, t, 'qna-tag')}</React.Fragment>)}</span>
          </>
        )}
      </>
    );
  }

  return (
    <section className="page qna-page">
      <div className={`qna-sc${barOpen === true ? ' open' : barOpen === false ? ' stowed' : ''}`}>
        <aside className="qna-bar">
          <div className="qna-tray">
            <button type="button" title="뒤로" onClick={() => router.back()}>↶</button>
            <button type="button" title="앞으로" onClick={() => router.forward()}>↷</button>
            <div className="qna-tray-title">
              {outLink({}, 'QnA')}
              {caption && <span>{caption.label}{caption.pos ? ` ${caption.pos} / ${caption.total}` : ''}</span>}
            </div>
            <button type="button" className="qna-toggle" title="사이드바" onClick={() => setBarOpen(o => !(o ?? !narrow()))}>≡</button>
          </div>
          <div className="qna-bar-body">
            <div className="qna-title">{outLink({}, 'QnA')}</div>
            {caption && (
              <div className="qna-caption">
                <b>{caption.label}</b> {caption.pos ? `${caption.pos} / ${caption.total}` : caption.total}
                <form className="qna-jump" onSubmit={e => {
                  e.preventDefault();
                  const k = parseInt(jump, 10);
                  if (k > 0 && k <= caption!.total) go({ ...base, n: k });
                }}>
                  <input type="number" min={1} max={caption.total} value={jump} placeholder="번호" onChange={e => setJump(e.target.value)} />
                  <button type="submit">이동</button>
                </form>
              </div>
            )}
            <form onSubmit={e => { e.preventDefault(); if (search.trim()) go({ q: search.trim() }); }}>
              <input className="qna-search" type="search" value={search} placeholder="검색" onChange={e => setSearch(e.target.value)} />
            </form>
            {(mainVersions.length > 0 || impCount > 0) && (
              <ul className="qna-menu">
                {mainVersions.map(ver => <li key={ver}>{outLink({ v: ver }, ver, !imp && ver === v && !tag ? 'on' : '')}</li>)}
                {impCount > 0 && <li>{outLink({ imp: 1 }, IMPORT_VER, imp && !tag && !q && !view ? 'on' : '')}</li>}
              </ul>
            )}
            <ul className="qna-menu">
              <li>{link({ view: 'tags' }, '캐릭터별 보기', view === 'tags' || tag ? 'on' : '')}</li>
              <li>{outLink({}, '처음으로')}</li>
              {isAdmin && <li>{outLink({ view: 'admin' }, '관리', view === 'admin' ? 'on' : '')}</li>}
            </ul>
            <LoginBox />
          </div>
        </aside>
        <div className="qna-passage" key={`${imp}|${v}|${tag}|${n}|${q}|${view}|${editing}`}>{imp && !current && (tag || q || view) && <span className="qna-imp qna-imp-top">{IMPORT_VER}</span>}{body}</div>
      </div>
      {confirm.element}
    </section>
  );
}

export default function QnaPage() {
  // useSearchParams는 Suspense 경계 필요 (Next App Router)
  return <Suspense fallback={<section className="page" />}><QnaInner /></Suspense>;
}
