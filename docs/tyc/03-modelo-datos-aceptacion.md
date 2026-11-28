# Modelo de Datos de la Aceptación de Términos y Condiciones (Belo Kids)

> ⚠️ **AVISO Y RELACIÓN ENTRE TICKETS:**
> Este documento formaliza el contrato de datos, las interfaces TypeScript y las reglas de validación en backend para persistir y auditar la aceptación de los Términos y Condiciones de Belo Kids.
> - **Consumidores directos:**
>   - **BK-14 (Frontend Prototipo Padre):** Debe estructurar el payload enviado al finalizar la pestaña de TyC coincidiendo con este modelo.
>   - **BK-9 (Backend / Alta de Hijos):** Debe condicionar la ejecución de `POST /api/v1/wallets/kids` a la existencia previa y verificación de este registro.
>   - **BK-6 (Arquitectura de Contratos):** Se alinea con los esquemas de auditoría y decisión de Belo.
>   - **BK-25 (Revisión Legal Post-Hackathon):** Toda estructura y registro es un **supuesto técnico a validar** legalmente antes de producción.

---

## 1. Diagrama de Flujo y Ciclo de Vida de la Aceptación

```mermaid
sequenceDiagram
    autonumber
    actor Padre as Titular (Padre/Madre)
    participant UI as App Padre (BK-14)
    participant API as API Gateway / Backend (BK-9)
    participant DB as Registro de Auditoría TyC

    Padre->>UI: Ingresa a "Crear Billetera de Hijo"
    UI->>API: GET /api/v1/tyc/version-vigente?pais={kyc_pais}
    API-->>UI: Devuelve versión vigente (ej. v1.0.0-AR), texto, hash y bloques requeridos
    UI->>UI: Renderiza pestaña de TyC con casillas desmarcadas (checked=false)
    UI->>UI: Botón "Crear billetera" deshabilitado (disabled)
    Padre->>UI: Marca afirmativamente cada casilla obligatoria
    UI->>UI: Valida que todos los checks requeridos estén en true
    UI->>UI: Habilita botón "Crear billetera"
    Padre->>UI: Click en "Crear billetera"
    UI->>API: POST /api/v1/tyc/aceptaciones (payload con auditoría y checks)
    API->>API: Valida integridad: KYC coincide, versión vigente, 100% checks requeridos
    API->>DB: Almacena registro de aceptación inmutable con ID único
    API-->>UI: Retorna 201 Created (aceptacion_id)
    UI->>API: POST /api/v1/wallets/kids (incluye aceptacion_id)
    API->>API: Verifica estado activo de aceptacion_id
    API-->>UI: 201 Created (Billetera Hija creada exitosamente)
```

---

## 2. Tipos e Interfaces TypeScript

A continuación se definen las interfaces formales para la integración del modelo:

