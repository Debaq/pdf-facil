# PDF Fácil

Alternativa a iLovePDF pensada para gente que se enreda con esas páginas: pocas opciones,
botones grandes y todo a la vista (miniaturas de cada página). Es una **PWA**: se abre en el
navegador y ofrece **Probar ahora** o **Instalar** (queda como aplicación y funciona sin internet).

Los PDF **nunca se suben a ningún servidor**: todo se procesa en el navegador.

## Qué hace

El menú tiene una fila de botones para filtrar por tema: **Más usadas** (lo que se ve al abrir, las 15 de esta primera
tabla), **Todas** y Ver, Organizar, Firmar, Convertir, Mejorar, Seguridad y QR. Cada herramienta está en un solo tema.
En el celular las tarjetas van en dos columnas, solo con ícono y nombre. Arriba quedan Recientes, Mis favoritas y el buscador.

Las más usadas:

| Grupo | Herramienta | Qué hace |
|---|---|---|
| Ver | Ver PDF | Visor para leer: todas las páginas en una columna, zoom (botones, Ctrl+rueda, pellizco), "Ajustar al ancho" / "Página entera", ir a una página, miniaturas e índice, **buscar palabras** (sin tildes ni mayúsculas, con "3 de 15" y resaltado), texto seleccionable, enlaces, imprimir, enviar y descargar. **Modo libro** para leer como en un lector de libros electrónicos: pantalla limpia y **el texto se acomoda al ancho de la pantalla, con la letra del tamaño que se quiera** (A− / A+); se pasa de pantalla tocando los lados (o deslizando, con las flechas, la barra espaciadora o la rueda) y tocar el centro muestra los controles (barra de avance, índice, buscar, fondo claro, sepia o noche). "Ver hoja original" muestra la página tal como es (con "Dos páginas" en pantallas anchas); las páginas sin texto (tapas, láminas) se ven como imagen y los PDF escaneados se abren directo como hojas. **Recuerda la página donde quedaste** en cada libro (solo en este equipo). Las páginas se dibujan solo cuando se ven (sirve para PDF de cientos de páginas). Abre solo los PDF de Recientes, los que se abren desde el sistema o se comparten, y el "Ver el resultado" de la pantalla de ¡Listo! |
| Armar | Juntar PDF | Varios PDF en uno, ordenando las tarjetas con el mouse o el dedo |
| | Ordenar páginas | Mover, girar y borrar páginas (con "Deshacer"). También **agregar una hoja en blanco** (del tamaño de la vecina), **agregar páginas de otro PDF o fotos** (se ven sus miniaturas, se elige cuáles y dónde) y **reemplazar una página** por otra de otro PDF o por una foto. Lo que no se toca conserva texto y enlaces |
| | Sacar páginas | Elegir páginas tocándolas (o escribiendo `1-3, 7`) → un PDF nuevo, o cada una por separado en un .zip |
| Firmar y escribir | Firmar | Dibujar la firma (con **Deshacer trazo** y Borrar todo; o subir una foto de ella, se le quita el fondo) y ponerla donde se toque; **"Usar otra vez"** la vuelve a poner en cualquier página, y las firmas usadas en la sesión aparecen en "Mis firmas" aunque no se hayan guardado; "Poner en todas las páginas". Guarda hasta 5 firmas en el equipo (lista con miniaturas, borrar una o todas). Sellos de timbre: Recibido (con fecha), Copia fiel, Aprobado, Pagado y Nombre + RUT |
| | Escribir en el PDF | Texto (tamaño y color), fecha de hoy, marcas ✓ y ✗, resaltador (amarillo, el texto sigue legible), flechas y notas tipo post-it, **imagen** (logo, timbre o foto del equipo: se corrige la orientación y se achica si es enorme) y **código QR** (de un enlace o texto); para rellenar formularios. **Deshacer / Rehacer** (botón o Ctrl+Z, hasta 60 pasos) y **Mis datos** (nombre, RUT, dirección… guardados solo en este equipo, un toque los pone como texto) |
| | Numerar páginas | Posición en una hoja de ejemplo, formatos "1", "Página 1", "1 de 10"…, saltar portada, vista previa en vivo |
| | Marca de agua | "CONFIDENCIAL", "COPIA"… grande en diagonal o repetida, color e intensidad, vista previa en vivo |
| Convertir | Fotos a PDF | Fotos/escaneos a PDF (A4, Carta o tamaño de la foto; respeta la orientación del celular) |
| | Word o Excel a PDF | .docx (Word) y .xlsx/.ods (Excel) a PDF **con texto real** (seleccionable, nítido, liviano; tildes y ñ). Word: docx-preview arma las hojas y se escribe el PDF página por página (viñetas y números, tablas, bordes y fondos, fotos, timbres y logos flotantes en su lugar de la hoja, encabezado y pie), tamaño "como el documento", A4 o Carta; corta las páginas sin partir líneas, filas ni fotos. Excel: se eligen las hojas; cada una se ajusta al ancho (vertical u horizontal solo; si es demasiado ancha se reparte en varias hojas), las filas no se parten y el encabezado se repite en cada página. Vista previa real antes de crear. Aviso de que es aproximado. .doc/.xls/.odt antiguos: mensaje claro |
| | PDF a fotos | Cada página como JPG o PNG (normal 150 ppp / alta 300 ppp) |
| | Texto buscable (OCR) | Lee las letras de un escaneo (español) y agrega una capa de texto invisible: la hoja se ve igual pero se puede buscar y copiar |
| Ajustar | Achicar PDF | **Solo las fotos** (recomendado: el texto queda nítido) o **toda la página como foto** (escaneos). Muestra el peso estimado de cada nivel antes de achicar y deja descargar solo si conviene. También "que pese menos de…" (1, 2, 5, 10 MB o el que pongas): prueba niveles y deja la mejor calidad que cumple |
| | Recortar márgenes | Recuadro con asas sobre la hoja, "Quitar bordes blancos solo", igual en todas o cada página distinta |
| | Contraseña | Si el PDF tiene contraseña, la quita (sabiéndola); si no, le pone una (AES-256) |

