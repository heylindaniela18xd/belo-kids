# Prototipo Padre · BK-14

Abrir `index.html` directamente en un navegador, también en celular. Sin instalación, internet, backend ni conexión con Kids. Datos ficticios ARS; se reinician al recargar. Mapa previo y handoff en `MAPA.md`.

## Recorrido

1. Agregar → TyC por país → aceptar y continuar → perfil y avatar de Valen → plantilla → reglas → revisión → crear.
2. Editar reglas: cambiar el umbral a $50.000 para ver el efecto antes de guardar; cancelar para descartar.
3. Herramientas de demostración → Cargar Santi y pedido → Decisiones → Ver detalle. El caso se carga con reglas originales y $48.000 disponibles.
4. Aprobar y confirmar: cobro simulado de $45.000, quedan $3.000. Repetir cargando el caso para rechazo, vencimiento o congelación. Tras descongelar aún hace falta aprobar.
5. Avanzar 30 minutos deja el pedido vencido sin acciones de decisión. Bandeja vacía muestra el estado sin solicitudes.

Los $48.000 resultan de saldo anterior $20.000 + mesada $50.000 − ahorro $10.000 − libro $12.000, como BK-15. Bici: $60.000 separados. Crear cualquier perfil carga esos saldos ficticios para exploración; no crea fondos reales. El umbral afecta pedidos futuros, no modifica el motivo del pedido de demo.

## Diseño y límites

Tokens y patrones equivalentes a BK-15: violeta, menta con texto oscuro, tinta, tarjetas blancas, navegación inferior y botones de al menos 48px. Se usa Logo.png original. No se modifica el prototipo Kids. La base compartida vive en `../shared/`; ver su README (BK-26).

Plantillas e importes son una propuesta de interfaz. Horario nocturno y permisos P2P se comunican pero no se evalúan. No hay reloj real: vencimiento a 30 minutos mediante control de demo. No hay persistencia, auditoría, notificaciones ni motor de reglas completo. El límite semanal incluye el libro de $12.000; no se permite aprobar si libro + pase supera el límite guardado. Descongelar requiere confirmación; no resuelve solicitudes.

`node prototypes/padre/check.cjs` valida decisiones y restricciones, duplicados, escape de texto y render de vistas con DOM mínimo. `node --check prototypes/padre/app.js` valida sintaxis. No se realizó revisión visual en navegador ni prueba con lector de pantalla. La prueba con un compañero queda a cargo del usuario: debe identificar motivo, monto y si todavía puede decidir. No se probó una integración con BK-15.

## Ajuste visual — 2026-11-28

Referencia: versión vigente de BK-15, incluidos refinements.css y vectors.css. Nunito variable local y licencia OFL copiados de Kids; el prototipo Padre funciona de forma independiente. Se alinean tipografía redondeada, radios, sombras, tarjeta violeta, controles, iconos SVG y navegación con indicador circular deslizante. El indicador incluye pantallas secundarias. Entradas breves y respuesta al toque respetan reducir movimiento. Se conserva el logo original y se reutiliza Pombo.png en la presentación de escritorio.

El teléfono tiene cabecera/pie fijos y contenido desplazable; los controles de demostración quedan plegados fuera del recorrido principal. No se modifican archivos de BK-15. Pruebas de lógica y sintaxis pasan; el navegador compartido informó available:false en este chat, por lo que esta iteración queda pendiente de revisión visual en T3.

## Corrección de composición y verificación real — 2026-11-28

Se reemplazó la aproximación visual por las hojas reales de BK-15 (copias locales kids-base.css y kids-refinements.css). styles.css contiene las adaptaciones de Padre. La cabecera, tipografía, dimensiones, tarjeta de saldo, nota de Pombo y navegación usan esa base. Logo.png se conserva intacto en la presentación; la marca tipográfica de cabecera reproduce la de Kids. El inicio carga a Santi con su solicitud; el alta sigue accesible en Agregar y el estado inicial vacío desde Reiniciar. En celular la presentación está oculta y la app ocupa la pantalla; controles de demo debajo de ella, fuera del teléfono.

Chrome real mediante Playwright, archivos locales: 320, 390, 768 y 1280 px sin desbordamiento horizontal; indicador alineado, confirmación y resultado de aprobación, cero errores JS. Alta completa con consentimiento, plantilla, reglas, revisión y creación verificada a 390 px. Capturas de escritorio/móvil inspeccionadas. Ajustado flujo de alta al iniciar desde la familia precargada y reinicio de scroll entre pantallas. No constituye prueba con lector de pantalla ni prueba con compañero.

## TyC por país — BK-24

El paso 5 del alta es obligatorio. Desde Agregar: perfil → plantilla → reglas → revisión → TyC. País de residencia fiscal del titular simulado con selector AR/BR/MX/CO; no cambia ARS ni los importes de la demo. En producción el país debe venir del KYC del adulto.

