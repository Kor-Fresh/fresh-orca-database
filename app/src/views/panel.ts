import { defaultReadSeconds, maxReadSeconds, validReadSeconds } from '../protocol.ts';
import { readPreference, readSql } from './read-timeout.ts';
import { autoGitKey, gitAttemptKey, type GitAction, type GitState } from '../protocol.ts';
import { consoleTarget } from './console-target.ts';
import type { ConsoleTarget, Statement, ConnectionInfo, ConnectionInput, PersistCredentialInput, QueryResult, Table, RemoteConnection, WriteTicket } from '../protocol.ts';
import { theme } from '../components/theme.ts';
import { icon } from '../components/icons.ts';
import { renderGrid, gridCsv } from './grid.ts';
import { mountEditor, tableSql } from './editor.ts';
import { SessionGate, TemporaryLogins } from './session.ts';
import { caHash, change, cleanPrevious, list, matchingRef, prefix, restore, same, sameSettings, sourceConflict, sourceOf, trackPrevious, validRef, type Profile, type Source } from './sources.ts';

type Page = { target?: ConsoleTarget; id: string; source: Profile; name: string; sql: string; table?: Table; where: string; order: string; sets: QueryResult[]; index: number; filter: string; history: string[]; ddl: string };
let sequence = 0;
const sources: Profile[] = [], pages: Page[] = [];
const gate = new SessionGate();
const logins = new TemporaryLogins();
let active: Page | undefined, selected: Profile | undefined, live: Profile | undefined, connection: ConnectionInfo | undefined;
let pending: { page: Page; connection: ConnectionInfo; ticket: WriteTicket } | undefined;
const timeout = { timeoutMs: 15000 };
const get = (id: string) => document.getElementById(id) as HTMLInputElement;
const dialog = (id: string) => document.getElementById(id) as HTMLDialogElement;
const esc = (value: string) => value.replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;');
const tool = (id: string, glyph: string, label: string, text = '') => `<button type="button" id="${id}" class="db-tool" data-action="${id}" title="${label}" aria-label="${label}">${icon(glyph)}${text}</button>`;
document.documentElement.lang = 'ko';
const pluginVersion = '__ORCA_PLUGIN_VERSION__';
const style = document.createElement('style'); style.textContent = theme; document.head.append(style);
document.body.innerHTML = `<div class="db-app" id="app">
<aside class="db-explorer" aria-label="데이터베이스 탐색기"><div class="db-rail">${tool('toggleExplorer','database','탐색기 접기 또는 펼치기')}</div>
<div class="db-sidebar" id="sidebar"><div class="db-toolbar"><strong>데이터베이스 <small id="dbVersion" hidden></small></strong>${tool('collapse','collapse','탐색기 접기')}</div>
<div class="db-toolbar">${tool('editSource','database','데이터 소스 관리')}${tool('refresh','refresh','새로고침')}${tool('disconnect','disconnect','연결 해제')}${tool('newConsole','console','새 SQL 콘솔')}${tool('settings','settings','데이터베이스 설정')}</div>
<input id="tableSearch" type="search" placeholder="객체 검색" aria-label="객체 검색"><select id="kind" aria-label="객체 종류"><option value="">전체 객체</option><option value="table">테이블</option><option value="view">뷰</option><option value="function">함수</option><option value="procedure">프로시저</option></select>
<div class="db-tree" id="tables"></div></div></aside>
<div class="db-splitter" id="split" role="separator" aria-label="탐색기 너비" aria-orientation="vertical" tabindex="0"></div>
<main class="db-main"><div id="tabs" role="tablist" class="db-tabs"></div>
<div class="db-toolbar" id="tools">${tool('run','run','실행 (Ctrl+Enter)')}${tool('cancel','stop','중지')}<label id="writeLabel"><input type="checkbox" id="write"> 변경 허용</label>
${tool('loadSql','upload','SQL 열기')}<input id="sqlFile" type="file" hidden accept=".sql,text/plain">${tool('saveSql','save','SQL 저장')}<select id="history" aria-label="실행 기록"></select>
<span id="connection"></span>${tool('reconnect','connect','이 탭의 데이터 소스에 연결','연결')}</div>
<div class="db-filter" id="filters"><label>WHERE <input id="where" placeholder="조건식"></label><label>ORDER BY <input id="orderBy" placeholder="정렬식"></label>${tool('applyFilter','run','필터 적용','적용')}</div>
<div id="welcome"><h2>Database</h2><button id="create">${icon('plus')} 데이터 소스 추가</button></div>
<div id="editor" class="db-editor"></div>
<details id="definition"><summary>구조 및 정의</summary><pre id="ddl"></pre></details>
<section id="results" class="db-results"><div class="db-toolbar"><strong>결과</strong><select id="resultSet" aria-label="결과 집합"></select><input id="filter" type="search" aria-label="현재 결과 필터" placeholder="결과 내 검색">${tool('export','download','CSV 저장')}</div><div id="grid" class="db-grid"></div></section>
<footer class="db-status"><span role="status" id="status">데이터 소스를 추가하세요.</span><span id="caret"></span><span>SQL · 500행 · 96KB · 조회 <span id="readLimit">300</span>초 · 쓰기 10초</span></footer></main></div>
<dialog class="db-modal" id="sources" aria-label="데이터 소스 및 드라이버"><form id="connect" autocomplete="off" novalidate>
<h2>데이터 소스 및 드라이버</h2><nav class="db-modal-nav"><div class="db-toolbar"><strong>데이터 소스</strong>${tool('newProfile','plus','새 데이터 소스')}${tool('duplicateProfile','copy','선택한 소스 복제')}${tool('removeProfile','trash','선택한 소스 삭제')}</div><div id="profiles"></div></nav>
<div class="db-modal-body"><label>이름 <input id="sourceName" maxlength="100"></label>
<div class="db-toolbar"><button type="button" id="general" class="is-active">일반</button><button type="button" id="ssl">SSL / TLS</button></div>
<div id="basic"><label>드라이버 <select id="engine"><option value="postgres">PostgreSQL</option><option value="mysql">MySQL</option><option value="mariadb">MariaDB</option><option value="sqlite">SQLite</option></select></label>
<label>읽기 전용 <input id="readOnly" type="checkbox" role="switch" aria-describedby="permissionHint" checked></label>
<p id="permissionHint">변경 후 다시 연결해야 합니다. 해제해도 쓰기마다 확인이 필요합니다.</p>
<label id="local">파일 <input id="path" placeholder="SQLite 파일 절대 경로"></label>
<div id="remote"><label>호스트 <input id="host" placeholder="호스트 / IP"></label><label>포트 <input id="port" type="number" min="1" max="65535"></label>
<label>인증 <span>사용자 및 비밀번호</span></label><label>사용자 <input id="user"></label><label>비밀번호 <input id="password" type="password" autocomplete="new-password" aria-describedby="passwordState"></label>
<div class="db-credential"><span id="passwordState" role="status"></span> <button id="forgetPassword" type="button" hidden>저장 비밀번호 삭제</button></div>
<label>데이터베이스 목록 <select id="databaseList" disabled></select></label>
<label>데이터베이스 <input id="database" placeholder="선택 사항 · 직접 입력 가능"></label><label>URL <input id="url" placeholder="postgresql://host:5432/"></label></div></div>
<div id="security" hidden><label><input id="tls" type="checkbox" checked aria-describedby="tlsWarning">TLS 전송 암호화</label>
<label><input id="verifyCertificate" type="checkbox" aria-describedby="tlsWarning">서버 인증서 검증</label>
<label>CA 인증서 PEM (선택)<textarea id="ca" placeholder="TLS와 서버 인증서 검증을 모두 켜면 사용할 수 있습니다."></textarea></label></div>
<p id="tlsWarning" aria-live="polite" hidden></p>
<p id="notice" role="status"></p></div>
<footer class="db-modal-footer"><button type="button" id="testConnection">연결 테스트</button><button type="button" id="stopTest" hidden>중지</button><button type="button" id="saveSource" title="설정과 입력한 비밀번호를 별도로 저장합니다. CA는 제외됩니다.">${icon('save')}저장</button><span id="connectSaveHint"></span><button id="open" type="submit" class="primary" aria-describedby="connectSaveHint">확인 및 연결</button><button type="button" id="closeSources">취소</button><button type="button" id="apply" title="현재 패널에만 적용">적용</button></footer></form></dialog>
<dialog id="settingsDialog" aria-labelledby="settingsTitle">
<h2 id="settingsTitle">데이터베이스 설정 ${tool('closeSettings','close','설정 닫기')}</h2>
<div class="db-toolbar" role="tablist" aria-label="설정 항목"><button id="themeTab" role="tab" aria-controls="themePanel">일반</button><button id="updatesTab" role="tab" aria-controls="updatesPanel">업데이트</button></div>
<div id="themePanel" role="tabpanel" aria-labelledby="themeTab"><label>테마 <select id="themeMode"><option value="system">시스템 기본</option><option value="light">라이트</option><option value="dark">다크</option></select></label><p id="themeStatus" role="status"></p>
<label>조회 제한 시간(초) <input type="number" id="readSeconds" min="1" max="${maxReadSeconds}" step="1" required></label>
<p>1~${maxReadSeconds}초 정수 · 다음 조회부터 적용</p>
<button id="saveSeconds">저장</button> <button id="resetSeconds">기본값 복원 (${defaultReadSeconds}초)</button>
<p id="secondsStatus" role="status"></p></div>
<div id="updatesPanel" role="tabpanel" aria-labelledby="updatesTab" hidden>
실행 중인 버전 <strong id="updateVersion">버전 확인 불가</strong>
<p>Kor-Fresh/fresh-orca-database · Git 설치 전용</p>
<label><input type="checkbox" id="gitAuto" disabled> Git 정식판 자동 업데이트</label>
<button id="gitNow" disabled>지금 업데이트</button>
<p id="updateStatus" role="status">설치 출처를 확인합니다.</p>
<p>기본 꺼짐 · 켜면 즉시, 패널을 열 때와 6시간마다 확인합니다. 작업과 다른 패널을 닫아야 적용됩니다. 끄면 제출 전까지만 취소됩니다.</p>
<ul>
<li><strong>카탈로그</strong> · Orca 정책이 허용한 릴리스만 자동으로 확인하고 적용합니다.</li>
<li><strong>기존 폴더 설치</strong> · <code>local.fresh-orca-database</code>는 제거하지 않고 수동 업데이트 시 같은 원본 경로에서 다시 복사합니다.</li>
<li><strong>공개 버전</strong> · <code>kor-fresh.fresh-orca-database</code>는 별도 설치 승인과 설정 재등록이 필요합니다. 설정과 비밀번호 등 비밀 정보의 자동 이관은 보장되지 않습니다.</li>
<li><strong>Git 버전 태그</strong> · 공식 설치 명령으로 검증한 정식판 커밋에 고정합니다. 적용 후 패널을 다시 열어 로드를 확인하세요.</li>
</ul>
<strong>카탈로그 등록 후 명령 구분</strong>
<ul>
<li>출처 조회 · <code>orca plugin catalog list --json</code></li>
<li>설치 상태 조회 · <code>orca plugin list --json</code></li>
<li><strong>실제 적용</strong> · <code>orca plugin update</code>는 업데이트를 실행합니다.</li>
</ul>
<p>저장소 이동이나 권한 증가 시 재승인이 필요할 수 있습니다. 업데이트에 실패하면 Orca의 오류와 승인 요청, 설치 원본을 확인하세요.</p>
</div></dialog>
<dialog id="deleteDialog" aria-labelledby="deleteTitle" aria-describedby="deleteMessage">
<h2 id="deleteTitle">데이터 소스 삭제 ${tool('closeDelete','close','삭제 확인 닫기')}</h2>
<p id="deleteMessage"><bdi id="deleteTarget"></bdi> 데이터 소스를 삭제하시겠습니까? 저장된 설정과 비밀번호, 이 소스의 열린 탭이 삭제됩니다.</p>
<div class="db-actions"><button id="cancelDelete" autofocus>취소</button><button id="confirmDelete">삭제</button></div></dialog>
<dialog id="confirm"><h2>데이터 변경 확인</h2><p id="confirmTarget"></p><p>즉시 반영되며 중지해도 되돌릴 수 없습니다.</p><pre id="confirmSql"></pre><button id="approve">이 SQL 실행</button><button id="reject">취소</button></dialog>
<dialog id="exportFallback"><textarea id="exportText" readonly aria-label="내보낼 내용"></textarea><button id="closeExport">닫기</button></dialog>`;

