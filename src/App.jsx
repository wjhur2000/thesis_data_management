import { useEffect, useMemo, useRef, useState } from 'react';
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
  getDoc,
  onSnapshot,
  query,
  serverTimestamp,
  updateDoc,
  where,
  writeBatch,
} from 'firebase/firestore';
import { read as readWorkbook, utils as sheetUtils, writeFileXLSX } from 'xlsx';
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
  modelingStage: '',
  questionTypes: '',
  isPublished: false,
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
  ['isPublished', 'isPublished'],
];

const EXCEL_HEADERS = [
  ['participant', '참여자'],
  ['task', '과제'],
  ['id', '사건 ID'],
  ['elapsed', '경과 시간'],
  ['timestamp', '시각'],
  ['kind', '자료 종류'],
  ['speaker', '화자'],
  ['text', '발화 내용'],
  ['source', '출처'],
  ['memo', '메모'],
  ['modelingStage', '모델링 단계'],
  ['questionTypes', '질문 유형'],
];

const EXCEL_HEADER_ALIASES = {
  participant: ['participant', 'participantid', '참여자', '참여자id'],
  task: ['task', 'taskid', '과제', '과제id'],
  id: ['id', 'eventid', '사건id', '이벤트id'],
  elapsed: ['elapsed', 'elapsedtime', '경과시간', '누적시간'],
  timestamp: ['timestamp', 'datetime', '시각', '시간', '시점'],
  kind: ['kind', 'type', 'category', '자료종류', '유형'],
  speaker: ['speaker', '화자'],
  text: ['text', 'utterance', '발화', '발화내용', '내용'],
  source: ['source', '출처', '자료출처'],
  memo: ['memo', 'note', '메모', '비고'],
  modelingStage: ['modelingstage', '모델링단계'],
  questionTypes: ['questiontypes', '질문유형'],
};

const REQUIRED_EXCEL_FIELDS = ['participant', 'task', 'id', 'kind', 'text'];

function normalizedHeader(value) {
  return String(value ?? '').normalize('NFKC').trim().toLocaleLowerCase().replace(/[\s_\-()./·]/g, '');
}

function parseQuestionTypes(value) {
  if (Array.isArray(value)) return value.map((item) => String(item).trim()).filter(Boolean);
  return String(value ?? '').split(/[,;，；|]/).map((item) => item.trim()).filter(Boolean);
}

function parseResearchWorkbook(buffer) {
  const workbook = readWorkbook(buffer, { type: 'array', raw: false, cellDates: false });
  const rows = [];
  const invalidRows = [];
  const acceptedSheets = [];

  for (const sheetName of workbook.SheetNames) {
    const sheet = workbook.Sheets[sheetName];
    const grid = sheetUtils.sheet_to_json(sheet, { header: 1, raw: false, defval: '' });
    const headers = grid.find((row) => row.some((cell) => String(cell).trim() !== ''));
    if (!headers) continue;

    const columns = new Map();
    headers.forEach((header, index) => {
      const normalized = normalizedHeader(header);
      for (const [field, aliases] of Object.entries(EXCEL_HEADER_ALIASES)) {
        if (aliases.some((alias) => normalizedHeader(alias) === normalized)) columns.set(field, index);
      }
    });
    if (!REQUIRED_EXCEL_FIELDS.every((field) => columns.has(field))) continue;

    acceptedSheets.push(sheetName);
    const headerRowIndex = grid.indexOf(headers);
    grid.slice(headerRowIndex + 1).forEach((cells, offset) => {
      if (!cells.some((cell) => String(cell ?? '').trim() !== '')) return;
      const rowNumber = headerRowIndex + offset + 2;
      const entry = { ...EMPTY_EVENT, modelingStage: '', questionTypes: [] };
      for (const [field, columnIndex] of columns.entries()) {
        const value = String(cells[columnIndex] ?? '').trim();
        if (field === 'questionTypes') entry.questionTypes = parseQuestionTypes(value);
        else entry[field] = value;
      }
      const missing = REQUIRED_EXCEL_FIELDS.filter((field) => !String(entry[field] ?? '').trim());
      if (missing.length) {
        invalidRows.push({ sheet: sheetName, row: rowNumber, missing });
        return;
      }
      rows.push({ ...entry, _sheet: sheetName, _row: rowNumber });
    });
  }

  if (!acceptedSheets.length) {
    throw new Error('participant, task, id, kind, text(참여자, 과제, 사건 ID, 자료 종류, 발화 내용) 열이 있는 시트를 찾지 못했습니다. 서식 다운로드와 열 이름을 확인해 주세요.');
  }
  if (!rows.length) throw new Error('가져올 유효한 행이 없습니다. 필수 열과 셀 값을 확인해 주세요.');
  return { rows, invalidRows, acceptedSheets };
}

