(() => {
  if (location.pathname !== '/') return;
  const make = (tag, text, attrs = {}) => Object.assign(document.createElement(tag), {textContent: text, ...attrs});
  const mount = () => {
    const panel = document.getElementById('rc-panel');
    if (!panel) return setTimeout(mount, 200);
    const box = make('section', '', {className: 'rc-group', id: 'team-recovery', hidden: true});
    box.append(make('h3', 'Khôi phục dịch vụ theo phiên bản'));
    box.append(make('p', 'Khôi phục riêng dịch vụ ngay khi round đang chạy, không cần bấm Dừng. Kết quả SLA đã ghi được giữ nguyên; các đội khác tiếp tục thi.'));
    const row = make('div', '', {className: 'rc-row'});
    const note = make('p', 'Đang tải lịch sử…', {role: 'status'});
    note.style.cssText = 'white-space:pre-wrap;margin:12px 0 0;color:#b9cbe0';
    const form = make('div', '', {hidden: true});
    form.style.cssText = 'margin-top:14px;display:grid;gap:12px';
    const title = make('b', '');
    const services = make('select', '', {'aria-label': 'Dịch vụ cần khôi phục'});
    const names = {web: 'Round 1 · Web (5 dịch vụ)', curveball: 'Round 2 · Curveball', padding_oracle: 'Round 2 · Padding oracle', ecdsa_nonce: 'Round 2 · ECDSA nonce'};
    Object.entries(names).forEach(([key, value]) => services.append(make('option', value, {value: key})));
    const versions = make('select', '', {'aria-label': 'Phiên bản code'});
    versions.style.cssText = 'max-width:100%;width:100%';
    const details = make('pre', '');
    const qualityNote = make('p', '');
    qualityNote.style.cssText = 'white-space:pre-wrap;margin:0;color:#b9cbe0;line-height:1.7';
    const pickGood = make('button', 'Chọn bản chạy tốt gần nhất', {type: 'button', disabled: true});
    details.style.cssText = 'white-space:pre-wrap;max-height:180px;overflow:auto;margin:0;color:#b9cbe0;font:12px/1.7 monospace';
    const restore = make('button', 'Khôi phục bản đã chọn', {type: 'button', className: 'rc-danger', disabled: true});
    const cancel = make('button', 'Đóng', {type: 'button'});
    const refresh = make('button', 'Tải lại lịch sử', {type: 'button'});
    const actions = make('div', '', {className: 'rc-row'});
    actions.append(restore, cancel);
    form.append(title, services, qualityNote, pickGood, versions, details, actions);
    box.append(row, form, note);
    const foot = panel.querySelector('.rc-foot');
    if (foot) foot.before(box); else panel.append(box);
    let data, team = '', requestBusy = false, refreshing = false, versionSignature = '';
    const time = value => value ? new Date(value * 1000).toLocaleString('vi-VN', {timeZone: 'Asia/Ho_Chi_Minh'}) : '—';
    const list = () => data?.teams?.[team]?.groups?.[services.value]?.versions || [];
    const selectedGroup = () => data?.teams?.[team]?.groups?.[services.value] || {};
    const labels = {good: 'Đã chạy tốt', bad: 'Có lỗi xác định', warning: 'Cần kiểm tra', unknown: 'Chưa xác nhận'};
    const qualityOf = v => v.quality || {status: v.verified_at ? 'good' : 'unknown', reason: 'Đang cập nhật bằng chứng.'};
    const showDetails = () => {
      const chosen = list().find(v => v.version === versions.value);
      const q = chosen && qualityOf(chosen);
      const group = selectedGroup();
      const best = list().find(v => v.version === group.last_good);
      qualityNote.textContent = best ? `Bản chạy tốt gần nhất: ${time(best.at)} · ${best.version.slice(-12)}` : 'Chưa có bản đủ bằng chứng xác nhận chạy tốt.';
      if (group.activation?.edited_after_start) qualityNote.textContent += '\nCode đã đổi sau khi tiến trình khởi động: chưa xác nhận file hiện tại đã được nạp.';
      else if (!group.activation?.known) qualityNote.textContent += '\nChưa xác định chắc code tiến trình đang nạp. Mốc khởi động mới sẽ được ghi tự động; không cần restart chỉ để cập nhật nhãn.';
      if (group.current_issue) qualityNote.textContent += '\nLỗi ứng dụng đang ghi nhận: ' + group.current_issue.reason;
      if (group.checker_tick != null) qualityNote.textContent += `\nCHECK tick hệ thống ${group.checker_tick}: ` + Object.entries(group.checker_tasks || {}).map(([task,status]) => `${task}: ${status}`).join(' · ');
      pickGood.disabled = !best;
      if (chosen) {
        details.textContent = `Lưu lúc: ${time(chosen.at)}\nĐánh giá: ${labels[q.status] || labels.unknown}\n${q.reason || ''}`;
        if (q.at) details.textContent += '\nBằng chứng lúc: ' + time(q.at);
        if (q.tick != null) details.textContent += '\nTick hệ thống: ' + q.tick;
        if (q.tasks) details.textContent += '\nCHECK UP: ' + q.tasks.join(', ');
        for (const issue of q.issues || []) details.textContent += `\n${issue.file || ''}${issue.line ? ':'+issue.line : ''}${issue.function ? ' · '+issue.function : ''}: ${issue.reason}`;
        if (q.source === 'application_log' && q.file) details.textContent += `\nLỗi tại ${q.file}${q.line ? ':'+q.line : ''}`;
        details.textContent += '\nFile thay đổi:\n' + chosen.changed.map(x => `${x.change}: ${x.path}`).join('\n');
      } else details.textContent = 'Chưa có phiên bản.';
      if (q?.status === 'bad') details.textContent += '\nBản có lỗi xác định bị chặn khôi phục. Chọn bản khác.';
      details.style.color = q?.status === 'bad' ? '#fca5a5' : q?.status === 'warning' ? '#fcd34d' : q?.status === 'good' ? '#86efac' : '#b9cbe0';
      restore.disabled = requestBusy || !data?.can_restore || !chosen || q?.status === 'bad' || data?.teams?.[team]?.stale;
    };
    const renderVersions = () => {
      const signature = team + '/' + services.value + '/' + list().map(v => v.version + ':' + qualityOf(v).status).join(',');
      if (signature === versionSignature) {showDetails(); return;}
      versionSignature = signature;
      const previous = versions.value;
      versions.replaceChildren();
      list().forEach(v => versions.append(make('option', `${time(v.at)} · ${labels[qualityOf(v).status] || labels.unknown} · ${v.version.slice(-12)}`, {value: v.version})));
      if (list().some(v => v.version === previous)) versions.value = previous;
      else if (selectedGroup().last_good) versions.value = selectedGroup().last_good;
      showDetails();
    };
    ['team1', 'team2', 'team3'].forEach(name => {
      const button = make('button', `Khôi phục ${name}`, {type: 'button'});
      button.onclick = () => {team = name; title.textContent = `Lịch sử code · ${team}`; form.hidden = false; renderVersions();};
      row.append(button);
    });
    row.append(refresh);
    services.onchange = renderVersions;
    versions.onchange = showDetails;
    pickGood.onclick = () => {versions.value = selectedGroup().last_good; showDetails();};
    cancel.onclick = () => {form.hidden = true;};
    async function load() {
      if (refreshing) return;
      refreshing = true;
      try {
        const response = await fetch('/api/admin/recovery/', {credentials: 'same-origin', cache: 'no-store'});
        if (response.status === 401 || response.status === 403) {box.hidden = true; return;}
        if (!response.ok) throw Error('HTTP ' + response.status);
        data = await response.json();
        box.hidden = false;
        const job = data.job;
        note.textContent = data.error || (job ? `${job.team} / ${names[job.group] || job.group}: ${job.message}` : 'Đang lưu lịch sử code độc lập qua SSH quản trị.');
        if (!data.can_restore) note.textContent += '\n' + (data.blocked_reason || 'Đang có tác vụ khôi phục khác.');
        if (data.context?.running) note.textContent += `\nRound đang chạy · Tick ${data.context.tick}. Khôi phục không dừng ticker và không hoàn lại SLA của tick đã bị lỗi.`;
        if (team && data.teams?.[team]?.stale) note.textContent += '\nBản đồng bộ của đội đã cũ; kiểm tra SSH trước khi khôi phục.';
        if (team && data.teams?.[team]?.disk_free < 256 * 1024 * 1024) note.textContent += '\nỔ đĩa đội còn dưới 256 MiB: đã ngừng tạo bản code mới, cần giải phóng dung lượng.';
        const errors = data.teams?.[team]?.errors;
        if (errors && Object.keys(errors).length) note.textContent += '\nLưu phiên bản đang có cảnh báo: ' + Object.entries(errors).map(([g,e]) => `${g}: ${e}`).join('; ');
        if (job?.result?.checks) note.textContent += '\n' + job.result.checks.map(x => `${x.task}: ${x.status} · ${x.public || ''}`).join('\n');
        if (job?.result?.previous) note.textContent += '\nBản trước khôi phục: ' + job.result.previous;
        // Avoid interfering with the original controls or their event handlers.
        // Recovery uses its own dispatch lock, never the ticker's lifecycle lock.
        renderVersions();
      } catch (err) {
        note.textContent = 'Chưa tải được bộ khôi phục: ' + err.message;
        restore.disabled = true;
      } finally {refreshing = false;}
    }
    refresh.onclick = load;
    restore.onclick = async () => {
      const version = list().find(v => v.version === versions.value);
      if (!version || !data?.can_restore || requestBusy || qualityOf(version).status === 'bad') return;
      const question = `Khôi phục ${team} / ${names[services.value]} về bản ${time(version.at)}?\n${labels[qualityOf(version).status] || labels.unknown}: ${qualityOf(version).reason || ''}\nChỉ dịch vụ đã chọn sẽ khởi động lại. Round và các đội khác vẫn tiếp tục. Kết quả SLA đã ghi không đổi; tick sau do checker chấm bình thường. Bản code hiện tại được giữ trước khi khôi phục.`;
      if (!confirm(question)) return;
      requestBusy = true; restore.disabled = true;
      try {
        const response = await fetch('/api/admin/recovery/restore/', {method: 'POST', credentials: 'same-origin',
          headers: {'Content-Type': 'application/json'}, body: JSON.stringify({team, group: services.value, version: version.version, confirm: 'RESTORE ' + team})});
        const value = await response.json();
        if (!response.ok) throw Error(value.error || 'HTTP ' + response.status);
        note.textContent = 'Đã nhận yêu cầu. Đang lưu bản hiện tại và khôi phục…';
      } catch (err) {note.textContent = err.message;}
      finally {requestBusy = false; await load();}
    };
    load();
    setInterval(load, 7000);
  };
  mount();
})();
