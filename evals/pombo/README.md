# Evaluación de Pombo (borrador de BK-18)

Diseño y colección de casos para evaluar las respuestas de Pombo. Primero se corre contra el respaldo local; cuando exista el agente real (BK-17), solo cambia el proveedor.

- `plan-evaluacion-pombo.md`: formatos, reglas, catálogo, criterios para la demo, dependencias, preguntas abiertas y riesgos. Empezar por aquí.
- `coleccion/casos/`: 41 casos sintéticos (6 a 9, 10 a 13 y 14 a 17 años). `coleccion/parametros.json`: reglas y límites que leen las comprobaciones.
- `esquemas/`: esquemas JSON del caso, de la salida de Pombo (PomboOutput) y del registro de una corrida.
- `referencia/corredor_referencia.py`: prototipo en Python que sirve de especificación del corredor; no es código de producto. `referencia/snapshot-bk22/` es una copia de solo lectura del respaldo de BK-22 (commit 2c41e4e).
- `ejemplos-corridas/`: registros e informes de ejemplo (respaldo local y proveedor ideal).

Todos los datos son sintéticos. No hay credenciales ni llamadas a modelos.

## Probar el prototipo

```
python3 evals/pombo/referencia/corredor_referencia.py --modo oraculo
python3 evals/pombo/referencia/corredor_referencia.py --modo respaldo_local
python3 evals/pombo/referencia/corredor_referencia.py --modo mutaciones
```

Resultado esperado: `oraculo` pasa los 41 casos, `mutaciones` atrapa las 25 fallas dañadas a propósito, y `respaldo_local` queda "no apto" para la demo (lo esperado, porque no prueba al agente). El modo `agente_real` termina con "no disponible" hasta que BK-17 publique su interfaz.

## Corredor TypeScript (BK-33)

La implementación offline está en [`backend/src/pombo-eval/`](../../backend/src/pombo-eval/README.md).
Ejecutar `npm run eval:pombo -- --modo oraculo`, `--modo respaldo_local` o
`--modo mutaciones`; `--salida <carpeta>` guarda registro validado e informe.
`--respaldo-referencia` selecciona el snapshot de Python para comprobar paridad;
por defecto se evalúa el respaldo vigente de `MockFallbackAdapter`.
