# Manual de despliegue — wsp-baileys-service

Microservicio standalone de WhatsApp (Node.js + Baileys + Express + Swagger) para el dominio **https://wsp.facfast.com** en el VPS `147.93.118.66` administrado con **Virtualmin**.

Este documento asume:

- El código vive en un repositorio GitHub independiente llamado `wsp-baileys-service`.
- RadarB2B (Laravel) es **otro** repositorio y consume la API por HTTP. No se sube la carpeta `whatsapp-service/` al monolito.
- Una sola instancia de Baileys. Nunca ejecutes PM2 en modo `cluster` ni dos procesos con la misma sesión.

---

## 0. Separación de repositorios

### RadarB2B (monolito)

En la raíz del monolito el `.gitignore` debe incluir:

```gitignore
/whatsapp-service/
/api-whatsapp/
```

En producción Laravel apunta al gateway remoto:

```env
WHATSAPP_DEFAULT_DRIVER=baileys
WHATSAPP_BAILEYS_URL=https://wsp.facfast.com
WHATSAPP_BAILEYS_TOKEN=tu_token_seguro_global_2026
WHATSAPP_CLIENT_ID=radarb2b
WHATSAPP_CLIENT_NAME=RadarB2B
```

### wsp-baileys-service (este microservicio)

En la máquina de desarrollo, dentro de la carpeta del gateway:

```bash
cd whatsapp-service   # o la carpeta clonada wsp-baileys-service

git init -b main
git add .
git commit -m "Initial commit: WhatsApp Baileys gateway with Swagger and client roster."
git branch -M main
git remote add origin https://github.com/TU_USUARIO/wsp-baileys-service.git
git push -u origin main
```

Crea antes el repositorio vacío en GitHub (`wsp-baileys-service`, sin README automático para evitar conflictos en el primer push).

El `.gitignore` del microservicio **no** sube secretos ni la sesión de WhatsApp:

```gitignore
node_modules/
.env
/auth_info_baileys/
/sessions/
/data/
*.log
npm-debug.log*
```

### RadarB2B — primer push

```bash
cd "/ruta/a/RadarB2B"
git init -b main
git add .
git commit -m "Initial commit: RadarB2B monolith consuming remote WhatsApp gateway."
git branch -M main
git remote add origin https://github.com/TU_USUARIO/RadarB2B.git
git push -u origin main
```

Confirma con `git check-ignore -v whatsapp-service` que la carpeta del gateway queda fuera.

---

## Paso 1. Virtual Server en Virtualmin (`wsp.facfast.com`)

1. Entra a Virtualmin: `https://147.93.118.66:10000` (o el hostname del panel).
2. **Create Virtual Server** (o verifica uno existente).
3. Completa:
   - **Domain name:** `wsp.facfast.com`
   - **Administration username:** por ejemplo `wsp` (Virtualmin creará `/home/wsp`).
   - Activa **Website for domain** y **SSH access**.
   - Desactiva bases de datos si este host solo va a proxificar Node.
4. En el DNS de `facfast.com` (el que use el dominio, no necesariamente este VPS):
   - Registro **A**: `wsp` → `147.93.118.66`
   - Espera la propagación (`ping wsp.facfast.com`).
5. SSL Let's Encrypt:
   - En el virtual server: **Server Configuration → SSL Certificate**.
   - Pestaña **Let's Encrypt**.
   - Domains: `wsp.facfast.com` (y `www.wsp.facfast.com` solo si existe el registro).
   - Request Certificate.
   - Marca **Website enabled for SSL**.
6. Proxy hacia Node (puerto 3100). Elige según el webserver del virtual server.

### Apache (Virtualmin clásico)

**Server Configuration → Website Options** o edita el SSL virtual host:

```apache
ProxyPreserveHost On
ProxyRequests Off
RequestHeader set X-Forwarded-Proto "https"
ProxyPass / http://127.0.0.1:3100/
ProxyPassReverse / http://127.0.0.1:3100/
```

Habilita módulos si faltan:

```bash
a2enmod proxy proxy_http headers ssl rewrite
systemctl reload apache2
```