**Las demás** (se ven en "Todas" o en su tema):

| Herramienta | Qué hace |
|---|---|
| Crear QR | Códigos QR sin internet: **enlace o texto**, **tarjeta de presentación** (al escanearlo el celular ofrece guardar el contacto), **WiFi** (se conecta solo), **WhatsApp** (abre el chat con un mensaje listo), **ubicación** (abre el mapa), **evento** (se agrega al calendario), **correo** y **SMS**. **Color** del código y **logo al centro** (con corrección de errores alta). Vista previa en vivo y texto debajo opcional. Se puede **mostrar en grande** en la pantalla (para que otro lo escanee), bajar como **imagen PNG**, como **cartel para pegar** (título grande, instrucción, el código y los datos: red y clave del WiFi, fecha y lugar del evento…), como **hoja para imprimir y recortar** (1, 6, 12 o 24 por hoja, A4 o Carta, vectorial) o, para contactos, como **10 tarjetas de presentación** de 8,5 × 5,5 cm por hoja (simple o con color, una cara o dos caras con el código atrás). Los últimos quedan en "Mis QR" (solo en este equipo) |
| Leer QR | Ve **qué dice un código QR antes de abrirlo**. Lo lee con la **cámara en vivo** (celular o webcam), desde una **foto o captura** o **dentro de un PDF** (revisa todas las páginas y lista cada código con su página). Lo explica en simple según el tipo: **enlace** (muestra el sitio al que lleva y avisa si es http, acortado, con caracteres raros o una IP), **contacto** (botón para guardarlo como .vcf), **WiFi** (red, tipo y clave con mostrar/ocultar y copiar), **WhatsApp, teléfono, SMS, correo, ubicación y evento** (.ics) o **texto**. Nunca abre nada solo. Usa el lector del navegador si lo tiene; si no, jsQR (Apache-2.0, `vendor/jsqr`), cargada solo cuando hace falta. Los últimos 10 quedan en "Leídos hace poco" (solo en este equipo, con botón para borrar) |
| Etiquetas con QR | Una hoja de **etiquetas adhesivas donde cada una lleva un QR distinto**, a partir de una lista: la pegas (también copiada de Excel) o subes un **Excel / ODS / CSV**. Eliges qué columna(s) van en el QR (enlace, código, o varias juntas) y hasta 3 líneas de texto; puede numerar sola si no hay códigos. Hojas A4 (3×7, 3×8, 2×7, 2×4, 4×10, 5×13), Carta (3×10, 2×10) o **personalizada** (filas, columnas y márgenes). Vista previa real de la primera hoja, aviso si un texto es demasiado largo, "empezar en la etiqueta N" para reutilizar hojas a medias y líneas de corte opcionales. PDF con QR vectorial; imprime al 100 % |
| Escanear | Foto de una hoja (en el celular abre la cámara; en el PC usa la webcam en vivo, con contorno cuando ve la hoja): detecta la hoja sola, 4 esquinas con lupa para ajustar, la endereza y la limpia (documento B/N, boleta de letra pálida, gris, color u original, con brillo y contraste) con vista previa en vivo, quitando dedos y sombras de los bordes. "Escanear varias seguidas": foto tras foto sin editor (cámara abierta en el PC; "Siguiente foto" en el celular), ajustes al final y cédulas directo a una hoja a tamaño real. Hojas dobladas o curvas: doble clic sobre un borde agrega un punto que sigue el borde real. Varias hojas, ordenables, y PDF en A4/Carta. Casilla "Que se pueda buscar y copiar el texto" (OCR en español al crear el PDF, con capa de texto invisible; si no se puede descargar el lector, el PDF sale igual sin texto y avisa). "Separar en dos": libro o cuaderno abierto → una página por lado, con el lomo detectado solo y la línea de corte arrastrable; se puede deshacer |
| Rellenar formulario | Recuadros celestes sobre los campos reales del PDF (texto, casillas, opciones, listas). Opción "que no se pueda cambiar después". Si el PDF no tiene campos, ofrece abrirlo en "Escribir en el PDF". "Rellenar con mis datos" empareja nombre, RUT, dirección, etc. con los campos (sin pisar lo ya escrito) y avisa si el RUT parece mal |
| Tapar datos | Recuadros negros arrastrando sobre la hoja, o "buscar y tapar" un dato en todas las páginas. Lo tapado se borra de verdad: esas páginas quedan como imagen y se quitan los datos ocultos del archivo |
| Varias páginas por hoja | Para imprimir ahorrando papel: 2, 4, 6 o 9 páginas por hoja, o "Folleto" (doble faz, doblado al medio, con las páginas en el orden correcto y en blanco para completar). Hoja A4 o Carta, orientación automática, borde fino opcional, vista previa en vivo y aviso de cuántas hojas se usarán. Respeta las páginas giradas |
| Comparar dos versiones | Eliges el PDF anterior y el nuevo; compara el texto palabra por palabra (aunque cambien los saltos de línea) y muestra un resumen ("12 cambios: 7 agregados, 5 quitados, en las páginas 1 y 3") y las dos versiones lado a lado con lo quitado en rojo y lo agregado en verde. Botones "Cambio anterior / siguiente". Si un PDF es un escaneo (sin texto), ofrece comparar las hojas como imagen y marca las zonas distintas. Opcional: descargar un informe en PDF |

