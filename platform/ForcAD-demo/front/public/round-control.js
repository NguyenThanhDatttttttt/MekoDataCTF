(() => {
  if (location.pathname !== '/') return;

  // ---- Giao diện ----------------------------------------------------------
  // Bố cục: [Tiêu đề + trạng thái] → [Tình trạng hiện tại] → [Hành động chính]
  //         → [Vòng thi] → [Chuẩn bị lab] → [Vùng nguy hiểm] → [Liên kết]
  const style = document.createElement('style');
  style.textContent = `
  #rc-header{margin:-8px -16px 0;color:#e6eaf2;font:14px/1.5 Inter,system-ui,Segoe UI,Arial,sans-serif}
  #rc-header .rc-topbar{display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:12px;padding:14px clamp(16px,2.5vw,40px);background:linear-gradient(90deg,#19283f,#171f2e);border-bottom:1px solid #2a3344}
  #rc-header .rc-brand{display:inline-flex;align-items:center;gap:10px;color:#eef5ff;font-size:1.14rem;font-weight:800;letter-spacing:.025em}
  #rc-header .rc-brand-mark{display:grid;place-items:center;width:34px;height:34px;border:1px solid #406495;border-radius:9px;background:linear-gradient(145deg,#264b7e,#1b2e4c);color:#d9ecff;font-size:1.1rem}
  #rc-header .rc-brand-accent{color:#8bc5ff}
  #rc-navigation{display:flex;align-items:center;gap:10px;flex-wrap:wrap}
  #rc-header a{color:inherit;text-decoration:none;font-weight:600}
  #rc-navigation a{display:inline-flex;align-items:center;padding:8px 15px;border:1px solid #37465e;border-radius:8px;background:#141a24}
  #rc-header a:hover{border-color:#60a5fa;color:#93c5fd}
  #rc-header a:focus-visible{outline:2px solid #93c5fd;outline-offset:3px}
  #rc-panel{box-sizing:border-box;margin:16px auto!important;max-width:1050px!important;padding:0!important;background:#141a24!important;border:1px solid #2a3344!important;border-radius:12px!important;color:#e6eaf2!important;font:14px/1.5 Inter,system-ui,Segoe UI,Arial,sans-serif;overflow:hidden}
  #rc-panel *{box-sizing:border-box}
  #rc-panel [hidden]{display:none!important}
  #rc-panel .rc-head{display:flex;align-items:center;gap:12px;padding:14px 20px;background:#19202d;border-bottom:1px solid #2a3344}
  #rc-panel .rc-head h2{margin:0;font-size:16px;font-weight:600;flex:1;color:#f1f4fa}
  #rc-panel .rc-pill{display:inline-flex;align-items:center;gap:7px;padding:4px 11px;border-radius:999px;font-size:12px;font-weight:600;background:#262f40;color:#aab4c8;white-space:nowrap}
  #rc-panel .rc-pill::before{content:"";width:8px;height:8px;border-radius:50%;background:currentColor}
  #rc-panel .rc-pill[data-tone="run"]{background:#123224;color:#4ade80}
  #rc-panel .rc-pill[data-tone="pause"]{background:#3a2e12;color:#fbbf24}
  #rc-panel .rc-pill[data-tone="done"]{background:#1c2a45;color:#93c5fd}
  #rc-panel .rc-pill[data-tone="bad"]{background:#3a1c1f;color:#f87171}

  #rc-panel .rc-status{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:1px;background:#222a39;border-bottom:1px solid #222a39}
  #rc-panel .rc-cell{background:#141a24;padding:12px 20px;min-width:0}
  #rc-panel .rc-cell small{display:block;font-size:11px;letter-spacing:.06em;text-transform:uppercase;color:#7c8aa5;font-weight:600}
  #rc-panel .rc-cell b{display:block;font-size:15px;font-weight:600;color:#f1f4fa;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
  #rc-panel .rc-bar{height:5px;border-radius:3px;background:#262f40;margin-top:7px;overflow:hidden}
  #rc-panel .rc-bar i{display:block;height:100%;width:0;background:#3b82f6;transition:width .3s}

  #rc-panel .rc-group{padding:16px 20px;border-bottom:1px solid #222a39}
  #rc-panel .rc-group>h3{margin:0 0 4px;font-size:11px;letter-spacing:.08em;text-transform:uppercase;color:#7c8aa5;font-weight:600}
  #rc-panel .rc-group>p{margin:0 0 12px;font-size:12.5px;color:#8b96ab}
  #rc-panel .rc-row{display:flex;flex-wrap:wrap;gap:8px 10px;align-items:center}

  #rc-panel button{font:inherit;padding:8px 15px;border-radius:8px;border:1px solid #38445c;background:#222b3c;color:#e6eaf2;cursor:pointer;transition:background .12s,border-color .12s}
  #rc-panel button:hover:not(:disabled){background:#2c3850;border-color:#4a597a}
  #rc-panel button:disabled{opacity:.45;cursor:not-allowed}
  #rc-panel button:focus-visible,#rc-panel a:focus-visible,#rc-panel summary:focus-visible{outline:2px solid #60a5fa;outline-offset:2px}
  #rc-panel .rc-primary{background:#2563eb;border-color:#2563eb;color:#fff;font-weight:600;padding:9px 22px}
  #rc-panel .rc-primary:hover:not(:disabled){background:#1d4fd7;border-color:#1d4fd7}
  #rc-panel .rc-stop{background:#b45309;border-color:#b45309;color:#fff;font-weight:600;padding:9px 22px}
  #rc-panel .rc-stop:hover:not(:disabled){background:#92400e;border-color:#92400e}
  #rc-panel .rc-danger{color:#fca5a5;border-color:#5b2b2b;background:#2a1d20}
  #rc-panel .rc-danger:hover:not(:disabled){background:#3a2326;border-color:#7a3a3a}

  #rc-panel .rc-slots{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:10px}
  #rc-panel .rc-slot{display:flex;flex-direction:column;align-items:flex-start;gap:2px;text-align:left;padding:12px 14px}
  #rc-panel .rc-slot b{font-size:14px;font-weight:600}
  #rc-panel .rc-slot span{font-size:12.5px;color:#9aa6bd}
  #rc-panel .rc-slot[aria-pressed="true"]{border-color:#3b82f6;background:#172a4d;box-shadow:inset 3px 0 0 #3b82f6}
  #rc-panel .rc-slot[aria-pressed="true"] span{color:#bfdbfe}

  #rc-panel details{margin-top:12px;border:1px solid #2a3344;border-radius:8px;background:#11161f}
  #rc-panel summary{cursor:pointer;padding:9px 14px;font-size:13px;color:#c4ccdd;user-select:none}
  #rc-panel details form{padding:4px 14px 14px;gap:12px}
  #rc-panel select{font:inherit;padding:7px 10px;border-radius:7px;border:1px solid #38445c;background:#222b3c;color:#e6eaf2;min-width:200px}
  #rc-panel label{display:flex;flex-direction:column;gap:4px;font-size:12px;color:#9aa6bd}
  #rc-panel form button{align-self:flex-end}

  #rc-panel .rc-note{margin:0;padding:12px 20px;white-space:pre-wrap;font-size:13px;color:#d6dcea;background:#15213a;border-bottom:1px solid #222a39;border-left:3px solid #3b82f6}
  #rc-panel .rc-note:empty{display:none}
  #rc-panel .rc-flash{margin:0;padding:10px 20px;font-size:13px;color:#fecaca;background:#2a1719;border-bottom:1px solid #4a2326}
  #rc-panel .rc-flash:empty{display:none}

  #rc-panel .rc-foot{display:flex;flex-wrap:wrap;align-items:center;gap:6px 18px;padding:12px 20px;background:#11161f;font-size:13px}
  #rc-panel .rc-foot .rc-help{flex:1 1 100%;font-size:12px;color:#7c8aa5}
  #rc-panel a{color:#7cc0ff;text-decoration:none}
  #rc-panel a:hover{text-decoration:underline}
  #rc-panel a.rc-loginbtn{display:inline-block;padding:9px 22px;border-radius:8px;background:#2563eb;color:#fff;font-weight:600}
  #rc-panel a.rc-loginbtn:hover{background:#1d4fd7;text-decoration:none}
  #rc-panel .rc-timing-values{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:12px;margin:12px 0}
  #rc-panel .rc-timing-values div{background:#192333;border:1px solid #30415a;border-radius:8px;padding:12px}
  #rc-panel .rc-timing-values dt{font-size:12px;color:#aabbd2}
  #rc-panel .rc-timing-values dd{margin:4px 0 0;font-weight:600;color:#f1f5ff;font-size:16px}
  #rc-panel .rc-timing-form{margin-top:14px;padding-top:14px;border-top:1px solid #30415a}
  #rc-panel .rc-timing-form fieldset{border:0;margin:0;padding:0;display:grid;gap:14px;grid-template-columns:repeat(3,minmax(0,1fr))}
  #rc-panel .rc-timing-form input{width:100%;font:inherit;padding:9px 12px;color:#eff5ff;background:#101722;border:1px solid #4b617e;border-radius:7px}
  #rc-panel .rc-field-error{color:#ffb4b4;font-size:12px;min-height:18px}
  #rc-panel .rc-timing-preview{white-space:pre-wrap;padding:12px 14px;background:#142b36;border-radius:8px;color:#c5ebe7;line-height:1.7}
  #rc-panel .rc-timing-lock{color:#b6c5d9;margin:8px 0}
  #rc-panel .rc-timing-message{color:#a3e6b5;white-space:pre-wrap}
  #rc-panel .rc-timing-message[data-error="true"]{color:#ffb4b4}
  @media (max-width:720px){#rc-panel .rc-status{grid-template-columns:repeat(2,minmax(0,1fr))}#rc-panel .rc-slots{grid-template-columns:1fr}}
  `;
  document.head.appendChild(style);

  const el = (tag, props = {}, children = []) => {
    const node = Object.assign(document.createElement(tag), props);
    node.append(...children);
    return node;
  };
  const group = (title, hint) => {
    const box = el('div', {className: 'rc-group'}, [el('h3', {textContent: title})]);
    if (hint) box.append(el('p', {textContent: hint}));
    return box;
  };
  const mkbtn = (text, cls) => el('button', {type: 'button', textContent: text, className: cls || '', hidden: true});

  const panel = el('section', {id: 'rc-panel'});

  // Tiêu đề + trạng thái tổng
  const pill = el('span', {id: 'rc-state', className: 'rc-pill', textContent: 'Đang kiểm tra…'});
  panel.append(el('div', {className: 'rc-head'}, [el('h2', {textContent: 'Điều khiển round'}), pill]));

  // Tình trạng hiện tại
  const cell = label => {
    const value = el('b', {textContent: '—'});
    return [el('div', {className: 'rc-cell'}, [el('small', {textContent: label}), value]), value];
  };
  const [slotCell, slotVal] = cell('Vòng');
  const [labCell, labVal] = cell('Lab');
  const [phaseCell, phaseVal] = cell('Giai đoạn');
  const [tickCell, tickVal] = cell('Tick');
  const barFill = el('i');
  tickCell.append(el('div', {className: 'rc-bar'}, [barFill]));
  const status = el('div', {className: 'rc-status', hidden: true}, [slotCell, labCell, phaseCell, tickCell]);
  panel.append(status);

  const timingGroup = group('Thời gian đang áp dụng', 'Áp dụng chung cho hai round. Giữ lịch 10 phút làm quen và 10 phút nghỉ giữa giờ.');
  const timingValues = el('dl', {className: 'rc-timing-values'});
  const timingKeys = ['tick_seconds', 'round_minutes', 'checker_seconds'];
  const timingNames = ['Thời gian một tick (giây)', 'Thời gian thi một round (phút)', 'Thời gian checker cuối tick (giây)'];
  const timingCells = timingNames.map(name => {
    const value = el('dd', {textContent:'Chưa tải được cấu hình'});
    timingValues.append(el('div', {}, [el('dt', {textContent:name}), value]));
    return value;
  });
  const timingOpen = el('button', {type:'button', textContent:'Cấu hình thời gian', disabled:true});
  const timingRetry = el('button', {type:'button', textContent:'Thử lại'});
  const timingLock = el('p', {className:'rc-timing-lock', textContent:'Đang tải cấu hình…'});
  const timingForm = el('form', {className:'rc-timing-form', hidden:true});
  const timingFields = el('fieldset');
  const timingErrors = [];
  const timingInputs = timingKeys.map((key, index) => {
    const input = el('input', {type:'number', name:key, min:'1', max:key==='round_minutes'?'35791394':'2147483647', step:'1', required:true});
    input.id = 'rc-timing-' + key;
    const error = el('span', {className:'rc-field-error', id:input.id+'-error'});
    input.setAttribute('aria-describedby', error.id);
    timingErrors.push(error);
    const label = el('label', {}, [timingNames[index], input]);
    if (key === 'checker_seconds') label.append(el('small', {textContent:'Bắt đầu chấm trước khi hết tick bao nhiêu giây.'}));
    label.append(error);
    timingFields.append(label);
    return input;
  });
  const timingPreview = el('p', {className:'rc-timing-preview', role:'status'});
  const timingSave = el('button', {type:'submit', className:'rc-primary', textContent:'Lưu cấu hình'});
  const timingDefaults = el('button', {type:'button', textContent:'Khôi phục mặc định'});
  const timingCancel = el('button', {type:'button', textContent:'Hủy'});
  const timingMessage = el('p', {className:'rc-timing-message', role:'status'});
  timingForm.append(timingFields, timingPreview, el('div', {className:'rc-row'}, [timingSave, timingDefaults, timingCancel]));
  timingGroup.append(timingValues, el('div', {className:'rc-row'}, [timingOpen, timingRetry]), timingLock, timingForm, timingMessage);
  panel.append(timingGroup);
  let currentTiming = null, defaultTiming = null, expectedTiming = null, timingEditable = false;
  let timingArchive = null, expectedArchive = null;
  const minutes = seconds => Number((seconds / 60).toFixed(2)).toLocaleString('vi-VN');
  function timingLabel(value) {
    return `${value.tick_seconds} giây/tick · ${value.round_minutes} phút/round · ${value.checker_seconds} giây checker`;
  }
  function timingRead() {
    const value = Object.fromEntries(timingKeys.map((key, i) => [key, Number(timingInputs[i].value)]));
    const errors = timingKeys.map((key, i) => !Number.isSafeInteger(value[key]) || value[key] <= 0 || !timingInputs[i].validity.valid
      ? 'Nhập số nguyên dương trong giới hạn cho phép.' : '');
    if (!errors.some(Boolean)) {
      if (value.round_minutes * 60 % value.tick_seconds) errors[1] = 'Thời gian round phải chia hết cho thời gian tick.';
      if (value.checker_seconds + 60 > value.tick_seconds) errors[2] = 'Phải chừa ít nhất 60 giây trước khi chấm.';
    }
    timingErrors.forEach((error, i) => {
      error.textContent = errors[i];
      timingInputs[i].setAttribute('aria-invalid', String(!!errors[i]));
    });
    timingSave.disabled = !timingEditable || timingArchive !== expectedArchive || errors.some(Boolean);
    timingPreview.textContent = errors.some(Boolean) ? 'Kiểm tra các ô nhập để xem lịch dự kiến.'
      : `Đang dùng: ${currentTiming ? timingLabel(currentTiming) : 'Chưa tải được cấu hình'}\n` +
        `Cấu hình mới: ${timingLabel(value)}\n` +
        `${value.round_minutes * 60 / value.tick_seconds} tick/round. Bắt đầu chấm ở giây ${value.tick_seconds - value.checker_seconds} mỗi tick.\n` +
        `Tổng dự kiến hai round và hai khoảng 10 phút: ${value.round_minutes * 2 + 20} phút.\n` +
        'Checker chạy quá thời gian dự kiến có thể làm tick kéo dài.';
    return errors.some(Boolean) ? null : value;
  }
  function renderTiming(data) {
    currentTiming = data.timing || null;
    defaultTiming = data.timing_defaults || null;
    timingEditable = !!data.can_configure_timing;
    timingArchive = data.round1?.phase === 'archived' ? data.round1.archive_id : null;
    timingSave.textContent = expectedArchive ? 'Lưu và chuẩn bị lượt mới' : 'Lưu cấu hình';
    timingOpen.disabled = !timingEditable;
    timingFields.disabled = !timingEditable;
    timingDefaults.disabled = !timingEditable;
    timingRetry.hidden = !!currentTiming;
    timingLock.textContent = !currentTiming ? 'Chưa tải được cấu hình.' : timingEditable
      ? timingArchive ? 'Lưu thời gian cho lượt mới với cặp lab hiện tại. Lượt mới sẽ chờ ở tick 0.' : 'Có thể thay đổi trước khi cuộc thi bắt đầu.'
      : data.round1?.slot ? 'Đã khóa sửa thời gian vì cuộc thi đã bắt đầu hoặc đang xử lý. Chuẩn bị lượt mới để thay đổi.'
      : 'Lưu cấu hình hai vòng trước khi chỉnh thời gian.';
    timingCells[0].textContent = currentTiming ? `${minutes(currentTiming.tick_seconds)} phút · ${currentTiming.tick_seconds} giây` : 'Chưa tải được cấu hình';
    timingCells[1].textContent = currentTiming ? `${currentTiming.round_minutes} phút · ${data.ticks_per_round} tick` : 'Chưa tải được cấu hình';
    timingCells[2].textContent = currentTiming ? `${currentTiming.checker_seconds} giây` : 'Chưa tải được cấu hình';
    if (!timingForm.hidden) timingRead();
  }
  timingOpen.addEventListener('click', () => {
    if (!currentTiming || !timingEditable) return;
    expectedTiming = {...currentTiming};
    expectedArchive = timingArchive;
    timingSave.textContent = expectedArchive ? 'Lưu và chuẩn bị lượt mới' : 'Lưu cấu hình';
    timingInputs.forEach((input, i) => {input.value = currentTiming[timingKeys[i]];});
    timingForm.hidden = false; timingMessage.textContent = ''; timingRead(); timingInputs[0].focus();
  });
  timingForm.addEventListener('input', timingRead);
  timingDefaults.addEventListener('click', () => {
    if (!defaultTiming) return;
    timingInputs.forEach((input, i) => {input.value = defaultTiming[timingKeys[i]];});
    timingRead();
  });
  timingCancel.addEventListener('click', () => {timingForm.hidden = true; timingOpen.focus();});
  timingRetry.addEventListener('click', refresh);
  timingForm.addEventListener('submit', async event => {
    event.preventDefault();
    const timing = timingRead();
    if (busy || !timing || !timingEditable || timingArchive !== expectedArchive) return;
    busy = true; timingSave.disabled = true; timingFields.disabled = true; timingDefaults.disabled = true;
    timingMessage.textContent = 'Đang lưu cấu hình…'; timingMessage.dataset.error = 'false';
    try {
      const result = await post('/api/admin/round-control/timing/', {timing, expected:expectedTiming, archive_id:expectedArchive});
      if (!result.timing) throw new Error('Chưa nhận được cấu hình đã lưu. Hãy tải lại để kiểm tra.');
      timingForm.hidden = true;
      if (result.previous_archive_id) {
        lastArchive = result.previous_archive_id;
        try { localStorage.setItem('rc-last-archive', lastArchive); } catch (_) {}
      }
      timingMessage.textContent = result.previous_archive_id
        ? 'Đã lưu thời gian và chuẩn bị lượt mới. Bấm Bắt đầu khi sẵn sàng.'
        : 'Đã lưu: ' + timingLabel(result.timing);
    } catch (err) {
      timingMessage.dataset.error = 'true'; timingMessage.textContent = err.message;
    } finally { busy = false; await refresh(); }
  });

  // Thông báo lỗi tạm thời và ghi chú hồ sơ
  const flash = el('div', {className: 'rc-flash', role: 'alert'});
  const maintenance = el('div', {id: 'rc-maintenance', className: 'rc-note'});
  panel.append(flash, maintenance);

  // Hành động chính
  const start = mkbtn('Bắt đầu', 'rc-primary');
  const stop = mkbtn('Dừng', 'rc-stop');
  const endCompetition = mkbtn('Kết thúc và về tick 0', 'rc-danger');
  const restart = mkbtn('Bắt đầu lại từ tick 0');       // lưu hồ sơ, về tick 0, giữ đội/token/VM, chạy luôn
  const next = mkbtn('Chuyển sang bài kế tiếp', 'rc-primary');   // nhãn lấy từ data.next_lab_title
  const archive = mkbtn('Đóng và lưu dữ liệu cuộc thi');
  const login = el('a', {id: 'rc-login', href: '/admin/login/?next=/', textContent: 'Đăng nhập quản trị', className: 'rc-loginbtn', hidden: true});
  const actions = group('Hành động');
  actions.append(el('div', {className: 'rc-row'}, [start, stop, next, login, restart, archive, endCompetition]));
  panel.append(actions);

  // Vòng thi
  const slotButtons = [1, 2].map(n => el('button', {type: 'button', className: 'rc-slot'},
    [el('b', {textContent: 'Round ' + n}), el('span', {textContent: '—'})]));
  const labSelects = [1, 2].map(() => el('select'));
  const saveSlots = el('button', {type: 'submit', className: 'rc-primary', textContent: 'Lưu cấu hình'});
  const slotConfig = el('form', {id: 'rc-slot-config', className: 'rc-row'}, [
    el('label', {}, ['Lab cho Round 1', labSelects[0]]),
    el('label', {}, ['Lab cho Round 2', labSelects[1]]),
    saveSlots,
  ]);
  const slotDetails = el('details', {}, [el('summary', {textContent: 'Đổi lab cho từng vòng'}), slotConfig]);
  const roundPicker = group('Vòng thi', 'Bấm vào một vòng để chuyển sang vòng đó. Cần Dừng và chờ checker hoàn tất trước.');
  roundPicker.hidden = true;
  roundPicker.append(el('div', {id: 'rc-slots', className: 'rc-slots'}, slotButtons), slotDetails);
  panel.append(roundPicker);
  let renderedLabs = '';

  // Chuẩn bị lab (chế độ một lab)
  // Nút tự sinh từ data.prepare_labs (mỗi bài trong lab_profile.py, trừ bài nối sau bài khác).
  const setup = group('Chuẩn bị lab', 'Dựng đội và task cho lab được chọn. Chưa sinh flag cho tới khi bấm Bắt đầu.');
  const prepareRow = el('div', {className: 'rc-row'});
  setup.append(prepareRow);
  panel.append(setup);
  const prepareButtons = new Map();   // lab -> button
  let renderedPrepare = '';
  function renderPrepare(labs) {
    const key = JSON.stringify(labs || {});
    if (key === renderedPrepare) return;
    renderedPrepare = key;
    prepareButtons.clear();
    prepareRow.replaceChildren(...Object.entries(labs || {}).map(([lab, info]) => {
      const button = mkbtn(`${info.title} · ${info.tasks.length} task`);
      button.addEventListener('click', () => prepareLab(button, lab,
        `Chuẩn bị ${info.title} với ${info.tasks.length} task (${info.tasks.map(t => t.toUpperCase()).join(', ')})? ` +
        'Chỉ thực hiện khi bản health đã dừng và reset về 0, hoặc lab khác đã đóng và lưu dữ liệu cuộc thi ' +
        '(điểm, flag lượt đó sẽ bị xóa khỏi bảng thi, bản lưu dữ liệu vẫn giữ). Chưa sinh flag cho đến khi bấm Bắt đầu.'));
      prepareButtons.set(lab, button);
      return button;
    }));
  }
  // show(lab) -> true để hiện nút của lab đó; bỏ trống = ẩn tất cả.
  const showPrepare = (show = () => false) => prepareButtons.forEach((button, lab) => { button.hidden = !show(lab); });
  let nextLab = null;

  // Vùng nguy hiểm
  const reset = mkbtn('Reset round và điểm', 'rc-danger');
  const danger = group('Vùng nguy hiểm', 'Đưa tick và điểm của các đội về 0, xóa lịch sử checker. Không tạo bản lưu dữ liệu.');
  danger.append(el('div', {className: 'rc-row'}, [reset]));
  panel.append(danger);

  // Liên kết + hướng dẫn
  const download = el('a', {id: 'rc-download', textContent: '⬇ Tải bản lưu dữ liệu cuộc thi (JSON)', hidden: true});
  const battleDownload = el('a', {id: 'rc-battle-download', textContent: '⬇ Tải nhật ký chiến trường (JSON)', hidden: true});
  const previous = el('a', {textContent: '⬇ Tải dữ liệu lượt thi trước (JSON)', hidden: true});
  const submission = el('a', {href: '/submit.html', textContent: 'Bản đồ flag'});
  const management = el('a', {href: '/admin/', textContent: 'Quản lý đội / task'});
  const help = el('div', {id: 'rc-help', className: 'rc-help',
    textContent: 'Bấm Dừng và chờ checker hoàn tất trước khi chọn vòng khác. Thời lượng tick và round hiển thị trong khung thời gian đang áp dụng.'});
  const navigation = el('nav', {id: 'rc-navigation'}, [submission, management]);
  navigation.setAttribute('aria-label', 'Công cụ quản trị');
  panel.append(el('div', {className: 'rc-foot'}, [battleDownload, download, previous, help]));

  document.body.insertBefore(panel, document.getElementById('app'));
  const brandMark = el('span', {className: 'rc-brand-mark', textContent: 'M'});
  brandMark.setAttribute('aria-hidden', 'true');
  const brand = el('strong', {className: 'rc-brand'}, [
    brandMark,
    el('span', {}, ['Meko', el('span', {className: 'rc-brand-accent', textContent: 'Data'}), 'CTF']),
  ]);
  panel.before(el('header', {id: 'rc-header'}, [
    el('div', {className: 'rc-topbar'}, [brand, navigation]),
  ]));

  const PHASES = {ready: 'Sẵn sàng', preparing: 'Đang chuẩn bị', preview: 'Đang xem đề', running: 'Đang chạy',
    checking: 'Đang chấm', draining: 'Cửa sổ flag cuối', paused: 'Tạm dừng', finished: 'Đã kết thúc',
    archived: 'Đã lưu dữ liệu cuộc thi', recreating: 'Đang tái tạo'};
  const setPill = (text, tone) => { pill.textContent = text; pill.dataset.tone = tone || ''; };
  const showFlash = msg => { flash.textContent = msg || ''; };
  // Ẩn khối khi mọi nút bên trong đều ẩn, để bảng không có tiêu đề trống.
  const syncGroups = () => {
    [actions, setup, danger].forEach(box => {
      box.hidden = ![...box.querySelectorAll('button, a')].some(node => !node.hidden);
    });
  };

  let lastArchive = '';
  try { lastArchive = localStorage.getItem('rc-last-archive') || ''; } catch (_) {}
  let round1Mode = false;
  let slotMode = false;
  let busy = false;
  const hideAll = () => {
    start.hidden = stop.hidden = reset.hidden = roundPicker.hidden =
      endCompetition.hidden = true;
      next.hidden = archive.hidden = download.hidden = battleDownload.hidden = restart.hidden = previous.hidden = true;
    showPrepare();
  };

  // ---- Logic điều khiển (giữ nguyên hành vi và các lệnh gọi API) ----------
  async function refresh() {
    if (busy) return;
    try {
      const res = await fetch('/api/admin/round-control/', {credentials:'same-origin', cache:'no-store'});
      if (res.status === 403 || res.status === 401) {
        renderTiming({});
        setPill('Cần đăng nhập quản trị', 'bad');
        hideAll(); status.hidden = true; login.hidden = false; syncGroups(); return;
      }
      if (!res.ok) throw new Error('HTTP ' + res.status);
      const data = await res.json();
      if (busy) return;
      renderTiming(data);
      setPill(data.running ? 'Đang chạy' : 'Đã dừng', data.running ? 'run' : 'pause');
      login.hidden = true; start.hidden = data.running; stop.hidden = !data.running; reset.hidden = data.running;
      const r1 = data.round1 || {};
      renderPrepare(data.prepare_labs);
      const tick = data.display_tick ?? r1.tick;
      const slots = data.slots || {};
      slotMode = !!r1.slot;
      roundPicker.hidden = false;
      slotDetails.hidden = !data.can_configure_slots;
      const mapping = slotMode ? Object.fromEntries(Object.entries(slots).map(([key, row]) => [key, row.lab])) : data.default_slots;
      const mappingKey = JSON.stringify([mapping?.['1'], mapping?.['2'], data.labs]);
      if (mappingKey !== renderedLabs) {
        labSelects.forEach((select, index) => {
          select.replaceChildren(...Object.entries(data.labs || {}).map(([id, title]) => new Option(title, id)));
          select.value = mapping?.[String(index + 1)] || '';
        });
        renderedLabs = mappingKey;
      }
      slotButtons.forEach((button, index) => {
        const slot = index + 1;
        const entry = slots[slot];
        const name = data.labs?.[entry?.lab] || data.labs?.[mapping?.[String(slot)]];
        const phase = entry?.phase;
        const detail = phase === 'finished' ? 'Đã kết thúc' : phase === 'paused' ? 'Tạm dừng · bấm để tiếp tục'
          : slot === r1.slot ? 'Đang chọn' : phase ? PHASES[phase] || phase : 'Chưa bắt đầu';
        button.children[1].textContent = (name ? name + ' · ' : '') + detail;
        button.disabled = !data.can_start_slot || phase === 'finished';
        button.setAttribute('aria-pressed', String(slot === r1.slot));
      });
      nextLab = data.next_lab || null;
      next.hidden = data.running || r1.phase !== 'finished' || !nextLab;
      next.textContent = 'Chuyển sang Round 2 · ' + (data.next_lab_title || nextLab || '');
      start.textContent = r1.phase === 'paused' ? 'Tiếp tục' : data.preview_seconds && tick === 0 ? 'Bắt đầu xem đề' : 'Bắt đầu';
      if (slotMode) {
        start.hidden = !data.can_start_slot || !data.can_configure_timing || r1.phase !== 'ready';
        start.textContent = 'Bắt đầu';
      }
      round1Mode = !!r1.configured;
      // Round 1: khi đã chạy ít nhất một tick, hoặc đã "Đóng và lưu dữ liệu cuộc thi" (dùng lại bản lưu đó, không dọn VM).
      // Bản health: thay cho Reset rồi Bắt đầu.
      endCompetition.hidden = !slotMode || !r1.configured || r1.phase === 'recreating';
      restart.hidden = data.running || (round1Mode
        ? !(['paused', 'finished', 'archived'].includes(r1.phase) ||
            (slotMode ? Object.values(slots).some(row => ['paused', 'finished'].includes(row.phase))
                      : (r1.phase === 'ready' && r1.tick > 0)))
        : ['archived', 'recreating'].includes(r1.phase));
      previous.hidden = !lastArchive || ['archived', 'recreating'].includes(r1.phase);
      if (lastArchive) previous.href = '/api/admin/round1/archive/' + encodeURIComponent(lastArchive) + '/';
      const canPrepare = !(data.running || r1.configured || ['archived','recreating'].includes(r1.phase));
      showPrepare(() => canPrepare);
      archive.hidden = data.running || !r1.configured || !['ready','paused','finished'].includes(r1.phase) ||
        (slotMode && !data.can_start_slot) || !!r1.archive_id;
      download.hidden = !['archived','recreating'].includes(r1.phase) || !r1.archive_id;
      battleDownload.hidden = !['finished', 'archived', 'recreating'].includes(r1.phase);
      battleDownload.href = r1.archive_id
        ? '/api/admin/round1/archive/' + encodeURIComponent(r1.archive_id) + '/battle-report/'
        : '/api/admin/battle-report/';
      if (download.hidden === false) {
        download.href = '/api/admin/round1/archive/' + encodeURIComponent(r1.archive_id) + '/';
        maintenance.textContent = slotMode
          ? `Đã lưu dữ liệu của hai vòng thi. Mã bản lưu: ${r1.archive_id}. Mở Cấu hình thời gian để chuẩn bị lượt mới với cặp lab hiện tại.`
          : `Đã đóng cuộc thi và lưu dữ liệu. Mã bản lưu: ${r1.archive_id}. Hãy tải JSON lưu ngoài máy trước khi dọn dữ liệu.\n• Chơi lại ngay, không dọn VM: bấm "Bắt đầu lại từ tick 0" (giữ đội và token).\n` +
            ((r1.lab || 'round1') === 'round1'
              ? `• Dọn sạch VM rồi chơi lại: sau khi dọn và kiểm tra đủ attacker1–4, chạy trong PowerShell tại workspace:\npython labs/round1/service/recycle.py --archive-id ${r1.archive_id}`
              : '• Dọn sạch VM rồi chơi lại: dựng lại máy các đội bằng playbook của bài, rồi bấm "Bắt đầu lại từ tick 0".');
      } else maintenance.textContent = '';

      // Ô tình trạng
      status.hidden = !r1.configured && !['archived', 'recreating'].includes(r1.phase);
      slotCell.hidden = !r1.slot;
      slotVal.textContent = r1.slot ? 'Round ' + r1.slot : '—';
      labVal.textContent = data.labs?.[r1.lab] || r1.lab || 'Round 1';
      phaseVal.textContent = PHASES[r1.phase] || r1.phase || '—';
      const total = data.ticks_per_round || 0;
      tickVal.textContent = total ? `${Math.max(0, tick ?? 0)} / ${total}` : String(tick ?? '—');
      barFill.style.width = total ? Math.min(100, Math.max(0, (tick || 0) / total * 100)) + '%' : '0';

      if (r1.configured) {
        reset.hidden = true;
        if (r1.phase === 'finished') { start.hidden = true; if (!data.running) setPill('Đã kết thúc', 'done'); }
        if (r1.phase === 'preview' && data.running) setPill('Đang xem đề', 'run');
      }
      if (r1.phase === 'archived') {
        start.hidden = stop.hidden = reset.hidden = true;
        // Đã lưu hồ sơ: cho phép chuyển sang lab khác, dữ liệu lượt cũ được xóa khỏi bảng thi.
        showPrepare(lab => !slotMode && lab !== (r1.lab || 'round1'));
        setPill('Đã đóng · dữ liệu đã lưu', 'done');
      }
      if (r1.phase === 'recreating') {
        start.hidden = stop.hidden = reset.hidden = roundPicker.hidden = next.hidden = archive.hidden = restart.hidden = true;
        showPrepare();
        download.hidden = false;
        setPill('Đang tái tạo', 'pause');
        maintenance.textContent = 'Đang hoàn tất tái tạo; chạy lại script cùng archive ID nếu cần.';
      }
      syncGroups();
    } catch (err) {
      renderTiming({});
      setPill('Không kết nối được bộ điều khiển', 'bad');
      hideAll(); status.hidden = true; syncGroups();
    }
  }
  async function post(url, body) {
    const res = await fetch(url, {method:'POST',credentials:'same-origin',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || 'HTTP ' + res.status);
    return data;
  }
  async function updateSlots(body) {
    if (busy) return;
    busy = true; showFlash('');
    slotButtons.forEach(button => { button.disabled = true; });
    saveSlots.disabled = true;
    try {
      await post('/api/admin/round-control/slots/', body);
    } catch (err) { showFlash(err.message); }
    finally { busy = false; saveSlots.disabled = false; await refresh(); }
  }
  slotConfig.addEventListener('submit', event => {
    event.preventDefault();
    const [first, second] = labSelects.map(select => select.value);
    if (first === second) {
      showFlash('Chọn hai lab khác nhau.');
      return;
    }
    if (!download.hidden && !confirm('Dùng cặp lab này cho lượt mới? Kết quả cũ vẫn còn trong bản lưu dữ liệu cuộc thi.')) return;
    updateSlots({labs: {'1': first, '2': second}});
  });
  slotButtons.forEach((button, index) => {
    button.addEventListener('click', () => updateSlots({slot: index + 1}));
  });
  endCompetition.addEventListener('click', async () => {
    if (busy || !confirm('Kết thúc cuộc thi? ForcAD sẽ dừng chấm, lưu hồ sơ, dọn cờ trên VM và đưa Round 1 về tick 0.')) return;
    busy = true;
    endCompetition.disabled = true;
    showFlash('');
    try {
      if (!stop.hidden) {
        await post('/api/admin/round-control/', {running:false});
        showFlash('Đang chờ checker hoàn tất trước khi dọn cờ…');
        await new Promise(resolve => setTimeout(resolve, 46000));
      }
      const result = await post('/api/admin/round1/restart/', {confirm:'END COMPETITION'});
      lastArchive = result.archive_id;
      try { localStorage.setItem('rc-last-archive', lastArchive); } catch (_) {}
      showFlash('Đã lưu hồ sơ, dọn cờ và đưa Round 1 về tick 0.');
    } catch (err) { showFlash('Chưa kết thúc được: ' + err.message); }
    finally { busy = false; endCompetition.disabled = false; await refresh(); }
  });
  restart.addEventListener('click', async () => {
    const question = slotMode
      ? 'Bắt đầu lại từ tick 0?\n\n• Lưu dữ liệu lượt thi hiện tại, đưa cả hai vòng về tick 0 (giữ đội, token và lab đã chọn).\n• Sau đó TỰ MỞ Round 1: 1 phút xem đề rồi tick 1. Nhớ bật collector trước.\n• Cần dừng ít nhất 45 giây trước.'
      : round1Mode
      ? `Bắt đầu lại ${labVal.textContent} từ tick 0?\n\n• Dữ liệu lượt thi hiện tại được lưu vào PostgreSQL trước (nếu đã đóng và lưu thì dùng lại bản lưu đó; tải lại được).\n• Xóa flag, điểm, lịch sử checker; giữ đội, token đội và task.\n• KHÔNG dọn dữ liệu trên VM đội (bản vá của đội vẫn còn). Muốn dọn VM: dùng "Đóng và lưu dữ liệu cuộc thi" rồi dựng lại máy đội.\n• Cần dừng ít nhất 45 giây trước.`
      : 'Reset tick và điểm về 0 rồi bắt đầu lại? Cần dừng ít nhất 30 giây trước.';
    if (!confirm(question)) return;
    busy = true; restart.disabled = true; showFlash('');
    try {
      if (round1Mode) {
        const data = await post('/api/admin/round1/restart/', {confirm:'RESTART ROUND1'});
        lastArchive = data.archive_id || '';
        try { localStorage.setItem('rc-last-archive', lastArchive); } catch (_) {}
      } else {
        await post('/api/admin/round-control/reset/', {confirm:'RESET'});
      }
      // Một bài: bật chạy. Hai vòng: đặt lại chỉ đưa về "Sẵn sàng", nên mở luôn Round 1 (trước đây phải tự bấm thẻ Round 1).
      if (slotMode) await post('/api/admin/round-control/slots/', {slot: 1});
      else await post('/api/admin/round-control/', {running:true});
      location.reload();
    } catch (err) { showFlash('Không bắt đầu lại được: ' + err.message); }
    finally { busy = false; restart.disabled = false; await refresh(); }
  });
  async function setRunning(running) {
    busy = true; start.disabled = stop.disabled = true; showFlash('');
    try {
      await post('/api/admin/round-control/', {running});
    } catch (err) { showFlash('Không đổi được trạng thái round: ' + err.message); }
    finally { busy = false; start.disabled = stop.disabled = false; await refresh(); }
  }
  start.addEventListener('click', () => slotMode ? updateSlots({slot: 1}) : setRunning(true));
  stop.addEventListener('click', () => setRunning(false));
  async function prepareLab(button, lab, question) {
    if (!confirm(question)) return;
    busy = true; button.disabled = true; showFlash('');
    try {
      await post('/api/admin/round1/prepare/', {confirm:'PREPARE ROUND1',lab});
      location.reload();
    } catch (err) { showFlash(err.message); }
    finally { busy = false; button.disabled = false; }
  }
  next.addEventListener('click', () => nextLab && prepareLab(next, nextLab, `Chuyển sang ${next.textContent.replace('Chuyển sang ', '')} và giữ điểm vòng trước? Sau khi chuyển, bấm Bắt đầu xem đề.`));
  archive.addEventListener('click', async () => {
    if (!confirm('Đóng cuộc thi và lưu dữ liệu đội, bài, cờ, điểm, SLA cùng nhật ký đã ghi vào PostgreSQL?')) return;
    busy = true; archive.disabled = true; showFlash('');
    try {
      await post('/api/admin/round1/archive/', {confirm:'ARCHIVE ROUND1'});
      location.reload();
    } catch (err) { showFlash('Không đóng được cuộc thi: ' + err.message); }
    finally { busy = false; archive.disabled = false; await refresh(); }
  });
  reset.addEventListener('click', async () => {
    if (!confirm('Reset về tick 0, điểm của các đội về 0 và xóa lịch sử kiểm tra ForcAD? Hãy dừng và chờ ít nhất 30 giây trước khi reset.')) return;
    busy = true; reset.disabled = true; showFlash('');
    try {
      await post('/api/admin/round-control/reset/', {confirm:'RESET'});
      alert('Đã reset tick và điểm của các đội về 0.');
      location.reload();
    } catch (err) { showFlash('Không reset được: ' + err.message); }
    finally { busy = false; reset.disabled = false; }
  });
  refresh(); setInterval(refresh, 5000);
})();