### Nginx (Virtualmin + nginx)

```nginx
location / {
    proxy_pass http://127.0.0.1:3100;
    proxy_http_version 1.1;
    proxy_set_header Host $host;
    proxy_set_header X-Real-IP $remote_addr;
    proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
    proxy_set_header X-Forwarded-Proto $scheme;
    proxy_read_timeout 120s;
}
```

Baileys abre un WebSocket **saliente** hacia WhatsApp; el reverse proxy solo sirve la API HTTP de Express. No hace falta `Upgrade` salvo que más adelante montes un websocket propio.

---

## Paso 2. Acceso SSH y clonado desde GitHub

```bash
ssh root@147.93.118.66
# o, si el virtual server ya existe:
su - wsp
```

Instala Git y Node.js 20 LTS (ejemplo con NodeSource; ajusta si Virtualmin ya ofrece Node):

```bash
apt-get update
apt-get install -y git curl build-essential
curl -fsSL https://deb.nodesource.com/setup_20.x | bash -
apt-get install -y nodejs
node -v   # >= 18
npm -v
```

Clona **fuera** de `public_html` para no mezclar el DocumentRoot de Apache/Nginx con Node:

```bash
mkdir -p /home/wsp/apps
cd /home/wsp/apps
git clone https://github.com/TU_USUARIO/wsp-baileys-service.git
cd wsp-baileys-service
npm ci --omit=dev
```

Si el repo es privado:

```bash
git clone git@github.com:TU_USUARIO/wsp-baileys-service.git
# o un Fine-grained PAT en HTTPS
```

---

## Paso 3. Archivo `.env` de producción

```bash
cp .env.example .env
nano .env
```

Valores mínimos recomendados:

```env
PORT=3100
PUBLIC_BASE_URL=https://wsp.facfast.com
API_SECRET_TOKEN=tu_token_seguro_global_2026
SERVICE_TOKEN=tu_token_seguro_global_2026

DEFAULT_WEBHOOK_URL=https://TU_DOMINIO_RADARB2B/api/webhooks/whatsapp-status
LARAVEL_WEBHOOK_URL=https://TU_DOMINIO_RADARB2B/api/webhooks/whatsapp-status
WEBHOOK_SECRET=otro_secreto_del_webhook
LARAVEL_WEBHOOK_SECRET=otro_secreto_del_webhook

MIN_DELAY_MS=20000
MAX_DELAY_MS=45000
SESSION_DIR=./auth_info_baileys
CLIENTS_DIR=./data
CLIENT_TTL_MS=120000
LOG_LEVEL=info
```

`API_SECRET_TOKEN` debe coincidir con `WHATSAPP_BAILEYS_TOKEN` de Laravel.

Permisos:

```bash
chown -R wsp:wsp /home/wsp/apps/wsp-baileys-service
chmod 600 /home/wsp/apps/wsp-baileys-service/.env
```

---

## Paso 4. PM2 (una sola instancia)

```bash
npm install -g pm2
cd /home/wsp/apps/wsp-baileys-service
pm2 start ecosystem.config.cjs
pm2 save
pm2 startup
```

El `ecosystem.config.cjs` ya fuerza `instances: 1` y `exec_mode: fork`. No lo cambies a cluster: Baileys no comparte sesión entre procesos.

Comandos útiles:

```bash
pm2 status
pm2 logs wsp-facfast
pm2 restart wsp-facfast
```

Comprueba en local del VPS:

```bash
curl -s http://127.0.0.1:3100/health
curl -s -H "Authorization: Bearer tu_token_seguro_global_2026" http://127.0.0.1:3100/status
```

Luego por HTTPS:

- Documentación: https://wsp.facfast.com/docs
- QR: https://wsp.facfast.com/qr?token=tu_token_seguro_global_2026
- Clientes: https://wsp.facfast.com/clients?token=tu_token_seguro_global_2026

Abre WhatsApp en el celular → **Dispositivos vinculados** → escanea el QR. La carpeta `auth_info_baileys/` persistirá la sesión entre reinicios de PM2.

