const {test,before,after,beforeEach}=require('node:test');
const assert=require('node:assert/strict');
const path=require('path');
process.env.DB_FILE=':memory:';
const db=require('../config/database');
const Model=require('../models/Incident');
const Team=require('../models/Team');
const Service=require('../services/incidentService');
const express=require('express');
const csrf=require('../middlewares/csrf');
const i18n=require('../middlewares/i18n');
const app=express();
app.set('views',path.join(__dirname,'../views'));app.set('view engine','ejs');app.set('layout','layouts/main');
app.use(express.urlencoded({extended:false}));app.use(express.json());
app.use((req,res,next)=>{
  req.cookies={};req.session={csrfToken:'test-csrf',userId:Number(req.get('X-Test-User'))};
  next();
});
app.use(i18n);app.use(require('../middlewares/locals'));app.use(require('../middlewares/incidentForm'));app.use(csrf);app.use(require('express-ejs-layouts'));
app.use('/team',require('../routes/team'));app.use('/admin',require('../routes/admin'));
app.use((err,req,res,next)=>{res.status(500).send(err.stack);});
let server,origin,users,teams;
before(async()=>{server=app.listen(0,'127.0.0.1');await new Promise(r=>server.once('listening',r));origin='http://127.0.0.1:'+server.address().port;});
after(()=>new Promise(r=>server.close(r)));
beforeEach(()=>{
  db.exec('DELETE FROM incidents;DELETE FROM teams;DELETE FROM users');
  users=[1,2,3,4].map(n=>{
    const id=db.prepare('INSERT INTO users(email,password_hash,role,full_name,student_id) VALUES(?,?,?,?,?)')
      .run(`user${n}@example.test`,'test',n===3?'admin':'contestant',`User ${n}`,`TEST${n}`).lastInsertRowid;
    return db.prepare('SELECT * FROM users WHERE id=?').get(id);
  });
  teams=[users[0],users[1]].map((user,index)=>Team.findById(Team.createForCaptain(user,{name:'Team '+index,school:'',phone:''})));
  Team.join(teams[0].id,users[3],4);
  Service.context=async()=>({available:false,captured_at:new Date().toISOString(),competition_ref:null});
});
const form=()=>({title:'Cannot submit flag',description:'Flag submission returns HTTP 503.',category:'flag',impact:'team',service:'IDOR',detected_at:'2026-01-01T12:30'});
async function request(url,user,body,method=body?'POST':'GET') {
  const headers={};if(user)headers['X-Test-User']=String(user.id);
  if(body){headers['Content-Type']='application/x-www-form-urlencoded';body=new URLSearchParams({...body,_csrf:'test-csrf'}).toString();}
  return fetch(origin+url,{method,headers,body,redirect:'manual'});
}
function report(){return Model.create(teams[0],users[0],Service.validate(form()),{available:false});}

test('incident language links keep the current page, report and filters in both languages', async () => {
  const id = report();
  const filters = '?status=new&q=SSH+timeout&page=2';
  for (const [page,user] of [
    ['/team/incidents'+filters, users[0]], ['/team/incidents/new', users[0]],
    ['/team/incidents/'+id, users[0]], ['/admin/incidents'+filters, users[2]],
    ['/admin/incidents/'+id, users[2]]
  ]) {
    let url = new URL(page, origin);
    let html = await (await request(page,user)).text();
    for (const lang of ['en','vi']) {
      const link = html.match(new RegExp('<a href="([^"]+)"[^>]*>' + lang.toUpperCase() + '</a>'));
      assert.ok(link, page);
      url = new URL(link[1].replaceAll('&amp;', '&'), url);
      const expected = new URL(page, origin);
      expected.searchParams.set('lang',lang);
      assert.equal(url.href, expected.href);
      const response = await request(url.pathname + url.search, user);
      assert.equal(response.status, 200);
      assert.match(response.headers.get('set-cookie'), new RegExp('lang=' + lang));
      html = await response.text();
      assert.ok(html.includes('<html lang="' + lang + '">'));
    }
  }
});

function submitWithFiles(files, token = 'test-csrf') {
  const body = new FormData();
  for (const [key, value] of Object.entries(form())) body.set(key, value);
  body.set('_csrf', token);
  for (const [name, contents] of files) body.append('evidence', new Blob([contents]), name);
  return fetch(origin + '/team/incidents', {
    method: 'POST', headers: {'X-Test-User': String(users[3].id)}, body, redirect: 'manual'
  });
}

test('contestant can attach files on the new report form and BTC can download them', async () => {
  const html = await (await request('/team/incidents/new', users[3])).text();
  assert.match(html, /enctype="multipart\/form-data"/);
  assert.match(html, /type="file" name="evidence" multiple/);
  const response = await submitWithFiles([['nhật ký.log', 'SSH timeout'], ['round.txt', 'round 2']]);
  assert.equal(response.status, 302);
  const [incident] = Model.list({teamId: teams[0].id});
  assert.equal(incident.reporter_id, users[3].id);
  const files = Model.attachments(incident.id);
  assert.deepEqual(files.map(file => file.filename), ['nhật ký.log', 'round.txt']);
  const download = await request(`/admin/incidents/${incident.id}/attachments/${files[0].id}`, users[2]);
  assert.equal(await download.text(), 'SSH timeout');
});

