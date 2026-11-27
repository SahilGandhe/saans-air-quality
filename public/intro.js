
const TAG='Har saans saaf ho.';
function buildTag(ov){const t=ov.querySelector('.intro-tag');t.innerHTML='';for(const ch of TAG){const s=document.createElement('span');s.textContent=ch;t.appendChild(s);}return [...t.children];}
function showTag(letters,step=26){letters.forEach((s,i)=>{s.style.transition=`opacity .3s ease ${i*step}ms, transform .3s ease ${i*step}ms`;s.style.transform='translateY(7px)';requestAnimationFrame(()=>requestAnimationFrame(()=>{s.style.opacity='1';s.style.transform='translateY(0)';}));});}
function settle(ov){
  if(ov.dataset.done)return; ov.dataset.done='1';
  const logo=ov.querySelector('.intro-logo');
  const from=logo.getBoundingClientRect();
  const to=document.querySelector('.brand-mark').getBoundingClientRect();
  const dx=to.left+to.width/2-(from.left+from.width/2), dy=to.top+to.height/2-(from.top+from.height/2);
  const s=to.width/from.width;
  logo.animate([{transform:'translate(0,0) scale(1)'},{transform:`translate(${dx}px,${dy}px) scale(${s})`}],{duration:520,easing:'cubic-bezier(.5,0,.2,1)',fill:'forwards'});
  ov.animate([{opacity:1},{opacity:0}],{duration:480,easing:'ease',fill:'forwards',delay:80});
  const hm=document.querySelector('.brand-mark');
  hm.animate([{transform:'scale(.6)',opacity:.3},{transform:'scale(1.12)',opacity:1,offset:.7},{transform:'scale(1)'}],{duration:460,delay:400,easing:'cubic-bezier(.3,1.3,.5,1)',fill:'backwards'});
  setTimeout(()=>ov.remove(),640);
}
function armSkip(ov,tl){ov.addEventListener('click',()=>{tl.forEach(clearTimeout);settle(ov);},{once:true});}

(function(){
  const ov=document.getElementById('intro-ov');
  let seen=false, reduced=false;
  try{seen=!!sessionStorage.getItem('saans-intro-seen');}catch(e){}
  try{reduced=matchMedia('(prefers-reduced-motion: reduce)').matches;}catch(e){}
  if(seen||reduced){ov.remove();return;}
  try{sessionStorage.setItem('saans-intro-seen','1');}catch(e){}
  const letters=buildTag(ov);
  const logo=ov.querySelector('.intro-logo');
  const svg=ov.querySelector('#intro-mark');
  const cv=document.getElementById('intro-cv');
  const ctx=cv.getContext('2d');
  const W=innerWidth,H=innerHeight;cv.width=W*devicePixelRatio;cv.height=H*devicePixelRatio;ctx.scale(devicePixelRatio,devicePixelRatio);
  logo.style.opacity='0';
  // sample outline points of the mark
  const pts=[];
  const paths=[...svg.querySelectorAll('path')];
  paths.forEach(p=>{const L=p.getTotalLength();const n=Math.max(10,Math.round(L/26));for(let i=0;i<n;i++){const pt=p.getPointAtLength(L*i/n);pts.push([pt.x,pt.y]);}});
  // map svg coords -> screen (logo box)
  const box=logo.getBoundingClientRect();
  const vb=svg.viewBox.baseVal;
  const sx=box.width/vb.width, sy=box.height/vb.height;
  const teal=['#8FE3C0','#8ACCA9','#5FBF9B','#3E8F7A','#a9f0d4'];
  const parts=pts.map(([x,y])=>({
    tx:box.left+(x-vb.x)*sx, ty:box.top+(y-vb.y)*sy,
    x:Math.random()<.5?-20-Math.random()*80:W+20+Math.random()*80,
    y:Math.random()*H,
    c:teal[Math.floor(Math.random()*teal.length)],
    r:.8+Math.random()*1.6, ph:'gather', d:Math.random()*0.35
  }));
  const t0=performance.now();
  const GATHER=780, HOLD=1750, BLOW=2200, END=2700;
  let tagShown=false;
  function ease(t){return 1-Math.pow(1-t,3);}
  function frame(now){
    const t=now-t0;
    ctx.clearRect(0,0,W,H);
    let alive=false;
    for(const p of parts){
      if(t<p.d*1000){alive=true;continue;}
      const lt=t-p.d*1000;
      if(lt<GATHER){
        const k=ease(lt/GATHER);
        p.cx=p.x+(p.tx-p.x)*k; p.cy=p.y+(p.ty-p.y)*k; p.a=.25+.75*k;
        alive=true;
      } else if(lt<HOLD){
        p.cx=p.tx+Math.sin(now/300+p.tx)*1.2; p.cy=p.ty+Math.cos(now/280+p.ty)*1.2; p.a=1;
        alive=true;
      } else if(lt<BLOW){
        const k=(lt-HOLD)/(BLOW-HOLD);
        p.cx=p.tx+k*k*W*.9; p.cy=p.ty-k*90*Math.sin(p.tx); p.a=1-k*.6;
        alive=true;
      } else if(lt<END){
        const k=(lt-HOLD)/(BLOW-HOLD);
        p.cx=p.tx+k*k*W*.9+(lt-BLOW)*.35; p.cy=p.ty-k*90*Math.sin(p.tx)-((lt-BLOW)/1000)*40; p.a=Math.max(0,.4*(1-(lt-BLOW)/(END-BLOW)));
        alive=p.a>0.01;
      }
      if(alive){ctx.globalAlpha=Math.max(0,Math.min(1,p.a));ctx.fillStyle=p.c;ctx.beginPath();ctx.arc(p.cx,p.cy,p.r,0,7);ctx.fill();}
    }
    ctx.globalAlpha=1;
    if(t>GATHER+120 && logo.style.opacity==='0'){
      logo.style.transition='opacity .5s ease';logo.style.opacity='1';
    }
    if(t>HOLD-350 && !tagShown){tagShown=true;showTag(letters,20);}
    if(t<END){requestAnimationFrame(frame);}else{settle(ov);}
  }
  const tl=[];
  requestAnimationFrame(frame);
  tl.push(setTimeout(()=>settle(ov),END+100)); // safety
  armSkip(ov,tl);
})();