const modal = dialog('sources'), confirmBox = dialog('confirm');
const deleteDialog = dialog('deleteDialog'), settingsDialog = dialog('settingsDialog');
if (/^\d+\.\d+\.\d+/.test(pluginVersion)) {
  get('dbVersion').textContent = get('updateVersion').textContent = 'v' + pluginVersion;
  get('dbVersion').hidden = false;
}
function settingsTab(theme: boolean) {
  for (const name of ['theme','updates']) {
    const tab = get(name + 'Tab'), active = theme === (name === 'theme');
    tab.setAttribute('aria-selected',String(active));
    tab.tabIndex = active ? 0 : -1;
    get(name + 'Panel').hidden = !active;
  }
  get(theme ? 'themeTab' : 'updatesTab').focus();
  if (!theme && !updating) void updateGit('read');
}
get('settings').onclick = () => { settingsDialog.showModal(); settingsTab(true); };
get('closeSettings').onclick = () => settingsDialog.close();
for (const id of ['themeTab','updatesTab']) {
  get(id).onclick = () => settingsTab(id === 'themeTab');
  get(id).onkeydown = e => {
    if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
      e.preventDefault(); settingsTab(id !== 'themeTab');
    }
  };
}

const preference = readPreference(orca.storage ?? { get: async () => null, set: async () => { throw Error(); } });
const secondsField = get('readSeconds');
function displaySeconds() {
  secondsField.value = String(preference.seconds);
  get('readLimit').textContent = secondsField.value;
}
function editingSeconds(disabled:boolean) {
  secondsField.disabled = get('saveSeconds').disabled = get('resetSeconds').disabled = disabled;
}
editingSeconds(true);
void preference.ready.then(() => { displaySeconds(); editingSeconds(false); },() => {
  displaySeconds(); get('secondsStatus').textContent = '설정을 읽지 못해 기본값을 사용합니다.';
});
settingsDialog.addEventListener('close',displaySeconds);
async function saveSeconds(value:number) {
  const note = get('secondsStatus');
  if (!validReadSeconds(value)) { note.textContent = '허용 범위의 정수를 입력하세요.'; return; }
  editingSeconds(true);
  try { await preference.save(value); note.textContent = '조회 제한 시간을 저장했습니다.'; }
  catch { note.textContent = '저장을 확인하지 못해 기존 값을 유지합니다.'; }
  finally { displaySeconds(); editingSeconds(false); }
}
get('saveSeconds').onclick = () => void saveSeconds(secondsField.valueAsNumber);
get('resetSeconds').onclick = () => void saveSeconds(defaultReadSeconds);
async function query(input:Statement,current:()=>boolean) {
  await preference.ready.catch(() => {});
  return readSql(input,preference.seconds,current,(payload,options) => orca.plugin.request('database.query',payload,options));
}
const themeKey = 'database.theme.v1', themeMode = get('themeMode');
const scheme = matchMedia('(prefers-color-scheme: dark)');
const classes = document.documentElement.classList;
let hostScheme = classes.contains('light') ? 'light' : classes.contains('dark') ? 'dark' : '';
function applyTheme() {
  document.documentElement.dataset.dbTheme = themeMode.value === 'system'
    ? hostScheme || (scheme.matches ? 'dark' : 'light') : themeMode.value;
}
orca.on?.('theme', ({colorScheme}) => { hostScheme = colorScheme; applyTheme(); });
scheme.addEventListener('change',applyTheme);
applyTheme();
// 테마만 별도 키에 기록하고, 이전 읽기 응답이 사용자의 새 선택을 덮지 않게 한다.
let themeRevision = 0;
let themeWrite = Promise.resolve();
if (orca.storage) {
  void orca.storage.get(themeKey).then(value => {
    if (!themeRevision && (value === 'light' || value === 'dark' || value === 'system')) {
      themeMode.value = value; applyTheme();
    }
  }).catch(() => {
    if (!themeRevision) get('themeStatus').textContent = '저장한 테마를 불러오지 못했습니다.';
  });
}
themeMode.onchange = () => {
  const mode = themeMode.value, id = ++themeRevision;
  applyTheme();
  get('themeStatus').textContent = '';
  themeWrite = themeWrite.then(async () => {
    if (id !== themeRevision) return;
    await orca.storage.set(themeKey,mode);
    if (await orca.storage.get(themeKey) !== mode) throw Error();
  }).catch(() => {
    if (id === themeRevision) get('themeStatus').textContent = '테마를 저장하지 못했습니다. 현재 패널에만 적용됩니다.';
  });
};
let storing = false, loading = !!orca.storage;
let updating = false, updateRevision = 0;
const locked = () => updating || loading || storing || gate.busy || gate.blocked || !!pending;
const updateLock = 'kor-fresh.database.panels';
const auto = get('gitAuto'), now = get('gitNow'), note = get('updateStatus');
const notes:Record<GitState['status'],string> = {
  ready:'Git 설치 확인 완료', off:'자동 업데이트 꺼짐', busy:'사용 중입니다. 연결과 탭, 다른 패널을 닫으세요.',
  blocked:'공식 Git 설치 또는 동일 권한을 확인하지 못했습니다.', current:'현재 정식판을 사용 중입니다.',
  approval:'승인이 필요합니다. Orca에서 권한을 검토하세요.', unknown:'적용 결과 미확인 · 재시도하지 말고 Orca에서 확인하세요.',
  failed:'설정 또는 적용 확인 실패', loaded:'정식판 커밋과 실행 버전 확인 완료', submitted:'설치 요청 접수 · 다시 열어 확인하세요.'
};
let releasePanel:(()=>Promise<void>)|undefined;
function keepPanel() {
  if (!navigator.locks) return;
  get('app').inert=true;
  const shared = navigator.locks.request(updateLock,{mode:'shared'},()=>new Promise<void>(resolve=>{
    get('app').inert=false;
    releasePanel=async()=>{ resolve(); await shared; };
    if (deferred) { deferred=false; void updateGit('auto'); }
  })).catch(()=>{get('app').inert=false;note.textContent=notes.blocked;});
}
let deferred=false;
keepPanel();
async function updateGit(action:GitAction) {
  if (updating && action!=='disable') return;
  const apply = action==='install' || action==='auto' || action==='enable';
  if (apply && (locked() || profileReadFailed || pages.length || connection || modal.open || document.hidden || !releasePanel)) {
    if (action==='auto') deferred=true;
    if (action!=='install') auto.checked = action==='auto';
    note.textContent=notes.busy;
    return;
  }
  const seq = ++updateRevision;
  const send = ()=>orca.plugin.request('database.gitUpdate',{action},{timeoutMs:100000});
  try {
    if (apply) {
      updating=true;
      buttons();
      auto.checked=action==='enable'||action==='auto'||auto.checked;
      if (auto.checked) auto.disabled=false;
      const releasing = releasePanel?.();
      releasePanel=undefined;
      await releasing;
      now.disabled=true;
      note.textContent='정식판과 권한 확인 중…';
    }
    const result = apply ? await navigator.locks.request(updateLock,{ifAvailable:true},lock=>
      lock && !document.hidden && !loading && !storing && !modal.open && !connection && !pages.length && seq===updateRevision
        ? send() : Promise.resolve({status:'busy',enabled:action==='auto' || (action==='install' && auto.checked)} as GitState)) : await send();
    if (seq!==updateRevision) return;
    auto.checked=result.enabled;
    const ready = ['ready','off','current','loaded','busy'].includes(result.status) && !!navigator.locks;
    auto.disabled=!ready && !result.enabled;
    now.disabled=!ready;
    note.textContent=notes[result.status]+(result.version?' · v'+result.version:'');
  } catch {
    if (seq===updateRevision) { note.textContent=notes.unknown; now.disabled=true; }
  } finally {
    if (apply) { updating=false; keepPanel(); buttons(); }
  }
}
auto.onchange=()=>{deferred=false;void updateGit(auto.checked?'enable':'disable');};
document.addEventListener('visibilitychange',()=>{
  if (!document.hidden && deferred) { deferred=false; void updateGit('auto'); }
});
now.onclick=()=>void updateGit('install');
const valid = (page = active) => !!page && page.source === live && !!connection;
// live는 연결에 성공한 입력의 스냅샷이다. 폼과 적용 전 설정은 권한 판단에 사용하지 않는다.
const canWrite = () => valid() && live?.readOnly === false && connection?.demo === false && !!(live.path || live.remote);
const access = () => canWrite() ? '쓰기 가능 · 매번 승인 필요' : '읽기 전용';
function status(message: string, error = false) {
  get('status').dataset.error = get('notice').dataset.error = String(error);
  get('status').textContent = message;
  if (modal.open) get('notice').textContent = message;
}
function buttons() {
  const busy = locked(), ready = valid() && !busy;
  for (const id of ['create','newConsole','refresh','editSource','disconnect','reconnect','loadSql','saveSql','export','apply','open','testConnection']) get(id).disabled = busy;
  get('forgetPassword').disabled = get('saveSource').disabled = get('newProfile').disabled = busy;
  get('duplicateProfile').disabled = get('removeProfile').disabled = busy || !draft;
  get('closeSources').disabled = storing;
  for (const id of ['refresh','disconnect','newConsole']) get(id).disabled ||= !connection;
  for (const id of ['run','applyFilter']) get(id).disabled = !ready;
  get('write').disabled = !ready || !canWrite();
  if (!canWrite()) get('write').checked = false;
  get('cancel').disabled = storing || !gate.busy;
  get('stopTest').hidden = storing || !gate.busy;
  get('export').disabled ||= !active?.sets[active.index]?.columns.length;
  get('reconnect').hidden = !active || valid();
  get('reconnect').disabled ||= !!active && !sources.includes(active.source);
  get('connection').textContent = active && !valid() ? active.source.name + ' · 연결 필요' : connection ? access() + ' · ' + connection.label : '연결되지 않음';
  if (gate.blocked) status('작업 종료를 확인하지 못했습니다. 패널을 다시 여세요.');
}
async function job(action: (current: () => boolean) => Promise<void>) {
  if (locked()) return;
  await gate.run(async current => {
    buttons();
    try { await action(current); }
    catch (e) { if (current()) status(e instanceof Error ? e.message : String(e), true); }
  });
  buttons();
}
function invalidate() {
  connection = live = undefined;
  logins.activate();
  get('write').checked = false;
  pending = undefined;
  if (confirmBox.open) confirmBox.close();
  tree(); buttons();
}
let switching: { source: Profile; cleanup?: Promise<void> } | undefined;
function forgetSource(source: Profile) {
  const candidate = switching?.source === source ? switching : undefined;
  const activeSource = source === live;
  if (activeSource) invalidate();
  if (candidate) candidate.cleanup ??= logins.forget(source,true);
  else void logins.forget(source,activeSource);
}

