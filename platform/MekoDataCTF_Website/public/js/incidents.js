(() => {
  document.querySelectorAll('.incident-quick-status select[name="status"]').forEach(select => {
    select.addEventListener('change', () => {
      if (select.value && select.form.reportValidity()) select.form.requestSubmit();
    });
  });
  document.querySelectorAll('.evidence-picker').forEach(picker => {
    if (typeof DataTransfer !== 'function') return;
    const zone = picker.querySelector('.evidence-drop');
    const input = zone.querySelector('input');
    const list = picker.querySelector('ul');
    const error = picker.querySelector('[role=alert]');
    let selected = Array.from(input.files);

    function render() {
      const transfer = new DataTransfer();
      list.replaceChildren();
      selected.forEach((file, index) => {
        transfer.items.add(file);
        const item = document.createElement('li');
        const name = document.createElement('span');
        name.textContent = file.name;
        const size = document.createElement('small');
        size.textContent = Math.ceil(file.size / 1024) + ' KB';
        const remove = document.createElement('button');
        remove.type = 'button';
        remove.textContent = '×';
        remove.setAttribute('aria-label', picker.dataset.remove + ' ' + file.name);
        remove.addEventListener('click', () => {
          selected.splice(index, 1);
          error.textContent = '';
          render();
          (list.children[index]?.querySelector('button') || input).focus();
        });
        item.append(name, size, remove);
        list.append(item);
      });
      input.files = transfer.files;
    }
    function add(files) {
      error.textContent = '';
      const additions = Array.from(files);
      if (selected.length + additions.length > Number(picker.dataset.limit)) {
        error.textContent = picker.dataset.limitError;
      } else if (additions.some(file => !file.size || file.size > 2 * 1024 * 1024 || !/\.(png|jpe?g|pdf|txt|log)$/i.test(file.name))) {
        error.textContent = picker.dataset.fileError;
      } else {
        selected.push(...additions);
      }
      render();
    }
    picker.classList.add('enhanced');
    input.addEventListener('change', () => add(input.files));
    zone.addEventListener('dragover', event => {
      if (!event.dataTransfer.types.includes('Files')) return;
      event.preventDefault();
      event.dataTransfer.dropEffect = 'copy';
      zone.classList.add('drag-over');
    });
    zone.addEventListener('dragleave', event => {
      if (!zone.contains(event.relatedTarget)) zone.classList.remove('drag-over');
    });
    zone.addEventListener('drop', event => {
      event.preventDefault();
      zone.classList.remove('drag-over');
      add(event.dataTransfer.files);
    });
  });
  document.querySelectorAll('.incident-upload').forEach(form=>form.addEventListener('submit',async event=>{
    event.preventDefault();
    const button=form.querySelector('[type=submit]'),error=form.querySelector('.upload-result');
    const file=form.querySelector('input[type=file]').files[0];
    if(!file)return;
    if(file.size>2*1024*1024){error.textContent=form.dataset.error+' (2 MB)';return;}
    button.disabled=true;error.textContent='';
    try {
      const response=await fetch(form.action,{method:'POST',headers:{'X-CSRF-Token':form.dataset.csrf},body:new FormData(form),credentials:'same-origin'});
      const data=await response.json();
      if(!response.ok)throw Error(data.error||form.dataset.error);
      location.reload();
    } catch(e){error.textContent=e.message||form.dataset.error;button.disabled=false;}
  }));
  if(document.querySelector('[data-incident-count]')) {
    const refresh=async()=>{
      if(document.hidden)return;
      try {
        const response=await fetch('/admin/incidents/summary',{credentials:'same-origin',cache:'no-store'});
        if(!response.ok||!response.headers.get('content-type')?.includes('application/json'))return;
        const data=await response.json();
        document.querySelectorAll('[data-incident-count]').forEach(node=>{node.textContent=data.newCount;});
      } catch(_) { /* Keep the last successful count. */ }
    };
    refresh();setInterval(refresh,15000);
  }
})();
