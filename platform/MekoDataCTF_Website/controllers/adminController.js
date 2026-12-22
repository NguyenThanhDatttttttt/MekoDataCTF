const Team = require('../models/Team');
const Member = require('../models/Member');
const User = require('../models/User');
const Setting = require('../models/Setting');
const Content = require('../models/Content');
const exportService = require('../services/exportService');
const forcadSync = require('../services/forcadSync');
const writeupService = require('../services/writeupService');

function stamp() {
  return new Date().toISOString().slice(0, 16).replace(/[-:T]/g, '');
}

exports.dashboard = (req, res) => {
  const settings = Setting.all();
  res.render('admin/dashboard', {
    title: req.t('admin.title'),
    stats: {
      teams: Team.count(),
      members: Member.count(),
      accounts: User.countContestants(),
    },
    settings,
    registrationOpen: Setting.isRegistrationOpen(settings),
    recentTeams: Team.listAll().slice(0, 5),
  });
};

// ----- Nội dung trang -----
exports.contents = (req, res) => {
  res.render('admin/contents', {
    title: req.t('admin.contents'),
    sections: Content.SECTIONS,
    contents: Content.allLangs(),
  });
};

exports.saveContents = (req, res) => {
  const input = req.body.contents || {};
  Content.SECTIONS.forEach((key) => {
    ['vi', 'en'].forEach((lang) => {
      const item = input[key] && input[key][lang];
      if (!item) return;
      Content.upsert(key, lang, String(item.title || '').slice(0, 200), String(item.body || '').slice(0, 10000));
    });
  });
  req.flash('success', req.t('admin.saved'));
  res.redirect('/admin/contents');
};

// ----- Thời gian thi -----
exports.schedule = (req, res) => {
  res.render('admin/schedule', { title: req.t('admin.schedule'), settings: Setting.all() });
};

exports.saveSchedule = (req, res) => {
  const values = {
    registration_open: req.body.registration_open ? '1' : '0',
    registration_deadline: String(req.body.registration_deadline || ''),
    contest_start: String(req.body.contest_start || ''),
    contest_end: String(req.body.contest_end || ''),
    event_location: String(req.body.event_location || '').trim().slice(0, 200),
    min_members: String(parseInt(req.body.min_members, 10)),
  };

  // Số tối đa cố định (Setting.MAX_MEMBERS); chỉ số tối thiểu được chỉnh, trong khoảng 1..tối đa.
  const start = new Date(values.contest_start);
  const end = new Date(values.contest_end);
  const deadline = new Date(values.registration_deadline);
  const min = Number(values.min_members);
  const valid =
    !isNaN(start) && !isNaN(end) && !isNaN(deadline) && end > start &&
    Number.isInteger(min) && min >= 1 && min <= Setting.MAX_MEMBERS;

  if (!valid) {
    return res.status(400).render('admin/schedule', {
      title: req.t('admin.schedule'),
      settings: { ...Setting.all(), ...values },
      errors: [req.t('admin.invalidSchedule')],
    });
  }

  Setting.setMany(values);
  req.flash('success', req.t('admin.saved'));
  res.redirect('/admin/schedule');
};

// ----- Đội thi -----
exports.teams = (req, res) => {
  const q = String(req.query.q || '').trim();
  res.render('admin/teams', { title: req.t('admin.teams'), teams: Team.listAll(q), q });
};

exports.teamDetail = (req, res, next) => {
  const team = Team.findById(Number(req.params.id));
  if (!team) return next();
  res.render('admin/team', { title: team.name, team, forcadDefault: Team.slugOf(team.name), forcadSync: forcadSync.statusOf(team.id) });
};

exports.deleteTeam = (req, res) => {
  Team.delete(Number(req.params.id));
  req.flash('success', req.t('admin.deleted'));
  res.redirect('/admin/teams');
};