async function verifyOriginal(original: ConnectionInfo) {
  if (original !== connection) return;
  try {
    const valid = await orca.plugin.request('database.isCurrent',{connectionId:original.id},timeout);
    if (valid === true && live && sources.includes(live)) return;
  } catch { /* 확인할 수 없는 세션에서는 실행하지 않는다. */ }
  if (original === connection) invalidate();
}
let writing = false;
async function stop(disconnect = false) {
  const wasWriting = writing;
  if (disconnect) { logins.clear(); invalidate(); }
  pending = undefined;
  if (confirmBox.open) confirmBox.close();
  try {
    await gate.stop(async () => {
      buttons();
      const result = await (disconnect ? orca.plugin.request('database.disconnect') : orca.plugin.request('database.cancel'));
      if (result !== null) throw Error();
    });
    status(disconnect ? (modal.open ? '이전 연결을 해제했습니다. 변경한 설정으로 다시 연결하세요.' : '연결 해제됨') : wasWriting ? '중지 요청 완료 · 쓰기 결과는 다시 조회하세요.' : '중지 요청 완료');
  } catch { invalidate(); }
  buttons();
}
get('disconnect').onclick = () => { if (!locked()) void stop(true); };
get('cancel').onclick = get('stopTest').onclick = () => {
  if (gate.busy) { revision++; void stop(); }
};
get('reject').onclick = () => void stop();
confirmBox.oncancel = e => { e.preventDefault(); void stop(); };

function drawResult() {
  const p = active, sets = p?.sets ?? [];
  get('resultSet').innerHTML = sets.map((_,i) => `<option value="${i}">결과 ${i+1}</option>`).join('');
  get('resultSet').value = String(p?.index ?? 0);
  get('resultSet').hidden = sets.length < 2;
  get('filter').value = p?.filter ?? '';
  renderGrid(get('grid'), p?.sets[p.index], p?.filter);
  get('results').hidden = !p || (!p.table && !sets.length);
  get('history').innerHTML = '<option value="">실행 기록</option>' + (p?.history.map((s,i) => `<option value="${i}">${esc(s.slice(0,70))}</option>`).join('') ?? '');
  buttons();
}
function display() {
  const p = active;
  get('tabs').replaceChildren();
  for (const page of pages) {
    const tab = document.createElement('div');
    tab.className = 'db-tab' + (page === p ? ' is-active' : '');
    tab.setAttribute('role','tab'); tab.tabIndex = 0;
    tab.setAttribute('aria-selected', String(page === p));
    tab.dataset.tab = page.id; tab.dataset.source = page.source.id;
    const caption = page.name + (page.target ? ' [' + page.target.database + ']' : '');
    tab.title = page.source.name + ' / ' + caption;
    tab.innerHTML = icon(page.table ? 'table' : 'console') + '<span>' + esc(caption) + ' · ' + esc(page.source.name) + '</span>' + tool('close-' + page.id,'close','탭 닫기');
    tab.onclick = () => { if (!locked() && page !== active) { active = page; display(); } };
    tab.onkeydown = e => { if (e.key === 'Enter' && e.target === tab) tab.click(); };
    tab.querySelector('button')!.onclick = e => {
      e.stopPropagation(); if (locked()) return;
      pages.splice(pages.indexOf(page),1);
      if (active === page) active = pages.at(-1);
      display();
    };
    get('tabs').append(tab);
  }
  get('tabs').querySelector('.is-active')?.scrollIntoView?.({block:'nearest', inline:'nearest'});
  get('write').checked = false;
  get('welcome').hidden = !!p;
  get('tools').hidden = !p;
  get('filters').hidden = !p?.table;
  get('where').value = p?.where ?? ''; get('orderBy').value = p?.order ?? '';
  get('definition').hidden = !p?.ddl; get('ddl').textContent = p?.ddl ?? '';
  (document.getElementById('definition') as HTMLDetailsElement).open = !!p?.ddl && !p.table;
  for (const id of ['editor','writeLabel','loadSql','history']) get(id).hidden = !p || !!p.table;
  get('editor').replaceChildren(); get('caret').textContent = '';
  if (p && !p.table) {
    const owner = connection?.id;
    mountEditor(get('editor'),p.sql, sql => { p.sql = sql; }, statement => {
      if (active === p && owner === connection?.id) run(statement);
    }, p.source.remote?.engine === 'mysql' || p.source.remote?.engine === 'mariadb');
  }
  drawResult();
  status(p && !sources.includes(p.source) ? '설정 변경 전 탭입니다. SQL을 복사하거나 새 콘솔을 여세요.' :
    p ? valid() ? p.source.name + ' · ' + access() : '이 탭의 데이터 소스에 다시 연결하세요.' : sources.length ? '탭을 여세요.' : '데이터 소스를 추가하세요.');
}
let selectedSchema: string | undefined;
function openPage(name: string, sql: string, table?: Table, ddl = '') {
  if (!live) return;
  const target = !table && connection ? consoleTarget(live.id,live.remote,connection.tables,selectedSchema) : undefined;
  active = { target, id:'t' + ++sequence, source:live, name, sql, table, where:'', order:'', sets:[], index:0, filter:'', history:[], ddl };
  pages.push(active); display();
}
get('newConsole').onclick = () => { if (!locked()) openPage('콘솔 ' + (pages.length+1),'SELECT 1;'); };
function show(page: Page, result: QueryResult, sql: string) {
  page.sets = [result,...(result.additionalResults ?? [])]; page.index = 0; page.filter = '';
  page.history = [sql,...page.history.filter(s => s !== sql)].slice(0,50);
  drawResult();
  status(`${result.rows.length}행 · ${result.elapsedMs} ms${result.readOnly ? '' : ' · 변경 ' + result.changed + '행'}${result.truncated ? ' · 결과 잘림' : ''}`);
}
function run(statement?:string) {
  const page = active, conn = connection;
  if (!page || !conn || !valid(page) || locked() || modal.open) return;
  if (!page.table && page.source.remote && page.source.remote.engine !== 'postgres' && !page.target) {
    status('연결할 DB를 선택한 후 새 콘솔을 여세요.',true); return;
  }
  const editor = get('sql');
  const sql = page.table ? tableSql(page.sql,page.where,page.order) :
    statement ?? (editor.value.slice(editor.selectionStart ?? 0,editor.selectionEnd ?? 0) || editor.value);
  const write = !page.table && get('write').checked;
  const approvalVersion = approvalEpoch;
  if (write && !canWrite()) { get('write').checked = false; status('읽기 전용 연결에서는 변경할 수 없습니다.',true); return; }
  void job(async current => {
    status('실행 중…');
    const input = { connectionId:conn.id, sql, ...(page.target ? {target:page.target} : {}) };
    const same = () => current() && page === active && conn === connection;
    if (write) {
      const ticket = await orca.plugin.request('database.prepareWrite',input);
      if (!same() || !canWrite() || approvalVersion !== approvalEpoch) return;
      pending = { page, connection:conn, ticket };
      get('confirmTarget').textContent = ticket.label;
      get('confirmSql').textContent = ticket.sql;
      confirmBox.showModal();
    } else {
      const result = await query(input,current);
      if (same()) show(page,result,sql);
    }
  });
}
get('approve').onclick = () => {
  const item = pending;
  if (!item || item.page !== active || item.connection !== connection || gate.busy || !canWrite()) return;
  pending = undefined; confirmBox.close(); get('write').checked = false;
  void job(async current => {
    status('변경 실행 중…');
    writing = true;
    const result = await orca.plugin.request('database.commitWrite',{token:item.ticket.token},timeout).finally(() => { writing = false; });
    if (current() && item.page === active && item.connection === connection) show(item.page,result,item.ticket.sql);
  });
};
get('run').onclick = get('applyFilter').onclick = () => run();
for (const key of ['where','orderBy'] as const) {
  get(key).oninput = () => { if (active) active[key === 'where' ? 'where' : 'order'] = get(key).value; };
  get(key).onkeydown = e => { if (e.key === 'Enter') run(); };
}
get('filter').oninput = () => { if (active) { active.filter = get('filter').value; renderGrid(get('grid'),active.sets[active.index],active.filter); } };
get('resultSet').onchange = () => { if (active) { active.index = Number(get('resultSet').value); drawResult(); } };
get('history').onchange = () => {
  if (!active || locked() || !get('history').value) return;
  active.sql = active.history[Number(get('history').value)]; display();
};

