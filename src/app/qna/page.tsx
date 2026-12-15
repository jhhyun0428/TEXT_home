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
 *   /qna?view=admin          관리 (가져오기·버전·캐릭터 목록) — 관리자만
 *
 * 관리자는 각 QnA 화면에서 바로 고치고, 순서를 옮기고, 지우고, 다음 QnA를 새로 만든다.
 *
 * 이 페이지에서는 홈의 상단 메뉴·BGM 바를 숨기고 QnA 상자만 화면 가득 보인다 (body.qna-solo).
 * 로그인도 홈 화면으로 나가지 않게 사이드바 맨 아래에서 바로 한다.
 */
import React, { Suspense, useCallback, useEffect, useMemo, useState } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { useAuth } from '@/lib/auth';
import {
  useQnaList, useQnaMeta, parseCharacters, autoTags, parseExtract, makeItem, blankItem,
  isAnswerer, fetchFromBlog, mergeNew, type QnaItem, type QnaMsg, type ParsedExtract,
} from '@/lib/qnaStore';
import { useConfirmDelete } from '@/components/ui/Modal';
import { useToast } from '@/components/ui/Toast';

type Nav = Record<string, string | number | undefined>;

const hrefOf = (p: Nav) => {
  const s = new URLSearchParams();
  Object.entries(p).forEach(([k, v]) => { if (v !== undefined && v !== '') s.set(k, String(v)); });
  const q = s.toString();
  return q ? `/qna?${q}` : '/qna';
};

/* ---------- 본문 글자 ---------- */

