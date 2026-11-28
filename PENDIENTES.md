# Pendientes

Cosas anotadas tras probar la app en el celular (2026-11-27).

## Firmar

- **Borrar solo una parte de la firma al dibujarla.** Hoy solo existe "Borrar y empezar de nuevo" (borra todo) y no hay goma.
  Agregar "Deshacer trazo" (quita la última línea) y/o goma, y hacer más visible el botón de borrar.

- **No se puede volver a usar una firma después de quitarla de la hoja.** Pasos: crear una firma (sin marcar "Guardar"),
  ponerla en la página 1, borrarla con la ✗, ir a la página 2 → no hay forma de usarla de nuevo; "Firma" pide dibujar otra.
  Causa (js/editor.js): la firma se guarda solo en `lastSignature`, y su miniatura (`.sig-mini` en `refreshSigTools`) es
  una imagen, no un botón; `pickSignature()` (js/sellos.js) solo ofrece las guardadas en el equipo.
  Arreglo: que las firmas hechas en esta sesión se puedan volver a usar en cualquier página (miniatura tocable
  "Usar de nuevo" y que aparezcan en "Mis firmas" aunque no se hayan guardado), sin tener que dibujarla otra vez.