function eventKey(event) {
  return [event.participant, event.task, event.id].map((value) => String(value ?? '').trim().toLocaleLowerCase()).join('|');
}

function downloadExcelTemplate() {
  const sheet = sheetUtils.aoa_to_sheet([EXCEL_HEADERS.map(([, label]) => label)]);
  sheet['!cols'] = EXCEL_HEADERS.map(() => ({ wch: 20 }));
  const workbook = sheetUtils.book_new();
  sheetUtils.book_append_sheet(workbook, sheet, '연구 데이터');
  writeFileXLSX(workbook, '연구데이터_입력서식.xlsx');
}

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

function ExcelImportDialog({ preview, plan, publish, setPublish, busy, error, onClose, onImport }) {
  return (
    <div className="excel-overlay" role="presentation">
      <section className="excel-dialog" role="dialog" aria-modal="true" aria-labelledby="excel-title">
        <header className="excel-dialog-head">
          <div><span className="eyebrow">IMPORT PREVIEW</span><h2 id="excel-title">엑셀 데이터 가져오기</h2><p>{preview.filename}</p></div>
          <button className="icon-button" type="button" onClick={onClose} disabled={busy} aria-label="닫기">×</button>
        </header>
        <div className="import-summary">
          <div><strong>{preview.rows.length}</strong><span>유효한 행</span></div>
          <div><strong>{plan.rows.length}</strong><span>새로 저장</span></div>
          <div><strong>{plan.duplicateCount + preview.invalidRows.length}</strong><span>건너뜀</span></div>
        </div>
        <p className="import-sheet-note">읽은 시트: {preview.acceptedSheets.join(', ')}</p>
        <div className="import-table-wrap">
          <table className="import-table">
            <thead><tr><th>참여자</th><th>과제</th><th>사건 ID</th><th>자료 종류</th><th>발화 내용 미리보기</th></tr></thead>
            <tbody>{preview.rows.slice(0, 8).map((row, index) => <tr key={`${row._sheet}-${row._row}-${index}`}><td>{row.participant}</td><td>{row.task}</td><td>{row.id}</td><td>{row.kind}</td><td>{String(row.text).slice(0, 100)}</td></tr>)}</tbody>
          </table>
        </div>
        {preview.rows.length > 8 && <p className="import-sheet-note">나머지 {preview.rows.length - 8}개 행은 저장 시 함께 가져옵니다.</p>}
        {preview.invalidRows.length > 0 && <div className="import-warning">필수값이 없는 {preview.invalidRows.length}개 행은 건너뜁니다.{preview.invalidRows.slice(0, 4).map((row) => <span key={`${row.sheet}-${row.row}`}>{row.sheet} 시트 {row.row}행: {row.missing.join(', ')} 누락</span>)}</div>}
        <label className="import-publish-option"><input type="checkbox" checked={publish} onChange={(event) => setPublish(event.target.checked)} /><span><strong>가져온 항목을 비로그인 열람 목록에 공개</strong><small>공개된 항목은 Firebase에 직접 접속하는 사용자도 읽을 수 있습니다.</small></span></label>
        {error && <div className="save-notice" role="alert">{error}</div>}
        <footer className="excel-dialog-actions"><button className="button button-secondary" type="button" onClick={onClose} disabled={busy}>취소</button><button className="button button-primary" type="button" onClick={onImport} disabled={busy || plan.rows.length === 0}>{busy ? 'Firebase에 저장 중…' : `${plan.rows.length}개 행 가져오기`}</button></footer>
      </section>
    </div>
  );
}

