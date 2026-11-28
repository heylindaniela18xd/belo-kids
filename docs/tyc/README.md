# BK-24: Pestaña de Términos y Condiciones por País (Belo Kids)

> ⚠️ **AVISO LEGAL:** Todos los contenidos generados en esta carpeta son **supuestos técnicos y borradores de diseño para el hackathon**. No constituyen asesoría legal ni tributaria. Su validez final está sujeta al dictamen de profesionales legales y contables en cada país en el marco del ticket **BK-25 ("Revisión legal antes de usar la app con familias reales")**.

---

## 1. Resumen de la Tarea

- **Ticket:** BK-24 (Hijo de BK-5, Etapa 1 - Definición).
- **Objetivo:** Definir la pestaña de términos y condiciones (TyC) que el padre debe validar antes de crear la billetera de un hijo, adaptada al país de residencia fiscal del padre (Argentina, Brasil, México y Colombia), con 6 bloques comunes, especificidades locales, textos de ejemplo marcados como borradores no legales y el modelo de datos de aceptación.
- **Principio Fundamental:** **La billetera hija no se crea sin una aceptación íntegra guardada en el backend.**

---

## 2. Mapa de Entregables en este Directorio

| Archivo | Descripción y Contenido |
|---|---|
| [01-esquema-bloques-tyc.md](file:///Users/apple/.t3/projects/belo-kids/.ai/tasks/BK-24/01-esquema-bloques-tyc.md) | Arquitectura funcional y regulatoria: los 6 bloques comunes, matriz de casillas requeridas (5 para AR y MX; 6 para BR y CO), reglas de UX/UI frontend (casillas desmarcadas por defecto, botón desactivado, modal destacado en BR). |
| [02-textos-borrador-por-pais.md](file:///Users/apple/.t3/projects/belo-kids/.ai/tasks/BK-24/02-textos-borrador-por-pais.md) | Los **4 recorridos completos** (AR, BR, MX, CO) con los textos contractuales simulados de cada bloque, encabezados con advertencias de borrador no legal. Incluye redacción en portugués (`pt-BR`) para Brasil y constancia obligatoria de haber escuchado al menor para Colombia. |
| [03-modelo-datos-aceptacion.md](file:///Users/apple/.t3/projects/belo-kids/.ai/tasks/BK-24/03-modelo-datos-aceptacion.md) | Diagrama de secuencia del ciclo de vida, interfaces TypeScript (`RegistroAceptacionTyC`, `BloqueAceptado`, `AuditoriaDispositivo`), reglas de validación en backend (ticket BK-9), casos de éxito y respuesta de error ante checks incompletos. |
| [aceptacion-tyc.schema.json](file:///Users/apple/.t3/projects/belo-kids/.ai/tasks/BK-24/aceptacion-tyc.schema.json) | Esquema formal JSON Schema (Draft 2020-12) estricto para validar en tiempo de ejecución la carga útil de aceptación enviada al backend. |
| [task.md](file:///Users/apple/.t3/projects/belo-kids/.ai/tasks/BK-24/task.md) | Registro de seguimiento, estado de ciclo de vida (`ready-for-review`), decisiones adoptadas y evidencia de la tarea. |

---

## 3. Matriz Rápida de los 6 Bloques y Variaciones por País

```
┌─────────────────────────────────────────────────────┬────┬────┬────┬────┐
│ Bloque Funcional / Requisito                        │ AR │ BR │ MX │ CO │
├─────────────────────────────────────────────────────┼────┼────┼────┼────┤
│ 1. Declaración de patria potestad / representación  │  ✓ │  ✓ │  ✓ │  ✓ │
│ 2. Términos sub-cuenta dependiente (sin sobregiro)  │  ✓ │  ✓ │  ✓ │  ✓ │
│ 3. Consentimiento datos menor (minimización Pombo)  │  ✓ │  ✓*│  ✓ │  ✓ │
│ 4. Aviso fiscal y atribución rendimientos a titular │  ✓ │  ✓ │  ✓ │  ✓ │
│ 5. Reglas no desactivables (MCC block + límites AML)│  ✓ │  ✓ │  ✓ │  ✓ │
│ 6. Registro de aceptación y re-consentimiento       │  ✓ │  ✓ │  ✓ │  ✓ │
├─────────────────────────────────────────────────────┼────┼────┼────┼────┤
│ + ECA Digital (Lei 15.211/2025) y privacidad nativa │  - │  ✓ │  - │  - │
│ + Constancia de consulta y opinión del menor (DUR)  │  - │  - │  - │  ✓ │
├─────────────────────────────────────────────────────┼────┼────┼────┼────┤
│ Total Casillas a Marcar por el Titular              │  5 │  6 │  5 │  6 │
└─────────────────────────────────────────────────────┴────┴────┴────┴────┘
* En Brasil, el Bloque 3 se presenta con destaque visual obligatorio (LGPD Art. 14 § 1).
```

---

## 4. Dependencias y Próximos Pasos en Otros Tickets

1. **BK-14 (Prototipo Padre - Frontend):**
   - Incorporar la pestaña de verificación de TyC en el flujo de creación de hijo (`prototypes/padre/`).
   - Implementar la lógica condicional que mantiene el botón "Crear billetera" desactivado hasta que se marquen los 5 (AR/MX) o 6 (BR/CO) checks.
   - En la demo en vivo (BK-19), se recorre la pantalla agregando a un nuevo hijo (ej. Valen).
2. **BK-9 (Alta de Hijos - Backend):**
   - Implementar el endpoint `POST /api/v1/tyc/aceptaciones` validando el payload contra `aceptacion-tyc.schema.json`.
   - Condicionar la creación efectiva de la billetera (`POST /api/v1/wallets/kids`) a la presencia previa de un registro de aceptación en estado `'activo'`.
3. **BK-25 (Revisión Legal Post-Hackathon):**
   - Someter los textos y supuestos tributarios/normativos de [02-textos-borrador-por-pais.md](file:///Users/apple/.t3/projects/belo-kids/.ai/tasks/BK-24/02-textos-borrador-por-pais.md) a revisión de abogados y contadores de Belo en Argentina, Brasil, México y Colombia antes del lanzamiento productivo.
