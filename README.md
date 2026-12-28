# Pulido

Masterización y remasterización de canciones en el navegador. El audio se procesa en tu computadora y no se sube a ningún servidor. Sin dependencias ni instalación: HTML, CSS y JavaScript.

## Cómo usarlo

Cloná el repositorio y levantá un servidor local (necesita Python 3):

```bash
git clone https://github.com/gustavocord/pulido-mastering.git
cd pulido-mastering
python -m http.server 8765 --bind 127.0.0.1
```

Abrí <http://localhost:8765> en el navegador.

1. Arrastrá tu canción (WAV, MP3, FLAC, M4A u OGG, según lo que decodifique tu navegador).
2. Elegí un estilo.
3. Compará **Original** y **Masterizado** (tecla `B`; `Espacio` reproduce o pausa).
4. Descargá el resultado en WAV de 16 o 24 bits.

## Funciones

- **8 estilos:** Balance, Brasa, Cristal, Cinta, Raíz, Órbita, Pantalla y Golpe.
- **Referencia:** imita el balance tonal de otra canción que elijas (no copia dinámica, ancho estéreo ni volumen).
- **Masterizar o remasterizar:** detecta si el tema ya está masterizado; en ese caso procesa más suave e intenta reconstruir picos recortados.
- **Limpieza de ruido:** reducción de soplido y de zumbido de 50/60 Hz, cada una regulable.
- **Volumen final:** -14, -11 o -9 LUFS, con techo de -1 dB.
- **Comparación al mismo volumen** e intensidad ajustable.

## Cómo funciona

Limpieza (opcional) → ecualización → compresión en 3 bandas → saturación → imagen estéreo y ambiente → normalización de volumen (ITU-R BS.1770) y limitador con anticipación. El procesamiento corre en un Web Worker.

| Archivo | Contenido |
| --- | --- |
| `index.html`, `style.css` | Interfaz |
| `app.js` | Carga, reproducción, comparación y exportación |
| `dsp.js` | Motor de audio |
| `presets.js` | Parámetros de cada estilo |

## Estado y límites

- Probado con audio sintético en un navegador basado en Chromium. Falta validarlo de oído con material musical variado.
- Son reglas fijas de procesamiento, no inteligencia artificial.
- Los volúmenes altos (-9 LUFS) exigen mucho al limitador y pueden sonar aplastados.
- La limpieza de soplido funciona mejor si el tema tiene algún momento casi en silencio. No quita clics ni ruidos cambiantes.
- No exporta MP3.