function SetupNotice() {
  return (
    <section className="setup-card">
      <span className="setup-icon">⌁</span>
      <div>
        <h2>Firebase 연결 설정이 필요합니다</h2>
        <p><code>web/.env.example</code>을 참고해 Firebase 웹 앱 설정을 <code>web/.env</code>에 입력한 뒤 개발 서버를 다시 시작하세요. Netlify 배포 시 같은 값을 환경 변수로 등록하면 됩니다.</p>
      </div>
    </section>
  );
}

function App() {
  const [user, setUser] = useState(null);
  const [authReady, setAuthReady] = useState(false);
  const [canManage, setCanManage] = useState(false);
  const [accessCheckState, setAccessCheckState] = useState('idle');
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
  const [excelPreview, setExcelPreview] = useState(null);
  const [excelError, setExcelError] = useState('');
  const [excelBusy, setExcelBusy] = useState(false);
  const [publishImportedRows, setPublishImportedRows] = useState(false);
  const excelInputRef = useRef(null);

  useEffect(() => {
    if (!auth) return undefined;
    return onAuthStateChanged(auth, (nextUser) => {
      setUser(nextUser);
      setAuthReady(true);
      setCanManage(false);
      setAccessCheckState(nextUser ? 'checking' : 'idle');
      setDraft(null);
      setSelectedId(null);
    });
  }, []);

  useEffect(() => {
    if (!db || !user) {
      setCanManage(false);
      setAccessCheckState('idle');
      return undefined;
    }
    let active = true;
    setAccessCheckState('checking');
    getDoc(doc(db, 'authorizedUsers', user.uid))
      .then((snapshot) => {
        if (!active) return;
        const allowed = snapshot.exists() && snapshot.data().enabled === true;
        setCanManage(allowed);
        setAccessCheckState(allowed ? 'allowed' : 'viewer');
      })
      .catch(() => {
        if (!active) return;
        setCanManage(false);
        setAccessCheckState('viewer');
      });
    return () => { active = false; };
  }, [user]);

  useEffect(() => {
    if (!db) {
      setEvents([]);
      setLoadState('idle');
      return undefined;
    }
    setLoadState('loading');
    const eventsCollection = collection(db, 'researchEvents');
    const eventsQuery = canManage
      ? eventsCollection
      : query(eventsCollection, where('isPublished', '==', true));
    return onSnapshot(
      eventsQuery,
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
  }, [user, canManage]);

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

  const importPlan = useMemo(() => {
    if (!excelPreview) return { rows: [], duplicateCount: 0 };
    const seen = new Set(events.map(eventKey));
    const rows = [];
    let duplicateCount = 0;
    for (const row of excelPreview.rows) {
      const key = eventKey(row);
      if (seen.has(key)) duplicateCount += 1;
      else {
        seen.add(key);
        rows.push(row);
      }
    }
    return { rows, duplicateCount };
  }, [excelPreview, events]);

  function openNew() {
    if (!canManage) return;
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
    if (!draft || !user || !canManage) return;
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
      questionTypes: parseQuestionTypes(draft.questionTypes),
      isPublished: Boolean(draft.isPublished),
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

  async function handleExcelSelection(event) {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    setExcelError('');
    setNotice('');
    if (file.size > 15 * 1024 * 1024) {
      setExcelError('엑셀 파일은 15MB 이하로 선택해 주세요.');
      return;
    }
    setExcelBusy(true);
    try {
      const parsed = parseResearchWorkbook(await file.arrayBuffer());
      setExcelPreview({ filename: file.name, ...parsed });
      setPublishImportedRows(false);
    } catch (error) {
      setExcelError(error.message || '엑셀 파일을 읽지 못했습니다.');
      setExcelPreview(null);
    } finally {
      setExcelBusy(false);
    }
  }

  async function importExcelRows() {
    if (!canManage || !user || !db || !importPlan.rows.length) return;
    setExcelBusy(true);
    setExcelError('');
    let savedCount = 0;
    try {
      for (let start = 0; start < importPlan.rows.length; start += 400) {
        const batch = writeBatch(db);
        const chunk = importPlan.rows.slice(start, start + 400);
        for (const row of chunk) {
          const { _sheet, _row, ...data } = row;
          batch.set(doc(collection(db, 'researchEvents')), {
            ...data,
            questionTypes: parseQuestionTypes(data.questionTypes),
            isPublished: publishImportedRows,
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
            createdBy: user.uid,
            updatedBy: user.uid,
          });
        }
        await batch.commit();
        savedCount += chunk.length;
      }
      const skipped = importPlan.duplicateCount + excelPreview.invalidRows.length;
      setNotice(`${savedCount}개 행을 Firebase에 저장했습니다.${skipped ? ` 중복·오류 ${skipped}개는 건너뛰었습니다.` : ''}`);
      setExcelPreview(null);
      setPublishImportedRows(false);
    } catch (error) {
      setExcelError(`${savedCount}개 행 저장 후 중단됐습니다. ${friendlyError(error)}`);
    } finally {
      setExcelBusy(false);
    }
  }

  async function removeEvent() {
    if (!canManage || !selectedId || !window.confirm('이 사건 데이터를 삭제할까요? 삭제한 데이터는 복구할 수 없습니다.')) return;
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
  const readOnly = !canManage;

  return (
    <div className="app-shell">
      <header className="topbar">
        <a className="brand" href="#top" aria-label="연구 데이터 작업실 홈">
          <span className="brand-mark">R</span>
          <span>연구 데이터 작업실<small>THESIS RESEARCH WORKSPACE</small></span>
        </a>
        <div className="top-actions">
          <span className={`connection-pill ${firebaseConfigured && canManage ? 'connected' : ''}`}>
            <span className="status-dot" />{!firebaseConfigured ? 'Firebase 미설정' : !authReady ? '연결 확인 중' : canManage ? 'Firebase 편집 가능' : signedIn && accessCheckState === 'checking' ? '권한 확인 중' : signedIn ? 'Firebase 조회 전용' : '비로그인 조회'}
          </span>
          {firebaseConfigured && authReady && user && <AuthGate user={user} />}
        </div>
      </header>

      <main id="top" className="workspace">
        <section className="page-heading">
          <div>
            <div className="eyebrow">DATA MANAGEMENT</div>
            <h1>연구 데이터를 관리하세요</h1>
            <p>공개된 데이터는 로그인 없이 볼 수 있고, 허용된 계정은 데이터를 관리할 수 있습니다.</p>
          </div>
          <div className="heading-actions">
            <button className="button button-secondary" onClick={downloadExcelTemplate}>서식 다운로드</button>
            <button className="button button-secondary" onClick={() => downloadCsv(events)} disabled={!events.length}>↓ <span>CSV 다운로드</span></button>
            <button className="button button-secondary" onClick={() => excelInputRef.current?.click()} disabled={!canManage || excelBusy}>↑ <span>{excelBusy ? '엑셀 처리 중…' : '엑셀 가져오기'}</span></button>
            <input ref={excelInputRef} className="visually-hidden" type="file" accept=".xlsx,.xls" onChange={handleExcelSelection} />
            <button className="button button-primary" onClick={openNew} disabled={!canManage}>＋ <span>데이터 추가</span></button>
          </div>
        </section>

        {!firebaseConfigured && <SetupNotice />}
        {firebaseConfigured && authReady && !user && (
          <section className="auth-card">
            <div><div className="eyebrow">READ ONLY WITHOUT LOGIN</div><h2>공개된 항목은 로그인 없이 볼 수 있습니다</h2><p>Firebase에 로그인하고 허용된 계정이면 데이터 추가와 수정이 가능합니다.</p></div>
            <AuthGate user={user} />
          </section>
        )}
        {firebaseConfigured && authReady && user && accessCheckState === 'viewer' && <div className="role-notice">이 계정은 조회 전용입니다. 수정·엑셀 가져오기 권한은 Firebase의 <code>authorizedUsers</code> 허용 목록에 등록된 계정에만 있습니다.</div>}
        {excelError && !excelPreview && <div className="role-notice" role="alert">{excelError}</div>}
        {notice && !draft && <div className="role-notice" role="status">{notice}</div>}

        <section className="data-layout">
          <aside className="filter-panel">
            <div className="panel-heading"><div><span className="eyebrow">BROWSE</span><h2>데이터 목록</h2></div><span className="count-badge">{filteredEvents.length}</span></div>
            <label className="search-box"><span aria-hidden="true">⌕</span><input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="발화, ID, 출처 검색" /></label>
            <div className="filter-fields">
              <label>참여자<select value={filterParticipant} onChange={(e) => { setFilterParticipant(e.target.value); setFilterTask('all'); }}><option value="all">전체 참여자</option>{participants.map((participant) => <option key={participant}>{participant}</option>)}</select></label>
              <label>과제<select value={filterTask} onChange={(e) => setFilterTask(e.target.value)}><option value="all">전체 과제</option>{tasks.map((task) => <option key={task}>{task}</option>)}</select></label>
              <label>자료 종류<select value={filterKind} onChange={(e) => setFilterKind(e.target.value)}><option value="all">전체 종류</option>{kinds.map((kind) => <option key={kind}>{kind}</option>)}</select></label>
            </div>
            <div className="filter-summary"><span>{canManage ? 'Firebase 문서' : '공개 데이터'}</span><strong>{events.length}</strong></div>
            <p className="filter-hint">{canManage ? '항목을 선택해 내용을 수정할 수 있습니다.' : '공개 설정된 데이터만 표시됩니다. 항목을 선택해 내용을 확인하세요.'}</p>
          </aside>

          <section className="list-panel" aria-label="연구 데이터 목록">
            <div className="list-toolbar"><div><strong>{filterParticipant === 'all' ? '전체 사건' : filterParticipant}</strong><span>{filteredEvents.length}개 항목</span></div><span className="sort-label">Firebase 실시간 동기화</span></div>
            <div className="event-list">
              {!firebaseConfigured && <div className="empty-state"><span className="empty-icon">⌁</span><strong>Firebase 설정 후 데이터가 표시됩니다</strong><p>앱을 배포하기 전에 Firebase 웹 앱 설정을 연결해 주세요.</p></div>}
              {firebaseConfigured && loadState === 'loading' && <div className="empty-state"><span className="spinner" /><strong>Firebase에서 데이터를 불러오는 중입니다</strong></div>}
              {firebaseConfigured && loadState === 'error' && <div className="empty-state"><span className="empty-icon">!</span><strong>데이터를 불러오지 못했습니다</strong><p>{notice}</p></div>}
              {firebaseConfigured && loadState === 'ready' && filteredEvents.length === 0 && <div className="empty-state"><span className="empty-icon">＋</span><strong>{events.length ? '조건에 맞는 데이터가 없습니다' : canManage ? '아직 저장된 데이터가 없습니다' : '아직 공개된 데이터가 없습니다'}</strong><p>{events.length ? '검색어나 필터를 바꿔 보세요.' : canManage ? '상단의 엑셀 가져오기 또는 데이터 추가를 사용하세요.' : '관리자가 공개로 설정한 항목이 여기에 표시됩니다.'}</p></div>}
              {firebaseConfigured && filteredEvents.map((item) => (
                <button className={`event-card ${selectedId === item.firestoreId ? 'selected' : ''}`} key={item.firestoreId} onClick={() => openEvent(item)}>
                  <div className="event-card-meta"><span className={`kind-dot ${item.kind?.includes('GPT') ? 'blue' : item.kind?.includes('관찰') ? 'amber' : ''}`} />{item.participant || '참여자 미지정'}<span className="meta-separator">·</span>{item.task || '과제 미지정'}<span className="kind-label">{item.kind || '종류 미지정'}</span></div>
                  <div className="event-card-title">{item.id || '사건 ID 없음'}<span>{item.elapsed || eventDate(item.timestamp)}</span></div>
                  <p className="event-card-text">{item.text || '발화 내용이 없습니다.'}</p>
                  <div className="event-card-footer"><span>{item.speaker || '화자 미지정'}</span><span className={`coding-tag ${item.isPublished ? 'published-tag' : ''}`}>{item.isPublished ? '공개' : '비공개'}</span>{item.modelingStage && <span className="coding-tag">{item.modelingStage}</span>}{Array.isArray(item.questionTypes) && item.questionTypes.slice(0, 2).map((tag) => <span className="coding-tag" key={tag}>{tag}</span>)}</div>
                </button>
              ))}
            </div>
          </section>

          {draft && (
            <aside className="editor-panel">
              <div className="editor-heading"><div><span className="eyebrow">{isNew ? 'NEW RECORD' : readOnly ? 'READ ONLY' : 'EDIT RECORD'}</span><h2>{isNew ? '데이터 추가' : readOnly ? '데이터 보기' : '데이터 수정'}</h2></div><button className="icon-button" onClick={closeEditor} aria-label="편집 닫기">×</button></div>
              <form className="editor-form" onSubmit={saveEvent}>
                <div className="form-grid">
                  {DATA_FIELDS.map(([key, label, placeholder]) => (
                    <label className={key === 'source' ? 'wide-field' : ''} key={key}>{label}
                      {key === 'kind' ? <select value={draft[key] || ''} onChange={(e) => updateDraft(key, e.target.value)} required={!readOnly} disabled={readOnly}><option value="">자료 종류 선택</option>{[...new Set([...EVENT_KINDS, draft[key]].filter(Boolean))].map((kind) => <option key={kind}>{kind}</option>)}</select> : <input value={draft[key] || ''} onChange={(e) => updateDraft(key, e.target.value)} placeholder={placeholder} required={!readOnly && ['participant', 'task', 'id'].includes(key)} readOnly={readOnly} />}
                    </label>
                  ))}
                  <label className="wide-field">발화 / 내용<textarea rows="9" value={draft.text || ''} onChange={(e) => updateDraft('text', e.target.value)} placeholder="원자료의 발화나 관찰 내용을 입력하세요." readOnly={readOnly} /></label>
                  <label className="wide-field">메모<textarea rows="3" value={draft.memo || ''} onChange={(e) => updateDraft('memo', e.target.value)} placeholder="연구자 메모" readOnly={readOnly} /></label>
                  <div className="coding-divider wide-field"><span>분석 코드 (선택)</span></div>
                  <label>모델링 단계<input value={draft.modelingStage || ''} onChange={(e) => updateDraft('modelingStage', e.target.value)} placeholder="예: 문제 이해" readOnly={readOnly} /></label>
                  <label>질문 유형<input value={draft.questionTypes || ''} onChange={(e) => updateDraft('questionTypes', e.target.value)} placeholder="쉼표로 구분" readOnly={readOnly} /></label>
                  <label className="publish-field wide-field"><input type="checkbox" checked={Boolean(draft.isPublished)} onChange={(e) => updateDraft('isPublished', e.target.checked)} disabled={readOnly} /><span>{draft.isPublished ? '비로그인 공개 중' : '비공개 데이터'}<small>공개 항목은 Firebase에 직접 접속하는 사용자도 읽을 수 있습니다.</small></span></label>
                </div>
                {notice && <div className={`save-notice ${notice.includes('저장했습니다') || notice.includes('삭제했습니다') ? 'success' : ''}`} role="status">{notice}</div>}
                <div className="editor-actions">
                  {!isNew && canManage && <button className="button button-danger-quiet" type="button" onClick={removeEvent} disabled={busy}>삭제</button>}
                  <div><button className="button button-secondary" type="button" onClick={closeEditor}>닫기</button>{canManage && <button className="button button-primary" disabled={busy}>{busy ? '저장 중…' : '변경 저장'}</button>}</div>
                </div>
              </form>
            </aside>
          )}
          {!draft && (
            <aside className="editor-panel editor-empty">
              <span className="empty-icon">✎</span>
              <strong>{canManage ? '수정할 데이터를 선택하세요' : '데이터를 선택해 내용을 확인하세요'}</strong>
              <p>{canManage ? <>목록에서 사건을 선택하거나<br />데이터 추가를 눌러 새로 입력하세요.</> : '공개 설정된 항목을 선택하면 상세 내용이 표시됩니다.'}</p>
            </aside>
          )}
        </section>
        <footer className="footer-note"><span className="footer-mark">R</span><span>공개된 데이터는 로그인 없이 확인할 수 있습니다.</span><span className="footer-right">old 자료는 자동으로 가져오지 않습니다.</span></footer>
      </main>
      {excelPreview && <ExcelImportDialog preview={excelPreview} plan={importPlan} publish={publishImportedRows} setPublish={setPublishImportedRows} busy={excelBusy} error={excelError} onClose={() => { if (!excelBusy) { setExcelPreview(null); setExcelError(''); } }} onImport={importExcelRows} />}
    </div>
  );
}

export default App;

\n