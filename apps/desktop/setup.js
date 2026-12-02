const el=id=>document.getElementById(id);
async function refresh(){const {progress,ready}=await window.services.call('status');el('status').textContent=progress;for(const id of ['desktop','browser'])el(id).disabled=!ready;}
for(const id of ['start','logs','desktop','browser'])el(id).onclick=async()=>{
  el(id).disabled=true;
  try{await window.services.call(id);}catch(error){el('status').textContent=error.message;}
  finally{el(id).disabled=false;await refresh();}
};
refresh();setInterval(refresh,800);
