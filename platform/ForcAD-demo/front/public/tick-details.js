(() => {
  const $ = id => document.getElementById(id);
  const statusNames = {'101':'UP','102':'CORRUPT','103':'MUMBLE','104':'DOWN','110':'CHECK FAILED','-1':'OFFLINE'};
  const params = new URLSearchParams(location.search);
  ['archive','round','tick'].forEach(k => { if(params.has(k) && k !== 'archive') $(k).value=params.get(k); });
  let ready=false;
  function cell(row,text,cls){const td=document.createElement('td');td.textContent=text; if(cls)td.className=cls;row.append(td);return td;}
  function options(select,items,value){select.replaceChildren(new Option('Tất cả',''));items.forEach(([id,name])=>select.add(new Option(name,id)));select.value=value;}
  function time(value){const date=new Date(value);return Number.isNaN(date.getTime())?value:date.toLocaleString('vi-VN',{timeZone:'Asia/Ho_Chi_Minh',hour12:false});}
  async function load(){
    $('message').className='';$('message').textContent='Đang đọc nhật ký…';$('reload').disabled=true;
    try{
      const q=new URLSearchParams();
      const source=ready?$('archive').value:params.get('archive')||'';
      if(source)q.set('archive',source);
      for(const [id,key] of [['round','round'],['team','team_id'],['service','task_id']]){const value=ready?$(id).value:params.get(key)||'';if(value)q.set(key,value);}
      if(/^\d+$/.test($('tick').value.trim()))q.set('tick',$('tick').value.trim());
      const response=await fetch('/api/admin/tick-details/?'+q,{credentials:'same-origin',cache:'no-store'});
      if(response.status===403)throw Error('Cần đăng nhập quản trị ForcAD tại /admin/ trước khi xem nhật ký.');
      if(!response.ok)throw Error('Không đọc được nhật ký (HTTP '+response.status+').');
      const data=await response.json();
      const teamValue=ready?$('team').value:params.get('team_id')||'';
      const taskValue=ready?$('service').value:params.get('task_id')||'';
      $('archive').replaceChildren(new Option('Cuộc thi hiện tại',''));
      data.archives.forEach(a=>$('archive').add(new Option(time(a.created_at)+' · '+a.id.slice(0,8),a.id)));
      $('archive').value=source;
      options($('team'),data.options.teams,teamValue);options($('service'),data.options.services,taskValue);
      ready=true;
      const ticks=$('tick').value.split(',').map(x=>x.trim()).filter(Boolean).map(Number);
      let rows=data.rows.filter(r=>(!$('round').value || r.round===Number($('round').value))&&(!ticks.length||ticks.includes(r.tick))&&(!$('team').value||r.team_id===Number($('team').value))&&(!$('service').value||r.task_id===Number($('service').value)));
      if($('compact').checked){
        const keep=new Set();
        rows.forEach((r,i)=>{if(r.status!=null && r.status!==101){keep.add(i);for(let j=i-1;j>=0;j--){if(rows[j].team_id===r.team_id&&rows[j].task_id===r.task_id){keep.add(j);break;}}for(let j=i+1;j<rows.length;j++){if(rows[j].team_id===r.team_id&&rows[j].task_id===r.task_id){keep.add(j);break;}}}});
        rows=rows.filter((r,i)=>r.operation!=='CHECK (health)'||keep.has(i));
      }
      document.body.classList.toggle('evidence-view',$('compact').checked);
      $('rows').replaceChildren();
      for(const r of rows){
        const tr=document.createElement('tr');if(r.status!=null && r.status!==101)tr.className='failure';
        cell(tr,time(r.occurred_at));const tick=cell(tr,'Round '+(r.round??'?')+' · Tick '+(r.tick??'?'));const raw=document.createElement('small');raw.textContent='Tick hệ thống: '+(r.overall_tick??'?');tick.append(raw);
        const identity=cell(tr,r.team);const service=document.createElement('small');service.textContent=r.service;identity.append(service);
        cell(tr,r.operation);const status=cell(tr,'');const badge=document.createElement('span');badge.className='badge '+(r.status===101?'good':r.status==null?'neutral':'bad');badge.textContent=(r.status??'—')+' / '+(statusNames[r.status]||'UNKNOWN');status.append(badge);
        cell(tr,r.duration_ms==null?'Không ghi':new Intl.NumberFormat('vi-VN',{maximumFractionDigits:3}).format(r.duration_ms));
        cell(tr,r.reason || (r.status===101?'Thành công': 'Log không ghi nguyên nhân chi tiết'),'reason');$('rows').append(tr);
      }
      if(!rows.length){const tr=document.createElement('tr');cell(tr,'Không có nhật ký khớp bộ lọc.').colSpan=7;$('rows').append(tr);}
      $('summary').replaceChildren();
      for(const [n,label] of [[rows.length,'bản ghi'],[rows.filter(r=>r.status===101).length,'kết quả UP'],[rows.filter(r=>r.status!=null&&r.status!==101).length,'kết quả lỗi']]){const box=document.createElement('div');box.className='stat';const strong=document.createElement('strong');strong.textContent=n;const span=document.createElement('span');span.textContent=label;box.append(strong,span);$('summary').append(box);}
      $('message').textContent=(source?'Bản lưu '+source:'Cuộc thi hiện tại')+' · '+rows.length+' bản ghi khớp bộ lọc.'+(data.truncated?' Nguồn vượt giới hạn 10.000 bản ghi; kết quả chưa đầy đủ.':'');
      const url=new URLSearchParams();if(source)url.set('archive',source);for(const [id,key] of [['round','round'],['tick','tick'],['team','team_id'],['service','task_id']])if($(id).value)url.set(key,$(id).value);history.replaceState(null,'','?'+url);
    }catch(error){$('message').className='error';$('message').textContent=error.message;$('rows').replaceChildren();$('summary').replaceChildren();}
    finally{$('reload').disabled=false;}
  }
  $('compact').addEventListener('change',load);
  $('filters').addEventListener('submit',e=>{e.preventDefault();load();});$('reload').addEventListener('click',load);$('archive').addEventListener('change',()=>{$('team').value='';$('service').value='';load();});load();
})();