---

## Paso 5. Firewall y puertos

El 3100 **no** debe estar abierto a Internet. Solo `127.0.0.1`.

```bash
# Ejemplo UFW: HTTPS y panel Virtualmin; no el 3100 público
ufw allow 22
ufw allow 80
ufw allow 443
ufw allow 10000
ufw deny 3100
ufw status
```

WhatsApp (Baileys) necesita salida HTTPS/WSS. No bloquees el tráfico saliente del usuario `wsp`.

---

## Paso 6. Consumidores de la API y bitácora de conexión

Cualquier sistema (Laravel, Node, Python, Go, etc.) debe autenticarse y **identificarse**:

```http
Authorization: Bearer tu_token_seguro_global_2026
X-Client-Id: radarb2b
X-Client-Name: RadarB2B
```

| Endpoint | Qué hace |
|---|---|
| `GET /api/v1/clients` | Cuántos y cuáles servicios están online |
| `GET /api/v1/clients/logs` | Bitácora: cuándo conectó / desconectó cada uno |
| `POST /api/v1/clients/register` | Heartbeat explícito (`client_id`, `name`) |
| `POST /api/v1/clients/unregister` | Marca desconexión inmediata |
| `GET /clients?token=...` | Dashboard HTML (auto-recarga) |

Un cliente se considera **conectado** si envió tráfico con `X-Client-Id` en los últimos `CLIENT_TTL_MS` (120 s por defecto). Si deja de llamar, el gateway registra `disconnected` con motivo `timeout`.

Ejemplo de registro:

```bash
curl -X POST https://wsp.facfast.com/api/v1/clients/register \
  -H "Authorization: Bearer tu_token_seguro_global_2026" \
  -H "Content-Type: application/json" \
  -d '{"client_id":"radarb2b","name":"RadarB2B","metadata":{"env":"production"}}'
```

Envío de mensaje (agnóstico al lenguaje):

```bash
curl -X POST https://wsp.facfast.com/api/v1/messages/send \
  -H "Authorization: Bearer tu_token_seguro_global_2026" \
  -H "X-Client-Id: radarb2b" \
  -H "X-Client-Name: RadarB2B" \
  -H "Content-Type: application/json" \
  -d '{"to":"51910556473","message":"Hola","custom_id":"pedido-1","webhook_url":"https://tuapp.com/hooks/wa"}'
```

---

## Paso 7. Actualizar el servicio

```bash
su - wsp
cd /home/wsp/apps/wsp-baileys-service
git pull
npm ci --omit=dev
pm2 restart wsp-facfast
```

No borres `auth_info_baileys/` ni `data/` en un deploy: ahí están la sesión de WhatsApp y la bitácora de clientes.

---

## Paso 8. Checklist de go-live

- [ ] DNS `wsp.facfast.com` → `147.93.118.66`
- [ ] Let's Encrypt válido (candado en el navegador)
- [ ] Proxy Virtualmin → `127.0.0.1:3100`
- [ ] Puerto 3100 cerrado al público
- [ ] PM2 en `fork`, 1 instancia, `pm2 save`
- [ ] QR escaneado y `GET /status` con `"connected": true`
- [ ] Laravel con `WHATSAPP_BAILEYS_URL=https://wsp.facfast.com` y el mismo token
- [ ] RadarB2B aparece en `/clients` como conectado
- [ ] Un mensaje de prueba sale de la cola (20–45 s de delay anti-ban)

---

## Troubleshooting

| Síntoma | Qué revisar |
|---|---|
| 502 Bad Gateway | `pm2 status`; Node no está en 3100 |
| QR no carga | Token en query; proxy no recorta `/qr` |
| 401 en `/status` | `API_SECRET_TOKEN` distinto al Bearer de Laravel |
| Sesión se pierde al reiniciar | `SESSION_DIR` no persistido o dos procesos Baileys a la vez |
| Laravel no aparece en `/clients` | Faltan headers `X-Client-Id` / `X-Client-Name` |
| Let's Encrypt falla | El A record aún no apunta a este VPS o el puerto 80 está cerrado |
