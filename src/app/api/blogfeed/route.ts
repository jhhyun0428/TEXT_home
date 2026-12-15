// 블로그(Blogger) 댓글 피드 중계 — QnA 모음의 「블로그 글 주소로 가져오기」용.
//
// Blogger 피드(JSON)는 CORS 허용 헤더를 주지 않아 브라우저가 직접 읽지 못한다.
// 이 라우트가 서버에서 대신 받아 같은 출처로 내준다.
// 아무 주소나 대신 받아 주는 통로가 되지 않게 **블로그스팟 호스트의 /feeds/ JSON만** 허용하고,
// **관리자 로그인 토큰이 있는 요청만** 받는다 (QnA 관리 화면 전용).
import { bearerOf, isAdminToken } from '@/lib/serverAdmin';

const ALLOWED_HOST = /(^|\.)blogspot\.com$|^www\.blogger\.com$/;

export async function GET(req: Request) {
  if (!(await isAdminToken(bearerOf(req)))) return new Response('unauthorized', { status: 401 });
  const u = new URL(req.url).searchParams.get('u') ?? '';
  let target: URL;
  try { target = new URL(u); } catch { return new Response('bad url', { status: 400 }); }
  if (target.protocol !== 'https:' || !ALLOWED_HOST.test(target.hostname)
    || !target.pathname.startsWith('/feeds/') || target.searchParams.get('alt') !== 'json') {
    return new Response('not allowed', { status: 400 });
  }
  try {
    const res = await fetch(target, { cache: 'no-store', headers: { 'User-Agent': 'Mozilla/5.0' } });
    if (!res.ok) return new Response('fetch failed', { status: 502 });
    return new Response(await res.text(), {
      headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
    });
  } catch {
    return new Response('fetch failed', { status: 502 });
  }
}
