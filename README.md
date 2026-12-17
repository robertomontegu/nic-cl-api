# nic-cl-api

Consulta disponibilidad y precio, registra dominios **.cl** y sigue las solicitudes
desde tu propio backend. El servicio usa la [API REST de Openprovider](https://developer.openprovider.com/es/),
un [registrador acreditado para .CL](https://registry.nic.cl/es/lista-de-registrars/).
Es un proyecto independiente bajo [licencia MIT](LICENSE).

**Empieza en modo local sin cuenta ni cobros.** Las inscripciones reales se pagan
a Openprovider con el saldo de tu cuenta. No necesitas credenciales EPP ni una
sesión de clientes.nic.cl. El proyecto no está afiliado a NIC Chile ni a Openprovider.

## Probar con Docker

Necesitas Git, Docker Compose, una terminal compatible con `sh`, OpenSSL y curl.

```sh
git clone https://github.com/robertomontegu/nic-cl-api.git
cd nic-cl-api
sh scripts/init-env.sh
docker compose up -d --build --wait
API_KEY=$(sed -n 's/^API_KEY=//p' .env)
BASE=http://127.0.0.1:3000
curl -fsS "$BASE/health"
```

El script genera una clave aleatoria en `.env` y conserva cualquier archivo
existente. Para cambiar el puerto en Docker, edita `HOST_PORT` en `.env`,
vuelve a ejecutar Compose y ajusta `BASE`.

### 1. Consultar un dominio

```sh
curl -sS "$BASE/v1/domains/check" \
  -H "Authorization: Bearer $API_KEY" \
  -H 'Content-Type: application/json' \
  -d '{"domain":"mi-ejemplo.cl","years":1}'
```

En `mock`, la disponibilidad es local. `nic.cl` siempre figura ocupado y el
precio ficticio es US$1 por año. El resto de los dominios aparece libre hasta
que lo registras en la simulación.

### 2. Simular una inscripción

```sh
curl -i "$BASE/v1/domains" \
  -H "Authorization: Bearer $API_KEY" \
  -H 'Idempotency-Key: pedido-0001' \
  -H 'Content-Type: application/json' \
  -d '{
    "domain":"mi-ejemplo.cl",
    "years":1,
    "ownerHandle":"XX000001-CL",
    "nameservers":["ns1.example.org","ns2.example.org"]
  }'
```

La primera llamada devuelve HTTP 201, `status: simulated` y un `id`. Repetir el
pedido con la misma clave y el mismo contenido devuelve el registro existente.
El ejemplo no autoriza compras reales.

### 3. Consultar el resultado

```sh
ID='reemplaza-por-el-id-recibido'
curl -sS "$BASE/v1/registrations/$ID" -H "Authorization: Bearer $API_KEY"
curl -sS -X POST "$BASE/v1/registrations/$ID/refresh" -H "Authorization: Bearer $API_KEY"
```

`GET` lee el estado local. `refresh` consulta al proveedor cuando el estado es
`pending` o `unknown`. Puedes importar [el contrato OpenAPI 3.1](http://127.0.0.1:3000/openapi.json)
desde la instancia local. Para detenerla conservando el historial, ejecuta
`docker compose down`.

## Conectar Openprovider

| `MODE` | Cuenta | Resultado |
| --- | --- | --- |
| `mock` | Ninguna | Solo guarda la simulación local |
| `sandbox` | [Cuenta de pruebas](https://cp.sandbox.openprovider.nl/signup) | Prueba la integración sin compras reales |
| `production` | [Cuenta real](https://cp.openprovider.eu/signup) | Consulta precios reales. Las compras empiezan deshabilitadas |

1. [Activa el acceso a la API](https://developer.openprovider.com/es/get-started.html)
   para un contacto dedicado de tu cuenta. Revisa los contratos aplicables.
   El [sandbox](https://openprovider.help/books/api-integrations/page/sandbox-testing-environment)
   usa credenciales separadas y puede no incluir todas las extensiones.
2. Crea o identifica al titular en **Clientes** de Openprovider. Usa su identificador
   de cliente en `ownerHandle`. Si omites `adminHandle`, `techHandle` o `billingHandle`,
   se usará el del titular para esos contactos. Confirma los datos y la autorización
   del titular antes de registrar.
3. Edita `.env` y define `MODE`, `OPENPROVIDER_USERNAME` y `OPENPROVIDER_PASSWORD`.
   Si la contraseña contiene `$` o `#`, usa comillas simples en el archivo.
   Ejecuta `docker compose up -d --wait` después de cada cambio.
4. Consulta `/v1/domains/check` con el nombre y el plazo exactos. El campo
   `price` muestra la cotización del proveedor en la moneda de la cuenta.
   Verifica `mode`, `available` y `premium`. La consulta no reserva el nombre.

### Autorizar una compra real

Solo en `production`, habilita `ENABLE_PURCHASES=true` en el servidor y
recrea el contenedor cuando estés listo para operar. Reemplaza el titular y
los DNS del ejemplo por valores reales. Incluye `"confirmPurchase": true` y
copia el objeto `price` obtenido en la consulta a `expectedPrice` dentro del
JSON del pedido. Usa una clave de idempotencia por orden de negocio.

El servicio vuelve a cotizar antes de enviar. Si cambia el monto o la moneda,
responde `409 price_changed`. Rechaza dominios premium y pide al proveedor
desactivar la renovación automática. **La cotización no congela el precio**.
La [operación de alta](https://openprovider.help/books/api-integrations/page/13-domains-api-how-to-create-a-domain)
no ofrece un límite atómico para dominios estándar. Controla el saldo y programa
las renovaciones por separado.

## Contrato y reintentos

Acepta nombres completos como `niñez.cl` y devuelve ese nombre en `domain`
y `xn--niez-hqa.cl` en `asciiDomain`. Usa `domain` en cada solicitud. Se aplican
la [sintaxis de NIC Chile](https://www.nic.cl/normativa/CL-sintaxis-IDN.html)
y los [requisitos de Openprovider](https://openprovider.help/books/domains/page/cl).
Se admiten entre 2 y 63 caracteres en la etiqueta, hasta 63 en su codificación
ASCII, de 1 a 10 años y de 2 a 13 nombres DNS distintos en formato ASCII.

| Respuesta al crear | Qué hacer |
| --- | --- |
| 201 `registered` o `simulated` | Guarda el `id`. Solo `registered` en `production` corresponde a un alta real. |
| 200 | Se recuperó una operación completada con la misma clave. |
| 202 `pending` o `unknown` | Consulta `refresh` con el mismo identificador. Un timeout puede haber ocurrido después del cobro. |
| 400, 401 o 403 | Revisa campos, autenticación y permisos de compra. |
| 409 | Revisa disponibilidad, precio, clave o registro previo. |
| 422 `rejected` | Corrige el rechazo explícito y usa una nueva clave para una nueva orden. |
| 502 | Falló la consulta al proveedor. Reintenta con la misma clave. |

Ante una desconexión, repite el mismo cuerpo y la misma `Idempotency-Key`
(8 a 128 letras ASCII, números, puntos, guiones, guiones bajos o dos puntos).
Para conciliar un resultado incierto se busca el dominio y su identificador de
proveedor o el comentario exacto `nic-cl-api:<id>`. Si sigue incierto, verifica
el pedido en el panel antes de cualquier intervención. No borres el historial.

## Operación y desarrollo

- Usa una instancia y un volumen persistente por cuenta. SQLite conserva las
  operaciones y bloquea otro pedido para el mismo nombre mientras la orden siga
  abierta o registrada. Reutilizar un nombre vencido requiere revisión manual.
- El puerto de Compose se publica en loopback. Mantén la clave en el backend.
  Si das acceso remoto, usa TLS, controles de acceso y límites de tráfico. Evita
  registrar cabeceras, cuerpos, contraseñas o identificadores de clientes.
- Con Node.js 24.12 o superior puedes ejecutar `sh scripts/init-env.sh`,
  `npm ci --ignore-scripts` y `npm start`. El proceso usa `HOST` y `PORT`
  (por defecto `127.0.0.1` y `3000`), y `DATABASE_PATH` (por defecto
  `data/domains.sqlite`). Docker usa un volumen independiente.
- Para contribuir, ejecuta `npm run typecheck`, `npm test` y `npm run coverage`.
  Con Compose en `mock` puedes probar el ciclo por HTTP con
  `node --env-file=.env scripts/smoke.mjs`.
- Las pruebas automatizadas usan respuestas controladas. Falta validar
  con credenciales de Openprovider la cobertura de .cl en sandbox, los IDN y
  una inscripción pagada. Consulta [el contrato funcional](docs/specs/domains/registration.md),
  [el adaptador](docs/specs/domains/openprovider.md) y [la decisión de arquitectura](docs/adrs/001-registration.md).
