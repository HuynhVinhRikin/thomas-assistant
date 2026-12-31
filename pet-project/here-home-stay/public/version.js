fetch('/api/health').then((r) => r.json()).then((j) => { const e = document.getElementById('ver'); if (e && j.version) e.textContent = 'Phiên bản ' + j.version; }).catch(() => {});