```typescript
/**
 * Jurisdicciones admitidas para Belo Kids basadas en el KYC del titular.
 */
export type PaisKYC = 'AR' | 'BR' | 'MX' | 'CO';

/**
 * Estados del registro de aceptación.
 */
export type EstadoAceptacion = 
  | 'activo'                    // Aceptación vigente y vinculante
  | 'revocado'                  // Revocado por el titular o por cierre de cuenta
  | 'superado_por_nueva_version'; // Belo publicó nueva versión y exige re-aceptación

/**
 * Identificadores de los bloques/checks obligatorios por país.
 */
export type BloqueCheckId =
  // Bloques comunes
  | 'CHK_LEG_1' // Declaración de patria potestad / representación legal
  | 'CHK_PRD_2' // Términos sub-cuenta y responsabilidad plena
  | 'CHK_DAT_3' // Consentimiento datos del menor y uso pedagógico de Pombo
  | 'CHK_FSC_4' // Aviso fiscal y atribución de rendimientos al titular
  | 'CHK_SEC_5' // Reglas no desactivables, bloqueo MCC y límites agregados
  // Bloques específicos de país
  | 'CHK_BR_ECA_6' // [BR] Parámetros ECA Digital (Lei 15.211/2025) y privacidad por diseño
  | 'CHK_CO_COL_7'; // [CO] Constancia expresa de consulta y opinión escuchada del menor

/**
 * Registro de verificación individual de cada bloque.
 */
export interface BloqueAceptado {
  bloque_id: BloqueCheckId | string;
  aceptado: boolean; // Debe ser estrictamente true
  timestamp_utc: string; // ISO 8601 (ej. '2026-11-28T14:32:10.123Z')
}

/**
 * Metadatos forenses y técnicos del dispositivo cliente.
 */
export interface AuditoriaDispositivo {
  ip_address: string;          // Dirección IP pública del cliente (o hash con sal)
  user_agent: string;          // Cadena User-Agent completa del navegador o cliente HTTP
  app_version: string;         // Versión del cliente Belo (ej. '2.4.0-kids')
  platform: 'ios' | 'android' | 'web'; // Plataforma del sistema operativo
  device_model?: string;       // Modelo de hardware (ej. 'iPhone 15,2', 'Pixel 8')
  os_version?: string;         // Versión del SO (ej. 'iOS 18.1', 'Android 15')
  locale?: string;             // Configuración regional (ej. 'es-AR', 'pt-BR')
}

/**
 * Entidad principal de aceptación de Términos y Condiciones de Belo Kids.
 */
export interface RegistroAceptacionTyC {
  /** Identificador único universal del registro de aceptación */
  id: string; // UUID v4

  /** Identificador del titular adulto verificado en Belo que otorga la aceptación */
  titular_user_id: string; // UUID v4

  /** Identificador o alias del menor al que se le vincula la sub-cuenta */
  hijo_id: string; // UUID v4 o string de referencia temporal pre-alta

  /** Código ISO de la jurisdicción fiscal del titular */
  pais: PaisKYC;

  /** Versión semántica del documento legal presentado y aceptado */
  version_documento: string; // Ej. 'v1.0.0-AR', 'v1.0.0-BR', 'v1.0.0-MX', 'v1.0.0-CO'

  /** Hash criptográfico SHA-256 del contenido contractual exacto renderizado */
  hash_documento_sha256: string; // Cadena hexadecimal de 64 caracteres

  /** Lista de identificadores de bloques obligatorios para esa jurisdicción */
  bloques_requeridos: (BloqueCheckId | string)[];

  /** Lista de bloques afirmativamente aceptados por el titular */
  bloques_aceptados: BloqueAceptado[];

  /** Fecha y hora UTC en la que se completó y envió la aceptación integral */
  fecha_hora_utc: string; // Formato ISO 8601 UTC

  /** Metadatos técnicos de captura y auditoría del dispositivo */
  dispositivo: AuditoriaDispositivo;

  /** Método técnico de suscripción y aceptación electrónica */
  metodo_aceptacion: 'clickwrap_explicit_checkboxes';

  /** Estado actual de validez del consentimiento */
  estado: EstadoAceptacion;

  /** Metadatos de revocación (solo si estado === 'revocado') */
  revocacion?: {
    fecha_hora_utc: string;
    motivo: string;
    solicitante_user_id: string;
  };
}
```

---

## 3. Matriz de Bloques Requeridos por Jurisdicción

El backend aplica la siguiente tabla estricta de validación para comparar `bloques_aceptados` contra `bloques_requeridos`:

```json
{
  "AR": [
    "CHK_LEG_1",
    "CHK_PRD_2",
    "CHK_DAT_3",
    "CHK_FSC_4",
    "CHK_SEC_5"
  ],
  "BR": [
    "CHK_LEG_1",
    "CHK_PRD_2",
    "CHK_DAT_3",
    "CHK_BR_ECA_6",
    "CHK_FSC_4",
    "CHK_SEC_5"
  ],
  "MX": [
    "CHK_LEG_1",
    "CHK_PRD_2",
    "CHK_DAT_3",
    "CHK_FSC_4",
    "CHK_SEC_5"
  ],
  "CO": [
    "CHK_LEG_1",
    "CHK_PRD_2",
    "CHK_DAT_3",
    "CHK_CO_COL_7",
    "CHK_FSC_4",
    "CHK_SEC_5"
  ]
}
```

