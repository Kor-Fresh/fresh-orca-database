export const theme = `
:root {
  color-scheme: dark;
  --panel: #191a1c;
  --surface: #1e1f22;
  --chrome: #26282c;
  --line: #313438;
  --edge: #40434a;
  --muted: #9da0a8;
  --hover: #33353b;
  --select: #2a4371;
  --focus: #548af7;
  font: 13px/1.4 "Segoe UI", "Malgun Gothic", system-ui, sans-serif;
  background: var(--surface);
  color:var(--text);
  --text:#d1d3d9; --secondary:#bcbec4; --active:#edf1fa; --error:#ff9999;
  --statement-guide:#58ad78; --sql-comment:#9da0a8; --sql-string:#7fbc86; --sql-number:#44b8c4; --sql-keyword:#df9b78;
  --current-line:#ffffff09; --selection:#31568a88;
  scrollbar-color: var(--edge) transparent;
  scrollbar-width: thin;
}
:root[data-db-theme=light] {
  color-scheme:light;
  --panel:#f5f6f8; --surface:#fff; --chrome:#e9ecf1; --line:#d4d9e0; --edge:#a3acba;
  --text:#20242c; --secondary:#323b49; --muted:#515e70; --active:#112e53;
  --hover:#e2e8f0; --select:#c9e1ff; --focus:#175ec5; --error:#ac1b30;
  --statement-guide:#29844b; --sql-comment:#536174; --sql-string:#14672b; --sql-number:#036375; --sql-keyword:#954213;
  --current-line:#185dbc0b; --selection:#629ff652;
}
* {box-sizing:border-box; scrollbar-width:thin}
[hidden] {display:none!important}
body, h2, pre {margin:0}
body {overflow:hidden}
button, input, textarea, select {
  font:inherit; color:inherit; background:var(--chrome);
  border:1px solid var(--edge); border-radius:5px; min-width:0;
  padding:3px 8px; accent-color:#2862c8;
}
button, select, input:not([type=checkbox]) {height:28px}
button {cursor:pointer; white-space:nowrap; vertical-align:middle}
button:hover:enabled, [data-action]:hover:not(:disabled) {background-color:var(--hover)}
button:disabled, input:disabled, select:disabled, [aria-disabled=true] {opacity:.48; cursor:default}
input::placeholder, textarea::placeholder {color:var(--muted)}
input:focus, select:focus, textarea:focus {outline:1px solid var(--focus); border-color:var(--focus)}
:focus-visible {outline:2px solid var(--focus); outline-offset:-2px}
::selection {background:var(--selection)}
.db-icon {flex:none; vertical-align:middle; pointer-events:none}
.db-app {
  height:100dvh; display:grid; grid-template-rows:minmax(0,1fr);
  grid-template-columns:clamp(40px,var(--db-explorer-width, max(220px, 17.4vw + 40px)),100vw - 152px) 5px minmax(0,1fr);
}
.db-explorer, .db-main, .db-sidebar, .db-results, .db-grid, .db-tree, .db-editor {min-width:0; min-height:0}
.db-explorer {display:flex; background:var(--panel); overflow:hidden; container-type:inline-size}
.db-rail {flex:0 0 40px; background:var(--chrome); text-align:center; padding-top:5px}
.db-rail .db-tool {width:30px; height:30px; border-radius:6px}
.db-explorer:has(.db-sidebar:not([hidden])) .db-rail .db-tool {background:var(--select); color:var(--active)}
.db-sidebar, .db-main, .db-results {display:flex; flex-direction:column; overflow:hidden}
.db-main {position:relative; container-type:inline-size}
.db-sidebar, .db-grid, .db-tree, .db-results {flex:1}
.db-splitter {background:var(--chrome); cursor:col-resize; touch-action:none}
.db-splitter:hover, .db-splitter:focus-visible {background:var(--focus)}
.db-toolbar, .db-tabs, .db-filter, .db-status, .db-modal-footer {
  flex:none; display:flex; align-items:center; white-space:nowrap;
  overflow:auto hidden; gap:4px; padding:0 8px; background:var(--panel);
  border-bottom:1px solid var(--line);
}
.db-toolbar > *, .db-tabs > *, .db-status > *, .db-modal-footer > * {flex:none}
.db-toolbar {height:34px; color:var(--secondary)}
.db-toolbar label, .db-filter label {display:flex; align-items:center; gap:5px}
.db-toolbar input:not([type=checkbox]), .db-toolbar select {height:24px; max-width:200px; padding:1px 5px}
.db-tool, .db-tab, .db-tree-row, #profiles button, .db-toolbar button {
  display:inline-flex; align-items:center; gap:5px; padding:0 5px; border:0; background:transparent;
}
.db-tool, .db-toolbar .db-tool {justify-content:center; min-width:24px; height:24px; padding:0 4px}
.db-tool.is-active, .db-tool[aria-pressed=true] {background:var(--select)}
#run, #applyFilter .db-icon {color:var(--sql-string)}
#cancel {color:var(--error)}
#connection {margin-left:auto; max-width:36ch; overflow:hidden; text-overflow:ellipsis}
.db-sidebar .db-toolbar:first-child {height:41px; justify-content:space-between; padding-left:12px}
.db-sidebar .db-toolbar {gap:1px}
#dbVersion {font-weight:400; color:var(--muted)}
#settings {margin-left:auto}
@container (max-width:249px) {
  .db-sidebar .db-toolbar {min-height:38px}
}
#tableSearch, #kind {flex:none; margin:3px 8px; height:24px; padding:1px 6px}
.db-tree {overflow:auto; padding:4px 6px}
.db-tree-row, #profiles button {
  display:flex; height:24px; min-width:100%; width:max-content; text-align:left;
  border-radius:4px; white-space:nowrap; cursor:pointer;
}
.db-tree-row:hover, #profiles button:hover {background:var(--hover)}
.db-tree-row.is-active, #profiles button.is-active, .db-tree-row[aria-selected=true] {background:var(--select); color:var(--active)}
.db-tree:not(:focus-within) .db-tree-row.is-active {background:var(--hover)}
.db-tabs {height:41px; padding:0; gap:0}
.db-tab {position:relative; height:100%; border-radius:0; padding:0 34px 0 10px; gap:7px; color:var(--secondary); max-width:320px; overflow:hidden; cursor:pointer; background:var(--panel)}
.db-tab:hover {background:var(--hover)}
.db-tab > .db-icon, .db-tree-row[data-key] .db-icon {color:light-dark(#245ba3,#83a8de)}
.db-tree-row[aria-expanded] .db-icon:last-of-type {color:light-dark(#855311,#cfab73)}
.db-tab.is-active, .db-tab[aria-selected=true], .db-modal-body .db-toolbar .is-active {
  background:var(--chrome); box-shadow:inset 0 -3px var(--focus); color:var(--active);
}
.db-tab button {position:absolute; right:4px; background:inherit; border:0; padding:0 3px}
.db-filter {height:30px; background:var(--surface); color:var(--muted); font:13px Consolas,monospace}
.db-filter label {flex:1 0 160px}
.db-filter input {width:100%; height:24px; background:transparent; border-color:transparent; color:var(--text)}
.db-filter label + label {padding-left:10px; border-left:1px solid var(--line)}
.db-status {height:32px; padding:0 12px; gap:18px; font-size:12px; color:var(--secondary); background:var(--chrome); border:0}
#status {margin-right:auto}
#status[data-error=true], #notice[data-error=true] {color:var(--error)}
#welcome {flex:1; text-align:center; overflow:auto; padding:clamp(12px,20vh,180px) 12px 12px}
#welcome h2 {font-size:20px; margin-bottom:12px}
#welcome button {margin:4px}
.db-editor {flex:1; background:var(--surface)}
.db-editor:focus-within {box-shadow:inset 2px 0 var(--focus)}
.db-lines {border-right:1px solid var(--line)}
.db-editor textarea {border-radius:0}
.db-editor textarea::selection {background:var(--selection)}
#definition {flex:none; max-height:30vh; overflow:auto; background:var(--panel); border-block:1px solid var(--line)}
summary {cursor:pointer; padding:4px 10px}
pre, textarea {font:14px/22px Consolas,monospace; tab-size:4}
#ddl, dialog pre {padding:10px; white-space:pre-wrap; overflow-wrap:anywhere}
.db-results > .db-toolbar {border-top:1px solid var(--line)}
@container (max-width:540px) {
  .db-main .db-toolbar, .db-filter {height:38px}
}
/* 넓은 표 화면에서는 결과 도구와 접힌 정의를 기존 두 줄에 나란히 둔다. */
@container (min-width:920px) {
  .db-main:has(#filters:not([hidden])) #tools {margin-right:370px}
  .db-main:has(#filters:not([hidden])) .db-results > .db-toolbar {
    position:absolute; top:41px; right:0; width:370px; border-top:0; border-left:1px solid var(--line);
  }
  .db-main:has(#filters:not([hidden])) #definition:not([open]) {
    position:absolute; right:0; top:75px; height:30px; width:132px; border-top:0;
  }
  .db-main:has(#definition:not([hidden]):not([open])) #filters {margin-right:132px}
}
.db-grid {overflow:auto; background:var(--surface)}
/* 열과 표 너비는 grid.ts에서 지정한다. */
.db-table {table-layout:fixed; border-spacing:0; font:14px/20px Consolas,monospace; color:var(--secondary)}
.db-table th, .db-table td {
  height:27px; padding:0 8px; white-space:nowrap; overflow:hidden; text-overflow:ellipsis;
  border-right:1px solid var(--line); border-bottom:1px solid var(--line); text-align:left; font-weight:400;
}
.db-table thead th {position:sticky; top:0; z-index:2; padding:0; background:var(--chrome); color:var(--text)}
.db-table .db-row-number {position:sticky; left:0; z-index:1; background:var(--chrome); color:var(--muted); text-align:right; padding-right:8px}
.db-table thead .db-row-number {z-index:3}
.db-sort {
  display:block; width:calc(100% - 7px); height:26px; background:transparent; border:0;
  border-radius:0; text-align:left; overflow:hidden; text-overflow:ellipsis; font:13px "Segoe UI",sans-serif;
}
.db-resize {position:absolute; inset:0 0 0 auto; width:7px; cursor:col-resize; touch-action:none}
.db-resize:hover, .db-resize:focus-visible {background:var(--focus)}
.db-table .db-number {text-align:right}
.db-null {color:var(--muted); font-style:italic}
.db-table tr:hover td {background:var(--hover)}
.db-table tr td.is-selected {background:var(--select); outline:1px solid var(--focus); outline-offset:-1px; color:var(--active)}
.db-grid .db-empty {padding:16px; color:var(--muted); font:13px "Segoe UI",sans-serif}
dialog {
  background:var(--panel); color:inherit; border:1px solid var(--edge); border-radius:8px;
  width:560px; max-width:calc(100vw - 16px); max-height:calc(100dvh - 16px);
  padding:16px; box-shadow:0 12px 40px #0008;
}
dialog::backdrop {background:#0006}
#deleteDialog, #settingsDialog {width:420px}
#deleteDialog h2, #settingsDialog h2 {display:flex; align-items:center; justify-content:space-between; margin-bottom:12px}
#deleteMessage {overflow-wrap:anywhere}
#deleteTarget {font-weight:600; white-space:pre-wrap}
.db-actions {display:flex; justify-content:flex-end; gap:8px}
#confirmDelete {background:#b92437; color:white; border-color:#b92437}
#confirmDelete:hover {background:#9e192b}
#settingsDialog [role=tab][aria-selected=true] {background:var(--select); color:var(--active); box-shadow:inset 0 -2px var(--focus)}
#settingsDialog [role=tabpanel] {min-height:120px; padding-top:20px}
#themeMode {margin-left:12px; width:150px}
#themeStatus {color:var(--error)}
#updatesPanel {overflow-wrap:anywhere; line-height:1.55}
#updatesPanel ul {padding-left:20px}
#updatesPanel li + li {margin-top:6px}
#updatesPanel p:last-child {margin-bottom:0; color:var(--muted)}
dialog h2 {font-size:14px}
dialog pre {background:var(--surface); max-height:40vh; overflow:auto; margin-bottom:12px}
dialog textarea {width:100%; height:160px; resize:vertical}
.db-modal {width:982px; height:750px; padding:0; overflow:hidden}
.db-modal form {
  display:grid; height:100%; grid-template-columns:min(295px,30.1%) minmax(0,1fr);
  grid-template-rows:41px minmax(0,1fr) auto;
}
.db-modal h2 {grid-column:1/-1; display:flex; align-items:center; padding:0 16px; border-bottom:1px solid var(--edge)}
.db-modal-nav, .db-modal-body {min-width:0; overflow:auto}
.db-modal-nav {border-right:1px solid var(--edge); padding:0 6px}
.db-modal-nav .db-toolbar {position:sticky; top:0; margin-bottom:6px; padding:0 4px}
.db-modal-nav strong {margin-right:auto}
#saveSource {display:inline-flex; align-items:center; gap:5px}
#profiles button {height:25px; gap:6px}
.db-modal-body {padding:10px 16px}
.db-modal-body label {display:grid; align-items:center; grid-template-columns:110px minmax(0,1fr); gap:8px; margin-bottom:12px}
.db-modal-body input:not([type=checkbox]), .db-modal-body select {width:100%}
#readOnly {appearance:none; justify-self:start; width:34px; height:20px; padding:2px; margin:0; border-radius:12px; background:#555b65; cursor:pointer}
#readOnly::before {content:""; display:block; width:14px; height:14px; background:white; border-radius:50%}
#readOnly:checked {background:#3268ce; border-color:var(--focus)}
#readOnly:checked::before {transform:translateX(14px)}
#readOnly:focus-visible {outline:2px solid var(--focus); outline-offset:2px}
.db-modal-body .db-toolbar {height:36px; padding:0; border-color:var(--edge); margin:0 0 16px}
.db-modal-body .db-toolbar button {height:100%; padding:0 12px; border-radius:0}
#remote {display:grid; grid-template-columns:minmax(0,1fr) 146px; column-gap:12px}
#remote label:not(:nth-child(-n+2)) {grid-column:1/-1}
.db-credential {grid-column:1/-1; margin-bottom:12px; color:var(--muted)}
#remote label:has(#port) {grid-template-columns:auto minmax(0,1fr)}
#security label:has(input[type=checkbox]) {display:flex}
#tlsWarning {color:light-dark(#824506,#f1bf79); line-height:1.5; margin:8px 0; overflow-wrap:anywhere}
#notice, #confirmTarget {overflow-wrap:anywhere}
.db-modal-footer {grid-column:1/-1; border-top:1px solid var(--edge); border-bottom:0; gap:8px; padding:6px 14px; min-height:51px}
.db-modal-footer button {padding:0 14px; min-width:72px}
#connectSaveHint {flex:1; white-space:normal; color:var(--secondary); text-align:right; line-height:1.4}
button.primary, #approve {background:#2862c8; border-color:#487fe5; color:white}
button.primary:hover:enabled, #approve:hover:enabled {background:#214fa5}
@media (max-width:760px) {
  #remote {display:block}
  .db-modal-body label, #remote label:has(#port) {grid-template-columns:86px minmax(0,1fr)}
  .db-modal-body {padding:10px}
  .db-modal-footer {padding:6px; gap:4px; flex-wrap:wrap}
  #connectSaveHint {order:-1; flex-basis:100%; text-align:left}
  #open {margin-left:auto}
  .db-modal-footer button {padding:0 7px; min-width:0}
}
@media (max-width:540px) {
  .db-modal form {grid-template-columns:minmax(0,1fr); grid-template-rows:36px min(16vh,76px) minmax(0,1fr) auto}
  .db-modal-nav {border-right:0; border-bottom:1px solid var(--edge)}
  .db-modal-nav .db-toolbar {height:28px; margin-bottom:0}
  .db-modal-footer {flex-wrap:wrap; padding:6px}
  .db-modal-body label, #remote label:has(#port) {grid-template-columns:minmax(0,1fr); gap:4px}
  .db-modal-body .db-toolbar {margin-bottom:10px}
  .db-status {gap:10px; padding:0 6px}
}
`;
