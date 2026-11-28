# BK-14 · Mapa previo a la implementación

Formato: HTML/CSS/JS local, abrir index.html. Ubicación hermana de prototypes/kids/ (BK-15).

Recorrido: Familia → Alta → Plantilla → Reglas y umbral → Revisión → Familia → Decisiones → Detalle → Confirmación → Resultado.

- Familia: inicio vacío, alta de hijo y acceso a reglas/decisiones. Caso precargable desde herramientas de demo.
- Alta: nombre/apodo (obligatorio, 1–30 caracteres), edad (entero 6–17), avatar (selección obligatoria con opción inicial), consentimiento del titular obligatorio. Sin documentos del niño.
- Plantilla: corresponde a edad; 6–9 todo pide aprobación y sin tarjeta; 10–13 virtual y umbral; 14–17 virtual y categorías nuevas con permiso. Los importes son propuestas de demo, no valores definidos por la especificación.
- Reglas: umbral, límite semanal, ahorro, categorías con permiso, horario nocturno fijo y prohibiciones inalterables. Vista previa con pase de $45.000 y antes/después del umbral. Cambios solo se aplican al guardar; cancelar los descarta.
- Revisión: resumen explícito antes de crear la billetera.
- Decisiones: monto ARS, comercio, motivo y plazo. Detalle con disponible antes/después y confirmación de cobro único.

## Estados y respuestas

| Estado | Ejemplo | Acciones | Respuesta |
|---|---|---|---|
| Vacío | No hay solicitudes | Volver a familia | Sin cobros pendientes |
| Pendiente | Pase $45.000, Tienda de juegos, supera $30.000, 30 min | Aprobar / rechazar | Confirmación previa; no cobrado todavía |
| Aprobada | Pase autorizado | Ver resultado | Se simula cobro de $45.000, quedan $3.000 |
| Rechazada | Titular rechaza | Ver resultado | No se cobra; Santi puede hacer otro pedido |
| Expirada | Pasaron 30 min | Ver resultado | Rechazada por vencimiento, sin cobro ni acciones de decisión |
| Congelada | Tarjeta pausada por actividad inusual | Revisar / descongelar con confirmación | No se puede aprobar; descongelar no aprueba ni reinicia el plazo |

## Handoff frontend

Estado de tarjeta separado del estado de solicitud. Prioridad: vencimiento → congelación → decisión. Revisar condiciones otra vez al confirmar; el reloj de demo puede vencer con diálogo abierto. Botones ausentes en resultados terminales, protección contra cobro duplicado. Backend futuro: reloj y saldo autoritativos, idempotencia, versión de reglas, auditoría y reevaluación de bloqueos antes de ejecutar. El prototipo no conecta con Kids ni Belo.

Las reglas nuevas afectan pedidos futuros; el pedido de demo conserva umbral y motivo originales. Congelar bloquea nuevas aprobaciones; puede rechazarse una solicitud pendiente. Prohibiciones, saldo y límite semanal no admiten excepción por aprobación. Las reglas nocturnas son informativas en esta demo.

Coherencia BK-15: ARS, violeta #6B00F9, menta #00FFB2, tinta #0D1E44, tarjetas claras, botones grandes, navegación inferior. Datos: $20.000 anteriores + $50.000 mesada − $10.000 ahorro − $12.000 libro = $48.000. Bici $60.000 separados. Componentes equivalentes documentados, sin modificar ni copiar el código activo de BK-15; la extracción de componentes compartidos queda para la integración BK-13.

## Extensión BK-24 · TyC

Revisión → TyC por residencia fiscal simulada → lectura de cada bloque → checks individuales → Crear billetera → constancia JSON → Familia. El paso reemplaza la autorización única inicial por 5 o 6 casillas por país. Nunca existe botón de creación en Revisión. El estado de lectura/checks se reinicia al cambiar país o reingresar. Brasil: portugués y bloque 3 destacado. Colombia: consulta al menor obligatoria. Generar y validar aceptación antes de instanciar el perfil demo. Mantener deshabilitado el botón durante generación y revalidar en el manejador. La constancia vive en memoria y no satisface la persistencia backend que implementará BK-9. Contrato/hash/IDs y handoff en README.

## Orden vigente por ajuste del usuario — 2026-11-28

TyC → perfil y avatar ilustrado → plantilla → reglas → revisión → crear → constancia/familia. Esta secuencia reemplaza el orden anterior. La aceptación de lectura habilita el formulario; el registro con identidad temporal del menor se genera al crear, después de vincular el perfil a los consentimientos. Cancelación/nueva alta reinicia consentimiento. Avatares: 12 ilustraciones SVG con selección por radio; mismo ID e imagen en perfil, revisión y familia.
