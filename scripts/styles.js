/** 交互向导与可离线阅读的 HTML 报告共用。 */
export const styles = `
:root {
  --blue:#1857da;--blue-d:#123faa;--tint:#edf4ff;--ink:#162438;--muted:#53647a;
  --line:#dce3ed;--bg:#f4f7fb;--green:#086747;--red:#a12720;--amber:#94510c;
}
*{box-sizing:border-box}
[hidden]{display:none!important}
body{margin:0;color:var(--ink);background:var(--bg);font:14px/1.6 "Segoe UI","Microsoft YaHei","PingFang SC",system-ui,sans-serif;font-variant-numeric:tabular-nums;overflow-wrap:anywhere}
button,a,input,select{font:inherit}
svg{display:inline-block;width:17px;height:17px;flex:none;vertical-align:middle}
h1,h2,h3,p{margin:0}
h1{font-size:24px;line-height:1.42;font-weight:650;letter-spacing:.1px}
h2{font-size:16px;line-height:1.6}
h3{font-size:15px}
p{color:var(--muted);margin:7px 0 18px}
small{display:block;font-size:12.5px;color:var(--muted);font-weight:400}
button,a.button,.mark,.brand,.title-row,.actions,.ready,.safety,.path-row,.context,.account,header,.option,.choice,.pickers h2,.onboarding,.changes h3{display:flex;align-items:center;gap:9px}
button,.button{justify-content:center;cursor:pointer;min-height:40px;padding:7px 16px;border-radius:8px;border:1px solid #cbd5e2;color:#283b53;background:white;text-decoration:none;font-weight:600;line-height:1.5}
button:disabled,select:disabled{cursor:not-allowed;color:#65758a;background:#eef2f7}
button:not(:disabled):hover,.button:hover{background:#f6f9ff;border-color:#90afe7;color:var(--blue-d)}
button.primary,a.primary{background:var(--blue);border-color:var(--blue);color:white}
button.primary:not(:disabled):hover,a.primary:hover{background:var(--blue-d);color:white;border-color:var(--blue-d)}
button.primary:disabled{background:#dce6f5;color:#5d6f88;border-color:#dce6f5}
.link{color:var(--blue);border:0;padding:4px;background:none;min-height:32px;font-weight:500}
.subtle{color:var(--muted)}
:focus-visible{outline:3px solid #90b5fd;outline-offset:3px}
h1:focus,.notice:focus{outline:none}
button:focus-visible{z-index:1}
header{justify-content:space-between;min-height:68px;background:white;border-bottom:1px solid var(--line);padding:12px max(24px,calc((100vw - 1120px)/2));gap:20px}
.brand{font-weight:650;font-size:18px;white-space:nowrap;letter-spacing:-.25px}
.mark{display:inline-flex;justify-content:center;border-radius:9px;background:var(--blue);color:white;width:34px;height:34px;margin-right:2px}
.mark svg{width:22px;height:22px}
.times{color:#7a879a;font-weight:400}
.product{font-size:14px;letter-spacing:1px;line-height:18px;padding-left:14px;border-left:1px solid var(--line);margin-left:5px;color:var(--muted)}
.account{font-size:13px;min-width:0;gap:14px}
.account button{white-space:nowrap}
#who{max-width:38vw;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:var(--muted)}
main{width:min(940px,calc(100% - 44px));margin:0 auto 32px}
#steps{display:flex;align-items:center;justify-content:center;gap:14px;margin:32px auto 28px;max-width:750px}
#steps span{display:flex;align-items:center;gap:9px;font-size:14px;color:var(--muted);white-space:nowrap}
#steps span:not(:last-child){flex:auto}
#steps span:not(:last-child)::after{content:"";height:1px;background:#d1dce9;flex:1;margin-left:5px}
#steps b,.picker h2>span{display:inline-grid;place-items:center;background:white;border:1px solid #cdd7e4;border-radius:50%;font:600 13px "Segoe UI",sans-serif;width:26px;height:26px}
#steps .current{color:var(--blue);font-weight:650}
#steps .current b{background:var(--blue);border-color:var(--blue);color:white;box-shadow:0 0 0 4px #e2ecff}
#steps .past b{background:#e5efff;border-color:#dbe9ff;color:var(--blue)}
#steps .past::after{background:#b7cdf5!important}
.paper,.report-page{background:white;border:1px solid var(--line);border-radius:16px;padding:30px 34px;box-shadow:0 3px 5px rgba(35,53,82,.02),0 14px 36px rgba(31,58,93,.045)}
.login,#closed{max-width:476px;margin:0 auto}
main[data-page="login"] .notice,main[data-page="login"] #busy{max-width:476px;margin-left:auto;margin-right:auto}
main[data-page="file"],main[data-page="result"]{max-width:800px}
footer{display:flex;gap:20px;justify-content:center;font-size:12px;color:var(--muted);margin:20px 0}
label{display:block;color:#344054;margin:16px 0 6px;font-weight:600}
input:not([type=radio]),select{display:block;width:100%;min-width:0;min-height:42px;padding:8px 11px;border:1px solid #c7d2e0;border-radius:8px;color:var(--ink);background:#fff;outline:none}
input:not([type=radio]):focus,select:focus{border-color:var(--blue);box-shadow:0 0 0 3px #dceaff}
input[type=radio]{width:16px;height:16px;accent-color:var(--blue);margin:0 7px 0 0;flex:none}
input::placeholder{color:#6d7c90}
input+small,select+small{margin-top:6px}
.wide{width:100%;margin:24px 0 18px;min-height:44px;font-size:15px}
.safety{padding-top:17px;border-top:1px solid var(--line);color:#4f6380}
.notice,#busy{padding:12px 16px;border:1px solid #c1d6fb;border-radius:9px;color:#1644a7;background:var(--tint);margin:0 0 14px;font-size:14px}
.notice button{min-height:31px;margin:0 0 0 auto}
.notice.bad{color:var(--red);background:#fff3f1;border-color:#f6c5bd}
.notice.warn{color:var(--amber);background:#fff9ec;border-color:#f5daaf;margin:10px 0}
.notice.good{color:var(--green);background:#effbf4;border-color:#c0ebd6}
#busy{position:sticky;top:8px;z-index:2}
#busy::before{content:"";display:inline-block;width:12px;height:12px;border:2px solid #aecaf5;border-top-color:var(--blue);border-radius:50%;margin-right:10px;vertical-align:-2px;animation:spin .9s linear infinite}
@keyframes spin{to{transform:rotate(360deg)}}
@media(prefers-reduced-motion:reduce){#busy::before{animation:none}}
.context{margin:0 0 12px;padding:0 4px;color:#344760}
.context .link{margin-left:auto;flex:none}
.context svg{color:var(--blue)}
.pickers{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:25px;margin:24px 0 18px}
.picker h2>span{background:var(--tint);border:0;color:var(--blue)}
.picker small[id]{margin-left:auto}
.search{position:relative;margin:11px 0 9px}
.search svg{position:absolute;top:12px;left:11px;color:var(--muted)}
.search input[type=search]{padding-left:36px;min-height:40px;font-weight:400}
.list{height:clamp(180px,34vh,345px);border:1px solid var(--line);border-radius:10px;overflow-y:auto;overscroll-behavior:contain}
.list:focus-within{border-color:#97b5e8}
.row{width:100%;position:relative;gap:10px;border-radius:0;border:0;border-bottom:1px solid #e8edf4;padding:11px 12px;justify-content:flex-start;text-align:left;font-weight:500}
.row:focus-visible{outline-offset:-3px}
.row[aria-pressed=true]{background:var(--tint);box-shadow:inset 3px 0 var(--blue);color:var(--blue-d);font-weight:600}
.row::before{content:"";width:14px;height:14px;border-radius:50%;border:1px solid #b1bfd2;flex:none}
.row[aria-pressed=true]::before{border-color:var(--blue);background:var(--blue);box-shadow:inset 0 0 0 3px white}
.row>span:not(.tag){flex:1;min-width:0}
.row small{margin-top:4px}
.list .empty{padding:32px 17px;text-align:center;color:var(--muted)}
.empty button{margin:10px auto 0}
.tag,.pill,.tid{display:inline-block;width:fit-content;background:#f0f3f8;color:#47566d;font-size:12px;font-weight:500;border-radius:5px;padding:2px 7px;white-space:nowrap}
.doing,.pill{background:#e1f6ec;color:var(--green)}
.wait{color:var(--blue-d);background:#e7efff}
.actions{gap:12px;flex-wrap:wrap;justify-content:flex-end;padding-top:20px;border-top:1px solid var(--line);margin-top:22px}
.actions+small{margin-top:10px}
.flex-text{flex:1;min-width:120px;color:var(--muted)}
.ready{padding:17px 18px;border-radius:10px;border:1px solid #cfdef4;background:#f5f9ff;gap:12px;flex-wrap:wrap}
.ready>svg{width:27px;height:27px;color:var(--blue)}
.ready>div{flex:1;min-width:150px}
.ready strong{font-size:15px}
.onboarding{justify-content:space-between;margin-top:26px;color:var(--muted);font-size:13px}
.onboarding svg{color:#8aa2ca}
.path-row{font-size:12.5px;color:var(--muted);margin:7px 0}
.path-row button{flex:none}
details{color:var(--muted);font-size:13px;margin-top:12px}
summary{cursor:pointer;color:#315c95}
details p{margin:6px 0}
#returning h2{margin:22px 0 12px}
.drop,.option{padding:15px 14px;border:1px dashed #a3b9d8;border-radius:9px;text-align:center;width:100%}
.drop .link{margin:0 auto;font-weight:600}
.drop span{display:block;color:var(--muted);font-size:13px}
.drop.active,.drop.over,.option[aria-pressed=true]{background:var(--tint);border:1px solid var(--blue)}
.option{justify-content:flex-start;font-size:13px;font-weight:500;color:#41516a;border-style:solid;border-color:var(--line);margin-top:10px;padding:11px 14px}
.option[aria-pressed=true]{color:var(--blue-d)}
.option::before{content:"";border:1px solid #afbdd1;width:14px;height:14px;border-radius:50%;flex:none}
.option[aria-pressed=true]::before{background:var(--blue);border-color:var(--blue);box-shadow:inset 0 0 0 3px white}
dialog{width:min(460px,92vw);max-height:90dvh;border:0;border-radius:14px;padding:27px;box-shadow:0 16px 64px #13264738;color:var(--ink)}
dialog h2{font-size:19px}
dialog.writing{width:min(820px,92vw)}
#confirm-data{max-height:42vh;overflow:auto}
#confirm-data .changes{margin:0}
#confirm-data .diff{font-size:13px}
#confirm-data .new{color:#093f2a}
#confirm-data:empty{display:none}
dialog p{white-space:pre-line}
dialog::backdrop{background:rgba(20,34,59,.38)}
`;
export const reportStyles=`
.report-page{max-width:1000px;margin-top:30px}
.title-row{justify-content:space-between;flex-wrap:wrap}
.file-context{font-size:13px;margin:-12px 0 15px}
.metrics{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));background:#f7f9fc;border:1px solid var(--line);border-radius:10px;margin-bottom:20px}
.metrics div{margin:16px 0;padding:0 20px;border-left:1px solid #d7e0ec}
.metrics div:first-child{border:0}
.metrics b{font:600 26px/1.2 "Segoe UI",sans-serif;display:block}
.metrics span{color:var(--muted);font-size:13px}
.changes{border:1px solid var(--line);border-radius:10px;margin:18px 0;overflow:hidden}
.changes h3{padding:11px 16px;background:#f3f6f9;justify-content:space-between;border-bottom:1px solid var(--line)}
.changes p{margin:11px 16px;font-size:13px}
.changes .count{font-size:13px;font-weight:500;white-space:nowrap}
.amber h3{background:#fff7e6;color:#84440a}
.blue h3{background:#eaf2ff;color:#1645a0}
.green h3{background:#e7f8ef;color:var(--green)}
.grid-title,.diff,.value-row{display:grid;gap:12px;align-items:center}
.grid-title{grid-template-columns:1.5fr 1fr 1.1fr 1.3fr;background:#fbfcfd;padding:9px 16px;font-size:12px;color:var(--muted)}
.diff{grid-template-columns:1.5fr 3.4fr;padding:4px 16px}
.values{grid-column:2}
.value-row{grid-template-columns:1fr 1.1fr 1.3fr;padding:8px 0}
.value-row+.value-row,.diff+.diff,.skip+.skip,.choice+.choice,.conflict+.conflict{border-top:1px solid #e6ebf2}
.old,.action,.skip span{color:var(--muted)}
.new{font-weight:600;display:flex;align-items:center;gap:8px;color:var(--blue-d)}
.new svg{width:14px;color:#7d90a9}
.green .new{color:var(--green)}
.task-name{font-weight:600}
.tid{font:12px/1.5 Consolas,monospace;margin-right:3px}
.action{padding:9px 0}
.skip,.choice{padding:12px 16px}
.skip strong,.skip small{display:block;margin:0 0 3px}
.choice{justify-content:space-between;flex-wrap:wrap;margin:0}
.choice select{width:clamp(160px,35%,300px);min-height:36px;font-size:13px}
.conflict{border:0;min-width:0;margin:10px 16px 18px;padding:0}
.conflict legend{padding:8px 0;font-weight:600}
.conflict-values{display:grid;grid-template-columns:1fr 1.4fr 1.4fr auto;gap:12px;align-items:stretch}
.conflict-values>label,.conflict-values>div{display:flex;align-items:center;padding:10px 12px;gap:3px;border-radius:8px;margin:0;color:#37475d;font-weight:400}
.conflict-values>.was{background:#f6f8fb;align-items:flex-start;flex-direction:column}
.conflict-values label{cursor:pointer;border:1px solid #cfd9e5}
.conflict-values label:has(:checked){background:var(--tint);border-color:#80abf5;color:var(--blue-d)}
.conflict-values label:has(:disabled){background:#f3f5f7;color:#777;cursor:not-allowed}
.conflict-values small{display:block}
.supplement{margin:13px 0}
.dock{background:white;padding:16px 0}
#preview-data input,#preview-data select{scroll-margin-block:110px}
@media(max-width:640px){dialog{padding:18px}}
#review{padding-bottom:8px}
#review-hint{text-align:right;font-size:13px}
#verified{margin-top:15px}
#verified li{margin-bottom:4px}
@media(max-width:800px){
  .product{display:none}
  #steps{gap:6px}
  #steps span{font-size:13px;gap:6px}
  .paper,.report-page{padding:22px}
  .pickers{gap:16px}
  .metrics div{padding:0 14px}
  .conflict-values{grid-template-columns:1fr 1fr}
  .conflict-values>.was{grid-column:1 / -1;flex-direction:row;gap:10px}
  .conflict-values label:last-child{grid-column:1 / -1}
  .grid-title{display:none}
  .diff{display:block;padding:12px 14px}
  .task-name{margin-bottom:4px}
}
@media(max-width:640px){
  header{min-height:56px;padding:9px 13px;gap:6px}
  .brand{font-size:16px;gap:7px}
  .mark{height:28px;width:28px}
  #who{display:none}
  .account{gap:6px}
  main{width:calc(100% - 24px);margin-bottom:15px}
  #steps{margin:19px auto;gap:6px}
  #steps span{flex-direction:column;flex:1;font-size:11.5px;gap:4px}
  #steps span:not(:last-child)::after{display:none}
  #steps b{height:21px;width:21px;font-size:11px}
  h1{font-size:21px}
  .paper,.report-page{padding:18px 15px;border-radius:12px}
  .pickers{display:block;margin:16px 0}
  .picker+.picker{margin-top:15px}
  .list{height:auto;max-height:205px}
  .list .empty{padding:18px 12px}
  .actions{gap:8px;margin-top:14px;padding-top:14px}
  .actions .flex-text{order:-1;flex:0 0 100%;text-align:left!important;font-size:13px}
  .actions button{flex:1;padding:7px 9px}
  .context{font-size:13px}
  .ready{padding:12px;gap:8px}
  .ready>div{min-width:calc(100% - 38px)}
  .ready>.button,.ready>button{flex:1;padding:7px}
  .onboarding{align-items:flex-start;flex-direction:column;gap:5px;margin-top:14px}
  .onboarding svg{display:none}
  .path-row{display:block}
  .metrics{grid-template-columns:1fr 1fr}
  .metrics div{padding:0 12px;margin:10px 0}
  .metrics div:nth-child(odd){border-left:0}
  .metrics b{font-size:23px}
  .value-row{grid-template-columns:1fr 1.2fr;gap:4px;font-size:13px}
  .value-row>span:first-child{font-size:12px;color:var(--muted);grid-column:1 / -1}
  .choice select{width:100%}
  .conflict{margin:10px 10px 14px}
  .conflict-values{gap:7px;grid-template-columns:1fr}
  .conflict-values>label{font-size:13px;padding:8px}
  .changes h3{padding:10px 12px}
  .changes p{margin:10px}
  footer{gap:10px}
}
@media print{
  body{background:white}
  header{min-height:auto}
  .report-page{width:100%;padding:0;box-shadow:none;border:0}
  .changes{overflow:visible}
  .changes h3{break-after:avoid}
  .diff,.conflict,.skip{break-inside:avoid}
  .actions,button,a.button,nav{display:none!important}
}
`;
