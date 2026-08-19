export function renderQrPage({ connected, qrDataUrl, phoneNumber, status, token, publicBase }) {
    return `<!doctype html>
<html lang="es">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Facfast WhatsApp · Vincular sesión</title>
  <style>
    :root { color-scheme: dark; }
    * { box-sizing: border-box; }
    body {
      margin: 0; min-height: 100vh; font-family: "Segoe UI", Inter, system-ui, sans-serif;
      background: radial-gradient(1200px 500px at 10% -10%, #14532d55, transparent),
                  radial-gradient(900px 400px at 100% 0%, #1e3a8a55, transparent), #0b1220;
      color: #e2e8f0; display: flex; align-items: center; justify-content: center; padding: 24px;
    }
    .card {
      width: min(440px, 100%); background: rgba(15, 23, 42, .88); border: 1px solid #1e293b;
      border-radius: 24px; padding: 28px 24px 22px; text-align: center;
      box-shadow: 0 24px 80px rgba(0,0,0,.45);
    }
    .logo { font-size: 12px; letter-spacing: .18em; text-transform: uppercase; color: #94a3b8; }
    h1 { margin: 8px 0 6px; font-size: 1.35rem; }
    p { color: #94a3b8; font-size: 14px; line-height: 1.5; }
    .qr {
      width: 280px; height: 280px; margin: 18px auto; background: #fff; border-radius: 18px;
      display: flex; align-items: center; justify-content: center; padding: 12px;
    }
    .qr img { width: 100%; height: 100%; object-fit: contain; }
    .ok { color: #34d399; font-weight: 700; font-size: 1.05rem; }
    .pulse {
      display: inline-flex; align-items: center; gap: 8px; border-radius: 999px;
      padding: 6px 12px; background: #064e3b; color: #6ee7b7; font-size: 12px; font-weight: 600;
    }
    .pulse i { width: 8px; height: 8px; border-radius: 99px; background: #34d399; box-shadow: 0 0 0 0 #34d399aa; animation: ping 1.6s infinite; }
    @keyframes ping { 70% { box-shadow: 0 0 0 8px transparent; } }
    ol { text-align: left; color: #cbd5e1; font-size: 13px; line-height: 1.7; padding-left: 18px; }
    .gate input {
      width: 100%; border: 1px solid #334155; background: #0f172a; color: #e2e8f0;
      border-radius: 12px; padding: 12px 14px; margin: 12px 0 8px;
    }
    .gate button {
      border: 0; border-radius: 12px; padding: 11px 16px; background: #059669; color: white;
      font-weight: 600; cursor: pointer; width: 100%;
    }
    .hint { font-size: 11px; color: #64748b; margin-top: 14px; }
    a { color: #6ee7b7; }
  </style>
</head>
<body>
  <div class="card">
    <div class="logo">WhatsApp Gateway</div>
    <h1>Vincular sesión</h1>
    <div id="view"></div>
    <p class="hint">Docs: <a href="${escapeAttr(publicBase)}/docs">${escapeHtml(publicBase)}/docs</a></p>
  </div>
  <script>
    const TOKEN = ${JSON.stringify(token || '')};
    const BASE = ${JSON.stringify(publicBase || '')};
    const INITIAL = ${JSON.stringify({ connected: Boolean(connected), qrDataUrl: qrDataUrl || null, phoneNumber: phoneNumber || null, status: status || 'disconnected' })};

    function connectedView(phone) {
      return '<div class="pulse" style="margin:12px auto 16px"><i></i> Sesión activa</div>'
        + '<p class="ok">WhatsApp vinculado</p>'
        + '<p>Número: <strong style="color:#f8fafc">' + escapeHtml(phone || 'conectado') + '</strong></p>'
        + '<p>Ya puedes enviar mensajes desde cualquier sistema con el Bearer Token.</p>';
    }

    function qrView(src, state) {
      const image = src
        ? '<div class="qr"><img alt="QR WhatsApp" src="' + src + '" /></div>'
        : '<div class="qr"><p style="color:#0f172a">Generando QR… (' + escapeHtml(state || 'connecting') + ')</p></div>';
      return image + '<ol>'
        + '<li>Abre WhatsApp en tu celular.</li>'
        + '<li>Menú → <strong>Dispositivos vinculados</strong>.</li>'
        + '<li>Toca <strong>Vincular un dispositivo</strong> y escanea este código.</li>'
        + '</ol>';
    }

    function gateView() {
      return '<form class="gate" method="get" action="' + BASE + '/qr">'
        + '<p>Ingresa el <strong>API_SECRET_TOKEN</strong> para ver el QR de forma segura.</p>'
        + '<input name="token" type="password" placeholder="API_SECRET_TOKEN" required />'
        + '<button type="submit">Mostrar QR</button></form>';
    }

    function escapeHtml(value) {
      return String(value || '').replace(/[&<>"]/g, (ch) => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[ch]));
    }

    function render(data) {
      const view = document.getElementById('view');
      if (!TOKEN) { view.innerHTML = gateView(); return; }
      if (data.connected) { view.innerHTML = connectedView(data.phoneNumber || data.phone_number); return; }
      view.innerHTML = qrView(data.qrDataUrl, data.status);
    }

    async function refresh() {
      if (!TOKEN) return;
      try {
        const headers = { Authorization: 'Bearer ' + TOKEN, Accept: 'application/json' };
        const statusRes = await fetch(BASE + '/status', { headers });
        if (!statusRes.ok) return;
        const status = await statusRes.json();
        if (status.connected) {
          render({ connected: true, phoneNumber: status.phone_number, status: status.status });
          return;
        }
        const qrRes = await fetch(BASE + '/qr?format=json&token=' + encodeURIComponent(TOKEN), { headers });
        const qr = await qrRes.json();
        render({ connected: false, qrDataUrl: qr.qrDataUrl, status: qr.status || status.status });
      } catch (e) {}
    }

    render(INITIAL);
    if (TOKEN) setInterval(refresh, 3000);
  </script>
</body>
</html>`;
}

function escapeHtml(value) {
    return String(value || '')
        .replaceAll('&', '&amp;')
        .replaceAll('<', '&lt;')
        .replaceAll('>', '&gt;')
        .replaceAll('"', '&quot;');
}

function escapeAttr(value) {
    return escapeHtml(value);
}
