# Adaptación de los diseños aprobados

Esta carpeta recupera la interfaz de BK-14 y BK-15 para las vistas integradas.
No carga los scripts que simulan operaciones en los prototipos.

| Archivo | Fuente |
| --- | --- |
| `kids-stages.css` | `prototypes/kids/stages.css` |
| `kids-flow.css` | `prototypes/kids/request-flow.css` |
| `kids-vectors.css` | `prototypes/kids/vectors.css` |
| `padre.css` | `prototypes/padre/styles.css` |
| `pombo-face.svg` | `prototypes/kids/assets/pombo-face.svg` |
| `icons.js` | Catálogo `iconPaths` y función `vectorIcon` de `prototypes/kids/icons.js` |
| `avatars.js` | Catálogo y atribución originales de `prototypes/padre/avatars.js` |

`restored.css` adapta las clases existentes de la integración al diseño original.
`restored.js` sincroniza el indicador de navegación y el menú familiar.
`purchase-options.js` contiene las opciones de las tarjetas del pedido, con valores
del contrato vigente; no decide si una compra está permitida.

Las vistas siguen usando `kids.js`, `padre.js` y el cliente del backend. La
adaptación de avatares usa `/avatars/<id>.svg`, servido por el backend, en lugar
de las rutas relativas del prototipo. Se conserva la atribución visible.

Los HTML incluyen una revisión por contenido en las URLs de CSS/JS para que una
recarga muestre esta versión, sin mezclar scripts de la interfaz anterior.
