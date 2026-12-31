export function tableSql(preview: string, where: string, order: string) {
  const base = preview.replace(/\s+LIMIT\s+500\s*;?\s*$/i, '');
  return [base, where.trim() && 'WHERE ' + where.trim(), order.trim() && 'ORDER BY ' + order.trim(), 'LIMIT 500;'].filter(Boolean).join('\n');
}

// 강조와 문장 경계가 같은 문자열·식별자·주석 규칙을 사용한다.
function tokens(mysql: boolean) {
  const token = /--[^\n]*|\/\*[\s\S]*?(?:\*\/|$)|'(?:''|[^'])*'|"(?:""|[^"])*"|`[^`]*`|\b(?:select|as|from|join|left|right|inner|outer|on|where|order|group|by|having|limit|offset|asc|desc|in|is|null|and|or|not|like|with|union|all|distinct|count|sum|case|when|then|else|end|insert|into|values|update|set|delete|create|table|view|alter|drop|call|returning|true|false)\b|\b\d+(?:\.\d+)?\b|[&<>]/gi;
  const quoted = mysql
    ? /#[^\r\n]*|'(?:\\[\s\S]|''|[^'\\])*(?:'|$)|"(?:\\[\s\S]|""|[^"\\])*(?:"|$)/
    : /(\$(?:[a-z_]\w*)?\$)[\s\S]*?(?:\1|$)/;
  return new RegExp(quoted.source + '|' + token.source + '|;', 'gi');
}

