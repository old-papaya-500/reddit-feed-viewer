# 📦 Guía de Descarga Concurrente de Multimedia (Paso Opcional)

Esta guía documenta las herramientas CLI opcionales en **Node.js puro** (cero dependencias externas) para archivar localmente imágenes, galerías, videos `.mp4`, posts de texto `.md` y GIFs/imágenes embebidos en comentarios, e integrarlos automáticamente al dataset consolidado del visor **Reddit Archiver & Feed Viewer**.

---

## 1. Arquitectura en Dos Scripts (+ Alias Retrocompatible)

La descarga física de archivos multimedia es **100% opcional** y está desdoblada en dos utilidades independientes para que puedas archivar únicamente lo que necesites:

| Script | Entrada principal | Qué descarga / genera | Concurrencia (`-c`) |
|---|---|---|---|
| **`descargar_media_post.js`** | `<dataset>.json` (generado por `buscar.js`) | Imágenes individuales, galerías completas, videos `.mp4`, posts de texto en `.md`, `master.json` y `resumen_descargas.json`. | Por defecto `3` (rango `1..6`) |
| **`descargar_media_comments.js`** | `<dataset>_comentarios.json` (generado por `scrapear_comentarios.js`) | Imágenes y GIFs embebidos en comentarios (`media_urls` + URLs directas en `body`), `media_comments.json` y `resumen_descargas_comentarios.json`. | Por defecto `4` (rango `1..8`) |
| **`descargar_contenido.js`** | Alias retrocompatible | Redirige automáticamente a `descargar_media_post.js` manteniendo compatibilidad con comandos previos. | Igual a `descargar_media_post.js` |

---

## 2. Multimedia de Publicaciones (`descargar_media_post.js`)

Recorre las publicaciones de un JSON de `buscar.js`, enriquece metadatos faltantes en lotes de 50 contra Arctic Shift (`/api/posts/ids`), descarga los archivos multimedia en paralelo y vincula automáticamente el conteo de comentarios si detecta `<dataset>_comentarios.json` en la misma carpeta.

### Uso

```bash
# Modo interactivo (descubre archivos JSON en el directorio actual y en resultados/*):
node descargar_media_post.js

# Modo CLI con concurrencia personalizada:
node descargar_media_post.js --input resultados/<carpeta>/argentina_2026_01.json --concurrency 4

# Prueba rápida acotada a las primeras 15 publicaciones:
node descargar_media_post.js --input resultados/<carpeta>/argentina_2026_01.json --limit 15

# Ver ayuda completa:
node descargar_media_post.js --help
```

### Flags disponibles

| Flag | Descripción |
|---|---|
| `--input <archivo>` | Ruta al archivo JSON de publicaciones generado por `buscar.js`. |
| `--concurrency, -c <num>` | Hilos de descarga en paralelo (por defecto `3`, máximo `6`). |
| `--outdir <carpeta>` | Directorio base de salida (por defecto `descargas/<nombre_archivo>/`). |
| `--limit <num>` | Límite opcional de publicaciones a procesar (útil para pruebas). |
| `--help, -h` | Muestra el resumen de opciones y sale. |

### Reanudación automática (Checkpoints)
- Guarda el progreso cada **10 publicaciones** y de forma segura al presionar **`Ctrl+C`** en `.<nombre>_descarga_posts_checkpoint.json`.
- Al volver a ejecutar el script sobre el mismo dataset, omite las publicaciones ya procesadas y evita re-descargar archivos existentes en disco (idempotente).

---

## 3. Imágenes y GIFs en Comentarios (`descargar_media_comments.js`)

Lee archivos `*_comentarios.json` mediante un **lector JSON en streaming** (apto para archivos de cientos de MB sin agotar la RAM), extrae todas las URLs directas de imágenes/GIFs (`i.redd.it`, `preview.redd.it`, `media.giphy.com`, `i.imgur.com`, etc.) tanto desde `media_urls` como desde el texto `body` (incluyendo conversión automática de tokens nativos `![gif|img](giphy|<ID>...)` a `https://i.giphy.com/media/<ID>/giphy.gif` cuando el JSON de entrada no trae `media_urls`, evitando descargas duplicadas en datasets actuales) y los archiva localmente.

### Uso

```bash
# Modo interactivo (descubre archivos *_comentarios.json en el directorio y en resultados/*):
node descargar_media_comments.js

# Modo CLI en paralelo:
node descargar_media_comments.js --input resultados/<carpeta>/argentina_2026_01_comentarios.json --concurrency 4

# Prueba rápida acotada:
node descargar_media_comments.js --input resultados/<carpeta>/argentina_2026_01_comentarios.json --limit 20

# Ver ayuda completa:
node descargar_media_comments.js --help
```

### Flags disponibles

| Flag | Descripción |
|---|---|
| `--input <archivo>` | Ruta al archivo `*_comentarios.json` generado por `scrapear_comentarios.js`. |
| `--concurrency, -c <num>` | Hilos de descarga en paralelo (por defecto `4`, máximo `8`). |
| `--outdir <carpeta>` | Directorio base de salida (por defecto `descargas/<dataset>/`). |
| `--limit <num>` | Límite opcional de comentarios con multimedia a descargar. |
| `--help, -h` | Muestra el resumen de opciones y sale. |

### Reanudación automática (Checkpoints)
- Guarda el progreso cada **20 comentarios** y al presionar **`Ctrl+C`** en `.<nombre>_descarga_comments_checkpoint.json`.
- Al relanzar, continúa automáticamente desde el último comentario procesado.

---

## 4. Estructura de Carpetas Generada

```text
descargas/<nombre_dataset>/
  ├── master.json                        <-- Manifiesto de publicaciones + rutas locales de media
  ├── media_comments.json                <-- Manifiesto de imágenes/GIFs en comentarios
  ├── resumen_descargas.json             <-- Estadísticas de descarga de posts
  ├── resumen_descargas_comentarios.json <-- Estadísticas de descarga de comentarios
  ├── posts_texto/                       <-- Posts de texto guardados en Markdown (.md)
  └── media/
        ├── imagenes/                    <-- Imágenes individuales de posts
        ├── galerias/                    <-- Galerías completas de posts
        ├── videos/                      <-- Videos nativos (.mp4) de posts
        └── comentarios/                 <-- Imágenes y GIFs embebidos en comentarios
```

---

## 5. Integración Automática con `consolidar_perfiles.js`

Al ejecutar el Paso 4 (`node consolidar_perfiles.js`), el consolidador escanea automáticamente los manifiestos `master.json` y `media_comments.json` junto con tus archivos de posts y comentarios, fusionando sin pérdida `post_type`, `text_file_path` y `media_files` dentro de `perfiles_usuarios.json`.

También podés pasarlos explícitamente por CLI:

```bash
node consolidar_perfiles.js --input argentina_2026_01.json,argentina_2026_01_comentarios.json,descargas/argentina_2026_01/master.json,descargas/argentina_2026_01/media_comments.json
```