- Textos completos de `docs/tyc/02-textos-borrador-por-pais.md` (checkout principal), en `tyc/catalog.js`. Texto de casillas y cláusulas conservado; se elimina solo formato Markdown. Los enlaces `#` de políticas de MX/CO se presentan como referencias a borrador local, con enlace oficial pendiente de BK-25; no se inventan URLs ni políticas definitivas.
- AR/MX: 5 checks; BR/CO: 6. Todos inicialmente desmarcados y deshabilitados hasta abrir su bloque. Cambiar país o volver a entrar reinicia la lectura y aceptación. Sin selección masiva. Brasil tiene `lang=pt-BR`, glosas de ayuda en español y bloque 3 destacado. Colombia requiere CHK_CO_COL_7.
- El anterior consentimiento único del formulario se reemplaza por estas aceptaciones separadas. Crear está `disabled` hasta completar el 100%; el manejador vuelve a validar aunque se altere el HTML.
- Cada país ofrece copia PDF íntegra del texto primario. Son borradores para el hackathon sujetos a BK-25, como advierte la pantalla. El bloque 6 es informativo y no añade un check.
- Resultado: objeto en memoria `window.beloKidsAcceptance`, evento `belo-kids:tyc-accepted` y vista/descarga JSON. Sin red, persistencia ni backend. Titular UUID ficticio e IP de documentación 192.0.2.1; no se obtiene IP pública. Se usa UUID real por aceptación, referencia temporal del hijo, versión, fecha integral y timestamp individual UTC, lista de bloques, SHA-256, metadatos del navegador, método y estado activo simulado.
- IDs de los bloques comunes se normalizan de CHK_AR_LEG_1, etc. a CHK_LEG_1, etc., conforme a `03-modelo-datos-aceptacion.md`; los especiales CHK_BR_ECA_6 y CHK_CO_COL_7 se conservan. `sourceId` mantiene trazabilidad en el catálogo.
- El SHA-256 se calcula sobre UTF-8 de `TYC.documentText(pais)`: título, país, versión, advertencia, título/cláusulas/casilla de cada bloque y constancia informativa, separados por dos saltos de línea. Es el mismo texto primario que se imprime en PDF. Las instrucciones de interfaz y glosas de ayuda quedan fuera. No es un hash de HTML ni de PDF binario.
- BK-9 debe sustituir simulación: catálogo y hash autoritativos, KYC/identidad/IP del servidor, registro inmutable antes de crear la billetera, idempotencia y reconsentimiento por nueva versión. La demo precargada de Santi representa una billetera existente, no una nueva alta sin consentimiento.

Validación: `node prototypes/padre/check-tyc.cjs` verifica lectura, parciales, cambio de país, perfil, timestamps y hash. Los objetos generados se validaron con Draft 2020-12 y formatos contra `tyc/aceptacion-tyc.schema.json`. Chrome real: cuatro países a 390px; BR a 320px y CO a 1280px; alta de Valen completa, reset por país, revalidación aunque se quite disabled, cero errores JS. PDFs renderizados e inspeccionados. Lectores de pantalla y aceptación del usuario pendientes.

## TyC primero y avatares ilustrados — 2026-11-28

Esta revisión sustituye el orden anterior: TyC (1) → perfil y avatar (2) → plantilla (3) → reglas (4) → revisión/crear (5). No se muestra el formulario del menor antes de completar los términos. «Aceptar y continuar» no crea la cuenta; la aceptación integral se genera al confirmar «Crear billetera» en la revisión. Se conservan las confirmaciones durante el alta, se vinculan al perfil completado y se revalidan al crear. Cancelar o comenzar otra alta exige una nueva aceptación. Cambiar país reinicia los checks.

Galería de 12 retratos SVG ilustrados, sin emojis. Radios nativos para teclado, foco y selección visibles. El avatar se conserva al volver al perfil y aparece en revisión y familia. Assets locales en assets/avatars/ y catálogo en avatars.js; atribución a Lisa Wischofsky / Adventurer / DiceBear, CC BY 4.0, incluida en el formulario y en ATTRIBUTION.md. No se generan imágenes con IA ni se requieren peticiones a DiceBear al usar el prototipo.

Chrome real: AR/MX a 390px, BR a 320px y CO a 1280px. Verificados TyC antes de perfil, bloqueo al intentar omitirlos, 12 imágenes cargadas, selección de Dani, conservación al volver, creación de Valen y nueva alta con checks vacíos. Cero errores JS; cuatro payloads finales válidos contra el schema con formatos. Captura móvil de la galería inspeccionada. check.cjs y check-tyc.cjs pasan.

## Aviso de lectura previa — 2026-11-28

El usuario confirmó que las casillas funcionaban tras abrir el bloque, pero pidió avisarlo. Se añade «Abrir y leer los términos» al encabezado y una indicación junto a cada casilla: «Primero, abrí este bloque para habilitar la casilla». Al abrir cambia a «Ya podés marcar esta casilla». Equivalente pt-BR, aria-describedby y aviso aria-live. Se conserva la condición de lectura previa. Pruebas de lógica/sintaxis y Chrome móvil AR/BR pasan: aviso, habilitación y selección, sin errores JS.

## Base compartida · BK-26

Las copias locales de CSS y Nunito descritas en el historial anterior fueron
reemplazadas por `../shared/base.css`, `../shared/refinements.css` y
`../shared/fonts/` (incluye OFL). Las adaptaciones siguen en `styles.css`.
Abrir el HTML directamente sigue funcionando; al copiar la demo conservar
`shared/` junto a `kids/` y `padre/`. Inventario en `../shared/README.md`.
