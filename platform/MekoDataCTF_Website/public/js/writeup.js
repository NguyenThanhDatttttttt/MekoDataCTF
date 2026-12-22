// Nộp writeup (tệp nén) bằng fetch FormData + header X-CSRF-Token, và xóa bài của chính đội.
// Tách khỏi HTML để hợp Content-Security-Policy (script chỉ từ 'self', không inline).
(function () {
  'use strict';
  var form = document.getElementById('writeup-form');
  if (!form) return;
  var fileInput = document.getElementById('writeup-file');
  var statusEl = document.getElementById('writeup-status');
  var listBody = document.querySelector('#writeup-list tbody');
  var csrf = form.getAttribute('data-csrf');
  var maxMb = parseInt(form.getAttribute('data-max'), 10) || 0;

  function msg(key) {
    return form.getAttribute('data-msg-' + key) || '';
  }
  function setStatus(text, isError) {
    statusEl.textContent = text;
    statusEl.classList.toggle('is-error', !!isError);
    statusEl.classList.toggle('is-ok', !isError && !!text);
  }
  function fmtSize(bytes) {
    return bytes / 1024 / 1024 < 1
      ? Math.max(1, Math.round(bytes / 1024)) + ' KB'
      : (bytes / 1024 / 1024).toFixed(2) + ' MB';
  }
  function removeEmptyRow() {
    var empty = listBody.querySelector('tr[data-empty]');
    if (empty) empty.remove();
  }

  function addRow(w) {
    removeEmptyRow();
    var tr = document.createElement('tr');
    tr.setAttribute('data-id', w.id);
    var at = (w.at || '') + ' UTC';
    tr.innerHTML =
      '<td><span class="badge badge-ok"></span> <span class="wr-name"></span></td>' +
      '<td class="mono wr-size"></td>' +
      '<td class="mono wr-at"></td>' +
      '<td class="right"></td>';
    tr.querySelector('.badge').textContent = w.kind;
    tr.querySelector('.wr-name').textContent = w.name;
    tr.querySelector('.wr-size').textContent = fmtSize(w.size);
    tr.querySelector('.wr-at').textContent = at;
    var btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'btn btn-danger btn-sm';
    btn.setAttribute('data-writeup-delete', w.id);
    btn.textContent = form.getAttribute('data-msg-delete') || 'Xóa';
    tr.querySelector('td.right').appendChild(btn);
    listBody.insertBefore(tr, listBody.firstChild);
  }

  form.addEventListener('submit', function (e) {
    e.preventDefault();
    var file = fileInput.files && fileInput.files[0];
    if (!file) {
      setStatus(msg('pick'), true);
      return;
    }
    if (maxMb && file.size > maxMb * 1024 * 1024) {
      setStatus(msg('toolarge'), true);
      return;
    }
    var fd = new FormData();
    fd.append('writeup', file, file.name);
    setStatus(msg('uploading'), false);
    var submitBtn = form.querySelector('button[type="submit"]');
    if (submitBtn) submitBtn.disabled = true;
    fetch('/team/writeup', { method: 'POST', headers: { 'X-CSRF-Token': csrf }, body: fd })
      .then(function (r) {
        return r.json().then(function (data) {
          return { ok: r.ok, data: data };
        });
      })
      .then(function (res) {
        if (res.ok && res.data && res.data.ok) {
          addRow(res.data.writeup);
          form.reset();
          setStatus(msg('ok'), false);
        } else {
          setStatus((res.data && res.data.error) || msg('pick'), true);
        }
      })
      .catch(function () {
        setStatus(form.getAttribute('data-msg-neterr') || 'Lỗi mạng.', true);
      })
      .finally(function () {
        if (submitBtn) submitBtn.disabled = false;
      });
  });

  listBody.addEventListener('click', function (e) {
    var btn = e.target.closest('[data-writeup-delete]');
    if (!btn) return;
    var id = btn.getAttribute('data-writeup-delete');
    var confirmMsg = btn.getAttribute('data-confirm');
    if (confirmMsg && !window.confirm(confirmMsg)) return;
    btn.disabled = true;
    fetch('/team/writeup/' + id + '/delete', { method: 'POST', headers: { 'X-CSRF-Token': csrf } })
      .then(function (r) {
        if (r.ok) {
          var row = listBody.querySelector('tr[data-id="' + id + '"]');
          if (row) row.remove();
          if (!listBody.querySelector('tr[data-id]')) {
            var tr = document.createElement('tr');
            tr.setAttribute('data-empty', '');
            tr.innerHTML = '<td colspan="4" class="muted"></td>';
            tr.querySelector('td').textContent = form.getAttribute('data-msg-empty') || '';
            listBody.appendChild(tr);
          }
        } else {
          btn.disabled = false;
        }
      })
      .catch(function () {
        btn.disabled = false;
      });
  });
})();