test('invalid evidence, too many files and invalid CSRF leave no partial report', async () => {
  assert.equal((await submitWithFiles([['ok.txt','good'], ['bad.png','text']])).status, 400);
  assert.equal((await submitWithFiles(Array(6).fill(['ok.txt','text']))).status, 400);
  assert.equal((await submitWithFiles([['ok.txt','text']], 'wrong')).status, 403);
  assert.equal(Model.counts().total, 0);
  assert.equal((await submitWithFiles([['','']])).status, 302);
  const [incident] = Model.list();
  assert.deepEqual(Model.attachments(incident.id), []);
});

test('members can submit reports; team and context come from server, including when judge is down',async()=>{
  const response=await request('/team/incidents',users[3],{...form(),team_id:teams[1].id,tick:'999'});
  assert.equal(response.status,302);
  const row=Model.list({teamId:teams[0].id})[0];assert.equal(row.reporter_id,users[3].id);
  assert.equal(JSON.parse(row.context_json).available,false);assert.equal(row.detected_at,'2026-01-01T05:30:00.000Z');
  const detail=await request(response.headers.get('location'),users[0]);assert.equal(detail.status,200);
  assert.match(await detail.text(),/Cannot submit flag/);
});

test('other teams cannot read, comment, close or download another team report',async()=>{
  const id=report();const file=Service.evidence({filename:'test.log',data:Buffer.from('Evidence log')});
  Model.addAttachment(id,users[0],file,teams[0].id);const attachment=Model.attachments(id)[0];
  for(const [url,body] of [[`/team/incidents/${id}`,null],[`/team/incidents/${id}/comments`,{body:'Attack'}],
    [`/team/incidents/${id}/close`,{}],[`/team/incidents/${id}/attachments/${attachment.id}`,null]]) {
    assert.equal((await request(url,users[1],body)).status,404,url);
  }
  assert.doesNotMatch(await (await request('/team/incidents',users[1])).text(),/Cannot submit flag/);
});

test('admin update, internal notes, stale update rejection and team close work',async()=>{
  const id=report();
  let response=await request(`/admin/incidents/${id}/status`,users[2],{status:'investigating',priority:'high',assigned_to:users[2].id,body:'SECRET_INTERNAL_NOTE',internal:'1',updated_at:Model.find(id).updated_at});
  assert.equal(response.status,302);
  const teamHTML=await (await request('/team/incidents/'+id,users[0])).text();assert.doesNotMatch(teamHTML,/SECRET_INTERNAL_NOTE/);
  assert.match(await (await request('/admin/incidents/'+id,users[2])).text(),/SECRET_INTERNAL_NOTE/);
  assert.equal(Model.find(id).first_response_at,null);
  response=await request(`/admin/incidents/${id}/status`,users[2],{status:'resolved',priority:'normal',body:'Fixed',updated_at:'stale'});assert.equal(response.status,409);
  response=await request(`/admin/incidents/${id}/status`,users[2],{status:'resolved',priority:'normal',body:'Fixed now',updated_at:Model.find(id).updated_at});assert.equal(response.status,302);
  assert.ok(Model.find(id).first_response_at);assert.ok(Model.find(id).resolved_at);
  assert.equal((await request(`/team/incidents/${id}/close`,users[3],{})).status,302);
  assert.equal(Model.find(id).status,'closed');
  assert.equal((await request(`/team/incidents/${id}/comments`,users[0],{body:'No longer editable'})).status,409);
});

test('authentication, admin-only routes, CSRF and HTML escaping are enforced',async()=>{
  const id=report();
  assert.equal((await request('/team/incidents')).status,302);
  assert.equal((await request('/admin/incidents',users[0])).status,403);
  assert.equal((await request('/admin/incidents/summary',users[0])).status,403);
  const noCSRF=await fetch(origin+`/team/incidents/${id}/comments`,{method:'POST',headers:{'X-Test-User':String(users[0].id),'Content-Type':'application/x-www-form-urlencoded'},body:'body=bad'});
  assert.equal(noCSRF.status,403);
  await request(`/team/incidents/${id}/comments`,users[0],{body:'<script>alert(1)</script>'});
  const html=await (await request('/team/incidents/'+id,users[0])).text();
  assert.match(html,/&lt;script&gt;/);assert.doesNotMatch(html,/<script>alert\(1\)<\/script>/);
});

