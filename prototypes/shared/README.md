# Estilos compartidos · BK-26

Kids y Padre cargan `base.css` y después `refinements.css`, mediante rutas
relativas desde sus HTML. Se abren directamente con `file://`, sin servidor,
instalación ni conexión. Conservar la carpeta `shared/` junto a ambos prototipos
al copiar la demo.

- `base.css`: tokens originales de color y radio; reset, composición, tarjetas,
  botones, formularios, navegación y estilos adaptables compartidos.
- `refinements.css`: valores finales de superficie, borde y radio, Nunito,
  espaciados, sombras, componentes refinados y animaciones con reducción de
  movimiento. Se conserva el orden de cascada original para mantener el aspecto.
- `fonts/Nunito.ttf`: única copia local de la fuente variable; copyright y
  licencia SIL OFL en `fonts/OFL.txt` (texto original de Kids).

Editar aquí un token o patrón común actualiza los dos prototipos. Las hojas de
etapas, flujo de pedidos y vectores permanecen en Kids; `padre/styles.css`
conserva las adaptaciones de Padre, que pueden sobrescribir la base.
Las entradas Cachorro/Júnior/Urbano se regeneran con
`node prototypes/kids/build-entries.cjs` desde `kids/index.html`, que ya apunta aquí.

## Inventario de la extracción

`kids/styles.css` y `padre/kids-base.css` eran idénticos byte por byte, al igual
que `kids/refinements.css` y `padre/kids-refinements.css`. Se trasladaron sin
modificar las reglas a esta carpeta y se eliminaron las copias.
Los dos Nunito.ttf también eran idénticos; las licencias solo diferían en un
espacio final. La URL `fonts/Nunito.ttf` sigue resolviendo relativa a la hoja.

Los SVG de navegación e iconos usan motivos similares pero catálogos, marcado y
utilidades diferentes; no constituyen otra biblioteca idéntica que trasladar.
Se conservan para no modificar lógica o geometría. No se modifican avatares,
atribuciones, TyC, PDF ni los assets protegidos de la raíz.
