const Model=require('../models/Incident');
const Service=require('../services/incidentService');
const labels=require('../helpers/incidentLabels');
const {sessionTeam}=require('../middlewares/auth');
const {parseMultipart}=require('../helpers/multipart');
const { uploadSlot } = require('../middlewares/traffic');
const { count, createSlots, limited } = require('../helpers/traffic');
const reports = createSlots(3);
const L=req=>labels[req.lang]||labels.vi;
const base=req=>req.user.role==='admin'?'/admin/incidents':'/team/incidents';
function scope(req,res) {
  if(req.user.role==='admin') return {admin:true};
  const session=sessionTeam(req);
  if(!session) {res.redirect('/team');return null;}
  return {admin:false,team:session.team};
}
function owned(req,res) {
  const access=scope(req,res);
  if(!access) return null;
  const id=Number(req.params.id);
  const row=Number.isSafeInteger(id)&&id>0?(access.admin?Model.find(id):Model.forTeam(id,access.team.id)):null;
  if(!row) {res.status(404).render('error',{title:'404',message:L(req).notFound});return null;}
  return {...access,row};
}
function render(req,res,view,data={},status=200) {
  res.set('Cache-Control','no-store');
  return res.status(status).render('incidents/'+view,{title:L(req).title,L:L(req),incidentPage:true,
    adminMode:req.user.role==='admin',uploadsPaused:req.user.role!=='admin' && process.env.WEBSITE_PAUSE_CONTESTANT_UPLOADS==='1',
    base:base(req),error:'',...data});
}
function discussionEvents(events, attachments) {
  const feed = [];
  for (const event of events) {
    event.files = attachments.filter(file => file.event_id === event.id);
    // Older clients uploaded files and then posted a separate reply. Group only
    // adjacent public uploads by the same known actor within the preceding minute.
    if (event.kind === 'comment' && !event.files.length && !event.internal && event.actor_id != null) {
      while (feed.length) {
        const prev = feed[feed.length - 1];
        const elapsed = Date.parse(event.created_at) - Date.parse(prev.created_at);
        const nextId = event.files.length ? event.files[0].event_id : event.id;
        if (prev.id !== nextId - 1 || prev.kind !== 'attachment' || !prev.body || !prev.files.length || prev.internal ||
            prev.actor_id !== event.actor_id || elapsed < 0 || elapsed > 60000) break;
        event.files.unshift(...prev.files);
        feed.pop();
      }
    }
    feed.push(event);
  }
  return feed;
}
function detail(req,res,access,error='',status=200) {
  const row=Model.find(access.row.id);
  const attachments=Model.attachments(row.id,access.admin);
  return render(req,res,'detail',{row,events:discussionEvents(Model.events(row.id,access.admin),attachments),attachments,
    remainingFiles:Model.remainingFiles(row.id),draft:req.path.endsWith('/comments') ? req.body : {},
    admins:access.admin?Model.admins():[],context:JSON.parse(row.context_json),error},status);
}
function errorKey(error) {return error.status?error.message:'invalid';}
exports.list=(req,res)=>{
  const access=scope(req,res);if(!access)return;
  const status=Model.statuses.includes(req.query.status)?req.query.status:'';
  const category=Model.categories.includes(req.query.category)?req.query.category:'';
  const q=String(req.query.q||'').slice(0,100);
  const page=Math.min(100000,Math.max(1,Number.parseInt(req.query.page,10)||1));
  const rows=Model.list({teamId:access.admin?undefined:access.team.id,status,category,q,offset:(page-1)*50});
  render(req,res,'list',{rows:rows.slice(0,50),hasNext:rows.length>50,page,filters:{status,category,q},counts:access.admin?Model.counts():null});
};
exports.new=(req,res)=>{if(scope(req,res))render(req,res,'new',{form:{}});};
exports.create=async(req,res,next)=>{
  const access=scope(req,res);if(!access||access.admin)return;
  const wait = Model.reportRetryAfter(access.team.id);
  if (wait) {
    count('incident-report.429');
    res.set('Retry-After', String(wait));
    return render(req,res,'new',{form:req.body,error:L(req).incidentLimit},429);
  }
  const keys = [[`team:${access.team.id}`, 1]];
  const status = reports.full(keys) ? 429 : 503;
  const release = reports.take(keys);
  if (!release) return limited(res,status,3,'incident-report',{html:true});
  try {
    const form=Service.validate(req.body);
    const attachments = await Service.evidenceBatch(req.incidentFiles || []);
    const context=await Service.context();
    // Membership may have changed while waiting for the upstream context.
    delete req.teamSession;
    const current=sessionTeam(req);
    if(!current||current.team.id!==access.team.id)return res.status(409).render('error',{title:'409',message:L(req).invalid});
    const id=Model.create(current.team,req.user,form,context,attachments);
    req.flash('success',L(req).saved);res.redirect(base(req)+'/'+id);
  } catch(error) {
    if(!error.status)return next(error);
    if (error.retryAfter) res.set('Retry-After', String(error.retryAfter));
    render(req,res,'new',{form:req.body,error:L(req)[errorKey(error)]||L(req).invalid},error.status);
  } finally { release(); }
};
exports.detail=(req,res)=>{const access=owned(req,res);if(access)detail(req,res,access);};
exports.quickStatus=(req,res,next)=>{
  if(req.user.role!=='admin')return res.sendStatus(403);
  const access=owned(req,res);if(!access)return;
  const status=String(req.body.status||'');
  if(!['acknowledged','investigating','resolved','waiting'].includes(status))
    return detail(req,res,access,L(req).invalid,400);
  try {
    Model.update(access.row.id,req.user,{
      status,priority:access.row.priority,assignedTo:access.row.assigned_to,
      body:L(req).status+': '+L(req).statuses[status],internal:false,
      expectedUpdatedAt:req.body.updated_at
    });
    req.flash('success',L(req).updateSaved);
    res.redirect('/admin/incidents');
  } catch(error){
    if(!error.status)return next(error);
    detail(req,res,access,L(req)[errorKey(error)]||L(req).invalid,error.status);
  }
};
exports.removeAll=(req,res,next)=>{
  if(req.user.role!=='admin')return res.sendStatus(403);
  try {
    Model.removeAll(req.user);
    req.flash('success',L(req).deletedAll);
    res.redirect('/admin/incidents');
  } catch(error){next(error);}
};
exports.comment=async(req,res,next)=>{
  const access=owned(req,res);if(!access)return;
  const body=String(req.body.body||'').trim();
  try {
    const files=await Service.evidenceBatch(req.incidentFiles || []);
    if ((!body && !files.length) || body.length>5000) return detail(req,res,access,L(req).replyRequired,400);
    Model.comment(access.row.id,req.user,body,access.admin&&req.body.internal==='1',access.admin?undefined:access.team.id,files);
    req.flash('success',L(req).commentSaved);res.redirect(base(req)+'/'+access.row.id);
  } catch(error){if(!error.status)return next(error);detail(req,res,access,L(req)[errorKey(error)]||L(req).invalid,error.status);}
};
exports.update=(req,res,next)=>{
  const access=owned(req,res);if(!access)return;
  try {
    const body=String(req.body.body||'').trim();
    if(body.length>5000)throw Object.assign(new Error('invalid'),{status:400});
    const assignedTo=req.body.assigned_to?Number(req.body.assigned_to):null;
    if(assignedTo!==null&&!Number.isSafeInteger(assignedTo))throw Object.assign(new Error('invalid'),{status:400});
    Model.update(access.row.id,req.user,{status:req.body.status,priority:req.body.priority,assignedTo,body,
      internal:req.body.internal==='1',expectedUpdatedAt:req.body.updated_at});
    req.flash('success',L(req).updateSaved);res.redirect(base(req)+'/'+access.row.id);
  } catch(error){if(!error.status)return next(error);detail(req,res,access,L(req)[errorKey(error)]||L(req).invalid,error.status);}
};
exports.close=(req,res,next)=>{
  const access=owned(req,res);if(!access)return;
  try {Model.close(access.row.id,access.team.id,req.user);res.redirect(base(req)+'/'+access.row.id);}
  catch(error){if(!error.status)return next(error);detail(req,res,access,L(req)[errorKey(error)]||L(req).invalid,error.status);}
};
exports.upload=async(req,res,next)=>{
  const access=owned(req,res);if(!access)return;
  const release = uploadSlot(req, res);
  if (!release) return;
  try {
    const parsed=await parseMultipart(req,{maxBytes:5*Service.MAX_BYTES+65536,maxFileBytes:Service.MAX_BYTES});
    if (res.destroyed) return;
    if(!parsed.files.length)throw Object.assign(new Error('fileInvalid'),{status:400});
    const files=await Service.evidenceBatch(parsed.files);
    delete req.teamSession;
    const current=owned(req,res);
    if(!current)return;
    Model.addAttachments(current.row.id,req.user,files,current.admin?undefined:current.team.id);
    res.json({ok:true});
  } catch(error) {
    if (res.destroyed) return;
    if (!req.complete && (error.status !== 400 || !req.headers['content-length'])) res.set('Connection', 'close');
    if (error.status === 413 || error.status === 408) count(`upload.${error.status}`);
    if(error.status)return res.status(error.status).json({error:L(req)[errorKey(error)]||L(req).fileInvalid});
    next(error);
  } finally { release(); }
};
exports.download=(req,res)=>{
  const access=owned(req,res);if(!access)return;
  const file=Model.attachment(Number(req.params.attachmentId),access.row.id,access.admin);
  if(!file)return res.status(404).render('error',{title:'404',message:L(req).notFound});
  res.set({'Cache-Control':'no-store','X-Content-Type-Options':'nosniff'});
  if (req.query.view === '1' && /\.(png|jpe?g)$/i.test(file.filename)) {
    const mime = /\.png$/i.test(file.filename) ? 'image/png' : 'image/jpeg';
    return res.set('Content-Disposition','inline').type(mime).send(file.content);
  }
  res.attachment(file.filename).type('application/octet-stream').send(file.content);
};
exports.summary=(req,res)=>res.set('Cache-Control','no-store').json(Model.counts());
exports.export=(req,res)=>{
  const access=owned(req,res);if(!access)return;
  res.set('Cache-Control','no-store').attachment('incident-'+access.row.id+'.json').json({schema_version:1,
    exported_at:new Date().toISOString(),incident:access.row,events:Model.events(access.row.id,true),attachments:Model.attachments(access.row.id,true)});
};
