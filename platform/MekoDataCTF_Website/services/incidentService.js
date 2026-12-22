const crypto=require('crypto');
const path=require('path');
const {TextDecoder}=require('util');
const Model=require('../models/Incident');
const malwareScanner=require('./malwareScanner');
const origin=process.env.FORCAD_URL||'http://127.0.0.1:18080';
const MAX_BYTES=2*1024*1024;
const invalid = key => {throw Object.assign(new Error(key),{status:400});};
function validate(body) {
  const form={title:String(body.title||'').trim(),description:String(body.description||'').trim(),
    category:String(body.category||''),impact:String(body.impact||''),service:String(body.service||'').trim(),
    detected_at:String(body.detected_at||'')};
  if(form.title.length<5||form.title.length>160||form.description.length<10||form.description.length>5000||
    form.service.length>100||!Model.categories.includes(form.category)||!Model.impacts.includes(form.impact)) invalid('invalid');
  // datetime-local is explicitly presented as Vietnam time, independent of host TZ.
  const detected=new Date(/^\d{4}-\d\d-\d\dT\d\d:\d\d$/.test(form.detected_at)?form.detected_at+'+07:00':form.detected_at);
  if(!form.detected_at||!Number.isFinite(detected.getTime())||detected.getTime()>Date.now()+60000) invalid('invalidTime');
  form.detected_at=detected.toISOString();
  return form;
}
function evidence(file) {
  if(!file?.data?.length||file.data.length>MAX_BYTES) invalid('fileInvalid');
  const name=path.basename(String(file.filename||'').replace(/\\/g,'/')).replace(/[\u0000-\u001f\u007f]/g,'').slice(0,120);
  const ext=path.extname(name).toLowerCase(),b=file.data;
  let ok=false;
  if(ext==='.png') ok=b.length>=8&&b.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10]));
  if(['.jpg','.jpeg'].includes(ext)) ok=b.length>=3&&b[0]===255&&b[1]===216&&b[2]===255;
  if(ext==='.pdf') ok=b.subarray(0,5).toString()==='%PDF-';
  if(['.txt','.log'].includes(ext)) {
    try {const text=new TextDecoder('utf-8',{fatal:true}).decode(b);ok=!/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(text);} catch(_){ok=false;}
  }
  if(!ok) invalid('fileInvalid');
  return {name,data:b,sha256:crypto.createHash('sha256').update(b).digest('hex')};
}
async function evidenceBatch(files) {
  if (files.length > 5) invalid('attachmentLimit');
  const validated = files.map(file => {
    if (file.field !== 'evidence') invalid('fileInvalid');
    return evidence(file);
  });
  for (const file of validated) await malwareScanner.scan(file.data);
  return validated;
}
async function context() {
  const snapshot={captured_at:new Date().toISOString(),available:false,competition_ref:null};
  try {
    const response=await fetch(new URL('/api/client/tick-status/',origin),{signal:AbortSignal.timeout(2500),redirect:'error'});
    if(response.ok) {
      const state=await response.json();
      for(const key of ['mode','round','tick','overall_tick','phase']) if(state[key]!==undefined) snapshot[key]=state[key];
      snapshot.available=true;
    }
    // Only a fixed authenticated endpoint; never store session cookies or tokens.
    const {username,password}=require('./forcadSync').credentials();
    if(password) {
      const login=await fetch(new URL('/api/admin/login/',origin),{method:'POST',headers:{'Content-Type':'application/json'},
        body:JSON.stringify({username,password}),signal:AbortSignal.timeout(2500),redirect:'error'});
      const cookie=(login.headers.get('set-cookie')||'').match(/session=([^;]+)/);
      if(login.ok&&cookie) {
        const response=await fetch(new URL('/api/admin/round-control/',origin),{headers:{Cookie:'session='+cookie[1]},signal:AbortSignal.timeout(2500),redirect:'error'});
        if(response.ok) {
          const state=(await response.json()).round1||{};
          for(const key of ['lab','slot','tick','phase','started_at','finished_at','archive_id']) if(state[key]!==undefined) snapshot[key]=state[key];
          snapshot.competition_ref=state.archive_id||null;
        }
      }
    }
  } catch(_) { /* Reports must still work when the judge is the failed component. */ }
  return snapshot;
}
module.exports={validate,evidence,evidenceBatch,context,MAX_BYTES};
