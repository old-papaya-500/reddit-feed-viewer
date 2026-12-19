# Reddit Archiver & Feed Viewer (Public Edition)

> 🌐 **English:** [Read the General Guide in English (`README.en.md`)](README.en.md)

Herramientas livianas en **Node.js puro** y **HTML5/JS estático** (cero dependencias externas) para buscar publicaciones de Reddit por rango de fechas, extraer árboles completos de comentarios, descargar multimedia concurrentemente (opcional) y explorar todo en un visor web offline con **Feed**, **Mapas de Calor de Actividad** (semanal y calendario) y **Perfiles de Usuario**.

---

## 📋 Requisitos

- **Node.js 18+** (solo módulos nativos, sin `npm install`).
- Navegador moderno para abrir `viewer/index.html` (100% offline).

---

## 🚀 Flujo de Trabajo

```text
1. [buscar.js]                          --> resultados/<dataset>_YYYYMMDD_HHMMSS/<dataset>.json (.csv, .md)
        ↓
2. [scrapear_comentarios.js]            --> (misma carpeta) <dataset>_comentarios.json
        ↓
3a. [descargar_media_post.js] (Opcional)--> descargas/<dataset>/master.json + posts_texto/ + media/
3b. [descargar_media_comments.js] (Opc.)--> descargas/<dataset>/media_comments.json + media/comentarios/
        ↓
4. [consolidar_perfiles.js]             --> resultados/consolidados/perfiles_YYYYMMDD_HHMMSS/perfiles_usuarios.json
        ↓
5. [viewer/index.html]                  --> Visor Web Offline (Feed, Actividad 7x24 y Calendario, perfiles y comentarios)
```

---

## 🛠️ Uso Rápido

Todos los scripts tienen **modo interactivo** (ejecutándolos sin argumentos) o **CLI**:

### 1. Buscar Publicaciones en Paralelo (`buscar.js`)
Extrae publicaciones en paralelo respetando horario argentino (**ART, UTC-3**) con particionado temporal (`--shard mes|semana|dia`), hasta **20 hilos concurrentes** (`-c`, por defecto `3`), diagnóstico inteligente de errores `HTTP 422` (distinguiendo sobrecarga temporal vs. parámetros inválidos), soporte de encabezado `Retry-After`, enfriamiento global compartido ante `422/429`, reanudación por partición (`--resume`) y filtro opcional por flair. Genera `.json`, `.csv` (UTF-8 BOM compatible con Excel) y `.md` (opcional con `--no-md`) dentro de una carpeta única en `resultados/`.

```bash
# Modo interactivo:
node buscar.js

# Mes completo (por defecto r/argentina, enero 2026):
node buscar.js --sub argentina --mes 1 --anio 2026

# Historial multi-año en paralelo (ej. 5 años particionados por mes, 10 hilos, sin .md):
node buscar.js --sub argentina --anio-desde 2021 --anio-hasta 2025 --shard mes -c 10 --no-md

# Reanudar una corrida pausada con Ctrl+C:
node buscar.js --resume "resultados/<carpeta_de_corrida>"
```

### 2. Extraer Árbol de Comentarios en Paralelo (`scrapear_comentarios.js`)
Recorre las publicaciones extraídas en paralelo (`-c 3` por defecto, hasta **`20`** hilos) y descarga el árbol jerárquico completo de comentarios (`depth`, `parent_id`, `author`, `score`, `body`) preservando el cuerpo de texto del post (`post_selftext`). Utiliza checkpoints incrementales *append-only* `.jsonl` (con resguardo automático ante cortes abruptos sin salto de línea final) para pausar con `Ctrl+C` y reanudar, y modo ligero opcional (`--lite`) para ahorrar ~70% de espacio en disco.

```bash
node scrapear_comentarios.js
# o por CLI con concurrencia personalizada:
node scrapear_comentarios.js --input resultados/<carpeta>/argentina_2026_01.json -c 6
```

### 3. Descarga Concurrente de Multimedia (Opcional)
El archivado físico de multimedia es **100% opcional** y está desdoblado en dos scripts independientes con concurrencia en paralelo y pausa/reanudación por checkpoint (`Ctrl+C`):

