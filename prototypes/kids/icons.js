'use strict';
const iconPaths={
 ant:'<ellipse cx="12" cy="5" rx="3" ry="3"/><ellipse cx="12" cy="12" rx="2.5" ry="3"/><ellipse cx="12" cy="20" rx="3.5" ry="3"/><path d="M10 3 7 1m7 2 3-2M9 10 5 7m10 3 4-3M9 13H4m11 0h5M9 16l-4 4m10-4 4 4"/>',
 book:'<path d="M12 5v15M3 4c3-1 6-1 9 1 3-2 6-2 9-1v15c-3-1-6-1-9 1-3-2-6-2-9-1Z"/><path d="M6 8h3m6 0h3M6 12h3m6 0h3"/>',
 game:'<path d="M7 7h10c3 0 4 4 4 9 0 3-2 4-4 2l-2-2H9l-2 2c-2 2-4 1-4-2 0-5 1-9 4-9Z"/><path d="M8 10v5m-2.5-2.5h5"/><circle cx="16" cy="11" r=".8" fill="currentColor"/><circle cx="18" cy="14" r=".8" fill="currentColor"/>',
 apple:'<path d="M12 7c-6-5-12 2-8 10 3 6 5 3 8 3s5 3 8-3C24 9 18 2 12 7Z"/><path d="M12 7V3m0 1c2-3 4-3 6-2-1 3-3 4-6 3"/>',
 sparkle:'<path d="m12 2 3 7 7 3-7 3-3 7-3-7-7-3 7-3Z"/>',
 bike:'<circle cx="5" cy="17" r="4"/><circle cx="19" cy="17" r="4"/><path d="m5 17 5-9 5 9H5l4-6h8l2 6M9 5h4m2 12 3-13h-3"/>',
 sun:'<circle cx="12" cy="12" r="4"/><path d="M12 2v2m0 16v2M2 12h2m16 0h2M5 5l1.5 1.5m11 11L19 19M5 19l1.5-1.5m11-11L19 5"/>',
 shield:'<path d="M12 2 3 6v6c0 5 9 10 9 10s9-5 9-10V6Z"/><path d="m8 12 3 3 5-6"/>',
 flag:'<path d="M5 22V4c5-4 9 4 14 0v10c-5 4-9-4-14 0"/>',
 clock:'<circle cx="12" cy="12" r="9"/><path d="M12 7v6l4 2"/>',
 check:'<path d="m5 12 4 4L19 6"/>',
 repeat:'<path d="m16 2 4 4-4 4M4 11V8a2 2 0 0 1 2-2h14M8 22l-4-4 4-4m12-1v3a2 2 0 0 1-2 2H4"/>',
 lock:'<rect x="5" y="10" width="14" height="11" rx="3"/><path d="M8 10V7a4 4 0 0 1 8 0v3m-4 5v2"/>',
 idea:'<path d="M8 16a7 7 0 1 1 8 0l-1 3H9Zm1 6h6m-5-3v-6m4 6v-6"/>',
 chart:'<path d="M3 3v18h18M6 15l5-5 4 3 6-8m-5 0h5v5"/>',
 moon:'<path d="M20 15A9 9 0 0 1 9 3a9 9 0 1 0 11 12Z"/>',
 gift:'<rect x="3" y="8" width="18" height="5" rx="1"/><path d="M5 13v8h14v-8M12 8v13m0-13C3 8 5-1 10 4l2 4Zm0 0c9 0 7-9 2-4Z"/>',
 stop:'<path d="M7 2h10l5 5v10l-5 5H7l-5-5V7Z"/><path d="M12 7v6m0 4h.01"/>',
 down:'<path d="M18 6 6 18m0-10v10h10"/>',up:'<path d="M6 18 18 6M8 6h10v10"/>',
 plus:'<path d="M12 5v14M5 12h14"/>',back:'<path d="m10 5-7 7 7 7M3 12h18"/>',close:'<path d="m6 6 12 12M18 6 6 18"/>'
};
function vectorIcon(name){return `<svg class="ui-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${iconPaths[name]||iconPaths.sparkle}</svg>`}
const uiSymbols={'🐜':'ant','📖':'book','📚':'book','🎮':'game','🍎':'apple','🚲':'bike','☀':'sun','✳':'sparkle','✦':'sparkle','🛡️':'shield','🛡':'shield','♧':'shield','⚑':'flag','◷':'clock','⏳':'clock','✓':'check','↻':'repeat','🔒':'lock','💡':'idea','📈':'chart','🌙':'moon','🎉':'gift','🎨':'sparkle','🧸':'gift','🛑':'stop','↙':'down','↗':'up','＋':'plus','✕':'close'};
const symbolPattern=new RegExp(Object.keys(uiSymbols).sort((a,b)=>b.length-a.length).join('|'),'gu');
function vectorizeUI(root){
 if(!root||!document.createTreeWalker)return;
 const walker=document.createTreeWalker(root,NodeFilter.SHOW_TEXT);const nodes=[];
 while(walker.nextNode()){
  const node=walker.currentNode;
  if(node.parentElement?.closest('script,style,textarea,input,option,svg,[data-user-content]'))continue;
  symbolPattern.lastIndex=0;if(symbolPattern.test(node.nodeValue))nodes.push(node);
 }
 for(const node of nodes){
  const fragment=document.createDocumentFragment();let previous=0;symbolPattern.lastIndex=0;
  for(const match of node.nodeValue.matchAll(symbolPattern)){
   fragment.append(document.createTextNode(node.nodeValue.slice(previous,match.index)));
   const template=document.createElement('template');template.innerHTML=vectorIcon(uiSymbols[match[0]]);fragment.append(template.content);
   previous=match.index+match[0].length;
  }
  fragment.append(document.createTextNode(node.nodeValue.slice(previous)));node.replaceWith(fragment);
 }
}
function updateNavIndicator(){
 const nav=$('nav'),active=$('nav button.active');if(!nav||!active||!nav.getBoundingClientRect)return;
 const circle=$('.nav-indicator'),slot=active.querySelector('span');if(!circle||!slot)return;
 const x=slot.getBoundingClientRect().left-nav.getBoundingClientRect().left;
 nav.style.setProperty('--indicator-x',`${x}px`);circle.hidden=false;
}
if(window.addEventListener)window.addEventListener('resize',updateNavIndicator);
