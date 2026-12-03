import {closeSheet} from './dialog-motion.mjs';

export function confirmBatchRemoval({scopeName, count, isFavorites = false, icon}) {
  if (!Number.isSafeInteger(count) || count < 1 || document.querySelector('.batch-confirm[open]')) {
    return Promise.resolve(false);
  }
  const trigger = document.activeElement;
  const dialog = document.createElement('dialog');
  dialog.className = 'sfp-dialog batch-confirm';
  dialog.setAttribute('aria-labelledby', 'batch-confirm-title');
  dialog.setAttribute('aria-describedby', 'batch-confirm-scope');
  dialog.innerHTML = '<form class="batch-confirm-body">' +
    '<div class="batch-confirm-symbol" aria-hidden="true">' + icon(isFavorites ? 'heart' : 'listminus', 23) + '</div>' +
    '<h2 id="batch-confirm-title"></h2><p id="batch-confirm-scope"></p>' +
    '<div class="batch-confirm-actions"><button class="secondary batch-cancel" type="button" autofocus>取消</button>' +
    '<button class="batch-confirm-submit" type="submit"></button></div></form>';
  const cancel = dialog.querySelector('.batch-cancel');
  dialog.querySelector('h2').textContent = isFavorites ? '取消喜欢这 ' + count + ' 首歌曲？' : '移除这 ' + count + ' 首歌曲？';
  dialog.querySelector('p').textContent = '这些歌曲将从「' + (scopeName || (isFavorites ? '喜欢的音乐' : '当前歌单')) + '」中移除。';
  dialog.querySelector('.batch-confirm-submit').textContent = isFavorites ? '取消喜欢' : '移除歌曲';
  return new Promise(resolve => {
    let confirmed = false, closing = false;
    function finish(value) {
      if (closing) return;
      confirmed = value;
      closing = true;
      void closeSheet(dialog);
    }
    cancel.addEventListener('click', () => finish(false));
    dialog.addEventListener('submit', event => { event.preventDefault(); finish(true); });
    dialog.addEventListener('cancel', event => { event.preventDefault(); finish(false); });
    dialog.addEventListener('keydown', event => event.stopPropagation());
    dialog.addEventListener('click', event => {
      event.stopPropagation();
      if (event.target !== dialog) return;
      const box = dialog.getBoundingClientRect();
      if (event.clientX < box.left || event.clientX > box.right || event.clientY < box.top || event.clientY > box.bottom) finish(false);
    });
    dialog.addEventListener('close', () => {
      dialog.remove();
      if (trigger?.isConnected && !trigger.disabled) trigger.focus({preventScroll: true});
      resolve(confirmed);
    }, {once: true});
    document.body.append(dialog);
    dialog.showModal();
    cancel.focus({preventScroll: true});
  });
}
