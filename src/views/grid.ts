import type { QueryResult } from '../protocol.ts';
import { toCsv } from '../utils/csv.ts';

type Grid = {
  result: QueryResult;
  rows: QueryResult['rows'];
  widths: number[];
  column: number;
  direction: number;
};

const grids = new WeakMap<HTMLElement, Grid>();
const collator = new Intl.Collator('ko', { numeric: true });
const numeric = /^[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/i;

export function gridCsv(container: HTMLElement): string {
  const grid = grids.get(container);
  if (!grid) return '';
  // 기존 CSV 이스케이프에 앞쪽 공백·제어 문자와 전각 수식 기호 방어를 추가한다.
  const protect = (value: string) => /^[\s\p{Cc}\p{Cf}]*[=+@\-＝＋＠－\t\r\n]/u.test(value) ? "'" + value : value;
  return toCsv({
    ...grid.result, columns: grid.result.columns.map(protect),
    rows: grid.rows.map(row => row.map(value => value === null ? null : protect(value))),
  });
}

export function renderGrid(container: HTMLElement, result?: QueryResult, filter = '', offset = 0): void {
  const previous = grids.get(container);
  container.replaceChildren();
  if (!result?.columns.length) {
    grids.delete(container);
    const empty = document.createElement('div');
    empty.className = 'db-empty';
    empty.textContent = result ? `${result.changed}행 변경됨` : '실행 결과가 없습니다.';
    container.append(empty);
    return;
  }

  const { columns, rows } = result;
  const grid: Grid = previous?.result === result ? previous : {
    result, rows: [], widths: [], column: -1, direction: 0,
  };
  grids.set(container, grid);
  const query = filter.trim().toLowerCase();
  const filtered = query ? rows.filter(row => row.some(value => (value ?? 'NULL').toLowerCase().includes(query))) : rows;
  const table = document.createElement('table');
  table.className = 'db-table';
  table.setAttribute('aria-label', '조회 결과');
  const group = document.createElement('colgroup');
  table.append(group);
  const gutter = document.createElement('col');
  const gutterWidth = Math.max(44, String(offset + rows.length).length * 9 + 16);
  gutter.style.width = gutterWidth + 'px';
  group.append(gutter);
  const head = table.createTHead().insertRow();
  const corner = document.createElement('th');
  corner.className = 'db-row-number';
  corner.textContent = '#';
  head.append(corner);
  const body = table.createTBody();
  const numbers = columns.map((_, index) => rows.some(row => row[index] != null)
    && rows.every(row => row[index] == null || numeric.test(row[index])));

  function updateWidth() {
    table.style.width = grid.widths.reduce((sum, width) => sum + width, gutterWidth) + 'px';
  }

  function draw() {
    const { column, direction } = grid;
    columns.forEach((name, index) => {
      const active = column === index ? direction : 0;
      const header = head.cells[index + 1];
      header.setAttribute('aria-sort', active ? active > 0 ? 'ascending' : 'descending' : 'none');
      header.firstElementChild!.textContent = name + (active ? active > 0 ? ' ↑' : ' ↓' : '');
    });
    grid.rows = filtered.slice();
    if (direction) grid.rows.sort((left, right) => {
      const a = left[column], b = right[column];
      if (a === b) return 0;
      if (a === null || b === null) return a === null ? 1 : -1;
      const order = numbers[column] ? Number(a) - Number(b) : 0;
      return direction * (order || collator.compare(a, b));
    });
    body.replaceChildren();
    grid.rows.forEach((values, index) => {
      const row = body.insertRow();
      const number = document.createElement('th');
      number.scope = 'row';
      number.className = 'db-row-number';
      number.textContent = String(offset + index + 1);
      row.append(number);
      values.forEach((value, i) => {
        const cell = row.insertCell();
        cell.textContent = cell.title = value ?? 'NULL';
        if (value === null) cell.className = 'db-null';
        else if (numbers[i]) cell.className = 'db-number';
      });
    });
    if (!grid.rows.length) {
      const empty = body.insertRow().insertCell();
      empty.colSpan = columns.length + 1;
      empty.className = 'db-empty';
      empty.textContent = query ? '필터와 일치하는 행이 없습니다.' : '조회된 행이 없습니다.';
    }
  }

  columns.forEach((name, index) => {
    const col = document.createElement('col');
    group.append(col);
    const header = document.createElement('th');
    header.scope = 'col';
    const sort = document.createElement('button');
    sort.type = 'button';
    sort.className = 'db-sort';
    sort.title = name + ' · 현재 결과 정렬 (오름차순 → 내림차순 → 해제)';
    sort.onclick = () => {
      grid.direction = grid.column !== index || !grid.direction ? 1 : grid.direction === 1 ? -1 : 0;
      grid.column = index;
      draw();
    };
    const handle = document.createElement('span');
    handle.className = 'db-resize';
    handle.tabIndex = 0;
    handle.title = name + ' 열 너비 조절 · 두 번 클릭하여 자동 맞춤';
    handle.setAttribute('role', 'separator');
    handle.setAttribute('aria-label', handle.title);
    handle.setAttribute('aria-orientation', 'vertical');
    handle.setAttribute('aria-valuemin', '52');
    handle.setAttribute('aria-valuemax', '1200');
    const fit = () => rows.reduce((width, row) => Math.max(width, (row[index] ?? 'NULL').length * 9 + 20), name.length * 10 + 40);
    function resize(width: number) {
      grid.widths[index] = Math.max(52, Math.min(1200, Math.round(width)));
      col.style.width = grid.widths[index] + 'px';
      handle.setAttribute('aria-valuenow', String(grid.widths[index]));
    }
    resize(grid.widths[index] ?? Math.max(80, Math.min(300, fit())));
    handle.onpointerdown = event => {
      if (event.button !== 0) return;
      event.preventDefault();
      handle.setPointerCapture(event.pointerId);
      const width = grid.widths[index];
      handle.onpointermove = move => {
        if (move.pointerId !== event.pointerId) return;
        resize(width + move.clientX - event.clientX);
        updateWidth();
      };
    };
    handle.onlostpointercapture = () => { handle.onpointermove = null; };
    handle.ondblclick = () => { resize(fit()); updateWidth(); };
    handle.onkeydown = event => {
      if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
      event.preventDefault();
      resize(grid.widths[index] + (event.key === 'ArrowLeft' ? -10 : 10));
      updateWidth();
    };
    header.append(sort, handle);
    head.append(header);
  });
  body.onclick = event => {
    if (!(event.target instanceof HTMLTableCellElement) || event.target.tagName !== 'TD') return;
    body.querySelector('.is-selected')?.classList.remove('is-selected');
    event.target.classList.add('is-selected');
  };
  updateWidth();
  draw();
  container.append(table);
}
