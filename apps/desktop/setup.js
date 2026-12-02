const byId = id => document.getElementById(id);

async function refresh() {
  const {progress, ready, busy, downloading} = await window.services.call('status');
  byId('status').textContent = progress;
  byId('pause').hidden = !downloading;
  byId('pause').disabled = !downloading;
  for (const id of ['desktop', 'browser']) byId(id).disabled = !ready;
  for (const id of ['start', 'existing']) byId(id).disabled = busy;
}

for (const action of ['start', 'existing', 'pause', 'logs', 'desktop', 'browser']) {
  byId(action).onclick = async () => {
    byId(action).disabled = true;
    try {
      await window.services.call(action);
      await refresh();
    } catch (error) {
      byId('status').textContent = error.message;
    } finally {
      if (action === 'logs') byId(action).disabled = false;
    }
  };
}
refresh();
setInterval(refresh, 800);
