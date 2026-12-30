export function tableSql(preview: string, where: string, order: string) {
  const base = preview.replace(/\s+LIMIT\s+500\s*;?\s*$/i, '');
  return [base, where.trim() && 'WHERE ' + where.trim(), order.trim() && 'ORDER BY ' + order.trim(), 'LIMIT 500;'].filter(Boolean).join('\n');
}

export function highlight(sql: string) {
  const token = /--[^\n]*|\/\*[\s\S]*?(?:\*\/|$)|'(?:''|[^'])*'|"(?:""|[^"])*"|`[^`]*`|\b(?:select|as|from|join|left|right|inner|outer|on|where|order|group|by|having|limit|offset|asc|desc|in|is|null|and|or|not|like|with|union|all|distinct|count|sum|case|when|then|else|end|insert|into|values|update|set|delete|create|table|view|alter|drop|call|returning|true|false)\b|\b\d+(?:\.\d+)?\b|[&<>]/gi;
  return sql.replace(token, word => {
    const safe = word.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
    if (/^[&<>]$/.test(word)) return safe;
    const color = /^[-/]/.test(word) ? 'var(--sql-comment)' : /^['"`]/.test(word) ? 'var(--sql-string)' : /^\d/.test(word) ? 'var(--sql-number)' : 'var(--sql-keyword)';
    return '<span style="color:' + color + '">' + safe + '</span>';
  });
}

export function mountEditor(root: HTMLElement, value: string, changed: (sql: string) => void, run: () => void) {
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
  function sync() {
    code.scrollTop = numbers.scrollTop = input.scrollTop;
    code.scrollLeft = input.scrollLeft;
    const pos = input.selectionDirection === 'backward' ? input.selectionStart : input.selectionEnd;
    const row = input.value.slice(0, pos).split('\n').length;
    line.style.top = (10 + (row - 1) * 22 - input.scrollTop) + 'px';
    const caret = document.getElementById('caret');
    if (caret) caret.textContent = row + ':' + (pos - input.value.lastIndexOf('\n', pos - 1));
  }
  function paint() {
    code.innerHTML = highlight(input.value) + '\n';
    numbers.textContent = input.value.split('\n').map((_, i) => i + 1).join('\n') + '\n';
    sync();
  }
  input.oninput = () => { changed(input.value); paint(); };
  input.onscroll = input.onclick = input.onkeyup = input.onselect = sync;
  input.onkeydown = e => { if (e.ctrlKey && e.key === 'Enter') { e.preventDefault(); run(); } };
  paint();
}