---

## 4. Reglas de Negocio y Validación en Backend (Ticket BK-9)

1. **Coincidencia de Jurisdicción:**
   - Si el `pais` declarado en la aceptación no coincide exactamente con el país del KYC del `titular_user_id`, el backend responde `HTTP 400 Bad Request` con código de error `PAIS_NO_COINCIDE_CON_KYC`.
2. **Control de Versión Vigente:**
   - La aceptación solo puede registrarse contra la versión activa y vigente en el catálogo de términos de la plataforma. Si el cliente envía una versión obsoleta, responde `HTTP 409 Conflict` con código `VERSION_TYC_DEPRECADA`.
3. **Validación Exhaustiva de Casillas (Completeness Check):**
   - El backend itera sobre la lista `bloques_requeridos` del país.
   - Si falta cualquiera de ellos en `bloques_aceptados`, o si alguno tiene `aceptado !== true`, la solicitud es rechazada con `HTTP 422 Unprocessable Entity` y el detalle de los checks faltantes.
4. **Verificación de la Condición Suspensiva de Billetera:**
   - Al invocar `POST /api/v1/wallets/kids`, el backend consulta el registro de aceptación vinculado al `titular_user_id` y `hijo_id`.
   - Si no existe un registro en `estado: "activo"`, la creación de la billetera falla con `HTTP 412 Precondition Failed` y mensaje *"No se puede crear la billetera sin una aceptación de TyC registrada previamente"*.
5. **Inmutabilidad:**
   - Una vez persistido un `RegistroAceptacionTyC`, queda bloqueado contra operaciones `UPDATE` o `DELETE`. Únicamente se permite la transición de `estado` a `'revocado'` o `'superado_por_nueva_version'` a través de eventos de auditoría append-only.

---

## 5. Ejemplos de Carga Útil (Payloads de Ejemplo)

### 5.1 Ejemplo Exitoso: Colombia (`CO`)
Demuestra el registro completo incluyendo la constancia especial de haber escuchado al menor (`CHK_CO_COL_7`):

```json
{
  "id": "e4f8b912-3456-4c78-9a01-bcdef2345678",
  "titular_user_id": "usr_padre_88776655-4433-2211-00aa-bbccddeeff00",
  "hijo_id": "temp_hijo_santi_01",
  "pais": "CO",
  "version_documento": "v1.0.0-CO",
  "hash_documento_sha256": "8a72cf5e4d2b1f893e6a109845cd72f6a5b4c3d2e1f0a9b8c7d6e5f4a3b2c1d0",
  "bloques_requeridos": [
    "CHK_LEG_1",
    "CHK_PRD_2",
    "CHK_DAT_3",
    "CHK_CO_COL_7",
    "CHK_FSC_4",
    "CHK_SEC_5"
  ],
  "bloques_aceptados": [
    {
      "bloque_id": "CHK_LEG_1",
      "aceptado": true,
      "timestamp_utc": "2026-11-28T14:32:05.120Z"
    },
    {
      "bloque_id": "CHK_PRD_2",
      "aceptado": true,
      "timestamp_utc": "2026-11-28T14:32:06.340Z"
    },
    {
      "bloque_id": "CHK_DAT_3",
      "aceptado": true,
      "timestamp_utc": "2026-11-28T14:32:07.890Z"
    },
    {
      "bloque_id": "CHK_CO_COL_7",
      "aceptado": true,
      "timestamp_utc": "2026-11-28T14:32:09.010Z"
    },
    {
      "bloque_id": "CHK_FSC_4",
      "aceptado": true,
      "timestamp_utc": "2026-11-28T14:32:10.450Z"
    },
    {
      "bloque_id": "CHK_SEC_5",
      "aceptado": true,
      "timestamp_utc": "2026-11-28T14:32:11.780Z"
    }
  ],
  "fecha_hora_utc": "2026-11-28T14:32:12.000Z",
  "dispositivo": {
    "ip_address": "181.143.205.88",
    "user_agent": "BeloApp/2.4.0 (iPhone15,2; iOS 18.1; Scale/3.00)",
    "app_version": "2.4.0-kids",
    "platform": "ios",
    "device_model": "iPhone 15 Pro",
    "os_version": "iOS 18.1",
    "locale": "es-CO"
  },
  "metodo_aceptacion": "clickwrap_explicit_checkboxes",
  "estado": "activo"
}
```

