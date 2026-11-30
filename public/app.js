import {responseLines} from './stream.js';
import {splitMarkdown,renderBlock,renderMarkdown} from './markdown.js';
import {installTodoPage} from './todo.js';
if(new URLSearchParams(location.search).has('app'))document.body.classList.add('app');
const $=s=>document.querySelector(s), token=$('meta[name=token]').content;
const todoPage=installTodoPage();
// 单行原生顶栏：只把可见按钮的范围交给拖拽层，按钮点击仍由 WKWebView 处理。
// 没有原生桥时（普通浏览器）直接跳过；尺寸或显示状态变化时按帧合并，不轮询。
function initTitlebar(){
 const bridge=window.webkit?.messageHandlers?.boboTitlebar,header=$('header');
 if(!bridge||!document.body.classList.contains('app')||!header)return;
 let scheduled=false,last='';
 function schedule(){
  if(scheduled)return;scheduled=true;
  requestAnimationFrame(()=>{
   scheduled=false;
   const bounds=header.getBoundingClientRect();
   const controls=[...header.querySelectorAll('button,a,input,select,summary')].map(el=>el.getBoundingClientRect()).filter(r=>r.width>0&&r.height>0).map(r=>[r.x-bounds.x,r.y-bounds.y,r.width,r.height]);
   const payload={width:bounds.width,height:bounds.height,controls},key=JSON.stringify(payload);
   if(key!==last){last=key;bridge.postMessage(payload);}
  });
 }
 const sizes=new ResizeObserver(schedule);sizes.observe(header);for(const el of header.children)sizes.observe(el);
 new MutationObserver(schedule).observe(header,{subtree:true,attributes:true,childList:true,characterData:true});
 new MutationObserver(schedule).observe(document.body,{attributes:true,attributeFilter:['class','data-view','data-island-kind']});
 window.addEventListener('resize',schedule);document.fonts?.ready.then(schedule);schedule();
}
initTitlebar();
// 分段控件与标签页的平滑滑动指示块（吸取 magpie 的 .thumb 动效系统）：
// 选中项切换时，背景拇指在选项之间以弹簧物理曲线平滑滑动与缩放，而不是突兀跳变。
function slideSeg(box){
 if(!box)return;
 let th=box.querySelector(':scope > .thumb');
 const fresh=!th;
 if(fresh){
  th=document.createElement('span');
  th.className='thumb';
  box.prepend(th);
 }
 const on=box.querySelector(':scope > [aria-pressed="true"]');
 if(!on||on.offsetWidth===0){
  th.style.opacity='0';
  return;
 }
 const toX=on.offsetLeft,toW=on.offsetWidth;
 if(fresh){
  th.classList.add('still');
  th.style.transform=`translateX(${toX}px)`;
  th.style.width=`${toW}px`;
  th.style.opacity='1';
  void th.offsetWidth;
  th.classList.remove('still');
 }else{
  th.style.opacity='1';
  th.style.transform=`translateX(${toX}px)`;
  th.style.width=`${toW}px`;
 }
}
let segObserver;
if(typeof ResizeObserver!=='undefined'){
 segObserver=new ResizeObserver(entries=>{
  for(const entry of entries){
   if(entry.target.offsetWidth>0)slideSeg(entry.target);
  }
 });
}
function observeSeg(el){
 if(!el)return;
 slideSeg(el);
 segObserver?.observe(el);
}
// 外观：默认跟随系统（prefers-color-scheme 随系统即时切换），也可固定浅色 / 深色；手动选择保存在本机，不改动系统设置。
const themeKey='bobo-theme',legacyThemeKey='skills-theme',themes=['system','light','dark'];
let theme='system',themeTimer=null;try{const stored=localStorage.getItem(themeKey)??localStorage.getItem(legacyThemeKey);if(themes.includes(stored))theme=stored;}catch{}
function applyTheme(){
 document.documentElement.classList.add('theming');
 clearTimeout(themeTimer);
 themeTimer=setTimeout(()=>document.documentElement.classList.remove('theming'),360);
 document.documentElement.dataset.theme=theme==='system'?'':theme;
 for(const b of document.querySelectorAll('[data-theme-value]'))b.setAttribute('aria-pressed',String(b.dataset.themeValue===theme));
 document.querySelectorAll('.theme-switch').forEach(observeSeg);
}
for(const b of document.querySelectorAll('[data-theme-value]'))b.onclick=()=>{theme=b.dataset.themeValue;try{localStorage.setItem(themeKey,theme);}catch{}applyTheme();};
applyTheme();
// 当前一级视图：默认进通知岛（顶栏第一个 tab），另有 Agents / 设备 / 设置（额度已并入通知岛）。当前页操作区按它显示（见 style.css）。
document.body.dataset.view='island';
let skills=[],selected=null,current=null,original='',version=null,loading=false,selectionRun=0,folder=null,mineRoots=[];
// Agents 视图：左栏切换「Agent 视图」或「技能视图」；右侧详情区（技能 / 智能体共用）同一时间只显示一种内容。
let agentsMode='agent',rightPane='agentEmpty';
const rightPaneIds={skillEmpty:'#empty',folder:'#folder',skill:'#detail',agentEmpty:'#agentEmpty',agent:'#agentDetail'};
function showPane(name){rightPane=name;for(const [key,id] of Object.entries(rightPaneIds))$(id).hidden=key!==name;syncBackLink();}
function syncBackLink(){$('#backToFolder').hidden=agentsMode!=='skill'||rightPane!=='skill';}
const emptyPane=()=>agentsMode==='agent'?'agentEmpty':'skillEmpty';
async function api(url,data){const r=await fetch('/api/'+url,{method:data?'POST':'GET',headers:{'x-bobo-token':token,'Content-Type':'application/json'},body:data?JSON.stringify(data):undefined});const b=await r.json();if(!r.ok)throw Error(b.error);return b;}
let toastTimer;function toast(s){$('#toast').textContent=s;$('#toast').hidden=false;clearTimeout(toastTimer);toastTimer=setTimeout(()=>$('#toast').hidden=true,5000);}
function dirty(){return current&&$('#editor').value!==original;}
function leave(){return !dirty()||confirm('当前文件尚未保存，放弃修改？');}
function guard(fn){return async(...args)=>{try{await fn(...args);}catch(e){toast(e.message);}};}
function button(text,cls,fn){const b=document.createElement('button');b.textContent=text;b.className=cls;b.onclick=guard(fn);return b;}
// 启停开关：macOS 观感的开关控件；请求失败时回滚到原状态并提示。
function toggleSwitch(on,label,fn){const wrap=document.createElement('label');wrap.className='switch';wrap.title=label;const input=document.createElement('input');input.type='checkbox';input.checked=on;input.setAttribute('role','switch');input.setAttribute('aria-label',label);const track=document.createElement('span');track.className='switch-track';wrap.append(input,track);input.onchange=async()=>{input.disabled=true;try{await fn(input.checked);}catch(e){input.checked=!input.checked;toast(e.message);}finally{input.disabled=false;}};return wrap;}
const groupState = new Map();
const groupNames = {mattpocock:'Matt Pocock',emilkowalski:'Emil Kowalski',anthropics:'Anthropic',chromedevtools:'Chrome DevTools','vercel-labs':'Vercel','skills.volces.com':'火山引擎',local:'本地技能'};
function groupLabel(key) { return groupNames[key] || key; }
function skillGroup(skill) {
 if(skill?.mine)return {key:'mine:'+skill.mine.root,label:'我的 · '+(skill.mine.name||skill.mine.root.split('/').pop()),mine:skill.mine};
 const owner = skill.source?.split('/')[0] || 'local';
 return {key:owner,label:groupLabel(owner)};
}
function sourceAddress(s){
 const fallback=(!s?.sourceType||s.sourceType==='github')&&/^[\w.-]+\/[\w.-]+$/.test(s?.source||'')?'https://github.com/'+s.source:'';
 try{const u=new URL(s?.sourceUrl||fallback);if(!['http:','https:'].includes(u.protocol))return '';if(u.pathname.endsWith('.git'))u.pathname=u.pathname.slice(0,-4);return u.href;}catch{return '';}
}
function addressOf(s){return s?.mine?.repo?'https://github.com/'+s.mine.repo:sourceAddress(s);}
// 「我的技能」的启用状态：linked 已链接 / disabled 已停用 / missing 未链接 / conflict 名称冲突。
function linkLabel(s){
 if(!s?.mine)return null;
 if(s.mine.mineStatus==='conflict')return '未启用：~/.agents/skills 已有同名技能';
 if(s.mine.mineStatus==='disabled')return '已停用：不会出现在 Agent 的技能列表里';
 if(s.mine.mineStatus==='missing')return '未启用：尚未链接到 ~/.agents/skills';
 return '已链接到 ~/.agents/skills';
}
// 技能详情「安装位置与 Agent」：列出本机已安装且支持的 Agent，标记这个技能在每个 Agent 里的状态，
// 并支持逐个安装 / 移除（通用 Agent 直接读 ~/.agents/skills，没有可管理的链接，只显示状态）。
let agentInfo=null;
async function loadAgentInfo(){try{agentInfo=await api('skill/agents');}catch{}}
const agentStateRank={linked:0,universal:1,other:2,missing:3};
async function toggleAgentLink(s,a,on){
 await api('skill/agent',{id:s.id,agent:a.id,enabled:!on});
 await refresh(true);
 const fresh=skills.find(x=>x.id===s.id);if(fresh){selected=fresh;renderAgentLinks(fresh);}
 toast(on?'已从 '+a.name+' 移除 '+s.name:'已安装到 '+a.name);
}
function renderAgentLinks(s){
 const box=$('#agents');box.replaceChildren();
 const note=text=>{const p=document.createElement('p');p.className='agent-links-note';p.textContent=text;box.append(p);return p;};
 if(!agentInfo){note('正在读取本机 Agent…');loadAgentInfo().then(()=>{if(agentInfo&&selected?.id===s.id)renderAgentLinks(selected);});return;}
 // 未启用的「我的技能」不在 ~/.agents/skills 里，先启用再谈单个 Agent。
 if(s.mine&&s.mine.mineStatus!=='linked'){note(s.mine.mineStatus==='disabled'?'这个技能已停用：先在文件夹视图里打开开关，之后才能安装到各个 Agent。':'这个技能还没有链接到 ~/.agents/skills：先在文件夹视图里「重新链接」或打开开关。');return;}
 // 只装在某个 Agent 目录里、不在 ~/.agents/skills 的技能没有可安装的源，不做逐个安装。
 if(s.inCanonical===false){note('这个技能由其它工具直接装在 Agent 的技能目录里，不在 ~/.agents/skills，无法安装到别处。');return;}
 const live=(agentInfo.agents||[]).filter(a=>a.installed);
 if(!live.length){note('本机还没有检测到已安装的 Agent。');return;}
 const states=new Map((s.agentLinks||[]).map(x=>[x.id,x.state]));
 const summary=document.createElement('p');summary.className='agent-links-summary';
 summary.textContent='本机已安装 '+live.length+' 个受支持的 Agent，这个技能在 '+live.filter(a=>states.has(a.id)).length+' 个里可见。';
 box.append(summary);
 const list=document.createElement('div');list.className='agent-rows';
 const rows=live.map(a=>({a,state:states.get(a.id)||'missing'})).sort((x,y)=>(agentStateRank[x.state]??9)-(agentStateRank[y.state]??9)||x.a.name.localeCompare(y.a.name));
 for(const {a,state} of rows){
  const row=document.createElement('div');row.className='agent-row';row.dataset.state=state;
  const name=document.createElement('span');name.className='agent-name';name.textContent=a.name;name.title=a.dir;
  const mark=document.createElement('span');mark.className='agent-mark';
  mark.textContent=state==='linked'?'已安装':state==='universal'?'通用 · 自动可用':state==='other'?'已有同名内容':'未安装';
  row.append(name,mark);
  if(state==='linked'||state==='missing'){
   const on=state==='linked';
   const b=button(on?'移除':'安装','agent-action'+(on?'':' primary'),async()=>{b.disabled=true;try{await toggleAgentLink(s,a,on);}finally{b.disabled=false;}});
   b.title=(on?'删除 '+a.name+' 技能目录里的这条链接：':'在 '+a.name+' 的技能目录里建立链接：')+a.dir;
   row.append(b);
  }else if(state==='other'){
   row.title='目录里已有同名内容，不是 bobo 建的链接，请手动处理：'+a.dir;
  }
  list.append(row);
 }
 box.append(list);
}
function render() {
 const q=$('#search').value.toLowerCase();
 const rows=skills.filter(s=>[s.name,s.description,s.source,skillGroup(s).label].join(' ').toLowerCase().includes(q));
 $('#count').textContent=`${rows.length} / ${skills.length}`;
 $('#skills').replaceChildren();
 const groups=new Map();
 for(const s of rows){const g=skillGroup(s);if(!groups.has(g.key))groups.set(g.key,{...g,skills:[]});groups.get(g.key).skills.push(s);}
 const priority={mattpocock:0,emilkowalski:1,local:99};
 const rank=g=>g.mine?-1:(priority[g.key]??10);
 // 已链接的目录即使暂时没有技能，也保留在侧边栏，点进去可以新建或重新同步。
 if(!q)for(const r of mineRoots){const key='mine:'+r.path;if(!groups.has(key))groups.set(key,{key,mine:{root:r.path,name:r.name||r.path.split('/').pop(),repo:r.repo||null},label:'我的 · '+(r.name||r.path.split('/').pop()),skills:[]});}
 for(const g of [...groups.values()].sort((a,b)=>rank(a)-rank(b)||a.label.localeCompare(b.label))){
  const section=document.createElement('details');section.className='skill-group'+(folder===g.key?' folder-active':'');section.dataset.group=g.key;if(g.mine)section.dataset.mine='1';
  section.open=q.length>0||(groupState.get(g.key)??g.key===folder);
  const summary=document.createElement('summary');
  // 点击分组行的任意位置（三角、名称、空白）都同时做两件事：选中该分组并切换展开/收起。
  const activate=()=>openFolder(g.key,!section.open);
  const toggle=document.createElement('button');toggle.type='button';toggle.className='group-toggle';toggle.textContent='▸';toggle.title='选中该分组并展开或收起';toggle.setAttribute('aria-label','展开或收起分组');toggle.setAttribute('aria-expanded',String(section.open));
  toggle.onclick=e=>{e.preventDefault();e.stopPropagation();activate();};
  section.ontoggle=()=>{toggle.setAttribute('aria-expanded',String(section.open));if(!q)groupState.set(g.key,section.open);};
  const label=document.createElement('button');label.className='group-label';label.textContent=g.label;
  label.onclick=e=>{e.preventDefault();e.stopPropagation();activate();};
  summary.onclick=e=>{e.preventDefault();activate();};
  const count=document.createElement('span');count.className='group-count';count.textContent=g.skills.length;
  summary.append(toggle,label,count);section.append(summary);
  const items=document.createElement('div');items.className='group-items';
  for(const s of g.skills.sort((a,b)=>a.name.localeCompare(b.name))){
   const b=button('',`skill-item ${selected?.id===s.id?'selected':''}`,()=>choose(s));
   b.title=s.description||s.name;const strong=document.createElement('strong');strong.textContent=s.name;b.append(strong);
   if(s.mine&&s.mine.mineStatus&&s.mine.mineStatus!=='linked'){const tag=document.createElement('span');tag.className='badge'+(s.mine.mineStatus==='conflict'?' conflict':'');tag.textContent=s.mine.mineStatus==='conflict'?'冲突':s.mine.mineStatus==='disabled'?'已停用':'未启用';b.append(tag);}
   items.append(b);
  }
  section.append(items);$('#skills').append(section);
 }
 if(!rows.length){const p=document.createElement('p');p.textContent='没有匹配的技能';p.className='muted';$('#skills').append(p);}
}
function folderRows(){return skills.filter(s=>skillGroup(s).key===folder);}
function mineRootFor(key){
 const root=typeof key==='string'&&key.startsWith('mine:')?key.slice(5):null;
 if(!root)return null;
 const r=mineRoots.find(x=>x.path===root);
 return {root,name:r?.name||root.split('/').pop(),repo:r?.repo||null};
}
// 目录信息优先取技能自带的 mine 字段，空目录也能靠 mineRoots 拿到名称。
function folderInfo(){
 const rows=folderRows();
 if(rows.length)return skillGroup(rows[0]);
 const mine=mineRootFor(folder);
 return mine?{key:folder,label:'我的 · '+mine.name,mine}:{key:folder,label:folder};
}
function folderMine(){return folderInfo().mine||null;}
function showFolderView(){showPane('folder');}
function showDetailView(){showPane('skill');}
function markFolder(key){for(const el of document.querySelectorAll('#skills .skill-group'))el.classList.toggle('folder-active',el.dataset.group===key);}
// 选中某个分组并显示它的文件夹视图；open 决定选中后该分组是展开还是收起（点已展开的分组就收起来）。
function openFolder(key,open=true){
 if(!leave())return;
 folder=key;selected=null;current=null;selectionRun++;dropAgentSelection();
 groupState.set(key,open);showFolderView();render();renderFolder();
}
function updateFolderActions(){
 const mine=folderMine();
 $('#folderUpdate').hidden=!!mine;$('#folderRelink').hidden=!mine;$('#folderSync').hidden=!mine;$('#folderNew').hidden=!mine;$('#folderManage').hidden=!mine;
 $('#folderSync').textContent=mine?.repo?'推送更新':'同步到 GitHub';
}
function renderFolder(){
 const rows=folderRows().sort((a,b)=>a.name.localeCompare(b.name));
 const mine=folderMine();
 $('#folderName').textContent=folderInfo().label;
 $('#folderMeta').textContent=rows.length+' 个技能'+(mine?' · '+mine.root:'');
 $('#folderRemove').disabled=!rows.length;
 $('#folderUpdate').disabled=!rows.some(s=>s.source);
 updateFolderActions();
 $('#folderSkills').replaceChildren();
 for(const s of rows){
  const cell=document.createElement('div');cell.className='folder-skill-cell';
  const card=button('','folder-skill'+(selected?.id===s.id?' selected':''),()=>choose(s));
  card.title=s.description||s.name;const strong=document.createElement('strong');strong.textContent=s.name;
  const small=document.createElement('small');small.textContent=s.description||s.source||'本地技能';
  card.append(strong,small);cell.append(card);
  // 「我的技能」按需启停：停用只删除 ~/.agents/skills 里的链接，源文件保留。
  if(mine&&s.mine){
   const on=s.mine.mineStatus==='linked';
   card.classList.add('has-switch');
   cell.append(toggleSwitch(on,(on?'停用 ':'启用 ')+s.name,async enabled=>{
    await api('sources/toggle',{path:s.mine.root,name:s.name,enabled});
    await refresh(true);
    toast(s.name+(enabled?' 已启用':' 已停用'));
   }));
  }
  $('#folderSkills').append(cell);
 }
 const unlinked=mine?rows.filter(s=>s.mine?.mineStatus&&s.mine.mineStatus!=='linked'&&s.mine.mineStatus!=='disabled'):[];
 if(unlinked.length){
  const p=document.createElement('p');p.className='folder-warning';
  p.textContent='未启用 '+unlinked.length+' 个：'+unlinked.map(s=>s.name+(s.mine.mineStatus==='conflict'?'（与 ~/.agents/skills 里的同名技能冲突）':'')).join('、')+'。点「重新链接」重试；冲突需要先重命名或删除同名技能。';
  $('#folderSkills').append(p);
 }
 const paused=mine?rows.filter(s=>s.mine?.mineStatus==='disabled'):[];
 if(paused.length){
  const p=document.createElement('p');p.className='folder-note';
  p.textContent='已停用 '+paused.length+' 个：'+paused.map(s=>s.name).join('、')+'。打开卡片右上角的开关恢复链接，源文件不受影响。';
  $('#folderSkills').append(p);
 }
 if(!rows.length){const p=document.createElement('p');p.textContent='此文件夹下没有技能';p.className='muted';$('#folderSkills').append(p);}
}
async function refresh(force=false,initial=false){try{const snapshot=initial?await api('startup'):null;skills=snapshot?snapshot.skills:await api('skills'+(force?'?refresh=1':''));try{mineRoots=await api('sources/roots');}catch{}if(!agentInfo)await loadAgentInfo();if(snapshot?.cached)setTimeout(()=>guard(()=>refresh(true))(),0);render();renderAgentList();if(selected&&!skills.some(s=>s.id===selected.id)){selected=null;current=null;if(rightPane==='skill')showPane(emptyPane());}else if(selected){selected=skills.find(s=>s.id===selected.id);}if(rightPane==='folder')renderFolder();}catch(e){$('#count').textContent='加载失败';throw e;}}
// 点击技能（两种筛选共用）：离开前先处理两边未保存的修改；openSkill 只负责显示，轮询 / 删文件后的刷新直接调它。
async function choose(s){if(!leave()||!agentLeave())return;await openSkill(s);}
async function openSkill(s){const run=++selectionRun;dropAgentSelection();selected=s;folder=skillGroup(s).key;showDetailView();markFolder(folder);$('#backToFolder').textContent='← 返回 '+folderInfo().label;$('#reader').scrollTop=0;groupState.set(folder,true);current=null;$('#name').textContent=s.name;$('#originText').textContent=s.mine?('我的技能 · '+(s.mine.repo||'未同步 GitHub')):(s.source||'本地技能');$('#description').textContent=s.description||'此技能暂未提供描述。';$('#location').textContent=s.mine?s.mine.root+'（'+linkLabel(s)+'）':s.path;renderAgentLinks(s);$('#updateOne').disabled=!s.source||!!s.mine;const address=addressOf(s);$('#sourceLink').hidden=!address;$('#sourceLink').textContent=address.includes('github.com')?'在 GitHub 打开 ↗':'打开来源 ↗';readerData=null;readerSkill=s.id;readerFile=null;bilingual=false;summaryExpanded=false;$('#summaryStatus').hidden=true;setView('read');render();renderAgentList();try{const files=await api('tree?id='+s.id);if(run!==selectionRun)return;renderTree(files,true);}catch(e){if(run!==selectionRun)return;renderTree([],true,e.message);}await openFile('SKILL.md',true);}
// 文件树：把平铺路径还原成目录层级，文件夹行可点击展开/折叠。默认全部收起，只自动展开当前文件所在的目录。
const openDirs=new Set();
function buildTree(files){
 const root={dirs:new Map(),files:[]};
 for(const f of files){
  const parts=f.path.split('/');let node=root;
  for(const name of parts.slice(0,-1)){
   if(!node.dirs.has(name))node.dirs.set(name,{dirs:new Map(),files:[]});
   node=node.dirs.get(name);
  }
  node.files.push({name:parts.at(-1),path:f.path});
 }
 return root;
}
function treeRow(name,path,isDir,depth){
 const row=document.createElement('button');row.type='button';row.className='file'+(isDir?' dir':'');row.dataset.path=path;row.title=path;row.style.setProperty('--depth',depth);
 if(isDir){const caret=document.createElement('span');caret.className='caret';const label=document.createElement('span');label.className='label';label.textContent=name;row.append(caret,label);}
 else{row.textContent=name;row.classList.toggle('selected',current===path);}
 return row;
}
function drawTree(parent,node,depth,prefix){
 for(const [name,child] of [...node.dirs].sort((a,b)=>a[0].localeCompare(b[0]))){
  const path=prefix?prefix+'/'+name:name,row=treeRow(name,path,true,depth),kids=document.createElement('div');kids.className='tree-kids';
  const open=openDirs.has(path);kids.hidden=!open;row.setAttribute('aria-expanded',String(open));
  row.onclick=()=>{const next=!openDirs.has(path);if(next)openDirs.add(path);else openDirs.delete(path);kids.hidden=!next;row.setAttribute('aria-expanded',String(next));};
  drawTree(kids,child,depth+1,path);parent.append(row,kids);
 }
 const rank=f=>f.name==='SKILL.md'?0:1;
 for(const f of [...node.files].sort((a,b)=>rank(a)-rank(b)||a.name.localeCompare(b.name))){
  const row=treeRow(f.name,f.path,false,depth);row.onclick=guard(()=>openFile(f.path));parent.append(row);
 }
}
function renderTree(files,reset=false,error){
 if(reset)openDirs.clear();
 if(current)expandDirs(current);
 const tree=$('#tree');tree.replaceChildren();
 if(error){const p=document.createElement('p');p.className='muted';p.textContent=error;tree.append(p);return;}
 drawTree(tree,buildTree(files),0,'');
}
// 展开某个文件的全部上级目录，保证它一定可见（当前文件、刚新建的文件）。
function expandDirs(file){const parts=file.split('/');for(let i=1;i<parts.length;i++)openDirs.add(parts.slice(0,i).join('/'));}
async function openFile(file,skip=false){if(!skip&&!leave())return;const id=selected.id,run=++selectionRun;$('#editor').value='';$('#editor').disabled=true;$('#save').disabled=true;current=null;try{const f=await api('file?id='+id+'&path='+encodeURIComponent(file));if(run!==selectionRun)return;current=file;original=f.content;version=f.version;$('#filename').textContent=file;$('#editor').value=f.content;$('#editor').disabled=false;$('#dirty').textContent='';$('#fileInfo').textContent=f.content.split('\n').length+' 行';$('#deleteFile').disabled=file==='SKILL.md';for(const b of $('#tree').querySelectorAll('.file:not(.dir)'))b.classList.toggle('selected',b.dataset.path===file);await loadReader(id,file,readerSkill!==id||readerFile!==file||!readerData);}catch(e){if(run===selectionRun){$('#filename').textContent=file;$('#editor').value=e.message;renderReader();}throw e;}}
$('#editor').oninput=()=>{$('#save').disabled=!dirty();$('#dirty').textContent=dirty()?'未保存':'';};
$('#save').onclick=guard(async()=>{if(!current)return;const content=$('#editor').value;const r=await api('file',{id:selected.id,path:current,content,version});original=content;version=r.version;$('#editor').oninput();await loadReader(selected.id,current,true);toast('已保存，原文件已备份');});
$('#search').oninput=render;$('#finder').onclick=guard(()=>api('open',{id:selected.id}));$('#sourceLink').onclick=guard(()=>{const u=addressOf(selected);if(u)return api('open',{url:u});});
$('#backToFolder').onclick=()=>{if(folder)openFolder(folder);};
$('#folderRefresh').onclick=guard(async()=>{await refresh(true);if(rightPane==='folder'){renderFolder();markFolder(folder);}});
$('#folderFinder').onclick=guard(()=>{const mine=folderMine();return mine?api('open',{dir:mine.root}):api('open',{group:folder});});
$('#folderRelink').onclick=guard(async()=>{const mine=folderMine();if(!mine)return;const rep=await api('sources/link',{path:mine.root});await refresh(true);toast(rep.linked.length||rep.removed.length?'已链接 '+rep.linked.length+' 个、清理 '+rep.removed.length+' 个':'链接已是最新');});
$('#folderSync').onclick=guard(async()=>{const mine=folderMine();if(!mine)return;await openSync(mine.root);});
$('#folderNew').onclick=guard(async()=>{const mine=folderMine();if(!mine)return;await createMineSkill(mine.root);});
$('#folderUpdate').onclick=guard(async()=>{if(folderMine())return;const rows=folderRows();if(!rows.length)return;if(!confirm('更新「'+folderInfo().label+'」下的全部 '+rows.length+' 个技能？本地修改会先备份。'))return;await execute(['update',...rows.map(s=>s.name),'-g'],folder);});
$('#folderRemove').onclick=guard(async()=>{
 const rows=folderRows();if(!rows.length)return;const mine=folderMine();
 if(mine){
  if(!confirm('确定删除「'+folderInfo().label+'」下的全部 '+rows.length+' 个技能？源目录里的文件将被永久删除。\n\n'+rows.map(s=>s.name).join('、')))return;
  for(const s of rows)await api('sources/delete',{path:mine.root,name:s.name});
  folder=null;selected=null;current=null;showPane(emptyPane());await refresh(true);render();toast('已删除 '+rows.length+' 个技能');
  return;
 }
 if(!confirm('确定删除「'+folderInfo().label+'」下的全部 '+rows.length+' 个技能？此操作直接删除、不进行备份。\n\n'+rows.map(s=>s.name).join('、')))return;
 await execute(['remove',...rows.map(s=>s.name),'-g'],folder);
});
// 任务输出抽屉：默认收起，右下角的小凸起按钮点击展开或折叠；只读，不能再输入命令。
// 由按钮操作自动拉起的（auto）在结束后自动收起；用户手动拉起的保持展开，不自动收起。
let consoleTimer,consoleAuto=false,consoleSuppressClose=false;
function setConsole(open,auto=false){clearTimeout(consoleTimer);consoleAuto=open&&auto;$('#console').classList.toggle('open',open);const h=$('#consoleHandle');h.setAttribute('aria-expanded',String(open));h.textContent=(open?'⌄':'⌃')+' 任务输出';}
// 操作触发时展开：已经在展开状态（多为用户手动打开）就不改动，避免把手动抽屉变成自动收起。
// 同时忽略「触发本次打开的那一下点击」，免得它顺着冒泡被下面的外部点击监听立刻收掉。
function showConsole(){consoleSuppressClose=true;setTimeout(()=>{consoleSuppressClose=false;},0);if(!$('#console').classList.contains('open'))setConsole(true,true);}
$('#consoleHandle').onclick=()=>setConsole(!$('#console').classList.contains('open'));$('#closeConsole').onclick=()=>setConsole(false);
// 点击面板和右下角开关以外的任意地方收起面板。
document.addEventListener('click',e=>{if(consoleSuppressClose||!$('#console').classList.contains('open'))return;if(e.target.closest?.('#console')||e.target.closest?.('#consoleHandle'))return;setConsole(false);});
// 「更多」菜单：选中任一项、点击面板以外或按 Esc 都收起。
// 点击某个 summary 时跳过它自己，否则会先被这里关掉、再被 details 的默认行为打开。
function closeMenus(except){for(const m of document.querySelectorAll('details.menu[open]'))if(m!==except)m.open=false;}
for(const m of document.querySelectorAll('details.menu'))m.addEventListener('click',e=>{if(e.target.closest('.menu-panel button'))closeMenus();});
document.addEventListener('click',e=>closeMenus(e.target.closest?.('details.menu')));
document.addEventListener('keydown',e=>{if(e.key==='Escape')closeMenus();});
function busyUI(value){loading=value;for(const id of ['updateOne','remove','submitAdd','folderRemove','folderUpdate','folderFinder','folderRefresh','folderRelink','folderSync','folderNew'])$('#'+id).disabled=value;}
async function execute(args,group){if(loading)throw Error('请等待当前操作完成');if(!leave())return;showConsole();await api('command',{args,group});busyUI(true);await poll();}
async function poll(){try{const j=await api('job');if(!j)return;$('#output').textContent=j.output.replace(/\x1b\[[0-?]*[ -/]*[@-~]/g,'');$('#output').scrollTop=$('#output').scrollHeight;$('#jobStatus').textContent=j.running?'运行中…':j.code===0?'完成':'失败';busyUI(j.running);if(j.running)setTimeout(poll,650);else{await refresh(true);if(selected&&!dirty())await openSkill(selected);toast(j.code===0?'操作完成':'操作失败，请查看任务输出');if(consoleAuto)consoleTimer=setTimeout(()=>setConsole(false),2000);}}catch(e){busyUI(false);toast(e.message);}}
$('#updateOne').onclick=guard(()=>{if(confirm('更新 '+selected.name+'？本地修改会先备份。'))return execute(['update',selected.name,'-g']);});
async function deleteMineSkill(s){
 if(!confirm('确定删除技能 '+s.name+'？源目录与 ~/.agents/skills 里的链接都会被永久删除。\n\n'+s.mine.root))return;
 await api('sources/delete',{path:s.mine.root,name:s.name});
 await refresh(true);
 if(agentsMode==='skill'&&folder&&folderRows().length)openFolder(folder);
 else{folder=null;selected=null;current=null;showPane(emptyPane());render();}
 toast('已删除 '+s.name);
}
$('#remove').onclick=guard(()=>{if(selected.mine)return deleteMineSkill(selected);if(confirm('确定直接删除技能 '+selected.name+' 及其全部文件与 Agent 链接？此操作不进行备份。'))return execute(['remove',selected.name,'-g']);});
$('#add').onclick=()=>$('#addDialog').showModal();$('#cancelAdd').onclick=()=>$('#addDialog').close();
$('#addMode').onchange=()=>{const mode=$('#addMode').value;$('#skillField').hidden=mode!=='add';$('#addHint').hidden=mode!=='add';$('#package').placeholder=mode==='init'?'my-skill':'mattpocock/skills@code-review';};
$('#addForm').onsubmit=guard(async e=>{e.preventDefault();const mode=$('#addMode').value,value=$('#package').value.trim();if(!value)return;const args=[mode,value];if(mode==='add'&&$('#skillName').value.trim())args.push('--skill',$('#skillName').value.trim());$('#addDialog').close();await execute(args);});
$('#newFile').onclick=guard(async()=>{if(!leave())return;const file=prompt('新文件路径，例如 references/notes.md');if(!file)return;await api('file',{id:selected.id,path:file,content:'',create:true});expandDirs(file);renderTree(await api('tree?id='+selected.id));await openFile(file,true);setView('edit');toast('文件已创建');});
$('#deleteFile').onclick=guard(async()=>{if(!current||!confirm('删除文件 '+current+'？原文件会备份。'))return;await api('file',{id:selected.id,path:current,version,delete:true});current=null;await openSkill(selected);toast('文件已删除');});
window.addEventListener('beforeunload',e=>{if(dirty()||agentDirty()){e.preventDefault();e.returnValue='';}});window.addEventListener('keydown',e=>{if((e.metaKey||e.ctrlKey)&&e.key==='s'){e.preventDefault();if(agentDirty())$('#agentSave').click();else if(dirty())$('#save').click();}});
window.addEventListener('keydown',e=>{if((e.metaKey||e.ctrlKey)&&e.key===','){e.preventDefault();guard(()=>switchView('settings'))();}});


let readerData=null,readerSkill=null,readerFile=null,readerRun=0,view='read',bilingual=false,summaryExpanded=false,contentRenderKey='',summaryRenderKey='',resumeTimer;
const activeAI=new Map();
const activeKey=(id,file)=>id+'\n'+(file||'SKILL.md');
function updateKeyField(){$('#aiManualKey').hidden=$('#aiKeySource').value!=='manual';}
async function loadAISettings(){
 const c=await api('ai/settings');
 $('#aiBaseUrl').value=c.baseUrl;$('#aiModel').value=c.model;$('#aiKeySource').value=c.keySource;
 $('#aiKey').value='';$('#aiKey').placeholder=c.hasSavedKey?'已保存，留空保持不变':'输入 API Key';
 $('#aiClearKey').disabled=!c.hasSavedKey;
 $('#aiKeyStatus').textContent=(c.keyAvailable?'可用：':'未就绪：')+c.source;
 updateKeyField();
 await loadAIUsage();
}
async function loadAIUsage(){
 const data=await api('ai/usage');renderDeepSeekLedger(data.deepseek,data.error);
 const number=v=>Number(v||0).toLocaleString('zh-CN');
 const money=v=>v>0&&v<0.0001?'< ¥0.0001':'¥'+Number(v||0).toLocaleString('zh-CN',{minimumFractionDigits:4,maximumFractionDigits:4});
 const cost=value=>!value.requests?'¥0.0000':!value.pricedRequests?'—':Math.abs(value.costCnyMax-value.costCnyMin)<1e-10?money(value.costCnyMin):money(value.costCnyMin)+'–'+money(value.costCnyMax);
 const note=(cell,text)=>{const small=document.createElement('small');small.textContent=text;cell.append(small);};
 const row=(label,value)=>{
  const tr=document.createElement('tr'),th=document.createElement('th');th.scope='row';th.textContent=label;tr.append(th);
  for(const key of ['input','output','total']){
   const td=document.createElement('td');td.textContent=value.unmeasured&&!value.measured?'—':number(value[key]);
   if(key==='input'){
    note(td,value.cacheRate===null?'缓存命中 —':'缓存命中 '+number(value.cachedInput));
    note(td,'累计命中率 '+(value.cacheRate===null?'—':(value.cachePartial?'≥':'')+(value.cacheRate*100).toFixed(1)+'%'));
   }
   tr.append(td);
  }
  const td=document.createElement('td');td.textContent=cost(value);if(value.unpricedRequests)note(td,value.unpricedRequests+' 次未估算');tr.append(td);return tr;
 };
 $('#aiUsageRows').replaceChildren(...data.features.filter(f=>['butler','skill:summary','skill:translate'].includes(f.id)||f.requests).map(f=>{
  const tr=row(f.label,f),note=document.createElement('small');note.textContent=f.requests?f.measured+' 次已计量'+(f.unmeasured?' · '+f.unmeasured+' 次未提供用量':''):'尚无请求';tr.firstChild.append(note);return tr;
 }));
 $('#aiUsageTotals').replaceChildren(row('今日合计',data.today),row('累计合计',data.total));
 const latest=data.features.filter(f=>f.requests).map(f=>{
  const p=document.createElement('p');p.className='hint';const value=f.lastRequest;
  if(!value){p.textContent=f.label+'最近一次：旧记录无单次明细，下次调用后更新。';return p;}
  const fee=value.costCnyMin===null?'—':Math.abs(value.costCnyMax-value.costCnyMin)<1e-10?money(value.costCnyMin):money(value.costCnyMin)+'–'+money(value.costCnyMax);
  p.textContent=f.label+'最近一次：输入 '+(value.input===null?'—':number(value.input))+'，输出 '+(value.output===null?'—':number(value.output))+'；缓存命中 '+(value.cachedInput===null?'—':number(value.cachedInput))+'（'+(value.cacheRate===null?'—':(value.cacheRate*100).toFixed(1)+'%')+'）；估算 '+fee+'。';return p;
 });
 $('#aiUsageLatest').replaceChildren(...latest);
 $('#aiUsageNote').textContent='自 '+new Date(data.since).toLocaleDateString('zh-CN')+' 起，统计通过 bobo 发出的实际用量；命中本地缓存不增加用量。';
 const explanation=(data.error?data.error+'。':'')+(data.total.unmeasured?'另有 '+data.total.unmeasured+' 次请求未提供用量，未计入 token 合计。':'用量依据接口返回的 usage。')+' 命中率按已计量输入统计，缓存信息不完整时显示下限。输出含思考 '+number(data.total.reasoning)+' tokens。费用仅估算已识别的 DeepSeek 请求；旧记录与其他接口未计入。';
 const source=document.createElement('a');source.href=data.pricing.source;source.target='_blank';source.rel='noopener noreferrer';source.textContent='DeepSeek 官方价格';
 $('#aiUsageDetail').replaceChildren(document.createTextNode(explanation+' 按 '+data.pricing.updatedAt+' 的 '),source,document.createTextNode(' 计算；高峰或缓存信息不明时显示区间，实际扣费以平台账单为准。'));
}
$('#aiUsageRefresh').onclick=guard(loadAIUsage);
$('#aiKeySource').onchange=updateKeyField;
async function saveAISettings(clearKey=false){
 const c=await api('ai/settings',{baseUrl:$('#aiBaseUrl').value,model:$('#aiModel').value,keySource:$('#aiKeySource').value,apiKey:$('#aiKey').value,clearKey});
 $('#aiKey').value='';return c;
}
$('#aiSettingsForm').onsubmit=guard(async e=>{e.preventDefault();$('#aiSaveSettings').disabled=true;try{const c=await saveAISettings();toast(c.keyAvailable?'AI 设置已保存':'设置已保存；尚未检测到 Key');}finally{$('#aiSaveSettings').disabled=false;}});
$('#aiClearKey').onclick=guard(async()=>{await saveAISettings(true);await loadAISettings();toast('已清除手动保存的 Key');});

// 「设置」页：左侧分类导航 + 右侧分区卡片。刘海与菜单栏相关的开关已搬到「通知岛」视图（见 renderIslandSettings）。
const settingsPanes=['general','appearance','ai','about'];
let settingsPane='general';
function showSettingsPane(name){
 const next=settingsPanes.includes(name)?name:settingsPanes[0];
 settingsPane=next;
 for(const p of document.querySelectorAll('#settingsWorkspace [data-pane]'))p.hidden=p.dataset.pane!==next;
 for(const b of document.querySelectorAll('#settingsWorkspace [data-settings-pane]'))b.setAttribute('aria-pressed',String(b.dataset.settingsPane===next));
 $('#settingsActions').hidden=next!=='ai';
 if(next==='general')loadLoginItemSettings();
 if(next==='ai')loadAIUsage().catch(e=>$('#aiUsageDetail').textContent=e.message);
 if(next==='appearance')requestAnimationFrame(()=>document.querySelectorAll('#settingsWorkspace .theme-switch').forEach(observeSeg));
}
for(const b of document.querySelectorAll('#settingsWorkspace [data-settings-pane]'))b.onclick=()=>showSettingsPane(b.dataset.settingsPane);

// bobo 自身的登录项由 macOS 管理，和「设备 → awake」的自动开启保持唤醒分别设置。
let loginItemSettings=null,loginItemRun=0,loginItemSaving=false,loginItemError='';
function renderLoginItemSettings(){
 const row=$('#rowLaunchAtLogin');row.querySelector('.switch')?.remove();
 const control=toggleSwitch(loginItemSettings?.registered===true,'登录时自动启动 bobo',async enabled=>{
  ++loginItemRun;loginItemSaving=true;loginItemError='';
  try{loginItemSettings=await api('app/login-item',{enabled});}
  catch(e){loginItemError=e.message;throw e;}
  finally{loginItemSaving=false;renderLoginItemSettings();}
 });
 control.querySelector('input').disabled=loginItemSaving||loginItemSettings?.supported!==true;
 row.append(control);
 $('#launchAtLoginNote').textContent=loginItemError||loginItemSettings?.reason||'正在读取系统登录项状态…';
 $('#launchAtLoginSettings').hidden=loginItemSettings?.requiresApproval!==true;
 $('#launchAtLoginSettings').disabled=loginItemSaving;
}
async function loadLoginItemSettings(){
 if(loginItemSaving)return;
 const run=++loginItemRun;
 try{const value=await api('app/login-item');if(run!==loginItemRun)return;loginItemSettings=value;loginItemError='';}
 catch(e){if(run!==loginItemRun)return;loginItemSettings=null;loginItemError=e.message;}
 renderLoginItemSettings();
}
$('#launchAtLoginSettings').onclick=guard(async()=>{
 ++loginItemRun;loginItemSaving=true;renderLoginItemSettings();
 try{loginItemSettings=await api('app/login-item',{openSettings:true});loginItemError='';}
 catch(e){loginItemError=e.message;throw e;}
 finally{loginItemSaving=false;renderLoginItemSettings();}
});
window.addEventListener('focus',()=>{
 if(islandView==='settings'&&settingsPane==='general')loadLoginItemSettings();
});
renderLoginItemSettings();

// 更新入口在右上角的版本按钮（#appVersion）：默认显示版本号，检查中 / 下载中 / 已就绪会直接变成对应状态，
// 点它执行「检查更新」或「重启并更新」；设置页只保留 app 信息，更新说明放在重启确认框里。
let appInfo=null,appTimer=null,readyNotified='';
const fallbackRepo='https://github.com/ohmyangboy/bobo';
async function loadApp(){
 appInfo=await api('app');
 renderVersion();renderAbout();
}
function renderVersion(){
 if(!appInfo)return;
 const state=appInfo.state||{},release=state.release||{};
 const button=$('#appVersion'),version='v'+appInfo.version;
 let text=version,title='当前版本 '+version;
 if(state.kind==='checking'){text='检查更新…';title='正在检查更新';}
 else if(state.kind==='downloading'){const percent=Math.round((state.progress||0)*100);text=(release.displayVersion||'新版本')+' '+percent+'%';title='正在下载 '+(release.displayVersion||'')+'（'+percent+'%）';}
 else if(state.kind==='ready'){text=(release.displayVersion||'新版本')+' 已就绪';title='点击重启并安装 '+(release.displayVersion||'');}
 else if(state.kind==='installing'){text='正在重启…';title='正在重启安装';}
 else if(state.kind==='failed'){title=state.message||'检查更新失败';}
 button.textContent=text;
 button.title=title;
 button.classList.toggle('has-update',['available','downloading','ready'].includes(state.kind));
 button.classList.toggle('is-busy',state.kind==='checking'||state.kind==='downloading');
 button.classList.toggle('is-ready',state.kind==='ready'||state.kind==='installing');
 button.classList.toggle('is-error',state.kind==='failed');
 // 下载好时提醒一次（每次页面加载最多一次）：告诉用户点右上角就能重启安装。
 if(state.kind==='ready'&&release.displayVersion&&readyNotified!==release.displayVersion){
  readyNotified=release.displayVersion;
  toast(release.displayVersion+' 已下载好，点右上角版本号重启安装');
 }
}
function renderAbout(){
 if(!appInfo)return;
 $('#aboutVersion').textContent='v'+appInfo.version;
 $('#aboutBuild').textContent=Number(appInfo.build)>0?'Build '+appInfo.build:'';
}
// 版本与更新状态靠轮询（内存接口，成本极低）：页面打开时每 2 秒一次，切到后台暂停。
function startAppPolling(){
 if(appTimer)return;
 const tick=()=>loadApp().catch(()=>{});
 tick();
 appTimer=setInterval(tick,2000);
 // 主窗口恢复时顺带检查新版；服务端会限制自动请求的频率。
 api('update/check',{auto:true}).then(info=>{appInfo=info;renderVersion();renderAbout();}).catch(()=>{});
}
function stopAppPolling(){if(appTimer){clearInterval(appTimer);appTimer=null;}}
document.addEventListener('visibilitychange',()=>setWindowActive(nativeWindowActive&&!document.hidden));
const openRepo=()=>api('open',{url:appInfo?.repoUrl||fallbackRepo});
$('#repoLink').onclick=guard(()=>openRepo());
$('#aboutRepo').onclick=guard(()=>openRepo());
$('#aboutReleases').onclick=guard(()=>api('open',{url:appInfo?.releasesUrl||(fallbackRepo+'/releases')}));
$('#aboutIssues').onclick=guard(()=>api('open',{url:(appInfo?.repoUrl||fallbackRepo)+'/issues/new/choose'}));
// 版本按钮：已下载好 → 重启安装；其余状态 → 检查更新（下载中 / 检查中给提示）。
$('#appVersion').onclick=guard(async()=>{
 if(!appInfo)return;
 const state=appInfo.state||{};
 if(!appInfo.canUpdate){toast('当前以源码运行；应用内更新只在安装版可用');return;}
 if(state.kind==='ready'){
  const release=state.release||{};
  const notes=(release.notes||'').split('\n').filter(line=>line.trim()&&!line.startsWith('**Full Changelog**')).slice(0,6).join('\n');
  if(!confirm('重启并安装 '+release.displayVersion+'？bobo 会退出，几秒后重新打开。'+(notes?'\n\n'+notes:'')))return;
  appInfo={...appInfo,...await api('update/install',{})};
  renderVersion();
  toast('正在重启安装，几秒后自动回来');
  return;
 }
 if(state.kind==='installing'){toast('正在重启安装…');return;}
 if(state.kind==='downloading'){toast('正在后台下载 '+(state.release?.displayVersion||'新版本')+'（'+Math.round((state.progress||0)*100)+'%）');return;}
 if(state.kind==='checking'){toast('正在检查更新…');return;}
 appInfo={...appInfo,...await api('update/check',{})};
 renderVersion();
 const kind=appInfo.state.kind;
 toast(kind==='upToDate'||kind==='idle'?'已是最新版本':kind==='failed'?(appInfo.state.message||'检查更新失败'):'发现新版本，正在后台下载');
});

function setView(next){
 view=next;$('#reader').hidden=next!=='read';$('#editor').hidden=next!=='edit';
 $('#readView').setAttribute('aria-pressed',String(next==='read'));$('#editView').setAttribute('aria-pressed',String(next==='edit'));
 $('#save').hidden=next!=='edit';$('#deleteFile').hidden=next!=='edit';
 if(next==='read')renderReader();
}
let readerFrame;
function queueReaderRender(){if(readerFrame)return;readerFrame=requestAnimationFrame(()=>{readerFrame=null;renderReader();});}
// 按段落渲染原文与译文（技能与智能体共用）：metadata 收进折叠块（默认展开，保留用户的折叠状态），可翻译段落上下对照。
function renderPairs(blocks,translation,pending,bilingual,metadataLabel,metadataOpen=true){
 const frag=document.createDocumentFragment();
 for(const block of blocks){
  const pair=document.createElement('section');pair.className='reading-block';pair.dataset.paragraph=block.id;
  if(block.type==='metadata'){
   const details=document.createElement('details');details.className='frontmatter';const label=document.createElement('summary');label.textContent=metadataLabel;details.append(label,renderBlock(block));
   if(bilingual&&translation?.segments[block.id]){const translated=document.createElement('div');translated.className='translated';renderMarkdown(translated,translation.segments[block.id]);details.append(translated);}
   details.open=!!metadataOpen;pair.append(details);
  }else{
   const source=document.createElement('div');source.className='original';source.append(renderBlock(block));pair.append(source);
   if(bilingual&&!['code','rule'].includes(block.type)){
    const translated=document.createElement('div');translated.className='translated';translated.lang='zh-CN';
    if(translation?.segments[block.id])renderMarkdown(translated,translation.segments[block.id]);
    else{translated.classList.add('translation-pending');translated.textContent=pending==='translate'?'翻译中…':'待翻译';}
    pair.append(translated);
   }
  }
  frag.append(pair);
 }
 return frag;
}
function renderReader(){
 const isSkill=current==='SKILL.md',loaded=!!(readerData&&readerFile===current);
 $('#summaryCard').hidden=!isSkill;$('#translationBar').hidden=!current||!bilingual;
 $('#summarize').setAttribute('aria-pressed',String(isSkill&&summaryExpanded));$('#translate').setAttribute('aria-pressed',String(bilingual));
 const blocks=loaded?readerData.blocks:splitMarkdown($('#editor').value);
 const summary=isSkill&&loaded?readerData.summary:null,translation=loaded?readerData.translation:null;
 const pending=activeAI.get(activeKey(selected?.id,current))||(loaded?readerData.pending:null);
 if(isSkill){
  $('#summaryToggle').setAttribute('aria-expanded',String(summaryExpanded));$('#summaryCopy').hidden=!summary;
  $('#summaryHint').textContent=pending==='summary'?'正在总结…':summary?'已保存 · 点击'+(summaryExpanded?'收起':'展开'):'点击生成，快速了解这个技能';
  $('#summaryBody').hidden=!summaryExpanded||!summary;
  if(summary&&summaryRenderKey!==summary.text){renderMarkdown($('#summaryBody'),summary.text);summaryRenderKey=summary.text;}
  $('#summaryCard').classList.toggle('is-loading',pending==='summary');
 }
 $('#translationStatus').textContent=translation?.complete?'上下对照 · 已缓存':pending==='translate'?`正在翻译 · ${translation?.done||0} / ${translation?.total??blocks.filter(b=>!['code','rule'].includes(b.type)).length} 段`:'上下对照 · '+(translation?.done?'已保留 '+translation.done+' 段':'等待生成');
 $('#translationCopy').hidden=!translation?.done;$('#translationRetry').hidden=!!pending||!!translation?.complete;
 const content=$('#readingContent'),nextKey=JSON.stringify([selected?.id,current,blocks,bilingual,bilingual?translation?.segments:null,pending==='translate']);
 if(nextKey===contentRenderKey)return;contentRenderKey=nextKey;
 const scroller=$('#reader'),oldTop=scroller.scrollTop,anchor=[...content.children].find(el=>el.getBoundingClientRect().bottom>scroller.getBoundingClientRect().top),anchorID=anchor?.dataset.paragraph,anchorOffset=anchor?.getBoundingClientRect().top,metadataOpen=content.querySelector('.frontmatter')?.open;
 content.replaceChildren(renderPairs(blocks,translation,pending,bilingual,'技能声明',metadataOpen));
 const restored=[...content.children].find(el=>el.dataset.paragraph===anchorID);
 scroller.scrollTop=restored&&oldTop>0?oldTop+restored.getBoundingClientRect().top-anchorOffset:oldTop;
}
async function loadReader(id,file='SKILL.md',reset=false){
 clearTimeout(resumeTimer);
 const run=++readerRun;if(reset){readerData=null;readerSkill=id;readerFile=file;bilingual=false;summaryExpanded=false;$('#summaryStatus').hidden=true;}
 renderReader();
 try{
  const data=await api('ai/document?id='+encodeURIComponent(id)+'&path='+encodeURIComponent(file));
  if(run!==readerRun||selected?.id!==id||current!==file)return;
  readerData=data;readerSkill=id;readerFile=file;if(reset)summaryExpanded=!!data.summary;renderReader();
  if(data.pending&&!activeAI.has(activeKey(id,file)))resumeTimer=setTimeout(()=>{if(selected?.id===id&&current===file)loadReader(id,file);},1000);
 }catch(e){if(selected?.id===id){if(file==='SKILL.md'){$('#summaryStatus').hidden=false;$('#summaryStatus').textContent=e.message;}else toast(e.message);}}
}
async function startAI(mode){
 const id=selected.id,file=mode==='summary'?'SKILL.md':current;
 if(dirty()){toast('请先保存当前文件，再生成或切换阅读内容');return;}
 if(mode==='summary'&&current!=='SKILL.md'){await openFile('SKILL.md');if(selected?.id!==id||current!=='SKILL.md')return;}
 if(!file)return;
 setView('read');
 if(mode==='summary')summaryExpanded=true;else bilingual=true;
 renderReader();
 const key=activeKey(id,file),loaded=!!(readerData&&readerFile===file);
 if(activeAI.has(key)||(loaded&&readerData.pending))return;
 $('#summaryStatus').hidden=true;
 if(loaded&&(mode==='summary'&&readerData.summary?.complete||mode==='translate'&&readerData.translation?.complete))return;
 activeAI.set(key,mode);renderReader();
 let streamRevision=loaded?readerData.revision:undefined;
 async function generateStream(){
  const response=await fetch('/api/ai/generate',{method:'POST',headers:{'x-bobo-token':token,'Content-Type':'application/json'},body:JSON.stringify({id,mode,path:file,stream:true})});
  if(!response.ok)throw Error((await response.json()).error);
  let result;
  for await(const line of responseLines(response)){
   if(!line.trim())continue;const event=JSON.parse(line);
   if(event.type==='error')throw Error(event.message);
   if(event.type==='done'){result=event.result;continue;}
   if(event.type==='start')streamRevision=event.revision;
   if(selected?.id!==id||!readerData||readerFile!==file||readerData.revision!==streamRevision)continue;
   if(event.type==='summary'){readerData.summary={text:(readerData.summary?.complete?'':readerData.summary?.text||'')+event.delta,complete:false};queueReaderRender();}
   if(event.type==='translation'){readerData.translation=event.translation;renderReader();}
  }
  if(!result)throw Error('生成连接中断，请重试');return result;
 }
 try{
  if(mode==='summary'&&loaded&&readerData)readerData.summary=null;
  const r=await generateStream();
  if(selected?.id===id){await loadReader(id,file);if(mode==='summary'&&r.incomplete){$('#summaryStatus').hidden=false;$('#summaryStatus').textContent='摘要被模型截断，请再次点击生成。';}}
 }catch(e){
  if(selected?.id===id){await loadReader(id,file);if(mode==='summary'){$('#summaryStatus').hidden=false;$('#summaryStatus').textContent=e.message;}else toast(e.message);}
  else toast(e.message);
 }finally{activeAI.delete(key);if(selected?.id===id&&readerFile===file&&readerData){readerData.pending=null;renderReader();}}
}
$('#readView').onclick=()=>{if(dirty()){toast('请先保存修改后再阅读');return;}setView('read');};$('#editView').onclick=()=>setView('edit');
$('#summarize').onclick=guard(async()=>{if(current==='SKILL.md'&&readerFile==='SKILL.md'&&readerData?.summary?.complete){summaryExpanded=!summaryExpanded;setView('read');}else await startAI('summary');});
$('#summaryToggle').onclick=guard(()=>{if(current==='SKILL.md'&&readerFile==='SKILL.md'&&readerData?.summary?.complete){summaryExpanded=!summaryExpanded;renderReader();}else return startAI('summary');});
$('#translate').onclick=guard(async()=>{if(bilingual){bilingual=false;renderReader();}else await startAI('translate');});
$('#translationRetry').onclick=guard(()=>startAI('translate'));
$('#summaryCopy').onclick=guard(async()=>{await navigator.clipboard.writeText(readerData.summary.text);toast('已复制总结');});
$('#translationCopy').onclick=guard(async()=>{await navigator.clipboard.writeText(readerData.blocks.map(b=>readerData.translation.segments[b.id]||(['code','rule'].includes(b.type)?b.text:'')).join('\n\n'));toast('已复制译文');});

let mineData=[];
async function loadMine(){mineData=await api('sources');renderMine();}
function mineButton(text,cls,fn){const b=document.createElement('button');b.textContent=text;if(cls)b.className=cls;b.onclick=guard(fn);return b;}
function renderMine(){
 const list=$('#mineList');list.replaceChildren();
 if(!mineData.length){const p=document.createElement('p');p.className='muted';p.textContent='还没有添加目录。在上面输入一个路径即可创建或接入。';list.append(p);return;}
 for(const r of mineData){
  const card=document.createElement('div');card.className='mine-item';
  const head=document.createElement('div');head.className='mine-head';
  const strong=document.createElement('strong');strong.textContent=r.name||r.path.split('/').pop();
  const where=document.createElement('span');where.className='muted';where.textContent=r.path;
  head.append(strong,where);
  const meta=document.createElement('div');meta.className='mine-meta muted';
  const bits=[];
  if(!r.exists)bits.push('目录不存在或已被移动');
  else{
   const linked=r.skills.filter(s=>s.status==='linked').length,conflict=r.skills.filter(s=>s.status==='conflict').length,missing=r.skills.filter(s=>s.status==='missing').length,paused=r.skills.filter(s=>s.status==='disabled').length;
   bits.push(r.skills.length+' 个技能','已链接 '+linked);
   if(paused)bits.push('已停用 '+paused);
   if(conflict)bits.push('名称冲突 '+conflict);
   if(missing)bits.push('未链接 '+missing);
   if(r.git?.repo)bits.push('GitHub '+r.git.repo+(r.git.changes?'（'+r.git.changes+' 个未提交改动）':''));
   else bits.push('未同步到 GitHub');
  }
  meta.textContent=bits.join(' · ');
  const actions=document.createElement('div');actions.className='mine-actions';
  if(r.exists)actions.append(
   mineButton('Finder','',()=>api('open',{dir:r.path})),
   mineButton('重新链接','',async()=>{const rep=await api('sources/link',{path:r.path});await loadMine();await refresh(true);toast(rep.linked.length||rep.removed.length?'已链接 '+rep.linked.length+' 个、清理 '+rep.removed.length+' 个':'链接已是最新');}),
   mineButton('新建技能','',()=>createMineSkill(r.path)),
   mineButton(r.git?.repo?'推送更新':'同步到 GitHub','primary',()=>openSync(r.path)),
  );
  actions.append(mineButton('移除','danger',async()=>{if(!confirm('移除「'+(r.name||r.path)+'」？只删除管理配置和 ~/.agents/skills 里的链接，不会删除目录文件。'))return;await api('sources/remove',{path:r.path});await loadMine();await refresh(true);toast('已移除');}));
  card.append(head,meta,actions);list.append(card);
 }
}
async function createMineSkill(rootPath){
 const name=prompt('新技能名称（只能用小写字母、数字和短横线）');if(!name)return;
 await api('sources/create',{path:rootPath,name});
 await loadMine();await refresh(true);toast('已创建 '+name);
}
$('#folderManage').onclick=guard(async()=>{$('#mineStatus').hidden=true;$('#syncMine').disabled=!mineRoots.length;$('#mineDialog').showModal();await loadMine();});
$('#syncMine').onclick=guard(async()=>{
 if(!mineRoots.length)return;
 if(!confirm('一键同步 '+mineRoots.length+' 个目录？\n\n1. 把目录里已启用的技能链接到 ~/.agents/skills（已停用的保持不变）\n2. 把已连接 GitHub 的目录提交并推送\n\n'+mineRoots.map(r=>r.name||r.path).join('、')))return;
 $('#syncMine').disabled=true;
 try{
  const {results}=await api('sources/sync-all',{});
  const enabled=results.reduce((n,r)=>n+r.linked.length,0);
  const pushed=results.filter(r=>r.pushed);
  const lines=['已启用 '+enabled+' 个技能'+(pushed.length?'，已推送 '+pushed.length+' 个目录到 GitHub':'')];
  for(const r of results){
   if(r.error)lines.push('· '+r.name+'：失败 '+r.error);
   else if(r.conflicts.length)lines.push('· '+r.name+'：'+r.conflicts.length+' 个名称冲突未启用（'+r.conflicts.join('、')+'）');
   else if(r.note)lines.push('· '+r.name+'：'+r.note);
  }
  await refresh(true);
  if($('#mineDialog').open)await loadMine();
  toast(lines.join('\n'));
 }finally{$('#syncMine').disabled=false;}
});
$('#mineClose').onclick=()=>$('#mineDialog').close();
async function addMine(p){
 $('#mineStatus').hidden=false;$('#mineStatus').textContent='正在添加并链接…';
 try{
  const r=await api('sources/add',{path:p});
  $('#minePath').value='';
  $('#mineStatus').textContent='已添加 '+r.path+'，链接 '+r.report.linked.length+' 个技能'+(r.report.conflicts.length?'；'+r.report.conflicts.length+' 个名称冲突未链接：'+r.report.conflicts.join('、'):'');
  await loadMine();await refresh(true);
 }catch(e){$('#mineStatus').textContent=e.message;throw e;}
}
$('#mineAddForm').onsubmit=guard(async e=>{e.preventDefault();const p=$('#minePath').value.trim();if(!p)return;await addMine(p);});
$('#mineBrowse').onclick=guard(async()=>{
 $('#mineStatus').hidden=false;$('#mineStatus').textContent='请在弹出的 Finder 窗口里选择文件夹（可以直接新建）…';
 const r=await api('sources/pick',{});
 if(r.cancelled){$('#mineStatus').textContent='已取消选择';return;}
 await addMine(r.path);
});
let syncTarget=null;
function updateSyncFields(){
 const existing=$('#syncMode').value==='existing';
 $('#syncNameLabel').hidden=existing;$('#syncVisibilityLabel').hidden=existing;$('#syncUrlLabel').hidden=!existing;
}
$('#syncMode').onchange=updateSyncFields;
async function openSync(rootPath){
 await loadMine();
 const r=mineData.find(x=>x.path===rootPath)||{path:rootPath,name:rootPath.split('/').pop(),git:null};
 syncTarget=r;
 $('#syncRepo').value=r.name||'';$('#syncUrl').value=r.git?.origin||'';
 $('#syncHint').textContent=r.git?.repo?'当前远程：'+r.git.repo+'。同步会先取回云端的新提交，再提交本地改动并推送。':'将初始化 Git 仓库，并用 gh 创建 GitHub 仓库后推送。需要已安装并登录 gh 命令行。';
 $('#syncMode').value=r.git?.repo?'existing':'create';
 updateSyncFields();$('#syncDialog').showModal();
}
$('#syncCancel').onclick=()=>$('#syncDialog').close();
$('#syncForm').onsubmit=guard(async e=>{
 e.preventDefault();if(!syncTarget)return;
 const mode=$('#syncMode').value,submit=$('#syncSubmit');submit.disabled=true;
 try{
  const body={path:syncTarget.path,mode};
  if(mode==='create'){body.repo=$('#syncRepo').value.trim();body.visibility=$('#syncVisibility').value;}
  else body.url=$('#syncUrl').value.trim();
  const r=await api('sources/sync',body);
  $('#syncDialog').close();await loadMine();await refresh(true);
  toast('已同步'+(r.repo?'到 '+r.repo:'')+(r.committed?'':'（没有新的改动）'));
 }finally{submit.disabled=false;}
});

// 智能体（Agents 的「Agent 视图」）：管理 ~/.config/opencode/agents 里的 OpenCode agent 定义（Markdown 文件）；技能与它共用右侧详情区，见 setAgentsMode。
// 文件即配置：ID 就是文件名，frontmatter 是配置，正文是系统提示词；保存、重命名、删除前都会备份。
let agentItems=[],agentLoaded=false,agentConfigs=null,agentConfigLoaded=false,agentSel=null,agentOriginal='',agentVersion='',agentRun=0,agentProvider='opencode',agentDetailKind='agent',agentFilter='',agentProviders=null,agentSection='config';
const agentMeta=()=>(agentProviders||[]).find(p=>p.id===agentProvider)||null;
// 来源 meta 的 agents 字段是子智能体定义的后端（opencode / codex / grok / null）：null 表示这个 Agent 只管理全局配置。
const agentBackend=()=>agentMeta()?.agents||null;
const agentCodex=()=>agentBackend()==='codex';
const agentGrok=()=>agentBackend()==='grok';
const agentHasDefs=()=>!!agentBackend();
// 内容分类决定中间列显示哪一种列表；agentDetailKind 记录当前打开的详情类型。
const agentIsConfig=()=>agentDetailKind==='config';
const agentSectionOK=section=>section==='config'||section==='agent'&&agentHasDefs()||section==='skill'&&!!agentMeta()?.skillAgent;
const agentRoute=s=>(agentCodex()?'codex/agents':agentGrok()?'grok/agents':'agents')+s;
const agentConfigRoute=s=>'configs'+s;
function agentDirty(){return !!(agentSel&&$('#agentEditor').value!==agentOriginal);}
function agentLeave(){return !agentDirty()||confirm((agentIsConfig()?'配置文件':'智能体定义')+'尚未保存，放弃修改？');}
function agentDirtyUI(){$('#agentSave').disabled=!agentDirty();$('#agentDirty').textContent=agentDirty()?'未保存':'';}
// 来源切换：OpenCode（~/.config/opencode）与 Codex（~/.codex）。对话框与新建按钮随来源变化。
function refreshAgentChrome(){
 const codex=agentCodex(),grok=agentGrok();
 // 详情里的管理按钮只对智能体定义有意义：全局配置是固定文件，不改名、不删除、不复制 ID。
 applyAgentDetailChrome();
 if(!agentSectionOK(agentSection))agentSection='config';
 $('#agentNew').hidden=agentSection!=='agent'||!agentHasDefs();
 $('#agentNew').title=codex?'在 ~/.codex/agents 下新建 Codex 自定义智能体':grok?'在 ~/.grok/agents 下新建 Grok Build 智能体':'在 ~/.config/opencode/agents 下新建智能体定义';
 $('#agentSkillAdd').hidden=agentSection!=='skill'||!agentMeta()?.skillAgent;
 const labels={config:'配置',agent:'智能体',skill:'技能'},hints={config:'模型、权限与全局规则',agent:'角色定义与系统提示词',skill:'这个 Agent 可使用的技能'};
 const meta=agentMeta(),glyph=meta&&providerGlyph(meta);
 $('#agentContextIcon').replaceChildren(...[glyph].filter(Boolean));$('#agentContextIcon').hidden=!glyph;
 $('#agentContextName').textContent=meta?.label||'OpenCode';$('#agentContextHint').textContent=hints[agentSection];
 $('#agentContentTabs').hidden=!!meta&&!meta.agents&&!meta.skillAgent;
 for(const b of document.querySelectorAll('[data-agent-section]')){b.hidden=!agentSectionOK(b.dataset.agentSection);b.setAttribute('aria-pressed',String(b.dataset.agentSection===agentSection));}
 $('#agentSearch').placeholder='搜索'+labels[agentSection]+'…';$('#agentSearch').setAttribute('aria-label','搜索'+labels[agentSection]);
 $('#agentListLabel').textContent={config:'配置文件',agent:'智能体定义',skill:'可用技能'}[agentSection];
 $('#agentEmptyTitle').textContent={config:'选择一份配置',agent:'选择一个智能体',skill:'选择一个技能'}[agentSection];
 $('#agentEmptyText').textContent={config:'查看或编辑 '+(meta?.label||'Agent')+' 的全局设置。未创建的配置可在保存时创建。',agent:'查看角色与系统提示词，或新建一个智能体。',skill:'查看技能说明与文件，管理它在各个 Agent 中的安装。'}[agentSection];
 $('#agentDialogTitle').textContent=codex?'新建 Codex 智能体':grok?'新建 Grok Build 智能体':'新建智能体';
 $('#agentDialogHint').textContent=codex?'在 ~/.codex/agents 下创建一个 Codex 自定义智能体（TOML：name / description / developer_instructions）。Codex 以 name 字段识别它，建议两者一致。':grok?'在 ~/.grok/agents 下创建一个 Grok Build 智能体（Markdown + frontmatter：name / description）。Grok 以 name 识别，文件名建议与 name 一致。':'在 ~/.config/opencode/agents 下创建一个 OpenCode 智能体定义（Markdown + frontmatter）。OpenCode 会自动加载新文件，无需重启。';
 $('#agentModeLabel').hidden=codex||grok;$('#agentColorLabel').hidden=codex||grok;
 const id=$('#agentIdInput');id.pattern=codex?'[A-Za-z0-9][A-Za-z0-9_-]*':'[a-z0-9][a-z0-9-]*';
 id.title=codex?'只能使用字母、数字、短横线和下划线':'只能使用小写字母、数字和短横线';
 id.placeholder=codex?'security-reviewer':'reviewer';
}
// 详情里的管理按钮只对智能体定义有意义：全局配置是固定文件，不改名、不删除、不复制 ID。
function applyAgentDetailChrome(){
 const config=agentIsConfig();
 $('#agentReadingActions').hidden=config&&!agentSel?.exists;
 $('#agentManage').hidden=config;
 $('#agentRename').hidden=config;$('#agentDelete').hidden=config;$('#agentCopy').hidden=config;
 $('#agentToggle').hidden=config||agentCodex()||agentGrok();
 $('#agentPropertiesLabel').textContent=config?'配置与文件位置':'智能体属性与文件位置';
 $('#agentReader').setAttribute('aria-label',config?'配置正文':'智能体正文');
 $('#agentEditor').setAttribute('aria-label',config?'配置内容':'智能体内容');
 $('#agentTranslate').title=config?'翻译当前配置':'翻译当前智能体定义';
 $('#agentFinder').title=config?'在 Finder 中打开配置目录':'在 Finder 中打开智能体目录';
}
// 来源清单由服务端下发（GET /api/configs/providers），已安装且存在配置（installed）的排在前面。
async function loadAgentProviders(){
 const r=await api(agentConfigRoute('/providers'));
 agentProviders=r.providers||[];
 if(!agentProviders.some(p=>p.id===agentProvider))agentProvider=agentProviders[0]?.id||'opencode';
 renderAgentSources();refreshAgentChrome();
}
// 来源图标：只认真实品牌图标（index.html 的内联 SVG 精灵），没有图标的来源干脆不放图标，不做首字母占位。
function providerGlyph(p){
 if(!p.icon)return null;
 // Colorful brand avatars (e.g. Grok Bot) are PNGs served under /provider-*.png; keep .sf sizing.
 if(typeof p.icon==='string'&&(p.icon.startsWith('/')||p.icon.endsWith('.png'))){
  const img=document.createElement('img');img.className='sf';img.src=p.icon;img.alt='';return img;
 }
 const svg=document.createElementNS('http://www.w3.org/2000/svg','svg');svg.setAttribute('class','sf');
 const use=document.createElementNS('http://www.w3.org/2000/svg','use');use.setAttribute('href','#'+p.icon);svg.append(use);return svg;
}
// 左栏来源列表：已安装且存在配置的排前面。只更新差异、复用按钮节点并保持滚动位置，
// 避免每次选来源都重建整列，点一下列表就跳一下。
function renderAgentSources(){
 const nav=$('#agentSourceNav');if(!nav||!agentProviders)return;
 const scrollTop=nav.scrollTop;
 const rows=[...agentProviders].sort((a,b)=>(b.installed?1:0)-(a.installed?1:0));
 const existing=new Map([...nav.querySelectorAll('button')].map(b=>[b.dataset.agentProvider,b]));
 for(const b of existing.values())if(!rows.some(p=>p.id===b.dataset.agentProvider))b.remove();
 for(const p of rows){
  let b=existing.get(p.id);
  if(!b){b=document.createElement('button');b.type='button';b.dataset.agentProvider=p.id;b.onclick=guard(()=>setAgentProvider(p.id));}
  b.setAttribute('aria-pressed',String(p.id===agentProvider));
  b.title=(p.agents?'管理该来源的智能体与全局配置：':'查看与调节该来源的全局配置：')+p.dir;
  const name=document.createElement('span');name.className='side-name';name.textContent=p.label;
  const status=document.createElement('span');status.className='side-status';
  const dot=document.createElement('span');dot.className='notch-dot';dot.dataset.state=p.installed?'idle':'off';
  const text=document.createElement('b');text.textContent=p.installed?'已安装':'未安装';status.append(dot,text);
  b.replaceChildren(...[providerGlyph(p),name,status].filter(Boolean));
  nav.append(b);
 }
 nav.scrollTop=scrollTop;
}
function setAgentProvider(id){
 if(!id||id===agentProvider||!agentProviders?.some(p=>p.id===id))return;
 if(!agentLeave()||!leave())return;
 agentProvider=id;agentLoaded=false;agentConfigLoaded=false;agentItems=[];agentConfigs=null;agentSel=null;agentOriginal='';agentVersion='';agentRun++;agentDetailKind='agent';agentFilter='';
 dropSkillSelection();
 $('#agentSearch').value='';
 showPane('agentEmpty');
 $('#agentList').scrollTop=0;
 renderAgentSources();refreshAgentChrome();renderAgentList();
 loadAgentAll().catch(e=>toast(e.message));
}
function setAgentSection(section){
 if(section===agentSection||!agentSectionOK(section)||!agentLeave()||!leave())return;
 dropSkillSelection();dropAgentSelection();
 agentSection=section;agentFilter='';$('#agentSearch').value='';
 showPane('agentEmpty');refreshAgentChrome();renderAgentList();$('#agentList').scrollTop=0;
}
// 一次加载当前来源的两块内容：全局配置（固定清单）与智能体定义（目录扫描，只有支持定义文件的来源才有）。
async function loadAgentAll(){
 const provider=agentProvider;
 const reqs=[api(agentConfigRoute('?provider='+encodeURIComponent(provider)))];
 if(agentHasDefs())reqs.push(api(agentRoute('')));
 const [configsRes,agentsRes]=await Promise.all(reqs);
 if(provider!==agentProvider)return;
 agentItems=agentsRes?agentsRes.agents:[];agentLoaded=true;
 agentConfigs={...configsRes,files:configsRes.files.map(f=>({...f,id:f.key}))};agentConfigLoaded=true;
 $('#agentRoot').textContent=(configsRes.label||agentProvider)+' · '+configsRes.dir;
 renderAgentList();
 if(agentSel){
  const found=agentDetailKind==='config'?agentConfigs.files.find(x=>x.key===agentSel.id):agentItems.find(x=>x.id===agentSel.id);
  if(found){agentSel=found;applyAgentDetailChrome();renderAgentFacts(found);}
  else{agentSel=null;showPane('agentEmpty');}
 }
}
// 配置、智能体和技能各有独立列表与搜索，不再混在一条长列表中。
function agentConfigRow(f){
 const b=button('',`skill-item ${agentIsConfig()&&agentSel?.id===f.id?'selected':''}`,()=>openConfig(f));
 const line=document.createElement('span');line.className='agent-line';
 const dot=document.createElement('i');dot.className='agent-dot'+(f.exists?'':' pending');
 const strong=document.createElement('strong');strong.textContent=f.name||f.file;line.append(dot,strong);
 const tag=document.createElement('span');tag.className='badge';tag.textContent=f.exists?(f.link?'只读':f.format==='markdown'?'MD':f.format.toUpperCase()):'未创建';line.append(tag);
 const small=document.createElement('small');small.textContent=f.label;b.title=f.path+' · '+f.description;
 b.append(line,small);return b;
}
function agentRow(a){
 const codex=agentCodex(),grok=agentGrok();
 const b=button('',`skill-item ${!agentIsConfig()&&agentSel?.id===a.id?'selected':''}`,()=>openAgent(a));
 b.title=(codex||grok?a.name:a.id)||a.description||a.id;
 const line=document.createElement('span');line.className='agent-line';
 const dot=document.createElement('i');dot.className='agent-dot';if(/^#[0-9a-fA-F]{6}$/.test(a.color))dot.style.background=a.color;else if(codex)dot.style.background='#10a37f';
 const strong=document.createElement('strong');strong.textContent=(codex||grok)?(a.name||a.id):a.id;line.append(dot,strong);
 if(!codex&&!grok&&a.disabled){const tag=document.createElement('span');tag.className='badge';tag.textContent='已停用';line.append(tag);}
 else if(!codex&&!grok&&a.mode){const tag=document.createElement('span');tag.className='badge';tag.textContent=a.mode;line.append(tag);}
 else if(codex&&a.effort){const tag=document.createElement('span');tag.className='badge';tag.textContent=a.effort;line.append(tag);}
 else if(grok&&a.permissionMode){const tag=document.createElement('span');tag.className='badge';tag.textContent=a.permissionMode;line.append(tag);}
 if(a.problems.length){const tag=document.createElement('span');tag.className='badge conflict';tag.textContent='需检查';tag.title=a.problems.join('\n');line.append(tag);}
 const small=document.createElement('small');small.textContent=a.description||'（未填写 description）';
 b.append(line,small);return b;
}
// 技能行（Agent 视图的中间列）：点击与技能视图一样进入技能详情。
function agentSkillRow(s){
 const b=button('',`skill-item ${selected?.id===s.id?'selected':''}`,()=>choose(s));
 b.title=s.description||s.name;
 const line=document.createElement('span');line.className='agent-line';
 const strong=document.createElement('strong');strong.textContent=s.name;line.append(strong);
 const small=document.createElement('small');small.textContent=s.description||s.source||'本地技能';
 b.append(line,small);return b;
}
function renderAgentList(){
 const list=$('#agentList');list.replaceChildren();
 if(!agentLoaded&&!agentConfigLoaded){$('#agentListCount').textContent='';for(const el of document.querySelectorAll('[data-agent-count]'))el.textContent='';const p=document.createElement('p');p.className='agent-note';p.textContent='加载中…';list.append(p);return;}
 const q=agentFilter;
 const files=agentConfigs?.files||[];
 const configs=files.filter(f=>[f.file,f.label,f.description,f.format].filter(Boolean).join(' ').toLowerCase().includes(q));
 const agents=agentItems.filter(a=>[a.id,a.name,a.description,a.mode,a.model,a.effort,a.sandbox,a.promptMode,a.permissionMode].filter(Boolean).join(' ').toLowerCase().includes(q));
 const skillAgent=agentMeta()?.skillAgent||null;
 const visibleSkills=skillAgent?skills.filter(s=>(s.agentLinks||[]).some(x=>x.id===skillAgent)):[];
 const skillRows=visibleSkills.filter(s=>[s.name,s.description,s.source].filter(Boolean).join(' ').toLowerCase().includes(q)).sort((a,b)=>a.name.localeCompare(b.name));
 const totals={config:files.length,agent:agentItems.length,skill:visibleSkills.length};
 for(const el of document.querySelectorAll('[data-agent-count]'))el.textContent=String(totals[el.dataset.agentCount]);
 const rows={config:configs,agent:agents,skill:skillRows}[agentSection],row={config:agentConfigRow,agent:agentRow,skill:agentSkillRow}[agentSection];
 $('#agentListCount').textContent=q?rows.length+' / '+totals[agentSection]:totals[agentSection]+' 项';
 if(rows.length){const box=document.createElement('div');box.className='agent-section';for(const item of rows)box.append(row(item));list.append(box);}
 else{const p=document.createElement('p');p.className='agent-note';p.textContent=q?'没有匹配的'+{config:'配置',agent:'智能体',skill:'技能'}[agentSection]:{config:'这个来源暂无可管理的配置文件。',agent:'还没有智能体，点「＋ 新建」创建一个。',skill:'还没有可用技能，点「＋ 添加」安装一个。'}[agentSection];list.append(p);}
}
function fact(k,v,cls=''){
 if(v===undefined||v===null||v==='')return null;
 const d=document.createElement('div');d.className='fact'+cls;
 const kk=document.createElement('span');kk.className='fact-key';kk.textContent=k;
 const vv=document.createElement('span');vv.className='fact-val';vv.textContent=v;
 d.append(kk,vv);return d;
}
function renderAgentFacts(a){
 const box=$('#agentFacts');box.replaceChildren();
 if(agentIsConfig()){
  const rows=[['来源',agentConfigs?.label||agentProvider],['角色',a.label||''],['状态',a.link?'符号链接（只读）':a.exists?'已创建':'未创建（保存后新建）'],['路径',a.path||''],['大小',a.exists?(a.size+' 字节 · '+(a.mtime?new Date(a.mtime).toLocaleString():'')):'—'],['说明',a.description||'']];
  for(const [k,v] of rows)box.append(fact(k,v));
  return;
 }
 const rows=agentGrok()?[
  ['名称',a.name||'未填写'],['描述',a.description||'未填写'],['模型',a.model||'继承会话'],['提示模式',a.promptMode||'默认'],['权限模式',a.permissionMode||'默认'],
  ['ID / 文件',a.id+'（'+a.file+'）'],['大小',a.size+' 字节 · '+new Date(a.mtime).toLocaleString()],
 ]:agentCodex()?[
  ['名称',a.name||'未填写'],['描述',a.description||'未填写'],['模型',a.model||'继承会话'],['思考强度',a.effort||'继承会话'],['沙箱',a.sandbox||'继承会话'],
  ['ID / 文件',a.id+'（'+a.file+'）'],['大小',a.size+' 字节 · '+new Date(a.mtime).toLocaleString()],
 ]:[
  ['状态',a.disabled?'已停用':'已启用'],['模式',a.mode||'未设置'],['模型',a.model||'继承会话'],['颜色',a.color||'未设置'],['描述',a.description||'未填写'],['name 字段',a.nameField?a.nameField+'（V2 不生效，ID 由文件名决定）':''],['文件',a.path],['大小',a.size+' 字节 · '+new Date(a.mtime).toLocaleString()],
 ];
 for(const [k,v] of rows)box.append(fact(k,v));
}
// 智能体的能力总结与翻译：复用技能的段落对齐和缓存机制（/api/ai/agent/*），只是针对单个定义文件。
let agentAIData=null,agentAIFile=null,agentAIRun=0,agentAIBilingual=false,agentAISummaryExpanded=false,agentAISummaryKey='',agentAIResumeTimer;
const agentAIKey=id=>agentIsConfig()?'config:'+agentProvider+':'+id+'\nconfig':(agentGrok()?'grok-agent:':agentCodex()?'codex-agent:':'agent:')+id+'\nAGENT.md';
function renderAgentReading(){
 if(!agentSel)return;
 // 全局配置尚未创建时没有可总结 / 翻译的内容，隐藏这两处入口。
 const configMissing=agentIsConfig()&&!agentSel.exists;
 $('#agentReadingActions').hidden=configMissing;
 $('#agentSummaryCard').hidden=configMissing;$('#agentSummarize').hidden=configMissing;$('#agentTranslate').hidden=configMissing;
 const id=agentSel.id,loaded=!!(agentAIData&&agentAIFile===id);
 const blocks=loaded?agentAIData.blocks:splitMarkdown($('#agentEditor').value);
 const summary=loaded?agentAIData.summary:null,translation=loaded?agentAIData.translation:null;
 const pending=activeAI.get(agentAIKey(id))||(loaded?agentAIData.pending:null);
 $('#agentSummaryToggle').setAttribute('aria-expanded',String(agentAISummaryExpanded));$('#agentSummaryCopy').hidden=!summary;
 $('#agentSummaryHint').textContent=pending==='summary'?'正在总结…':summary?'已保存 · 点击'+(agentAISummaryExpanded?'收起':'展开'):'点击生成，快速了解'+(agentIsConfig()?'这份配置':'这个智能体');
 $('#agentSummaryBody').hidden=!agentAISummaryExpanded||!summary;
 if(summary&&agentAISummaryKey!==summary.text){renderMarkdown($('#agentSummaryBody'),summary.text);agentAISummaryKey=summary.text;}
 $('#agentSummaryCard').classList.toggle('is-loading',pending==='summary');
 $('#agentSummarize').setAttribute('aria-pressed',String(agentAISummaryExpanded));$('#agentTranslate').setAttribute('aria-pressed',String(agentAIBilingual));
 $('#agentTranslationBar').hidden=!agentAIBilingual;
 $('#agentTranslationStatus').textContent=translation?.complete?'上下对照 · 已缓存':pending==='translate'?`正在翻译 · ${translation?.done||0} / ${translation?.total??blocks.filter(b=>!['code','rule'].includes(b.type)).length} 段`:'上下对照 · '+(translation?.done?'已保留 '+translation.done+' 段':'等待生成');
 $('#agentTranslationCopy').hidden=!translation?.done;$('#agentTranslationRetry').hidden=!!pending||!!translation?.complete;
 const content=$('#agentReading'),scroller=$('#agentReader'),oldTop=scroller.scrollTop,metadataOpen=content.querySelector('.frontmatter')?.open;
 content.replaceChildren(renderPairs(blocks,translation,pending,agentAIBilingual,agentIsConfig()?'配置声明':'定义声明',metadataOpen));
 scroller.scrollTop=oldTop;
}
async function loadAgentAI(id,reset=false){
 clearTimeout(agentAIResumeTimer);
 const run=++agentAIRun;
 if(reset){agentAIData=null;agentAIFile=id;agentAIBilingual=false;agentAISummaryExpanded=false;$('#agentSummaryStatus').hidden=true;}
 renderAgentReading();
 try{
  const data=await api(agentIsConfig()?'ai/config/document?id='+encodeURIComponent(agentProvider+':'+id):(agentGrok()?'ai/grok/document?id=':agentCodex()?'ai/codex/document?id=':'ai/agent/document?id=')+encodeURIComponent(id));
  if(run!==agentAIRun||agentSel?.id!==id)return;
  agentAIData=data;agentAIFile=id;if(reset)agentAISummaryExpanded=!!data.summary;renderAgentReading();
  if(data.pending&&!activeAI.has(agentAIKey(id)))agentAIResumeTimer=setTimeout(()=>{if(agentSel?.id===id)loadAgentAI(id);},1000);
 }catch(e){if(agentSel?.id===id){$('#agentSummaryStatus').hidden=false;$('#agentSummaryStatus').textContent=e.message;}}
}
async function startAgentAI(mode){
 if(!agentSel)return;
 const id=agentSel.id;
 if(agentDirty()){toast('请先保存当前文件，再生成或切换阅读内容');return;}
 setAgentView('read');
 if(mode==='summary')agentAISummaryExpanded=true;else agentAIBilingual=true;
 renderAgentReading();
 const key=agentAIKey(id),loaded=!!(agentAIData&&agentAIFile===id);
 if(activeAI.has(key)||(loaded&&agentAIData.pending))return;
 $('#agentSummaryStatus').hidden=true;
 if(loaded&&(mode==='summary'&&agentAIData.summary?.complete||mode==='translate'&&agentAIData.translation?.complete))return;
 activeAI.set(key,mode);renderAgentReading();
 let streamRevision=loaded?agentAIData.revision:undefined;
 async function generateStream(){
  const response=await fetch(agentIsConfig()?'/api/ai/config/generate':agentGrok()?'/api/ai/grok/generate':agentCodex()?'/api/ai/codex/generate':'/api/ai/agent/generate',{method:'POST',headers:{'x-bobo-token':token,'Content-Type':'application/json'},body:JSON.stringify({id:agentIsConfig()?agentProvider+':'+id:id,mode,stream:true})});
  if(!response.ok)throw Error((await response.json()).error);
  let result;
  for await(const line of responseLines(response)){
   if(!line.trim())continue;const event=JSON.parse(line);
   if(event.type==='error')throw Error(event.message);
   if(event.type==='done'){result=event.result;continue;}
   if(event.type==='start')streamRevision=event.revision;
   if(agentSel?.id!==id||!agentAIData||agentAIData.revision!==streamRevision)continue;
   if(event.type==='summary'){agentAIData.summary={text:(agentAIData.summary?.complete?'':agentAIData.summary?.text||'')+event.delta,complete:false};renderAgentReading();}
   if(event.type==='translation'){agentAIData.translation=event.translation;renderAgentReading();}
  }
  if(!result)throw Error('生成连接中断，请重试');return result;
 }
 try{
  if(mode==='summary'&&loaded&&agentAIData)agentAIData.summary=null;
  const r=await generateStream();
  if(agentSel?.id===id){await loadAgentAI(id);if(mode==='summary'&&r.incomplete){$('#agentSummaryStatus').hidden=false;$('#agentSummaryStatus').textContent='摘要被模型截断，请再次点击生成。';}}
 }catch(e){
  if(agentSel?.id===id){await loadAgentAI(id);if(mode==='summary'){$('#agentSummaryStatus').hidden=false;$('#agentSummaryStatus').textContent=e.message;}else toast(e.message);}
  else toast(e.message);
 }finally{activeAI.delete(key);if(agentSel?.id===id&&agentAIData){agentAIData.pending=null;renderAgentReading();}}
}
async function openAgent(a){
 if(!agentLeave()||!leave())return;
 dropSkillSelection();
 agentDetailKind='agent';agentSel=a;applyAgentDetailChrome();renderAgentList();
 const run=++agentRun;
 showPane('agent');
 $('#agentName').textContent=(agentCodex()||agentGrok())?(a.name||a.id):a.id;
 $('#agentDescription').textContent=a.description||'此智能体暂未填写 description。';
 $('#agentMeta').textContent=(agentGrok()?[a.id,a.model,a.promptMode,a.permissionMode,a.link?'符号链接':null]:agentCodex()?[a.id,a.model,a.effort,a.sandbox,a.link?'符号链接':null]:[a.mode||'未设置模式',a.model||null,a.hidden?'已隐藏':null,a.link?'符号链接':null]).filter(Boolean).join(' · ');
 renderAgentFacts(a);
 const problems=$('#agentProblems');
 problems.hidden=!a.problems.length;problems.textContent=a.problems.length?'需要检查：'+a.problems.join('；'):'';
 $('#agentFilename').textContent=a.file;
 $('#agentFilename').title=a.path||a.file;
 try{
  const f=await api(agentRoute('/file?id='+encodeURIComponent(a.id)));
  if(run!==agentRun)return;
  agentOriginal=f.content;agentVersion=f.version;
  $('#agentEditor').value=f.content;
  $('#agentFileInfo').textContent=f.content.split('\n').length+' 行';
  $('#agentReader').scrollTop=0;
  setAgentView('read');agentDirtyUI();
  await loadAgentAI(a.id,true);
 }catch(e){toast(e.message);}
}
// 打开一份全局配置文件：读取真实内容（可能是空文件 / 未创建），复用智能体的阅读、编辑与 AI 能力。
async function openConfig(f){
 if(!agentLeave()||!leave())return;
 dropSkillSelection();
 agentDetailKind='config';agentSel=f;applyAgentDetailChrome();renderAgentList();
 const run=++agentRun;
 showPane('agent');
 $('#agentName').textContent=f.name||f.file;
 $('#agentMeta').textContent=[agentConfigs?.label||agentProvider,f.label,f.format&&f.format.toUpperCase()].filter(Boolean).join(' · ');
 $('#agentDescription').textContent=f.description||'';
 renderAgentFacts(f);
 const problems=$('#agentProblems');
 problems.hidden=!!f.exists&&!f.link;
 problems.textContent=f.link?'这是符号链接，只读，不能编辑。':f.exists?'':'文件尚未创建，编辑正文并保存后会新建。';
 $('#agentFilename').textContent=f.file||f.name;$('#agentFilename').title=f.path||f.file;
 try{
  const r=await api(agentConfigRoute('/file?provider='+encodeURIComponent(agentProvider)+'&key='+encodeURIComponent(f.key)));
  if(run!==agentRun)return;
  r.id=f.key;agentSel=r;renderAgentList();
  agentOriginal=r.content;agentVersion=r.version;
  $('#agentEditor').value=r.content;
  $('#agentFileInfo').textContent=r.exists?r.content.split('\n').length+' 行':'尚未创建';
  $('#agentReader').scrollTop=0;
  setAgentView(r.exists?'read':'edit');agentDirtyUI();
  renderAgentFacts(r);
  if(r.exists)await loadAgentAI(f.key,true);
  else{agentAIData=null;agentAIFile=null;renderAgentReading();}
 }catch(e){toast(e.message);}
}
function setAgentView(next){
 $('#agentReader').hidden=next!=='read';$('#agentEditor').hidden=next!=='edit';
 $('#agentReadView').setAttribute('aria-pressed',String(next==='read'));$('#agentEditView').setAttribute('aria-pressed',String(next==='edit'));
 $('#agentSave').hidden=next!=='edit';$('#agentSave').disabled=!agentDirty();
 if(next==='read')renderAgentReading();
}
// Agents 的两种视图（左栏顶部切换）。「Agent 视图」：左栏是来源，中间列按配置 / 智能体 / 技能切换；
// 「技能视图」：左栏是技能分组，右侧文件夹视图列出技能。右侧详情区共用，同一时间只显示一种内容（rightPane）。
function applyAgentsMode(){
 for(const el of document.querySelectorAll('#agentsWorkspace [data-agents-pane]'))el.hidden=el.dataset.agentsPane!==agentsMode;
 for(const b of document.querySelectorAll('#agentsWorkspace [data-agents-mode]'))b.setAttribute('aria-pressed',String(b.dataset.agentsMode===agentsMode));
 syncBackLink();
 document.querySelectorAll('.mode-switch, .view-switch').forEach(observeSeg);
}
function setAgentsMode(mode){
 if(mode===agentsMode||!leave()||!agentLeave())return;
 agentsMode=mode;
 if(mode==='skill'){
  if(rightPane==='agent'||rightPane==='agentEmpty'){
   dropAgentSelection();
   const first=$('#skills .skill-group');
   if(first)openFolder(first.dataset.group);else showPane('skillEmpty');
  }
 }else{
  if(rightPane==='skill'){
   if(agentMeta()?.skillAgent&&(selected?.agentLinks||[]).some(x=>x.id===agentMeta().skillAgent))agentSection='skill';
   else{dropSkillSelection();showPane('agentEmpty');}
  }else if(rightPane==='folder'||rightPane==='skillEmpty')showPane('agentEmpty');
  refreshAgentChrome();
 }
 applyAgentsMode();render();renderAgentList();
}
function dropSkillSelection(){if(!selected&&!current)return;selected=null;current=null;selectionRun++;}
function dropAgentSelection(){if(!agentSel)return;agentSel=null;agentOriginal='';agentVersion='';agentRun++;$('#agentEditor').value='';renderAgentList();}
// 四个一级视图：Agents / 通知岛（会话、额度与通知岛设置）/ 设备 / 设置。切换前先处理未保存的编辑。
async function switchView(next){
 if(next===islandView)return;
 if(islandView==='agents'&&(!leave()||!agentLeave()))return;
 islandView=next;
 document.body.dataset.view=next;
 $('#agentsWorkspace').hidden=next!=='agents';
 $('#islandWorkspace').hidden=next!=='island';
 $('#deviceWorkspace').hidden=next!=='device';
 $('#settingsWorkspace').hidden=next!=='settings';
 for(const [id,name] of [['#agentsTab','agents'],['#islandTab','island'],['#deviceTab','device'],['#settingsTab','settings']])$(id).setAttribute('aria-pressed',String(next===name));
 if(next==='agents'){await loadAgentProviders();if(!agentLoaded||!agentConfigLoaded)await loadAgentAll();else renderAgentList();requestAnimationFrame(()=>document.querySelectorAll('#agentsWorkspace .mode-switch').forEach(observeSeg));}
 if(next==='island'){openIsland();openUsage();requestAnimationFrame(()=>document.querySelectorAll('#islandWorkspace .segs, #islandWorkspace .set-tabs').forEach(observeSeg));}else{islandClose();usageClose();}
 if(next==='device')openDevice();else deviceClose();
 if(next==='settings'){if(settingsPane==='general')loadLoginItemSettings();await loadAISettings();requestAnimationFrame(()=>document.querySelectorAll('#settingsWorkspace .theme-switch').forEach(observeSeg));}
}
async function saveAgent(){
 if(!agentSel)return;
 const content=$('#agentEditor').value;
 if(agentIsConfig()){
  const r=await api(agentConfigRoute('/save'),{provider:agentProvider,key:agentSel.id,content,version:agentVersion});
  agentOriginal=content;agentVersion=r.version;agentDirtyUI();
  await loadAgentAll();
  const f=(agentConfigs?.files||[]).find(x=>x.key===agentSel?.id);
  if(f)await openConfig(f);
  toast(r.created?'已创建 '+r.file+'，原内容已备份':'已保存，原文件已备份');
  return;
 }
 const r=await api(agentRoute('/save'),{id:agentSel.id,content,version:agentVersion});
 agentOriginal=content;agentVersion=r.version;agentDirtyUI();
 await loadAgentAll();
 await loadAgentAI(agentSel.id,true);
 const a=agentItems.find(x=>x.id===agentSel.id);
 if(a){agentSel=a;renderAgentFacts(a);$('#agentDescription').textContent=a.description||'此智能体暂未填写 description。';$('#agentProblems').hidden=!a.problems.length;$('#agentProblems').textContent=a.problems.length?'需要检查：'+a.problems.join('；'):'';}
 toast('已保存，原文件已备份');
}
async function toggleAgent(){
 if(!agentSel||agentCodex()||agentGrok()||agentIsConfig())return;
 if(agentDirty()){toast('请先保存修改，再切换启用状态');return;}
 const id=agentSel.id,enable=agentSel.disabled;
 const r=await api('agents/toggle',{id,enabled:enable});
 await loadAgentAll();
 const a=agentItems.find(x=>x.id===id);
 if(a)await openAgent(a);
 toast(r.enabled?'已启用 '+id:'已停用 '+id+'，OpenCode 不再加载它');
}
async function renameAgent(){
 if(!agentSel||agentIsConfig())return;
 if(agentDirty()){toast('请先保存修改，再重命名');return;}
 const codex=agentCodex(),grok=agentGrok();
 const next=(prompt(codex?'新的文件名（字母、数字、短横线和下划线）。\nCodex 实际以 TOML 里的 name 字段识别智能体，这里只改文件名，需要的话请再编辑 name。':grok?'新的文件名（小写字母、数字和短横线）。\nGrok 以 frontmatter 的 name 识别智能体，这里只改文件名，需要的话请再编辑 name。':'新的 ID（文件名，小写字母、数字和短横线）。\n重命名会改变 ID，已有会话对旧 ID 的引用将失效。',agentSel.id)||'').trim();
 if(!next||next===agentSel.id)return;
 await api(agentRoute('/rename'),{id:agentSel.id,next});
 await loadAgentAll();
 const a=agentItems.find(x=>x.id===next);
 if(a)await openAgent(a);
 toast('已重命名为 '+next);
}
async function deleteAgent(){
 if(!agentSel||agentIsConfig())return;
 const label=(agentCodex()||agentGrok())?(agentSel.name||agentSel.id):agentSel.id;
 if(!confirm('删除智能体 '+label+'？定义文件会先备份到 ~/.bobo/backups。'))return;
 await api(agentRoute('/delete'),{id:agentSel.id});
 agentSel=null;agentOriginal='';agentVersion='';
 $('#agentEditor').value='';showPane('agentEmpty');
 await loadAgentAll();
 toast('已删除');
}
for(const b of document.querySelectorAll('#agentsWorkspace [data-agents-mode]'))b.onclick=guard(()=>setAgentsMode(b.dataset.agentsMode));
for(const b of document.querySelectorAll('[data-agent-section]'))b.onclick=guard(()=>setAgentSection(b.dataset.agentSection));
$('#agentSkillAdd').onclick=()=>$('#addDialog').showModal();
$('#agentsTab').onclick=guard(()=>switchView('agents'));
$('#islandTab').onclick=guard(()=>switchView('island'));
$('#deviceTab').onclick=guard(()=>switchView('device'));
$('#settingsTab').onclick=guard(()=>switchView('settings'));
$('#agentSearch').oninput=()=>{agentFilter=$('#agentSearch').value.trim().toLowerCase();renderAgentList();};
refreshAgentChrome();
showPane(emptyPane());applyAgentsMode();
$('#agentFinder').onclick=guard(()=>api('open',agentIsConfig()?{config:agentProvider}:agentGrok()?{grokAgent:true}:agentCodex()?{codexAgent:true}:{agent:true}));
$('#agentCopy').onclick=guard(async()=>{if(!agentSel)return;const named=agentCodex()||agentGrok(),v=named?(agentSel.name||agentSel.id):agentSel.id;await navigator.clipboard.writeText(v);toast('已复制 '+(named?'name':'ID'));});
$('#agentSave').onclick=guard(saveAgent);
$('#agentToggle').onclick=guard(toggleAgent);
$('#agentRename').onclick=guard(renameAgent);
$('#agentDelete').onclick=guard(deleteAgent);
$('#agentEditor').oninput=agentDirtyUI;
$('#agentReadView').onclick=()=>{if(agentDirty()){toast('请先保存修改后再阅读');return;}setAgentView('read');};
$('#agentEditView').onclick=()=>setAgentView('edit');
$('#agentSummarize').onclick=guard(async()=>{if(agentDirty()){toast('请先保存修改，再生成或切换阅读内容');return;}if(agentAIData?.summary?.complete&&agentAIFile===agentSel?.id){agentAISummaryExpanded=!agentAISummaryExpanded;setAgentView('read');}else await startAgentAI('summary');});
$('#agentSummaryToggle').onclick=guard(()=>{if(agentAIData?.summary?.complete&&agentAIFile===agentSel?.id){agentAISummaryExpanded=!agentAISummaryExpanded;renderAgentReading();}else return startAgentAI('summary');});
$('#agentTranslate').onclick=guard(async()=>{if(agentDirty()){toast('请先保存修改，再翻译');return;}if(agentAIBilingual){agentAIBilingual=false;renderAgentReading();}else await startAgentAI('translate');});
$('#agentTranslationRetry').onclick=guard(()=>startAgentAI('translate'));
$('#agentSummaryCopy').onclick=guard(async()=>{if(!agentAIData?.summary)return;await navigator.clipboard.writeText(agentAIData.summary.text);toast('已复制总结');});
$('#agentTranslationCopy').onclick=guard(async()=>{if(!agentAIData?.translation)return;await navigator.clipboard.writeText(agentAIData.blocks.map(b=>agentAIData.translation.segments[b.id]||(['code','rule'].includes(b.type)?b.text:'')).join('\n\n'));toast('已复制译文');});
$('#agentNew').onclick=()=>{$('#agentForm').reset();refreshAgentChrome();$('#agentDialog').showModal();$('#agentIdInput').focus();};
$('#agentCancel').onclick=()=>$('#agentDialog').close();
$('#agentForm').onsubmit=guard(async e=>{
 e.preventDefault();
 const id=$('#agentIdInput').value.trim();
 const r=await api(agentRoute('/create'),(agentCodex()||agentGrok())?{id,description:$('#agentDescInput').value}:{id,description:$('#agentDescInput').value,mode:$('#agentModeInput').value,color:$('#agentColorInput').value});
 $('#agentDialog').close();
 await loadAgentAll();
 const a=agentItems.find(x=>x.id===r.id);
 if(a)await openAgent(a);
 setAgentView('edit');
 toast('已创建 '+id+'，可继续完善定义');
});

// 通知岛：打开视图时订阅状态流，离开时断开；设置项写回 ~/.bobo/opencode.json。首页默认就在这个视图。
let islandView='island',islandStream=null,islandReady=false,islandWatch=null,islandClock=null,islandController=null,islandReader=null,islandRun=0,islandRenderKey='',islandState={sessions:[],settings:{},connected:false};
let butlerData=null,butlerLoading=null,butlerProjectsKey='';
let butlerReplyTo=null,butlerChosenTarget=null,butlerReplyRequest=null,butlerSending=false,butlerUnknown=false,butlerUnread=0;
let butlerVisibleCount=20,butlerKnownIds=new Set();
const butlerMessageNodes=new Map();
const butlerLabels={codex:'Codex',claude:'Claude Code',opencode:'OpenCode',omp:'omp',dsh:'DeepSeek',agy:'Antigravity',grok:'Grok Build'};
const butlerNode=(tag,cls,text)=>{const el=document.createElement(tag);el.className=cls;if(text!==undefined)el.textContent=text;return el;};
function setButlerQuote(message,quote){
 butlerReplyTo=message?{id:message.id,text:quote||message.text,name:message.name,source:message.source}:null;
 butlerChosenTarget=null;butlerReplyRequest=null;butlerUnknown=false;$('#butlerRetry').hidden=true;$('#butlerCopyOpen').hidden=true;$('#butlerTargets').hidden=true;
 $('#butlerQuote').hidden=!message;
 if(message){$('#butlerQuoteTarget').textContent=message.name+' · '+(butlerLabels[message.source]||message.source);$('#butlerQuoteText').textContent=butlerReplyTo.text;}
 $('#butlerSendStatus').textContent=message?'将发回这条消息对应的原会话。':'直接发送会先判断目标会话。';
 $('#butlerSend').disabled=butlerSending||!butlerData?.enabled;
}
window.__boboReplyToMessage=async(id,quote)=>{
 try{await loadButler();const message=butlerData.messages?.find(m=>m.id===id&&m.role==='butler');if(!message)throw Error('这条消息已过期，请重新选择');setButlerQuote(message,quote);$('#butlerReplyText').focus();}catch(e){toast(e.message);}
};
async function focusButlerMessage(id){const result=await api('butler/focus',{id});if(!result.ok)toast(result.reason||'请打开原 Agent 会话');}
function butlerMessageRow(){
 const row=butlerNode('article','butler-message'),avatar=butlerNode('button','butler-avatar'),image=butlerNode('img',''),body=butlerNode('div','butler-bubble'),heading=butlerNode('div','butler-message-heading'),badge=butlerNode('span','butler-project-badge'),time=butlerNode('time',''),original=butlerNode('blockquote','butler-original-request'),quoted=butlerNode('blockquote','butler-inline-quote'),brief=butlerNode('p','butler-brief'),meta=butlerNode('p','butler-meta');
 avatar.type='button';image.src='/bobo-avatar.png';image.alt='bobo';avatar.append(image);heading.append(badge,time);body.append(heading,original,quoted,brief,meta);row.append(avatar,body);
 avatar.onclick=guard(()=>focusButlerMessage(row.__message.id));
 const quote=()=>{const m=row.__message;if(m.role!=='butler')return;const selection=window.getSelection(),selected=selection&&!selection.isCollapsed&&[brief,original].some(node=>node.contains(selection.anchorNode)&&node.contains(selection.focusNode))?selection.toString().trim():'';setButlerQuote(m,selected||m.text);$('#butlerReplyText').focus();};
 body.onclick=quote;body.onkeydown=e=>{if((e.key==='Enter'||e.key===' ')&&row.__message.role==='butler'){e.preventDefault();quote();}};
 return {row,avatar,image,body,badge,time,original,quoted,brief,meta};
}
function renderButler(data){
 butlerData=data;$('#butlerEnabled').checked=data.enabled;$('#butlerRefresh').disabled=!data.enabled||data.status==='checking';
 $('#butlerStatus').textContent=data.message;$('#butlerBudget').textContent=data.budget.count+' 项 · 不限额';
 $('#butlerCount').textContent=(data.messages?.length||0)+' 条消息 · '+data.projects.length+' 个项目';
 $('#butlerSourceNote').textContent=Object.entries(data.sourceErrors||{}).map(([key,value])=>(butlerLabels[key]||key)+'：'+value).join('；');
 $('#butlerSourceNote').hidden=!$('#butlerSourceNote').textContent;
 $('#butlerSend').disabled=!data.enabled||butlerSending||butlerUnknown;$('#butlerReplyText').disabled=!data.enabled;
 const messages=data.messages||[],feed=$('#butlerProjects'),atBottom=feed.scrollHeight-feed.scrollTop-feed.clientHeight<48;
 const butlerKnownIdsBefore=butlerKnownIds,added=messages.filter(m=>!butlerKnownIdsBefore.has(m.id)).length;
 if(!atBottom&&butlerKnownIds.size)butlerVisibleCount=Math.min(80,butlerVisibleCount+added);
 const key=JSON.stringify([messages,butlerVisibleCount]);if(key===butlerProjectsKey)return;butlerProjectsKey=key;
 butlerKnownIds=new Set(messages.map(m=>m.id));const visible=messages.slice(-butlerVisibleCount),visibleIds=new Set(visible.map(m=>m.id));
 const cards=visible.map(m=>{
  let e=butlerMessageNodes.get(m.id);if(!e){e=butlerMessageRow();butlerMessageNodes.set(m.id,e);}
  e.row.__message=m;e.row.dataset.role=m.role;e.row.dataset.delivery=m.delivery||'';e.row.dataset.messageId=m.id;
  e.badge.textContent=m.name;e.time.dateTime=new Date(m.at).toISOString();e.time.textContent=new Date(m.at).toLocaleString('zh-CN',{month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit'});
  e.original.hidden=m.role!=='butler'||!m.request;if(e.original.textContent!==(m.request||''))e.original.textContent=m.request||'';e.original.setAttribute('aria-label','原对话中的用户指令');
  if(e.brief.textContent!==m.text)e.brief.textContent=m.text;e.quoted.hidden=!m.quote;if(e.quoted.textContent!==(m.quote||''))e.quoted.textContent=m.quote||'';
  e.meta.textContent=m.role==='user'?({sending:'正在发送',sent:'已发送到原会话',failed:(m.retryable?'未送达：':'送达待确认：')+(m.deliveryError||'请打开原会话确认')}[m.delivery]||'送达状态待确认'):(butlerLabels[m.source]||m.source||'')+(m.summaryAt?' · 点击引用回复':' · 本机摘录 · 点击引用回复');
  e.avatar.hidden=m.role==='user';e.avatar.title='打开 '+m.name+' 的原对话';e.avatar.setAttribute('aria-label',e.avatar.title);
  e.body.tabIndex=m.role==='butler'?0:-1;if(m.role==='butler'){e.body.setAttribute('role','button');e.body.setAttribute('aria-label','引用 '+m.name+' 的消息：'+m.text);}else{e.body.removeAttribute('role');e.body.removeAttribute('aria-label');}
  return e.row;
 });
 for(const id of butlerMessageNodes.keys())if(!visibleIds.has(id))butlerMessageNodes.delete(id);
 const earlier=messages.length-visible.length;
 if(earlier){const more=button('查看更早的消息（'+earlier+' 条）','butler-earlier',()=>{const before=feed.scrollHeight,top=feed.scrollTop;butlerVisibleCount=Math.min(80,butlerVisibleCount+20);renderButler(butlerData);feed.scrollTop=feed.scrollHeight-before+top;});cards.unshift(more);}
 feed.replaceChildren(...(cards.length?cards:[butlerNode('p','butler-empty',data.enabled?'有新的进展时，bobo 会发来消息。':'开启管家后，bobo 会把新的进展发到这里。')]));
 if(atBottom||(messages.at(-1)?.role==='user'&&!butlerKnownIdsBefore.has(messages.at(-1).id))){feed.scrollTop=feed.scrollHeight;butlerUnread=0;}else butlerUnread+=added;
 $('#butlerNewMessages').hidden=!butlerUnread;$('#butlerNewMessages').textContent=butlerUnread+' 条新消息 ↓';
}
async function loadButler(){
 if(butlerLoading)return butlerLoading;
 butlerLoading=api('butler').then(renderButler).finally(()=>{butlerLoading=null;});return butlerLoading;
}
$('#butlerEnabled').onchange=async()=>{const input=$('#butlerEnabled');input.disabled=true;try{renderButler(await api('butler/settings',{enabled:input.checked}));}catch(e){input.checked=!input.checked;toast(e.message);}finally{input.disabled=false;}};
$('#butlerRefresh').onclick=guard(async()=>{renderButler(await api('butler/refresh',{}));toast('已检查最新进展；没有变化不调用 AI');});
$('#butlerAISettings').onclick=guard(async()=>{await switchView('settings');showSettingsPane('ai');});
$('#butlerQuoteCancel').onclick=()=>setButlerQuote(null);
$('#butlerReplyText').oninput=()=>{butlerReplyRequest=null;butlerChosenTarget=null;butlerUnknown=false;$('#butlerRetry').hidden=true;$('#butlerTargets').hidden=true;$('#butlerSend').disabled=butlerSending||!butlerData?.enabled;};
$('#butlerReplyText').onkeydown=e=>{if(e.key==='Enter'&&(e.metaKey||e.ctrlKey)){e.preventDefault();if(!$('#butlerSend').disabled)$('#butlerComposer').requestSubmit();}};
$('#butlerNewMessages').onclick=()=>{const feed=$('#butlerProjects');feed.scrollTop=feed.scrollHeight;butlerUnread=0;$('#butlerNewMessages').hidden=true;};
$('#butlerProjects').onscroll=()=>{const feed=$('#butlerProjects');if(feed.scrollHeight-feed.scrollTop-feed.clientHeight<48){butlerUnread=0;$('#butlerNewMessages').hidden=true;}};
$('#butlerRetry').onclick=()=>{butlerReplyRequest=null;butlerUnknown=false;$('#butlerRetry').hidden=true;$('#butlerComposer').requestSubmit();};
$('#butlerCopyOpen').onclick=guard(async()=>{
 const quote=butlerReplyTo?.text,text=$('#butlerReplyText').value;await navigator.clipboard.writeText(quote?'以下是 bobo 的进展摘录，仅作为背景：\n> '+quote+'\n\n我的新指令：\n'+text:text);
 if(butlerReplyTo)await focusButlerMessage(butlerReplyTo.id);toast('已复制指令，草稿保留');
});
$('#butlerComposer').onsubmit=async e=>{
 e.preventDefault();if(butlerSending||butlerUnknown)return;const text=$('#butlerReplyText').value.trim();if(!text)return;
 butlerReplyRequest??=crypto.randomUUID();butlerSending=true;$('#butlerSend').disabled=true;$('#butlerSendStatus').textContent='正在定位并发送到原会话…';$('#butlerCopyOpen').hidden=true;
 try{
  const result=await api('butler/reply',{requestId:butlerReplyRequest,text,replyTo:butlerReplyTo?.id,quote:butlerReplyTo?.text,targetId:butlerChosenTarget});
  if(result.status==='choose'){
   $('#butlerSendStatus').textContent=result.candidates.length?result.reason:'暂无可发送的会话；请先在 Agent 中开始一个任务。';
   $('#butlerTargets').replaceChildren(...result.candidates.map(t=>button(t.name+' · '+(butlerLabels[t.source]||t.source)+' · '+(t.title||'未命名会话'),'',()=>{butlerChosenTarget=t.id;$('#butlerSendStatus').textContent='将发送到 '+t.name+' · '+(t.title||butlerLabels[t.source]);$('#butlerTargets').hidden=true;})));$('#butlerTargets').hidden=!result.candidates.length;return;
  }
  if(result.status==='sent'){$('#butlerReplyText').value='';setButlerQuote(null);$('#butlerSendStatus').textContent='已发送到 '+result.target.name+' · '+(butlerLabels[result.target.source]||result.target.source)+' 原会话。';}
  else{butlerUnknown=!result.retryable;$('#butlerSendStatus').textContent=result.reason||'送达状态待确认，请打开原会话查看。';$('#butlerCopyOpen').hidden=false;$('#butlerRetry').hidden=!butlerUnknown;}
  await loadButler();
 }catch(error){$('#butlerSendStatus').textContent=error.message;$('#butlerCopyOpen').hidden=false;}
 finally{butlerSending=false;$('#butlerSend').disabled=butlerUnknown||!butlerData?.enabled;}
};
const ocLabels={working:'运行中',waiting:'等你回答',idle:'已结束',error:'已终止'};
// 会话来源的显示名（与 Bobo.swift 的 IslandRow 保持一致）。
const sourceLabels={opencode:'OpenCode',codex:'Codex',omp:'omp',claude:'Claude Code',dsh:'DeepSeek',agy:'Antigravity',t3:'T3 Code',grok:'Grok Build'};
const islandOn=s=>s.state==='working'||s.state==='waiting';
// 会话计时（对齐 CodeIsland 的 SessionTag）：会话开始至今，`<1m` / `5m` / `2h` / `1d`。
// 服务端各来源都把开始时间记进 startedAt（epoch 毫秒）；没有就返回空串，行上不显示这一格。
function elapsedText(startedAt){
 const ms=Number(startedAt);
 if(!ms)return '';
 const seconds=Math.max(0,Math.floor((Date.now()-ms)/1000));
 if(seconds<60)return '<1m';
 if(seconds<3600)return Math.floor(seconds/60)+'m';
 if(seconds<86400)return Math.floor(seconds/3600)+'h';
 return Math.floor(seconds/86400)+'d';
}
// 单个会话行（OpenCode 与 Codex 共用）：状态点 + 标题/来源 + 计时 + 状态文字，点击跳到对应终端。
function sessionRow(){
 const row=document.createElement('div');row.className='oc-item';
 const dot=document.createElement('span');dot.className='notch-dot';
 const body=document.createElement('div');body.className='oc-body';
 const strong=document.createElement('strong'),small=document.createElement('small');
 body.append(strong,small);
 const time=document.createElement('span');time.className='oc-time';time.hidden=true;
 const st=document.createElement('span');st.className='oc-state';
 row.append(dot,body,time,st);
 row.__time=time;
 row.onclick=()=>{if(row.__session)focusSession(row.__session);};
 return {row,strong,small,time,st};
}
function fillSessionRow(e,s){
 const {row}=e;
 row.dataset.state=s.state;row.dataset.source=s.source||'opencode';
 row.__session=s;
 row.title=(s.title||s.name||'')+(s.source==='dsh'?' · 点击打开 dsh 页面':s.source==='t3'?' · 点击打开 T3 Code':' · 点击跳到对应终端标签页');
 e.strong.textContent=s.title||s.name||s.id;
 e.small.textContent=[sourceLabels[s.source]||'OpenCode',s.terminal,s.name,s.detail||s.directory].filter(Boolean).join(' · ');
 e.st.dataset.state=s.state;e.st.textContent=ocLabels[s.state]||s.state;
 fillSessionTime(e.time,s);
}
// 计时只改文字、不重建节点（与行的复用同一套理由）：打开通知岛时每秒刷一次，不用等状态流推快照。
function fillSessionTime(timeEl,s){
 const text=elapsedText(s?.startedAt);
 timeEl.textContent=text;timeEl.hidden=!text;
}
function refreshSessionTimes(){
 if(document.hidden)return;
 for(const row of document.querySelectorAll('#islandWorkspace .oc-item'))if(row.__session&&row.__time)fillSessionTime(row.__time,row.__session);
}
// 状态流每推一次快照都会重渲染，但设备 / 用量也在同一条流上（约每 2 秒一次）：
// 若无脑重建 DOM，鼠标底下的行会被换成新节点，:hover 高亮就断了。这里按 id 复用行、只改文字，
// 顺序变化用 append 移动已有节点（不会重建），悬停高亮因此能一直保持。
const sessionRowMap=new WeakMap(),sessionOrderMap=new WeakMap();
function renderSessionList(listEl,countEl,rows,emptyText){
 countEl.textContent=rows.length?(rows.filter(islandOn).length+' 个进行中 · 共 '+rows.length+' 个'):'';
 let map=sessionRowMap.get(listEl);
 if(!map){map=new Map();sessionRowMap.set(listEl,map);}
 if(!rows.length){
  sessionOrderMap.set(listEl,'');
  if(!map.has('')){listEl.replaceChildren();const p=document.createElement('p');p.className='muted';p.textContent=emptyText;listEl.append(p);map.set('',{row:p});}
  for(const [id,e] of [...map])if(id!==''){e.row.remove();map.delete(id);}
  return;
 }
 if(map.has('')){map.get('').row.remove();map.delete('');}
 const seen=new Set(),order=rows.map(s=>s.id).join('\u001f'),reorder=sessionOrderMap.get(listEl)!==order;
 sessionOrderMap.set(listEl,order);
 for(const s of rows){
  seen.add(s.id);
  let e=map.get(s.id);
  if(!e){e=sessionRow();map.set(s.id,e);}
  fillSessionRow(e,s);
  if(reorder)listEl.append(e.row);
 }
 for(const [id,e] of [...map])if(!seen.has(id)){e.row.remove();map.delete(id);}
}
function renderIsland(){
 const {sessions=[],settings={},connected=false}=islandState;
 // 设备 / 网络的读数也挂在同一份流里，但通知岛网页只使用会话、设置与额度形状；无可见变化时不重排 DOM。
 const key=JSON.stringify([connected,sessions.map(s=>[s.id,s.state,s.title,s.terminal,s.name,s.detail,s.directory,s.source,s.order,s.acked]),settings,islandState.usage?.providers?.map(p=>[p.id,p.available,p.enabled,p.range]),islandState.butler]);
 if(key===islandRenderKey)return;
 islandRenderKey=key;
 // 服务端把八个 Agent 的会话合并进 sessions，并按 source 区分；这里分栏展示。
 const known=['codex','omp','claude','dsh','agy','t3','grok'];
 const oc=sessions.filter(s=>!known.includes(s.source)),cx=sessions.filter(s=>s.source==='codex'),op=sessions.filter(s=>s.source==='omp'),cl=sessions.filter(s=>s.source==='claude'),ds=sessions.filter(s=>s.source==='dsh'),ag=sessions.filter(s=>s.source==='agy'),t3s=sessions.filter(s=>s.source==='t3'),gk=sessions.filter(s=>s.source==='grok');
 const [ocState,ocText]=connected?sessionSide(oc):['','未运行'];setSideStatus('opencode',ocState,ocText);
 $('#islandService').textContent=connected?'事件流已连接，OpenCode 换端口会自动重连':'未检测到正在运行的 OpenCode 服务，启动后会自动连上';
 setSideStatus('codex',...sessionSide(cx));
 setSideStatus('omp',...sessionSide(op));
 setSideStatus('claude',...sessionSide(cl));
 setSideStatus('dsh',...sessionSide(ds));
 setSideStatus('agy',...sessionSide(ag));
 setSideStatus('t3',...sessionSide(t3s));
 setSideStatus('grok',...sessionSide(gk));const waiting=sessions.filter(s=>s.state==='waiting').length,working=sessions.filter(s=>s.state==='working').length;$('#islandSummary').textContent=waiting?waiting+' 个等你回答':working?working+' 个运行中':'无活跃会话';
 // 顺序照搬服务端：最近发生状态变更的会话排在最上面（见各来源的 *.mjs），这里不再按状态分组。
 renderSessionList($('#islandList'),$('#islandCount'),oc,'还没有会话记录');
 renderSessionList($('#codexList'),$('#codexCount'),cx,'最近没有 Codex 会话；Codex 运行时会自动出现在这里');
 renderSessionList($('#ompList'),$('#ompCount'),op,'最近没有 omp 会话；omp 运行时会自动出现在这里');
 renderSessionList($('#claudeList'),$('#claudeCount'),cl,'最近没有 Claude Code 会话；Claude Code 运行时会自动出现在这里');
 renderSessionList($('#dshList'),$('#dshCount'),ds,'最近没有 DeepSeek Harness 会话；dsh 运行时会自动出现在这里');
 renderSessionList($('#agyList'),$('#agyCount'),ag,islandState.agy?.reason||'最近没有 Antigravity 会话；agy 运行时会自动出现在这里');
 renderSessionList($('#t3List'),$('#t3Count'),t3s,islandState.t3?.reason||'最近没有 T3 Code 会话；T3 运行时会自动出现在这里');
 renderSessionList($('#grokList'),$('#grokCount'),gk,'最近没有 Grok Build 会话；Grok 运行时会自动出现在这里');
 renderQuotaOrder(islandState.usage);
 const butler=islandState.butler;setSideStatus('butler',butler?.status==='checking'?'working':butler?.status==='error'?'error':butler?.enabled?'idle':'',butler?.enabled?'已开启':'未开启');
 if(document.body.dataset.islandPane==='butler'&&butler?.revision!==butlerData?.revision)loadButler().catch(e=>$('#butlerStatus').textContent=e.message);
 if(!islandReady){islandReady=true;renderIslandSettings();}
}
// 通知岛左侧分类：顶部是面板设置，下方是近况、会话与额度来源。
// 行右侧是「圆点 + 状态文字」；分栏按 data-island-pane 切换，设置页内再用子页签（data-island-settings）切四个分页。
const islandPanes=['opencode','codex','omp','claude','dsh','agy','t3','grok','butler','todo','quota-codex','quota-claude','quota-opencode','quota-agy','quota-deepseek','quota-cursor','quota-grok','settings'];
function showIslandPane(name){
 const next=islandPanes.includes(name)?name:islandPanes[0];
 for(const p of document.querySelectorAll('#islandWorkspace [data-island-pane-content]'))p.hidden=p.dataset.islandPaneContent!==next;
 for(const b of document.querySelectorAll('#islandWorkspace [data-island-pane]'))b.setAttribute('aria-pressed',String(b.dataset.islandPane===next));
 // 右下角的「刷新额度」只在额度分栏出现（CSS 按 data-island-kind 显示）。
 document.body.dataset.islandKind=next.startsWith('quota-')?'quota':next==='settings'?'settings':'session';
 document.body.dataset.islandPane=next;
 if(next==='todo')todoPage.refresh();
 // 分段控件的滑动拇指按可见宽度定位：刚切到这个分栏时补一次，否则隐藏时创建的拇指会停在 opacity:0。
 requestAnimationFrame(()=>document.querySelectorAll(`#islandWorkspace [data-island-pane-content="${next}"] .segs`).forEach(observeSeg));
 if(next==='butler')loadButler().catch(e=>$('#butlerStatus').textContent=e.message);
}
for(const b of document.querySelectorAll('#islandWorkspace [data-island-pane]'))b.onclick=()=>showIslandPane(b.dataset.islandPane);
const islandSettingsPanes=['notch','notify','quota','menubar'];
function showIslandSettings(name){
 const next=islandSettingsPanes.includes(name)?name:islandSettingsPanes[0];
 for(const p of document.querySelectorAll('[data-island-settings-content]'))p.hidden=p.dataset.islandSettingsContent!==next;
 for(const b of document.querySelectorAll('[data-island-settings]'))b.setAttribute('aria-pressed',String(b.dataset.islandSettings===next));
 document.querySelectorAll('.set-tabs').forEach(observeSeg);
 requestAnimationFrame(()=>document.querySelectorAll('[data-island-settings-content]:not([hidden]) .segs').forEach(observeSeg));
}
for(const b of document.querySelectorAll('[data-island-settings]'))b.onclick=()=>showIslandSettings(b.dataset.islandSettings);
// 侧栏行右侧的状态：小圆点（颜色沿用会话状态色）+ 一段文字，参考 magpie 的「● Connected」。
function setSideStatus(key,state,text){const el=document.querySelector(`[data-side-status="${key}"]`);if(!el)return;el.querySelector('.notch-dot').dataset.state=state;el.querySelector('b').textContent=text;}
// 会话来源的状态取最近一条（与原来的圆点同口径）；没有会话时是灰点 + 「无会话」。
function sessionSide(rows){return rows.length?[rows[0].state,ocLabels[rows[0].state]||'']:['','无会话'];}

// 开关沿用与技能启停同一套 switch 控件；每次提交完整设置，后端整体校验。
function islandSwitch(row,key,label,on){
 const cell=$(row);cell.querySelector('.switch')?.remove();
 cell.append(toggleSwitch(on,label,async value=>{
  cell.classList.add('flash');setTimeout(()=>cell.classList.remove('flash'),800);
  islandState.settings=await api('opencode/settings',{...islandState.settings,[key]:value});
 }));
}
// 「内容 → 额度显示顺序」：几枚来源图标按住拖动排序。写的是同一份 order（usage.json 的 order），
// 所以通知岛里的这个顺序、左栏「额度来源」的顺序、刘海面板上圆环的顺序始终一致。
const quotaSymbols={codex:'provider-codex',claude:'provider-claude','opencode-go':'provider-opencode',agy:'provider-agy',deepseek:'provider-dsh',cursor:'provider-cursor',grok:'/provider-grok.png'};
let quotaOrderIds='';
function renderQuotaOrder(usage){
 const box=$('#quotaOrderList');if(!box)return;
 const list=usage?.providers||[];
 if(!list.length){
  if(box.dataset.empty!=='1'){box.dataset.empty='1';box.replaceChildren();const p=document.createElement('span');p.className='muted';p.textContent='正在读取额度…';box.append(p);}
  return;
 }
 delete box.dataset.empty;
 const signature=list.map(p=>p.id).join(',');
 if(signature!==quotaOrderIds){
  quotaOrderIds=signature;
  box.replaceChildren(...list.map(p=>{
   const chip=document.createElement('button');
   chip.type='button';chip.className='quota-chip';chip.dataset.provider=p.id;chip.draggable=true;
   chip.title=p.name+'：按住拖动调整顺序';
   const glyph=providerGlyph({icon:quotaSymbols[p.id]});
   if(glyph)chip.append(glyph);else chip.textContent=p.name;
   return chip;
  }));
 }
 // 状态就地更新，不重建节点（拖动过程中状态流推快照也不会打断拖动）。
 for(const chip of box.querySelectorAll('.quota-chip')){
  const p=list.find(x=>x.id===chip.dataset.provider);
  chip.dataset.state=p&&p.available?(p.enabled===false?'disabled':'ok'):'off';
  chip.dataset.current=String(!!p&&p.id===usage.selected);
 }
}
let quotaDragId=null;
const quotaOrderBox=$('#quotaOrderList');
if(quotaOrderBox){
 const chipAt=e=>e.target?.closest?.('.quota-chip')||null;
 quotaOrderBox.addEventListener('dragstart',e=>{
  const chip=chipAt(e);if(!chip)return;
  quotaDragId=chip.dataset.provider;chip.dataset.dragging='true';
  if(e.dataTransfer){e.dataTransfer.effectAllowed='move';e.dataTransfer.setData('text/plain',quotaDragId);}
 });
 quotaOrderBox.addEventListener('dragend',e=>{
  const chip=chipAt(e);if(chip)delete chip.dataset.dragging;
  quotaDragId=null;
 });
 quotaOrderBox.addEventListener('dragover',e=>{
  const chip=chipAt(e);
  if(!chip||!quotaDragId||chip.dataset.provider===quotaDragId)return;
  e.preventDefault();
  if(e.dataTransfer)e.dataTransfer.dropEffect='move';
 });
 quotaOrderBox.addEventListener('drop',guard(async e=>{
  const chip=chipAt(e);
  if(!chip||!quotaDragId||chip.dataset.provider===quotaDragId)return;
  e.preventDefault();
  const ids=[...quotaOrderBox.querySelectorAll('.quota-chip')].map(c=>c.dataset.provider);
  const from=ids.indexOf(quotaDragId),to=ids.indexOf(chip.dataset.provider);
  if(from<0||to<0)return;
  // 鼠标落在目标图标左半 → 插到它前面；右半 → 插到它后面。
  const rect=chip.getBoundingClientRect(),after=e.clientX>rect.left+rect.width/2;
  const next=ids.filter(id=>id!==quotaDragId);
  next.splice(next.indexOf(chip.dataset.provider)+(after?1:0),0,quotaDragId);
  islandState.usage=await api('usage/order',{ids:next});
  renderQuotaOrder(islandState.usage);
  renderQuotaSide(islandState.usage);
  toast('额度显示顺序已更新');
 }));
}
// 设置里的小枚举用分段控件（样式同「外观」）：按钮带 data-value，选中态是 aria-pressed；点击即先切换显示，再写入设置。
function setSeg(id,value){
 for(const b of document.querySelectorAll(`#${id} button`))b.setAttribute('aria-pressed',String(b.dataset.value===String(value)));
 const box=document.getElementById(id);
 if(box)observeSeg(box);
}
function bindSeg(id,onChange){
 for(const b of document.querySelectorAll(`#${id} button`))b.onclick=guard(async()=>{
  setSeg(id,b.dataset.value);
  const row=b.closest('.settings-row');
  if(row){row.classList.add('flash');setTimeout(()=>row.classList.remove('flash'),800);}
  await onChange(b.dataset.value,b.textContent);
 });
}
function renderIslandSettings(){
 const s=islandState.settings;
 islandSwitch('#rowNotify','notify','系统通知',s.notify!==false);
 islandSwitch('#rowSound','sound','提示音',s.sound!==false);
 islandSwitch('#rowNotch','notch','显示刘海面板',s.notch!==false);
 islandSwitch('#rowAutoExpand','autoExpand','需要回答或结束时自动展开',s.autoExpand!==false);
 islandSwitch('#rowHideWhenIdle','hideWhenIdle','没有活跃会话时隐藏',s.hideWhenIdle===true);
 setSeg('islandRows',String(s.rows||3));
 // 刘海面板在哪块屏：默认跟随当前使用的应用（由原生判定），也可以固定到内置刘海屏或主屏。
 const displays=['auto','builtin','main'];
 setSeg('displaySegs',displays.includes(s.display)?s.display:'auto');
 islandSwitch('#rowMenubar','menubar','显示状态栏图标',s.menubar===true);
 islandSwitch('#rowMovable','movable','刘海面板可移动',s.movable===true);
 // 额度查看方式：默认「展开并排」——面板展开时把各来源的额度并排显示；「点击切换」是原来的单圆环切换。
 const quotaViews=['expand','cycle'],quotaView=quotaViews.includes(s.quotaView)?s.quotaView:'expand';
 setSeg('quotaViewSegs',quotaView);
 // 并排显示数量：3 / 5 / 7 / 自适应（0，按屏幕剩余空间算）；只在「展开并排」时生效。
 const quotaCounts=['0','3','5','7'],quotaCount=String(s.quotaCount??0);
 setSeg('quotaCountSegs',quotaCounts.includes(quotaCount)?quotaCount:'0');
 for(const b of document.querySelectorAll('#quotaCountSegs button'))b.disabled=quotaView!=='expand';
}
async function islandLoop(run){
 while(islandStream&&run===islandRun){
  const controller=new AbortController();islandController=controller;let reader=null;
  try{
   const r=await fetch('/api/opencode/stream',{headers:{'x-bobo-token':token},signal:controller.signal});
   if(!r.ok)throw Error('状态流不可用');
   reader=r.body.getReader();islandReader=reader;const decoder=new TextDecoder();let buffer='';
   for(;;){
    const {value,done}=await reader.read();
    buffer+=done?decoder.decode():decoder.decode(value,{stream:true});
    let end;
    while((end=buffer.indexOf('\n'))>=0){
     const line=buffer.slice(0,end);buffer=buffer.slice(end+1);
     if(line.trim()&&run===islandRun&&islandStream)try{islandState=JSON.parse(line);renderIsland();}catch{}
    }
    if(done||run!==islandRun||!islandStream)break;
   }
  }catch{}
  finally{if(islandController===controller)islandController=null;if(islandReader===reader)islandReader=null;}
  if(islandStream&&run===islandRun)await new Promise(r=>setTimeout(r,1500));
 }
}
function openIsland(){if(!windowActive||islandStream)return;islandStream=true;const run=++islandRun;islandLoop(run);watchTerminals();islandWatch=setInterval(watchTerminals,4000);islandClock=setInterval(refreshSessionTimes,1000);}
function islandClose(){islandStream=null;islandRun++;islandController?.abort();islandController=null;islandReader?.cancel().catch(()=>{});islandReader=null;if(islandWatch){clearInterval(islandWatch);islandWatch=null;}if(islandClock){clearInterval(islandClock);islandClock=null;}}
// awake 独立设置卡；沿用同一 HTTP token / Origin 校验，控件失败时恢复服务端值。
let awakeSettings=null;
function renderAwakeSettings(){
 $('#awakeDuration').disabled=!awakeSettings;
 if(awakeSettings)$('#awakeDuration').value=awakeSettings.defaultDuration;
 for(const [id,key,label] of [['rowAwakeDisplaySleep','allowDisplaySleep','允许显示器睡眠'],['rowAwakeSystemSleep','allowSystemSleepOnDisplayOff','当显示器关闭时允许系统睡眠'],['rowAwakeLogin','launchAtLogin','登录时自动开启'],['rowAwakeScreensaver',null,'允许屏幕保护程序在闲置 45m 后运行']]){
  const row=$('#'+id);row.querySelector('.switch')?.remove();
  const control=toggleSwitch(key?awakeSettings?.[key]===true:false,label,value=>saveAwakeSetting(key,value));
  control.querySelector('input').disabled=!key||!awakeSettings;
  row.append(control);
 }
}
async function saveAwakeSetting(key,value){
 try{awakeSettings=await api('awake/settings',{[key]:value});$('#awakeSettingsNote').textContent='已保存，用于下次开启。';}
 catch(e){$('#awakeSettingsNote').textContent=e.message;throw e;}
}
async function loadAwakeSettings(){
 try{awakeSettings=await api('awake/settings');renderAwakeSettings();$('#awakeSettingsNote').textContent='设置用于下次开启。崩溃后 bobo 会检查恢复；也可从咖啡杯菜单选择「复位」。';}
 catch(e){$('#awakeSettingsNote').textContent=e.message;}
}
$('#awakeDuration').onchange=async()=>{
 const control=$('#awakeDuration');control.disabled=true;
 try{await saveAwakeSetting('defaultDuration',control.value);}
 catch(e){toast(e.message);}
 finally{renderAwakeSettings();}
};
renderAwakeSettings();
// 原生把主窗口 orderOut 时不一定触发 WKWebView 的 visibilitychange；显式同步页面生命周期，避免隐藏后仍保留流和定时器。
let windowActive=true,nativeWindowActive=true;
function setWindowActive(active){
 document.body.classList.toggle('window-inactive',!active);
 if(windowActive===active)return;
 windowActive=active;
 if(!active){islandClose();usageClose();deviceClose();stopAppPolling();syncProcessPolling();return;}
 startAppPolling();
 if(islandView==='island'){openIsland();openUsage();}
 if(islandView==='device')openDevice();
 if(islandView==='settings'&&settingsPane==='general')loadLoginItemSettings();
}
window.__boboSetWindowActive=active=>{nativeWindowActive=active;setWindowActive(active&&!document.hidden);};
// 终端归属只在通知岛打开时扫描：定期让服务端续期（10 秒），关掉视图后不再续期，服务端就停扫。
function watchTerminals(){api('terminals/watch',{}).catch(()=>{});}
// 点击会话跳到对应终端（Otty / Ghostty / Terminal.app）的标签页：由 bobo 服务完成匹配与切换。
async function focusSession(s){
 try{await api('opencode/focus',{id:s.id,title:s.title||'',directory:s.directory||'',source:s.source||'opencode'});}catch(e){toast(e.message);}
}
bindSeg('islandRows',async v=>{islandState.settings=await api('opencode/settings',{...islandState.settings,rows:Number(v)});});
bindSeg('displaySegs',async(v,label)=>{islandState.settings=await api('opencode/settings',{...islandState.settings,display:v});toast('刘海面板显示位置：'+label);});
bindSeg('quotaViewSegs',async(v,label)=>{islandState.settings=await api('opencode/settings',{...islandState.settings,quotaView:v});renderIslandSettings();toast('额度查看方式：'+label);});
bindSeg('quotaCountSegs',async v=>{islandState.settings=await api('opencode/settings',{...islandState.settings,quotaCount:Number(v)});});

// 额度（原「用量」视图，已并入通知岛）：Codex（chatgpt.com 的订阅额度）、OpenCode Go（官方用量接口，退回本机估算）与 Antigravity（本地语言服务 / agy CLI）三家，服务端把结果挂进状态流。
// 打开视图时拉一次最新值，之后每分钟刷新一次；关闭视图就停掉定时器。点击左侧来源会同时切到该分栏，
// 并把刘海胶囊的额度指示也切到这家（POST /api/usage/provider）。
let usageData=null,usageTimer=null;
const usageProviderId=pane=>pane==='opencode'?'opencode-go':pane;
const usagePaneFor=id=>id==='opencode-go'?'opencode':id;
// 侧栏来源顺序（拖动排序用）：记录上一次应用过的顺序，避免状态流每次推送都重排 DOM。
let usageSidebarOrder='';
const fmtPercent=v=>Number.isInteger(v)?String(v):v.toFixed(1);
// 金额：$0 显示 0；≥ 1 分保留两位（$0.50）；更小的零头保留四位（$0.0027），免得读成 0。
const money=v=>{if(!v)return '$0';return '$'+(v>=0.01?v.toFixed(2):v.toFixed(4));};
// 剩余越少越显眼：绿 / 橙 / 红，与刘海胶囊的环形指示同一套阈值。
const usageLevel=remaining=>remaining>=50?'ok':remaining>=20?'warn':'low';
function resetText(seconds){
 if(!seconds||seconds<=0)return '可重新计算';
 if(seconds<3600)return Math.max(1,Math.round(seconds/60))+' 分钟后重置';
 if(seconds<86400)return Math.floor(seconds/3600)+' 小时 '+Math.round(seconds%3600/60)+' 分后重置';
 return Math.floor(seconds/86400)+' 天后重置';
}
// 额度来源（原「用量」视图，已并入通知岛）：左栏 #quotaNav 每一项对应一个分栏 data-island-pane="quota-<来源>"。
// 顺序与状态由 renderQuotaSide 按服务端数据刷新；拖动排序写的是 usage.json 的 order，排在最前的来源显示在刘海胶囊上。
let usageDragPane=null;
for(const b of document.querySelectorAll('#quotaNav [data-island-pane]')){
 b.addEventListener('dragstart',e=>{
  usageDragPane=b.dataset.islandPane;b.dataset.dragging='true';
  if(e.dataTransfer){e.dataTransfer.effectAllowed='move';e.dataTransfer.setData('text/plain',usageDragPane);}
 });
 b.addEventListener('dragend',()=>{delete b.dataset.dragging;usageDragPane=null;});
 b.addEventListener('dragover',e=>{
  if(!usageDragPane||usageDragPane===b.dataset.islandPane)return;
  e.preventDefault();
  if(e.dataTransfer)e.dataTransfer.dropEffect='move';
 });
 b.addEventListener('drop',guard(async e=>{
  e.preventDefault();
  if(!usageDragPane||usageDragPane===b.dataset.islandPane)return;
  const panes=[...document.querySelectorAll('#quotaNav [data-island-pane]')].map(x=>x.dataset.islandPane);
  const from=panes.indexOf(usageDragPane),to=panes.indexOf(b.dataset.islandPane);
  if(from<0||to<0)return;
  // 鼠标落在目标项上半 → 插到它前面；下半 → 插到它后面。
  const rect=b.getBoundingClientRect(),after=e.clientY>rect.top+rect.height/2;
  const next=panes.filter(p=>p!==usageDragPane);
  next.splice(next.indexOf(b.dataset.islandPane)+(after?1:0),0,usageDragPane);
  usageData=await api('usage/order',{ids:next.map(p=>usageProviderId(p.slice('quota-'.length)))});
  renderUsage();
  toast('来源顺序已更新：'+(usageData?.providers?.[0]?.name||'')+' 显示在刘海胶囊上');
 }));
}
// 额度来源侧栏：顺序跟服务端一致（拖动排序后立刻反映）；右侧状态 = 圆点 + 文字（已连接 / 已关闭 / 未连接）。
function renderQuotaSide(snapshot){
 const list=snapshot?.providers||[],nav=$('#quotaNav');
 if(!nav||!list.length)return;
 const order=list.map(p=>usagePaneFor(p.id)).join(',');
 if(order!==usageSidebarOrder){
  usageSidebarOrder=order;
  for(const p of list){const b=nav.querySelector(`[data-island-pane="quota-${usagePaneFor(p.id)}"]`);if(b)nav.append(b);}
 }
 for(const p of list){
  const on=p.available&&p.enabled!==false;
  setSideStatus('quota-'+usagePaneFor(p.id),!on?'off':p.stale||p.kind==='balance'&&p.isAvailable===false?'aborted':'idle',!p.available?'未连接':!on?'已关闭':p.stale?'已过期':p.kind==='balance'&&p.isAvailable===false?'余额不足':'已连接');
 }
}
// 官方余额保留十进制原文，不经过浮点换算，也不与百分比窗口混用。
function deepseekBalanceCard(balance){
 const card=document.createElement('div');card.className='usage-card usage-balance-card';
 const head=document.createElement('div');head.className='usage-card-head';
 const title=document.createElement('span');title.textContent=balance.currency==='CNY'?'人民币 · CNY':'美元 · USD';
 const total=document.createElement('strong');total.textContent=balance.currency+' '+balance.total;head.append(title,total);card.append(head);
 for(const [label,value] of [['赠送余额',balance.granted],['充值余额',balance.toppedUp]]){
  const row=document.createElement('div');row.className='usage-balance-fact';
  const name=document.createElement('span');name.textContent=label;const amount=document.createElement('span');amount.textContent=balance.currency+' '+value;row.append(name,amount);card.append(row);
 }
 return card;
}
const balanceSymbol=currency=>currency==='USD'?'$':'¥';
// 占比卡：与其它额度卡同一套 .meter 颜色，但数字是「余额 ÷ 分母」的剩余占比（和刘海圆环同向）。
function deepseekPercentCard(view){
 const card=document.createElement('div');card.className='usage-card usage-balance-card';
 if(Number.isFinite(view?.percent))card.dataset.level=usageLevel(view.percent);
 const head=document.createElement('div');head.className='usage-card-head';
 const title=document.createElement('span');title.textContent='余额占比';
 const percent=document.createElement('strong');percent.textContent=view?.percentText?view.percentText+'%':'—';
 head.append(title,percent);
 const meter=document.createElement('div');meter.className='meter';
 const fill=document.createElement('i');fill.style.width=Math.min(100,Math.max(0,view?.percent||0))+'%';meter.append(fill);
 const foot=document.createElement('div');foot.className='usage-card-foot';
 const current=document.createElement('span');current.textContent=view?.amountText?`余额 ${balanceSymbol(view.currency)}${view.amountText}`:'余额 —';
 const denominator=document.createElement('span');denominator.textContent='分母 '+balanceSymbol(view?.currency)+view?.denominator;
 foot.append(current,denominator);
 card.append(head,meter,foot);
 return card;
}
function renderDeepSeekBalance(provider){
 const box=$('#usageDeepseekBalances');box.replaceChildren();
 const view=provider?.balanceView;
 if(view?.percent!==null&&view?.percent!==undefined)box.append(deepseekPercentCard(view));
 if(provider?.balances?.length)box.append(...provider.balances.map(deepseekBalanceCard));
 else{const p=document.createElement('p');p.className='usage-empty';p.textContent=provider?.reason||'尚未读取到官方余额';box.append(p);}
 // 刘海显示设置：分段控件与分母输入直接反映服务端快照；余额模式下分母不可用。
 const mode=view?.mode==='percent'?'percent':'balance',currency=view?.currency==='USD'?'USD':'CNY';
 setSeg('deepseekDisplaySegs',mode);
 setSeg('deepseekCurrencySegs',currency);
 const input=$('#deepseekDenominator');
 if(input&&document.activeElement!==input)input.value=view?.denominator||'100.00';
 $('#deepseekDenominatorPrefix').textContent=balanceSymbol(currency);
 input.disabled=mode!=='percent';
 $('#deepseekDenominatorSave').disabled=mode!=='percent';
 $('#rowUsageDeepseekDenominator').classList.toggle('is-disabled',mode!=='percent');
 const note=[];
 if(view?.amountText!==null&&view?.amountText!==undefined){
  note.push(mode==='percent'
   ?`刘海：占比 ${view.percentText}%（分母 ${balanceSymbol(view.currency)}${view.denominator}）`
   :`刘海：余额 ${balanceSymbol(view.currency)}${view.amountText}（上方横排两位小数）`);
 }
 if(provider?.isAvailable!==null&&provider?.isAvailable!==undefined)note.push(provider.isAvailable?'官方状态：余额可用':'官方状态：余额不足，暂不可调用');
 if(provider?.lastSuccessfulAt)note.push('最近成功：'+new Date(provider.lastSuccessfulAt).toLocaleString('zh-CN'));
 if(provider?.stale)note.push('已过期：当前显示上次成功的余额');
 if(provider?.error)note.push('⚠ '+provider.error);
 note.push('充值余额是当前剩余金额，不是累计充值。刷新遵循缓存与失败退避。');
 $('#usageDeepseekNote').textContent=note.join('；');
 const source=provider?.keySource,name=provider?.keyHint||'DEEPSEEK_API_KEY';
 $('#usageDeepseekKeyStatus').textContent=source==='manual'?'已保存专用于官方余额的手动 Key':source==='env'?'环境变量 '+name:source==='zsh'?'zsh 配置 '+name+'（~/.zshrc 等，只读）':'未配置 · 可在 zsh 配置，或在此填写';
 $('#usageDeepseekKeyClear').disabled=source!=='manual';
}
function renderDeepSeekLedger(ledger,error=''){
 const number=value=>value===null||value===undefined?'—':Number(value).toLocaleString('zh-CN');
 const money=value=>value>0&&value<0.0001?'< ¥0.0001':'¥'+Number(value).toLocaleString('zh-CN',{minimumFractionDigits:4,maximumFractionDigits:4});
 const cost=value=>value.costCnyMin===null||value.costCnyMin===undefined?'—':Math.abs(value.costCnyMax-value.costCnyMin)<1e-10?money(value.costCnyMin):money(value.costCnyMin)+'–'+money(value.costCnyMax);
 const row=(label,value)=>{
  const tr=document.createElement('tr'),th=document.createElement('th');th.scope='row';th.textContent=label;
  const state=document.createElement('small');state.textContent=value.requests+' 次请求 · '+value.measured+' 次已计量'+(value.unmeasured?' · '+value.unmeasured+' 次用量未知':'')+(value.pricingVersions?.length?' · '+value.pricingVersions.join('、'):'');th.append(state);tr.append(th);
  for(const key of ['input','output','total']){const td=document.createElement('td');td.textContent=number(value[key]);if(value.unmeasured&&value.measured){const small=document.createElement('small');small.textContent='已知部分';td.append(small);}tr.append(td);}
  const td=document.createElement('td');td.textContent=cost(value);const small=document.createElement('small');small.textContent=value.unpricedRequests?value.unpricedRequests+' 次费用未知':value.pricedRequests?'按请求价格版本估算':'费用未知';td.append(small);tr.append(td);return tr;
 };
 const versions=[...new Set((ledger?.models||[]).flatMap(m=>m.pricingVersions||[]))];
 for(const box of document.querySelectorAll('[data-deepseek-ledger-rows]')){
  box.replaceChildren();
  if(!ledger?.total?.requests){const tr=document.createElement('tr'),td=document.createElement('td');td.colSpan=5;td.textContent='尚无 bobo 发出的官方 DeepSeek 请求';tr.append(td);box.append(tr);continue;}
  box.append(row('接入后合计',ledger.total));
  for(const day of [...(ledger.days||[])].sort((a,b)=>b.day.localeCompare(a.day)))for(const model of day.models)box.append(row(day.day+' / '+model.model,model));
 }
 for(const note of document.querySelectorAll('[data-deepseek-ledger-note]'))note.textContent=(ledger?.since?'自 '+new Date(ledger.since).toLocaleString('zh-CN')+' 起，':'')+'仅统计 bobo 实际发往官方 DeepSeek 的可观测请求；本地缓存不计调用。按 '+(ledger?.timezone||'本机时区')+' 分日。';
 for(const detail of document.querySelectorAll('[data-deepseek-ledger-detail]'))detail.textContent=(error?'⚠ '+error+'。':'')+'未知或流中断用量不按 0 计，合计只包含已知部分；费用为 token 估算，思考 token 已含在输出中。'+(versions.length?'价格版本：'+versions.join('、')+'。':'尚无可计价记录。')+'不包含外部 dsh 历史，不用余额差推算消费，不是官方全账户账单。';
}
function usageCard(w){
 const card=document.createElement('div');card.className='usage-card';card.dataset.level=usageLevel(w.remainingPercent);
 if(w.aside)card.dataset.aside='true';
 const head=document.createElement('div');head.className='usage-card-head';
 const title=document.createElement('span');title.textContent=w.label||'额度窗口';
 const remain=document.createElement('strong');remain.textContent='剩 '+fmtPercent(w.remainingPercent)+'%';
 head.append(title,remain);
 const meter=document.createElement('div');meter.className='meter';
 const fill=document.createElement('i');fill.style.width=Math.min(100,Math.max(0,w.usedPercent))+'%';meter.append(fill);
 const foot=document.createElement('div');foot.className='usage-card-foot';
 const limitTxt=w.limitUSD?'已用 '+money(w.usedUSD)+' / $'+w.limitUSD:'已用 '+fmtPercent(w.usedPercent)+'%';
 const used=document.createElement('span');used.textContent=limitTxt+(w.status&&w.status!=='ok'?' · 已限额':'');
 // 没有重置时间的金额窗口（Claude 的额外用量按账单月结算）不显示倒计时。
 const reset=document.createElement('span');reset.textContent=w.resetInSec?resetText(w.resetInSec):(w.limitUSD?'按账单月结算':'可重新计算');
 foot.append(used,reset);
 card.append(head,meter,foot);
 return card;
}
// 每天一行：日期 + 条形 + 费用；模型行用 .model 网格（名称 + 费用 + 次数）。
function usageRow(label,{ratio,text,sub,cls}={}){
 const row=document.createElement('div');row.className='usage-day'+(cls?' '+cls:'');
 const name=document.createElement('span');name.className='name';name.textContent=label;row.append(name);
 if(ratio!==undefined){const bar=document.createElement('span');bar.className='bar';const fill=document.createElement('i');fill.style.width=Math.min(100,Math.max(0,ratio*100))+'%';bar.append(fill);row.append(bar);}
 const val=document.createElement('span');val.className='val';val.textContent=text;row.append(val);
 if(sub){const calls=document.createElement('span');calls.className='calls';calls.textContent=sub;row.append(calls);}
 return row;
}
function renderUsageWindows(selector,p){
 const box=$(selector);box.replaceChildren();
 const empty=text=>{const d=document.createElement('div');d.className='usage-empty';d.textContent=text;box.append(d);};
 if(!p){empty('正在读取…');return;}
 if(!p.available){empty(p.reason||'暂不可用');return;}
 if(!p.windows.length){empty('账号没有返回额度窗口。');return;}
 for(const w of p.windows)box.append(usageCard(w));
}
// 来源启停：只影响刘海胶囊的可选来源与切换循环，数据照常读取。
function usageSwitch(row,label,on,id){
 const cell=$(row);cell.querySelector('.switch')?.remove();
 cell.append(toggleSwitch(on,label,async value=>{usageData=await api('usage/enabled',{id,enabled:value});renderUsage();}));
}
function renderUsage(){
 const data=usageData;
 const byId=id=>data?.providers?.find(p=>p.id===id)||null;
 const codex=byId('codex'),claude=byId('claude'),local=byId('opencode-go'),agy=byId('agy'),deepseek=byId('deepseek'),cursor=byId('cursor'),grok=byId('grok');
 renderQuotaSide(data);
 $('#usageUpdated').textContent=data?.updatedAt?'更新于 '+new Date(data.updatedAt).toLocaleTimeString('zh-CN',{hour:'2-digit',minute:'2-digit'}):'每分钟刷新';
 usageSwitch('#rowUsageCodex','刘海胶囊可切换到此来源',codex?.enabled!==false,'codex');
 usageSwitch('#rowUsageClaude','刘海胶囊可切换到此来源',claude?.enabled!==false,'claude');
 usageSwitch('#rowUsageOpencode','刘海胶囊可切换到此来源',local?.enabled!==false,'opencode-go');
 usageSwitch('#rowUsageAgy','刘海胶囊可切换到此来源',agy?.enabled!==false,'agy');
 usageSwitch('#rowUsageDeepseek','刘海胶囊可切换到此来源',deepseek?.enabled!==false,'deepseek');
 usageSwitch('#rowUsageCursor','刘海胶囊可切换到此来源',cursor?.enabled!==false,'cursor');
 usageSwitch('#rowUsageGrok','刘海胶囊可切换到此来源',grok?.enabled!==false,'grok');
 renderDeepSeekBalance(deepseek);
 // 额度重置提醒：订阅窗口回到 100% 时提醒（服务端检测并走通知岛的提醒通道）。
 const resetRow=$('#rowUsageResetNotify');
 resetRow.querySelector('.switch')?.remove();
 resetRow.append(toggleSwitch(data?.notifyReset!==false,'额度重置时提醒',async value=>{usageData=await api('usage/reset-notify',{enabled:value});renderUsage();}));
 $('#usageKeyStatus').textContent=data?(local?.keySource==='manual'?'手动配置'+(local?.keyHint?'（尾号 '+local.keyHint+'）':''):local?.keySource==='env'?'环境变量 OPENCODE_API_KEY':local?.keySource==='auth'?'opencode 本机登录':local?.keySource==='cli'?'OpenCode CLI 当前登录':'未配置（仅显示本机花费历史）'):'读取中…';
 $('#usageKeyClear').disabled=local?.keySource!=='manual';
 // Claude Code：登录来源（~/.claude/.credentials.json / 钥匙串 / 手动 Token / 环境变量）与额度窗口；
 // 直连（没有 VPN / 代理）时默认整个跳过请求，这里给一个显式开关。
 const claudeDirectRow=$('#rowUsageClaudeDirect');
 claudeDirectRow.querySelector('.switch')?.remove();
 claudeDirectRow.append(toggleSwitch(data?.claudeDirect===true,'直连时也请求',async value=>{usageData=await api('usage/claude-direct',{enabled:value});renderUsage();toast(value?'直连时也会请求 Claude 额度':'直连时不再请求 Claude 额度');}));
 $('#usageClaudeKeyStatus').textContent=data?(claude?.keySource==='manual'?'手动 Token'+(claude?.keyHint?'（尾号 '+claude.keyHint+'）':''):claude?.keySource==='env'?'环境变量 CLAUDE_CODE_OAUTH_TOKEN':claude?.keySource==='file'?'~/.claude/.credentials.json':claude?.keySource==='keychain'?'macOS 钥匙串（Claude Code-credentials）':'未检测到登录'):'读取中…';
 $('#usageClaudeKeyClear').disabled=claude?.keySource!=='manual';
 renderUsageWindows('#usageCodexWindows',codex);
 renderUsageWindows('#usageClaudeWindows',claude);
 renderUsageWindows('#usageOpencodeWindows',local);
 renderUsageWindows('#usageAgyWindows',agy);
 renderUsageWindows('#usageCursorWindows',cursor);
 renderUsageWindows('#usageGrokWindows',grok);
 const cursorAuthSources={'grok-bot':'Grok Bot 本机登录（钥匙串解密）','cursor-app':'Cursor.app 本机 JWT 登录',keychain:'macOS 钥匙串（cursor-access-token）',file:'~/.cursor/auth.json'};
 $('#usageCursorNote').textContent=cursor?.error?'⚠ '+cursor.error:cursor?.reason||('登录来源：'+(cursorAuthSources[cursor?.keySource]||'Cursor / Grok Bot')+'；Total 是补充明细，重置时间以 Cursor 账单周期为准。');
 $('#usageGrokNote').textContent=grok?.error?'⚠ '+grok.error:grok?.reason||('登录来源：'+(cursorAuthSources[grok?.keySource]||'Cursor / Grok Bot')+'；显示 Sand 订阅或试用额度，试用到期不作为周期重置。');
 const codexBits=[];
 if(codex?.plan)codexBits.push('套餐：'+codex.plan);
 if(codex?.credits?.unlimited)codexBits.push('额度无上限（credits unlimited）');
 else if(codex?.credits?.hasCredits||codex?.credits?.balance)codexBits.push('Credits 余额 $'+String(codex.credits.balance));
 if(codex?.available&&!codex.windows.length)codexBits.push('这个套餐目前没有返回窗口额度');
 if(codex?.error)codexBits.push('⚠ '+codex.error);
 $('#usageCodexNote').textContent=codexBits.join('；')||'额度窗口由 ChatGPT 返回，重置时间以服务端为准。';
 // Claude Code：窗口直接来自 Anthropic 的用量接口，说明里带上套餐与登录来源。
 const claudeBits=[];
 if(claude?.needsDirectConfirm)claudeBits.unshift('检测到直连（没有 VPN / 代理）：已跳过请求，点「刷新额度」可确认后请求一次');
 if(claude?.plan)claudeBits.push('套餐：'+claude.plan);
 if(claude?.available&&!claude.windows.length)claudeBits.push('这个账号目前没有返回额度窗口');
 if(claude?.error)claudeBits.push('⚠ '+claude.error);
 $('#usageClaudeNote').textContent=claudeBits.join('；')||'额度窗口来自 Anthropic 的用量接口（/api/oauth/usage），只读本机登录、不刷新也不改写凭据。';
 const agyBits=[];
 if(agy?.plan)agyBits.push('方案：'+agy.plan);
 if(agy?.available&&!agy.windows.length)agyBits.push('当前没有返回窗口额度');
 if(agy?.error)agyBits.push('⚠ '+agy.error);
 const agyDefaultNote=agy?.keySource==='local-server'?'配额数据来自本地 Antigravity Language Server 接口（RetrieveUserQuotaSummary），只读不登录。':'配额数据来自 Antigravity CLI 的 /usage 报告（agy -p /usage --output-format json），只读本机登录。';
 $('#usageAgyNote').textContent=agyBits.join('；')||agyDefaultNote;
 // OpenCode Go：百分比来自官方用量接口（权威），每日花费/模型明细来自本机数据库（估算）。
 const keyLabel=local?.keySource==='manual'?'手动填写的 Key':local?.keySource==='env'?'环境变量 OPENCODE_API_KEY':local?.keySource==='auth'?'OpenCode 旧版本机登录':local?.keySource==='cli'?'OpenCode CLI 当前登录':'未配置';
 const localBits=[local?.available
  ?'额度百分比与重置时间来自 OpenCode Go 官方用量接口（'+keyLabel+'）'
  :'未读取到官方额度（'+keyLabel+'）；不会用本机费用推算剩余额度'];
 localBits.push('每日花费与模型汇总只反映本机 OpenCode 历史，不代表订阅有效或账号剩余额度');
 if(local?.historyError)localBits.push(local.historyError);
 $('#usageOpencodeNote').textContent=localBits.join('；');
 // 只有本机数据才有历史：最近 30 天按天汇总 + 按模型汇总。
 const days=$('#usageDays');days.replaceChildren();
 const daily=local?.daily||[];
 if(!daily.length){const p=document.createElement('div');p.className='usage-day muted';p.textContent=local?.historyError||'最近 30 天没有用量记录';days.append(p);}
 const maxDay=Math.max(...daily.map(d=>d.costUSD),0);
 for(const d of [...daily].reverse()){
  const time=new Date(d.day+'T00:00:00'),weekday='周'+'日一二三四五六'[time.getDay()];
  days.append(usageRow(d.day.slice(5)+' '+weekday,{ratio:maxDay?d.costUSD/maxDay:0,text:money(d.costUSD)+' · '+d.calls+' 次'}));
 }
 const models=$('#usageModels');models.replaceChildren();
 const rows=local?.models||[];
 if(!rows.length){const p=document.createElement('div');p.className='usage-day muted';p.textContent='暂无模型用量';models.append(p);}
 for(const m of rows)models.append(usageRow(m.name,{text:money(m.costUSD),sub:m.calls+' 次',cls:'model'}));
}
async function loadUsage(){
 try{
  usageData=await api('usage?refresh=1');
  renderUsage();
  await loadAIUsage();
 }catch(e){toast(e.message);}
}
const usageClaudeDirect=()=>usageData?.providers.find(p=>p.id==='claude');
// Claude 的直连确认：服务端发现没走 VPN / 代理时会先跳过请求（避免从直连 IP 携带登录被风控），
// 用户在这里明确确认后再带 ?direct=1 / {direct:true} 请求一次；不想每次确认可以在分栏里打开开关。
const claudeDirectAsk=()=>confirm('当前到 Claude 的路径是直连（没有 VPN / 代理），携带登录请求可能被 Anthropic 风控。\n\n仍然请求一次吗？（不想每次确认，可在「用量 → Claude Code」里打开「直连时也请求」）');
$('#usageRefresh').onclick=guard(async()=>{
 const button=$('#usageRefresh');button.disabled=true;
 try{
  let data=await api('usage?refresh=1');
  if(data?.providers.find(p=>p.id==='claude')?.needsDirectConfirm&&claudeDirectAsk())data=await api('usage?refresh=1&direct=1');
  usageData=data;renderUsage();
  await loadAIUsage();
  toast('已刷新额度');
 }finally{button.disabled=false;}
});
// 手动 Key：保存前先让服务端调一次接口验证；清除后回退到环境变量 / opencode 本机登录。
$('#usageKeyForm').onsubmit=guard(async e=>{
 e.preventDefault();
 const key=$('#usageKey').value.trim();
 if(!key)return toast('请输入 API Key');
 $('#usageKeySave').disabled=true;
 try{
  const r=await api('usage/key',{key});
  usageData=r.snapshot||await api('usage');renderUsage();
  if(r.ok)$('#usageKey').value='';
  toast(r.message);
 }finally{$('#usageKeySave').disabled=false;}
});
$('#usageKeyClear').onclick=guard(async()=>{
 const r=await api('usage/key',{clear:true});
 usageData=r.snapshot||await api('usage');renderUsage();
 toast(r.message);
});
// DeepSeek 余额专用 Key：由用户主动填写，只交给固定的官方余额接口。
$('#usageDeepseekKeyForm').onsubmit=guard(async e=>{
 e.preventDefault();const key=$('#usageDeepseekKey').value.trim();if(!key)return toast('请输入 DeepSeek 官方 API Key');
 const button=$('#usageDeepseekKeySave');button.disabled=true;
 try{const r=await api('usage/key',{id:'deepseek',key});usageData=r.snapshot||await api('usage');renderUsage();if(r.ok)$('#usageDeepseekKey').value='';toast(r.message);}
 finally{button.disabled=false;}
});
$('#usageDeepseekKeyClear').onclick=guard(async()=>{const r=await api('usage/key',{id:'deepseek',clear:true});usageData=r.snapshot||await api('usage');renderUsage();toast(r.message);});
// 刘海显示方式 / 币种 / 占比分母：只更新 usage.json 里的显示设置，服务端立即重算并推送，不重新请求余额接口。
const deepseekView=()=>usageData?.providers?.find(p=>p.id==='deepseek')?.balanceView||{};
async function saveDeepSeekBalance(patch){
 const view=deepseekView();
 try{
  usageData=await api('usage/balance',{mode:view.mode||'balance',currency:view.currency||'CNY',denominator:view.denominator||'100.00',...patch});
  renderUsage();
  if(patch.denominator!==undefined){const input=$('#deepseekDenominator');if(input)input.value=deepseekView().denominator||'';}
  toast('已更新 DeepSeek 刘海显示');
 }catch(e){renderUsage();throw e;}
}
bindSeg('deepseekDisplaySegs',value=>saveDeepSeekBalance({mode:value}));
bindSeg('deepseekCurrencySegs',value=>saveDeepSeekBalance({currency:value}));
$('#usageDeepseekDisplayForm').onsubmit=guard(async e=>{
 e.preventDefault();
 const input=$('#deepseekDenominator'),value=input.value.trim();
 if(!/^\d{1,12}(?:\.\d{1,2})?$/.test(value)||!(Number(value)>0))return toast('分母必须是大于 0 的金额，最多两位小数');
 if(input.disabled)return;
 await saveDeepSeekBalance({denominator:value});
});
$('#deepseekUsageRefresh').onclick=guard(loadAIUsage);
// Claude Code：手动 Token 的保存 / 清除，以及显式读取 macOS 钥匙串（读一次并验证，之后 bobo 自动读、不再弹授权）。
// 保存 Token 与读取钥匙串都会真的带一次登录请求：被直连闸门拦下时先确认，再带 direct 重试。
async function claudeKeyAction(payload){
 let r=await api('usage/key',{id:'claude',...payload});
 if(r?.needsDirectConfirm&&claudeDirectAsk())r=await api('usage/key',{id:'claude',...payload,direct:true});
 return r;
}
$('#usageClaudeKeyForm').onsubmit=guard(async e=>{
 e.preventDefault();
 const key=$('#usageClaudeKey').value.trim();
 if(!key)return toast('请输入 OAuth Token');
 $('#usageClaudeKeySave').disabled=true;
 try{
  const r=await claudeKeyAction({key});
  usageData=r.snapshot||await api('usage');renderUsage();
  if(r.ok)$('#usageClaudeKey').value='';
  toast(r.message);
 }finally{$('#usageClaudeKeySave').disabled=false;}
});
$('#usageClaudeKeyClear').onclick=guard(async()=>{
 const r=await api('usage/key',{id:'claude',clear:true});
 usageData=r.snapshot||await api('usage');renderUsage();
 toast(r.message);
});
$('#usageClaudeKeychain').onclick=guard(async()=>{
 const button=$('#usageClaudeKeychain');button.disabled=true;
 try{
  const r=await claudeKeyAction({keychain:true});
  usageData=r.snapshot||await api('usage');renderUsage();
  toast(r.message);
 }finally{button.disabled=false;}
});
function openUsage(){if(!windowActive||usageTimer)return;loadUsage();usageTimer=setInterval(()=>guard(loadUsage)(),60000);}
function usageClose(){if(usageTimer){clearInterval(usageTimer);usageTimer=null;}}

// 设备：CPU / 内存 / 磁盘 / 网络，以及色彩滤镜与 awake。指标每 3 秒读一次快照，离开视图就停掉定时器。
// 进程列表另走按需接口（服务端缓存 1.5 秒）：只在设备视图可见、当前分栏有进程且页面在前台时每 3 秒拉一次，
// 切走或切到后台立即停——这块的开销全在这里，不在服务端常驻采样里。
let deviceData=null,networkData=null,deviceTimer=null,devicePane='cpu',processTimer=null,processRows='',processData=null,processSortSeen='',linksData=null,linksTimer=null,linksFollowup=null,linksLoading=false;
const devicePanes=['cpu','memory','disk','network','color-filter','awake'];
function showDevicePane(name){
 const next=devicePanes.includes(name)?name:devicePanes[0];
 devicePane=next;
 for(const p of document.querySelectorAll('#deviceWorkspace [data-device-pane-content]'))p.hidden=p.dataset.devicePaneContent!==next;
 for(const b of document.querySelectorAll('#deviceWorkspace [data-device-pane]'))b.setAttribute('aria-pressed',String(b.dataset.devicePane===next));
 $('#deviceRefresh').hidden=next==='awake'||next==='color-filter';
 if(next==='awake')loadAwakeSettings();
 syncColorFilterPolling();
 syncProcessPolling();
 syncLinksPolling();
}
for(const b of document.querySelectorAll('#deviceWorkspace [data-device-pane]'))b.onclick=()=>showDevicePane(b.dataset.devicePane);
// 色彩滤镜跟系统「辅助功能 → 显示」同一组控件：开关、类型、强度。强度按 0–100% 显示。类型不连带打开。
let colorFilter=null,colorFilterTimer=null,colorFilterSaving=false,colorFilterSlide=null;
function filterHue(value){return 'hsl('+Math.round(Math.min(1,Math.max(0,Number(value)||0))*360)+' 90% 50%)';}
function filterPercent(value){const n=Number(value);return (Number.isFinite(n)?Math.round(Math.min(1,Math.max(0,n))*100):0)+'%';}
function colorFilterActive(){return windowActive&&!$('#deviceWorkspace').hidden&&devicePane==='color-filter'&&!document.hidden;}
function syncColorFilterPolling(){
 const active=colorFilterActive();
 if(!active){if(colorFilterTimer){clearInterval(colorFilterTimer);colorFilterTimer=null;}return;}
 if(!colorFilterTimer)colorFilterTimer=setInterval(loadColorFilter,4000);
 loadColorFilter();
}
document.addEventListener('visibilitychange',syncColorFilterPolling);
function renderColorFilter(){
 const snap=colorFilter,ready=!!snap?.supported,row=$('#rowColorFilter');
 let input=row.querySelector('.switch input');
 if(!input){row.append(toggleSwitch(false,'色彩滤镜',value=>saveColorFilter({enabled:value})));input=row.querySelector('.switch input');}
 if(document.activeElement!==input)input.checked=snap?.enabled===true;
 input.disabled=!ready||colorFilterSaving;
 const type=$('#colorFilterType'),intensity=$('#colorFilterIntensity'),hue=$('#colorFilterHue');
 const kinds=['1','2','4','8','16'];
 type.disabled=!ready||colorFilterSaving;
 intensity.disabled=!ready||snap?.adjustable===false||(colorFilterSaving&&document.activeElement!==intensity);
 hue.disabled=!ready||snap?.adjustable===false||(colorFilterSaving&&document.activeElement!==hue);
 if(document.activeElement!==type)type.value=snap&&kinds.includes(String(snap.type))?String(snap.type):(type.value||'1');
 $('#rowColorFilterHue').hidden=type.value!=='16';
 if(snap&&!colorFilterSaving&&document.activeElement!==intensity){
  const min=Number.isFinite(snap.intensityMin)?snap.intensityMin:0.25,max=Number.isFinite(snap.intensityMax)?snap.intensityMax:1;
  intensity.min=String(min);intensity.max=String(max);
  intensity.value=String(Math.min(max,Math.max(min,snap.intensity)));
 }
 if(snap&&!colorFilterSaving&&document.activeElement!==hue)hue.value=String(Math.min(1,Math.max(0,snap.hue)));
 $('#colorFilterIntensityValue').textContent=filterPercent(intensity.value);
 $('#colorFilterHueSwatch').style.background=filterHue(hue.value);
 $('#colorFilterNote').textContent=snap?.reason||'读取色彩滤镜…';
}
async function loadColorFilter(){
 if(colorFilterSaving)return;
 try{colorFilter=await api('color-filter');renderColorFilter();}
 catch(e){$('#colorFilterNote').textContent=e.message;}
}
async function saveColorFilter(patch){
 colorFilterSaving=true;
 try{colorFilter=await api('color-filter',patch);}
 catch(e){
  $('#colorFilterNote').textContent=e.message;
  try{colorFilter=await api('color-filter');}catch{}
  throw e;
 }finally{colorFilterSaving=false;renderColorFilter();}
}
function commitColorFilter(patch){
 clearTimeout(colorFilterSlide);colorFilterSlide=null;
 if(!colorFilter?.supported)return;
 saveColorFilter(patch).catch(e=>toast(e.message));
}
$('#colorFilterType').onchange=()=>{
 $('#rowColorFilterHue').hidden=$('#colorFilterType').value!=='16';
 commitColorFilter({type:Number($('#colorFilterType').value)});
};
$('#colorFilterIntensity').oninput=()=>{
 $('#colorFilterIntensityValue').textContent=filterPercent($('#colorFilterIntensity').value);
 if(!colorFilter?.supported)return;
 clearTimeout(colorFilterSlide);
 colorFilterSlide=setTimeout(()=>commitColorFilter({intensity:Number($('#colorFilterIntensity').value)}),180);
};
$('#colorFilterIntensity').onchange=()=>commitColorFilter({intensity:Number($('#colorFilterIntensity').value)});
$('#colorFilterHue').oninput=()=>{
 $('#colorFilterHueSwatch').style.background=filterHue($('#colorFilterHue').value);
 if(!colorFilter?.supported||$('#colorFilterType').value!=='16')return;
 clearTimeout(colorFilterSlide);
 colorFilterSlide=setTimeout(()=>commitColorFilter({hue:Number($('#colorFilterHue').value)}),180);
};
$('#colorFilterHue').onchange=()=>{if($('#colorFilterType').value==='16')commitColorFilter({hue:Number($('#colorFilterHue').value)});};
renderColorFilter();
// 进程列表：CPU 分栏按占用率、内存分栏按常驻内存（RSS）排序，服务端只回前 15 条。
function processSort(){return devicePane==='memory'?'memory':'cpu';}
function processBox(){return devicePane==='memory'?$('#deviceMemoryProcesses'):$('#deviceProcesses');}
function syncProcessPolling(){
 const active=windowActive&&!$('#deviceWorkspace').hidden&&(devicePane==='cpu'||devicePane==='memory')&&!document.hidden;
 if(!active){if(processTimer){clearInterval(processTimer);processTimer=null;}return;}
 const sort=processSort(),start=!processTimer;
 if(start)processTimer=setInterval(loadProcesses,3000);
 if(start||processSortSeen!==sort)loadProcesses();   // 刚进入或切了分栏：立即拉一次，不用等下一个 3 秒
 processSortSeen=sort;
}
document.addEventListener('visibilitychange',syncProcessPolling);
document.addEventListener('visibilitychange',syncLinksPolling);
async function loadProcesses(){
 const sort=processSort();
 try{
  const data=await api('devices/processes?limit=15&sort='+sort);
  if(sort!==processSort())return;   // 拉取期间切了分栏，这份结果已经不对应当前列表
  processData=data;renderProcesses(sort);
 }catch(e){
  // 失败时保留上一次的列表，只在页脚说明原因，避免面板闪空。
  processData={error:e.message,processes:processData?.processes||[],count:processData?.count,updatedAt:processData?.updatedAt||0};
  renderProcesses(sort);
 }
}
// 数据没变就不重建 DOM：省重排，也避免鼠标悬停时整行被替换。
function renderProcesses(sort){
 const box=processBox();if(!box)return;
 const data=processData||{},rows=data.processes||[],key=JSON.stringify([sort,data.error,data.updatedAt,rows]);
 if(key===processRows)return;
 processRows=key;box.replaceChildren();
 if(!rows.length){
  const p=document.createElement('div');p.className='usage-day muted';p.textContent=data.error||'正在采样…';box.append(p);return;
 }
 const head=document.createElement('div');head.className='process-row process-head';
 for(const [label,cls] of [['进程','name'],['PID','num'],['CPU','num'],['内存','num'],['运行时间','num']]){const s=document.createElement('span');s.className=cls;s.textContent=label;head.append(s);}
 box.append(head);
 for(const r of rows){
  const row=document.createElement('div');row.className='process-row'+(r.self?' self':'');
  const name=document.createElement('span');name.className='name';name.textContent=r.self?'bobo':(r.name||'');name.title=(r.self?'bobo 本机进程 · ':'')+(r.name||'')+' · PID '+r.pid;
  if(r.self){const tag=document.createElement('span');tag.className='tag';tag.textContent=/^bobo$/i.test(r.name||'')?'应用':'服务';name.append(tag);}
  const pid=document.createElement('span');pid.className='num';pid.textContent=String(r.pid);
  const cpu=document.createElement('span');cpu.className='num';cpu.textContent=(Number(r.cpu)||0).toFixed(1)+'%';
  const mem=document.createElement('span');mem.className='num';mem.textContent=deviceGB(r.memory);mem.title=devicePercent(r.memoryPercent)+' 的物理内存';
  const time=document.createElement('span');time.className='num';time.textContent=r.elapsed||'';
  row.append(name,pid,cpu,mem,time);box.append(row);
 }
 const foot=document.createElement('div');foot.className='process-foot';
 foot.textContent=[data.error||'','bobo 固定在最前',(sort==='memory'?'按内存占用排序':'按 CPU 占用排序'),'共 '+(data.count??rows.length)+' 个进程',data.updatedAt?'更新于 '+deviceClock(data.updatedAt):''].filter(Boolean).join(' · ');
 box.append(foot);
}
// 服务线路：延迟信号 + 出口 IP 与纯净度。只在「设备 → 网络」分栏打开、页面在前台时拉取：
// 打开时自动检测一次，之后每分钟一次，右下角「检测线路」可强制。探测在服务端后台跑
// （checking 为真时 1.2 秒后再拉一次），数据都来自服务端缓存，页面不做任何网络判断。
const linkIcons={direct:'sf-network',proxy:'sf-network',codex:'provider-codex',claude:'provider-claude',opencode:'provider-opencode',deepseek:'provider-dsh',agy:'provider-agy',t3:'provider-t3',grok:'/provider-grok.png'};
function syncLinksPolling(){
 const active=windowActive&&!$('#deviceWorkspace').hidden&&devicePane==='network'&&!document.hidden;
 if(!active){
  if(linksTimer){clearInterval(linksTimer);linksTimer=null;}
  if(linksFollowup){clearTimeout(linksFollowup);linksFollowup=null;}
  return;
 }
 if(!linksTimer){linksTimer=setInterval(()=>loadLinks(),60000);loadLinks();}
}
async function loadLinks(force=false){
 if(linksLoading)return;
 linksLoading=true;
 try{linksData=await api('links'+(force?'?refresh=1':''));}
 catch(e){linksData={...(linksData||{}),error:e.message,checking:false};}
 finally{linksLoading=false;}
 renderLinks();
 if(linksFollowup){clearTimeout(linksFollowup);linksFollowup=null;}
 if(linksData.checking&&windowActive&&!document.hidden&&!$('#deviceWorkspace').hidden&&devicePane==='network')linksFollowup=setTimeout(()=>{linksFollowup=null;loadLinks();},1200);
}
// IPv6 太长，只留头两组与最后一组；完整地址在悬停提示里。
const shortIp=ip=>{const s=String(ip||'');if(!s.includes(':'))return s;const p=s.split(':');return p.length>3?p[0]+':'+p[1]+':…:'+p[p.length-1]:s;};
const shortProxy=p=>String(p||'').replace(/^[a-z0-9]+:\/\//i,'');
// 副标题里只放「这条线路本身」的信息：服务域名、出口 IP 与位置；路线（经代理 / 直连）、
// 出口归属（ASN 名称）与详情都在悬停提示里，避免把类型 / 风控挤出这一行。
// 位置用中点分隔而不是括号：放不下时从尾巴截断，不会留下半个括号。
const linkBits=r=>{
 const bits=[];
 if(r.kind==='exit')bits.push(r.id==='direct'?'系统路由（可能含 VPN）':'系统代理 '+shortProxy(r.proxy));
 else bits.push(r.show||r.host||'');
 if(r.ip){
  const place=r.kind==='exit'?[r.city,r.country].filter((v,i,a)=>v&&a.indexOf(v)===i).join(' · ')
   :r.ipSource==='route'?'参考出口':r.loc;
  bits.push('出口 '+shortIp(r.ip)+(place?' · '+place:''));
 }else if(!r.ok)bits.push(r.error||'探测失败');
 return bits.filter(Boolean);
};
function linkTitle(r){
 const bits=[r.ok?'首字节 '+r.ms+' ms'+(r.tlsMs?' · TLS '+r.tlsMs+' ms':'')+' · HTTP '+r.status:'探测失败：'+(r.error||'未知原因')];
 bits.push(r.via==='proxy'?'经系统代理 '+(r.proxy||''):'系统路由（未使用显式代理，可能含 VPN）');
 if(r.ip)bits.push('出口 '+r.ip+(r.kind==='service'&&r.ipSource==='route'?'（参考出口，服务未回显）':''));
 if(r.colo)bits.push('Cloudflare '+r.colo+' 节点');
 if(r.loc)bits.push('位置 '+r.loc);
 if(r.info?.typeText)bits.push('类型 '+r.info.typeText+(r.info.source?'（'+r.info.source+'）':''));
 if(r.info?.risk!==null&&r.info?.risk!==undefined)bits.push('风控 '+r.info.risk);
 if(r.checkedAt)bits.push('检测于 '+deviceClock(r.checkedAt));
 return bits.join(' · ');
}
function renderLinks(){
 const box=$('#deviceLinks');if(!box)return;
 const data=linksData||{},rows=data.rows||[];
 box.replaceChildren();
 if(!rows.length){
  const p=document.createElement('div');p.className='link-empty';p.textContent=data.error||'正在检测…';box.append(p);
 }else{
  for(const r of rows){
   const row=document.createElement('div');row.className='link-row';row.title=linkTitle(r);
   row.append(providerGlyph({icon:linkIcons[r.id]||'sf-network'}));
   const main=document.createElement('div');main.className='link-main';
   const name=document.createElement('div');name.className='link-name';name.textContent=r.name||'';main.append(name);
   const sub=document.createElement('div');sub.className='link-sub';
   const text=document.createElement('span');text.className='link-sub-text';text.textContent=linkBits(r).join(' · ');
   sub.append(text);
   // 出口类型 / 风控值单独成段、不参与截断（这是这条线路最该看的信息），按纯净度上色。
   if(r.info?.typeText&&r.info.source){
    const chip=document.createElement('span');chip.className='link-purity';chip.dataset.level=r.info.level||'';
    chip.textContent=r.info.typeText+(r.info.risk===null||r.info.risk===undefined?'':' · 风控 '+r.info.risk);
    sub.append(chip);
   }
   main.append(sub);row.append(main);
   const lat=document.createElement('div');lat.className='link-latency';
   const sig=document.createElement('span');sig.className='link-signal';sig.dataset.level=r.level||'low';sig.setAttribute('aria-label','线路信号 '+(r.bars||0)+' 格，共 4 格');
   for(let i=0;i<4;i++){const bar=document.createElement('i');if(i<r.bars)bar.className='on';sig.append(bar);}
   const ms=document.createElement('b');ms.textContent=r.ok?r.ms+' ms':'—';
   lat.append(sig,ms);row.append(lat);
   const health=document.createElement('span');health.className='link-health';health.dataset.level=r.health||'low';health.textContent=r.healthText||'';
   row.append(health);
   box.append(row);
  }
 }
 const foot=document.createElement('div');foot.className='link-foot';
 foot.textContent=[data.checking?'正在检测…':data.updatedAt?'更新于 '+deviceClock(data.updatedAt):'等待检测',data.error||''].filter(Boolean).join(' · ');
 box.append(foot);
 $('#linksRefresh').disabled=Boolean(data.checking||linksLoading);
}
$('#linksRefresh').onclick=guard(async()=>{$('#linksRefresh').disabled=true;await loadLinks(true);});
// 容量单位照 macOS 的习惯：内存用 About This Mac 的口径（GiB 记作 GB，24 GiB 的机器就是 24 GB），
// 磁盘用 Finder 的十进制（494 GB 的容器就是 494 GB）。两边都写「GB」，只是各自的进位方式。
const deviceGB=(bytes,binary=false)=>{const v=(Number(bytes)||0)/(binary?2**30:1e9);return (v>=100?Math.round(v):Math.round(v*10)/10)+' GB';};
const devicePercent=v=>v===null||v===undefined?'—':Math.round(v*10)/10+'%';
const deviceClock=ts=>new Date(ts).toLocaleTimeString('zh-CN',{hour:'2-digit',minute:'2-digit',second:'2-digit'});
const deviceLoadLevel=ratio=>ratio>=1?'low':ratio>=0.7?'warn':'ok';
// 大卡片复用「用量」的 usage-card / meter 样式（同一套布局与等级配色），只是数值与页脚不同。
function deviceCard({label,value,meter,level,foot}){
 const card=document.createElement('div');card.className='usage-card';card.dataset.level=level||'ok';
 const head=document.createElement('div');head.className='usage-card-head';
 const title=document.createElement('span');title.textContent=label;
 const strong=document.createElement('strong');strong.textContent=value;
 head.append(title,strong);card.append(head);
 if(meter!==undefined){const bar=document.createElement('div');bar.className='meter';const fill=document.createElement('i');fill.style.width=Math.min(100,Math.max(0,Number(meter)||0))+'%';bar.append(fill);card.append(bar);}
 const bits=(foot||[]).filter(Boolean);
 if(bits.length){const row=document.createElement('div');row.className='usage-card-foot';for(const text of bits){const s=document.createElement('span');s.textContent=text;row.append(s);}card.append(row);}
 return card;
}
// 右侧明细用设置页的 settings-card / settings-row（标签左、值右），读不到的整行跳过。
function deviceFacts(selector,rows){
 const box=$(selector);box.replaceChildren();
 const visible=rows.filter(([,v])=>v!==null&&v!==undefined&&v!=='');
 if(!visible.length){const row=document.createElement('div');row.className='settings-row';row.textContent='暂时读不到数据';box.append(row);return;}
 for(const [k,v] of visible){const row=document.createElement('div');row.className='settings-row';const a=document.createElement('span');a.textContent=k;const b=document.createElement('span');b.className='settings-value';b.textContent=v;row.append(a,b);box.append(row);}
}
function renderDevice(){
 const data=deviceData||{},{cpu,memory,disk}=data;
 // 网络读不到也算「部分不可用」：设备视图现在同时管四项指标。
 const error=[data.error,networkData?.error].filter(Boolean).join('；');
 $('#deviceState').textContent=error?(data.available?'部分不可用':'不可用'):data.available?'本机读数':'读取中';
 $('#deviceState').title=error;
 $('#deviceUpdated').textContent=data.updatedAt?'更新于 '+deviceClock(data.updatedAt):'每 2 秒刷新';
 const value=(selector,text,level)=>{const el=$(selector);el.textContent=text;el.dataset.level=level||'';};
 value('#deviceCpuValue',cpu&&cpu.usage!==null?Math.round(cpu.usage)+'%':'—',cpu?.level);
 value('#deviceMemoryValue',memory?Math.round(memory.usedPercent)+'%':'—',memory?.level);
 value('#deviceDiskValue',disk?Math.round(disk.usedPercent)+'%':'—',disk?.level);
 // CPU：占用率与负载均值两张卡片，下面是每个核心的占用条（含百分比）。
 const cpuCards=$('#deviceCpuCards');cpuCards.replaceChildren();
 if(cpu){
  const load=cpu.load||[],ratio=(load[0]||0)/Math.max(1,cpu.cores||1);
  cpuCards.append(
   deviceCard({label:'整机占用率',value:Math.round(cpu.usage)+'%',meter:cpu.usage,level:cpu.level,foot:['共 '+(cpu.cores||'?')+' 核',cpu.model]}),
   deviceCard({label:'负载均值',value:(load[0]??0).toFixed(2),meter:ratio*100,level:deviceLoadLevel(ratio),foot:['5 分钟 '+(load[1]??0).toFixed(2),'15 分钟 '+(load[2]??0).toFixed(2)]}));
 }else cpuCards.append(deviceCard({label:'整机占用率',value:'—',meter:0,level:'ok',foot:['正在采样…']}));
 const cores=$('#deviceCores');cores.replaceChildren();
 const per=cpu?.perCore||[];
 if(!per.length){const p=document.createElement('div');p.className='usage-day muted';p.textContent='正在采样…';cores.append(p);}
 else{
  const grid=document.createElement('div'),labels=document.createElement('div');grid.className='core-grid';labels.className='core-grid-labels';
  per.forEach((v,i)=>{
   const cell=document.createElement('div');cell.className='core';cell.title='核心 '+(i+1)+'：'+devicePercent(v);
   const bar=document.createElement('i');bar.style.height=Math.max(3,Math.min(100,v))+'%';cell.append(bar);grid.append(cell);
   const label=document.createElement('span');label.textContent=Math.round(v)+'%';labels.append(label);
  });
  cores.append(grid,labels);
 }
 // 内存：已用大卡 + 明细；磁盘：已用大卡 + 明细。
 const memoryCards=$('#deviceMemoryCards');memoryCards.replaceChildren();
 memoryCards.append(memory?deviceCard({label:'已用',value:Math.round(memory.usedPercent)+'%',meter:memory.usedPercent,level:memory.level,foot:[deviceGB(memory.used,true)+' / '+deviceGB(memory.total,true),'可用 '+deviceGB(memory.free,true)]}):deviceCard({label:'已用',value:'—',meter:0,level:'ok',foot:['正在采样…']}));
 deviceFacts('#deviceMemoryFacts',[
  ['物理内存',memory?deviceGB(memory.total,true):''],
  ['已用',memory?deviceGB(memory.used,true)+'（'+devicePercent(memory.usedPercent)+'）':''],
  ['缓存（非活跃页）',memory?deviceGB(memory.cached,true):''],
  ['可用',memory?deviceGB(memory.free,true):''],
  ['联动内存',memory?deviceGB(memory.wired,true):''],
  ['压缩内存',memory?deviceGB(memory.compressed,true):''],
  ['内存压力',memory?.pressureLabel||''],
 ]);
 const diskCards=$('#deviceDiskCards');diskCards.replaceChildren();
 diskCards.append(disk?deviceCard({label:'已用',value:Math.round(disk.usedPercent)+'%',meter:disk.usedPercent,level:disk.level,foot:[deviceGB(disk.used)+' / '+deviceGB(disk.total),'可用 '+deviceGB(disk.free)]}):deviceCard({label:'已用',value:'—',meter:0,level:'ok',foot:['正在采样…']}));
 deviceFacts('#deviceDiskFacts',[
  ['卷',disk?.mount||''],
  ['容器总容量',disk?deviceGB(disk.total):''],
  ['已用',disk?deviceGB(disk.used)+'（'+devicePercent(disk.usedPercent)+'）':''],
  ['可用',disk?deviceGB(disk.free):''],
 ]);
}
// 网络：与刘海胶囊上那三枚灯珠同一套尺度（上 = 延迟、中 = 下载、下 = 上传），等级由服务端算好，
// 这里只做格式化与上色，不重复判断阈值。灯珠与图例只在首次渲染时建一次，之后只改文字与 data-level。
const netRate=bytesPerSec=>{const v=Math.max(0,Number(bytesPerSec)||0);if(v<1024)return Math.round(v)+' B/s';const kb=v/1024;if(kb<1024)return (kb<100?kb.toFixed(1):Math.round(kb))+' KB/s';const mb=kb/1024;if(mb<1024)return (mb<100?mb.toFixed(1):Math.round(mb))+' MB/s';return (mb/1024).toFixed(2)+' GB/s';};
const netLatencyText=ms=>ms===null||ms===undefined?'—':(Number(ms)<10?Number(ms).toFixed(1):Math.round(ms))+' ms';
const netBytes=bytes=>{const v=Math.max(0,Number(bytes)||0);if(v<1024)return Math.round(v)+' B';const kb=v/1024;if(kb<1024)return kb.toFixed(1)+' KB';const mb=kb/1024;if(mb<1024)return mb.toFixed(1)+' MB';return (mb/1024).toFixed(2)+' GB';};
const netTrafficLabel={idle:'空闲',ok:'正常',warn:'繁忙',low:'接近跑满'};
const netLatencyLabel={ok:'正常',warn:'偏慢',low:'很差'};
const netSourceLabel={icmp:'ICMP ping',tcp:'TCP 握手'};
const netKindLabel=iface=>iface.kind==='wifi'?'Wi-Fi':iface.kind==='ethernet'?'以太网':iface.label||'其它';
let netBeadNodes=null,netLegendNodes=null;
function renderNetwork(){
 const data=networkData||{},latency=data.latency,download=data.download||{},upload=data.upload||{},iface=data.interface;
 const offline=data.online===false;
 // 三枚灯珠的等级：延迟没有读数时（探索失败 / 还没探过）第一枚暗灰，断网时转红。
 const levels=[latency?latency.level:(offline?'low':'idle'),download.level||'idle',upload.level||'idle'];
 const value=$('#deviceNetworkValue');
 value.textContent=latency?netLatencyText(latency.ms):'—';
 value.dataset.level=levels[0]==='idle'?'':levels[0];
 const box=$('#deviceNetworkLive');
 if(!netBeadNodes||!box.contains(netBeadNodes[0])){
  box.replaceChildren();
  const beads=document.createElement('div');beads.className='net-beads';
  netBeadNodes=[0,1,2].map(()=>{const bead=document.createElement('i');beads.append(bead);return bead;});
  const legend=document.createElement('div');legend.className='net-legend';
  netLegendNodes=['延迟','下载','上传'].map(name=>{
   const row=document.createElement('div');
   const label=document.createElement('span');label.className='name';label.textContent=name;
   const strong=document.createElement('b');
   const hint=document.createElement('span');hint.className='hint';
   row.append(label,strong,hint);legend.append(row);
   return {strong,hint};
  });
  box.append(beads,legend);
 }
 netBeadNodes.forEach((bead,i)=>{bead.dataset.level=levels[i];});
 const bits=[
  [latency?netLatencyText(latency.ms):(offline?'探测失败':'等待探测'),latency?netLatencyLabel[latency.level]||'':(offline?'不可达':'')],
  [netRate(download.bytesPerSec),netTrafficLabel[download.level]||''],
  [netRate(upload.bytesPerSec),netTrafficLabel[upload.level]||''],
 ];
 netLegendNodes.forEach((row,i)=>{row.strong.textContent=bits[i][0];row.hint.textContent=bits[i][1];});
 deviceFacts('#deviceNetworkFacts',[
  ['接口',iface?iface.name+'（'+netKindLabel(iface)+'）':''],
  ['本机地址',iface?.address||''],
  ['延迟探测',latency?(netSourceLabel[latency.source]||latency.source)+' → '+(latency.host||'1.1.1.1')+'：'+netLatencyText(latency.ms):(offline?'探测失败，等下一轮重试':'等待探测')],
  ['在线状态',data.online===null||data.online===undefined?'':(data.online?'正常':'不可达')],
  ['本次运行',data.totals?'下载 '+netBytes(data.totals.download)+' · 上传 '+netBytes(data.totals.upload):''],
  ['更新时间',data.updatedAt?deviceClock(data.updatedAt):''],
  ['错误',data.error||''],
 ]);
}
async function loadDevice(force=false){
 const suffix=force?'?refresh=1':'';
 const [devices,net]=await Promise.allSettled([api('devices'+suffix),api('network'+suffix)]);
 // 先落数据再渲染：设备状态那一行要把网络的错误一起算进「部分不可用」。
 if(net.status==='fulfilled')networkData=net.value;
 else networkData={available:false,error:net.reason.message};
 // 两项各自渲染：网络读不到（或反过来）时另一项照常显示，只在状态里标「部分不可用」。
 if(devices.status==='fulfilled'){deviceData=devices.value;renderDevice();}
 else{const e=devices.reason;$('#deviceState').textContent='不可用';$('#deviceState').title=e.message;}
 renderNetwork();
}
function openDevice(){if(!windowActive||deviceTimer)return;if(devicePane==='awake')loadAwakeSettings();loadDevice();deviceTimer=setInterval(loadDevice,3000);syncProcessPolling();syncLinksPolling();syncColorFilterPolling();}
function deviceClose(){if(deviceTimer){clearInterval(deviceTimer);deviceTimer=null;}syncProcessPolling();syncLinksPolling();syncColorFilterPolling();}
// 右下角的「刷新设备」：强制服务端立刻全量采一次（磁盘常驻采样约 60 秒一轮、网络延迟约 6 秒一轮，等不起）。
$('#deviceRefresh').onclick=guard(async()=>{$('#deviceRefresh').disabled=true;try{await loadDevice(true);toast('已刷新设备信息');}finally{$('#deviceRefresh').disabled=false;}});

guard(async()=>{await refresh(false,true);const j=await api('job');if(j?.running){showConsole();await poll();}})();
guard(startAppPolling)();
// 首页默认选中第一个 tab（通知岛）：静态 HTML 已经把视图/按钮状态摆好，这里补上订阅与终端归属续期
// （switchView 只在切换视图时调 openIsland / openUsage，首屏不走那条路径）。
if(islandView==='island'){openIsland();openUsage();}
