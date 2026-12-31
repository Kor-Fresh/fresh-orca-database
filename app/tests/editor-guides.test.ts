import { test } from 'node:test';
import assert from 'node:assert/strict';
import { guidedSql, highlight, mountEditor, statementRange } from '../src/views/editor.ts';
import { theme } from '../src/components/theme.ts';

test('해시 주석은 MySQL 계열에서만 문자열과 식별자 밖에 적용된다', () => {
  const sql = "SELECT '#;', \"#\", `#;` # 주석;<\nFROM t;";
  const html = highlight(sql,true);
  assert.equal(html.match(/sql-comment/g)?.length,1);
  assert.match(html,/sql-comment\)"># 주석;&lt;<\/span>/);
  assert.doesNotMatch(highlight('SELECT a #>> b;'),/sql-comment/);
  assert.deepEqual(statementRange(sql,5,true),[0,sql.length]);
});

test('커서 문장은 한 줄 복수 문장과 미완성 문장 및 인용·주석 경계를 구별한다', () => {
  const first = "SELECT '한;글', `a;b` /* ; */ -- ;\n FROM t;";
  const next = 'SELECT 2;';
  const sql = first + ' ' + next + ' SELECT 3';
  assert.deepEqual(statementRange(sql,1,true),[0,first.length]);
  assert.deepEqual(statementRange(sql,first.length+2,true),[first.length+1,first.length+1+next.length]);
  assert.deepEqual(statementRange(sql,sql.length,true),[sql.length-8,sql.length]);
  assert.deepEqual(statementRange('select $$;$$;',2),[0,13]);
  assert.equal(guidedSql(sql,0,true).replace(/<[^>]+>/g,''),sql);
  assert.equal(theme.match(/--statement-guide:/g)?.length,2);
});

test('편집과 커서 및 스크롤 동기화는 선택과 실행을 건드리지 않는다', t => {
  const el = () => ({style:{},innerHTML:'',scrollLeft:0,scrollTop:0,querySelector:()=>null});
  const observer = Object.getOwnPropertyDescriptor(globalThis,'ResizeObserver');
  Object.defineProperty(globalThis,'ResizeObserver',{configurable:true,value:class { observe() {} }});
  t.after(() => { if (observer) Object.defineProperty(globalThis,'ResizeObserver',observer); else Reflect.deleteProperty(globalThis,'ResizeObserver'); });
  const area = {...el(),value:'',selectionStart:0,selectionEnd:0,addEventListener() {},
    oninput:()=>{},onclick:()=>{},onscroll:()=>{}};
  const code = el(), numbers = el();
  const root = {...el(),children:[el(),numbers,code,area]};
  const original = Object.getOwnPropertyDescriptor(globalThis,'document');
  Object.defineProperty(globalThis,'document',{configurable:true,value:{getElementById:()=>null}});
  t.after(() => { if (original) Object.defineProperty(globalThis,'document',original); else Reflect.deleteProperty(globalThis,'document'); });
  let changed = '';
  const calls: string[] = [];
  mountEditor(root as unknown as HTMLElement,'SELECT 1; SELECT 2;',text=>{ changed=text; },sql=>calls.push(sql),true);
  const before = code.innerHTML;
  area.selectionEnd = 14;
  area.onclick();
  assert.notEqual(code.innerHTML,before);
  area.value += ' # 주석';
  area.oninput();
  assert.equal(changed,area.value);
  assert.match(code.innerHTML,/sql-comment/);
  area.scrollLeft = 37; area.scrollTop = 44; area.onscroll();
  assert.deepEqual([code.scrollLeft,code.scrollTop,numbers.scrollTop],[37,44,44]);
  assert.deepEqual([area.selectionStart,area.selectionEnd],[0,14]);
  const field = area as unknown as HTMLTextAreaElement;
  const press = (options:Partial<KeyboardEvent>={}) => field.onkeydown!({
    key:'Enter',ctrlKey:true,preventDefault() {},...options
  } as KeyboardEvent);
  const up = () => field.onkeyup!({key:'Enter'} as KeyboardEvent);
  press({isComposing:true}); press({keyCode:229}); press({repeat:true}); press({defaultPrevented:true});
  assert.equal(calls.length,0);
  press(); press(); up();
  assert.deepEqual(calls,['SELECT 2;']);
  field.selectionDirection = 'backward';
  press(); up();
  assert.deepEqual(calls,['SELECT 2;','SELECT 1;']);
  assert.equal(area.value,changed);
  assert.deepEqual([area.selectionStart,area.selectionEnd],[0,14]);
  for (const [text,pos] of [['# 주석;',2],[' /* ; */ ',3],['SELECT 1;\n\nSELECT 2;',10],['a;b;',2],['   ',1],[';',0]] as const) {
    area.value = text; area.selectionStart = area.selectionEnd = pos;
    press(); up();
  }
  assert.equal(calls.length,2);
  area.value = 'SELECT 1\n# 내부 주석;\nFROM t; SELECT 2;';
  area.selectionStart = area.selectionEnd = area.value.indexOf('내부');
  area.oninput();
  assert.match(code.innerHTML,/class="db-statement"/);
  press(); up();
  assert.equal(calls.length,2);
  area.value = "SELECT 1; UPDATE t SET a=';한글' /* ; */";
  area.selectionStart = area.selectionEnd = 15;
  press(); up();
  assert.equal(calls[2],"UPDATE t SET a=';한글' /* ; */");
});
