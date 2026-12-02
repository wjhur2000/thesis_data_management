import { useEffect, useMemo, useState } from 'react';
import {
  createUserWithEmailAndPassword,
  onAuthStateChanged,
  signInWithEmailAndPassword,
  signOut,
} from 'firebase/auth';
import {
  addDoc,
  collection,
  deleteDoc,
  doc,
  onSnapshot,
  serverTimestamp,
  updateDoc,
} from 'firebase/firestore';
import { auth, db, firebaseConfigured } from './firebase.js';

const EMPTY_EVENT = {
  participant: '',
  task: '',
  id: '',
  elapsed: '',
  timestamp: '',
  kind: '',
  speaker: '',
  text: '',
  source: '',
  memo: '',
};

const DATA_FIELDS = [
  ['participant', '참여자', '예: P01'],
  ['task', '과제', '예: Task1'],
  ['id', '사건 ID', '예: P01-T1-001'],
  ['elapsed', '경과 시간', '예: 00:01:13'],
  ['timestamp', '시각', '예: 2026-11-20 14:40:05'],
  ['kind', '자료 종류', '예: GPT 사용자 메시지'],
  ['speaker', '화자', '예: 참여자'],
  ['source', '출처', '원본 파일 및 페이지/시각'],
];

const EVENT_KINDS = ['Think Aloud', 'GPT 사용자 메시지', 'GPT 응답', '관찰 기록', '기록 검토 메모'];
const CSV_COLUMNS = [
  ['participant', 'participant'],
  ['task', 'task'],
  ['id', 'id'],
  ['elapsed', 'elapsed'],
  ['timestamp', 'timestamp'],
  ['kind', 'kind'],
  ['speaker', 'speaker'],
  ['text', 'text'],
  ['source', 'source'],
  ['memo', 'memo'],
  ['modelingStage', 'modelingStage'],
  ['questionTypes', 'questionTypes'],
];

function eventDate(value) {
  if (!value) return '';
  const date = value.toDate ? value.toDate() : new Date(value);
  return Number.isNaN(date.getTime()) ? String(value) : date.toLocaleString('ko-KR');
}

function localTimestamp() {
  const now = new Date();
  const local = new Date(now.getTime() - now.getTimezoneOffset() * 60_000);
  return local.toISOString().slice(0, 16).replace('T', ' ');
}

function csvCell(value) {
  let text = Array.isArray(value) ? value.join(' | ') : String(value ?? '');
  if (/^[\s]*[=+@\-]/.test(text)) text = `'${text}`;
  return `"${text.replaceAll('"', '""')}"`;
}