// 직접 접은 항목만 기억한다. 검색은 일치하는 항목을 보여 주되 수동 접힘을 바꾸지 않는다.
const collapsed = new Set<string>();
function tree() {
  const root = get('tables'); root.replaceChildren();
  const search = get('tableSearch').value.toLowerCase(), kind = get('kind').value;
  function row(depth: number, label: string, glyph: string, click: () => void, branch?: string, online = true) {
    const node = document.createElement('button');
    node.className = 'db-tree-row'; node.style.paddingLeft = 6 + depth * 15 + 'px';
    const expanded = online && !!branch && !collapsed.has(branch);
    node.innerHTML = (branch ? icon(expanded ? 'chevron-down' : 'chevron-right') : '') + icon(glyph) + esc(label);
    node.title = label; node.onclick = () => { if (node.isConnected && !locked() && !modal.open) click(); };
    if (branch) node.setAttribute('aria-expanded',String(expanded));
    root.append(node); return node;
  }
  function toggle(key: string) { if (!collapsed.delete(key)) collapsed.add(key); tree(); }
  for (const src of sources) {
    const online = src === live && connection;
    const sourceRow = row(0,src.name,'database',() => {
      if (!online) { connectSource(src); return; }
      selected = src; toggle(src.id); buttons();
    },src.id,!!online);
    sourceRow.dataset.source = src.id;
    sourceRow.classList.toggle('is-active',src === selected);
    if (!online || collapsed.has(src.id)) continue;
    const schemas = new Map<string,Map<string,Table[]>>();
    for (const object of online.tables) {
      const schema = object.schema || 'main';
      if ((kind && kind !== object.kind) || !(schema + '.' + object.name).toLowerCase().includes(search)) continue;
      if (!schemas.has(schema)) schemas.set(schema,new Map());
      const groups = schemas.get(schema)!;
      if (!groups.has(object.kind)) groups.set(object.kind,[]);
      groups.get(object.kind)!.push(object);
    }
    for (const [schema,groups] of schemas) {
      const id = JSON.stringify([src.id,schema]);
      row(1,schema,'schema',() => {
        selectedSchema = collapsed.has(id) ? schema : undefined;
        toggle(id);
      },id);
      if (collapsed.has(id)) continue;
      for (const [type,list] of groups) {
        const key = JSON.stringify([src.id,schema,type]);
        row(2,type + 's (' + list.length + ')','folder',() => toggle(key),key);
        if (collapsed.has(key)) continue;
        for (const obj of list) {
          const item = row(3,obj.name,type === 'table' || type === 'view' ? type : 'sql',() => inspect(obj));
          item.dataset.key = obj.key ?? obj.name;
          item.dataset.source = src.id;
        }
      }
    }
  }
}
const searchField = get('tableSearch');
let composing = false;
searchField.addEventListener('compositionstart', () => { composing = true; });
searchField.addEventListener('compositionend', () => { composing = false; tree(); });
searchField.oninput = () => { if (!composing) tree(); };
get('kind').onchange = tree;
// 행이 다시 만들어지기 전에 고정된 검색창으로 포커스를 넘겨 이후 편집은 브라우저가 처리한다.
get('tables').onkeydown = e => {
  if (!(e.target instanceof HTMLElement) || !e.target.matches('button.db-tree-row') ||
      e.defaultPrevented || e.ctrlKey || e.altKey || e.metaKey || e.isComposing) return;
  if (e.key === 'Process' || e.keyCode === 229) { searchField.focus(); return; }
  if (e.key === ' ' || Array.from(e.key).length !== 1) return;
  e.preventDefault();
  searchField.focus({preventScroll:true});
  searchField.setRangeText(e.key,searchField.selectionStart!,searchField.selectionEnd!,'end');
  searchField.dispatchEvent(new Event('input',{bubbles:true}));
};
get('refresh').onclick = () => void job(async current => {
  const conn = connection; if (!conn) return;
  const info = await orca.plugin.request('database.refresh',{connectionId:conn.id},timeout);
  if (current() && conn === connection) { connection = info; tree(); status('객체 목록을 갱신했습니다.'); }
});
function inspect(obj: Table) {
  void job(async current => {
    const conn = connection; if (!conn) return;
    const key = obj.key ?? obj.name;
    const ddl = await orca.plugin.request('database.describe',{connectionId:conn.id,key},timeout);
    if (!current() || conn !== connection) return;
    selectedSchema = obj.schema;
    if (!['table','view'].includes(obj.kind)) { openPage(obj.name,'',undefined,ddl); return; }
    const found = pages.find(p => p.source === live && p.table && (p.table.key ?? p.table.name) === key);
    const preview = obj.previewSql ?? 'SELECT * FROM "' + obj.name.replaceAll('"','""') + '" LIMIT 500;';
    if (found) { active = found; found.ddl = ddl; found.sql = preview; display(); }
    else openPage(obj.name,preview,obj,ddl);
    const page = active!;
    const sql = tableSql(preview,page.where,page.order);
    const result = await query({connectionId:conn.id,sql},current);
    if (current() && page === active && conn === connection) show(page,result,sql);
  });
}

let width: number | undefined;
function resize(n?: number) {
  if (n !== undefined) width = Math.min(Math.max(180,n),Math.max(180,innerWidth - 200));
  const style = get('app').style;
  if (get('sidebar').hidden) style.setProperty('--db-explorer-width','40px');
  else if (width === undefined) style.removeProperty('--db-explorer-width');
  else style.setProperty('--db-explorer-width',width + 'px');
  get('split').setAttribute('aria-valuenow',String(get('split').offsetLeft));
}
get('collapse').onclick = get('toggleExplorer').onclick = () => {
  get('sidebar').hidden = !get('sidebar').hidden; resize();
};
get('split').onpointerdown = e => { get('split').setPointerCapture(e.pointerId); };
get('split').onpointermove = e => {
  if (get('split').hasPointerCapture(e.pointerId)) { get('sidebar').hidden = false; resize(e.clientX); }
};
get('split').onkeydown = e => { if (['ArrowLeft','ArrowRight'].includes(e.key)) resize(get('split').offsetLeft + (e.key === 'ArrowLeft' ? -16 : 16)); };
window.addEventListener('resize',() => resize());
resize();