function MsgText({ text }: { text: string }) {
  return (
    <div className="qna-body">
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

function Msg({ m, src }: { m: QnaMsg; src?: string }) {
  const a = isAnswerer(m.author);
  return (
    <div className={`qna-msg ${a ? 'is-a' : 'is-q'}`}>
      <div className="qna-who">
        <span className="qna-badge">{a ? 'A' : 'Q'}</span>
        <span className="qna-name">{m.author || '(이름 없음)'}</span>
        {m.time && <span className="qna-time">{m.time}</span>}
        {src && m.cid && <a className="qna-src" href={`${src}#c${m.cid}`} target="_blank" rel="noopener noreferrer">원문</a>}
      </div>
      <MsgText text={m.text} />
    </div>
  );
}

/* ---------- 관리자: 한 QnA 고치기 ---------- */

function ItemEditor({ item, onSave, onCancel }: {
  item: QnaItem; onSave: (next: QnaItem) => void; onCancel: () => void;
}) {
  const [q, setQ] = useState<QnaMsg | null>(item.q);
  const [a, setA] = useState<QnaMsg[]>(item.a);
  const [tags, setTags] = useState(item.tags.join(', '));
  const field = (m: QnaMsg, set: (m: QnaMsg) => void, label: string, onRemove?: () => void) => (
    <div className={`qna-edit-msg ${isAnswerer(m.author) ? 'is-a' : 'is-q'}`}>
      <div className="qna-edit-row">
        <b>{label}</b>
        <input value={m.author} placeholder="작성자" onChange={e => set({ ...m, author: e.target.value })} />
        <input value={m.time} placeholder="시간 (선택)" onChange={e => set({ ...m, time: e.target.value })} />
        {onRemove && <button type="button" className="qna-btn ghost" onClick={onRemove}>빼기</button>}
      </div>
      <textarea value={m.text} rows={Math.min(18, Math.max(4, m.text.split('\n').length + 1))}
        onChange={e => set({ ...m, text: e.target.value })} />
    </div>
  );
  return (
    <div className="qna-editor">
      {q
        ? field(q, setQ, '질문', () => setQ(null))
        : <button type="button" className="qna-btn ghost" onClick={() => setQ({ author: '', time: '', text: '' })}>+ 질문 넣기</button>}
      {a.map((m, i) => (
        <React.Fragment key={i}>
          {field(m, next => setA(a.map((x, j) => (j === i ? next : x))), `답변 ${a.length > 1 ? i + 1 : ''}`,
            a.length > 1 ? () => setA(a.filter((_, j) => j !== i)) : undefined)}
        </React.Fragment>
      ))}
      <button type="button" className="qna-btn ghost" onClick={() => setA([...a, { author: 'Vrelnir', time: '', text: '' }])}>+ 답변 추가</button>
      <label className="qna-edit-tags">태그 (쉼표로 구분)
        <input value={tags} onChange={e => setTags(e.target.value)} placeholder="로빈, 휘트니" />
      </label>
      <div className="qna-edit-actions">
        <button type="button" className="qna-btn" onClick={() => onSave({
          ...item, q, a,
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
  const [busy, setBusy] = useState('');      // 블로그에서 읽는 중 안내 문구
  const [chars, setChars] = useState(meta.characters);
  useEffect(() => { setChars(meta.characters); }, [meta.characters]);

  const readText = (text: string) => {
    const p = parseExtract(text);
    setParsed(p);
    setVerName(p.version);
    if (!p.items.length) toast('QnA를 찾지 못했습니다 — vrel_replies.py 로 뽑은 txt인지 확인해 주세요');
  };
  const onFile = async (f: File | undefined) => { if (f) readText(await f.text()); };

  /* 블로그 글 주소 → 댓글을 읽어 QnA로. 이미 가져온 글이면 그 버전 이름을 채워 「새로 달린 것만 추가」가 되게 */
  const readBlog = async () => {
    const url = blogUrl.trim();
    if (!url || busy) return;
    setParsed(null);
    setBusy('시작하는 중…');
    try {
      const p = await fetchFromBlog(url, setBusy);
      const known = meta.versions.find(x => x.url && x.url.replace(/[?#].*$/, '') === url.replace(/[?#].*$/, ''));
      setParsed(p);
      setVerName(known?.name ?? p.version);
      if (!p.items.length) toast('작가가 답한 댓글이 아직 없습니다');
    } catch (e) {
      toast(e instanceof Error ? e.message : '가져오지 못했습니다');
    }
    setBusy('');
  };
  const existingCount = byVersion.get(verName.trim())?.length ?? 0;

  const addVersionMeta = (name: string, url?: string) => {
    if (!meta.versions.some(v => v.name === name)) setMeta({ ...meta, versions: [{ name, url }, ...meta.versions] });
  };

  const doImport = () => {
    const name = verName.trim();
    if (!parsed || !name) return;
    const rules = parseCharacters(meta.characters);
    const have = byVersion.get(name) ?? [];
    if (have.length) {
      // 이미 있는 버전 — 새로 달린 질문·답변만 더한다 (고친 내용·순서·태그는 그대로)
      const { updated, added } = mergeNew(have, parsed.items);
      const upd = new Map(updated.map(it => [it.id, it]));
      const withTags = updated.map(it => ({ ...it, tags: [...new Set([...it.tags, ...autoTags(it, rules)])] }));
      const tagged = new Map(withTags.map(it => [it.id, it]));
      setList([...list.map(it => (upd.has(it.id) ? tagged.get(it.id)! : it)),
        ...added.map(p => makeItem(name, p, autoTags(p, rules)))]);
      toast(added.length || updated.length
        ? `새 QnA ${added.length}개, 답변이 늘어난 QnA ${updated.length}개를 반영했습니다`
        : '새로 달린 것이 없습니다');
    } else {
      setList([...list, ...parsed.items.map(p => makeItem(name, p, autoTags(p, rules)))]);
      addVersionMeta(name, parsed.url || undefined);
      toast(`QnA ${parsed.items.length}개를 가져왔습니다`);
    }
    setParsed(null);
    go({ v: name });
  };

  const makeEmpty = () => {
    const name = newVer.trim();
    if (!name) return;
    if (versions.includes(name)) { toast('이미 있는 버전입니다'); return; }
    addVersionMeta(name);
    const item = blankItem(name);
    setList([...list, item]);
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

  const removeVersion = (name: string) => confirm.ask(`「${name}」 버전을 지울까요?`, () => {
    setList(list.filter(it => it.version !== name));
    setMeta({ ...meta, versions: meta.versions.filter(v => v.name !== name) });
    toast('지웠습니다');
  }, `이 버전의 QnA ${byVersion.get(name)?.length ?? 0}개가 모두 지워지고 되돌릴 수 없습니다.`);

  const setUrl = (name: string, url: string) =>
    setMeta({ ...meta, versions: meta.versions.map(v => (v.name === name ? { ...v, url } : v)) });

  const retag = () => {
    const rules = parseCharacters(chars);
    setList(list.map(it => {
      const add = autoTags(it, rules).filter(t => !it.tags.includes(t));
      return add.length ? { ...it, tags: [...it.tags, ...add] } : it;
    }));
    toast('자동 태그를 다시 붙였습니다 (기존 태그는 그대로)');
  };

  return (
    <>
      <h1>관리</h1>

      <h2>블로그 글로 가져오기</h2>
      <p className="qna-muted">업데이트 글 주소를 넣으면 작가가 답한 댓글을 모아 QnA로 만들어요. 이미 가져온 글을 다시 넣으면 새로 달린 것만 더해요.</p>
      <form className="qna-edit-row" onSubmit={e => { e.preventDefault(); void readBlog(); }}>
        <input value={blogUrl} onChange={e => setBlogUrl(e.target.value)} placeholder="https://vrelnir.blogspot.com/2026/10/….html" />
        <button type="submit" className="qna-btn" disabled={!blogUrl.trim() || !!busy}>읽어 오기</button>
      </form>
      {busy && <p className="qna-muted">{busy}</p>}

      {parsed && parsed.items.length > 0 && (
        <div className="qna-box">
          <p>QnA <b>{parsed.items.length}</b>개 (원댓글 없는 답변 {parsed.items.filter(i => !i.q).length}개 포함)</p>
          <div className="qna-edit-row">
            <b>버전 이름</b>
            <input value={verName} onChange={e => setVerName(e.target.value)} placeholder="예: 0.5.13.5" />
            <button type="button" className="qna-btn" disabled={!verName.trim()} onClick={doImport}>
              {existingCount ? '새로 달린 것만 추가' : '가져오기'}
            </button>
          </div>
          {existingCount > 0 && <p className="qna-muted">「{verName.trim()}」에 이미 QnA {existingCount}개가 있어요. 직접 고친 내용과 순서는 그대로 두고 새 것만 더해요.</p>}
        </div>
      )}

      <details className="qna-details">
        <summary>txt 파일로 가져오기 (vrel_replies.py 결과)</summary>
        <input type="file" accept=".txt,text/plain" onChange={e => onFile(e.target.files?.[0])} />
        <textarea className="qna-paste" rows={4} placeholder="또는 여기에 txt 내용 붙여넣기"
          onChange={e => { if (e.target.value.trim()) readText(e.target.value); }} />
      </details>

      <h2>버전</h2>
      <div className="qna-edit-row">
        <input value={newVer} onChange={e => setNewVer(e.target.value)} placeholder="새 버전 이름" />
        <button type="button" className="qna-btn" onClick={makeEmpty}>빈 버전 만들기</button>
      </div>
      <p className="qna-muted">빈 버전을 만들면 QnA 1이 열리고, 각 QnA 아래의 「+ 다음 QnA」로 순서대로 이어 쓸 수 있어요.</p>
      <ul className="qna-admin-list">
        {meta.versions.map((v, i) => (
          <li key={v.name}>
            <b>{v.name}</b> <span className="qna-muted">{byVersion.get(v.name)?.length ?? 0}개</span>
            <input defaultValue={v.url ?? ''} placeholder="원문 게시글 주소" onBlur={e => setUrl(v.name, e.target.value.trim())} />
            <button type="button" className="qna-btn ghost" disabled={i === 0} onClick={() => moveVersion(v.name, -1)}>↑</button>
            <button type="button" className="qna-btn ghost" disabled={i === meta.versions.length - 1} onClick={() => moveVersion(v.name, 1)}>↓</button>
            <button type="button" className="qna-btn danger" onClick={() => removeVersion(v.name)}>삭제</button>
          </li>
        ))}
      </ul>

      <h2>캐릭터 태그 목록</h2>
      <p className="qna-muted">한 줄에 <code>표시 이름 | 찾을 영어 단어, 단어</code>. 대소문자를 구분해요. 가져올 때 본문에 나오는 이름으로 태그가 자동으로 붙어요.</p>
      <textarea className="qna-paste" rows={12} value={chars} onChange={e => setChars(e.target.value)} />
      <div className="qna-edit-actions">
        <button type="button" className="qna-btn" onClick={() => { setMeta({ ...meta, characters: chars }); toast('저장했습니다'); }}>목록 저장</button>
        <button type="button" className="qna-btn ghost" onClick={() => { setMeta({ ...meta, characters: chars }); retag(); }}>저장하고 모든 QnA에 자동 태그 다시 붙이기</button>
      </div>
      {confirm.element}
    </>
  );
}

/* ---------- 사이드바 맨 아래: 로그인 / 로그아웃 ---------- */

function LoginBox() {
  const { user, login, logout } = useAuth();
  const toast = useToast();
  const [open, setOpen] = useState(false);
  const [id, setId] = useState('');
  const [pw, setPw] = useState('');
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);

  if (user) {
    return (
      <div className="qna-login">
        <span className="qna-muted">{user.nickname}</span>
        <button type="button" className="qna-btn ghost" onClick={async () => { await logout(); toast('로그아웃되었습니다'); }}>로그아웃</button>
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
      if (!r.ok) { setErr(r.error ?? '로그인하지 못했습니다'); return; }
      setPw(''); setOpen(false);
      toast('로그인되었습니다');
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
  const toast = useToast();
  const confirm = useConfirmDelete();
  const [list, setList, loaded] = useQnaList();
  const [meta] = useQnaMeta();
  const [barOpen, setBarOpen] = useState(true);
  const [search, setSearch] = useState('');
  const [jump, setJump] = useState('');

  const v = params.get('v') ?? '';
  const tag = params.get('tag') ?? '';
  const q = params.get('q') ?? '';
  const view = params.get('view') ?? '';
  const n = parseInt(params.get('n') ?? '', 10) || 0;
  const editing = params.get('edit') === '1' && isAdmin;

  const go = useCallback((p: Nav) => {
    router.push(hrefOf(p));
    if (window.matchMedia('(max-width: 760px)').matches) setBarOpen(false);
  }, [router]);

  /* 홈의 상단 메뉴·BGM 바 숨기기 — 이 페이지를 떠나면 원래대로 */
  useEffect(() => {
    document.body.classList.add('qna-solo');
    return () => document.body.classList.remove('qna-solo');
  }, []);

  useEffect(() => { setSearch(q); }, [q]);
  useEffect(() => { setJump(''); window.scrollTo({ top: 0 }); }, [v, tag, n, q, view]);

  /* 버전 순서: 설정의 목록 순(위가 최신) → 목록엔 없는데 글은 있는 버전은 뒤에 */
  const byVersion = useMemo(() => {
    const m = new Map<string, QnaItem[]>();
    for (const it of list) {
      if (!m.has(it.version)) m.set(it.version, []);
      m.get(it.version)!.push(it);
    }
    return m;
  }, [list]);
  const versions = useMemo(() => {
    const names = meta.versions.map(x => x.name);
    return [...names, ...[...byVersion.keys()].filter(x => !names.includes(x))];
  }, [meta.versions, byVersion]);
  const urlOf = (ver: string) => meta.versions.find(x => x.name === ver)?.url;
  const numOf = (it: QnaItem) => (byVersion.get(it.version)?.indexOf(it) ?? -1) + 1;

  const tagCounts = useMemo(() => {
    const c = new Map<string, number>();
    for (const it of list) for (const t of it.tags) c.set(t, (c.get(t) ?? 0) + 1);
    return c;
  }, [list]);
  const charNames = useMemo(() => parseCharacters(meta.characters).map(c => c.name), [meta.characters]);
  const allTags = useMemo(() => [...charNames, ...[...tagCounts.keys()].filter(t => !charNames.includes(t))], [charNames, tagCounts]);
  const tagged = useMemo(() => (tag ? versions.flatMap(ver => (byVersion.get(ver) ?? []).filter(it => it.tags.includes(tag))) : []), [tag, versions, byVersion]);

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
  const move = (it: QnaItem, d: -1 | 1) => {
    const same = byVersion.get(it.version) ?? [];
    const k = same.indexOf(it);
    const other = same[k + d];
    if (!other) return;
    const i = list.indexOf(it), j = list.indexOf(other);
    const next = [...list];
    [next[i], next[j]] = [next[j], next[i]];
    setList(next);
    if (!tag) go({ v: it.version, n: k + 1 + d });
  };
  const addAfter = (it: QnaItem) => {
    const item = blankItem(it.version);
    const next = [...list];
    next.splice(list.indexOf(it) + 1, 0, item);
    setList(next);
    go({ v: it.version, n: numOf(it) + 1, edit: 1 });
  };
  const remove = (it: QnaItem) => confirm.ask(`${it.version} QnA ${numOf(it)}을 지울까요?`, () => {
    setList(list.filter(x => x.id !== it.id));
    toast('지웠습니다');
    const left = seq.length - 1;
    if (!left) go(base); else go({ ...base, n: Math.min(n, left) });
  });

  /* ---- 화면별 본문 ---- */
  let body: React.ReactNode = null;
  let caption: { label: string; pos?: number; total: number } | null = null;
  const link = (p: Nav, label: React.ReactNode, cls?: string) => (
    <a href={hrefOf(p)} className={cls} onClick={e => { e.preventDefault(); go(p); }}>{label}</a>
  );
  const tagLinks = (tags: string[]) => tags.length > 0 && (
    <span className="qna-tags">{tags.map(t => <React.Fragment key={t}>{link({ tag: t }, t, 'qna-tag')}</React.Fragment>)}</span>
  );

  if (!loaded) {
    body = <p className="qna-muted">불러오는 중…</p>;
  } else if (view === 'admin' && isAdmin) {
    // 관리자가 아니면 관리 화면이 있다는 것조차 드러내지 않고 처음 화면을 보여 준다
    body = <AdminPanel list={list} setList={setList} byVersion={byVersion} versions={versions} go={go} />;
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
      const m = [it.q, ...it.a].find(x => x && x.text.toLowerCase().includes(needle));
      if (!m) return [];
      const pos = m.text.toLowerCase().indexOf(needle);
      const from = Math.max(0, pos - 60);
      const snip = m.text.slice(from, pos + needle.length + 100).replace(/\s+/g, ' ');
      const at = snip.toLowerCase().indexOf(needle);
      return [{ it, i, m, before: (from ? '…' : '') + snip.slice(0, at), hit: snip.slice(at, at + needle.length), after: snip.slice(at + needle.length) + '…' }];
    }));
    body = (
      <>
        <h1>검색: {q}</h1>
        <p className="qna-muted">{hits.length}개 찾음</p>
        {hits.map(h => (
          <div className="qna-result" key={h.it.id}>
            {link({ v: h.it.version, n: h.i + 1 }, `${h.it.version} · QnA ${h.i + 1}`)}
            <span className="qna-muted"> {h.m.author}</span>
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
        <div className="qna-from">{link({ v: current.version }, `버전 ${current.version}`, 'qna-ver')}{tag && <span className="qna-muted"> · {tag} {n} / {seq.length}</span>}</div>
        <h1>QnA {num}</h1>
        {editing ? (
          <ItemEditor key={current.id} item={current}
            onSave={next => { replace(next); go({ ...base, n }); toast('저장했습니다'); }}
            onCancel={() => go({ ...base, n })} />
        ) : (
          <>
            {tagLinks(current.tags)}
            {current.q ? <Msg m={current.q} src={urlOf(current.version)} /> : <p className="qna-muted">원댓글을 찾지 못한 답변이에요.</p>}
            {current.a.map((m, i) => <Msg key={i} m={m} src={urlOf(current.version)} />)}
            {isAdmin && (
              <div className="qna-admin-bar">
                {link({ ...base, n, edit: 1 }, '✎ 수정', 'qna-btn ghost')}
                {!tag && <button type="button" className="qna-btn ghost" disabled={num <= 1} onClick={() => move(current, -1)}>↑ 앞으로</button>}
                {!tag && <button type="button" className="qna-btn ghost" disabled={num >= (byVersion.get(current.version)?.length ?? 0)} onClick={() => move(current, 1)}>↓ 뒤로</button>}
                <button type="button" className="qna-btn ghost" onClick={() => addAfter(current)}>+ 다음 QnA</button>
                <button type="button" className="qna-btn danger" onClick={() => remove(current)}>삭제</button>
              </div>
            )}
          </>
        )}
        <div className="qna-nav">
          {n > 1 ? link({ ...base, n: n - 1 }, '← 이전') : <span />}
          <span className="qna-nav-mid">{link(base, tag ? `${tag} 목록` : '목차')}</span>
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
        <p className="qna-muted">QnA {tagged.length}개 · 여기서 연 QnA는 이전/다음이 {tag} QnA끼리 이동해요.</p>
        {tagged.map((it, i) => {
          const head = it.version !== lastVer ? <h2>{it.version}</h2> : null;
          lastVer = it.version;
          return (
            <React.Fragment key={it.id}>
              {head}
              <div className="qna-toc-row">{link({ tag, n: i + 1 }, <><span className="qna-ver">{it.version}</span> QnA {numOf(it)}</>)}{tagLinks(it.tags)}</div>
            </React.Fragment>
          );
        })}
      </>
    );
  } else if (v) {
    const items = byVersion.get(v) ?? [];
    const url = urlOf(v);
    caption = { label: v, total: items.length };
    body = (
      <>
        <h1>{v}</h1>
        <p className="qna-muted">
          QnA {items.length}개
          {url && <> · <a href={url} target="_blank" rel="noopener noreferrer">원문 게시글</a></>}
        </p>
        {items.map((it, i) => (
          <div className="qna-toc-row" key={it.id}>{link({ v, n: i + 1 }, `QnA ${i + 1}`)}{tagLinks(it.tags)}</div>
        ))}
        {isAdmin && (
          <div className="qna-admin-bar">
            <button type="button" className="qna-btn ghost" onClick={() => {
              const item = blankItem(v);
              setList([...list, item]);
              go({ v, n: items.length + 1, edit: 1 });
            }}>+ 맨 뒤에 새 QnA</button>
          </div>
        )}
      </>
    );
  } else {
    body = (
      <>
        <h1>QnA</h1>
        {versions.length > 0 && (
          <>
            <h2>버전</h2>
            <ul className="qna-toc">{versions.map(ver => <li key={ver}>{link({ v: ver }, ver)} <span className="qna-muted">{byVersion.get(ver)?.length ?? 0}</span></li>)}</ul>
          </>
        )}
        {allTags.length > 0 && (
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
      <div className={`qna-sc${barOpen ? '' : ' stowed'}`}>
        <aside className="qna-bar">
          <div className="qna-tray">
            <button type="button" title="뒤로" onClick={() => router.back()}>↶</button>
            <button type="button" title="앞으로" onClick={() => router.forward()}>↷</button>
            <button type="button" className="qna-toggle" title="사이드바 접기/펴기" onClick={() => setBarOpen(o => !o)}>≡</button>
          </div>
          <div className="qna-bar-body">
            <div className="qna-title">{link({}, 'QnA')}</div>
            {caption && (
              <div className="qna-caption">
                <b>{caption.label}</b> {caption.pos ? `${caption.pos} / ${caption.total}` : `${caption.total}개`}
                <form className="qna-jump" onSubmit={e => {
                  e.preventDefault();
                  const k = parseInt(jump, 10);
                  if (k > 0 && k <= caption!.total) go({ ...base, n: k });
                }}>
                  <input type="number" min={1} max={caption.total} value={jump} placeholder="번호로 이동" onChange={e => setJump(e.target.value)} />
                  <button type="submit">이동</button>
                </form>
              </div>
            )}
            <form onSubmit={e => { e.preventDefault(); if (search.trim()) go({ q: search.trim() }); }}>
              <input className="qna-search" type="search" value={search} placeholder="검색 (전체 버전)" onChange={e => setSearch(e.target.value)} />
            </form>
            {versions.length > 0 && (
              <ul className="qna-menu">
                {versions.map(ver => <li key={ver}>{link({ v: ver }, ver, ver === v && !tag ? 'on' : '')}</li>)}
              </ul>
            )}
            <ul className="qna-menu">
              <li>{link({ view: 'tags' }, '캐릭터별 보기', view === 'tags' || tag ? 'on' : '')}</li>
              <li>{link({}, '처음으로')}</li>
              {isAdmin && <li>{link({ view: 'admin' }, '관리', view === 'admin' ? 'on' : '')}</li>}
            </ul>
            <LoginBox />
          </div>
        </aside>
        <div className="qna-passage" key={`${v}|${tag}|${n}|${q}|${view}|${editing}`}>{body}</div>
      </div>
      {confirm.element}
    </section>
  );
}

export default function QnaPage() {
  // useSearchParams는 Suspense 경계 필요 (Next App Router)
  return <Suspense fallback={<section className="page" />}><QnaInner /></Suspense>;
}
