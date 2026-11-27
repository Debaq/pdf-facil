# PDF Fácil

Alternativa a iLovePDF pensada para gente que se enreda con esas páginas: pocas opciones,
botones grandes y todo a la vista (miniaturas de cada página). Es una **PWA**: se abre en el
navegador y ofrece **Probar ahora** o **Instalar** (queda como aplicación y funciona sin internet).

Los PDF **nunca se suben a ningún servidor**: todo se procesa en el navegador.

## Qué hace

El menú está en 4 grupos:

| Grupo | Herramienta | Qué hace |
|---|---|---|
| Armar | Juntar PDF | Varios PDF en uno, ordenando las tarjetas con el mouse o el dedo |
| | Ordenar páginas | Mover, girar y borrar páginas (con "Deshacer"); puede sumar páginas de otro PDF |
| | Sacar páginas | Elegir páginas tocándolas (o escribiendo `1-3, 7`) → un PDF nuevo, o cada una por separado en un .zip |
| Firmar y escribir | Firmar | Dibujar la firma (o subir una foto de ella, se le quita el fondo) y ponerla donde se toque; "Poner en todas las páginas" |
| | Escribir en el PDF | Texto (tamaño y color), fecha de hoy, marcas ✓ y ✗; para rellenar formularios |
| | Numerar páginas | Posición en una hoja de ejemplo, formatos "1", "Página 1", "1 de 10"…, saltar portada, vista previa en vivo |
| | Marca de agua | "CONFIDENCIAL", "COPIA"… grande en diagonal o repetida, color e intensidad, vista previa en vivo |
| Convertir | Fotos a PDF | Fotos/escaneos a PDF (A4, Carta o tamaño de la foto; respeta la orientación del celular) |
| | PDF a fotos | Cada página como JPG o PNG (normal 150 ppp / alta 300 ppp) |
| | Texto buscable (OCR) | Lee las letras de un escaneo (español) y agrega una capa de texto invisible: la hoja se ve igual pero se puede buscar y copiar |
| Ajustar | Achicar PDF | **Solo las fotos** (recomendado: el texto queda nítido) o **toda la página como foto** (escaneos). Muestra el peso estimado de cada nivel antes de achicar y deja descargar solo si conviene |
| | Recortar márgenes | Recuadro con asas sobre la hoja, "Quitar bordes blancos solo", igual en todas o cada página distinta |
| | Contraseña | Si el PDF tiene contraseña, la quita (sabiéndola); si no, le pone una (AES-256) |

Firmar, escribir, numerar y la marca de agua respetan las páginas giradas (lo que se ve en pantalla es lo que queda en el PDF).

Cada herramienta sigue los mismos 3 pasos visibles arriba: **1 Elige → 2 Revisa → 3 Descarga**.

## Probar en este equipo

```bash
./servir.sh        # http://localhost:8080
```

`localhost` cuenta como sitio seguro, así que ahí también se puede instalar.

## Publicarlo para otras personas

Es un sitio estático: sirve cualquier hosting con **https** (GitHub Pages, Netlify, Cloudflare Pages…).
Todas las rutas son relativas, así que funciona también en una subcarpeta (`usuario.github.io/pdf-facil/`).

**Después de cambiar cualquier archivo**, regenerar la lista de archivos sin internet:

```bash
node scripts/precache.mjs
```

Eso reescribe `sw-precache.js` con una versión nueva y la app instalada se actualiza sola la próxima vez que se abra con internet.

## Cómo está hecho

- Sin compilación: HTML + CSS + módulos JS nativos.
- `js/app.js`: portada (probar/instalar), menú, navegación por `#/herramienta`, "Abrir con…" desde el sistema (`file_handlers`).
- `js/ui.js`: piezas comunes (zona para soltar archivos, ventanas de "trabajando" y "¡listo!", opciones grandes, arrastrar para ordenar).
- `js/pdf.js`: lectura con pdf.js (miniaturas, que se dibujan solo cuando aparecen en pantalla) y escritura con pdf-lib. Los PDF con restricciones (cifrados sin contraseña de apertura) se desbloquean con qpdf antes de escribirlos.
- `js/viewer.js`: página en grande + tira de miniaturas; convierte lo que se ve en pantalla a coordenadas del PDF (incluye páginas giradas).
- `js/editor.js` + `js/firma-pad.js`: firmar y escribir. `js/compress.js`: achicar solo las imágenes. `js/qpdf.js`: contraseñas.
- `js/tools/*.js`: una herramienta por archivo.
- `sw.js` + `sw-precache.js`: funcionamiento sin internet.

Librerías incluidas en `vendor/` (sin CDN, para que funcione sin internet):
pdf.js 6.5 (Apache-2.0), pdf-lib 1.17 (MIT), SortableJS 1.15 (MIT), JSZip 3.10 (MIT/GPLv3),
qpdf 12.2 vía @neslinesli93/qpdf-wasm (Apache-2.0), tesseract.js 7 + datos `spa` best_int (Apache-2.0).

El lector de letras del OCR (`vendor/tesseract`, ~14 MB, aunque cada equipo descarga solo ~6 MB) no se guarda al instalar:
se descarga la primera vez que se usa "Texto buscable" y desde ahí queda guardado.

## Límites conocidos

- PDF con contraseña: no se abren (se avisa).
- "Achicar" no achica PDF que son solo texto (ya son livianos; lo avisa). Imágenes CMYK, con máscaras de color o en formatos de escáner (JBIG2/CCITT) se dejan tal cual.
- OCR: solo español; tarda unos segundos por página.
- Fotos HEIC de iPhone: Chrome/Edge en Windows no las leen; se avisa.
- Firefox de escritorio no instala PWA (se puede usar con "Probar ahora").

## Licencia

PDF Fácil es software libre: puedes usarlo, estudiarlo, compartirlo y modificarlo bajo los términos de la
[GNU General Public License v3.0](LICENSE) (o, a tu elección, cualquier versión posterior).

Las librerías de `vendor/` mantienen sus propias licencias (ver arriba), todas compatibles con GPLv3.