- **`descargar_media_post.js` (posts):** descarga imágenes individuales, galerías completas y videos `.mp4`, guarda los posts de texto en `.md` y genera `descargas/<dataset>/master.json` (`-c 3` por defecto, hasta `6`). *(Nota: `descargar_contenido.js` se mantiene como alias retrocompatible).*
- **`descargar_media_comments.js` (comentarios):** escanea `*_comentarios.json`, descarga imágenes y GIFs embebidos (incluyendo fallback automático para tokens nativos de Giphy cuando el JSON no incluye `media_urls`) en `descargas/<dataset>/media/comentarios/` y genera `media_comments.json` (`-c 4` por defecto, hasta `8`).

```bash
# Multimedia de publicaciones (modo interactivo o CLI):
node descargar_media_post.js
node descargar_media_post.js --input resultados/<carpeta>/argentina_2026_01.json --concurrency 4

# Imágenes y GIFs en comentarios (modo interactivo o CLI):
node descargar_media_comments.js
node descargar_media_comments.js --input resultados/<carpeta>/argentina_2026_01_comentarios.json --concurrency 4
```

### 4. Consolidar Dataset para el Visor (`consolidar_perfiles.js`)
Combina los archivos de publicaciones, comentarios y manifiestos de multimedia (`master.json` / `media_comments.json`) en un único archivo JSON unificado listo para cargar en el visor. Utiliza lectura en streaming y 32 particiones temporales en disco para consolidar datasets grandes con bajo consumo de RAM.

```bash
node consolidar_perfiles.js
```

### 5. Validar JSON Masivos (`validar_json.js`)
Verifica la integridad de archivos JSON grandes por streaming sin agotar la memoria RAM:

```bash
node validar_json.js resultados/consolidados/<carpeta>/perfiles_usuarios.json
```

---

## 🌐 Visor Web de Feed, Actividad y Perfiles (`viewer/index.html`)

Abrí `viewer/index.html` directamente en tu navegador (doble clic, sin servidor):

- **Carga Streaming con Botón `✕ Cancelar carga`:** soporta archivos JSON de cientos de MB o varios GB sin congelar la interfaz, permitiendo abortar en cualquier momento (`✕ Cancelar carga` o tecla `Esc`) y preservando intacto cualquier dataset previamente cargado en memoria. Menú **`📁 Archivos ▾`** unificado (*Cargar JSON* + *Vaciar memoria*).
- **Configurador Amplio `🗂️ Armar Feed` + Detección de Rango de Fechas:** modal inicial en 2 pasos que detecta y muestra automáticamente el **período disponible en el JSON** (primer y último post o comentario en **ART UTC-3**, acotando `min`/`max` en los selectores de calendario), reabrible desde **`⚙️ Armar Feed`**, con botón **`❓ Cómo generar el JSON`**. Feed centrado al 90% del ancho con **barra de reordenamiento instantáneo** (`Fecha descendente`, `Fecha ascendente`, `Mayor score`, `Más comentados`, `Más polémicos`) e **indicador flotante de Mes y Año al scrollear**.
- **Sección `🕒 Actividad ▾` (Vista Diaria y Vista por Calendario):**
  - **`🕒 Vista diaria`:** dos mapas de calor semanales `7 días × 24 horas` (**ART UTC-3**) apilados para *Publicaciones* y *Comentarios*, con totales marginales (`Σ Día`, `Σ Hora`), escala relativa `min(>0)..max` y detección automática de franjas de 3 horas pico/valle (excluyendo bots utilitarios conocidos e incluyendo cuentas `[deleted]`).
  - **`📅 Vista por calendario`:** evolución día por día sobre fechas naturales (`YYYY-MM-DD`) que alterna automáticamente entre tarjetas mensuales grandes (`< 1 año`) y almanaques anuales de 12 mini-meses (`≥ 1 año`), con toggles independientes de *Publicaciones* y *Comentarios* (mostrando conteos `posts/comentarios` separados por barra cuando ambos están activos).