test('bounded evidence is validated and downloaded with authorization',async()=>{
  const id=report();
  assert.throws(()=>Service.evidence({filename:'bad.png',data:Buffer.from('<script>bad</script>')}));
  assert.throws(()=>Service.evidence({filename:'huge.txt',data:Buffer.alloc(Service.MAX_BYTES+1)}));
  const payload=new FormData();payload.append('evidence',new Blob(['A valid UTF-8 log']),'proof.log');
  const response=await fetch(origin+`/team/incidents/${id}/attachments`,{method:'POST',headers:{'X-Test-User':String(users[0].id),'X-CSRF-Token':'test-csrf'},body:payload});
  assert.equal(response.status,200,await response.text());
  const attachment=Model.attachments(id)[0];
  const download=await request(`/team/incidents/${id}/attachments/${attachment.id}`,users[0]);
  assert.equal(download.status,200);assert.match(download.headers.get('content-disposition'),/attachment/);
  assert.equal(await download.text(),'A valid UTF-8 log');assert.equal(attachment.sha256.length,64);
});

test('detail upload accepts a batch and rejects the entire batch when too few slots remain', async () => {
  const id = report();
  async function upload(names) {
    const body = new FormData();
    for (const name of names) body.append('evidence', new Blob(['evidence']), name);
    return fetch(origin + '/team/incidents/' + id + '/attachments', {
      method: 'POST', headers: {'X-Test-User': String(users[3].id), 'X-CSRF-Token': 'test-csrf'}, body
    });
  }
  assert.equal((await upload(['1.log', '2.log', '3.log', '4.log'])).status, 200);
  assert.equal((await upload(['5.log', '6.log'])).status, 409);
  assert.equal((await upload(['5.log'])).status, 200);
  assert.deepEqual(Model.attachments(id).map(file => file.filename), ['1.log','2.log','3.log','4.log','5.log']);
});

test('multipart replies bind files to their own message and protect private previews', async () => {
  const id = report();
  const publicUrl = '/team/incidents/' + id;
  const adminUrl = '/admin/incidents/' + id;
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/aV8AAAAASUVORK5CYII=', 'base64');
  async function reply(name, internal) {
    const form = new FormData();
    form.set('_csrf', 'test-csrf');
    form.set('body', 'Message ' + name);
    form.set('internal', String(internal));
    form.append('evidence', new Blob([png]), name);
    return fetch(origin + adminUrl + '/comments', {method:'POST', headers:{'X-Test-User':String(users[2].id)}, body:form, redirect:'manual'});
  }
  assert.equal((await reply('shared.png', 0)).status, 302);
  assert.equal((await reply('private.png', 1)).status, 302);
  const [shared, secret] = Model.attachments(id, true);
  const html = await (await request(publicUrl, users[3])).text();
  assert.ok(html.split('<article>').some(part => {
    const article = part.split('</article>')[0];
    return article.includes('Message shared.png') && article.includes('/attachments/' + shared.id + '?view=1');
  }));
  assert.doesNotMatch(html, /private\.png/);
  const sharedPath = '/attachments/' + shared.id + '?view=1';
  const photo = await request(publicUrl + sharedPath, users[3]);
  assert.equal(photo.headers.get('content-type'), 'image/png');
  assert.equal(photo.headers.get('content-disposition'), 'inline');
  assert.deepEqual(Buffer.from(await photo.arrayBuffer()), png);
  assert.equal((await request(publicUrl + sharedPath, users[1])).status, 404);
  for (const suffix of ['', '?view=1']) {
    assert.equal((await request(publicUrl + '/attachments/' + secret.id + suffix, users[3])).status, 404);
    assert.equal((await request(adminUrl + '/attachments/' + secret.id + suffix, users[2])).status, 200);
  }
  assert.equal(Model.events(id,true).filter(e => e.kind==='comment').length, 2);
});

test('historical standalone uploads are clickable beside the following public reply from the same actor', async () => {
  const id = report();
  const file = Service.evidence({filename:'old.log', data:Buffer.from('Old evidence')});
  Model.addAttachment(id, users[2], file);
  const [attachment] = Model.attachments(id);
  db.prepare('UPDATE incident_events SET body=? WHERE id=?').run(file.name, attachment.event_id);
  Model.comment(id, users[2], 'Historical reply');
  const html = await (await request('/team/incidents/' + id, users[0])).text();
  const article = html.split('<article>').find(part => part.split('</article>')[0].includes('Historical reply'));
  assert.ok(article.split('</article>')[0].includes('/attachments/' + attachment.id));
});

test('history survives team deletion; report throttle, export and summaries work',async()=>{
  const id=report();for(let n=0;n<4;n++)report();assert.throws(()=>report(),/incidentLimit/);
  let contactedJudge = false;
  Service.context = async () => { contactedJudge = true; return {}; };
  const rejected = await request('/team/incidents', users[0], form());
  assert.equal(rejected.status, 429);
  assert.ok(Number(rejected.headers.get('retry-after')) > 0);
  assert.equal(contactedJudge, false);
  const summary=await (await request('/admin/incidents/summary',users[2])).json();assert.equal(summary.newCount,5);
  const exportResponse=await request(`/admin/incidents/${id}/export.json`,users[2]);assert.equal(exportResponse.status,200);
  assert.equal((await exportResponse.json()).incident.team_id,teams[0].id);
  Team.delete(teams[0].id);assert.equal(Model.find(id).team_id,null);assert.equal(Model.find(id).team_name,teams[0].name);
});