export function statementRange(sql:string, pos:number, mysql=false, guide=false): [number,number] | undefined {
  if (pos < 0 || pos > sql.length) return;
  const lineEnd = sql.indexOf('\n',pos);
  if (!sql.slice(sql.lastIndexOf('\n',pos-1)+1,lineEnd < 0 ? sql.length : lineEnd).trim()) return;
  let start = -1, offset = 0;
  for (const match of sql.matchAll(tokens(mysql))) {
    const word = match[0], index = match.index;
    const gap = sql.slice(offset,index).search(/\S/);
    if (start < 0 && gap >= 0) start = offset + gap;
    offset = index + word.length;
    if (/^[-/#]/.test(word)) {
      // 문장 안의 주석에도 가이드는 유지하되 실행 단축키의 주석 차단은 그대로 둔다.
      if (pos >= index && pos < offset && (!guide || start < 0)) return;
      continue;
    }
    if (word !== ';') {
      if (start < 0) start = index;
      continue;
    }
    if (pos <= offset) {
      if (pos === offset && offset < sql.length && !/\s/.test(sql[offset])) return;
      return start >= 0 && pos >= start ? [start,offset] : undefined;
    }
    start = -1;
  }
  if (start < 0) {
    const gap = sql.slice(offset).search(/\S/);
    if (gap < 0) return;
    start = offset + gap;
  }
  const end = sql.trimEnd().length;
  if (pos >= start && pos <= end) return [start,end];
}

export function highlight(sql: string, mysql=false) {
  return sql.replace(tokens(mysql), word => {
    const safe = word.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
    if (/^[&<>;]$/.test(word)) return safe;
    const color = /^[-/#]/.test(word) ? 'var(--sql-comment)' : /^['"`$]/.test(word) ? 'var(--sql-string)' : /^\d/.test(word) ? 'var(--sql-number)' : 'var(--sql-keyword)';
    return '<span style="color:' + color + '">' + safe + '</span>';
  });
}

export function guidedSql(sql:string, pos:number, mysql:boolean) {
  const range = statementRange(sql,pos,mysql,true);
  if (!range) return highlight(sql,mysql);
  const [start,end] = range;
  const afterStatement = sql.slice(sql.lastIndexOf('\n',start-1)+1,start).trim() !== '';
  return highlight(sql.slice(0,start),mysql) +
    '<span class="db-statement"' + (afterStatement ? ' data-after-statement' : '') + '>' +
    highlight(sql.slice(start,end),mysql) + '</span>' + highlight(sql.slice(end),mysql) +
    '<svg width="1" height="1" style="position:absolute;left:0;top:0;overflow:visible"><path fill="none" stroke="var(--statement-guide)" stroke-width="1"/></svg>';
}

// 탭과 한글의 폭은 브라우저가 배치한 실제 조각에서 얻고 줄 사이에는 선을 긋지 않는다.
function outline(code: HTMLElement) {
  const statement = code.querySelector('.db-statement');
  const path = code.querySelector('path');
  if (!statement || !path) return;
  const box = code.getBoundingClientRect();
  const rows = new Map<number, {left:number; right:number}>();
  const rects = statement.getClientRects();
  for (let i = 0; i < rects.length; i++) {
    const rect = rects[i];
    if (!rect.width) continue;
    const top = 10 + 22 * Math.floor((rect.top + rect.height / 2 - box.top + code.scrollTop - 10) / 22);
    const left = rect.left - box.left + code.scrollLeft;
    const right = left + rect.width;
    const row = rows.get(top);
    rows.set(top,{left:Math.min(row?.left ?? left,left),right:Math.max(row?.right ?? right,right)});
  }
  if (!rows.size) return;
  const lines = Array.from(rows);
  const [top,first] = lines[0], [bottom,last] = lines[lines.length-1];
  let left = first.left, right = first.right;
  for (const [y,row] of lines) {
    left = Math.min(left,row.left);
    if (y !== bottom) right = Math.max(right,row.right);
  }
  // 첫 줄 앞에 다른 문장이 있으면 다음 줄부터 왼쪽으로 확장한다.
  const start = (statement.hasAttribute('data-after-statement') ? first.left : left) - 1, end = last.right + 1;
  // 두 줄의 글자 폭이 전혀 겹치지 않을 때도 경계가 서로 포개지지 않게 한다.
  const bridge = bottom === top + 22 && start >= end ? 1 : 0;
  let d = `M${start} ${top} H${right+1}`;
  if (right !== last.right) d += ` V${bottom+bridge} H${end}`;
  d += ` V${bottom+22} H${left-1}`;
  if (left-1 !== start) d += ` V${top+22-bridge} H${start}`;
  path.setAttribute('d',d + ' Z');
}

export function mountEditor(root: HTMLElement, value: string, changed: (sql: string) => void, run: (statement:string) => void, mysql=false) {
  root.style.cssText = 'position:relative;overflow:hidden;min-height:96px;flex:1';
  root.innerHTML = '<div class="db-current-line"></div><pre class="db-lines" aria-hidden="true"></pre><pre aria-hidden="true" class="db-highlight"></pre><textarea id="sql" aria-label="SQL 편집기" spellcheck="false" wrap="off"></textarea>';
  const [line, numbers, code, area] = Array.from(root.children) as HTMLElement[];
  const input = area as HTMLTextAreaElement;
  const shared = 'position:absolute;box-sizing:border-box;inset:0 0 0 52px;width:calc(100% - 52px);height:100%;padding:10px 8px;margin:0;border:0;white-space:pre;font:14px/22px Consolas,monospace;letter-spacing:normal;tab-size:4;overflow:hidden;background:transparent;pointer-events:none;';
  numbers.style.cssText = shared + 'left:0;width:52px;text-align:right;color:var(--muted)';
  code.style.cssText = shared + 'color:var(--secondary)';
  input.style.cssText = shared + 'pointer-events:auto;overflow:auto;color:transparent;caret-color:var(--active);resize:none;outline:none';
  line.style.cssText = 'position:absolute;left:0;right:0;height:22px;background:var(--current-line);pointer-events:none';
  input.value = value;
  let painted = -1;
  const cursor = () => input.selectionDirection === 'backward' ? input.selectionStart : input.selectionEnd;
  function sync() {
    const pos = cursor();
    if (pos !== painted) {
      painted = pos;
      code.innerHTML = guidedSql(input.value,pos,mysql) + '\n';
      outline(code);
    }
    code.scrollTop = numbers.scrollTop = input.scrollTop;
    code.scrollLeft = input.scrollLeft;
    const row = input.value.slice(0, pos).split('\n').length;
    line.style.top = (10 + (row - 1) * 22 - input.scrollTop) + 'px';
    const caret = document.getElementById('caret');
    if (caret) caret.textContent = row + ':' + (pos - input.value.lastIndexOf('\n', pos - 1));
  }
  function paint() {
    painted = -1;
    numbers.textContent = input.value.split('\n').map((_, i) => i + 1).join('\n') + '\n';
    sync();
  }
  input.oninput = () => { changed(input.value); paint(); };
  input.onscroll = input.onclick = input.onselect = sync;
  input.addEventListener('selectionchange',sync);
  let held = false;
  input.onkeyup = e => { if (e.key === 'Enter') held = false; sync(); };
  input.onblur = () => { held = false; };
  input.onkeydown = e => {
    if (!e.ctrlKey || e.key !== 'Enter' || e.isComposing || e.keyCode === 229 || e.defaultPrevented) return;
    e.preventDefault();
    if (held || e.repeat || e.altKey || e.shiftKey || e.metaKey) return;
    held = true;
    const range = statementRange(input.value,cursor(),mysql);
    if (range) run(input.value.slice(...range));
  };
  paint();
  // 스크롤 막대가 생긴 뒤에도 강조 영역과 입력 영역의 최대 스크롤을 맞춘다.
  new ResizeObserver(() => {
    code.style.width = input.clientWidth + 'px';
    code.style.height = numbers.style.height = input.clientHeight + 'px';
    sync();
    outline(code);
  }).observe(input);
}