**Compartir desde el celular:** con la app instalada, en WhatsApp, el correo o Archivos se elige Compartir → "PDF Fácil" y el PDF (o la foto) llega al menú ("Abriste X. ¿Qué quieres hacer?"). Funciona con `share_target` en `manifest.webmanifest`; `sw.js` recibe el POST a `./compartir`, guarda los archivos en una caché temporal (`compartido-pdffacil`) y redirige a `./?compartido=1#/menu`; `js/app.js` los recupera, los borra de esa caché y limpia la marca de la dirección. Necesita Chrome/Edge en Android (iOS no lo soporta).
| Limpiar escaneos | Detecta las hojas en blanco (ignora el ruido y las sombras del escáner) y las marca para quitarlas; tocar una página cambia si se quita. Mide la inclinación de cada página y endereza las torcidas (más de 0,4°) rehaciéndolas como imagen a 200 ppp; las demás páginas se copian tal cual |
| Sacar las fotos | Encuentra las imágenes incrustadas en el PDF (ignora máscaras y las menores de 64 px). Los JPEG salen idénticos al original; las demás, como PNG. Se bajan una a una o todas en un .zip. Si no hay fotos, sugiere "PDF a fotos" |
| Partir PDF | Divide un PDF en partes de páginas seguidas, de tres formas: **por peso** (que no superen 5, 10, 20, 25 MB u otro; avisa si una sola página ya pesa más que el máximo), **cada N páginas** (por ejemplo de a 2) o **por capítulos** según el índice del PDF (cada capítulo con su título en el nombre del archivo). Muestra la lista de partes antes de descargar y entrega un .zip |
| Quitar datos ocultos | Muestra y quita título, autor, programa, fechas, metadatos XMP, archivos adjuntos, JavaScript y (si se marca) comentarios. Después comprueba que de verdad no quedan |
| Reparar PDF | Para PDF que no abren: qpdf reconstruye el archivo; si no alcanza, pdf.js recupera las páginas como imagen (el texto deja de ser texto) |
| PDF/A para archivar | Para plataformas (del Estado, trámites) que piden PDF/A. Muestra en simple qué tiene el PDF (fuentes incrustadas, restricciones, JavaScript, adjuntos, acciones, multimedia, formularios, colores CMYK). Modo "Mantener el texto": agrega metadatos XMP `pdfaid` part 2 / conformance B (coherentes con Info), OutputIntent GTS_PDFA1 con el perfil sRGB2014 (`vendor/icc/`, ICC), ID de archivo, y quita JavaScript, acciones prohibidas, adjuntos y multimedia. Modo "Como imagen": cada hoja a 200 ppp (JPEG) + lo mismo; es el único si faltan fuentes. Comprueba el resultado, pero **no certifica**: es una versión básica apuntando a PDF/A-2b (no valida estructura interna de fuentes ni de contenido; los colores CMYK/gris dependen del perfil) |
| Encabezado y pie de página | Texto arriba y/o abajo (izquierda/centro/derecha) con nombre del documento, fecha y "Página X de Y"; letra chica o mediana, saltar la portada, vista previa en vivo; texto real, respeta páginas giradas |
| Igualar tamaño de hojas | Deja todas las hojas en A4, Carta o como la primera (verticales/horizontales según cada una), sin deformar; avisa cuántas tienen otro tamaño |
| Blanco y negro para imprimir | Pasa a grises: "texto nítido" (reescribe colores e imágenes, el texto sigue siendo texto; si el PDF no se puede, cae solo a imagen) o "como imagen" (200 ppp); vista previa antes/después |
| Índice o marcadores | Crea el índice lateral del PDF (título → página), con miniaturas para elegir el destino y "Sugerir" a partir de los títulos del texto; muestra y reemplaza el índice existente |
| PDF a texto o Word | Muestra el texto por página, lo copia, y lo baja como .txt o .docx básico (párrafos, títulos en negrita); OCR solo para páginas sin texto |
| Leer en voz alta | speechSynthesis del navegador (local) con voz en español, resalta el párrafo en la hoja; reproducir/pausa, anterior/siguiente, velocidad, empezar desde una página; OCR para escaneos |
| Firmar con certificado | Firma digital real con tu certificado .p12/.pfx (clave RSA): se abre con su clave (solo en el equipo, no se guarda), muestra a nombre de quién está (nombre, RUT, emisor, vigencia) y avisa si venció. Firma PDF con `adbe.pkcs7.detached` (SHA-256) como actualización incremental: el PDF original no se toca, y si ya tenía firmas siguen válidas. Opcional: recuadro visible ("Firmado digitalmente por…", fecha, y tu firma dibujada) en la página y esquina que elijas. Si el PDF tiene contraseña pide quitarla antes. Es una firma que prueba integridad e identidad del certificado; que sea Firma Electrónica Avanzada depende de quien emitió el certificado |
| Varios PDF a la vez | Eliges varios PDF (arrastrar o elegir; tarjetas con nombre, páginas y peso, se puede quitar uno), una sola acción y se aplica a todos: Achicar (mismas opciones que "Achicar PDF", "Bastante" por defecto; si no reduce un archivo se deja el original), Numerar páginas, Marca de agua o Poner contraseña (la misma para todos, escrita dos veces). Muestra "Archivo 3 de 10: …" mientras trabaja y baja todo en un .zip (o el PDF suelto si sale uno solo). Al final, un resumen por archivo (pesos antes/después al achicar); un error en un PDF, por ejemplo uno con contraseña ("saltado"), no detiene a los demás. Reutiliza `achicarImagenes`/`achicarPaginas`, `numerarPdf` y `marcaPdf`, exportadas por las herramientas individuales |
| Verificar firmas | Abre un PDF recibido y dice si tiene firmas digitales (puede haber varias): a nombre de quién (nombre, RUT, organización), quién emitió el certificado, vigencia (y si estaba vigente al firmar), fecha, motivo y lugar. Comprueba de verdad que el documento no cambió: calcula el hash de los bytes que cubre la firma (SHA-1/256/384/512 según el PKCS#7), lo compara con el resumen firmado y verifica la firma RSA con la clave del certificado (`adbe.pkcs7.detached`, `ETSI.CAdES.detached` y `adbe.pkcs7.sha1`). Avisa si el archivo tuvo cambios después de firmar (otra firma, anotaciones). Si no hay firmas lo dice claro (una firma dibujada no es digital). No puede saber si el emisor es de confianza (no hay lista de autoridades): lo avisa suave. Descarga un informe corto en PDF. No verifica claves de curva elíptica ni RSA-PSS (lo informa como "no se pudo comprobar") |

**Seguir con otra herramienta:** al terminar cualquier herramienta, "Seguir con este PDF en otra herramienta" lleva el resultado al
menú (por ejemplo: juntar → numerar → firmar → achicar) sin tener que volver a cargarlo. Las herramientas que no sirven para ese
archivo se ven apagadas.

Firmar, escribir, numerar y la marca de agua respetan las páginas giradas (lo que se ve en pantalla es lo que queda en el PDF).

**Zoom en la hoja** (Firmar, Escribir, Tapar datos, Rellenar formulario, Recortar, Numerar, Marca de agua, Encabezado y Leer en voz alta):
botones − / + y "Ver la hoja entera", Ctrl+rueda en el PC, y en el celular **pellizcar o mover la hoja con dos dedos**
(un dedo sigue siendo para dibujar, tapar o mover lo puesto). En el celular la hoja se ajusta al ancho de la pantalla,
Tapar y Recortar muestran la hoja antes que las opciones, y al poner un texto la hoja se acerca sola para escribir con letra legible.
La ventana de **firma** ocupa toda la pantalla en el celular (más cómodo con el teléfono horizontal).
En el celular vertical, Firmar, Escribir, Tapar datos y Recortar usan **pantalla fija**: la página no se desplaza; arriba quedan
las herramientas, al medio la hoja ocupa todo el alto libre y abajo una sola fila de botones (en Tapar y Recortar las opciones
van debajo de la hoja, en un recuadro con su propio desplazamiento).

Cada herramienta sigue los mismos 3 pasos visibles arriba: **1 Elige → 2 Revisa → 3 Descarga**.

## Probar en este equipo

```bash
./servir.sh        # http://localhost:8080
```

`localhost` cuenta como sitio seguro, así que ahí también se puede instalar.

## Publicarlo para otras personas

Publicado en **https://debaq.github.io/pdf-facil/** (GitHub Pages, rama `main`).

Es un sitio estático: sirve cualquier hosting con **https** (GitHub Pages, Netlify, Cloudflare Pages…).
Todas las rutas son relativas, así que funciona también en una subcarpeta (`usuario.github.io/pdf-facil/`).

**Después de cambiar cualquier archivo**, regenerar la lista de archivos sin internet:

```bash
node scripts/precache.mjs
```

Eso reescribe `sw.js` y `sw-precache.js` con una versión nueva. La app instalada busca actualizaciones al abrirse, al volver a
su ventana y cada 30 minutos; cuando llega una, se recarga sola (si la persona está a mitad de un trabajo, espera a que vuelva al
menú). La versión en uso se ve al pie del menú.

## Cómo está hecho

- Sin compilación: HTML + CSS + módulos JS nativos.
- `js/app.js`: portada (probar/instalar), menú, navegación por `#/herramienta`, "Abrir con…" desde el sistema (`file_handlers`).
- `js/ui.js`: piezas comunes (zona para soltar archivos, ventanas de "trabajando" y "¡listo!", opciones grandes, arrastrar para ordenar).
- `js/pdf.js`: lectura con pdf.js (miniaturas, que se dibujan solo cuando aparecen en pantalla) y escritura con pdf-lib. Los PDF con restricciones (cifrados sin contraseña de apertura) se desbloquean con qpdf antes de escribirlos.
- `js/viewer.js`: página en grande + tira de miniaturas; convierte lo que se ve en pantalla a coordenadas del PDF (incluye páginas giradas).
- `js/scan.js`: motor del escáner sin librerías (detección de la hoja por umbral de Otsu + componente conexa, homografía para enderezar, y "luz del papel" por bloques para quitar sombras).
- `js/editor.js` + `js/firma-pad.js`: firmar y escribir. `js/misdatos.js`: Mis datos (localStorage `pdffacil.misdatos`). `js/compress.js`: achicar solo las imágenes. `js/qpdf.js`: contraseñas.
- `js/tools/*.js`: una herramienta por archivo.
- `sw.js` + `sw-precache.js`: funcionamiento sin internet.

Librerías incluidas en `vendor/` (sin CDN, para que funcione sin internet):
pdf.js 6.5 (Apache-2.0), pdf-lib 1.17 (MIT), node-forge 1.4 (BSD-3-Clause o GPLv2; solo se carga al usar "Firmar con certificado"), SortableJS 1.15 (MIT), JSZip 3.10 (MIT/GPLv3),
qpdf 12.2 vía @neslinesli93/qpdf-wasm (Apache-2.0), tesseract.js 7 + datos `spa` best_int (Apache-2.0),
docx-preview 0.4.1 (Apache-2.0) y SheetJS Community Edition 0.20.3 `xlsx.core` (Apache-2.0), que se cargan solo al usar "Word o Excel a PDF" (`vendor/office/`, ~0,6 MB, guardados para usar sin internet; licencias en `LICENSE-*` de esa carpeta).

El lector de letras del OCR (`vendor/tesseract`, ~14 MB, aunque cada equipo descarga solo ~6 MB) no se guarda al instalar:
se descarga la primera vez que se usa "Texto buscable" y desde ahí queda guardado.

## Límites conocidos

- PDF con contraseña: no se abren (se avisa).
- "Achicar" no achica PDF que son solo texto (ya son livianos; lo avisa). Imágenes CMYK, con máscaras de color o en formatos de escáner (JBIG2/CCITT) se dejan tal cual.
- Word o Excel a PDF: es una conversión aproximada (no usa Word): diseños complejos (columnas, cuadros de texto, SmartArt, gráficos, encabezados especiales) pueden cambiar; las letras usan fuentes estándar del PDF (Helvetica, Times, Courier) y se sustituyen los símbolos raros; Excel sin colores ni bordes propios (se dibuja una grilla suave); .doc/.xls/.odt antiguos no se leen.
- OCR: solo español; tarda unos segundos por página.
- Fotos HEIC de iPhone: Chrome/Edge en Windows no las leen; se avisa.
- Firefox de escritorio no instala PWA (se puede usar con "Probar ahora").

## Licencia

PDF Fácil es software libre: puedes usarlo, estudiarlo, compartirlo y modificarlo bajo los términos de la
[GNU General Public License v3.0](LICENSE) (o, a tu elección, cualquier versión posterior).

Las librerías de `vendor/` mantienen sus propias licencias (ver arriba), todas compatibles con GPLv3.