- **Sistema de Ayuda Contextual (`❓ Ayuda`):** botón global en el header que abre automáticamente la guía de la pantalla activa (`Feed`, `Actividad` o `Perfil de Usuario`) en un modal reutilizable con acordeones, botones `Expandir todo` / `Contraer todo` y bloques de código copiables.
- **Omnibox Unificado (`🔍 Buscar post o usuario...`):** buscá posts por título (`Enter`, con chip removible y resaltado `<mark>`) o saltá directo al perfil de cualquier usuario activo (también con prefijo `u/`), con historial de los **últimos 5 buscados recientemente** y botón **`Borrar historial`**.
- **Vista de Perfil de Usuario y Preservación de Scroll:** métricas individuales (KPIs), filtro *multiple-choice* por subreddit, barra de reordenamiento, línea de tiempo filtrable por Posts / Comentarios (con imágenes y GIFs de comentarios en vivo) y botón **`← Volver`** inteligente que restaura tu vista de origen y posición exacta de scroll.
- **Árbol de Comentarios Reconstruido e Imágenes/GIFs en Vivo:** al abrir cualquier publicación reconstruye el hilo completo con respuestas anidadas (incluyendo contenido `[deleted]` sin romper la jerarquía e hidratación bajo demanda para datasets `--lite` cuando *Offline* está en OFF) y renderiza en vivo imágenes directas, enlaces Markdown, **GIFs nativos de Giphy** (`![gif](giphy|<ID>|...)`, `giphy.com/gifs/...`) y **emotes de Reddit** (`![img](emote|...)` / `media_urls`), con fallback ante enlaces expirados y placeholder informativo en Modo Offline Estricto.
- **Modo Offline Estricto (`Offline: ON/OFF`):** evita cualquier petición externa a Internet.
- **Header Responsivo y Menú `🎨 Apariencia ▾`:** 4 estilos visuales (`Original`, `Editorial`, `OSINT`, `Nordic`), modo Claro / Oscuro y adaptación fluida en pantallas de escritorio, tablet y móvil.

---

## 📚 Documentación

- **[`README.en.md`](README.en.md):** General Guide in English (overview, 4-stage CLI quick start, offline viewer summary, and testing).
- **[`Documentation/GUIA_MULTIMEDIA.md`](Documentation/GUIA_MULTIMEDIA.md):** manual completo de las herramientas opcionales de descarga concurrente de multimedia (`descargar_media_post.js`, `descargar_media_comments.js` y `descargar_contenido.js`), flags CLI, checkpoints y estructura de salida.
- **[`Documentation/GUIA_FEED.md`](Documentation/GUIA_FEED.md):** guía detallada del Header, Omnibox, `Armar Feed`, criterios de ordenamiento (`Más comentados`, `Más polémicos`), cancelación de carga, rango de fechas disponible, modo Offline, píldora de fecha, árboles de comentarios e imágenes/GIFs embebidos en vivo.
- **[`Documentation/GUIA_ACTIVIDAD.md`](Documentation/GUIA_ACTIVIDAD.md):** guía completa de `🕒 Actividad ▾` (`Vista diaria` 7×24 y `Vista por calendario` mensual/anual, filtros híbridos, bandas pico/valle y escala relativa).
- **[`Documentation/GUIA_PERFILES.md`](Documentation/GUIA_PERFILES.md):** guía de la ficha de Perfil de Usuario, filtro *multiple-choice* por subreddit, KPIs y trazabilidad de respuestas.
- **[`CHANGELOG.md`](CHANGELOG.md):** historial de versiones y novedades del proyecto.

---

## 🧪 Pruebas Automatizadas y CI

La suite corre 100% offline en **Node.js puro** (cero dependencias) y se ejecuta automáticamente en **GitHub Actions** (`.github/workflows/ci.yml`) sobre Node.js 20, 22 y 24:

```bash
# Suite completa:
node tests/run_all_tests.js

# Ejecución selectiva según archivos modificados:
node tests/run_all_tests.js --changed
```

Valida sintaxis de todos los scripts `.js`, pruebas offline con mock de red para `buscar.js`, `scrapear_comentarios.js` y las herramientas de descarga multimedia (`descargar_media_post.js`, `descargar_media_comments.js`, `descargar_contenido.js`), el pipeline completo de consolidación y validación (`consolidar_perfiles.js` + `validar_json.js`), el motor analítico de `viewer/activity.js`, la integridad de IDs DOM, hojas CSS (`viewer/styles/*.css`) y contrato modular JS (`viewer/js/*.js`, `viewer/faq.js`, `viewer/activity.js`), los flujos de Feed/Actividad/Perfil/Omnibox/cancelación/imágenes en comentarios y las secciones contextuales de ayuda.

---

## ☕ Apoyar el Proyecto

Si esta herramienta te resulta útil, podés apoyar su desarrollo invitando un tecito:

👉 **[https://tecito.app/old_papaya_500](https://tecito.app/old_papaya_500)**