### 5.2 Ejemplo Exitoso: Brasil (`BR`)
Demuestra el registro completo incluyendo el check específico del ECA Digital (`CHK_BR_ECA_6`):

```json
{
  "id": "7b1a2c3d-4e5f-6a7b-8c9d-0e1f2a3b4c5d",
  "titular_user_id": "usr_padre_11223344-5566-7788-9900-aabbccddeeff",
  "hijo_id": "temp_hijo_lucas_02",
  "pais": "BR",
  "version_documento": "v1.0.0-BR",
  "hash_documento_sha256": "4f9d8e7c6b5a4321fedcba09876543211234567890abcdef1234567890abcdef",
  "bloques_requeridos": [
    "CHK_LEG_1",
    "CHK_PRD_2",
    "CHK_DAT_3",
    "CHK_BR_ECA_6",
    "CHK_FSC_4",
    "CHK_SEC_5"
  ],
  "bloques_aceptados": [
    { "bloque_id": "CHK_LEG_1", "aceptado": true, "timestamp_utc": "2026-11-28T15:10:01.100Z" },
    { "bloque_id": "CHK_PRD_2", "aceptado": true, "timestamp_utc": "2026-11-28T15:10:02.250Z" },
    { "bloque_id": "CHK_DAT_3", "aceptado": true, "timestamp_utc": "2026-11-28T15:10:04.400Z" },
    { "bloque_id": "CHK_BR_ECA_6", "aceptado": true, "timestamp_utc": "2026-11-28T15:10:06.120Z" },
    { "bloque_id": "CHK_FSC_4", "aceptado": true, "timestamp_utc": "2026-11-28T15:10:07.800Z" },
    { "bloque_id": "CHK_SEC_5", "aceptado": true, "timestamp_utc": "2026-11-28T15:10:09.050Z" }
  ],
  "fecha_hora_utc": "2026-11-28T15:10:09.500Z",
  "dispositivo": {
    "ip_address": "177.136.240.12",
    "user_agent": "BeloApp/2.4.0 (Android 15; Pixel 8; Build/AP2A.240805.005)",
    "app_version": "2.4.0-kids",
    "platform": "android",
    "device_model": "Pixel 8",
    "os_version": "Android 15",
    "locale": "pt-BR"
  },
  "metodo_aceptacion": "clickwrap_explicit_checkboxes",
  "estado": "activo"
}
```

### 5.3 Ejemplo de Error y Rechazo en Backend (Falta de Check Obligatorio)
Si un cliente intentara enviar la solicitud omitiendo un bloque (por ejemplo, omitiendo `CHK_CO_COL_7` en Colombia):

```json
{
  "error": {
    "codigo": "TYC_INCOMPLETO_RECHAZADO",
    "mensaje": "La aceptación de términos y condiciones está incompleta. Faltan casillas obligatorias por validar.",
    "pais": "CO",
    "bloques_faltantes": [
      "CHK_CO_COL_7"
    ],
    "timestamp_rechazo_utc": "2026-11-28T14:35:00.123Z"
  }
}
```
