import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire, stripTypeScriptTypes } from 'node:module';
import { readFile } from 'node:fs/promises';
import { theme } from '../src/components/theme.ts';

test('실제 글자 폭에 맞춘 단일 외곽선을 편집·스크롤·크기 및 테마 변경에도 유지한다', async t => {
  const { chromium } = createRequire(import.meta.url)('playwright-core');
  const browser = await chromium.launch({channel:'chrome',headless:true});
  t.after(() => browser.close());
  const page = await browser.newPage({offline:true,serviceWorkers:'block'});
  await page.setContent('<!doctype html><div id="editor"></div>');
  await page.addStyleTag({content:theme + '#editor{width:280px;height:96px}'});
  const source = await readFile(new URL('../src/views/editor.ts',import.meta.url),'utf8');
  await page.addScriptTag({content:stripTypeScriptTypes(source).replaceAll('export function','function')});
  const sql = "SELECT '가;나',\n\t# 내부 주석;\n\t'긴 한글 문자열과 탭을 포함하는 가장 긴 중간 줄입니다',\n\t2\nFROM t; SELECT 3;";
  await page.evaluate(text => {
    mountEditor(document.querySelector('#editor'),text,()=>{},()=>{throw Error('실행 금지')},true);
    const input = document.querySelector('#sql');
    input.setSelectionRange(2,2);
    input.dispatchEvent(new Event('click'));
  },sql);
  const measure = async () => page.evaluate(async () => {
    await new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done)));
    const code = document.querySelector('.db-highlight'), input = document.querySelector('#sql');
    const paths = code.querySelectorAll('path'), path = paths[0];
    const span = code.querySelector('.db-statement');
    const rects = [...span.getClientRects()].filter(r=>r.width);
    const origin = code.getBoundingClientRect().left-code.scrollLeft;
    return {
      count:paths.length, d:path.getAttribute('d'), color:getComputedStyle(path).stroke,
      width:getComputedStyle(path).strokeWidth, text:span.textContent,
      start:rects[0].left-origin, right:Math.max(...rects.map(r=>r.right))-origin,
      end:rects.at(-1).right-origin, scroll:[code.scrollLeft-input.scrollLeft,code.scrollTop-input.scrollTop],
      offset:[path.getBoundingClientRect().left-origin,path.getBoundingClientRect().top-code.getBoundingClientRect().top+code.scrollTop]
    };
  });
  const a = await measure();
  assert.equal(a.count,1);
  assert.equal(a.text,sql.split('; SELECT')[0]+';');
  assert.equal(a.width,'1px');
  assert.equal(a.d,`M${a.start-1} 10 H${a.right+1} V98 H${a.end+1} V120 H${a.start-1} Z`);
  assert.deepEqual(a.offset,[a.start-1,10]);
  await page.evaluate(() => {
    const input = document.querySelector('#sql');
    input.setSelectionRange(18,18);
    input.dispatchEvent(new Event('click'));
    input.scrollLeft = 80;
    input.scrollTop = 32;
    document.documentElement.dataset.dbTheme='light';
    document.querySelector('#editor').style.width='225px';
  });
  const b = await measure();
  assert.deepEqual(b.scroll,[0,0]);
  assert.deepEqual(b.offset,a.offset);
  assert.equal(b.d,a.d);
  assert.notEqual(b.color,a.color);
  await page.evaluate(() => {
    const input = document.querySelector('#sql');
    input.value = 'SELECT 0; SELECT 한글; SELECT 2;';
    input.setSelectionRange(13,13);
    input.dispatchEvent(new Event('input'));
  });
  const c = await measure();
  assert.equal(c.text,'SELECT 한글;');
  assert.ok(c.start>a.start);
  assert.equal(c.d,`M${c.start-1} 10 H${c.end+1} V32 H${c.start-1} Z`);
  await page.evaluate(() => {
    const input = document.querySelector('#sql');
    input.value = 'SELECT 1\nFROM t';
    input.dispatchEvent(new Event('input'));
  });
  const last = await measure();
  assert.equal(last.text,'SELECT 1\nFROM t');
  assert.equal(last.d,`M${last.start-1} 10 H${last.right+1} V32 H${last.end+1} V54 H${last.start-1} Z`);
});
