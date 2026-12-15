// 서버 라우트용 — 요청을 보낸 사람이 **이 홈의 관리자**인지 확인한다.
//
// /api/push 의 verifyCaller 는 「로그인한 회원인가」까지만 본다. 관리자 전용 통로(QnA의 블로그 읽기 등)는
// 한 단계 더: 토큰의 주인이 관리자인지를 각 서비스의 공개 API로 묻는다.
//   · Supabase — 그 토큰으로 스키마의 public.is_admin() 을 RPC로 부른다 (RLS가 쓰는 바로 그 함수)
//   · Firebase — 토큰으로 계정 id를 확인하고, 보안 규칙이 관리자 판정에 쓰는 meta/owner 문서와 비교한다
// 연결 설정이 없으면(브라우저 저장 모드 — 개발용) 회원 자체가 없으니 막을 대상도 없다.
import { serverSideConfig } from './siteMeta';

export const bearerOf = (req: Request) =>
  (req.headers.get('authorization') ?? '').replace(/^Bearer\s+/i, '').trim();

export async function isAdminToken(token: string): Promise<boolean> {
  const cfg = await serverSideConfig();
  if (!cfg) return true;
  if (!token) return false;
  try {
    if (cfg.kind === 'supabase') {
      const r = await fetch(`${cfg.url}/rest/v1/rpc/is_admin`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}`, apikey: cfg.anonKey, 'Content-Type': 'application/json' },
        body: '{}', cache: 'no-store',
      });
      return r.ok && (await r.json()) === true;
    }
    const look = await fetch(`https://identitytoolkit.googleapis.com/v1/accounts:lookup?key=${encodeURIComponent(cfg.apiKey)}`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ idToken: token }), cache: 'no-store',
    });
    if (!look.ok) return false;
    const uid = ((await look.json()) as { users?: { localId?: string }[] }).users?.[0]?.localId;
    if (!uid) return false;
    const db = encodeURIComponent(cfg.databaseId || '(default)');
    const o = await fetch(`https://firestore.googleapis.com/v1/projects/${encodeURIComponent(cfg.projectId)}/databases/${db}/documents/meta/owner?key=${encodeURIComponent(cfg.apiKey)}`, { cache: 'no-store' });
    if (!o.ok) return false;
    const f = ((await o.json()) as { fields?: Record<string, { stringValue?: string; arrayValue?: { values?: { stringValue?: string }[] } }> }).fields ?? {};
    return f.uid?.stringValue === uid || (f.admins?.arrayValue?.values ?? []).some(v => v.stringValue === uid);
  } catch { return false; }
}