function downloadCsv(events) {
  const body = [
    CSV_COLUMNS.map(([, label]) => csvCell(label)).join(','),
    ...events.map((event) => CSV_COLUMNS.map(([key]) => csvCell(event[key])).join(',')),
  ].join('\r\n');
  const blob = new Blob([`\uFEFF${body}`], { type: 'text/csv;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = `research-events-${new Date().toISOString().slice(0, 10)}.csv`;
  link.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 0);
}

function friendlyError(error) {
  const messages = {
    'auth/invalid-credential': '이메일 또는 비밀번호를 확인해 주세요.',
    'auth/email-already-in-use': '이미 등록된 이메일입니다.',
    'auth/weak-password': '비밀번호는 6자 이상으로 입력해 주세요.',
    'auth/invalid-email': '이메일 주소 형식을 확인해 주세요.',
    'auth/too-many-requests': '시도가 너무 많습니다. 잠시 후 다시 시도해 주세요.',
    'permission-denied': 'Firebase 보안 규칙에서 이 작업이 허용되지 않았습니다.',
    'unavailable': 'Firebase에 연결할 수 없습니다. 네트워크 상태를 확인해 주세요.',
  };
  return messages[error?.code] || '작업을 완료하지 못했습니다. Firebase 설정과 보안 규칙을 확인해 주세요.';
}

function AuthGate({ user, onContinue }) {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [creating, setCreating] = useState(false);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  async function submit(event) {
    event.preventDefault();
    setBusy(true);
    setError('');
    try {
      if (creating) await createUserWithEmailAndPassword(auth, email, password);
      else await signInWithEmailAndPassword(auth, email, password);
    } catch (authError) {
      setError(friendlyError(authError));
    } finally {
      setBusy(false);
    }
  }

  if (user) {
    return (
      <div className="user-chip">
        <span className="online-dot" />
        <span>{user.email}</span>
        <button className="quiet-button" onClick={() => signOut(auth)}>로그아웃</button>
        {onContinue}
      </div>
    );
  }

  return (
    <form className="auth-form" onSubmit={submit}>
      <input aria-label="이메일" type="email" autoComplete="email" placeholder="이메일" value={email} onChange={(e) => setEmail(e.target.value)} required />
      <input aria-label="비밀번호" type="password" autoComplete={creating ? 'new-password' : 'current-password'} placeholder="비밀번호" value={password} onChange={(e) => setPassword(e.target.value)} required minLength={6} />
      <button className="button button-primary" disabled={busy}>{busy ? '연결 중…' : creating ? '계정 만들기' : '로그인'}</button>
      <button className="text-button" type="button" onClick={() => { setCreating(!creating); setError(''); }}>{creating ? '로그인으로 돌아가기' : '처음 사용하시나요? 계정 만들기'}</button>
      {error && <span className="auth-error">{error}</span>}
    </form>
  );
}

function SetupNotice() {
  return (
    <section className="setup-card">
      <span className="setup-icon">⌁</span>
      <div>
        <h2>Firebase 연결 설정이 필요합니다</h2>
        <p><code>web/.env.example</code>을 참고해 Firebase 웹 앱 설정을 <code>web/.env.local</code>에 입력한 뒤 개발 서버를 다시 시작하세요. Netlify 배포 시 같은 값을 환경 변수로 등록하면 됩니다.</p>
      </div>
    </section>
  );
}

function App() {
  const [user, setUser] = useState(null);
  const [authReady, setAuthReady] = useState(false);
  const [events, setEvents] = useState([]);
  const [loadState, setLoadState] = useState('loading');
  const [filterParticipant, setFilterParticipant] = useState('all');
  const [filterTask, setFilterTask] = useState('all');
  const [filterKind, setFilterKind] = useState('all');
  const [search, setSearch] = useState('');
  const [selectedId, setSelectedId] = useState(null);
  const [draft, setDraft] = useState(null);
  const [isNew, setIsNew] = useState(false);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');

  useEffect(() => {
    if (!auth) return undefined;
    return onAuthStateChanged(auth, (nextUser) => {
      setUser(nextUser);
      setAuthReady(true);
    });
  }, []);

  useEffect(() => {
    if (!db || !user) {
      setEvents([]);
      setLoadState('idle');
      return undefined;
    }
    setLoadState('loading');
    return onSnapshot(
      collection(db, 'researchEvents'),
      (snapshot) => {
        const next = snapshot.docs.map((item) => ({ ...item.data(), firestoreId: item.id }));
        next.sort((a, b) => String(a.timestamp || '').localeCompare(String(b.timestamp || ''), 'ko'));
        setEvents(next);
        setLoadState('ready');
      },
      (error) => {
        setLoadState('error');
        setNotice(friendlyError(error));
      },
    );
  }, [user]);

  const participants = useMemo(() => [...new Set(events.map((item) => item.participant).filter(Boolean))].sort(), [events]);
  const tasks = useMemo(() => [...new Set(events.filter((item) => filterParticipant === 'all' || item.participant === filterParticipant).map((item) => item.task).filter(Boolean))].sort(), [events, filterParticipant]);
  const kinds = useMemo(() => [...new Set(events.map((item) => item.kind).filter(Boolean))].sort(), [events]);
  const filteredEvents = useMemo(() => {
    const query = search.trim().toLocaleLowerCase();
    return events.filter((item) => {
      if (filterParticipant !== 'all' && item.participant !== filterParticipant) return false;
      if (filterTask !== 'all' && item.task !== filterTask) return false;
      if (filterKind !== 'all' && item.kind !== filterKind) return false;
      if (!query) return true;
      return [item.id, item.text, item.source, item.speaker, item.kind, item.participant, item.task]
        .some((value) => String(value || '').toLocaleLowerCase().includes(query));
    });
  }, [events, filterParticipant, filterTask, filterKind, search]);

  function openNew() {
    setSelectedId(null);
    setDraft({ ...EMPTY_EVENT, timestamp: localTimestamp() });
    setIsNew(true);
    setNotice('');
  }

  function openEvent(item) {
    setSelectedId(item.firestoreId);
    setDraft({ ...EMPTY_EVENT, ...item, questionTypes: Array.isArray(item.questionTypes) ? item.questionTypes.join(', ') : item.questionTypes || '' });
    setIsNew(false);
    setNotice('');
  }

  function closeEditor() {
    setDraft(null);
    setSelectedId(null);
    setIsNew(false);
  }

  function updateDraft(key, value) {
    setDraft((current) => ({ ...current, [key]: value }));
  }

  async function saveEvent(event) {
    event.preventDefault();
    if (!draft || !user) return;
    setBusy(true);
    setNotice('');
    const payload = {
      participant: draft.participant.trim(),
      task: draft.task.trim(),
      id: draft.id.trim(),
      elapsed: draft.elapsed.trim(),
      timestamp: draft.timestamp.trim(),
      kind: draft.kind.trim(),
      speaker: draft.speaker.trim(),
      text: draft.text,
      source: draft.source.trim(),
      memo: draft.memo,
      modelingStage: String(draft.modelingStage || '').trim(),
      questionTypes: String(draft.questionTypes || '').split(',').map((item) => item.trim()).filter(Boolean),
      updatedAt: serverTimestamp(),
      updatedBy: user.uid,
    };
    try {
      if (isNew) {
        payload.createdAt = serverTimestamp();
        payload.createdBy = user.uid;
        const saved = await addDoc(collection(db, 'researchEvents'), payload);
        setSelectedId(saved.id);
        setIsNew(false);
      } else {
        await updateDoc(doc(db, 'researchEvents', selectedId), payload);
      }
      setNotice('Firebase에 저장했습니다.');
    } catch (error) {
      setNotice(friendlyError(error));
    } finally {
      setBusy(false);
    }
  }

  async function removeEvent() {
    if (!selectedId || !window.confirm('이 사건 데이터를 삭제할까요? 삭제한 데이터는 복구할 수 없습니다.')) return;
    setBusy(true);
    setNotice('');
    try {
      await deleteDoc(doc(db, 'researchEvents', selectedId));
      closeEditor();
      setNotice('데이터를 삭제했습니다.');
    } catch (error) {
      setNotice(friendlyError(error));
    } finally {
      setBusy(false);
    }
  }

  const signedIn = Boolean(user);

  return (
    <div className="app-shell">
      <header className="topbar">
        <a className="brand" href="#top" aria-label="연구 데이터 작업실 홈">
          <span className="brand-mark">R</span>
          <span>연구 데이터 작업실<small>THESIS RESEARCH WORKSPACE</small></span>
        </a>
        <div className="top-actions">
          <span className={`connection-pill ${firebaseConfigured && signedIn ? 'connected' : ''}`}>
            <span className="status-dot" />{!firebaseConfigured ? 'Firebase 미설정' : !authReady ? '연결 확인 중' : signedIn ? 'Firebase 연결됨' : '로그인 필요'}
          </span>
          {firebaseConfigured && authReady && user && <AuthGate user={user} />}
        </div>
      </header>

      <main id="top" className="workspace">
        <section className="page-heading">
          <div>
            <div className="eyebrow">DATA MANAGEMENT</div>
            <h1>연구 데이터를 관리하세요</h1>
            <p>목록에서 사건을 선택해 수정하거나, 새 데이터를 추가할 수 있습니다.</p>
          </div>
          <div className="heading-actions">
            <button className="button button-secondary" onClick={() => downloadCsv(events)} disabled={!events.length || !signedIn}>↓ <span>CSV 다운로드</span></button>
            <button className="button button-primary" onClick={openNew} disabled={!signedIn}>＋ <span>데이터 추가</span></button>
          </div>
        </section>

        {!firebaseConfigured && <SetupNotice />}
        {firebaseConfigured && authReady && !user && (
          <section className="auth-card">
            <div><div className="eyebrow">PRIVATE RESEARCH DATA</div><h2>Firebase 계정으로 로그인하세요</h2><p>계정은 Firebase Authentication에서 생성하거나 아래에서 등록할 수 있습니다.</p></div>
            <AuthGate user={user} />
          </section>
        )}

        <section className="data-layout">
          <aside className="filter-panel">
            <div className="panel-heading"><div><span className="eyebrow">BROWSE</span><h2>데이터 목록</h2></div><span className="count-badge">{filteredEvents.length}</span></div>
            <label className="search-box"><span aria-hidden="true">⌕</span><input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="발화, ID, 출처 검색" /></label>
            <div className="filter-fields">
              <label>참여자<select value={filterParticipant} onChange={(e) => { setFilterParticipant(e.target.value); setFilterTask('all'); }}><option value="all">전체 참여자</option>{participants.map((participant) => <option key={participant}>{participant}</option>)}</select></label>
              <label>과제<select value={filterTask} onChange={(e) => setFilterTask(e.target.value)}><option value="all">전체 과제</option>{tasks.map((task) => <option key={task}>{task}</option>)}</select></label>
              <label>자료 종류<select value={filterKind} onChange={(e) => setFilterKind(e.target.value)}><option value="all">전체 종류</option>{kinds.map((kind) => <option key={kind}>{kind}</option>)}</select></label>
            </div>
            <div className="filter-summary"><span>Firebase 문서</span><strong>{events.length}</strong></div>
            <p className="filter-hint">항목을 선택하면 상세 내용을 수정할 수 있습니다.</p>
          </aside>

          <section className="list-panel" aria-label="연구 데이터 목록">
            <div className="list-toolbar"><div><strong>{filterParticipant === 'all' ? '전체 사건' : filterParticipant}</strong><span>{filteredEvents.length}개 항목</span></div><span className="sort-label">Firebase 실시간 동기화</span></div>
            <div className="event-list">
              {!firebaseConfigured && <div className="empty-state"><span className="empty-icon">⌁</span><strong>Firebase 설정 후 데이터가 표시됩니다</strong><p>앱을 배포하기 전에 Firebase 웹 앱 설정을 연결해 주세요.</p></div>}
              {firebaseConfigured && !user && <div className="empty-state"><span className="empty-icon">↗</span><strong>로그인하면 데이터 목록을 불러옵니다</strong><p>연구 데이터는 로그인한 계정의 Firebase에서 불러옵니다.</p></div>}
              {signedIn && loadState === 'loading' && <div className="empty-state"><span className="spinner" /><strong>Firebase에서 데이터를 불러오는 중입니다</strong></div>}
              {signedIn && loadState === 'error' && <div className="empty-state"><span className="empty-icon">!</span><strong>데이터를 불러오지 못했습니다</strong><p>{notice}</p></div>}
              {signedIn && loadState === 'ready' && filteredEvents.length === 0 && <div className="empty-state"><span className="empty-icon">＋</span><strong>{events.length ? '조건에 맞는 데이터가 없습니다' : '아직 저장된 데이터가 없습니다'}</strong><p>{events.length ? '검색어나 필터를 바꿔 보세요.' : '상단의 데이터 추가 버튼으로 첫 항목을 입력해 보세요.'}</p></div>}
              {signedIn && filteredEvents.map((item) => (
                <button className={`event-card ${selectedId === item.firestoreId ? 'selected' : ''}`} key={item.firestoreId} onClick={() => openEvent(item)}>
                  <div className="event-card-meta"><span className={`kind-dot ${item.kind?.includes('GPT') ? 'blue' : item.kind?.includes('관찰') ? 'amber' : ''}`} />{item.participant || '참여자 미지정'}<span className="meta-separator">·</span>{item.task || '과제 미지정'}<span className="kind-label">{item.kind || '종류 미지정'}</span></div>
                  <div className="event-card-title">{item.id || '사건 ID 없음'}<span>{item.elapsed || eventDate(item.timestamp)}</span></div>
                  <p className="event-card-text">{item.text || '발화 내용이 없습니다.'}</p>
                  <div className="event-card-footer"><span>{item.speaker || '화자 미지정'}</span>{item.modelingStage && <span className="coding-tag">{item.modelingStage}</span>}{Array.isArray(item.questionTypes) && item.questionTypes.slice(0, 2).map((tag) => <span className="coding-tag" key={tag}>{tag}</span>)}</div>
                </button>
              ))}
            </div>
          </section>

          {draft && (
            <aside className="editor-panel">
              <div className="editor-heading"><div><span className="eyebrow">{isNew ? 'NEW RECORD' : 'EDIT RECORD'}</span><h2>{isNew ? '데이터 추가' : '데이터 수정'}</h2></div><button className="icon-button" onClick={closeEditor} aria-label="편집 닫기">×</button></div>
              <form className="editor-form" onSubmit={saveEvent}>
                <div className="form-grid">
                  {DATA_FIELDS.map(([key, label, placeholder]) => (
                    <label className={key === 'source' ? 'wide-field' : ''} key={key}>{label}
                      {key === 'kind' ? <select value={draft[key] || ''} onChange={(e) => updateDraft(key, e.target.value)} required><option value="">자료 종류 선택</option>{[...new Set([...EVENT_KINDS, draft[key]].filter(Boolean))].map((kind) => <option key={kind}>{kind}</option>)}</select> : <input value={draft[key] || ''} onChange={(e) => updateDraft(key, e.target.value)} placeholder={placeholder} required={['participant', 'task', 'id', 'kind'].includes(key)} />}
                    </label>
                  ))}
                  <label className="wide-field">발화 / 내용<textarea rows="9" value={draft.text || ''} onChange={(e) => updateDraft('text', e.target.value)} placeholder="원자료의 발화나 관찰 내용을 입력하세요." /></label>
                  <label className="wide-field">메모<textarea rows="3" value={draft.memo || ''} onChange={(e) => updateDraft('memo', e.target.value)} placeholder="연구자 메모" /></label>
                  <div className="coding-divider wide-field"><span>분석 코드 (선택)</span></div>
                  <label>모델링 단계<input value={draft.modelingStage || ''} onChange={(e) => updateDraft('modelingStage', e.target.value)} placeholder="예: 문제 이해" /></label>
                  <label>질문 유형<input value={draft.questionTypes || ''} onChange={(e) => updateDraft('questionTypes', e.target.value)} placeholder="쉼표로 구분" /></label>
                </div>
                {notice && <div className={`save-notice ${notice.includes('저장했습니다') || notice.includes('삭제했습니다') ? 'success' : ''}`} role="status">{notice}</div>}
                <div className="editor-actions">
                  {!isNew && <button className="button button-danger-quiet" type="button" onClick={removeEvent} disabled={busy}>삭제</button>}
                  <div><button className="button button-secondary" type="button" onClick={closeEditor}>닫기</button><button className="button button-primary" disabled={busy}>{busy ? '저장 중…' : '변경 저장'}</button></div>
                </div>
              </form>
            </aside>
          )}
          {!draft && (
            <aside className="editor-panel editor-empty">
              <span className="empty-icon">✎</span>
              <strong>수정할 데이터를 선택하세요</strong>
              <p>목록에서 사건을 선택하거나<br />데이터 추가를 눌러 새로 입력하세요.</p>
            </aside>
          )}
        </section>
        <footer className="footer-note"><span className="footer-mark">R</span><span>연구 자료는 로그인된 Firebase 계정에 저장됩니다.</span><span className="footer-right">이전 자료는 자동으로 가져오지 않습니다.</span></footer>
      </main>
    </div>
  );
}

export default App;
