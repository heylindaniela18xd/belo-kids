# Panel local de consulta de Belo

Este arranque permite consultar dos cuentas adultas de prueba. No crea un pago
real desde Kids, no convierte ARS a COP y no contiene rutas para enviar dinero.
Las billeteras Kids de este proceso siguen siendo datos de demostración.

## Arranque

`backend/.env.demo-real` es privado y está excluido de Git. Solo admite localhost.
Incluye `APP_ENV=local`, `HOST=127.0.0.1`, un puerto local, Belo/Pombo simulados
para el recorrido Kids y `BELO_DEMO_BALANCES_ENABLED=true` para el panel externo.
Las variables de ejemplo están en `backend/.env.example`. Nunca publicar valores
de cuentas, tokens o límites particulares en el ejemplo versionado.

```sh
npm run demo:belo:balances
```

La consola muestra el enlace local con `?belo_demo=1`. Solo ese enlace agrega el
panel exterior, separado de Padre/Niño y de los ejemplos por edad. Cambiar de
vista conserva el parámetro. El panel permanece junto al teléfono en escritorio.

## Conexiones

Cada cuenta usa su propio callback OAuth y archivo privado fuera del repositorio.
Los botones «Conectar origen»/«Conectar tienda» inician la autorización de consulta,
y «Continuar en Belo» abre el sitio de Belo. PKCE y state los controla el SDK;
los tokens se guardan con permisos0600. Renovación y reutilización dependen de
la autorización vigente de Belo; no se promete una sesión irrevocable.

Ambas conexiones solo solicitan `account:read offline_access`. El panel usa
exclusivamente `belo_get_balances`; no permite cotizar ni confirmar transferencias.
No guarda el secreto en el navegador ni lo incluye en respuestas o logs.

Los belotags son los configurados por el titular. La conexión no verifica aún
la identidad del belotag a partir del perfil de Belo: la respuesta lo declara
`identity_verified=false`, y la pantalla pide comprobar el titular autorizado.
No se habilita ejecución basándose en esa asociación no verificada.

Consulta cada15s mientras la pestaña está visible; caché backend10s y una sola
lectura concurrente por cuenta. Una respuesta fallida limpia el saldo en vez de
presentarlo como vigente. Sin conexión se muestra «—», nunca saldo ficticio.

El operador del panel usa la sesión local del titular (`x-actor-id`), separada de
la vista infantil; cotutor/hijo no pueden leer estas rutas. No es autenticación
para despliegue público: este modo exige escuchar solo en127.0.0.1. Se rechazan
orígenes web cruzados y las conexiones exigen cabecera propia contra CSRF.

## Presupuesto y pagos pendientes

Los topes COP se validan como enteros positivos y el límite total no puede ser
inferior al límite por pago. Son configuración visible: no se presenta un saldo
de presupuesto restante ni se afirma un control de gasto ejecutado. La respuesta
siempre indica `execution_enabled=false`; este módulo no reserva ni gasta dinero.

Para ejecutar pagos falta enlazar correctamente solicitudes Kids con una
operación real del titular, verificar las identidades de las cuentas, implementar
el presupuesto persistente (incluidas comisiones y operaciones inciertas), pedir
permiso de operación solo donde corresponda y conservar cotización/aprobaciones/
conciliación. Cualquier cambio de contratos compartidos, reglas, aprobaciones o
libro mayor se presenta antes según las restricciones de BK-43.
