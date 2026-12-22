// Additive navigation only; does not touch existing round controls or requests.
(() => {
  function attach() {
    const target = location.pathname.startsWith('/admin') ? document.querySelector('.page-actions') : null;
    if (!target || target.querySelector('[data-tick-details-link]')) return;
    const link = document.createElement('a');
    link.href='/tick-details.html';link.className='btn';link.dataset.tickDetailsLink='';link.textContent='Chi tiết tick';
    target.prepend(link);
  }
  new MutationObserver(attach).observe(document.getElementById('app') || document.body,{childList:true,subtree:true});
  attach();
})();