// Token bị lộ: cấp token mới (token cũ không nộp flag được nữa sau khi đồng bộ sang ForcAD).
exports.regenerateToken = (req, res, next) => {
  const team = Team.findBasic(Number(req.params.id));
  if (!team) return next();
  Team.regenerateToken(team.id);
  req.flash('success', req.t('admin.tokenRegenerated'));
  // Chờ đẩy token mới sang ForcAD để trang chi tiết hiện đúng trạng thái đồng bộ.
  forcadSync.requestSync('token-regenerated').then(() => res.redirect(`/admin/teams/${team.id}`));
};

exports.saveForcadName = (req, res, next) => {
  const team = Team.findBasic(Number(req.params.id));
  if (!team) return next();
  const forcadName = String(req.body.forcad_name || '').trim();
  if (forcadName.length > 50) {
    req.flash('error', req.t('admin.forcadInvalid'));
  } else {
    Team.setForcadName(team.id, forcadName);
    req.flash('success', req.t('admin.forcadSaved'));
  }
  forcadSync.requestSync('forcad-name').then(() => res.redirect(`/admin/teams/${team.id}`));
};

// ----- Xuất file -----
exports.exportXlsx = async (req, res, next) => {
  try {
    const buffer = await exportService.buildXlsx(Team.listAllWithMembers());
    res.attachment(`MekoDataCTF_teams_${stamp()}.xlsx`);
    res.type('application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.send(Buffer.from(buffer));
  } catch (err) {
    next(err);
  }
};

exports.exportCsv = (req, res) => {
  res.attachment(`MekoDataCTF_teams_${stamp()}.csv`);
  res.type('text/csv; charset=utf-8');
  res.send(exportService.buildCsv(Team.listAllWithMembers()));
};

// ----- Writeup (bài nộp tệp nén) -----
exports.writeups = (req, res) => {
  res.render('admin/writeups', {
    title: req.t('admin.writeups'),
    groups: writeupService.grouped(),
    totals: writeupService.stats(),
  });
};

exports.downloadWriteup = (req, res, next) => {
  const row = writeupService.find(Number(req.params.id));
  if (!row) return next();
  return res.download(writeupService.filePath(row), row.original_name);
};

exports.exportWriteups = (req, res) => {
  res.attachment(`MekoDataCTF_writeups_${stamp()}.zip`);
  res.type('application/zip');
  writeupService.exportArchive(res);
};

exports.deleteWriteup = (req, res) => {
  writeupService.remove(Number(req.params.id));
  req.flash('success', req.t('admin.wrDeleted'));
  res.redirect('/admin/writeups');
};

exports.clearWriteups = (req, res) => {
  writeupService.clearAll();
  req.flash('success', req.t('admin.wrCleared'));
  res.redirect('/admin/writeups');
};


// Individual contestant account administration.
exports.accounts = (req, res) => {
  const rows = User.listContestantAccounts();
  res.render('admin/accounts', {
    title: req.t('admin.accounts'),
    groupedAccounts: [
      { key: 'withTeam', rows: rows.filter(account => account.team_id !== null) },
      { key: 'withoutTeam', rows: rows.filter(account => account.team_id === null) },
    ],
  });
};

exports.deleteAccount = (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isSafeInteger(id) || id <= 0 || req.body.confirm !== 'DELETE ACCOUNT') {
    return res.status(400).render('error', { title: '400', message: req.t('admin.accountInvalid') });
  }
  const deleted = User.deleteContestant(id);
  req.flash(deleted ? 'success' : 'error', req.t(deleted ? 'admin.accountDeleted' : 'admin.accountMissing'));
  res.redirect('/admin/accounts');
};

exports.submissionBan = async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isSafeInteger(id) || id <= 0 || !['ban', 'unban'].includes(req.body.action)) {
    return res.status(400).render('error', { title: '400', message: req.t('admin.accountInvalid') });
  }
  if (!Team.setSubmissionBan(id, req.body.action === 'ban')) {
    return res.status(404).render('error', { title: '404', message: req.t('errors.notFound') });
  }
  await forcadSync.requestSync('submission-ban');
  const status = forcadSync.statusOf(id);
  const ok = !status.error && ['ok', 'written'].includes(status.result?.state);
  req.flash(ok ? 'success' : 'error', req.t(ok ? 'admin.flagBanSaved' : 'admin.flagBanPending'));
  res.redirect('/admin/teams');
};
