// Keep the backdrop and focus trap active for the sheet's short exit transition.
const closing = new WeakMap();

export function closeSheet(dialog) {
  if (!dialog.open) return Promise.resolve();
  if (closing.has(dialog)) return closing.get(dialog);
  dialog.inert = true;
  dialog.dataset.dismissing = '';
  const transitions = dialog.getAnimations().filter(animation =>
    animation.transitionProperty === 'opacity' || animation.transitionProperty === 'transform');
  const done = Promise.allSettled(transitions.map(a => a.finished)).then(() => {
    dialog.close();
    dialog.inert = false;
    delete dialog.dataset.dismissing;
    closing.delete(dialog);
  });
  closing.set(dialog, done);
  return done;
}