let draft: Profile | undefined;
let revision = 0;
const databaseList = document.getElementById('databaseList') as HTMLSelectElement;
function syncDatabase() {
  databaseList.value = get('database').value;
  if (databaseList.selectedIndex < 0) databaseList.selectedIndex = 0;
}
function listDatabases(names: string[] = [], prompt = '연결 테스트 후 선택') {
  databaseList.replaceChildren(new Option(prompt, ''), ...names.map(name => new Option(name, name)));
  databaseList.disabled = !names.length;
  syncDatabase();
}
databaseList.onchange = () => {
  get('database').value = databaseList.value;
  get('database').dispatchEvent(new Event('input', { bubbles:true }));
};
function profiles() {
  get('profiles').replaceChildren();
  for (const item of sources) {
    const b = document.createElement('button'); b.type = 'button';
    b.className = 'db-tree-row' + (item === draft ? ' is-active' : '');
    b.dataset.source = item.id;
    b.innerHTML = icon('database') + esc(item.name);
    b.onclick = () => { if (!locked()) edit(item); };
    get('profiles').append(b);
  }
}
function security(show: boolean) {
  get('basic').hidden = show; get('security').hidden = !show;
  get('general').classList.toggle('is-active',!show); get('ssl').classList.toggle('is-active',show);
}
get('general').onclick = () => security(false);
get('ssl').onclick = () => security(true);
function updateSecurity() {
  const tls = get('tls').checked;
  const verify = get('verifyCertificate').checked;
  get('verifyCertificate').disabled = !tls;
  get('ca').disabled = !tls || !verify;
  const warning = get('tlsWarning');
  warning.hidden = get('engine').value === 'sqlite' || (tls && verify);
  warning.textContent = warning.hidden ? '' : tls
    ? '서버 신원을 확인할 수 없어 중간자 공격 위험이 있습니다. SSL / TLS에서 서버 인증서 검증을 켜는 것을 권장합니다.'
    : 'TLS가 꺼져 있어 연결이 암호화되지 않습니다. 계정 정보와 데이터가 노출될 수 있습니다.';
}
get('tls').onchange = get('verifyCertificate').onchange = () => {
  updateSecurity();
  if (draft) forgetSource(draft);
  get('notice').textContent = '변경한 TLS 설정은 다시 연결해야 적용됩니다.';
};
function updateUrl() {
  get('url').setCustomValidity('');
  const host = get('host').value.trim();
  const engine = get('engine').value;
  get('url').value = host ? (engine === 'postgres' ? 'postgresql' : engine) + '://' + (host.includes(':') ? '[' + host + ']' : host) + ':' + get('port').value + '/' + encodeURIComponent(get('database').value) : '';
}
function mode() {
  const local = get('engine').value === 'sqlite';
  get('connectSaveHint').textContent = local ? '연결 성공 시 설정을 저장합니다.' :
    '연결 성공 시 설정과 입력한 비밀번호를 저장합니다. 비밀번호는 보안 저장소에 보관합니다.';
  get('local').hidden = !local; get('remote').hidden = get('ssl').hidden = local;
  get('port').disabled = local;
  security(false); updateSecurity(); updateUrl();
}
function edit(item?: Profile, copy = false) {
  if (locked()) return;
  draft = copy ? undefined : item;
  if (draft) selected = draft;
  revision++; listDatabases();
  const remote = item?.remote;
  get('sourceName').value = item ? item.name + (copy ? ' 복사본' : '') : '';
  get('engine').value = remote?.engine ?? (item ? 'sqlite' : 'postgres');
  get('port').value = String(remote?.port ?? 5432);
  get('path').value = item?.path ?? '';
  for (const key of ['host','database','user'] as const) get(key).value = remote?.[key] ?? '';
  get('ca').value = copy ? '' : remote?.ca ?? '';
  get('tls').checked = remote?.tls ?? true;
  get('verifyCertificate').checked = remote ? remote.verifyCertificate ?? true : false;
  get('readOnly').checked = item?.readOnly !== false;
  get('password').value = ''; get('notice').textContent = '';
  mode(); profiles(); buttons(); passwordState();
  if (!modal.open) modal.showModal();
}
get('create').onclick = get('newProfile').onclick = () => edit();
get('duplicateProfile').onclick = () => { if (draft) edit(draft,true); };
get('editSource').onclick = () => edit(selected);
// 확인창을 연 당시의 항목만 삭제한다. 같은 UUID로 갱신된 다른 설정도 거부한다.
let deletion: { target: Profile; revision: number } | undefined;
function cancelDelete() {
  deletion = undefined;
  deleteDialog.close();
  get('deleteTarget').textContent = '';
}
get('removeProfile').onclick = () => {
  if (!modal.open || deleteDialog.open || locked() || !draft || !sources.includes(draft)) return;
  deletion = {target:draft,revision};
  get('deleteTarget').textContent = draft.name;
  deleteDialog.showModal();
  get('cancelDelete').focus();
};
deleteDialog.oncancel = e => { e.preventDefault(); cancelDelete(); };
get('closeDelete').onclick = get('cancelDelete').onclick = cancelDelete;
get('confirmDelete').onclick = () => {
  const request = deletion;
  if (!deleteDialog.open || !request) return;
  cancelDelete();
  if (!modal.open || locked() || revision !== request.revision || request.target !== draft || !sources.includes(request.target)) {
    status('삭제 대상이 변경되어 취소했습니다. 목록에서 다시 선택하세요.',true);
    return;
  }
  void storeProfile(request.target);
};
get('saveSource').onclick = () => void storeProfile();
get('forgetPassword').onclick = () => void storeProfile(undefined,true);
get('reconnect').onclick = () => {
  if (active && !valid()) connectSource(active.source);
};
get('engine').onchange = () => { get('port').value = get('engine').value === 'postgres' ? '5432' : '3306'; mode(); passwordState(); };
get('readOnly').onchange = () => {
  if (draft) forgetSource(draft);
  get('notice').textContent = '변경한 권한은 확인 및 연결을 눌러 다시 연결해야 적용됩니다.';
};
get('connect').oninput = e => {
  revision++;
  if (gate.busy) status('설정이 변경되어 이전 테스트 결과를 사용하지 않습니다.');
  if (draft) forgetSource(draft);
  get('notice').textContent = '';
  const id = (e.target as HTMLElement).id;
  // 입력한 교체 비밀번호도 다른 서버나 저장된 소스의 변경된 대상으로 넘기지 않는다.
  if (get('password').value && (['engine','host','port','user','url'].includes(id) ||
      (draft && saved.has(draft.id) && !['password','sourceName'].includes(id)))) {
    get('password').value = '';
    get('notice').textContent = '접속 대상이 변경되어 입력한 비밀번호를 지웠습니다.';
  }
  if (!['sourceName','database','databaseList','readOnly'].includes(id)) listDatabases();
  if (id === 'database') syncDatabase();
  if (['host','port','database'].includes(id)) updateUrl();
  if (id === 'url') {
    get('url').setCustomValidity('');
    const match = /^(postgresql|postgres|mysql|mariadb):\/\/(\[[a-f0-9:]+\]|[\w.-]+)(?::(\d+))?(?:\/([^/?#]*))?$/i.exec(get('url').value.trim());
    try {
      if (!match) throw Error();
      const driver = match[1].toLowerCase().replace('postgresql','postgres');
      const database = decodeURIComponent(match[4] ?? '');
      if (/[\r\n\0]/.test(database)) throw Error();
      get('engine').value = driver; get('host').value = match[2].replace(/^\[|\]$/g,'');
      get('port').value = match[3] || (driver === 'postgres' ? '5432' : '3306');
      get('database').value = database;
    } catch {
      if (/[@?#]/.test(get('url').value)) get('url').value = '';
      get('url').setCustomValidity('올바른 DB URL을 입력하세요.');
      get('notice').textContent = 'URL에 사용자 정보 없이 DB종류://호스트:포트 또는 /DB 경로를 입력하세요.';
    }
  }
  passwordState();
};
function readProfile(): Profile {
  if (draft && !sources.includes(draft)) throw Error('다른 패널에서 설정이 변경됐습니다. 목록에서 다시 선택하거나 복제하세요.');
  const engine = get('engine').value;
  const path = engine === 'sqlite' ? get('path').value.trim() : '';
  if (engine === 'sqlite' && !path) throw Error('SQLite 파일의 절대 경로를 입력하세요.');
  if (engine !== 'sqlite' && !get('url').validity.valid) throw Error('URL 형식을 확인하세요. 사용자 정보와 옵션은 입력할 수 없습니다.');
  const database = get('database').value.trim() ? get('database').value : '';
  const tls = get('tls').checked;
  const verifyCertificate = get('verifyCertificate').checked;
  const ca = tls && verifyCertificate ? get('ca').value.trim() : '';
  const remote = engine === 'sqlite' ? undefined : {
    engine:engine as RemoteConnection['engine'],host:get('host').value.trim(),port:Number(get('port').value),
    ...(database ? {database} : {}),user:get('user').value,tls,verifyCertificate,...(ca ? {ca} : {})
  };
  if (remote) {
    if (!/^[a-zA-Z0-9.:_-]{1,253}$/.test(remote.host)) throw Error('호스트 이름 또는 IP 주소를 입력하세요.');
    if (!Number.isInteger(remote.port) || remote.port < 1 || remote.port > 65535) throw Error('포트는 1~65535 사이의 정수여야 합니다.');
    if (!remote.user.trim() || remote.user.length > 128 || remote.user.includes('\0')) throw Error('사용자 이름을 1~128자로 입력하세요.');
    if (database.length > 128 || database.includes('\0')) throw Error('데이터베이스 이름을 확인하세요. 최대 128자입니다.');
    if (/^[●•]+$/.test(get('password').value)) throw Error('비밀번호 표시 기호 대신 실제 비밀번호를 입력하거나 빈칸으로 두세요.');
    if (get('password').value.length > 4096 || get('password').value.includes('\0')) throw Error('비밀번호를 확인하세요. 최대 4096자입니다.');
    if (ca.length > 64000 || ca.includes('\0')) throw Error('CA 인증서를 확인하세요. 최대 64000자입니다.');
  }
  const name = get('sourceName').value.trim() || (remote ? (database || engine) + '@' + remote.host : path.split(/[\\/]/).pop()!);
  const readOnly = get('readOnly').checked;
  if (draft && draft.name === name && draft.path === path && draft.readOnly === readOnly && JSON.stringify(draft.remote) === JSON.stringify(remote)) return draft;
  return { id:draft?.id ?? crypto.randomUUID(),name,path,remote,readOnly };
}
function apply(profile: Profile) {
  if (draft && draft !== profile) {
    // 설정이 바뀐 대상에 이전 탭을 자동으로 재지정하지 않는다.
    const index = sources.indexOf(draft);
    if (index < 0) throw Error('삭제된 설정입니다. 새 데이터 소스를 추가하세요.');
    forgetSource(draft);
    sources.splice(index,1,profile);
  } else if (!draft) sources.push(profile);
  selected = draft = profile;
  profiles(); tree(); buttons();
}

let saved = new Map<string, Source>();
const unverified = new Set<string>();
let loadVersion = 0;
let storageRevision = 0;
let refreshPending = false;
function mergeProfiles(rows: Source[], written?: Profile) {
  // 실패한 쓰기 직후 늦게 도착한 알림에서 읽기 불능을 삭제로 오인하지 않는다.
  const ids = new Set(rows.map(s => s.id));
  for (const id of ids) unverified.delete(id);
  if (unverified.size) {
    const empty = !ids.size;
    for (const [id,prior] of saved) {
      if (empty || unverified.has(id)) { rows.push(prior); ids.add(id); }
    }
  }
  const previous = new Map(sources.map(p => [p.id,p]));
  const next = rows.map(row => {
    if (written?.id === row.id && sameSettings(row,sourceOf(written))) return written;
    const old = saved.get(row.id), item = previous.get(row.id);
    return old && item && same(old,row) ? item : restore(row);
  });
  // 아직 저장하지 않은 패널 전용 설정은 다른 패널의 저장 이벤트와 분리한다.
  const temporary = sources.filter(p => !saved.has(p.id) && !ids.has(p.id));
  sources.splice(0,sources.length,...next,...temporary);
  for (const item of previous.values()) if (!sources.includes(item)) forgetSource(item);
  saved = new Map(rows.map(row => [row.id,row]));
  if (written && sources.includes(written)) draft = selected = written;
  if (selected && !sources.includes(selected)) selected = undefined;
  if (modal.open && draft && !sources.includes(draft)) {
    revision++;
    passwordState();
    status('다른 패널에서 설정이 변경됐습니다. 입력은 유지했습니다. 목록에서 다시 선택하거나 복제하세요.',true);
  }
  tree(); profiles(); buttons();
}
let profileReadFailed = false;
async function loadProfiles() {
  if (storing) { refreshPending = true; return; }
  // 외부 변경 통지와 목록 재조회 사이에 이전 설정으로 연결하지 않는다.
  loading = true;
  buttons();
  const version = ++loadVersion;
  const result = await list();
  if (version !== loadVersion) return;
  loading = false;
  profileReadFailed = !result.ok;
  if (result.ok) mergeProfiles(result.sources);
  else { buttons(); status('저장한 데이터 소스를 불러오지 못했습니다. 저장소 접근 권한을 확인하세요.',true); }
}
const caAdvice = '저장할 때 사용한 동일한 CA 인증서를 SSL / TLS 탭에 다시 입력하세요. 기존 비밀번호는 유지됩니다.';
const rejectedRefs = new Map<string,string>();
let passwordVersion = 0;
function needsCa(row: Source, profile: Profile) {
  return row.driver !== 'sqlite' && !!row.credentialCaHash && sameSettings({...row,name:profile.name},sourceOf(profile));
}
async function passwordState() {
  const version = ++passwordVersion;
  const field = get('password'), hint = get('passwordState');
  field.placeholder = '';
  const row = draft && sources.includes(draft) && saved.get(draft.id);
  const linked = row && row.driver !== 'sqlite' && row.credentialRef;
  get('forgetPassword').hidden = !linked;
  hint.textContent = '저장 또는 확인 및 연결 성공 시 입력한 비밀번호를 보안 저장소에 보관합니다. 적용과 연결 테스트로는 저장되지 않습니다.';
  if (!linked) return;
  if (field.value) { hint.textContent = '저장 또는 확인 및 연결 성공 시 기존 비밀번호를 교체합니다. 비워 두면 기존 비밀번호를 유지합니다.'; return; }
  const rejected = rejectedRefs.get(linked);
  if (rejected) { hint.textContent = connectionAdvice(rejected); return; }
  if (unverified.has(row.id)) { hint.textContent = '저장 상태를 확인하지 못했습니다. 설정을 다시 확인하세요.'; return; }
  hint.textContent = '저장한 접속 대상과 설정이 다릅니다. 기존 비밀번호를 사용하지 않습니다.';
  try {
    const profile = readProfile();
    const match = await matchingRef(profile,row);
    // 늦게 끝난 CA 비교가 다른 소스나 새 입력의 표시를 바꾸지 않게 한다.
    if (version !== passwordVersion || field.value) return;
    if (!match) { if (needsCa(row,profile)) hint.textContent = caAdvice; return; }
    field.placeholder = '●●●●●●';
    hint.textContent = '저장된 비밀번호를 사용합니다. 다시 입력할 필요가 없습니다.';
  } catch { /* 입력 중이거나 비교할 수 없으면 저장 표시를 생략한다. */ }
}
async function revokeRef(sourceId: string, credentialRef: string) {
  try {
    const result = await orca.plugin.request('database.removeCredential',{sourceId,credentialRef},timeout);
    return result?.ok === true || (result?.ok === false && result.code === 'CREDENTIAL_NOT_FOUND');
  } catch { return false; }
}
type ConnectedSave = { profile: Profile; info: ConnectionInfo; proof?: PersistCredentialInput };
async function storeProfile(remove?: Profile, forget = false, connected?: ConnectedSave) {
  if (!connected && locked()) return;
  let profile: Profile;
  try { profile = connected?.profile ?? remove ?? (forget && draft ? draft : readProfile()); }
  catch (error) { status(error instanceof Error ? error.message : '입력한 설정을 확인하세요.',true); return; }
  if (remove && !sources.includes(remove)) { status('목록에서 삭제할 설정을 다시 선택하세요.',true); return; }
  const before = saved.get(profile.id);
  const oldRef = before && before.driver !== 'sqlite' ? before.credentialRef : undefined;
  if (forget && (!oldRef || !sources.includes(profile))) return;
  const proof = connected?.proof;
  const submitted = revision;
  let discarded = false;
  const current = () => {
    if (submitted !== revision) return false;
    if (!connected) return modal.open;
    if (connection !== connected.info || profile !== live || !sources.includes(profile)) return false;
    const ticket = logins.prepare(profile,true);
    return !proof || discarded || (ticket?.documentId === proof.documentId && ticket.sourceId === proof.sourceId &&
      ticket.generation === proof.generation && ticket.handle === proof.handle);
  };
  const report = (message: string, error = true) => status((connected ? '연결 성공 · ' : '') + message,error);
  if ((connected && (!orca.storage || profileReadFailed)) || unverified.has(profile.id)) {
    report('저장 실패 · 저장소 상태를 확인한 후 다시 저장하세요.');
    return;
  }
  if (connected && before && !proof && sameSettings(before,sourceOf(profile))) return;
  if (oldRef && !profile.remote && !remove && !forget) {
    report('저장 실패 · 기존 비밀번호를 먼저 명시적으로 삭제하세요.');
    return;
  }
  const fields = Array.from(modal.querySelectorAll<HTMLInputElement>('input:enabled,select:enabled,textarea:enabled'));
  fields.forEach(field => field.disabled = true);
  storing = true; loadVersion++; buttons();
  const action = remove || forget ? '삭제' : '저장';
  let removed = false, cleanupPending = false;
  let newRef: string | undefined, revoked = false, revokeFailed = false;
  const commit = async (lock?: Lock | null) => {
    if (!current()) return;
    const exclusive = lock?.mode === 'exclusive' && lock.name === prefix + profile.id;
    if (!exclusive && (remove || forget)) {
      report('삭제 실패 · 저장 잠금을 확인할 수 없어 기존 설정과 비밀번호를 유지합니다.');
      return;
    }
    if (!remove || before) {
      let staged;
      const row = remove ? undefined : sourceOf(forget && before ? restore(before) : profile);
      if (!forget && row && row.driver !== 'sqlite' && profile.remote) {
        const password = connected ? '' : get('password').value;
        const hash = await caHash(profile);
        if (!current()) return;
        if (proof || password) {
          if (await sourceConflict(profile.id,before) || !current()) {
            report('저장 실패 · 설정이 변경됐습니다. 목록에서 다시 선택하세요.');
            return;
          }
          // 신규 발급 전 구참조를 기록해 두면 교체 도중 중단돼도 명시적 후속 작업으로 복구할 수 있다.
          if (before && oldRef) {
            try { staged = await trackPrevious(before); }
            catch { report('저장 실패 · 이전 비밀번호의 정리 기록을 확인하지 못해 기존 설정을 유지합니다.'); return; }
            if (await sourceConflict(profile.id,before) || !current()) {
              report('저장 실패 · 설정이 변경됐습니다. 목록에서 다시 선택하세요.');
              return;
            }
          }
          const response = proof ? await orca.plugin.request('database.persistCredential',proof,timeout) :
            await orca.plugin.request('database.saveCredential',{
            sourceId:profile.id,remote:{...profile.remote,password},readOnly:profile.readOnly
          },timeout);
          if (response?.ok !== true || !validRef(response.credentialRef) || response.credentialRef === oldRef) {
            report('저장 실패 · ' + connectionAdvice(response?.ok === false ? response.code : 'CREDENTIAL_STORAGE'));
            return;
          }
          newRef = row.credentialRef = response.credentialRef;
        } else if (oldRef) {
          const rejected = rejectedRefs.get(oldRef);
          if (rejected || !await matchingRef(profile,before)) {
            report('저장 실패 · ' + (rejected ? connectionAdvice(rejected) : before && needsCa(before,profile) ? caAdvice :
              '대상이 변경되었습니다. 새 비밀번호를 입력하거나 저장 비밀번호를 먼저 삭제하세요.'),true);
            return;
          }
          row.credentialRef = oldRef;
        }
        if (hash && row.credentialRef) row.credentialCaHash = hash;
      }
      const expected = new Map(saved);
      if (row) expected.set(profile.id,row);
      else expected.delete(profile.id);
      const result = await change(profile.id,before,row,oldRef && (forget || remove) ? async () => {
        revoked = await revokeRef(profile.id,oldRef);
        if (!revoked) { revokeFailed = true; throw Error(); }
        forgetSource(profile);
      } : undefined,current);
      if (!result.ok) {
        if (result.uncertain) {
          newRef = undefined;
          unverified.add(profile.id);
          report('저장 결과를 확인할 수 없습니다. 다시 확인하기 전까지 비밀번호를 삭제하지 않습니다.');
          return;
        }
        if (before && result.code === 'STORAGE_ERROR' && revoked) unverified.add(profile.id);
        if (revoked && oldRef) rejectedRefs.set(oldRef,'CREDENTIAL_NOT_FOUND');
        passwordState();
        const reason = result.code === 'INVALID_SOURCE' ? '설정과 파일 경로를 확인하세요.' :
          result.code === 'STORAGE_ERROR' ? '로컬 저장소 접근 권한을 확인하세요.' :
          '다른 패널에서 설정이 변경됐습니다. 목록에서 다시 선택하세요.';
        report(action + ' 실패 · ' + (revokeFailed ? '보안 저장소에서 비밀번호를 삭제하지 못했습니다.' :
          revoked ? '비밀번호는 삭제했지만 설정을 갱신하지 못했습니다. ' + reason : reason),true);
        return;
      }
      const issued = newRef;
      newRef = undefined;
      if (!current()) return;
      if (remove || forget || (issued && !connected)) forgetSource(profile);
      profileReadFailed = false;
      unverified.delete(profile.id);
      if (remove && draft === remove) draft = undefined;
      mergeProfiles(result.sources,remove ? undefined : profile);
      get('password').value = '';
      passwordState();
      if (proof && issued) {
        // 활성 연결은 유지하고, 확인된 저장 참조로 전환한 뒤 한시 핸들만 폐기한다.
        const result = await orca.plugin.request('database.discardTemporaryHandle',{...proof,credentialRef:issued},timeout).catch(() => null);
        const valid = current();
        logins.discard(profile);
        if (result?.ok !== true || !valid) {
          report('설정을 저장했지만 한시 인증 정리를 확인하지 못했습니다.');
          return;
        }
        discarded = true;
      }
      if (before && (issued || remove || forget)) {
        const checked = storageRevision;
        cleanupPending = !exclusive || !await cleanPrevious(profile.id,expected,() => checked === storageRevision && current(),staged);
      }
    } else {
      sources.splice(sources.indexOf(remove),1);
      forgetSource(remove);
    }
    if (remove) {
      removed = true;
      if (selected === remove) selected = undefined;
      if (draft === remove) draft = undefined;
      for (const page of pages.filter(p => p.source === remove)) pages.splice(pages.indexOf(page),1);
      if (active?.source === remove) active = pages.at(-1);
      tree(); display();
    } else if (!sources.includes(profile)) {
      status('저장 결과를 확인할 수 없습니다. 목록에서 설정을 확인하세요.',true); return;
    }
    return true;
  };
  try {
    const done = navigator.locks ? await navigator.locks.request(prefix + profile.id,commit) : await commit();
    if (!done) return;
  } catch { report(action + ' 실패 · 보안 저장소와 로컬 저장소 권한을 확인하세요.'); return; }
  finally {
    if (newRef && !await revokeRef(profile.id,newRef)) report('저장 실패 · 새 비밀번호 정리 실패. 보안 저장소 권한을 확인하세요.');
    fields.forEach(field => field.disabled = false);
    storing = false; buttons();
    if (refreshPending) { refreshPending = false; void loadProfiles(); }
    if (modal.open) get('notice').scrollIntoView({block:'nearest'});
  }
  if (removed && modal.open) edit();
  if (cleanupPending) {
    report(action + ' 완료 · 이전 비밀번호 정리를 확인하지 못했습니다. 정리 기록은 유지합니다.');
    return;
  }
  report(removed ? '데이터 소스를 삭제했습니다.' : forget ? '저장 비밀번호를 삭제했습니다.' :
    proof ? '설정과 비밀번호를 저장했습니다.' : '이 기기에 설정을 저장했습니다. CA 인증서는 저장하지 않습니다.',false);
}
function activate(profile: Profile, info: ConnectionInfo) {
  selectedSchema = undefined;
  live = selected = profile; connection = info;
  collapsed.delete(profile.id);
  if (active?.source !== profile) active = pages.filter(page => page.source === profile).at(-1);
  tree();
  if (active?.source === profile) display();
  else openPage('콘솔','SELECT 1;');
  status('연결됨 · ' + info.label + ' · ' + access());
}
// 서버 원문과 알 수 없는 코드는 표시하지 않는다.
function connectionAdvice(code: unknown, stage?: unknown): string {
  switch (code) {
    case 'CREDENTIAL_INVALID': return '저장 비밀번호의 대상이 일치하지 않습니다. 설정과 CA를 확인하거나 비밀번호를 다시 입력하세요.';
    case 'CREDENTIAL_NOT_FOUND': return '저장 비밀번호가 없습니다. 비밀번호를 다시 입력하고 저장하세요.';
    case 'CREDENTIAL_STORAGE': return '보안 저장소를 사용할 수 없습니다. 플러그인 권한을 확인하세요.';
    case 'DRIVER_LOAD': return '드라이버 로드 실패. 플러그인에 해당 DB 드라이버가 설치되어 있는지 확인하세요.';
    case 'DNS': return 'DNS 이름 확인 실패. 호스트 이름과 DNS 설정을 확인하세요.';
    case 'NETWORK': return '네트워크 연결 실패. 서버 실행 상태와 포트, 방화벽 및 VPN 설정을 확인하세요.';
    case 'TIMEOUT': return '연결 시간 초과. 서버 응답 상태와 네트워크 경로를 확인한 후 다시 시도하세요.';
    case 'TLS': return 'TLS 연결 실패. 서버의 TLS 지원과 인증서의 호스트 이름, 유효기간 및 신뢰할 수 있는 CA를 확인하세요.';
    case 'AUTH_DENIED': return '인증 거부. 계정 상태와 인증 방식, 접속 허용 위치를 확인하세요.';
    case 'DB_PERMISSION': return '데이터베이스 접근 권한 부족. 선택한 데이터베이스에 대한 계정 권한을 관리자에게 확인하세요.';
    case 'DB_NOT_FOUND': return '데이터베이스를 찾을 수 없음. 데이터베이스 이름을 확인하거나 직접 지정하세요.';
    case 'SCHEMA_LIMIT': return '스키마 조회 한도 초과. 객체 수 또는 응답 용량이 한도를 넘었습니다. 관리자에게 조회 대상 범위를 줄일 수 있는지 확인하세요.';
    case 'SCHEMA_QUERY': return '스키마 조회 SQL 오류. 서버 버전과 SQL 구문 호환성, 문자 정렬 규칙을 관리자와 확인하세요.';
    case 'CONNECTION_LIMIT': return '연결 한도 초과. 사용하지 않는 연결을 닫고 관리자에게 서버의 연결 한도를 확인하세요.';
    case 'HOST_BLOCKED': return '호스트 차단. 반복 접속을 중단하고 관리자에게 차단 원인과 해제 절차를 확인하세요.';
    case 'HOST_NOT_ALLOWED': return '호스트 접속 허용 거부. 관리자에게 현재 접속 위치에 대한 계정의 허용 범위를 확인하세요.';
    case 'CHILD_EXIT': return '자식 프로세스 비정상 종료. 플러그인 실행 환경과 사용 가능한 메모리를 확인하세요.';
    case 'INVALID_RESPONSE': return '비정상 응답. 플러그인과 드라이버 버전이 호환되는지 확인하세요.';
  }
  const step = code !== 'UNKNOWN' ? '' :
    stage === 'DRIVER_LOAD' ? '드라이버 로드 단계' :
    stage === 'CONNECT' ? '서버 연결 단계' :
    stage === 'SCHEMA' ? '스키마 조회 단계' :
    stage === 'CHILD_PROCESS' ? '자식 프로세스 단계' : '';
  return '원인 미확인' + (step ? ' (' + step + ')' : '') + '. 연결 설정과 서버 상태를 확인한 후 다시 시도하세요.';
}
function validTable(value: unknown): value is Table {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const table = value as Record<string, unknown>;
  return typeof table.name === 'string' && !!table.name && typeof table.kind === 'string' && !!table.kind &&
    typeof table.ddl === 'string' && Object.keys(table).every(key =>
      ['name','kind','ddl','key','schema','previewSql'].includes(key) && typeof table[key] === 'string');
}
function validConnection(info: ConnectionInfo): boolean {
  return !!info && typeof info === 'object' && !Array.isArray(info) &&
    Object.keys(info).every(key => ['id','label','demo','tables'].includes(key)) &&
    typeof info.id === 'string' && !!info.id.trim() && typeof info.label === 'string' && !!info.label.trim() &&
    typeof info.demo === 'boolean' && Array.isArray(info.tables) && Array.from(info.tables).every(validTable);
}
// 탐색기는 폼의 임시 입력을 읽지 않고 선택한 소스의 연결만 전환한다.
function connectSource(source: Profile) {
  if (locked() || modal.open || !sources.includes(source)) return;
  selected = source;
  get('write').checked = false;
  tree();
  submit('connect',source);
}
function submit(action: 'test' | 'apply' | 'connect', direct?: Profile) {
  void job(async current => {
    const profile = direct ?? readProfile();
    if (action === 'apply') {
      apply(profile); passwordState(); status('현재 패널에만 적용했습니다. 저장된 설정과 비밀번호는 변경되지 않습니다. 권한 변경은 다시 연결해야 반영됩니다.'); return;
    }
    // Orca의 JsonValue에는 undefined가 허용되지 않으므로 선택 필드는 값이 있을 때만 보낸다.
    const input: ConnectionInput = { path:profile.path, readOnly:profile.readOnly !== false,
      ...(profile.remote ? {remote:{...profile.remote,password:direct ? '' : get('password').value}} : {}) };
    const submitted = revision;
    const version = loadVersion;
    const fresh = () => current() && submitted === revision && version === loadVersion && (direct
      ? selected === direct && sources.includes(direct) && !modal.open : modal.open);
    const fail = (reason: string) => status((action === 'test' ? '연결 테스트 실패 · ' : '실제 연결 실패 · ') + reason +
      (direct ? ' 데이터 소스 관리에서 설정을 확인하세요.' : ''), true);
    const failedResponse = (code: unknown, stage?: unknown) => {
      if (input.credentialRef && (code === 'CREDENTIAL_NOT_FOUND' || code === 'CREDENTIAL_INVALID' || code === 'CREDENTIAL_STORAGE')) {
        rejectedRefs.set(input.credentialRef,code);
        if (!direct) passwordState();
      }
      fail(connectionAdvice(code,stage));
    };
    const fields = direct || action === 'test' ? [] : Array.from(modal.querySelectorAll<HTMLInputElement>('input:enabled,select:enabled,textarea:enabled'));
    let original: ConnectionInfo | undefined;
    fields.forEach(f => f.disabled = true);
    try {
      const row = saved.get(profile.id);
      if (direct) {
        if (row && profileReadFailed) return fail('저장한 설정을 확인할 수 없습니다.');
        if (unverified.has(profile.id) || (row && !sameSettings(row,sourceOf(profile)))) return fail('저장한 설정과 일치하지 않습니다.');
        if (!input.remote && !profile.path.trim()) return fail('SQLite 파일 경로가 필요합니다.');
      }
      if (input.remote && !input.remote.password && row && row.driver !== 'sqlite' && row.credentialRef) {
        const credentialRef = await matchingRef(profile,row);
        if (!fresh()) return;
        if (!credentialRef) return fail(needsCa(row,profile) ? caAdvice : connectionAdvice('CREDENTIAL_INVALID'));
        if (unverified.has(profile.id)) return fail(connectionAdvice('CREDENTIAL_STORAGE'));
        const rejected = rejectedRefs.get(credentialRef);
        if (rejected && rejected !== 'CREDENTIAL_STORAGE') return fail(connectionAdvice(rejected));
        input.sourceId = profile.id;
        input.credentialRef = credentialRef;
      }
      if (action === 'test') {
        listDatabases();
        status('연결 테스트 중…');
        const response = await orca.plugin.request('database.testConnection',input,timeout);
        if (!fresh()) return;
        if (response?.ok === false) return failedResponse(response.code, response.stage);
        if (response?.ok !== true || Array.isArray(response)) return fail(connectionAdvice('INVALID_RESPONSE'));
        if (input.credentialRef && rejectedRefs.delete(input.credentialRef)) passwordState();
        const success = '연결 테스트 성공 · 실제 연결은 확인 및 연결을 누르세요.';
        if (!profile.remote) {
          if (Object.keys(response).length !== 1) return fail(connectionAdvice('INVALID_RESPONSE'));
          status(success); return;
        }
        if (!Object.keys(response).every(key => ['ok','databases','databaseListUnavailable'].includes(key)) ||
            !Array.isArray(response.databases) || !Array.from(response.databases).every(name => typeof name === 'string') ||
            ('databaseListUnavailable' in response && typeof response.databaseListUnavailable !== 'boolean')) {
          return fail(connectionAdvice('INVALID_RESPONSE'));
        }
        if (response.databaseListUnavailable) {
          listDatabases([], '목록 조회 실패');
          status(success + ' 데이터베이스 목록 조회 실패. 직접 입력할 수 있습니다.');
        } else {
          listDatabases(response.databases, response.databases.length ? '지정 안 함' : '목록이 비어 있습니다');
          status(success + (response.databases.length ? ' 목록에서 선택하거나 직접 입력하세요.' : ' 조회된 데이터베이스가 없습니다. 직접 입력할 수 있습니다.'));
        }
      } else {
        await logins.ready(profile);
        if (!fresh()) return;
        if (input.remote && !input.credentialRef && (direct || input.remote.password)) {
          const temporary = logins.prepare(profile,!!direct);
          if (!temporary) {
            status(profile.name + ' · 데이터 소스 관리에서 비밀번호를 다시 입력하고 확인 및 연결을 누르세요. 무암호 계정만 빈칸으로 연결하세요.',true);
            return;
          }
          input.temporary = temporary;
        } else input.source = logins.scope(profile);
        get('write').checked = false;
        status('연결 중…');
        original = connection;
        switching = {source:profile};
        const info = await orca.plugin.request('database.connect',input,timeout);
        if (!fresh()) {
          forgetSource(profile);
          if (current()) fail('연결 중 설정이 변경되었습니다.');
          return;
        }
        if (info && typeof info === 'object' && 'ok' in info && info.ok === false) {
          switching = undefined;
          if (input.temporary?.handle && typeof info.code === 'string' && (info.code === 'AUTH_DENIED' || info.code.startsWith('CREDENTIAL_'))) {
            logins.discard(profile);
            return fail('한시 인증을 사용할 수 없습니다. 비밀번호를 다시 입력하고 확인 및 연결을 누르세요.');
          }
          return failedResponse(info.code, info.stage);
        }
        if (!info || typeof info !== 'object' || 'ok' in info) {
          forgetSource(profile);
          return fail(connectionAdvice('INVALID_RESPONSE'));
        }
        const {temporaryHandle,...connected} = info;
        if (!validConnection(connected) || (input.temporary
            ? !logins.freshHandle(temporaryHandle) || temporaryHandle === input.temporary.handle
            : temporaryHandle !== undefined)) {
          forgetSource(profile);
          return fail(connectionAdvice('INVALID_RESPONSE'));
        }
        if (input.credentialRef) rejectedRefs.delete(input.credentialRef);
        if (!direct) { apply(profile); modal.close(); }
        logins.activate(profile,temporaryHandle);
        activate(profile,connected);
        switching = undefined;
        if (!direct) {
          const login = input.temporary;
          const proof = login && !login.handle && temporaryHandle && input.remote?.password
            ? {connectionId:connected.id,documentId:login.documentId,sourceId:login.sourceId,generation:login.generation,handle:temporaryHandle}
            : undefined;
          get('password').value = '';
          if (input.remote) input.remote.password = '';
          await storeProfile(undefined,false,{profile,info:connected,proof});
        }
      }
    } catch {
      if (switching) forgetSource(profile);
      if (!fresh()) return;
      fail(profile.remote ? '요청 처리 실패. 플러그인 실행 상태를 확인한 후 다시 시도하세요.' :
        'SQLite 파일의 절대 경로와 파일 형식, 접근 권한을 확인하세요.');
    } finally {
      if (switching) {
        try { await switching.cleanup; } catch { invalidate(); }
        switching = undefined;
      }
      if (original && original === connection) await verifyOriginal(original);
      fields.forEach(f => f.disabled = false);
      if (!direct && action === 'connect') { get('password').value = ''; passwordState(); }
    }
  });
}
get('connect').onsubmit = e => { e.preventDefault(); submit('connect'); };
get('apply').onclick = () => submit('apply');
get('testConnection').onclick = () => submit('test');
function closeSources() {
  if (storing) return;
  revision++; listDatabases();
  if (gate.busy) void stop();
  get('password').value = ''; modal.close();
}
modal.oncancel = e => { e.preventDefault(); closeSources(); };
get('closeSources').onclick = closeSources;

async function save(name: string, data: string, mimeType: string) {
  if (orca.files?.saveAs) {
    const saved = await orca.files.saveAs({ suggestedName:name,data,mimeType });
    status(saved.status === 'saved' ? '저장되었습니다.' : '저장이 취소되었습니다.');
  } else { get('exportText').value = data; dialog('exportFallback').showModal(); }
}
get('closeExport').onclick = () => dialog('exportFallback').close();
get('export').onclick = () => void job(() => save('results.csv',gridCsv(get('grid')),'text/csv'));
get('saveSql').onclick = () => void job(() => save('query.sql',active?.sql ?? '','text/plain'));
get('loadSql').onclick = () => get('sqlFile').click();
get('sqlFile').onchange = () => void job(async current => {
  const file = get('sqlFile').files?.[0]; get('sqlFile').value = '';
  const page = active;
  if (!file || !page || page.table) return;
  if (file.size > 300000) throw Error('SQL 파일은 최대 300KB입니다.');
  const sql = await file.text();
  if (current() && page === active) { page.sql = sql; display(); }
});
// 호스트가 같은 프레임을 숨길 때 편집기와 그리드를 다시 그리지 않는다.
// 문서 수명을 넘어서는 저장이나 자동 재연결 없이 민감한 일회성 입력만 버린다.
let approvalEpoch = 0;
function clearTransientInput() {
  approvalEpoch++;
  get('write').checked = false;
  if (pending) {
    pending = undefined;
    confirmBox.close();
    buttons();
    status('탭을 벗어나 쓰기 승인이 취소되었습니다. 다시 실행해 확인하세요.');
  }
  get('confirmTarget').textContent = get('confirmSql').textContent = '';
  if (get('password').value) {
    get('password').value = '';
    passwordState();
    if (modal.open) get('notice').textContent = '탭을 벗어나 입력한 비밀번호를 지웠습니다.';
  }
}
// 부모의 display:none은 자식 문서의 visibilitychange를 발생시키지 않을 수 있다.
if (typeof IntersectionObserver !== 'undefined') {
  new IntersectionObserver(entries => {
    if (entries.some(entry => !entry.isIntersecting)) clearTransientInput();
  }).observe(document.documentElement);
}
document.addEventListener('visibilitychange', () => { if (document.hidden) clearTransientInput(); });
window.addEventListener('pagehide',() => {
  revision++;
  clearTransientInput();
  if (switching) forgetSource(switching.source);
  if (live) forgetSource(live);
  logins.clear(true);
});
display();
if (orca.storage) {
  orca.storage.onDidChange?.(({key}) => {
    if (key.startsWith(prefix)) { storageRevision++; void loadProfiles(); }
  });
  const initialized = loadProfiles();
  async function scheduled(start=false) {
    try {
      await initialized;
      if (start && await orca.storage.get(gitAttemptKey)!==null) {
        await updateGit('read');
        if (now.disabled) return;
      }
      if (await orca.storage.get(autoGitKey)===true) void updateGit('auto');
    } catch { note.textContent=notes.failed; }
  }
  void scheduled(true);
  const timer=window.setInterval(()=>void scheduled(),6*60*60*1000);
  window.addEventListener('pagehide',()=>{window.clearInterval(timer);releasePanel?.();},{once:true});
}

