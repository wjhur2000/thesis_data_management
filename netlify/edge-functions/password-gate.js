const COOKIE_NAME = 'research_gate';
const SESSION_SECONDS = 12 * 60 * 60;
const encoder = new TextEncoder();

function encodeBase64Url(bytes) {
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replaceAll('+', '-').replaceAll('/', '_').replaceAll('=', '');
}

function decodeBase64Url(value) {
  const base64 = value.replaceAll('-', '+').replaceAll('_', '/');
  const padded = base64 + '='.repeat((4 - (base64.length % 4)) % 4);
  return Uint8Array.from(atob(padded), (character) => character.charCodeAt(0));
}

async function signingKey(secret) {
  return crypto.subtle.importKey(
    'raw',
    encoder.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign', 'verify'],
  );
}

async function createSession(secret) {
  const expires = Math.floor(Date.now() / 1000) + SESSION_SECONDS;
  const signature = await crypto.subtle.sign('HMAC', await signingKey(secret), encoder.encode(String(expires)));
  return `${expires}.${encodeBase64Url(new Uint8Array(signature))}`;
}

async function isValidSession(token, secret) {
  if (!token || !secret) return false;
  const [expiresText, signatureText, extra] = token.split('.');
  const expires = Number(expiresText);
  if (extra !== undefined || !Number.isSafeInteger(expires) || expires <= Math.floor(Date.now() / 1000)) return false;
  try {
    return await crypto.subtle.verify(
      'HMAC',
      await signingKey(secret),
      decodeBase64Url(signatureText),
      encoder.encode(expiresText),
    );
  } catch {
    return false;
  }
}

async function samePassword(entered, expected) {
  const [left, right] = await Promise.all([
    crypto.subtle.digest('SHA-256', encoder.encode(entered)),
    crypto.subtle.digest('SHA-256', encoder.encode(expected)),
  ]);
  const a = new Uint8Array(left);
  const b = new Uint8Array(right);
  let difference = a.length ^ b.length;
  for (let index = 0; index < Math.max(a.length, b.length); index += 1) {
    difference |= (a[index] || 0) ^ (b[index] || 0);
  }
  return difference === 0;
}

function lockPage() {
  return `<!doctype html>
<html lang="ko">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width,initial-scale=1">
  <meta name="robots" content="noindex,nofollow">
  <title>접근 비밀번호 · 연구 데이터 작업실</title>
  <style>
    *{box-sizing:border-box}body{margin:0;min-height:100vh;display:grid;place-items:center;padding:20px;background:#f5f7f6;color:#202a31;font-family:system-ui,-apple-system,'Malgun Gothic',sans-serif}.card{width:min(390px,100%);padding:32px;border:1px solid #e2e8e6;border-radius:16px;background:#fff;box-shadow:0 12px 40px #1e35300d}.mark{display:grid;place-items:center;width:38px;height:38px;border-radius:11px;background:#286b61;color:white;font-weight:700}.eyebrow{margin:24px 0 8px;color:#7a918c;font-size:10px;font-weight:700;letter-spacing:.15em}h1{margin:0;font-size:22px;letter-spacing:-.04em}p{margin:8px 0 22px;color:#7d8885;font-size:12px;line-height:1.7}label{display:block;margin-bottom:6px;color:#586762;font-size:11px;font-weight:600}input{width:100%;height:43px;padding:0 12px;border:1px solid #dfe6e4;border-radius:8px;font:inherit}input:focus{outline:3px solid #286b6126;border-color:#286b61}button{width:100%;height:42px;margin-top:12px;border:0;border-radius:8px;background:#286b61;color:white;font:600 12px system-ui;cursor:pointer}button:disabled{opacity:.6;cursor:wait}.error{min-height:18px;margin:10px 0 0;color:#b24f46;font-size:11px}.sr-only{position:absolute;width:1px;height:1px;padding:0;margin:-1px;overflow:hidden;clip:rect(0,0,0,0);white-space:nowrap;border:0}
  </style>
</head>
<body>
  <main class="card">
    <div class="mark" aria-hidden="true">R</div>
    <div class="eyebrow">PRIVATE RESEARCH WORKSPACE</div>
    <h1>접근 비밀번호를 입력하세요</h1>
    <p>승인된 사용자만 연구 데이터 작업실에 들어갈 수 있습니다.</p>
    <form id="gate-form">
      <label for="password">비밀번호</label>
      <input id="password" name="password" type="password" autocomplete="current-password" required autofocus>
      <button id="submit" type="submit">계속</button>
      <div id="error" class="error" role="alert"></div>
    </form>
  </main>
  <script>
    const form = document.querySelector('#gate-form');
    const input = document.querySelector('#password');
    const button = document.querySelector('#submit');
    const error = document.querySelector('#error');
    form.addEventListener('submit', async (event) => {
      event.preventDefault();
      button.disabled = true;
      error.textContent = '';
      try {
        const response = await fetch('/_auth/password', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ password: input.value }),
          cache: 'no-store'
        });
        if (!response.ok) throw new Error('비밀번호를 확인해 주세요.');
        location.reload();
      } catch (reason) {
        error.textContent = reason.message || '인증을 완료하지 못했습니다.';
        input.select();
      } finally {
        button.disabled = false;
      }
    });
  </script>
</body>
</html>`;
}

export default async (request, { cookies }) => {
  const password = Netlify.env.get('APP_PASSWORD');
  const sessionSecret = Netlify.env.get('APP_SESSION_SECRET');
  if (!password || !sessionSecret) {
    return new Response('Access protection is not configured.', {
      status: 503,
      headers: { 'cache-control': 'no-store', 'content-type': 'text/plain; charset=utf-8' },
    });
  }
  const signingSecret = `${sessionSecret}:${password}`;

  const url = new URL(request.url);
  if (url.pathname === '/_auth/password' && request.method === 'POST') {
    let entered;
    try {
      const body = await request.json();
      entered = typeof body?.password === 'string' ? body.password : '';
    } catch {
      entered = '';
    }
    if (!entered || !(await samePassword(entered, password))) {
      return Response.json({ error: '비밀번호를 확인해 주세요.' }, {
        status: 401,
        headers: { 'cache-control': 'no-store' },
      });
    }

    const secure = url.protocol === 'https:' ? '; Secure' : '';
    const cookie = `${COOKIE_NAME}=${await createSession(signingSecret)}; Path=/; Max-Age=${SESSION_SECONDS}; HttpOnly; SameSite=Strict${secure}`;
    return new Response(null, {
      status: 204,
      headers: { 'cache-control': 'no-store', 'set-cookie': cookie },
    });
  }

  if (await isValidSession(cookies.get(COOKIE_NAME), signingSecret)) return;

  if (request.method === 'GET' || request.method === 'HEAD') {
    return new Response(request.method === 'HEAD' ? null : lockPage(), {
      status: 200,
      headers: {
        'cache-control': 'no-store, private',
        'content-type': 'text/html; charset=utf-8',
        'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; connect-src 'self'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'",
        'x-content-type-options': 'nosniff',
        'x-frame-options': 'DENY',
        'referrer-policy': 'no-referrer',
      },
    });
  }

  return new Response('Unauthorized', {
    status: 401,
    headers: { 'cache-control': 'no-store', 'content-type': 'text/plain; charset=utf-8' },
  });
};
