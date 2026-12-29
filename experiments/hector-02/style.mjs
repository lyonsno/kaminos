export const styles=`
body.hector-live.experiment-workspace[data-workspace=workbench] {
  --h-left:0px;--h-right:0px;
  grid-template-columns:var(--h-left) minmax(0,1fr) var(--h-right)!important;
  grid-template-rows:42px minmax(0,1fr)!important;
}
body.hector-live.hector-tools{--h-left:min(310px,32vw)!important}
body.hector-live.hector-inspect{--h-right:min(320px,36vw)!important}
body.hector-live[data-workspace=workbench]:not(.hector-tools) #experiment-instruments,
body.hector-live[data-workspace=workbench]:not(.hector-inspect) #authoring-right,
body.hector-live[data-workspace=workbench] :is(#authoring-viewport-tools,#navigation-hint,#transform-inspector-empty,#fps-counter),
body.hector-live[data-workspace=workbench] #scene-edit-hud:not([data-alert=true]),
body.hector-live[data-workspace=workbench] #info-bar[data-hector-idle]{display:none!important}
body.hector-live[data-workspace=workbench] #viewport{grid-column:2;grid-row:2}
body.hector-live[data-workspace=workbench] #experiment-instruments{grid-column:1;grid-row:2;min-width:0}
body.hector-live[data-workspace=workbench] #authoring-right{grid-column:3;grid-row:2;min-width:0}
body.hector-live[data-workspace=workbench] .kn-toggle{bottom:61px}
body.hector-live[data-workspace=workbench] .kn-drawer{bottom:94px}
.h02-stage{position:absolute;inset:0;z-index:35;pointer-events:none;font:12px system-ui;color:#e8f4f2;container-type:inline-size}
.h02-stage[hidden],.h02-stage [hidden],.h02-inspector[hidden]{display:none!important}
.h02-stage .h02-bar,.h02-stage .playback-controls,.h02-stage .h02-pins{pointer-events:auto}
.h02-bar{position:absolute;inset:0 0 auto 0;display:flex;align-items:center;gap:14px;padding:11px 16px;flex-wrap:wrap;
 background:linear-gradient(180deg,#081f29 50%,transparent);user-select:none}
.h02-title{font:italic bold 25px Georgia,serif;letter-spacing:-1px;color:#ffefce}
.h02-title sup{color:#ffc268;font:600 11px system-ui;vertical-align:top;margin-left:4px}
.h02-bar div{display:flex;gap:3px;align-items:center}
.h02-stage button,.h02-stage select,.h02-inspector button,.h02-inspector select{
 border:1px solid #496067;border-radius:6px;background:#102f39;color:#ddecf0;font:550 12px system-ui;
 padding:6px 10px;min-height:31px;width:auto;cursor:pointer;white-space:nowrap}
.h02-stage button:hover:enabled,.h02-stage select:hover{border-color:#99e6db;background:#27535a}
.h02-stage button[aria-pressed=true],.h02-stage button[aria-pressed=true]:hover{background:#d0f1e7;color:#102d37;border-color:#d0f1e7}
.h02-stage [data-mode]{min-width:68px}
.h02-stage [data-side=left]{color:#ffc268}.h02-stage [data-side=right]{color:#57ead8}
.h02-stage [data-side=left][aria-pressed=true]{background:#ffc268;border-color:#ffc268}
.h02-stage [data-side=right][aria-pressed=true]{background:#57ead8;border-color:#57ead8}
.h02-stage [data-ui=pin][aria-pressed=true]{background:#ff9c8a;border-color:#ff9c8a}
.h02-stage [data-ui=view]{margin-left:auto}
.h02-stage [data-ui=channel]{width:140px}
.h02-stage button:disabled{opacity:.42;cursor:default}
.h02-stage .playback-controls{position:absolute;bottom:0;left:0;width:100%;padding:6px 16px;background:#102530;border-top:1px solid #33515b}
.h02-stage .playback-controls .playback-play,.h02-stage .playback-controls [data-ui=fork]{border-color:#64acac;color:#9cf4e7}
.h02-stage .playback-controls .playback-play{min-width:79px}
.h02-stage .playback-controls input[type=range]{accent-color:#68e2cd}
.h02-stage .playback-controls .playback-more{background:#122c37;max-height:62vh;overflow:auto}
.h02-stage .playback-more label{display:flex;align-items:center;gap:7px}
.h02-stage .playback-more input[type=checkbox]{width:auto;accent-color:#86dfcf}
.h02-status{position:absolute;left:17px;bottom:67px;max-width:36%;font:500 12px/1.35 system-ui;color:#abcecd}
.h02-status strong{color:#e6f3ee}
.h02-pins{position:absolute;top:63px;right:14px;display:flex;gap:5px;align-items:flex-end;flex-direction:column;max-height:42%;overflow:auto}
.h02-pins button{color:#ffb5a6;background:#3a2831;border-color:#815050;font-size:11px}
.h02-stage .h02-hint{position:absolute;padding:7px 10px;color:#e9f5ee;background:#0b1c23ed;border:1px solid #709e9e;border-radius:7px;font:500 12px/1.3 system-ui;max-width:245px}
.h02-error{position:absolute;bottom:111px;left:15px;background:#512931;color:#ffe1dd;padding:8px 12px;border-radius:7px}
.h02-error:empty{display:none}
.h02-inspector{font:12px/1.5 system-ui;color:#ccdadb;padding:6px 3px;display:grid;gap:10px}
.h02-inspector h3{font:600 14px system-ui;color:#ffebca;margin:0}
.h02-inspector output{white-space:pre-line;font:11px/1.6 Menlo,monospace;color:#b5e1de}
.h02-inspector summary{cursor:pointer;color:#ebf6ee}
.h02-inspector canvas{width:100%;background:#0d222a;border-radius:4px}
.h02-inspector .muscle{display:grid;align-items:center;grid-template-columns:1fr 66px 52px;gap:5px;margin:6px 0}
.h02-inspector .muscle input,.h02-inspector .authoring-number-wrap{width:100%;min-width:0}
.h02-inspector .muscle output{text-align:right}
.h02-inspector input[type=number]{color:#bde8e7;background:#1a272b;border:1px solid #526572}
.h02-inspector [data-pinned=true]{color:#ff9989}
@container (max-width:1240px){
 .h02-bar{gap:6px;padding:9px}.h02-stage .h02-bar button,.h02-stage .h02-bar select{padding:5px 7px;font-size:11px}
 .h02-stage .h02-title{display:none}.h02-stage [data-mode]{min-width:auto}
 .h02-stage .playback-controls{padding:4px 6px;gap:5px}.h02-stage .playback-controls output{width:13ch;flex-basis:13ch}
}
@container (max-width:870px){
 .h02-stage .h02-bar{gap:4px}.h02-bar div{gap:2px}.h02-stage .h02-bar button,.h02-stage .h02-bar select{padding-inline:5px}
 .h02-stage .h02-status{max-width:30%;font-size:10px}.h02-stage .h02-pins{top:90px}
 .h02-stage .playback-controls .playback-step{display:none}
 .h02-stage .playback-controls button{padding-inline:5px}.h02-stage .playback-controls output{display:none}
 .h02-stage [data-ui=channel]{width:110px}
}
@container (max-width:670px){
 .h02-stage .playback-controls{grid-template-columns:1fr max-content;grid-template-rows:35px 26px}
 .h02-stage .playback-timeline{grid-column:1/-1;grid-row:2}
 .h02-stage .playback-options{justify-self:end}.h02-status{bottom:86px}
 .h02-stage .playback-controls button,.h02-stage .playback-controls select{padding-inline:4px;font-size:10px;min-width:0}
 .h02-stage .playback-controls .playback-play{min-width:52px;width:55px}
 .h02-status{display:none}
}
`;
