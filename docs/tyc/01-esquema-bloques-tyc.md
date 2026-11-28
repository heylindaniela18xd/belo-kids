# Esquema de Bloques de Términos y Condiciones por País (Belo Kids)

> ⚠️ **AVISO DE ALCANCE Y DESLINDE LEGAL:**
> Este documento define la arquitectura funcional, regulatoria y de experiencia de usuario (UX) para la pestaña de Términos y Condiciones (TyC) de Belo Kids.
> **Ninguna afirmación técnica, legal o fiscal en este documento constituye asesoramiento jurídico o tributario vinculante.**
> Todas las referencias normativas y modelos contractuales son **supuestos de diseño a validar en el ticket BK-25 ("Revisión legal antes de usar la app con familias reales")** con asesoría legal y contable calificada en cada jurisdicción (Argentina, Brasil, México y Colombia) previo al lanzamiento en producción.

---

## 1. Principios de Diseño y Reglas de Negocio

De acuerdo con la especificación central ([belo-kids.md § 6](file:///Users/apple/.t3/projects/belo-kids/belo-kids.md#L145-L180)), la matriz de validaciones regulatorias de BK-20 ([Tema 9](file:///Users/apple/.t3/projects/belo-kids/.ai/tasks/BK-20/matriz-validaciones-regulatorias.md#L125-L144)) y el requerimiento Jira BK-24:

1. **Condición Suspensiva Estricta (Gatekeeper):**
   - La sub-cuenta/billetera del menor no puede ser instanciada en base de datos (`POST /api/v1/wallets/kids`) sin un registro de aceptación completo, íntegro y verificable guardado previamente en el backend.
   - El botón **"Crear billetera"** (o "Confirmar y activar") permanece en estado `disabled` (inactivo/bloqueado) hasta que el padre haya marcado afirmativamente todas las casillas requeridas para su país.
2. **Determinación Automática de Jurisdicción por KYC del Padre:**
   - La pestaña de TyC se renderiza de acuerdo con el **país de residencia fiscal validado en el KYC del titular adulto** (padre/madre/tutor en Belo), **nunca** por el idioma del sistema operativo, la geolocalización IP ni la preferencia del dispositivo.
   - Códigos ISO admitidos: `AR` (Argentina), `BR` (Brasil), `MX` (México), `CO` (Colombia).
3. **Casillas Desmarcadas por Defecto (Zero Pre-ticked Boxes):**
   - Siguiendo los estándares internacionales de consentimiento explícito e informado (RGPD, LGPD, LFPDPPP, Ley 1581), **ninguna casilla puede venir premarcada** (`checked: false` por defecto).
   - Cada consentimiento debe ser un acto voluntario, positivo e inequívoco.
4. **Consentimiento Fragmentado y Específico:**
   - Se prohíbe el consentimiento "en bloque" o "paquete único" (donde un solo check abarca condiciones financieras, tratamiento de datos sensibles del menor y reglas de IA).
   - Los consentimientos se desglosan en bloques funcionales claramente delimitados.
5. **Idioma Oficial por Jurisdicción:**
   - Argentina, México y Colombia: Español neutral adaptado a la terminología legal y regulatoria local.
   - Brasil: Portugués oficial de Brasil (`pt-BR`) como texto legal primario vinculante (exigido por el *Código de Defesa do Consumidor* y la *LGPD*), con asistencia de lectura/glosa en español disponible en la app para titulares hispanohablantes.
6. **Inmutabilidad y Versionado Activo:**
   - Cada aceptación guarda: identificador de versión (`version_documento`), código de país, timestamp UTC, hash SHA-256 del texto exacto renderizado, y metadatos del dispositivo.
   - Si Belo publica una actualización sustancial de los TyC (`version_documento` incrementa su versión mayor o menor), el sistema bloquea transacciones de la billetera hija hasta que el titular ingrese a la app y acepte la nueva versión vigente.

---

## 2. Los 6 Bloques Comunes

Toda pestaña de TyC en cualquiera de los cuatro países se compone de seis bloques estructurados:

```
┌────────────────────────────────────────────────────────────────────────┐
│                      PESTAÑA DE TYC (BELO KIDS)                        │
├────────────────────────────────────────────────────────────────────────┤
│ [ ] 1. Declaración de Representación Legal / Patria Potestad           │
│ [ ] 2. Términos del Producto (Sub-cuenta dependiente del Titular)      │
│ [ ] 3. Consentimiento Separado para Tratamiento de Datos del Menor     │
│ [ ] 4. Aviso y Responsabilidad Fiscal (Patrimonio y Rendimientos)      │
│ [ ] 5. Reglas Fijas e Innegociables (Hard-blocks y Límites AML)        │
│ [x] 6. Registro de Aceptación, Trazabilidad y Re-consentimiento        │
│        (Bloque informativo / constancia de auditoría)                  │
├────────────────────────────────────────────────────────────────────────┤
│ [ BOTÓN: CREAR BILLETERA ]  --> Solo activo con 100% checks requeridos │
└────────────────────────────────────────────────────────────────────────┘
```

### Bloque 1: Declaración de Patria Potestad / Representación Legal
- **Propósito:** Validar que el usuario adulto actúa en calidad de padre, madre o representante legalmente investido (tutor/curador) del menor beneficiario.
- **Contenido central:**
  - Declaración bajo fe de juramento / declaración expresa de que el titular ejerce la patria potestad o tutela legal sobre el menor.
  - Manifestación expresa de que la habilitación de la billetera responde al interés superior del menor y a su educación financiera.
  - Asunción de custodia frente a cualquier uso indebido por terceros del dispositivo del menor.

### Bloque 2: Términos y Condiciones del Producto "Belo Kids"
- **Propósito:** Delimitar la naturaleza jurídica de la billetera hija y evitar la presunción de una cuenta bancaria autónoma del menor.
- **Contenido central:**
  - Naturaleza de **sub-cuenta dependiente:** La billetera del menor no es una cuenta financiera independiente ni una cuenta bancaria a su nombre; es un módulo subordinado a la cuenta principal del titular.
  - **Responsabilidad patrimonial plena:** El titular adulto responde legal y económicamente por todas las operaciones, transacciones, órdenes de compra y débitos autorizados directa o indirectamente.
  - **Sin facilidades crediticias:** No existe línea de crédito, sobregiro, endeudamiento, adelanto de saldo ni intereses punitorios pasivos. Solo se puede gastar el saldo prefondeado por el titular.

### Bloque 3: Consentimiento Separado para Tratamiento de Datos Personales del Menor
- **Propósito:** Cumplir con las normativas reforzadas de protección de datos personales de niñas, niños y adolescentes (NNA), evitando casillas conjuntas.
- **Contenido central:**
  - **Minimización estricta:** Solo se recaban y procesan: alias/apodo, año de nacimiento (o edad declarada) y avatar gráfico predeterminado. No se solicitan documentos nacionales de identidad ni biometría del menor.
  - **Pombo (Asistente de IA):**
    - Las interacciones conversacionales se procesan exclusivamente con fines educativos, de categorización de gastos y de asistencia pedagógica.
    - No se realiza perfilamiento comercial, no se vende información a redes de anuncios ni se entrega a corredores de datos (*data brokers*).
    - Los registros de conversación se sintetizan para visualización de resúmenes por el padre y se purgan/anonimizan automáticamente periódicamente.
    - Los datos del menor **no son utilizados para el reentrenamiento** de modelos fundacionales de terceros.

### Bloque 4: Aviso y Responsabilidad Fiscal
- **Propósito:** Advertir claramente al titular que la apertura de la sub-cuenta no constituye un mecanismo de escisión o elusión fiscal.
- **Contenido central:**
  - **Atribución patrimonial:** Los fondos depositados en la billetera del menor continúan formando parte del patrimonio imponible del titular de la cuenta principal.
  - **Imputación de rendimientos:** Cualquier rendimiento (*yield* / interés) generado por saldos en ahorro o inversión dentro de Belo Kids se imputa fiscal y tributariamente al CUIT/CPF/RFC/Cédula del titular.
  - **Reporte anual consolidado:** Belo pondrá a disposición del titular un extracto anual con desglose por sub-cuentas para facilitar su declaración jurada ante la autoridad hacendaria correspondiente.

### Bloque 5: Reglas Fijas e Innegociables de Seguridad y Límites Agregados (Hard-blocks)
- **Propósito:** Informar de forma transparente que existen salvaguardas técnicas que ningún usuario (ni padre ni hijo) puede deshabilitar.
- **Contenido central:**
  - **Categorías bloqueadas por código de comercio (MCC):** Prohibición sistémica de transacciones en juegos de azar, casinos, apuestas deportivas, loterías, compra de criptoactivos directos, contenido para adultos (+18) y servicios financieros de deuda.
  - **Límites agregados de prevención de lavado (AML):** Los umbrales de movimientos de la billetera hija computan dentro del límite transaccional global consolidado de la cuenta del titular para evitar fraccionamiento (*smurfing*).
  - Advertencia de que los intentos reiterados de transaccionar en rubros prohibidos disparan alertas de seguridad y eventual congelamiento preventivo.

### Bloque 6: Registro de Aceptación, Trazabilidad y Re-consentimiento
- **Propósito:** Garantizar la prueba fehaciente de la aceptación para fines de cumplimiento, auditoría y seguridad jurídica.
- **Contenido central:**
  - La aceptación genera una constancia electrónica inmutable que almacena: versión del documento, identificador del titular, alias del menor, código de país, hash criptográfico del contenido aceptado, timestamp UTC, dirección IP y metadatos del dispositivo cliente.
  - Cláusula de re-consentimiento: Toda modificación sustantiva de los presentes términos requerirá una nueva confirmación expresa antes de permitir transacciones posteriores en la sub-cuenta.

---

## 3. Especificidades y Adaptaciones por País (Supuestos a Validar en BK-25)

| Dimensión / Requisito | Argentina (`AR`) | Brasil (`BR`) | México (`MX`) | Colombia (`CO`) |
|---|---|---|---|---|
| **Marco Regulatorio Clave** *(Supuesto a validar)* | • Ley 24.240 (Defensa Consumidor)<br>• Ley 25.326 (Protección Datos)<br>• CCyC arts. 984-989 y 1106-1108<br>• BCRA Com. "A" 6700 y 8181 | • LGPD (Lei 13.709/2018, Art. 14)<br>• ECA Digital (Lei 15.211/2025)<br>• Código de Defesa do Consumidor (CDC, arts. 46 e 54) | • Nueva LFPDPPP (2025)<br>• Disposiciones CONDUSEF (RECA)<br>• Ley Fed. Protección al Consumidor<br>• LGDNNA | • Ley 1581 de 2012<br>• Decreto 1377/2013 (DUR 1074/2015)<br>• Estatuto Consumidor (Ley 1480/2011)<br>• Ley 527 de 1999 |
| **Autoridad de Control Fiscal** | ARCA (Agencia de Recaudación y Control Aduanero, ex-AFIP) | Receita Federal do Brasil (RFB) | SAT (Servicio de Administración Tributaria - SHCP) | DIAN (Dirección de Impuestos y Aduanas Nacionales) |
| **Autoridad de Protección de Datos** | AAIP (Agencia de Acceso a la Información Pública) | ANPD (Autoridade Nacional de Proteção de Dados) | Secretaría Anticorrupción y Buen Gobierno *(ex-INAI)* | Delegatura de Protección de Datos - SIC (Superintendencia de Industria y Comercio) |
| **Identificador Fiscal del Titular** | CUIT / CUIL | CPF | RFC | Cédula de Ciudadanía / Extranjería |
| **Mecanismo de Consentimiento de Datos** | Consentimiento expreso, libre e informado (Ley 25.326, art. 5). | **Específico y en destaque** en pantalla/sección propia (LGPD Art. 14, § 1º). | Aviso de Privacidad Integral visible previo a aceptación, derechos ARCO. | Autorización previa, expresa e informada del representante legal. |
| **Requisito Particular de la Jurisdicción** | **Aclaración sobre cuentas para adolescentes (BCRA):** Se explicita que aunque el menor de 13 a 17 años pueda tener caja de ahorro bancaria propia, Belo Kids es una sub-cuenta pedagógica del padre. Cláusula de normas provinciales (ej. Mendoza). | **ECA Digital (Lei 15.211/2025):** Control parental activo por defecto, prohibición de perfilado comercial y dark patterns, lenguaje adaptado, privacidad por diseño (*Privacy by Default*). Redacción legal en portugués. | **Aviso Integral 2025 y Cajas de Botín:** Enlace obligatorio al Aviso Integral con la Secretaría Anticorrupción como autoridad; cláusula preventiva sobre microtransacciones / loot boxes asimilables a juegos de azar. | **Constancia de consulta al menor:** Declaración obligatoria de que el padre escuchó y valoró la opinión de su hijo/a previo al alta, conforme al Art. 12 del DUR 1074 de 2015. Prohibición Coljuegos. |
| **Cantidad de Checks Requeridos** | 5 casillas obligatorias | 6 casillas obligatorias (incluye check específico ECA Digital / LGPD destacado) | 5 casillas obligatorias | 6 casillas obligatorias (incluye check de consulta y opinión del menor) |

---

## 4. Matriz Comparativa de Casillas de Verificación (Checkboxes)

Para habilitar el botón **"Crear billetera"**, cada país exige completar la siguiente combinación de checks (todos con estado inicial `false`):

```
Casillas de Verificación Requeridas por País:
┌───────────┬──────────────────────────────────────────────────────┬────┬────┬────┬────┐
│ Check ID  │ Concepto                                             │ AR │ BR │ MX │ CO │
├───────────┼──────────────────────────────────────────────────────┼────┼────┼────┼────┤
│ CHK_LEG_1 │ Declaración de patria potestad / representación legal│  ✓ │  ✓ │  ✓ │  ✓ │
│ CHK_PRD_2 │ Términos sub-cuenta Belo Kids y responsabilidad plena│  ✓ │  ✓ │  ✓ │  ✓ │
│ CHK_DAT_3 │ Consentimiento datos del menor y uso de Pombo        │  ✓ │  ✓ │  ✓ │  ✓ │
│ CHK_FSC_4 │ Aviso fiscal y atribución de rendimientos al titular │  ✓ │  ✓ │  ✓ │  ✓ │
│ CHK_SEC_5 │ Reglas no desactivables y bloqueos MCC obligatorios  │  ✓ │  ✓ │  ✓ │  ✓ │
│ CHK_ECA_6 │ [BR] Declaración de adecuación ECA Digital y LGPD    │  - │  ✓ │  - │  - │
│ CHK_COL_7 │ [CO] Constancia de haber escuchado la opinión del NNA │  - │  - │  - │  ✓ │
└───────────┴──────────────────────────────────────────────────────┴────┴────┴────┴────┘
Total checks requeridos:                                            5    6    5    6
```

---

## 5. Reglas de Interacción y Experiencia de Usuario (UX/UI Frontend)

1. **Scroll Obligatorio o Acordeones Expandibles:**
   - Para evitar aceptaciones automáticas sin lectura, la interfaz móvil debe requerir que el usuario abra o desplace el contenido de cada bloque antes de habilitar la casilla correspondiente, o mostrar un botón "He leído y comprendido los términos".
2. **Modal o Pantalla Destacada para Brasil (LGPD Art. 14):**
   - En Brasil, el Bloque 3 (Datos personales del menor) debe presentarse con tipografía destacada, fondo contrastante o en un paso/modal exclusivo dentro del flujo, cumpliendo literalmente la exigencia de consentimiento *"específico e em destaque"*.
3. **Casilla de Escucha al Menor en Colombia (DUR 1074/2015 Art. 12):**
   - En Colombia, el texto de la casilla CHK_COL_7 debe indicar explícitamente: *"He consultado y explicado a mi hijo/a el funcionamiento de la billetera y escuché su opinión conforme a su madurez."*
4. **Respaldo Descargable en PDF:**
   - La pantalla debe ofrecer un enlace visible: *"Descargar copia íntegra de estos términos (PDF)"* para cumplir con las leyes de defensa del consumidor sobre contratos por adhesión celebrados por medios electrónicos.
5. **Feedback Visual de Activación:**
   - Mientras exista al menos un check obligatorio pendiente, el botón inferior se mostrará opaco con un indicador de avance: *"4 de 5 completados"*.
   - Al marcar el 100%, el botón cambia a estado activo (color principal de Belo) con retroalimentación háptica en la app móvil.
