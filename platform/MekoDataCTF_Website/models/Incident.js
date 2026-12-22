const db = require('../config/database');
const { integer } = require('../helpers/traffic');
const now = () => new Date().toISOString();
const actorName = user => user.full_name || user.email;
const fail = message => { throw Object.assign(new Error(message), { status: 409 }); };
const teamEvidenceQuota = integer('INCIDENT_EVIDENCE_TEAM_BYTES', 100 * 1024 * 1024);
const totalEvidenceQuota = integer('INCIDENT_EVIDENCE_TOTAL_BYTES', 300 * 1024 * 1024);
const reportWindowMs = 10 * 60_000;
const Model = {
  statuses: ['new','acknowledged','investigating','waiting','resolved','closed'],
  removeAll: db.transaction((user) => {
    if(user.role!=='admin') fail('invalid');
    db.prepare('DELETE FROM incident_attachments').run();
    db.prepare('DELETE FROM incident_events').run();
    db.prepare('DELETE FROM incidents').run();
  }),
  priorities: ['low','normal','high'],
  categories: ['vm','service','flag','score','website','other'],
  impacts: ['member','team','blocked'],
  find(id) { return db.prepare('SELECT i.*,u.full_name AS assignee_name FROM incidents i LEFT JOIN users u ON u.id=i.assigned_to WHERE i.id=?').get(id); },
  forTeam(id, teamId) { const row = Model.find(id); return row && row.team_id === teamId ? row : null; },
  list({teamId, status='', category='', q='', offset=0}={}) {
    const where=[], params=[];
    if (teamId !== undefined) {where.push('i.team_id=?');params.push(teamId);}
    if (status) {where.push('i.status=?');params.push(status);}
    if (category) {where.push('i.category=?');params.push(category);}
    if (q) {where.push('(i.title LIKE ? OR i.team_name LIKE ?)');params.push('%'+q+'%','%'+q+'%');}
    return db.prepare('SELECT i.*,u.full_name AS assignee_name FROM incidents i LEFT JOIN users u ON u.id=i.assigned_to '+
      (where.length?'WHERE '+where.join(' AND '):'')+' ORDER BY i.updated_at DESC,i.id DESC LIMIT 51 OFFSET ?').all(...params,offset);
  },
  counts() {return db.prepare("SELECT count(*) AS total,coalesce(sum(status='new'),0) AS newCount,coalesce(sum(status NOT IN ('resolved','closed')),0) AS active FROM incidents").get();},
  admins() {return db.prepare("SELECT id,full_name,email FROM users WHERE role='admin' ORDER BY id").all();},
  events(id, admin=false) {return db.prepare('SELECT * FROM incident_events WHERE incident_id=?'+(admin?'':' AND internal=0')+' ORDER BY id').all(id);},
  attachments(id, admin=false) {
    return db.prepare(`SELECT a.id,a.event_id,a.filename,a.size,a.sha256,a.created_at
      FROM incident_attachments a LEFT JOIN incident_events e ON e.id=a.event_id
      WHERE a.incident_id=? AND (? OR coalesce(e.internal,0)=0) ORDER BY a.id`).all(id, Number(admin));
  },
  attachment(id, incidentId, admin=false) {
    return db.prepare(`SELECT a.* FROM incident_attachments a LEFT JOIN incident_events e ON e.id=a.event_id
      WHERE a.id=? AND a.incident_id=? AND (? OR coalesce(e.internal,0)=0)`).get(id,incidentId,Number(admin));
  },
  remainingFiles(id) {
    return 5 - db.prepare('SELECT count(*) AS n FROM incident_attachments WHERE incident_id=?').get(id).n;
  },
  reportRetryAfter(teamId) {
    const at = Date.now();
    const since = new Date(at - reportWindowMs).toISOString();
    const oldest = db.prepare(`SELECT created_at FROM incidents WHERE team_id=? AND created_at>?
      ORDER BY created_at DESC LIMIT 1 OFFSET 4`).get(teamId, since);
    return oldest ? Math.max(1, Math.ceil((Date.parse(oldest.created_at) + reportWindowMs - at) / 1000)) : 0;
  },
  event(id,user,kind,body,internal=false,data={}) {
    return db.prepare('INSERT INTO incident_events(incident_id,actor_id,actor_name,internal,kind,body,data_json,created_at) VALUES(?,?,?,?,?,?,?,?)')
      .run(id,user.id,actorName(user),internal?1:0,kind,body,JSON.stringify(data),now()).lastInsertRowid;
  },
  create: db.transaction((team,user,form,context,attachments=[]) => {
    // Persistent throttle shared by all members of a team and across app restarts.
    const retryAfter = Model.reportRetryAfter(team.id);
    if (retryAfter) throw Object.assign(new Error('incidentLimit'), { status: 429, retryAfter });
    const at=now();
    const id=db.prepare(`INSERT INTO incidents(team_id,team_name,reporter_id,reporter_name,category,title,description,service,impact,detected_at,context_json,created_at,updated_at)
      VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(team.id,team.name,user.id,actorName(user),form.category,form.title,form.description,form.service,form.impact,form.detected_at,JSON.stringify(context),at,at).lastInsertRowid;
    const eventId = Model.event(id,user,'created','',false);
    if (attachments.length) Model.addAttachments(id, user, attachments, team.id, eventId);
    return id;
  }),
  comment: db.transaction((id,user,body,internal=false,teamId,files=[]) => {
    if(internal&&user.role!=='admin') fail('invalid');
    if(user.role!=='admin'&&teamId===undefined) fail('invalid');
    const row=teamId===undefined?Model.find(id):Model.forTeam(id,teamId);
    if(!row) fail('notFound');
    if(row.status==='closed') fail('closedHint');
    const since=new Date(Date.now()-60000).toISOString();
    if(db.prepare('SELECT count(*) AS n FROM incident_events WHERE actor_id=? AND created_at>=?').get(user.id,since).n>=20) fail('commentLimit');
    const eventId = Model.event(id,user,'comment',body,internal);
    if (files.length) Model.addAttachments(id,user,files,teamId,eventId);
    const at=now();
    db.prepare('UPDATE incidents SET updated_at=?,first_response_at=coalesce(first_response_at,?) WHERE id=?')
      .run(at,user.role==='admin'&&!internal?at:null,id);
  }),
  update: db.transaction((id,user,{status,priority,assignedTo,body,internal,expectedUpdatedAt}) => {
    if(user.role!=='admin') fail('invalid');
    const row=Model.find(id);
    if(!row) fail('notFound');
    if(row.updated_at!==expectedUpdatedAt) fail('stale');
    if(!Model.statuses.includes(status)||!Model.priorities.includes(priority)) fail('invalid');
    if(assignedTo!==null&&!db.prepare("SELECT 1 FROM users WHERE id=? AND role='admin'").get(assignedTo)) fail('invalid');
    if(!body.trim()) fail('reasonRequired');
    const at=now();
    db.prepare(`UPDATE incidents SET status=?,priority=?,assigned_to=?,updated_at=?,
      first_response_at=coalesce(first_response_at,?),resolved_at=?,closed_at=? WHERE id=?`)
      .run(status,priority,assignedTo,at,!internal?at:null,
        ['resolved','closed'].includes(status)?row.resolved_at||at:null,status==='closed'?at:null,id);
    // Internal reassignment/priority details never enter the team's public thread.
    Model.event(id,user,'admin_update',body,true,{from:row.status,to:status,priority,assigned_to:assignedTo});
    if(!internal) Model.event(id,user,'reply',body,false);
    if(row.status!==status) Model.event(id,user,'status','',false,{from:row.status,to:status});
  }),
  close: db.transaction((id,teamId,user) => {
    const row=Model.forTeam(id,teamId);
    if(!row) fail('notFound');
    if(row.status!=='resolved') fail('closeOnlyResolved');
    const at=now();
    db.prepare("UPDATE incidents SET status='closed',closed_at=?,updated_at=? WHERE id=?").run(at,at,id);
    Model.event(id,user,'status','',false,{from:row.status,to:'closed'});
  }),
  addAttachment(id,user,file,teamId) { return Model.addAttachments(id,user,[file],teamId); },
  addAttachments: db.transaction((id,user,files,teamId,eventId) => {
    if(user.role!=='admin'&&teamId===undefined) fail('invalid');
    const row=teamId===undefined?Model.find(id):Model.forTeam(id,teamId);
    if(!row) fail('notFound');
    if(row.status==='closed') fail('closedHint');
    if(files.length > Model.remainingFiles(id)) fail('attachmentLimit');
    const bytes = files.reduce((sum, file) => sum + file.data.length, 0);
    const overall = db.prepare('SELECT COALESCE(SUM(size), 0) AS bytes FROM incident_attachments').get();
    if (overall.bytes + bytes > totalEvidenceQuota) {
      throw Object.assign(new Error('evidenceQuota'), { status: 503 });
    }
    if (row.team_id !== null && user.role !== 'admin') {
      const team = db.prepare(`SELECT COALESCE(SUM(a.size), 0) AS bytes FROM incident_attachments a
        JOIN incidents i ON i.id = a.incident_id WHERE i.team_id = ?`).get(row.team_id);
      if (team.bytes + bytes > teamEvidenceQuota) fail('evidenceQuota');
    }
    const insert = db.prepare('INSERT INTO incident_attachments(incident_id,event_id,actor_id,filename,size,sha256,content,created_at) VALUES(?,?,?,?,?,?,?,?)');
    for (const file of files) {
      const owner = eventId || Model.event(id,user,'attachment','',false);
      insert.run(id,owner,user.id,file.name,file.data.length,file.sha256,file.data,now());
    }
    db.prepare('UPDATE incidents SET updated_at=? WHERE id=?').run(now(),id);
  }),
};
module.exports=Model;
